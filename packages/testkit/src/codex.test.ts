import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { codexCustomProvider, createCodexAdapter, launchSpec, normalizeCodexModels, unwrapShell, type AgentEvent } from '@amotask/agent-adapters';
import type { Item } from '@amotask/protocol';
import { createTestHost, type TestHost } from './index';

// Codex 适配器：用一个说同样 JSON-RPC 的假 Codex（fixtures/fake-codex.mjs，不调用模型），
// 加真的 Host 和真的 git 仓库，把开线程、审批、提问、插话、中断、恢复、换模型和权限都走一遍。

const FAKE = fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url));

let t: TestHost | undefined;
let repo: string;
let logFile: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'amotask-codex-')));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'app.txt'), 'line 1\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  logFile = join(repo, '..', `${repo.split(/[\\/]/).at(-1)}-codex.jsonl`);
  process.env.FAKE_CODEX_LOG = logFile;
  delete process.env.FAKE_CODEX_LOGIN;
});
afterEach(async () => {
  await t?.stop();
  t = undefined;
  rmSync(repo, { recursive: true, force: true });
  rmSync(logFile, { force: true });
});

// 假 Codex 收到的消息
type Sent = { id?: number; method?: string; params?: any; result?: any };
const sent = (): Sent[] => (existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Sent) : []);
const calls = (method: string) => sent().filter((m) => m.method === method);
const answers = () => sent().filter((m) => m.id !== undefined && !m.method).map((m) => m.result);

async function setup() {
  t = await createTestHost({ adapters: [createCodexAdapter({ executable: FAKE })] });
  const p = await t.client.command('project.add', { path: repo });
  if (!p.ok) throw new Error(p.message);
  const created = await t.client.command('task.create', { title: '加重试', agent: 'codex', projectId: p.data.projectId, workspaceMode: 'worktree' });
  if (!created.ok) throw new Error(created.message);
  return created.data.taskId;
}

const host = () => t!;
const itemsOf = async (sessionId: string) => (await host().client.query('session.items', { sessionId })).data;
const itemOf = async (sessionId: string, itemId: string) => (await itemsOf(sessionId)).find((i) => i.id === itemId)!;
// 等下一个审批（seq 在 after 之后的）
const nextApproval = (taskId: string, after = 0) => host().waitFor('approval.requested', (e) => e.payload.taskId === taskId && e.seq > after);
const lastSeq = () => host().events.at(-1)?.seq ?? 0;

test('探测：版本、登录状态、权限模式；指定的程序不存在就算没装', async () => {
  const a = createCodexAdapter({ executable: FAKE });
  expect(await a.probe()).toMatchObject({ installed: true, version: '9.9.9', login: 'subscription' });
  expect(a.capabilities.permissionModes?.map((m) => m.id)).toEqual(['ask', 'auto', 'readOnly']);

  // Codex 的配置目录指到临时目录：结果不能跟着这台电脑上真的 ~/.codex 变
  const home = join(repo, 'codex-home');
  mkdirSync(home, { recursive: true });
  const savedHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  process.env.FAKE_CODEX_LOGIN = 'none';
  try {
    const p = await a.probe();
    expect(p.login).toBe('none');
    expect(p.detail).toContain('codex login');

    // 没登录账号，但配置里指定了公司的 API 网关：Codex 能用，不该说成「还没登录」
    writeFileSync(join(home, 'config.toml'), 'model = "gpt-5"\nmodel_provider = "corp-gateway"\n\n[model_providers.corp-gateway]\nname = "Corp"\nbase_url = "https://llm.example.com/v1"\nenv_key = "CORP_KEY"\n');
    expect(codexCustomProvider(home)).toBe('corp-gateway');
    const g = await a.probe();
    expect(g).toMatchObject({ installed: true, login: 'apiKey' });
    expect(g.detail).toContain('corp-gateway');
    expect(g.detail).not.toContain('还没登录');
  } finally {
    if (savedHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = savedHome;
  }

  expect((await createCodexAdapter({ executable: join(repo, '没有这个程序') }).probe()).installed).toBe(false);
});

test('完整的一轮：开线程时默认每次询问、审批交给人；批准命令和改文件，改动落在 worktree 里', async () => {
  const taskId = await setup();
  const info = (await host().client.query('agent.list', {})).data.find((a) => a.id === 'codex');
  expect(info).toMatchObject({ installed: true, steer: true, images: true });

  expect((await host().client.command('run.start', { taskId, prompt: '给登录加重试' })).ok).toBe(true);
  const a1 = await nextApproval(taskId);
  const sessionId = a1.payload.sessionId;
  expect(await itemOf(sessionId, a1.payload.itemId)).toMatchObject({ kind: 'approval', title: '想运行一条命令', command: 'npm test', detail: '跑一下测试', always: '「npm test」这条命令', state: 'pending' });
  // 本次会话内总是允许：交给 Codex 的是只在这次会话里有效的 acceptForSession
  await host().client.command('approval.respond', { sessionId, itemId: a1.payload.itemId, decision: 'approve', always: true });

  const a2 = await nextApproval(taskId, a1.seq);
  expect(await itemOf(sessionId, a2.payload.itemId)).toMatchObject({ kind: 'approval', title: '想修改文件', command: 'AMOTASK_CODEX.md', always: '改 AMOTASK_CODEX.md' });
  await host().client.command('approval.respond', { sessionId, itemId: a2.payload.itemId, decision: 'approve' });
  await host().waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');

  const ws = (await host().client.query('workspace.get', { taskId })).data!;
  expect(readFileSync(join(ws.path, 'AMOTASK_CODEX.md'), 'utf8')).toBe('- 由 Codex 写的一行\n');
  const items = await itemsOf(sessionId);
  expect(items.filter((i) => i.kind === 'tool').map((i) => (i.kind === 'tool' ? [i.verb, i.target, i.meta ?? null, i.state] : null))).toEqual([
    ['运行', 'npm test', null, 'ok'],
    ['新建', 'AMOTASK_CODEX.md', '+1 −0', 'ok'],
  ]);
  expect(items.filter((i): i is Extract<Item, { kind: 'agent' }> => i.kind === 'agent').map((i) => [i.text, i.done])).toEqual([['收到，我先看一下。', true], ['做完了。', true]]);
  expect((await host().client.query('session.byTask', { taskId })).data[0]).toMatchObject({ agentRef: 'thr_1', activeModel: 'gpt-test' });

  // 发给 Codex 的：声明要实验接口（提问要用），线程明确写每次询问、沙箱、审批交给人；不带模型就跟随 Codex 自己的配置
  expect(calls('initialize')[0]!.params.capabilities.experimentalApi).toBe(true);
  const start = calls('thread/start')[0]!.params;
  expect(start).toMatchObject({ cwd: realpathSync(ws.path), approvalPolicy: 'untrusted', sandbox: 'workspace-write', approvalsReviewer: 'user' });
  expect(start.model).toBeUndefined();
  const turn = calls('turn/start')[0]!.params;
  expect(turn).toMatchObject({ threadId: 'thr_1', approvalPolicy: 'untrusted', sandboxPolicy: { type: 'workspaceWrite', networkAccess: false } });
  expect(turn.input).toEqual([{ type: 'text', text: '给登录加重试', text_elements: [] }]);
  expect(answers().map((r) => r.decision)).toEqual(['acceptForSession', 'accept']);
});

test('拒绝时写的理由作为插话告诉 Codex', async () => {
  const taskId = await setup();
  await host().client.command('run.start', { taskId, prompt: '给登录加重试' });
  const a1 = await nextApproval(taskId);
  await host().client.command('approval.respond', { sessionId: a1.payload.sessionId, itemId: a1.payload.itemId, decision: 'deny', note: '先别跑测试' });
  const a2 = await nextApproval(taskId, a1.seq);
  expect(answers()[0]).toEqual({ decision: 'decline' });
  expect(calls('turn/steer')[0]!.params).toMatchObject({ threadId: 'thr_1', expectedTurnId: 'turn_1' });
  expect(calls('turn/steer')[0]!.params.input[0].text).toContain('先别跑测试');
  await host().client.command('approval.respond', { sessionId: a2.payload.sessionId, itemId: a2.payload.itemId, decision: 'deny' });
  await host().waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
  const tool = (await itemsOf(a1.payload.sessionId)).find((i) => i.kind === 'tool');
  expect(tool).toMatchObject({ verb: '运行', state: 'error' });
});

test('Codex 向人提问，回答按问题 id 交回去；中断时等着的审批标成取消', async () => {
  const taskId = await setup();
  await host().client.command('run.start', { taskId, prompt: '先提问再做' });
  const q = await host().waitFor('question.asked', (e) => e.payload.taskId === taskId);
  const sessionId = q.payload.sessionId;
  expect(await itemOf(sessionId, q.payload.itemId)).toMatchObject({
    kind: 'question',
    questions: [{ id: 'scope', header: '范围', question: '429 要不要也重试？', multiSelect: false, options: [{ label: '不重试', description: '只重试 5xx' }, { label: '也重试' }] }],
  });
  await host().client.command('question.answer', { sessionId, itemId: q.payload.itemId, answers: [{ id: 'scope', values: ['也重试'] }] });

  const a1 = await nextApproval(taskId);
  expect(answers()[0]).toEqual({ answers: { scope: { answers: ['也重试'] } } });
  expect((await itemsOf(sessionId)).some((i) => i.kind === 'agent' && i.text === '按「也重试」来做。')).toBe(true);

  const before = lastSeq();
  expect((await host().client.command('session.interrupt', { sessionId })).ok).toBe(true);
  await host().waitFor('session.turnCompleted', (e) => e.payload.sessionId === sessionId && e.seq > before && e.payload.outcome === 'interrupted');
  expect(await itemOf(sessionId, a1.payload.itemId)).toMatchObject({ state: 'cancelled' });
  expect(calls('turn/interrupt')[0]!.params).toEqual({ threadId: 'thr_1', turnId: 'turn_1' });
});

test('干活途中插话；Host 重启后接着原来的线程', async () => {
  const taskId = await setup();
  await host().client.command('run.start', { taskId, prompt: '等插话' });
  const first = await host().waitFor('session.itemAppended', (e) => e.payload.item.kind === 'agent');
  const sessionId = first.payload.item.sessionId;
  expect((await host().client.command('session.send', { sessionId, text: '顺便改下文档' })).ok).toBe(true);
  await host().waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
  expect(calls('turn/steer')[0]!.params).toMatchObject({ threadId: 'thr_1', expectedTurnId: 'turn_1' });
  expect((await itemsOf(sessionId)).some((i) => i.kind === 'agent' && i.text === '收到插话：顺便改下文档')).toBe(true);
  expect(calls('turn/start')).toHaveLength(1);

  await host().restart();
  const before = lastSeq();
  expect((await host().client.command('session.send', { sessionId, text: '再加个测试' })).ok).toBe(true);
  const a = await nextApproval(taskId, before);
  expect(calls('thread/resume').at(-1)!.params).toMatchObject({ threadId: 'thr_1', approvalPolicy: 'untrusted', approvalsReviewer: 'user', excludeTurns: true });
  expect(calls('turn/start').at(-1)!.params.input[0].text).toBe('再加个测试');
  await host().client.command('session.interrupt', { sessionId: a.payload.sessionId });
});

test('接不上原来的线程：说明一句，重新开一个', async () => {
  const s = await createCodexAdapter({ executable: FAKE }).start({ prompt: '等插话', cwd: repo, resume: 'missing' });
  const got: AgentEvent[] = [];
  for await (const e of s.events) {
    got.push(e);
    if (e.type === 'message' && e.done) break;
  }
  await s.dispose();
  // dispose 返回时 Codex 进程已经退出了（它的工作目录在 worktree 里，Windows 上不退出就删不掉）
  expect(sent().some((m) => (m as { exited?: boolean }).exited)).toBe(true);
  expect(got.find((e) => e.type === 'notice')).toMatchObject({ text: expect.stringContaining('没能接上 Codex 原来的对话') });
  expect(got.find((e) => e.type === 'session')).toEqual({ type: 'session', sessionRef: 'thr_1', model: 'gpt-test' });
  expect(calls('thread/start')).toHaveLength(1);
});

test('模型列表向 Codex 要；开始时选的模型、权限和思考强度交给 Codex，中途换的下一轮生效', async () => {
  const taskId = await setup();
  // 「默认」写明指向 Codex 配置里的 gpt-b，它不再单列；藏起来的不列
  expect((await host().client.query('agent.models', { agent: 'codex' })).data).toEqual([
    { id: 'default', label: 'GPT B', description: '强', isDefault: true, main: true },
    { id: 'gpt-a', label: 'GPT A', description: '快', isDefault: false, main: true },
  ]);

  await host().client.command('run.start', { taskId, prompt: '给登录加重试', model: 'gpt-a', permissionMode: 'auto', effort: 'high' });
  const a1 = await nextApproval(taskId);
  const sessionId = a1.payload.sessionId;
  expect(calls('thread/start')[0]!.params).toMatchObject({ model: 'gpt-a', approvalPolicy: 'on-request', sandbox: 'workspace-write' });
  expect(calls('turn/start')[0]!.params).toMatchObject({ model: 'gpt-a', approvalPolicy: 'on-request', effort: 'high' });

  // 中途换回默认模型、改成只读：这一轮不变，下一轮开始时带上
  expect((await host().client.command('session.configure', { sessionId, model: 'default', permissionMode: 'readOnly', effort: 'default' })).ok).toBe(true);
  expect((await host().client.query('session.byTask', { taskId })).data[0]).toMatchObject({ model: null, permissionMode: 'readOnly', effort: null });
  let before = lastSeq();
  await host().client.command('session.interrupt', { sessionId });
  await host().waitFor('session.turnCompleted', (e) => e.payload.sessionId === sessionId && e.seq > before);
  before = lastSeq();
  await host().client.command('session.send', { sessionId, text: '继续' });
  await nextApproval(taskId, before);
  // 换回默认：把 Codex 配置里的模型明确交回去，不然线程会一直用上次选的
  expect(calls('turn/start').at(-1)!.params).toMatchObject({ model: 'gpt-b', effort: 'medium', approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly', networkAccess: false } });
  await host().client.command('session.interrupt', { sessionId });
});

test('这一轮失败：错误原样告诉人', async () => {
  const taskId = await setup();
  await host().client.command('run.start', { taskId, prompt: '这次会失败' });
  const done = await host().waitFor('session.turnCompleted', (e) => e.payload.taskId === taskId);
  expect(done.payload.outcome).toBe('failed');
  const items = await itemsOf(done.payload.sessionId);
  expect(items.some((i) => i.kind === 'notice' && i.text.includes('额度用完了'))).toBe(true);
});

test('npm 装的 codex：直接找到包里自带的原生程序启动，不经过 node 脚本；找不到时才用当前运行时跑脚本', () => {
  // 照 npm 的目录结构摆一份：@openai/codex/bin/codex.js，原生程序在它自己的 node_modules 里
  const triple = ({ 'darwin-arm64': 'aarch64-apple-darwin', 'darwin-x64': 'x86_64-apple-darwin', 'win32-x64': 'x86_64-pc-windows-msvc', 'win32-arm64': 'aarch64-pc-windows-msvc', 'linux-x64': 'x86_64-unknown-linux-musl', 'linux-arm64': 'aarch64-unknown-linux-musl' } as Record<string, string>)[`${process.platform}-${process.arch}`]!;
  const root = join(repo, 'npm', '@openai', 'codex');
  mkdirSync(join(root, 'bin'), { recursive: true });
  writeFileSync(join(root, 'bin', 'codex.js'), '#!/usr/bin/env node\n');
  const script = realpathSync(join(root, 'bin', 'codex.js'));
  // 原生程序还没有：退回用当前运行时跑脚本
  expect(launchSpec(script)).toMatchObject({ command: process.execPath, args: [script] });

  const bin = join(root, 'node_modules', '@openai', `codex-${process.platform}-${process.arch}`, 'vendor', triple, 'bin');
  mkdirSync(bin, { recursive: true });
  const exe = join(bin, process.platform === 'win32' ? 'codex.exe' : 'codex');
  writeFileSync(exe, '');
  const spec = launchSpec(script);
  expect(spec.command).toBe(exe);
  expect(spec.args).toEqual([]);
  expect(spec.env).toMatchObject({ CODEX_MANAGED_BY_NPM: '1', CODEX_MANAGED_PACKAGE_ROOT: realpathSync(root) });
  expect(spec.env?.ELECTRON_RUN_AS_NODE).toBeUndefined();
});

test('显示命令时去掉 zsh -lc 的外壳，里面的引号按 shell 的规则还原', () => {
  // 本机 Codex 实际给过的写法：整串加了单引号，里面的单引号写成 '"'"'
  expect(unwrapShell(`/bin/zsh -lc 'rg --files -g '"'"'!.git'"'"' && tail -n 6 README.md'`)).toBe(`rg --files -g '!.git' && tail -n 6 README.md`);
  expect(unwrapShell(`bash -lc "echo \\"hi\\" && ls"`)).toBe('echo "hi" && ls');
  expect(unwrapShell(`/bin/zsh -lc 'npm test'`)).toBe('npm test');
  // 不是这种包装、或者看不懂的，原样显示
  expect(unwrapShell('npm test')).toBe('npm test');
  expect(unwrapShell(`/bin/zsh -lc 'npm test' extra`)).toBe(`/bin/zsh -lc 'npm test' extra`);
});

test('整理 Codex 给的模型列表：Codex 配置里没设模型时，「默认」指向 Codex 标的默认', () => {
  const rows = [
    { id: 'a', model: 'a', displayName: 'A', description: '', hidden: false, isDefault: false },
    { id: 'b', model: 'b', displayName: 'B', description: '默认的', hidden: false, isDefault: true },
  ];
  expect(normalizeCodexModels(rows, null).map((m) => [m.id, m.label])).toEqual([['default', 'B'], ['a', 'A']]);
  // 配置里的模型不在列表里：照样写出名字
  expect(normalizeCodexModels(rows, 'custom-x').map((m) => [m.id, m.label])).toEqual([['default', 'custom-x'], ['a', 'A'], ['b', 'B']]);
});

test('认 Codex 配置里的模型服务：顶层的、profile 里的；没有对应的定义、或者就是 openai 的不算', () => {
  const dir = join(repo, 'codex-config');
  mkdirSync(dir, { recursive: true });
  const config = (text: string) => {
    writeFileSync(join(dir, 'config.toml'), text);
    return codexCustomProvider(dir);
  };
  expect(codexCustomProvider(join(repo, '没有这个目录'))).toBeNull();
  expect(config('model = "gpt-5"\n')).toBeNull();
  expect(config('model_provider = "openai"\n')).toBeNull();
  // 写了名字但没有定义：Codex 自己也用不了
  expect(config('model_provider = "gw"\n')).toBeNull();
  expect(config("# 公司网关\r\nmodel_provider = 'gw'  # 走网关\r\n\r\n[model_providers.gw]\r\nbase_url = \"https://x/v1\"\r\n")).toBe('gw');
  // 别的段里的同名键不算顶层的
  expect(config('[profiles.work]\nmodel_provider = "gw"\n\n[model_providers.gw]\nbase_url = "https://x/v1"\n')).toBeNull();
  // 顶层选了 profile：用它里面的
  expect(config('profile = "work"\n\n[profiles.work]\nmodel_provider = "gw"\n\n[model_providers.gw]\nbase_url = "https://x/v1"\n')).toBe('gw');
  expect(config('model_provider = "azure"\n\n[ model_providers . "azure" ]\nbase_url = "https://x/v1"\n')).toBe('azure');
});
