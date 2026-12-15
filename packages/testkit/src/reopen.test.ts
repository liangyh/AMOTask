import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { EventQueue, type AgentAdapter, type AgentEvent } from '@amotask/agent-adapters';
import { createTestHost, type TestHost } from './index';

// 结束了的任务可以拿回来（D36）：完成的重新打开（重建工作区、开一个新对话），已取消的重新开始（回到待办）。
// 用真的 git 仓库测。agent 是替身：每开一个会话就在工作目录里写一个 round-N.txt，然后收工。

let t: TestHost;
let repo: string;
let starts: { prompt: string; resume: string | undefined; cwd: string | undefined }[];
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const win = process.platform === 'win32';

function rounds(): AgentAdapter {
  return {
    id: 'editor',
    label: '改文件的 agent',
    // 声明了能接着之前的对话：重新打开也不该去接，开的是新对话
    capabilities: { needsProject: true, questions: false, resume: true, steer: false },
    probe: async () => ({ installed: true }),
    async start(opts) {
      const q = new EventQueue<AgentEvent>();
      starts.push({ prompt: opts.prompt, resume: opts.resume, cwd: opts.cwd });
      writeFileSync(join(opts.cwd!, `round-${starts.length}.txt`), `${opts.prompt}\n`);
      q.push({ type: 'turn', outcome: 'done' });
      return { events: q, send: async () => {}, respond: async () => {}, answer: async () => {}, interrupt: async () => {}, dispose: async () => q.end() };
    },
  };
}

const statusOf = async (taskId: string) => (await t.client.query('task.get', { taskId })).data?.status;
const lastSeq = () => t.events.at(-1)?.seq ?? 0;
const reviewedAfter = (taskId: string, seq: number) => t.waitFor('task.statusChanged', (e) => e.seq > seq && e.payload.taskId === taskId && e.payload.to === 'in_review', 20000);

// 建一个任务，让 agent 做完第一轮，停在待审阅
async function firstRound(workspaceMode: 'worktree' | 'in_place' = 'worktree') {
  t = await createTestHost({ adapters: [rounds()] });
  const p = await t.client.command('project.add', { path: repo });
  if (!p.ok) throw new Error(p.message);
  const created = await t.client.command('task.create', { need: 'Add retry to login', projectId: p.data.projectId, workspaceMode });
  if (!created.ok) throw new Error(created.message);
  const taskId = created.data.taskId;
  await reviewedAfter(taskId, 0);
  const ws = (await t.client.query('workspace.get', { taskId })).data!;
  return { taskId, ws, projectId: p.data.projectId };
}

beforeEach(() => {
  starts = [];
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'amotask-repo-')));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  // Windows 上的 git 默认会把换行转成 CRLF；这个仓库里关掉转换
  git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'app.txt'), 'line 1\nline 2\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
});
afterEach(async () => {
  await t.stop();
  rmSync(repo, { recursive: true, force: true });
});

test('重新打开合并过的任务：从 main 现在的位置新开分支，开一个新对话，只收到这一轮写的话；做完可以再合并一次', async () => {
  const { taskId, ws } = await firstRound();
  expect((await t.client.command('run.finish', { taskId, action: 'merge', message: '第一轮' })).ok).toBe(true);
  expect(await statusOf(taskId)).toBe('done');
  expect(existsSync(ws.path)).toBe(false);

  const seq = lastSeq();
  expect(await t.client.command('run.reopen', { taskId, prompt: '再加一个超时' })).toEqual({ ok: true, data: {} });
  await reviewedAfter(taskId, seq);

  // 工作区重新建好了：上一轮合进 main 的改动在里面，这一轮的只在 worktree 里
  const again = (await t.client.query('workspace.get', { taskId })).data!;
  expect(again).toMatchObject({ status: 'active', mode: 'worktree', baseBranch: 'main' });
  expect(again.baseCommit).toBe(git(repo, 'rev-parse', 'main'));
  expect(existsSync(join(again.path, 'round-1.txt'))).toBe(true);
  expect(existsSync(join(again.path, 'round-2.txt'))).toBe(true);
  expect(existsSync(join(repo, 'round-2.txt'))).toBe(false);
  // 「改动」只有这一轮的
  expect((await t.client.query('workspace.changes', { taskId })).data.files.map((f) => f.path)).toEqual(['round-2.txt']);

  // 开的是新对话：不接之前的，也不带之前的内容，收到的就是这一轮写的话。原来的需求没被改掉
  expect(starts).toEqual([
    { prompt: 'Add retry to login', resume: undefined, cwd: ws.path },
    { prompt: '再加一个超时', resume: undefined, cwd: again.path },
  ]);
  const sessions = (await t.client.query('session.byTask', { taskId })).data;
  expect(sessions.map((s) => s.status)).toEqual(['closed', 'idle']);
  const items = (await t.client.query('session.items', { sessionId: sessions[1]!.id })).data;
  expect(items.filter((i) => i.kind === 'user').map((i) => (i.kind === 'user' ? i.text : ''))).toEqual(['再加一个超时']);
  expect((await t.client.query('task.get', { taskId })).data?.need).toBe('Add retry to login');

  // 第二轮照常收尾
  expect((await t.client.command('run.finish', { taskId, action: 'merge', message: '第二轮' })).ok).toBe(true);
  expect(await statusOf(taskId)).toBe('done');
  expect(existsSync(join(repo, 'round-2.txt'))).toBe(true);
  expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
});

test('重新打开留着分支的任务：在原来的分支上接着做，两轮的改动都看得到；分支正被项目目录检出着时打不开，什么都不变', async () => {
  const { taskId, ws } = await firstRound();
  expect((await t.client.command('run.finish', { taskId, action: 'keep' })).ok).toBe(true);
  const branch = ws.branch!;
  const tip = git(repo, 'rev-parse', branch);

  // 项目目录切到了任务分支上：git 不让再检出一份。说清楚原因，不替人切分支
  git(repo, 'checkout', '-q', branch);
  const refused = await t.client.command('run.reopen', { taskId, prompt: '接着做' });
  expect(refused).toMatchObject({ ok: false, code: 'start_failed' });
  expect(!refused.ok && refused.message).toContain('正被别的目录检出着');
  expect(await statusOf(taskId)).toBe('done');
  expect((await t.client.query('workspace.get', { taskId })).data).toMatchObject({ status: 'kept', branch });
  expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(branch);
  expect(git(repo, 'rev-parse', branch)).toBe(tip);
  expect(starts).toHaveLength(1);

  git(repo, 'checkout', '-q', 'main');
  const seq = lastSeq();
  expect((await t.client.command('run.reopen', { taskId, prompt: '接着做' })).ok).toBe(true);
  await reviewedAfter(taskId, seq);
  const again = (await t.client.query('workspace.get', { taskId })).data!;
  expect(again).toMatchObject({ status: 'active', branch });
  expect(again.baseCommit).toBe(git(repo, 'rev-parse', 'main'));
  // 上一轮提交在分支上的和这一轮还没提交的，都算这个任务的改动
  expect((await t.client.query('workspace.changes', { taskId })).data.files.map((f) => f.path).sort()).toEqual(['round-1.txt', 'round-2.txt']);
  expect(git(repo, 'branch', '--list', 'task/*').split('\n')).toHaveLength(1);
});

test('重新打开时取消准备：任务还是完成，上次留下的分支不会被删', async () => {
  const { taskId, ws, projectId } = await firstRound();
  expect((await t.client.command('run.finish', { taskId, action: 'keep' })).ok).toBe(true);
  const branch = ws.branch!;
  const tip = git(repo, 'rev-parse', branch);
  await t.client.command('project.configure', { projectId, setupScript: win ? 'ping -n 31 127.0.0.1 >nul' : 'sleep 30' });

  const seq = lastSeq();
  const reopening = t.client.command('run.reopen', { taskId, prompt: '接着做' });
  await t.waitFor('workspace.progress', (e) => e.seq > seq && e.payload.taskId === taskId && e.payload.steps.some((s) => s.step === 'setup' && s.state === 'running'), 20000);
  expect(await statusOf(taskId)).toBe('preparing');
  expect((await t.client.command('workspace.cancelPrepare', { taskId })).ok).toBe(true);
  expect(await reopening).toMatchObject({ ok: false, code: 'cancelled' });

  expect(await statusOf(taskId)).toBe('done');
  expect(git(repo, 'rev-parse', branch)).toBe(tip);
  expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
  expect(existsSync(join(t.dataDir, 'worktrees', basename(repo), '1'))).toBe(false);
  expect((await t.client.query('workspace.get', { taskId })).data).toMatchObject({ status: 'kept', branch });
  expect(starts).toHaveLength(1);
});

test('重新打开直接在项目目录里干活的任务：不建分支，接着在项目目录里做', async () => {
  const { taskId } = await firstRound('in_place');
  expect((await t.client.command('run.finish', { taskId, action: 'keep' })).ok).toBe(true);
  expect(await statusOf(taskId)).toBe('done');
  const seq = lastSeq();
  expect((await t.client.command('run.reopen', { taskId, prompt: '接着做' })).ok).toBe(true);
  await reviewedAfter(taskId, seq);
  expect((await t.client.query('workspace.get', { taskId })).data).toMatchObject({ status: 'active', mode: 'in_place', path: repo, branch: null });
  expect(existsSync(join(repo, 'round-2.txt'))).toBe(true);
  expect(git(repo, 'branch', '--list', 'task/*')).toBe('');
});

test('只有完成的任务能重新打开；归档了的要先取消归档；项目移除了的打不开', async () => {
  const { taskId, projectId } = await firstRound();
  expect(await t.client.command('run.reopen', { taskId, prompt: '接着做' })).toMatchObject({ ok: false, code: 'not_done' });
  expect(await t.client.command('run.restart', { taskId })).toMatchObject({ ok: false, code: 'not_cancelled' });
  expect((await t.client.command('run.finish', { taskId, action: 'merge' })).ok).toBe(true);

  expect((await t.client.command('task.archive', { taskId })).ok).toBe(true);
  expect(await t.client.command('run.reopen', { taskId, prompt: '接着做' })).toMatchObject({ ok: false, code: 'archived' });
  expect((await t.client.command('task.unarchive', { taskId })).ok).toBe(true);

  expect((await t.client.command('run.removeProject', { projectId })).ok).toBe(true);
  expect(await t.client.command('run.reopen', { taskId, prompt: '接着做' })).toMatchObject({ ok: false, code: 'project_removed' });
  expect(await statusOf(taskId)).toBe('done');
  expect(starts).toHaveLength(1);
});

test('重新打开到一半 Host 重启了：任务回到完成，不会变成待办', async () => {
  const { taskId } = await firstRound();
  expect((await t.client.command('run.finish', { taskId, action: 'merge' })).ok).toBe(true);
  // 模拟上次 Host 在重新打开的准备阶段退出
  const db = t.host.kernel.db;
  db.prepare("UPDATE tasks SET status = 'preparing' WHERE id = ?").run(taskId);
  db.prepare('INSERT INTO run_reopening (task_id) VALUES (?)').run(taskId);
  await t.restart();
  expect(await statusOf(taskId)).toBe('done');
  // 之后还能再重新打开
  const seq = lastSeq();
  expect((await t.client.command('run.reopen', { taskId, prompt: '接着做' })).ok).toBe(true);
  await reviewedAfter(taskId, seq);
});

test('已取消的任务重新开始：回到待办，标题、需求、之前的对话都在；重新发需求从头做', async () => {
  const { taskId, ws } = await firstRound();
  expect((await t.client.command('run.cancel', { taskId })).ok).toBe(true);
  expect(await statusOf(taskId)).toBe('cancelled');
  expect(existsSync(ws.path)).toBe(false);

  expect(await t.client.command('run.restart', { taskId })).toEqual({ ok: true, data: {} });
  expect((await t.client.query('task.get', { taskId })).data).toMatchObject({ status: 'backlog', title: 'Add retry to login', need: 'Add retry to login' });
  // 上次的工作区放弃时已经清掉了，记录也不留，下次开始重新建
  expect((await t.client.query('workspace.get', { taskId })).data).toBeNull();
  expect((await t.client.query('session.byTask', { taskId })).data.map((s) => s.status)).toEqual(['closed']);
  // agent 还什么都没收到
  expect(starts).toHaveLength(1);

  const seq = lastSeq();
  expect((await t.client.command('run.start', { taskId, prompt: '这次只加重试' })).ok).toBe(true);
  await reviewedAfter(taskId, seq);
  const again = (await t.client.query('workspace.get', { taskId })).data!;
  expect(again).toMatchObject({ status: 'active', branch: ws.branch });
  // 从头做：上一轮丢掉的改动不在
  expect(existsSync(join(again.path, 'round-1.txt'))).toBe(false);
  expect(existsSync(join(again.path, 'round-2.txt'))).toBe(true);
  expect(starts[1]).toMatchObject({ prompt: '这次只加重试', resume: undefined });
  expect((await t.client.query('session.byTask', { taskId })).data.map((s) => s.status)).toEqual(['closed', 'idle']);
});
