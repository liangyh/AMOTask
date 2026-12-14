import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { agyCommand, createAntigravityAdapter, describeToolCall, type AgentEvent } from '@amotask/agent-adapters';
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
  delete process.env.FAKE_AGY_STATUS;
  delete process.env.FAKE_AGY_ACP;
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

async function setup(adapter = createAntigravityAdapter({ executable: FAKE })) {
  t = await createTestHost({ adapters: [adapter] });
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
  // 没登录是问过会话才下的结论：login --status 说没登录之后，又开了一个空会话，会话也报没登录
  expect(calls('session/new')).toHaveLength(1);

  const missing = await createAntigravityAdapter({ executable: join(repo, '没有这个程序') }).probe();
  expect(missing.installed).toBe(false);
  expect(missing.detail).toContain('antigravity.google/cli/install');
});

test('login --status 说没登录、会话却开得起来：以会话为准，算登录了；问的那个会话不在项目里开、问完就关', async () => {
  process.env.FAKE_AGY_STATUS = 'wrong';
  const a = createAntigravityAdapter({ executable: FAKE });
  const p = await a.probe();
  expect(p).toMatchObject({ installed: true, login: 'subscription' });
  expect(p.detail).not.toContain('还没登录');
  // 只开了一个空会话：在临时目录里，没发消息，问完关掉
  const opened = calls('session/new');
  expect(opened).toHaveLength(1);
  expect(opened[0]!.params.cwd).not.toBe(repo);
  expect(existsSync(opened[0]!.params.cwd)).toBe(false); // 临时目录用完删了
  expect(calls('session/prompt')).toHaveLength(0);
  expect(calls('session/close')[0]!.params).toEqual({ sessionId: 'ses_1' });
  // 顺带知道了能选哪些模型，马上要模型列表时不用再问一次
  expect((await a.listModels!()).map((m) => m.id)).toEqual(['default', 'gemini-a', 'gemini-b']);
  expect(calls('session/new')).toHaveLength(1);
});

test('确认不了登录了没有（会话服务起不来）：不说成没登录，说明没能确认', async () => {
  process.env.FAKE_AGY_STATUS = 'wrong';
  process.env.FAKE_AGY_ACP = 'broken';
  const p = await createAntigravityAdapter({ executable: FAKE }).probe();
  expect(p.installed).toBe(true);
  expect(p.login).toBeUndefined();
  expect(p.detail).toContain('没能确认');
});

test('启动时没登录，之后登录了：会话一开起来，agent 的状态就跟着变成已登录，不用重启', async () => {
  process.env.FAKE_AGY_LOGIN = 'none';
  const taskId = await setup();
  const info = async () => (await host().client.query('agent.list', {})).data.find((a) => a.id === 'antigravity')!;
  expect(await info()).toMatchObject({ installed: true, login: 'none' });
  // 没登录时要不到模型，用备用的；这个结果不能记住
  expect((await host().client.query('agent.models', { agent: 'antigravity' })).data.map((m) => m.id)).toEqual(['default']);

  // 人在终端里登录了。login --status 还是说没登录（真的 agy 上碰到过），会话开得起来就算数
  delete process.env.FAKE_AGY_LOGIN;
  process.env.FAKE_AGY_STATUS = 'wrong';
  await host().client.command('run.start', { taskId, prompt: '等中断' });
  const changed = await host().waitFor('agent.changed');
  expect(changed.payload.agents.find((a) => a.id === 'antigravity')).toMatchObject({ login: 'subscription' });
  expect(await info()).toMatchObject({ login: 'subscription' });
  expect((await info()).detail).not.toContain('还没登录');
  expect((await host().client.query('agent.models', { agent: 'antigravity' })).data.map((m) => m.id)).toEqual(['default', 'gemini-a', 'gemini-b']);
  const a1 = await nextApproval(taskId);
  await host().client.command('session.interrupt', { sessionId: a1.payload.sessionId });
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

test('模型列表用会话报的（不靠 agy models）；开始时选的模型、权限和思考强度交给它；中途换的马上生效，换回默认交回它原来的设置', async () => {
  const taskId = await setup();
  // 假 agy 没有 models 这个子命令：列表是开一个空会话、从它的模型设置项里取的
  expect((await host().client.query('agent.models', { agent: 'antigravity' })).data).toEqual([
    // 「默认」后面带的是 Antigravity 自己的设置现在用的模型
    { id: 'default', label: 'Gemini B', description: '跟随 Antigravity 自己的设置', isDefault: true, main: true },
    { id: 'gemini-a', label: 'Gemini A', description: '', isDefault: false, main: true },
    { id: 'gemini-b', label: 'Gemini B', description: '', isDefault: false, main: true },
  ]);
  expect(calls('session/prompt')).toHaveLength(0);

  // 列表里的 id 就是会话认的写法，原样交回去；「很高」是 Antigravity 的 Extra
  await host().client.command('run.start', { taskId, prompt: '等中断', model: 'gemini-a', permissionMode: 'accept-edits', effort: 'xhigh' });
  const a1 = await nextApproval(taskId);
  const sessionId = a1.payload.sessionId;
  expect(configCalls()).toEqual([['mode', 'accept-edits'], ['model', 'gemini-a'], ['thought_level', 'extra']]);
  expect((await host().client.query('session.byTask', { taskId })).data[0]).toMatchObject({ activeModel: 'Gemini A' });

  expect((await host().client.command('session.configure', { sessionId, model: 'default', permissionMode: 'plan', effort: 'default' })).ok).toBe(true);
  // Host 按模型、权限模式、思考强度的顺序交，每一项都等 agy 回了才返回
  expect(configCalls().slice(3)).toEqual([['model', 'gemini-b'], ['mode', 'plan'], ['thought_level', 'medium']]);
  // 界面收到的最后一次会话更新里，实际在用的模型已经是换过之后的（对话里 agent 名字后面显示的就是它）
  await host().waitFor('session.updated', (e) => e.payload.session.id === sessionId && e.payload.session.activeModel === 'Gemini B');
  const updates = host().events.filter((e) => e.type === 'session.updated') as { payload: { session: { model: string | null; activeModel: string | null } } }[];
  expect(updates.at(-1)!.payload.session).toMatchObject({ model: null, activeModel: 'Gemini B', permissionMode: 'plan' });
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

test('登录提示里的命令：装在平常的位置只写 agy，别处才写完整路径；两条登录的路都写上', async () => {
  // Homebrew 装的在 /opt/homebrew/bin：终端里直接敲 agy 就行，不写成完整路径
  const brew = join(repo, 'homebrew', 'bin');
  expect(agyCommand(join(brew, 'agy'), [brew], 'darwin')).toBe('agy');
  expect(agyCommand(join(brew, 'agy.exe'), [brew.toUpperCase()], 'win32')).toBe('agy');
  // 不在这些目录里的，写完整路径；路径里有空格要加引号，能直接粘贴
  const odd = join(repo, 'my tools', 'agy');
  expect(agyCommand(odd, [brew], 'darwin')).toBe(`'${odd}'`);
  // 名字不是 agy 的（别的版本、包了一层的脚本）也写完整路径
  expect(agyCommand(join(brew, 'agy-nightly'), [brew], 'darwin')).toContain('agy-nightly');

  process.env.FAKE_AGY_LOGIN = 'none';
  const p = await createAntigravityAdapter({ executable: FAKE }).probe();
  expect(p.detail).toMatch(/运行 .*fake-agy\.mjs'? login 登录一次（或者直接运行 .*fake-agy\.mjs'?，按它的提示登录）/);
  expect(p.detail).not.toContain('重启');
});

test('把工具调用说成人话', () => {
  const cwd = join(repo, 'w');
  expect(describeToolCall({ toolCallId: 'a', kind: 'read', locations: [{ path: join(cwd, 'src', 'a.ts') }] }, cwd)).toEqual({ verb: '读取', target: join('src', 'a.ts') });
  expect(describeToolCall({ toolCallId: 'b', kind: 'edit', title: 'Edit', locations: [{ path: join(cwd, 'a.ts') }], content: [{ type: 'diff', path: join(cwd, 'a.ts'), oldText: 'x\ny\n', newText: 'x\nz\nw\n' }] }, cwd))
    .toEqual({ verb: '编辑', target: 'a.ts', meta: '+2 −1' });
  expect(describeToolCall({ toolCallId: 'c', kind: 'search', title: 'Search', rawInput: { query: 'retry' } }, cwd)).toEqual({ verb: '搜索', target: 'retry' });
  expect(describeToolCall({ toolCallId: 'd', kind: 'other', title: 'Browser subagent' }, cwd)).toEqual({ verb: 'Browser subagent', target: '' });
});
