import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { EventQueue, type AgentAdapter, type AgentEvent } from '@amotask/agent-adapters';
import { createTestHost, type TestHost } from './index';

// 换个 agent 接着做（D22）：旧的停掉、会话留着不能再聊；任务改成新的 agent；新的在同一个工作区里收到交接的话。

let t: TestHost;
let repo: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

// 记下每次启动（收到什么、在哪个目录）和被停掉的次数。stall 为 true 时停在审批上不收工
function agent(id: string, label: string, opts: { stall?: boolean } = {}) {
  const starts: { prompt: string; cwd?: string }[] = [];
  let disposed = 0;
  const a: AgentAdapter = {
    id,
    label,
    capabilities: { needsProject: false, questions: false, resume: false, steer: false },
    probe: async () => ({ installed: true }),
    async start(o) {
      starts.push({ prompt: o.prompt, cwd: o.cwd });
      const q = new EventQueue<AgentEvent>();
      q.push({ type: 'message', ref: `m${starts.length}`, text: `${label} 收到`, done: true });
      if (opts.stall) q.push({ type: 'approval', ref: 'a1', title: '想运行', command: 'npm test' });
      else q.push({ type: 'turn', outcome: 'done' });
      return {
        events: q,
        send: async () => {},
        respond: async () => {},
        answer: async () => {},
        interrupt: async () => {},
        dispose: async () => {
          disposed++;
          q.end();
        },
      };
    },
  };
  return Object.assign(a, { starts, disposed: () => disposed });
}

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'amotask-switch-')));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'app.txt'), 'line 1\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
});
afterEach(async () => {
  await t.stop();
  rmSync(repo, { recursive: true, force: true });
});

async function project() {
  const p = await t.client.command('project.add', { path: repo });
  if (!p.ok) throw new Error(p.message);
  return p.data.projectId;
}

test('待审阅的任务换个 agent 接着做：旧会话结束、任务改成新的 agent、新的在同一个 worktree 里收到交接的话', async () => {
  const a = agent('a', 'A 号');
  const b = agent('b', 'B 号');
  t = await createTestHost({ adapters: [a, b] });
  const created = await t.client.command('task.create', { need: '给登录加重试', agent: 'a', projectId: await project(), workspaceMode: 'worktree' });
  if (!created.ok) throw new Error(created.message);
  const taskId = created.data.taskId;
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
  const ws = (await t.client.query('workspace.get', { taskId })).data!;
  const mark = t.events.at(-1)!.seq;

  expect((await t.client.command('run.switchAgent', { taskId, agent: 'b', prompt: '交接：接着把重试做完' })).ok).toBe(true);
  await t.waitFor('task.statusChanged', (e) => e.seq > mark && e.payload.taskId === taskId && e.payload.to === 'in_review');

  expect(a.disposed()).toBe(1);
  expect(b.starts).toEqual([{ prompt: '交接：接着把重试做完', cwd: ws.path }]);
  expect((await t.client.query('task.get', { taskId })).data).toMatchObject({ agent: 'b', status: 'in_review' });
  const sessions = (await t.client.query('session.byTask', { taskId })).data;
  expect(sessions.map((s) => [s.agent, s.status])).toEqual([['a', 'closed'], ['b', 'idle']]);
  // 旧会话的内容留着；新会话的第一条就是交接的话
  expect((await t.client.query('session.items', { sessionId: sessions[0]!.id })).data.some((i) => i.kind === 'agent' && i.text === 'A 号 收到')).toBe(true);
  expect((await t.client.query('session.items', { sessionId: sessions[1]!.id })).data[0]).toMatchObject({ kind: 'user', text: '交接：接着把重试做完' });
  // 旧会话不能再接着聊
  expect(await t.client.command('session.send', { sessionId: sessions[0]!.id, text: '还在吗' })).toMatchObject({ ok: false, code: 'session_closed' });
});

test('卡在审批上时换 agent：等着的审批取消，旧的被打断，任务回到进行中', async () => {
  const a = agent('a', 'A 号', { stall: true });
  const b = agent('b', 'B 号', { stall: true });
  t = await createTestHost({ adapters: [a, b] });
  const created = await t.client.command('task.create', { need: '跑测试', agent: 'a' });
  if (!created.ok) throw new Error(created.message);
  const taskId = created.data.taskId;
  const asked = await t.waitFor('approval.requested', (e) => e.payload.taskId === taskId);

  expect((await t.client.command('run.switchAgent', { taskId, agent: 'b', prompt: '你来' })).ok).toBe(true);
  const old = (await t.client.query('session.items', { sessionId: asked.payload.sessionId })).data.find((i) => i.id === asked.payload.itemId);
  expect(old).toMatchObject({ kind: 'approval', state: 'cancelled' });
  expect(a.disposed()).toBe(1);
  expect(b.starts).toEqual([{ prompt: '你来', cwd: undefined }]);
  await t.waitFor('approval.requested', (e) => e.payload.taskId === taskId && e.payload.sessionId !== asked.payload.sessionId);
  expect((await t.client.query('task.get', { taskId })).data).toMatchObject({ agent: 'b', status: 'needs_input' });
});

test('还没开始的任务只改 agent，不起会话；不能换的情况说清楚原因', async () => {
  const a = agent('a', 'A 号');
  const b = agent('b', 'B 号');
  t = await createTestHost({ adapters: [a, b] });
  const created = await t.client.command('task.create', { title: '只有标题', agent: 'a' });
  if (!created.ok) throw new Error(created.message);
  const taskId = created.data.taskId;

  expect((await t.client.command('run.switchAgent', { taskId, agent: 'b' })).ok).toBe(true);
  expect((await t.client.query('task.get', { taskId })).data).toMatchObject({ agent: 'b', status: 'backlog' });
  expect((await t.client.query('session.byTask', { taskId })).data).toEqual([]);
  expect(b.starts).toEqual([]);

  expect(await t.client.command('run.switchAgent', { taskId, agent: 'b' })).toMatchObject({ ok: false, code: 'same_agent' });
  expect(await t.client.command('run.switchAgent', { taskId, agent: 'nope' })).toMatchObject({ ok: false, code: 'unknown_agent' });

  // 开始了的任务换 agent 要有交接的话；收尾了的任务不能换
  await t.client.command('run.start', { taskId, prompt: '干活' });
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
  expect(await t.client.command('run.switchAgent', { taskId, agent: 'a', prompt: '  ' })).toMatchObject({ ok: false, code: 'no_prompt' });
  await t.client.command('run.finish', { taskId, action: 'keep' });
  expect(await t.client.command('run.switchAgent', { taskId, agent: 'a', prompt: '接着做' })).toMatchObject({ ok: false, code: 'cannot_switch' });
});
