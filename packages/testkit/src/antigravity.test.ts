import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createAntigravityAdapter, describeToolCall, parseAgyModels, type AgentEvent } from '@amotask/agent-adapters';
import type { Item } from '@amotask/protocol';
import { createTestHost, type TestHost } from './index';

// Antigravity 适配器：用一个说 ACP 的假 agy（fixtures/fake-agy.mjs，不调用模型），
// 加真的 Host 和真的 git 仓库，把开会话、权限模式、审批、中断、恢复、换模型和思考强度都走一遍。

const FAKE = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url));

let t: TestHost | undefined;
let repo: string;
let logFile: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'amotask-agy-')));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'app.txt'), 'line 1\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  logFile = join(repo, '..', `${repo.split(/[\\/]/).at(-1)}-agy.jsonl`);
  process.env.FAKE_AGY_LOG = logFile;
  delete process.env.FAKE_AGY_LOGIN;
  delete process.env.FAKE_AGY_NO_MODE;
});
afterEach(async () => {
  await t?.stop();
  t = undefined;
  rmSync(repo, { recursive: true, force: true });
  rmSync(logFile, { force: true });
});

// 假 agy 收到的消息
type Sent = { id?: number; method?: string; params?: any; result?: any };
const sent = (): Sent[] => (existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Sent) : []);
const calls = (method: string) => sent().filter((m) => m.method === method);
const answers = () => sent().filter((m) => m.id !== undefined && !m.method).map((m) => m.result);
const configCalls = () => calls('session/set_config_option').map((c) => [c.params.configId, c.params.value]);

async function setup() {
  t = await createTestHost({ adapters: [createAntigravityAdapter({ executable: FAKE })] });
  const p = await t.client.command('project.add', { path: repo });
  if (!p.ok) throw new Error(p.message);
  const created = await t.client.command('task.create', { title: '加重试', agent: 'antigravity', projectId: p.data.projectId, workspaceMode: 'worktree' });
  if (!created.ok) throw new Error(created.message);
  return created.data.taskId;
}

const host = () => t!;
const itemsOf = async (sessionId: string) => (await host().client.query('session.items', { sessionId })).data;
const itemOf = async (sessionId: string, itemId: string) => (await itemsOf(sessionId)).find((i) => i.id === itemId)!;
const nextApproval = (taskId: string, after = 0) => host().waitFor('approval.requested', (e) => e.payload.taskId === taskId && e.seq > after);
const lastSeq = () => host().events.at(-1)?.seq ?? 0;

// 不经过 Host 直接开一个会话，收事件直到 until 为真
async function collect(opts: Parameters<ReturnType<typeof createAntigravityAdapter>['start']>[0], until: (e: AgentEvent) => boolean) {
  const s = await createAntigravityAdapter({ executable: FAKE }).start(opts);
  const got: AgentEvent[] = [];
  for await (const e of s.events) {
    got.push(e);
    if (until(e)) break;
  }
  await s.dispose();
  return got;
}

test('探测：版本、登录状态、权限模式里没有自动放行；指定的程序不存在就算没装，并说明怎么装', async () => {
  const a = createAntigravityAdapter({ executable: FAKE });
  expect(await a.probe()).toMatchObject({ installed: true, version: '9.9.9', login: 'subscription' });
  expect(a.capabilities).toMatchObject({ needsProject: true, questions: false, resume: true, steer: false });
  expect(a.capabilities.permissionModes?.map((m) => m.id)).toEqual(['default', 'accept-edits', 'plan']);

  process.env.FAKE_AGY_LOGIN = 'none';
  const p = await a.probe();
  expect(p.login).toBe('none');
  expect(p.detail).toContain('login');

  const missing = await createAntigravityAdapter({ executable: join(repo, '没有这个程序') }).probe();
  expect(missing.installed).toBe(false);
  expect(missing.detail).toContain('antigravity.google/cli/install');
});

test('完整的一轮：开会话时明确设成每次询问；批准命令和改文件，改动落在 worktree 里', async () => {
  const taskId = await setup();
  const info = (await host().client.query('agent.list', {})).data.find((a) => a.id === 'antigravity');
  expect(info).toMatchObject({ installed: true, steer: false });

  expect((await host().client.command('run.start', { taskId, prompt: '给登录加重试' })).ok).toBe(true);
  const a1 = await nextApproval(taskId);
  const sessionId = a1.payload.sessionId;
  // 不提供「本次会话内总是允许」：说不准 Antigravity 会不会把它写进自己的设置
  const card = await itemOf(sessionId, a1.payload.itemId);
  expect(card).toMatchObject({ kind: 'approval', title: '想运行一条命令', command: 'npm test', detail: 'Run npm test', state: 'pending' });
  expect((card as { always?: string }).always).toBeUndefined();
  await host().client.command('approval.respond', { sessionId, itemId: a1.payload.itemId, decision: 'approve' });

  const a2 = await nextApproval(taskId, a1.seq);
  expect(await itemOf(sessionId, a2.payload.itemId)).toMatchObject({ kind: 'approval', title: '想修改文件', command: 'AMOTASK_AGY.md' });
  await host().client.command('approval.respond', { sessionId, itemId: a2.payload.itemId, decision: 'approve' });
  await host().waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');

  const ws = (await host().client.query('workspace.get', { taskId })).data!;
  expect(readFileSync(join(ws.path, 'AMOTASK_AGY.md'), 'utf8')).toBe('- 由 Antigravity 写的一行\n');
  const items = await itemsOf(sessionId);
  expect(items.filter((i) => i.kind === 'tool').map((i) => (i.kind === 'tool' ? [i.verb, i.target, i.meta ?? null, i.state] : null))).toEqual([
    ['运行', 'npm test', null, 'ok'],
    ['新建', 'AMOTASK_AGY.md', '+1 −0', 'ok'],
  ]);
  // 思考过程不显示
  expect(items.filter((i): i is Extract<Item, { kind: 'agent' }> => i.kind === 'agent').map((i) => [i.text, i.done])).toEqual([['收到，我先看一下。', true], ['做完了。', true]]);
  expect((await host().client.query('session.byTask', { taskId })).data[0]).toMatchObject({ agentRef: 'ses_1', activeModel: 'Gemini B' });

  // 发给 agy 的：ACP 第 1 版，不替它读写文件、不给它开终端；会话开在 worktree；用户自己设的是 auto，要明确改成 default
  expect(calls('initialize')[0]!.params).toMatchObject({ protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
  expect(calls('session/new')[0]!.params).toEqual({ cwd: realpathSync(ws.path), mcpServers: [] });
  expect(configCalls()).toEqual([['mode', 'default']]);
  expect(calls('session/prompt')[0]!.params).toEqual({ sessionId: 'ses_1', prompt: [{ type: 'text', text: '给登录加重试' }] });
  expect(answers().map((r) => r.outcome)).toEqual([{ outcome: 'selected', optionId: 'yes' }, { outcome: 'selected', optionId: 'yes' }]);
});

test('拒绝：选 reject_once；写了理由时说明 Antigravity 收不到', async () => {
  const taskId = await setup();
  await host().client.command('run.start', { taskId, prompt: '给登录加重试' });
  const a1 = await nextApproval(taskId);
  const sessionId = a1.payload.sessionId;
  await host().client.command('approval.respond', { sessionId, itemId: a1.payload.itemId, decision: 'deny', note: '先别跑测试' });
  const a2 = await nextApproval(taskId, a1.seq);
  expect(answers()[0]).toEqual({ outcome: { outcome: 'selected', optionId: 'no' } });
  expect((await itemsOf(sessionId)).some((i) => i.kind === 'notice' && i.text.includes('收不到拒绝的理由'))).toBe(true);
  await host().client.command('approval.respond', { sessionId, itemId: a2.payload.itemId, decision: 'deny' });
  await host().waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
  expect((await itemsOf(sessionId)).find((i) => i.kind === 'tool')).toMatchObject({ verb: '运行', state: 'error' });
  expect(existsSync(join((await host().client.query('workspace.get', { taskId })).data!.path, 'AMOTASK_AGY.md'))).toBe(false);
});

test('中断：发 session/cancel，等着的审批答成 cancelled 并标成取消', async () => {
  const taskId = await setup();
  await host().client.command('run.start', { taskId, prompt: '等中断' });
  const a1 = await nextApproval(taskId);
  const sessionId = a1.payload.sessionId;
  const before = lastSeq();
  expect((await host().client.command('session.interrupt', { sessionId })).ok).toBe(true);
  await host().waitFor('session.turnCompleted', (e) => e.payload.sessionId === sessionId && e.seq > before && e.payload.outcome === 'interrupted');
  expect(await itemOf(sessionId, a1.payload.itemId)).toMatchObject({ state: 'cancelled' });
  expect(calls('session/cancel')[0]!.params).toEqual({ sessionId: 'ses_1' });
  expect(answers()[0]).toEqual({ outcome: { outcome: 'cancelled' } });
});

test('Host 重启后用 session/load 接着原来的会话，重放的旧对话不再显示一遍', async () => {
  const taskId = await setup();
  await host().client.command('run.start', { taskId, prompt: '等中断' });
  const a1 = await nextApproval(taskId);
  const sessionId = a1.payload.sessionId;
  let before = lastSeq();
  await host().client.command('session.interrupt', { sessionId });
  await host().waitFor('session.turnCompleted', (e) => e.payload.sessionId === sessionId && e.seq > before);

  await host().restart();
  before = lastSeq();
  expect((await host().client.command('session.send', { sessionId, text: '再加个测试' })).ok).toBe(true);
  await nextApproval(taskId, before);
  expect(calls('session/load').at(-1)!.params).toMatchObject({ sessionId: 'ses_1', mcpServers: [] });
  expect(calls('session/new')).toHaveLength(1);
  expect(calls('session/prompt').at(-1)!.params).toEqual({ sessionId: 'ses_1', prompt: [{ type: 'text', text: '再加个测试' }] });
  // 重新连上后也要再设一次每次询问
  expect(configCalls().filter(([k]) => k === 'mode')).toHaveLength(2);
  expect((await itemsOf(sessionId)).some((i) => i.kind === 'agent' && i.text.includes('以前的回复'))).toBe(false);
  await host().client.command('session.interrupt', { sessionId });
});

test('接不上原来的会话：说明一句，重新开一个', async () => {
  const got = await collect({ prompt: '等中断', cwd: repo, resume: 'missing' }, (e) => e.type === 'approval');
  expect(sent().some((m) => (m as { exited?: boolean }).exited)).toBe(true); // dispose 返回时进程已经退出了
  expect(got.find((e) => e.type === 'notice')).toMatchObject({ text: expect.stringContaining('没能接上 Antigravity 原来的对话') });
  expect(got.find((e) => e.type === 'session')).toEqual({ type: 'session', sessionRef: 'ses_1', model: 'Gemini B' });
  expect(calls('session/new')).toHaveLength(1);
});

test('模型列表向 agy 要；开始时选的模型、权限和思考强度交给它；中途换的马上生效，换回默认交回它原来的设置', async () => {
  const taskId = await setup();
  expect((await host().client.query('agent.models', { agent: 'antigravity' })).data).toEqual([
    { id: 'default', label: '默认', description: '跟随 Antigravity 自己的设置', isDefault: true, main: true },
    { id: 'gemini-a-high', label: 'Gemini A (High)', description: '', isDefault: false, main: true },
    { id: 'gemini-b', label: 'Gemini B', description: '', isDefault: false, main: true },
  ]);

  // gemini-a-high 在会话的设置项里叫 gemini-a（按前缀认）；「很高」是 Antigravity 的 Extra
  await host().client.command('run.start', { taskId, prompt: '等中断', model: 'gemini-a-high', permissionMode: 'accept-edits', effort: 'xhigh' });
  const a1 = await nextApproval(taskId);
  const sessionId = a1.payload.sessionId;
  expect(configCalls()).toEqual([['mode', 'accept-edits'], ['model', 'gemini-a'], ['thought_level', 'extra']]);
  expect((await host().client.query('session.byTask', { taskId })).data[0]).toMatchObject({ activeModel: 'Gemini A' });

  expect((await host().client.command('session.configure', { sessionId, model: 'default', permissionMode: 'plan', effort: 'default' })).ok).toBe(true);
  // Host 按模型、权限模式、思考强度的顺序交，每一项都等 agy 回了才返回
  expect(configCalls().slice(3)).toEqual([['model', 'gemini-b'], ['mode', 'plan'], ['thought_level', 'medium']]);
  await host().client.command('session.interrupt', { sessionId });
});

test('权限模式设不上就不开始，免得 Antigravity 按自己的设置自动放行', async () => {
  process.env.FAKE_AGY_NO_MODE = '1';
  const got = await collect({ prompt: '给登录加重试', cwd: repo, permissionMode: 'accept-edits' }, (e) => e.type === 'turn');
  expect(got.at(-1)).toMatchObject({ type: 'turn', outcome: 'failed', error: expect.stringContaining('没有开始') });
  expect(calls('session/prompt')).toHaveLength(0);
});

test('没登录、这一轮出错：错误说成人话', async () => {
  process.env.FAKE_AGY_LOGIN = 'none';
  const got = await collect({ prompt: '给登录加重试', cwd: repo }, (e) => e.type === 'turn');
  expect(got.at(-1)).toMatchObject({ type: 'turn', outcome: 'failed', error: expect.stringMatching(/还没登录.*login/) });

  delete process.env.FAKE_AGY_LOGIN;
  const failed = await collect({ prompt: '这次会失败', cwd: repo }, (e) => e.type === 'turn');
  expect(failed.at(-1)).toMatchObject({ type: 'turn', outcome: 'failed', error: '额度用完了' });
});

test('整理 agy models 的输出、把工具调用说成人话', () => {
  expect(parseAgyModels('ID   NAME\ngemini-4-neon-high     Gemini 4 Neon (High)\n\nnot a row\n').map((m) => m.id)).toEqual(['default', 'gemini-4-neon-high']);
  const cwd = join(repo, 'w');
  expect(describeToolCall({ toolCallId: 'a', kind: 'read', locations: [{ path: join(cwd, 'src', 'a.ts') }] }, cwd)).toEqual({ verb: '读取', target: join('src', 'a.ts') });
  expect(describeToolCall({ toolCallId: 'b', kind: 'edit', title: 'Edit', locations: [{ path: join(cwd, 'a.ts') }], content: [{ type: 'diff', path: join(cwd, 'a.ts'), oldText: 'x\ny\n', newText: 'x\nz\nw\n' }] }, cwd))
    .toEqual({ verb: '编辑', target: 'a.ts', meta: '+2 −1' });
  expect(describeToolCall({ toolCallId: 'c', kind: 'search', title: 'Search', rawInput: { query: 'retry' } }, cwd)).toEqual({ verb: '搜索', target: 'retry' });
  expect(describeToolCall({ toolCallId: 'd', kind: 'other', title: 'Browser subagent' }, cwd)).toEqual({ verb: 'Browser subagent', target: '' });
});
