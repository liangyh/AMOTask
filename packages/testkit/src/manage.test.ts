import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { EventQueue, type AgentAdapter, type AgentEvent } from '@amotask/agent-adapters';
import { createTestHost, type TestHost } from './index';

// 项目和任务的管理：项目的默认 agent 和基线分支、移除项目、彻底删除已归档的任务、清理附件。

let t: TestHost;
let repo: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

// 改一个文件就收工的 agent，能收图片
function worker(): AgentAdapter {
  return {
    id: 'worker',
    label: '干活的 agent',
    capabilities: { needsProject: false, questions: false, resume: false, steer: false, images: true },
    probe: async () => ({ installed: true }),
    async start(opts) {
      const q = new EventQueue<AgentEvent>();
      if (opts.cwd) writeFileSync(join(opts.cwd, 'done.txt'), 'ok\n');
      q.push({ type: 'message', ref: 'm', text: '好了', done: true });
      q.push({ type: 'turn', outcome: 'done' });
      return { events: q, send: async () => {}, respond: async () => {}, answer: async () => {}, interrupt: async () => {}, dispose: async () => q.end() };
    },
  };
}

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'amotask-manage-')));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'app.txt'), 'line 1\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'branch', 'develop');
});
afterEach(async () => {
  await t.stop();
  rmSync(repo, { recursive: true, force: true });
});

async function addProject() {
  const p = await t.client.command('project.add', { path: repo });
  if (!p.ok) throw new Error(p.message);
  return p.data.projectId;
}
// 建一个任务并开始，等它到待审阅
async function startTask(projectId: string | null, prompt = '干活', attachments?: string[]) {
  const created = await t.client.command('task.create', { title: prompt, agent: 'worker', ...(projectId ? { projectId, workspaceMode: 'worktree' as const } : {}) });
  if (!created.ok) throw new Error(created.message);
  const taskId = created.data.taskId;
  const r = await t.client.command('run.start', { taskId, prompt, ...(attachments ? { attachments } : {}) });
  if (!r.ok) throw new Error(r.message);
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
  return taskId;
}

test('项目的默认 agent 和基线分支：记在项目设置里，空字符串是不指定', async () => {
  t = await createTestHost({ adapters: [worker()] });
  const projectId = await addProject();
  expect((await t.client.query('project.get', { projectId })).data).toMatchObject({ defaultAgent: '', baseBranch: '' });

  expect((await t.client.command('project.configure', { projectId, defaultAgent: 'worker', baseBranch: 'develop' })).ok).toBe(true);
  await t.waitFor('project.updated', (e) => e.payload.project.defaultAgent === 'worker');
  expect((await t.client.query('project.get', { projectId })).data).toMatchObject({ defaultAgent: 'worker', baseBranch: 'develop' });

  // 只改别的设置时，默认值不变；给空字符串就清掉
  await t.client.command('project.configure', { projectId, setupScript: 'npm install' });
  expect((await t.client.query('project.get', { projectId })).data).toMatchObject({ defaultAgent: 'worker', baseBranch: 'develop', setupScript: 'npm install' });
  await t.client.command('project.configure', { projectId, defaultAgent: '', baseBranch: '' });
  expect((await t.client.query('project.get', { projectId })).data).toMatchObject({ defaultAgent: '', baseBranch: '' });
});

test('移除项目：还有没结束的任务就不让移除；都结束了才移除，磁盘上的东西不动，结束了的任务还在', async () => {
  t = await createTestHost({ adapters: [worker()] });
  const projectId = await addProject();
  const taskId = await startTask(projectId);

  const refused = await t.client.command('run.removeProject', { projectId });
  expect(refused.ok).toBe(false);
  if (!refused.ok) {
    expect(refused.code).toBe('has_open_tasks');
    expect(refused.message).toContain('「干活」');
  }
  expect((await t.client.query('project.get', { projectId })).data).not.toBeNull();

  await t.client.command('run.finish', { taskId, action: 'merge' });
  expect((await t.client.command('run.removeProject', { projectId })).ok).toBe(true);
  expect((await t.client.query('project.list', {})).data).toEqual([]);
  expect(existsSync(join(repo, 'app.txt'))).toBe(true);
  expect((await t.client.query('task.get', { taskId })).data).toMatchObject({ status: 'done', projectId });
});

test('彻底删除：只删已归档的；会话内容、附上的图片、工作区记录、任务都删掉，不动 git', async () => {
  t = await createTestHost({ adapters: [worker()] });
  const projectId = await addProject();
  const img = await t.client.command('attachment.add', { mediaType: 'image/png', data: 'iVBORw0KGgo=' });
  if (!img.ok) throw new Error(img.message);
  const taskId = await startTask(projectId, '带图片的任务', [img.data.id]);
  const attachmentFile = join(t.dataDir, 'attachments', `${img.data.id}.json`);
  expect(existsSync(attachmentFile)).toBe(true);

  // 没归档的不能删
  const early = await t.client.command('run.deleteTask', { taskId });
  expect(early.ok).toBe(false);
  if (!early.ok) expect(early.code).toBe('not_archived');

  // 收尾时选保留分支：删掉任务之后分支还在仓库里
  await t.client.command('run.finish', { taskId, action: 'keep' });
  const branch = (await t.client.query('workspace.get', { taskId })).data!.branch!;
  expect((await t.client.command('task.archive', { taskId })).ok).toBe(true);
  const [session] = (await t.client.query('session.byTask', { taskId })).data;

  expect((await t.client.command('run.deleteTask', { taskId })).ok).toBe(true);
  await t.waitFor('task.deleted', (e) => e.payload.taskId === taskId);
  await t.waitFor('session.purged', (e) => e.payload.taskId === taskId);
  await t.waitFor('workspace.forgotten', (e) => e.payload.taskId === taskId);
  expect((await t.client.query('task.get', { taskId })).data).toBeNull();
  expect((await t.client.query('task.list', { includeArchived: true })).data).toEqual([]);
  expect((await t.client.query('session.byTask', { taskId })).data).toEqual([]);
  expect((await t.client.query('session.items', { sessionId: session!.id })).data).toEqual([]);
  expect((await t.client.query('workspace.get', { taskId })).data).toBeNull();
  expect(existsSync(attachmentFile)).toBe(false);
  expect(git(repo, 'branch', '--list', branch)).toContain(branch);
});

test('没人用的附件：上传了没发出去、放了一天以上的，Host 启动时删掉；发出去的和刚上传的留着', async () => {
  t = await createTestHost({ adapters: [worker()] });
  const add = async () => {
    const r = await t.client.command('attachment.add', { mediaType: 'image/png', data: 'iVBORw0KGgo=' });
    if (!r.ok) throw new Error(r.message);
    return r.data.id;
  };
  const sent = await add();
  const orphan = await add();
  const fresh = await add();
  await startTask(null, '发一张图', [sent]);
  const dir = join(t.dataDir, 'attachments');
  const twoDaysAgo = new Date(Date.now() - 48 * 3600_000);
  for (const id of [sent, orphan]) utimesSync(join(dir, `${id}.json`), twoDaysAgo, twoDaysAgo);

  await t.restart();
  expect(readdirSync(dir).sort()).toEqual([`${fresh}.json`, `${sent}.json`].sort());
});
