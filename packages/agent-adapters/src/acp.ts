import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { EventQueue, type AgentEvent, type AgentSession, type ImageInput, type StartOptions } from './types';
import { stripAnsi } from './util';

// ACP（Agent Client Protocol）客户端：说 ACP 的 agent（现在是 Antigravity 的 `agy acp`）都从这里接进来。
// 通信是 stdio 上一行一条的 JSON-RPC，协议版本 1：
// 我们发请求（initialize、session/new、session/load、session/prompt……），agent 用 session/update 通知报告进展，
// 要人批准时 agent 反过来发 session/request_permission，我们等人答了再回。
// 这里只管 ACP 本身；哪家 agent、怎么找到程序、权限模式叫什么，由各自的适配器传进来。

interface RpcMessage { jsonrpc?: string; id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { code?: number; message?: string; data?: unknown } }

export class AcpError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
  }
}

// 怎么拉起 agent：完整的命令和参数
export interface AcpLaunch { command: string; args: string[]; env?: NodeJS.ProcessEnv }

// 一个 ACP agent 进程
export class AcpConnection {
  private readonly proc: ChildProcess;
  private next = 0;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private readonly stderr: string[] = [];
  private closed = false;
  private readonly exited: Promise<void>;
  onNotify: (method: string, params: any) => void = () => {};
  onRequest: (id: number | string, method: string, params: any) => void = () => {};
  onExit: (error: string) => void = () => {};

  constructor(launch: AcpLaunch, cwd: string, private readonly name: string) {
    this.proc = spawn(launch.command, launch.args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...(launch.env ? { env: launch.env } : {}) });
    createInterface({ input: this.proc.stdout! }).on('line', (line) => this.receive(line));
    this.proc.stderr!.on('data', (d: Buffer) => {
      this.stderr.push(...stripAnsi(d.toString()).split('\n').filter((l) => l.trim()));
      if (this.stderr.length > 20) this.stderr.splice(0, this.stderr.length - 20);
    });
    this.proc.stdin!.on('error', () => {}); // 进程已经退出时写不进去，由 exit 统一处理
    const gone = (why: string) => {
      if (this.closed) return;
      this.closed = true;
      const error = `${why}${this.tail() ? `（${this.tail()}）` : ''}`;
      for (const p of this.pending.values()) p.reject(new AcpError(error));
      this.pending.clear();
      this.onExit(error);
    };
    this.exited = new Promise((resolve) => {
      this.proc.on('error', (e) => (gone(`${name} 没能启动：${e.message}`), resolve()));
      this.proc.on('exit', (code, signal) => (gone(`${name} 意外退出了（${signal ?? `退出码 ${code}`}）`), resolve()));
    });
  }

  // 最近几行出错信息
  tail(): string {
    return this.stderr.filter((l) => /error|fail|panic/i.test(l)).slice(-3).join(' ').trim();
  }

  private receive(line: string) {
    let m: RpcMessage;
    try {
      m = JSON.parse(line) as RpcMessage;
    } catch {
      return; // 不是 JSON 的行（日志之类）不管
    }
    if (m.method && m.id !== undefined) return this.onRequest(m.id, m.method, m.params);
    if (m.method) return this.onNotify(m.method, m.params);
    if (typeof m.id === 'number') {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.reject(new AcpError(m.error.message ?? `${this.name} 返回了错误 ${m.error.code ?? ''}`, m.error.code));
      else p.resolve(m.result);
    }
  }

  private write(m: RpcMessage) {
    if (!this.closed) this.proc.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  }

  // timeoutMs 为 0 表示不限时（session/prompt 一轮要多久不一定）
  request<T = any>(method: string, params: unknown, timeoutMs = 120_000): Promise<T> {
    if (this.closed) return Promise.reject(new AcpError(`${this.name} 已经退出了`));
    const id = ++this.next;
    return new Promise<T>((resolve, reject) => {
      const timer = timeoutMs ? setTimeout(() => {
        this.pending.delete(id);
        reject(new AcpError(`${this.name} 没有及时回应 ${method}`));
      }, timeoutMs) : undefined;
      this.pending.set(id, { resolve: (v) => (clearTimeout(timer), resolve(v as T)), reject: (e) => (clearTimeout(timer), reject(e)) });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params?: unknown) {
    this.write(params === undefined ? { method } : { method, params });
  }
  respond(id: number | string, result: unknown) {
    this.write({ id, result });
  }
  fail(id: number | string, code: number, message: string) {
    this.write({ id, error: { code, message } });
  }

  // 关掉进程，等它真的退出再返回：进程的工作目录在任务的 worktree 里，Windows 上它没退出之前，worktree 删不掉
  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.proc.stdin!.end();
    }
    if (this.proc.exitCode !== null || this.proc.signalCode !== null) return;
    const kill = setTimeout(() => this.proc.kill(), 2000);
    const giveUp = new Promise<void>((r) => setTimeout(r, 5000).unref());
    await Promise.race([this.exited, giveUp]);
    clearTimeout(kill);
  }
}

// ---- 会话设置：模式、模型、思考强度 ----

// ACP 的会话设置项（session config options）。选项可以分组，这里摊平
export interface ConfigOption { id: string; name?: string; category?: string; type?: string; currentValue?: string; options?: ({ value: string; name?: string; description?: string } | { group?: string; name?: string; options: { value: string; name?: string; description?: string }[] })[] }
type ConfigValue = { value: string; name?: string };
export const flatOptions = (o: ConfigOption | undefined): ConfigValue[] =>
  (o?.options ?? []).flatMap((x) => ('value' in x ? [x] : 'options' in x && Array.isArray(x.options) ? x.options : []));

// 会话开起来时 agent 报的设置（session/new、session/load 的结果都长这样）
interface SessionSetup {
  configOptions?: ConfigOption[];
  modes?: { currentModeId?: string; availableModes?: { id: string; name?: string }[] } | null;
  models?: { currentModelId?: string; availableModels?: { modelId: string; name?: string }[] } | null;
}

// 某一类设置项：先按 category 认，再按约定的 id 认
const findOption = (opts: ConfigOption[], kind: 'mode' | 'model' | 'thought_level') =>
  opts.find((o) => o.category === kind) ?? opts.find((o) => o.id === kind);

// 会话报的能选的模型：设置项里的优先，没有就用老的 models。value 是交给会话的写法，name 是好读的名字
export interface AcpModel { id: string; label: string }
const modelsOf = (config: ConfigOption[], legacy: SessionSetup): AcpModel[] => {
  const opt = findOption(config, 'model');
  const list = opt ? flatOptions(opt).map((v) => ({ id: v.value, label: v.name || v.value })) : (legacy.models?.availableModels ?? []).map((m) => ({ id: m.modelId, label: m.name || m.modelId }));
  return list.filter((m, i) => m.id && list.findIndex((x) => x.id === m.id) === i);
};

// 在设置项的值里找人选的那个：值一样；大小写不同；或者给的别名里有和值、名字一样的
export function pickValue(option: ConfigOption | undefined, wanted: string, aliases: string[] = []): string | null {
  const values = flatOptions(option);
  const exact = values.find((v) => v.value === wanted);
  if (exact) return exact.value;
  const names = [wanted, ...aliases].map((s) => s.toLowerCase());
  return values.find((v) => names.includes(v.value.toLowerCase()) || (v.name && names.includes(v.name.toLowerCase())))?.value ?? null;
}

// ---- 把 ACP 的工具调用说成人话 ----

interface ToolCall { toolCallId: string; title?: string; kind?: string; status?: string; rawInput?: any; locations?: { path: string; line?: number }[]; content?: any[] }

const VERBS: Record<string, string> = {
  read: '读取', edit: '编辑', delete: '删除', move: '移动', search: '搜索', execute: '运行', fetch: '打开网页', think: '思考', switch_mode: '切换模式',
};

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export function describeToolCall(t: ToolCall, cwd: string): { verb: string; target: string; meta?: string } {
  const rel = (p: string) => (isAbsolute(p) && !relative(cwd, p).startsWith('..') ? relative(cwd, p) || '.' : p);
  const input = (t.rawInput && typeof t.rawInput === 'object' ? t.rawInput : {}) as Record<string, unknown>;
  const files = (t.locations ?? []).map((l) => rel(l.path)).filter((p, i, all) => p && all.indexOf(p) === i);
  const title = t.title ?? '';
  const verb = (t.kind && VERBS[t.kind]) || '';
  switch (t.kind) {
    case 'execute': return { verb, target: str(input.command) || str(input.CommandLine) || title };
    case 'read':
    case 'delete':
    case 'move': return { verb, target: files.join('、') || title };
    case 'edit': {
      const diffs = (t.content ?? []).filter((c) => c?.type === 'diff');
      const target = files.join('、') || diffs.map((d) => rel(str(d.path))).filter(Boolean).join('、') || title;
      const isNew = diffs.length > 0 && diffs.every((d) => d.oldText == null);
      return { verb: isNew ? '新建' : verb, target, ...(diffs.length ? { meta: diffStats(diffs) } : {}) };
    }
    case 'search': return { verb, target: str(input.query) || str(input.pattern) || title };
    case 'fetch': return { verb, target: str(input.url) || title };
    default: return verb ? { verb, target: title } : { verb: title || '工具', target: files.join('、') };
  }
}

// 改了几行。ACP 给的是改前改后的全文，不是 diff：按行数一数，多出来的算加、少掉的算减（同一行改了算一加一减）
function diffStats(diffs: { oldText?: string | null; newText?: string }[]): string | undefined {
  let add = 0;
  let del = 0;
  const lines = (s: string | null | undefined) => (s ? s.split('\n').filter((l, i, all) => l || i < all.length - 1) : []);
  for (const d of diffs) {
    const before = new Map<string, number>();
    for (const l of lines(d.oldText)) before.set(l, (before.get(l) ?? 0) + 1);
    for (const l of lines(d.newText)) {
      const n = before.get(l) ?? 0;
      if (n) before.set(l, n - 1);
      else add++;
    }
    for (const n of before.values()) del += n;
  }
  return add || del ? `+${add} −${del}` : undefined;
}

const toolState = (status: string | undefined): 'running' | 'ok' | 'error' =>
  status === 'completed' ? 'ok' : status === 'failed' ? 'error' : 'running';

// 审批卡片的标题
function approvalTitle(kind: string | undefined, verb: string): { title: string; tool: string } {
  switch (kind) {
    case 'execute': return { title: '想运行一条命令', tool: 'command' };
    case 'edit':
    case 'delete':
    case 'move': return { title: '想修改文件', tool: 'fileChange' };
    case 'fetch': return { title: '想打开网页', tool: 'fetch' };
    default: return { title: verb ? `想${verb}` : '想执行一个操作', tool: kind ?? 'other' };
  }
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---- 一个会话 ----

export interface AcpSessionOptions {
  name: string; // 给人看的 agent 名字，用在提示里
  launch: AcpLaunch;
  clientVersion: string;
  // 这家 agent 的权限模式 id → 交给它的模式值。默认（第一个）必须明确设上，不跟随 agent 自己的设置
  modes: { id: string; value: string; label: string }[];
  // 思考强度 id → 可能的写法（和设置项的值或名字比）
  effortAliases?: Record<string, string[]>;
  // 认出「没登录」时给人的说法
  authHint: string;
  // 会话开起来了（说明登录是好的），顺带报它现在能选哪些模型。适配器拿去更新登录状态和模型列表，不用另外去问。
  // defaultModel：agent 自己的设置用的是哪个模型（新开的会话才知道；接着原来的会话时，当时的模型可能是人选的）
  onSetup?: (models: AcpModel[], defaultModel?: string) => void;
}

// 「没登录」：ACP 约定的错误码
const AUTH_REQUIRED = -32000;

const INIT = (clientVersion: string) => ({
  protocolVersion: 1,
  // 不替 agent 读写文件、不给它开终端：它用自己的工具干活，权限按它自己的审批走
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  clientInfo: { name: 'amotask', title: 'AMOTask', version: clientVersion },
});

// 不发消息、不调用模型，只在一个空的临时目录里开一个会话，看 agent 怎么答：
// 开得起来就是登录了，结果里有它现在能选的模型；报「没登录」就是没登录；别的情况（超时、崩了）算看不出来。
// 会话用的就是这条路，所以它说登录了，任务就真的能跑；不依赖各家命令行自己的「查登录」「列模型」命令和它们的输出格式
export async function probeAcp(o: { name: string; launch: AcpLaunch; clientVersion: string; timeoutMs?: number }): Promise<{ auth: 'ok' | 'required' | 'unknown'; models: AcpModel[]; defaultModel?: string; error?: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'amotask-acp-'));
  const conn = new AcpConnection(o.launch, dir, o.name);
  const timeout = o.timeoutMs ?? 30_000;
  try {
    const init = await conn.request<{ agentCapabilities?: { sessionCapabilities?: { close?: unknown } } }>('initialize', INIT(o.clientVersion), timeout);
    const r = await conn.request<SessionSetup & { sessionId: string }>('session/new', { cwd: realpathSync(dir), mcpServers: [] }, timeout);
    // 这个会话只是用来问一下的，agent 支持关会话就关掉，不留在它的会话列表里
    if (init?.agentCapabilities?.sessionCapabilities?.close && r?.sessionId) await conn.request('session/close', { sessionId: r.sessionId }, 5000).catch(() => {});
    const config = Array.isArray(r?.configOptions) ? r.configOptions : [];
    const models = modelsOf(config, { ...(r?.models ? { models: r.models } : {}) });
    // 新开的会话用的就是 agent 自己设置里的模型
    const current = findOption(config, 'model')?.currentValue ?? r?.models?.currentModelId;
    const def = models.find((m) => m.id === current)?.label;
    return { auth: 'ok', models, ...(def ? { defaultModel: def } : {}) };
  } catch (e) {
    if (e instanceof AcpError && e.code === AUTH_REQUIRED) return { auth: 'required', models: [] };
    return { auth: 'unknown', models: [], error: errorText(e) };
  } finally {
    await conn.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

// 发给 agent 的第一条消息和之后的每一条都走 session/prompt；ACP 不能在一轮当中插话，所以 steer 是 false
export async function startAcpSession(o: AcpSessionOptions, start: StartOptions): Promise<AgentSession> {
  if (!start.cwd) throw new Error(`${o.name} 需要在一个项目目录里干活，先给任务选一个项目`);
  // 用解析过符号链接的路径：agent 报的文件路径是真实路径，这样才能显示成相对路径
  const cwd = realpathSync(start.cwd);
  const conn = new AcpConnection(o.launch, cwd, o.name);
  const out = new EventQueue<AgentEvent>();

  let sessionId = '';
  let agentCaps: { loadSession?: boolean; promptCapabilities?: { image?: boolean }; sessionCapabilities?: { resume?: unknown } } = {};
  let config: ConfigOption[] = [];
  let legacy: SessionSetup = {};
  let initial: Record<string, string | undefined> = {}; // 开会话时 agent 自己的设置，换回「默认」时交回去
  let busy = false;
  let ended = false;
  let replaying = false; // session/load 时 agent 会把以前的对话重放一遍，这些不要
  let model = start.model && start.model !== 'default' ? start.model : null;
  let effort = start.effort && start.effort !== 'default' ? start.effort : null;
  let mode = start.permissionMode ?? null;
  let msg: { ref: string; text: string; sentAt: number } | null = null;
  let msgCount = 0;
  const tools = new Map<string, ToolCall>();
  const approvals = new Map<string, { id: number | string; options: { optionId: string; kind?: string }[] }>();

  const finish = (e?: AgentEvent) => {
    if (ended) return;
    flushMessage();
    if (e) out.push(e);
    ended = true;
    void conn.close();
    out.end();
  };
  // 一条回复说完了（后面来了别的东西，或者一轮结束）
  const flushMessage = () => {
    if (msg?.text) out.push({ type: 'message', ref: msg.ref, text: msg.text, done: true });
    msg = null;
  };
  // 还在等人的审批不再需要回答；按 ACP 的规定，取消一轮后要把等着的审批答成 cancelled
  const dropPending = () => {
    for (const [ref, a] of approvals) {
      conn.respond(a.id, { outcome: { outcome: 'cancelled' } });
      out.push({ type: 'cancelled', ref });
    }
    approvals.clear();
  };
  conn.onExit = (error) => {
    if (ended) return;
    for (const ref of approvals.keys()) out.push({ type: 'cancelled', ref });
    approvals.clear();
    finish(busy || !sessionId ? { type: 'turn', outcome: 'failed', error } : undefined);
  };

  const modelLabel = () => {
    const opt = findOption(config, 'model');
    if (opt?.currentValue) return flatOptions(opt).find((v) => v.value === opt.currentValue)?.name ?? opt.currentValue;
    const id = legacy.models?.currentModelId;
    return id ? legacy.models?.availableModels?.find((m) => m.modelId === id)?.name ?? id : undefined;
  };
  const reportSession = () => {
    const m = modelLabel();
    out.push({ type: 'session', sessionRef: sessionId, ...(m ? { model: m } : {}) });
  };

  conn.onNotify = (method, p) => {
    if (method !== 'session/update' || replaying || (sessionId && p?.sessionId !== sessionId)) return;
    const u = p.update ?? {};
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': {
        const text = u.content?.type === 'text' ? str(u.content.text) : '';
        if (!text) return;
        if (msg && u.messageId && msg.ref !== u.messageId) flushMessage();
        msg ??= { ref: str(u.messageId) || `m${++msgCount}`, text: '', sentAt: 0 };
        msg.text += text;
        // 每个片段都落库太频繁，隔一小段时间发一次；完整的在说完时补上
        if (Date.now() - msg.sentAt >= 80) {
          msg.sentAt = Date.now();
          out.push({ type: 'message', ref: msg.ref, text: msg.text, done: false });
        }
        return;
      }
      case 'tool_call':
      case 'tool_call_update': {
        flushMessage();
        const prev = tools.get(u.toolCallId);
        const t: ToolCall = { ...prev, ...Object.fromEntries(Object.entries(u).filter(([, v]) => v != null)), toolCallId: u.toolCallId };
        tools.set(t.toolCallId, t);
        if (t.kind === 'think') return; // 想一想不算工具调用
        out.push({ type: 'tool', ref: t.toolCallId, ...describeToolCall(t, cwd), state: toolState(t.status) });
        return;
      }
      case 'config_option_update':
        if (Array.isArray(u.configOptions)) {
          const before = modelLabel();
          config = u.configOptions;
          if (modelLabel() !== before) reportSession();
          o.onSetup?.(modelsOf(config, legacy));
        }
        return;
      case 'current_mode_update':
        if (legacy.modes) legacy.modes.currentModeId = u.currentModeId;
        return;
      default:
        // 思考过程、计划、可用的斜杠命令等先不展示
        return;
    }
  };

  conn.onRequest = (id, method, p) => {
    if (method !== 'session/request_permission') {
      // 读写文件、开终端都没声明支持，agent 不该来要；来了就明确拒绝
      conn.fail(id, -32601, `AMOTask 不支持 ${method}`);
      return;
    }
    flushMessage();
    const ref = `p${id}`;
    const t: ToolCall = { ...tools.get(p.toolCall?.toolCallId), ...Object.fromEntries(Object.entries(p.toolCall ?? {}).filter(([, v]) => v != null)) } as ToolCall;
    if (t.toolCallId) tools.set(t.toolCallId, t);
    const d = describeToolCall(t, cwd);
    const { title, tool } = approvalTitle(t.kind, (t.kind && VERBS[t.kind]) || '');
    approvals.set(ref, { id, options: p.options ?? [] });
    // 不提供「本次会话内总是允许」：ACP 的 allow_always 会不会写进 agent 自己的设置文件说不准，不能保证只在这次会话里
    out.push({ type: 'approval', ref, tool, title, command: d.target || t.title || title, ...(t.title && t.title !== d.target ? { detail: t.title } : {}) });
  };

  // 交一个设置给 agent。用设置项（session/set_config_option）；agent 只有老的 modes / models 时用 set_mode / set_model
  const setOption = async (kind: 'mode' | 'model' | 'thought_level', value: string) => {
    const opt = findOption(config, kind);
    if (opt) {
      if (opt.currentValue === value) return;
      const r = await conn.request<{ configOptions?: ConfigOption[] }>('session/set_config_option', { sessionId, configId: opt.id, value });
      if (Array.isArray(r?.configOptions)) config = r.configOptions;
      else opt.currentValue = value;
      return;
    }
    if (kind === 'mode' && legacy.modes) {
      if (legacy.modes.currentModeId === value) return;
      await conn.request('session/set_mode', { sessionId, modeId: value });
      legacy.modes.currentModeId = value;
      return;
    }
    if (kind === 'model' && legacy.models) {
      if (legacy.models.currentModelId === value) return;
      await conn.request('session/set_model', { sessionId, modelId: value });
      legacy.models.currentModelId = value;
      return;
    }
    throw new AcpError(`${o.name} 没有这个设置`);
  };
  const values = (kind: 'mode' | 'model' | 'thought_level'): ConfigOption | undefined => {
    const opt = findOption(config, kind);
    if (opt) return opt;
    if (kind === 'mode' && legacy.modes) return { id: 'mode', options: (legacy.modes.availableModes ?? []).map((m) => ({ value: m.id, ...(m.name ? { name: m.name } : {}) })) };
    if (kind === 'model' && legacy.models) return { id: 'model', options: (legacy.models.availableModels ?? []).map((m) => ({ value: m.modelId, ...(m.name ? { name: m.name } : {}) })) };
    return undefined;
  };

  // 权限模式必须设上：不设的话 agent 会按用户自己的设置（可能是自动放行）干活，审批卡片就不出现了。设不上就不开始
  const applyMode = async () => {
    const choice = o.modes.find((m) => m.id === mode) ?? o.modes[0]!;
    const value = pickValue(values('mode'), choice.value);
    const current = findOption(config, 'mode')?.currentValue ?? legacy.modes?.currentModeId;
    if (!value) {
      if (!values('mode') && choice === o.modes[0]) return; // agent 不报模式：只能按它自己的审批来
      throw new AcpError(`${o.name} 没有「${choice.label}」这个模式${current ? `（现在是 ${current}）` : ''}，为了不让它自己放行操作，没有开始`);
    }
    try {
      await setOption('mode', value);
    } catch (e) {
      throw new AcpError(`没能把 ${o.name} 设成「${choice.label}」（${errorText(e)}），为了不让它自己放行操作，没有开始`);
    }
  };
  const applyModel = async (quiet = false) => {
    const target = model ?? initial.model;
    if (!target) return;
    const value = pickValue(values('model'), target) ?? (model ? prefixMatch(values('model'), model) : null);
    if (!value) {
      if (!quiet) out.push({ type: 'notice', text: `${o.name} 现在不能选 ${target} 这个模型，用它自己的设置。` });
      return;
    }
    const before = modelLabel();
    await setOption('model', value);
    if (modelLabel() !== before) reportSession();
  };
  const applyEffort = async (quiet = false) => {
    const opt = findOption(config, 'thought_level');
    const target = effort ? pickValue(opt, effort, o.effortAliases?.[effort]) : initial.thought_level ?? null;
    if (!target) {
      if (effort && !quiet) out.push({ type: 'notice', text: `${o.name} 的这个模型不能选思考强度，用它自己的设置。` });
      return;
    }
    await setOption('thought_level', target);
  };

  const adopt = (r: SessionSetup | undefined) => {
    config = Array.isArray(r?.configOptions) ? r!.configOptions : [];
    legacy = { ...(r?.modes ? { modes: { ...r.modes } } : {}), ...(r?.models ? { models: { ...r.models } } : {}) };
    initial = {
      model: findOption(config, 'model')?.currentValue ?? legacy.models?.currentModelId,
      thought_level: findOption(config, 'thought_level')?.currentValue,
    };
  };

  // 开会话：接着原来的对话，接不上就重新开始并说明
  const ready = (async () => {
    const init = await conn.request<{ protocolVersion?: number; agentCapabilities?: typeof agentCaps }>('initialize', INIT(o.clientVersion), 30_000);
    agentCaps = init?.agentCapabilities ?? {};
    const base = { cwd, mcpServers: [] };
    let opened: SessionSetup | undefined;
    if (start.resume) {
      const how = agentCaps.sessionCapabilities?.resume ? 'session/resume' : agentCaps.loadSession ? 'session/load' : null;
      if (!how) out.push({ type: 'notice', text: `${o.name} 不支持接着原来的对话，已经重新开始。它不记得前面的内容。` });
      else {
        replaying = how === 'session/load';
        try {
          opened = (await conn.request<SessionSetup>(how, { sessionId: start.resume, ...base })) ?? {};
          sessionId = start.resume;
        } catch (e) {
          out.push({ type: 'notice', text: `没能接上 ${o.name} 原来的对话（${errorText(e)}），已经重新开始。它不记得前面的内容。` });
        } finally {
          replaying = false;
        }
      }
    }
    let fresh = false;
    if (!sessionId) {
      const r = await conn.request<SessionSetup & { sessionId: string }>('session/new', base);
      sessionId = r.sessionId;
      opened = r;
      fresh = true;
    }
    adopt(opened);
    await applyMode();
    await applyModel().catch((e) => out.push({ type: 'notice', text: `没能换成选的模型（${errorText(e)}），用 ${o.name} 自己的设置。` }));
    await applyEffort().catch((e) => out.push({ type: 'notice', text: `没能设上思考强度（${errorText(e)}），用 ${o.name} 自己的设置。` }));
    reportSession();
    const all = modelsOf(config, legacy);
    o.onSetup?.(all, fresh ? all.find((m) => m.id === initial.model)?.label : undefined);
  })();

  const prompt = (text: string, images: ImageInput[] = []) => {
    const blocks: unknown[] = [];
    if (images.length) {
      if (agentCaps.promptCapabilities?.image) blocks.push(...images.map((i) => ({ type: 'image', mimeType: i.mediaType, data: i.data })));
      else out.push({ type: 'notice', text: `${o.name} 不收图片，这条消息里的图片没有发给它。` });
    }
    blocks.push({ type: 'text', text });
    return blocks;
  };

  const turnError = (e: unknown) => (e instanceof AcpError && e.code === AUTH_REQUIRED ? o.authHint : errorText(e));

  const runTurn = (text: string, images?: ImageInput[]) => {
    busy = true;
    return (async () => {
      try {
        await ready;
      } catch (e) {
        busy = false;
        // 会话都没开起来：这个进程用不了了，下次发消息会重新起一个
        return finish({ type: 'turn', outcome: 'failed', error: turnError(e) });
      }
      try {
        const r = await conn.request<{ stopReason?: string }>('session/prompt', { sessionId, prompt: prompt(text, images) }, 0);
        flushMessage();
        dropPending();
        busy = false;
        switch (r?.stopReason) {
          case 'cancelled': out.push({ type: 'turn', outcome: 'interrupted' }); break;
          case 'refusal': out.push({ type: 'turn', outcome: 'failed', error: `${o.name} 拒绝了这个请求` }); break;
          case 'max_tokens':
          case 'max_turn_requests':
            out.push({ type: 'notice', text: `${o.name} 这一轮到了上限，停在这里了。需要的话发「继续」。` });
            out.push({ type: 'turn', outcome: 'done' });
            break;
          default: out.push({ type: 'turn', outcome: 'done' });
        }
      } catch (e) {
        if (ended) return;
        flushMessage();
        dropPending();
        busy = false;
        out.push({ type: 'turn', outcome: 'failed', error: turnError(e) });
      }
    })();
  };
  void runTurn(start.prompt, start.images);

  // 会话中途换设置：等会话开起来再交，交不上就在会话里说一句
  const later = (fn: () => Promise<void>, what: string) =>
    ready.then(fn).catch((e) => {
      if (!ended && sessionId) out.push({ type: 'notice', text: `没能${what}（${errorText(e)}）。` });
    });

  return {
    events: out,
    async send(text, images) {
      if (busy) throw new Error(`${o.name} 还在干活，等这一轮结束再发`);
      void runTurn(text, images);
    },
    async setModel(m) {
      model = m && m !== 'default' ? m : null;
      await later(() => applyModel(), '换模型');
    },
    async setPermissionMode(m) {
      mode = m;
      await later(applyMode, '换权限模式');
    },
    async setEffort(e) {
      effort = e && e !== 'default' ? e : null;
      await later(() => applyEffort(), '换思考强度');
    },
    async respond(ref, decision, opts) {
      const a = approvals.get(ref);
      if (!a) throw new Error(`没有等待中的审批 ${ref}`);
      approvals.delete(ref);
      const want = decision === 'approve' ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always'];
      const option = want.map((k) => a.options.find((x) => x.kind === k)).find(Boolean);
      conn.respond(a.id, option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : { outcome: { outcome: 'cancelled' } });
      // ACP 的拒绝不带理由，一轮当中也不能插话
      if (decision === 'deny' && opts?.note?.trim()) out.push({ type: 'notice', text: `${o.name} 收不到拒绝的理由。这一轮结束后，可以把理由作为下一条消息发给它。` });
    },
    async answer() {
      throw new Error(`${o.name} 不会向人提问`);
    },
    async interrupt() {
      if (!busy) return void out.push({ type: 'turn', outcome: 'interrupted' });
      await ready.catch(() => {});
      if (sessionId) conn.notify('session/cancel', { sessionId });
      dropPending();
    },
    async dispose() {
      finish();
      await conn.close();
    },
  };
}

// 模型 id 带着思考强度的后缀（gemini-4-neon-high），设置项里只有不带后缀的（gemini-4-neon）：认最长的前缀
function prefixMatch(option: ConfigOption | undefined, wanted: string): string | null {
  const hit = flatOptions(option).filter((v) => wanted.startsWith(`${v.value}-`)).sort((a, b) => b.value.length - a.value.length)[0];
  return hit?.value ?? null;
}
