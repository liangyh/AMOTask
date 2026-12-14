import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import type { Answer, Question } from '@amotask/protocol';
import { EventQueue, type AgentAdapter, type AgentAvailability, type AgentEvent, type AgentSession, type ImageInput, type ModeChoice, type ModelChoice, type StartOptions } from './types';
import { compareVersions, EFFORT_LEVELS, findProgram, firstLine, isRepo, runInTerminal, stripAnsi, subdirs } from './util';

// Codex 适配器：驱动本机装好的 Codex（`codex app-server`，Codex 自己的桌面版和编辑器插件用的也是它），用的是用户自己的登录。
// 通信是一行一条的 JSON-RPC：我们发请求（开线程、开一轮、插话、中断），Codex 发通知（消息、工具调用、一轮结束），
// 要人拍板时 Codex 反过来发请求（批准命令、批准改文件、要更多权限、向人提问），我们等人答了再回。
// Codex 特有的东西都关在这个文件里，翻译成归一化事件再出去。

// ---- 找 codex、拉起 codex ----

export function findCodex(explicit?: string): string | null {
  // 明确指定了就只认它（测试里指向假 Codex，找不到也不能退回去用真的）
  if (explicit) return existsSync(explicit) ? explicit : null;
  const win = process.platform === 'win32';
  const { APPDATA: appData, LOCALAPPDATA: local } = process.env;
  const extra = win ? [
    ...(appData ? [join(appData, 'npm')] : []),
    ...(local ? [join(local, 'Programs', 'OpenAI', 'Codex', 'bin')] : []), // 官方安装脚本（install.ps1）装的
  ] : [];
  // 命令行版优先；都没有时，用桌面版自带的那一份（只装了桌面版的电脑）
  return findProgram(win ? ['codex.exe', 'codex.cmd'] : ['codex'], extra, [process.env.CODEX_EXECUTABLE]) ?? desktopCodex();
}

// 这台电脑上桌面版自带的 Codex，没有给 null
const desktopCodex = () => (process.platform === 'darwin' ? findDesktopCodex() : process.platform === 'win32' ? findWindowsDesktopCodex() : null);

// Windows 上的 Codex 桌面版（应用商店装的 OpenAI.Codex）：程序本身在 WindowsApps 里，外部程序不方便直接执行；
// 但桌面版会把自带的 codex.exe 连同它要用的几个小程序拷到 %LOCALAPPDATA%\OpenAI\Codex\bin\<哈希>\，更新后多出一个新目录。
// 挑版本号最新的那个：每份跑一次 --version。不按修改时间挑，因为拷贝时会保留原来的修改时间，比的其实是打包时间，
// 桌面版降级或者以后拷贝时不保留时间就会挑错。问不出版本的排在后面，它们之间再按修改时间。
// 这是桌面版内部的安装结构，没有公开承诺过，以后可能会变。登录和桌面版共用（都在 ~/.codex 里）
export function findWindowsDesktopCodex(env: { LOCALAPPDATA?: string } = process.env, versionOf: (exe: string) => string | null = cachedCodexVersion): string | null {
  if (!env.LOCALAPPDATA) return null;
  const root = join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
  const found = subdirs(root)
    .map((d) => join(root, d, 'codex.exe'))
    .filter((f) => existsSync(f))
    .map((f) => ({ f, version: versionOf(f), mtime: mtimeOf(f) }));
  found.sort((a, b) =>
    (a.version && b.version ? compareVersions(b.version, a.version) : Number(!!b.version) - Number(!!a.version)) || b.mtime - a.mtime);
  return found[0]?.f ?? null;
}

const mtimeOf = (f: string) => {
  try {
    return statSync(f).mtimeMs;
  } catch {
    return 0;
  }
};

// 问一份 codex.exe 的版本号（codex --version 输出「codex-cli 0.167.0-alpha.3.2」）。
// findCodex 每次开会话、要模型列表都会调，所以按「路径 + 修改时间」记下来，同一份程序只问一次
const versions = new Map<string, string | null>();
function cachedCodexVersion(exe: string): string | null {
  const key = `${exe}|${mtimeOf(exe)}`;
  if (!versions.has(key)) {
    let v: string | null = null;
    try {
      const out = execFileSync(exe, ['--version'], { encoding: 'utf8', timeout: 8000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      v = /(\d+\.\d+\.\d+\S*)/.exec(out)?.[1] ?? null;
    } catch { /* 跑不起来就当问不出版本 */ }
    versions.set(key, v);
  }
  return versions.get(key) ?? null;
}

// macOS 上 ChatGPT 桌面版自带的 Codex：ChatGPT.app/Contents/Resources/codex-cli/ 是一个完整的 Codex 包，
// 包里的 codex-package.json 写明入口（现在是 bin/codex，一个 sh 小脚本，转去执行包里的原生程序）。
// 这是桌面版内部的安装结构，没有公开承诺过，以后可能会变。登录和桌面版共用（都在 ~/.codex 里）
export function findDesktopCodex(appDirs = ['/Applications', join(homedir(), 'Applications')]): string | null {
  for (const apps of appDirs) {
    const pkg = join(apps, 'ChatGPT.app', 'Contents', 'Resources', 'codex-cli');
    let entry = join('bin', 'codex');
    try {
      const m = JSON.parse(readFileSync(join(pkg, 'codex-package.json'), 'utf8')) as { entrypoint?: unknown };
      if (typeof m.entrypoint === 'string' && m.entrypoint && !isAbsolute(m.entrypoint)) entry = m.entrypoint;
    } catch { /* 没有清单就按现在的结构找 */ }
    const exe = join(pkg, entry);
    if (existsSync(exe)) return exe;
  }
  return null;
}


// 用 npm 装的 codex 是一个 node 脚本（bin/codex.js），它做的事只是按平台找到包里自带的原生程序，再把参数原样交过去。
// 适配器照同样的规则直接找到原生程序启动：不需要系统的 node（从桌面应用拉起的 Host 往往找不到），
// 也不用把「把 Electron 当 Node 用」的环境变量传下去（它会一路传给 agent 跑的命令）。
const TRIPLES: Record<string, string> = {
  'darwin-arm64': 'aarch64-apple-darwin', 'darwin-x64': 'x86_64-apple-darwin',
  'win32-x64': 'x86_64-pc-windows-msvc', 'win32-arm64': 'aarch64-pc-windows-msvc',
  'linux-x64': 'x86_64-unknown-linux-musl', 'linux-arm64': 'aarch64-unknown-linux-musl',
};
function nativeCodex(script: string): { command: string; env: Record<string, string> } | null {
  const key = `${process.platform}-${process.arch}`;
  const triple = TRIPLES[key];
  if (!triple) return null;
  let root: string;
  try {
    root = realpathSync(join(dirname(script), '..'));
  } catch {
    return null;
  }
  const exe = process.platform === 'win32' ? 'codex.exe' : 'codex';
  const pkg = `codex-${key}`;
  const found = [
    join(root, 'node_modules', '@openai', pkg, 'vendor', triple, 'bin', exe), // 装在 codex 包自己的 node_modules 里
    join(root, '..', pkg, 'vendor', triple, 'bin', exe), // 和 codex 包并排（被提升了）
    join(root, 'vendor', triple, 'bin', exe), // 老版本放在包里
  ].find((f) => existsSync(f));
  // 和 codex.js 一样告诉它是 npm 装的，它提示更新时才会给对的命令
  return found ? { command: found, env: { CODEX_MANAGED_PACKAGE_ROOT: root, CODEX_MANAGED_BY_NPM: '1' } } : null;
}

type Launch = { command: string; args: string[]; env?: NodeJS.ProcessEnv };
export function launchSpec(exe: string): Launch {
  let real = exe;
  try {
    real = realpathSync(exe);
  } catch { /* 用原路径 */ }
  // npm 在 Windows 上装的是 codex.cmd，它再去跑旁边 node_modules 里的脚本；不经过 shell 跑不了 .cmd，所以直接找脚本
  const script = /\.[cm]?js$/i.test(real) ? real
    : process.platform === 'win32' && /\.cmd$/i.test(exe) ? join(dirname(exe), 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
    : firstLine(real, 128)?.match(/^#!.*\bnode\b/) ? real
    : null;
  if (!script) return { command: exe, args: [] };
  const native = nativeCodex(script);
  if (native) return { command: native.command, args: [], env: { ...process.env, ...native.env } };
  // 找不到原生程序（包的结构变了，或者这是别的 node 脚本）：用 Host 自己的运行时去跑脚本。
  // 在 Electron 里时只给这一个子进程打开「当 Node 用」
  return { command: process.execPath, args: [script], ...(process.versions.electron ? { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } } : {}) };
}

const run = (exe: string, args: string[], timeout = 8000) =>
  new Promise<{ ok: boolean; out: string }>((resolve) => {
    const spec = launchSpec(exe);
    execFile(spec.command, [...spec.args, ...args], { timeout, windowsHide: true, ...(spec.env ? { env: spec.env } : {}) }, (err, stdout, stderr) => resolve({ ok: !err, out: stripAnsi(`${stdout}\n${stderr}`).trim() }));
  });

// ---- JSON-RPC ----

interface RpcMessage { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { code?: number; message?: string } }

class RpcError extends Error {}

// 一个 codex app-server 进程
class AppServer {
  private readonly proc: ChildProcess;
  private next = 0;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private readonly stderr: string[] = [];
  private closed = false;
  // 进程真的退出了（或者根本没起来）
  private readonly exited: Promise<void>;
  onNotify: (method: string, params: any) => void = () => {};
  onRequest: (id: number | string, method: string, params: any) => void = () => {};
  onExit: (error: string) => void = () => {};

  constructor(exe: string, cwd: string) {
    const spec = launchSpec(exe);
    this.proc = spawn(spec.command, [...spec.args, 'app-server'], { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...(spec.env ? { env: spec.env } : {}) });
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
      for (const p of this.pending.values()) p.reject(new RpcError(error));
      this.pending.clear();
      this.onExit(error);
    };
    this.exited = new Promise((resolve) => {
      this.proc.on('error', (e) => (gone(`Codex 没能启动：${e.message}`), resolve()));
      this.proc.on('exit', (code, signal) => (gone(`Codex 意外退出了（${signal ?? `退出码 ${code}`}）`), resolve()));
    });
  }

  // 最近几行出错信息，配置警告之类的不算
  tail(): string {
    return this.stderr.filter((l) => /error|fail|panic/i.test(l) && !/unrecognized configuration/i.test(l)).slice(-3).join(' ').trim();
  }

  private receive(line: string) {
    let m: RpcMessage;
    try {
      m = JSON.parse(line) as RpcMessage;
    } catch {
      return;
    }
    if (m.method && m.id !== undefined) return this.onRequest(m.id, m.method, m.params);
    if (m.method) return this.onNotify(m.method, m.params);
    if (typeof m.id === 'number') {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.reject(new RpcError(m.error.message ?? `Codex 返回了错误 ${m.error.code ?? ''}`));
      else p.resolve(m.result);
    }
  }

  private write(m: RpcMessage) {
    if (!this.closed) this.proc.stdin!.write(`${JSON.stringify(m)}\n`);
  }

  request<T = any>(method: string, params: unknown, timeoutMs = 120_000): Promise<T> {
    if (this.closed) return Promise.reject(new RpcError('Codex 已经退出了'));
    const id = ++this.next;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcError(`Codex 没有及时回应 ${method}`));
      }, timeoutMs);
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

  async initialize(version: string) {
    await this.request('initialize', {
      clientInfo: { name: 'amotask', title: 'AMOTask', version },
      // 提问（request_user_input）还是实验接口，要声明才收得到
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
        // 这些通知量大又用不上：命令输出、推理过程、用量
        optOutNotificationMethods: [
          'item/commandExecution/outputDelta', 'item/fileChange/outputDelta', 'item/reasoning/textDelta', 'item/reasoning/summaryTextDelta',
          'item/reasoning/summaryPartAdded', 'thread/tokenUsage/updated', 'rawResponseItem/completed', 'rawResponse/completed',
        ],
      },
    }, 30_000);
    this.notify('initialized');
  }

  // 关掉进程，等它真的退出再返回：进程的工作目录在任务的 worktree 里，
  // Windows 上它没退出之前，worktree 删不掉
  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.proc.stdin!.end(); // stdio 断开后 app-server 自己会退出
    }
    if (this.proc.exitCode !== null || this.proc.signalCode !== null) return;
    const kill = setTimeout(() => this.proc.kill(), 2000);
    const giveUp = new Promise<void>((r) => setTimeout(r, 5000).unref());
    await Promise.race([this.exited, giveUp]);
    clearTimeout(kill);
  }
}

// ---- 权限模式 ----

// AMOTask 的默认是「每次询问」，和 Claude Code 一样明确写出来，不跟随 Codex 自己的设置（那可能是自动放行）。
// 不提供跳过所有审批、不加沙箱的模式：审批是这个应用的核心
const MODES: ModeChoice[] = [
  { id: 'ask', label: '每次询问', description: '改文件、跑命令之前都问你；只看不改的命令直接跑' },
  { id: 'auto', label: '工作目录里自动干活', description: '在沙箱里改工作目录的文件、跑命令，不问你；要联网或动工作目录以外的东西时再问' },
  { id: 'readOnly', label: '只读', description: '只看不改；要改文件或跑会改东西的命令时问你' },
];

const policyOf = (mode: string | null | undefined) =>
  mode === 'auto' ? { approvalPolicy: 'on-request', sandbox: 'workspace-write' as const }
  : mode === 'readOnly' ? { approvalPolicy: 'on-request', sandbox: 'read-only' as const }
  : { approvalPolicy: 'untrusted', sandbox: 'workspace-write' as const };

const sandboxPolicy = (sandbox: 'workspace-write' | 'read-only') =>
  sandbox === 'read-only' ? { type: 'readOnly', networkAccess: false } : { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };

// ---- 模型 ----

interface CodexModel { id: string; model: string; displayName: string; description: string; hidden: boolean; isDefault: boolean }

// Codex 给的模型列表整理成界面用的：「默认」写明它现在指向哪个模型（用户在 Codex 配置里设的，没设就是 Codex 标的默认），
// 它指向的那个模型不再单独列一遍；藏起来的不列
export function normalizeCodexModels(rows: CodexModel[], configured: string | null): ModelChoice[] {
  const visible = rows.filter((r) => !r.hidden);
  const target = configured ?? visible.find((r) => r.isDefault)?.model ?? null;
  const def = visible.find((r) => r.model === target || r.id === target);
  const seen = new Set<string>();
  const rest: ModelChoice[] = [];
  for (const r of visible) {
    if (r === def || seen.has(r.model)) continue;
    seen.add(r.model);
    rest.push({ id: r.model, label: r.displayName || r.model, description: r.description, main: true });
  }
  return [{ id: 'default', label: def?.displayName ?? target ?? '', description: def?.description ?? '', isDefault: true, main: true }, ...rest];
}

// ---- 把 Codex 的条目说成人话 ----

interface CommandAction { type: string; command?: string; name?: string; path?: string | null; query?: string | null }
interface Change { path: string; kind: { type: string }; diff: string }
type ThreadItem = { type: string; id: string; [k: string]: any };

// zsh -lc '…' 这类包装去掉，只显示里面的命令。Codex 给的是按 shell 规则加过引号的整串，
// 里面的引号要按 shell 的规则还原（'"'"' 是一个单引号）；看不懂的就原样显示
export function unwrapShell(cmd: string): string {
  const m = /^(?:\S*\/)?(?:ba|z)?sh -l?c ([\s\S]+)$/.exec(cmd);
  return (m && shellWord(m[1]!)) || cmd;
}

// 解析一个 shell 词：单引号、双引号、反斜杠，可以连着写。不止一个词就不认
function shellWord(s: string): string | null {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end < 0) return null;
      out += s.slice(i + 1, end);
      i = end + 1;
    } else if (c === '"') {
      i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && i + 1 < s.length && '"\\$`'.includes(s[i + 1]!)) i++;
        out += s[i];
        i++;
      }
      if (i >= s.length) return null;
      i++;
    } else if (c === '\\') {
      out += s[i + 1] ?? '';
      i += 2;
    } else if (/\s/.test(c)) return null;
    else {
      out += c;
      i++;
    }
  }
  return out;
}
const unwrap = unwrapShell;

function describeCommand(item: ThreadItem, cwd: string): { verb: string; target: string } {
  const actions = (item.commandActions ?? []) as CommandAction[];
  const rel = (p: string | null | undefined) => (p && isAbsolute(p) && !relative(cwd, p).startsWith('..') ? relative(cwd, p) || '.' : p ?? '');
  if (actions.length && actions.every((a) => a.type === 'read')) return { verb: '读取', target: actions.map((a) => a.name || rel(a.path)).join('、') };
  if (actions.length === 1 && actions[0]!.type === 'listFiles') return { verb: '列出文件', target: rel(actions[0]!.path) };
  if (actions.length === 1 && actions[0]!.type === 'search') return { verb: '搜索', target: actions[0]!.query ?? '' };
  if (actions.length === 1 && actions[0]!.command) return { verb: '运行', target: actions[0]!.command };
  return { verb: '运行', target: unwrap(String(item.command ?? '')) };
}

// 改了几行：新文件整个算加，删掉的整个算减，修改的数 diff 里的 + 和 -
function lineStats(changes: Change[]): string | undefined {
  let add = 0;
  let del = 0;
  for (const c of changes) {
    const lines = c.diff.split('\n').filter((l, i, all) => l || i < all.length - 1);
    if (c.kind.type === 'add') add += lines.length;
    else if (c.kind.type === 'delete') del += lines.length;
    else for (const l of lines) {
      if (l.startsWith('+') && !l.startsWith('+++')) add++;
      else if (l.startsWith('-') && !l.startsWith('---')) del++;
    }
  }
  return add || del ? `+${add} −${del}` : undefined;
}

function describeItem(item: ThreadItem, cwd: string): { verb: string; target: string; meta?: string } | null {
  const rel = (p: string) => (isAbsolute(p) && !relative(cwd, p).startsWith('..') ? relative(cwd, p) : p);
  switch (item.type) {
    case 'commandExecution': return describeCommand(item, cwd);
    case 'fileChange': {
      const changes = (item.changes ?? []) as Change[];
      const verb = changes.length && changes.every((c) => c.kind.type === 'add') ? '新建' : changes.length && changes.every((c) => c.kind.type === 'delete') ? '删除' : '编辑';
      return { verb, target: changes.map((c) => rel(c.path)).join('、'), meta: lineStats(changes) };
    }
    case 'mcpToolCall': return { verb: `${item.server}.${item.tool}`, target: '' };
    case 'dynamicToolCall': return { verb: String(item.tool), target: '' };
    case 'webSearch': return { verb: item.action?.type === 'openPage' ? '打开网页' : '搜索网页', target: item.action?.url ?? item.query ?? '' };
    case 'imageView': return { verb: '查看图片', target: rel(String(item.path ?? '')) };
    case 'collabAgentToolCall': return { verb: '交给子 agent', target: String(item.prompt ?? '').split('\n')[0]!.slice(0, 80) };
    default: return null;
  }
}

function toolState(item: ThreadItem, completed: boolean): 'running' | 'ok' | 'error' {
  if (!completed) return 'running';
  if (item.status === 'failed' || item.status === 'declined' || item.success === false || item.error) return 'error';
  if (typeof item.exitCode === 'number' && item.exitCode !== 0) return 'error';
  return 'ok';
}

// 要更多权限：说清楚要的是什么
function describePermissions(p: { network?: { enabled?: boolean | null } | null; fileSystem?: { read?: string[] | null; write?: string[] | null } | null }): string {
  const parts: string[] = [];
  if (p.network?.enabled) parts.push('联网');
  if (p.fileSystem?.write?.length) parts.push(`写入 ${p.fileSystem.write.join('、')}`);
  if (p.fileSystem?.read?.length) parts.push(`读取 ${p.fileSystem.read.join('、')}`);
  return parts.join('；') || '更多权限';
}
// 要多少给多少（去掉空的字段）
const granted = (p: Record<string, unknown>) => Object.fromEntries(Object.entries(p).filter(([, v]) => v != null));

const short = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const textInput = (text: string, images: ImageInput[] = []) => [
  ...images.map((i) => ({ type: 'image', url: `data:${i.mediaType};base64,${i.data}` })),
  { type: 'text', text, text_elements: [] },
];

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---- 最近打开过的仓库：Codex 每个会话的记录文件第一行写着工作目录 ----

function recentFromSessions(): string[] {
  const root = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');
  const desc = (dir: string) => {
    try {
      return readdirSync(dir).sort().reverse();
    } catch {
      return [];
    }
  };
  const out: string[] = [];
  let scanned = 0;
  // sessions/年/月/日/rollout-….jsonl，从最新的往前看
  for (const y of desc(root)) for (const m of desc(join(root, y))) for (const d of desc(join(root, y, m))) {
    for (const f of desc(join(root, y, m, d)).filter((n) => n.endsWith('.jsonl'))) {
      if (out.length >= 8 || scanned++ > 300) return out;
      try {
        const cwd = (JSON.parse(firstLine(join(root, y, m, d, f)) ?? '') as { payload?: { cwd?: unknown } }).payload?.cwd;
        if (typeof cwd === 'string' && isAbsolute(cwd) && !out.includes(cwd) && isRepo(cwd)) out.push(cwd);
      } catch { /* 看不懂的记录跳过 */ }
    }
  }
  return out;
}

// ---- 适配器 ----

const DENIED_NOTE = (note: string) => `我拒绝了刚才那个操作，原因：${note}`;

// Codex 配置里是不是指定了别的模型服务（公司自建的 API 网关、Azure、本地模型这些），是的话给出它的名字。
// 这种用法不用登录 ChatGPT 账号，codex login status 会说「Not logged in」，但 Codex 是能用的：
// 桌面版、命令行和我们拉起的 app-server 读的是同一份配置（CODEX_HOME，默认 ~/.codex）。
// 只认 config.toml 顶层的 model_provider（或者顶层 profile 指向的那一组里的），而且要有对应的 [model_providers.<名字>]
export function codexCustomProvider(home = process.env.CODEX_HOME || join(homedir(), '.codex')): string | null {
  let text: string;
  try {
    text = readFileSync(join(home, 'config.toml'), 'utf8');
  } catch {
    return null;
  }
  // 够用的 TOML 读法：按 [段名] 分段，每段里只取「键 = "字符串"」
  const sections = new Map<string, Map<string, string>>([['', new Map()]]);
  let current = sections.get('')!;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const head = /^\[\s*([^\[\]]+?)\s*\]\s*(#.*)?$/.exec(line);
    if (head) {
      const name = head[1]!.replace(/["']/g, '').replace(/\s*\.\s*/g, '.');
      current = sections.get(name) ?? new Map();
      sections.set(name, current);
      continue;
    }
    const kv = /^([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(line);
    if (kv) current.set(kv[1]!, kv[2] ?? kv[3] ?? '');
  }
  const top = sections.get('')!;
  const profile = top.get('profile');
  const provider = (profile ? sections.get(`profiles.${profile}`)?.get('model_provider') : undefined) ?? top.get('model_provider');
  return provider && provider !== 'openai' && sections.has(`model_providers.${provider}`) ? provider : null;
}

export function createCodexAdapter(opts: { executable?: string; clientVersion?: string } = {}): AgentAdapter {
  const version = opts.clientVersion ?? '0.0.0';
  return {
    id: 'codex',
    label: 'Codex',
    // models 是备用的：平时模型列表向 Codex 实时要（listModels）
    capabilities: { needsProject: true, questions: true, resume: true, steer: true, images: true, models: ['default'], permissionModes: MODES, efforts: EFFORT_LEVELS },

    async probe(): Promise<AgentAvailability> {
      const exe = findCodex(opts.executable);
      if (!exe) return { installed: false, detail: '没有找到 Codex。装好并登录后重启 AMOTask。' };
      // codex login status：登录了退出码是 0，并说明是用账号还是 API key
      const [v, s] = await Promise.all([run(exe, ['--version']), run(exe, ['login', 'status'])]);
      const ver = /(\d+\.\d+\.\d+\S*)/.exec(v.out)?.[1];
      // 没登录账号，但配置里指定了别的模型服务（API 网关）：算能用，走的是 API 渠道
      const gateway = s.ok ? null : codexCustomProvider();
      const login = gateway ? 'apiKey' : !s.ok ? 'none' : /api key/i.test(s.out) ? 'apiKey' : 'subscription';
      // 用的是 ChatGPT 桌面版自带的程序时，终端里没有 codex 这个命令：让人在桌面版里登录，或者给完整路径
      const desktop = exe === desktopCodex();
      const app = process.platform === 'win32' ? 'Codex 桌面版' : 'ChatGPT 桌面版';
      const howToLogin = desktop ? `在${app}里登录 Codex，或者${runInTerminal(exe, 'login')} 登录一次，再重启 AMOTask` : '在终端里运行 codex login 登录一次，再重启 AMOTask';
      const source = desktop ? `${app}自带的 Codex（${exe}）` : `本机的 Codex（${exe}）`;
      return { installed: true, ...(ver ? { version: ver } : {}), login, detail: gateway ? `用${source}和 Codex 配置里的模型服务「${gateway}」` : login === 'none' ? `还没登录。${howToLogin}` : `用${source}和你现有的登录` };
    },

    // 向 Codex 要它现在能选的模型（按账号和配置）。只启动它问两句，不开会话、不调用模型，问完就关
    async listModels() {
      const exe = findCodex(opts.executable);
      if (!exe) throw new Error('没有找到 Codex');
      const server = new AppServer(exe, homedir());
      try {
        await server.initialize(version);
        const rows: CodexModel[] = [];
        let cursor: string | null = null;
        do {
          const page: { data: CodexModel[]; nextCursor: string | null } = await server.request('model/list', { cursor, includeHidden: false }, 30_000);
          rows.push(...page.data);
          cursor = page.nextCursor;
        } while (cursor && rows.length < 200);
        const config = await server.request<{ config?: { model?: string | null } }>('config/read', {}, 30_000).catch(() => null);
        return normalizeCodexModels(rows, config?.config?.model ?? null);
      } finally {
        void server.close();
      }
    },

    async recentProjects() {
      return recentFromSessions();
    },

    async start(start: StartOptions): Promise<AgentSession> {
      const exe = findCodex(opts.executable);
      if (!exe) throw new Error('没有找到 Codex');
      if (!start.cwd) throw new Error('Codex 需要在一个项目目录里干活，先给任务选一个项目');
      // 用解析过符号链接的路径：Codex 报的文件路径是真实路径，这样才能显示成相对路径
      const cwd = realpathSync(start.cwd);

      const out = new EventQueue<AgentEvent>();
      const server = new AppServer(exe, cwd);
      let threadId = '';
      let turnId: string | null = null; // 正在进行的这一轮
      let busy = false; // 已经要求开一轮、还没结束
      let current: Promise<void> = Promise.resolve(); // 正在发出去的 turn/start
      let interruptWanted = false;
      let ended = false;
      let model = start.model ?? null;
      let modelReset = false; // 换回了默认：下一轮要把 Codex 配置里的模型明确交回去
      let effort = start.effort && start.effort !== 'default' ? start.effort : null;
      let effortReset = false; // 同上，思考强度
      let mode = start.permissionMode ?? null;
      const approvals = new Map<string, { id: number | string; method: string; params: any }>();
      const questions = new Map<string, { id: number | string }>();
      const items = new Map<string, ThreadItem>(); // 改文件的条目，审批时用来说明改哪些文件
      const messages = new Map<string, { text: string; sentAt: number }>();

      const finish = (e?: AgentEvent) => {
        if (ended) return;
        if (e) out.push(e);
        ended = true;
        void server.close();
        out.end();
      };
      // 一轮结束（或进程没了）：还在等人的审批和提问不再需要回答
      const dropPending = () => {
        for (const ref of [...approvals.keys(), ...questions.keys()]) out.push({ type: 'cancelled', ref });
        approvals.clear();
        questions.clear();
      };
      server.onExit = (error) => {
        if (ended) return;
        dropPending();
        finish(busy || !threadId ? { type: 'turn', outcome: 'failed', error } : undefined);
      };

      server.onNotify = (method, p) => {
        // 子 agent 的线程先不展示，只显示主对话
        if (p && typeof p === 'object' && 'threadId' in p && p.threadId !== threadId) return;
        switch (method) {
          case 'turn/started':
            turnId = p.turn.id;
            if (interruptWanted) {
              interruptWanted = false;
              void server.request('turn/interrupt', { threadId, turnId }).catch(() => {});
            }
            return;
          case 'item/started':
          case 'item/completed': {
            const item = p.item as ThreadItem;
            const completed = method === 'item/completed';
            if (item.type === 'agentMessage' || item.type === 'plan') {
              if (completed) {
                const text = String(item.text || messages.get(item.id)?.text || '');
                messages.delete(item.id);
                if (text) out.push({ type: 'message', ref: item.id, text, done: true });
              } else messages.set(item.id, { text: '', sentAt: 0 });
              return;
            }
            if (item.type === 'fileChange') items.set(item.id, item);
            const d = describeItem(item, cwd);
            if (d) out.push({ type: 'tool', ref: item.id, ...d, state: toolState(item, completed) });
            return;
          }
          case 'item/agentMessage/delta': {
            const m = messages.get(p.itemId) ?? { text: '', sentAt: 0 };
            messages.set(p.itemId, m);
            m.text += p.delta ?? '';
            // 每个片段都落库太频繁，隔一小段时间发一次；完整的在 item/completed 时补上
            if (Date.now() - m.sentAt >= 80) {
              m.sentAt = Date.now();
              out.push({ type: 'message', ref: p.itemId, text: m.text, done: false });
            }
            return;
          }
          case 'serverRequest/resolved': {
            // Codex 不再等这个回答了（比如这一轮被中断）
            const ref = `r${p.requestId}`;
            if (approvals.delete(ref) || questions.delete(ref)) out.push({ type: 'cancelled', ref });
            return;
          }
          case 'thread/settings/updated': {
            const m = p.threadSettings?.model;
            if (typeof m === 'string') out.push({ type: 'session', sessionRef: threadId, model: m });
            return;
          }
          case 'turn/completed': {
            dropPending();
            turnId = null;
            busy = false;
            const t = p.turn as { status: string; error?: { message?: string } | null };
            if (t.status === 'completed') out.push({ type: 'turn', outcome: 'done' });
            else if (t.status === 'interrupted') out.push({ type: 'turn', outcome: 'interrupted' });
            else out.push({ type: 'turn', outcome: 'failed', error: t.error?.message ?? 'Codex 这一轮没做完' });
            return;
          }
        }
      };

      server.onRequest = (id, method, p) => {
        const ref = `r${id}`;
        switch (method) {
          case 'item/commandExecution/requestApproval': {
            approvals.set(ref, { id, method, params: p });
            const stdin = p.kind === 'writeStdin';
            const net = p.networkApprovalContext?.host as string | undefined;
            const command = unwrap(String(p.command ?? (p.commandActions?.[0]?.command ?? '')));
            out.push({
              type: 'approval', ref, tool: 'command',
              title: net ? `想联网（${net}）` : stdin ? '想往正在运行的命令里输入' : '想运行一条命令',
              command: command || net || '命令',
              ...(p.reason ? { detail: String(p.reason) } : {}),
              // 本次会话内总是允许：Codex 只记在这次会话里，不写进你的配置
              ...(!stdin && command ? { always: `「${short(command)}」这条命令` } : {}),
            });
            return;
          }
          case 'item/fileChange/requestApproval': {
            approvals.set(ref, { id, method, params: p });
            const changes = (items.get(p.itemId)?.changes ?? []) as Change[];
            const files = changes.map((c) => (isAbsolute(c.path) && !relative(cwd, c.path).startsWith('..') ? relative(cwd, c.path) : c.path));
            const detail = [p.reason, p.grantRoot ? `还想在这次会话里随时写 ${p.grantRoot}` : ''].filter(Boolean).join('；');
            out.push({
              type: 'approval', ref, tool: 'fileChange',
              title: '想修改文件',
              command: files.join('、') || '修改文件',
              ...(detail ? { detail } : {}),
              ...(files.length ? { always: files.length === 1 ? `改 ${basename(files[0]!)}` : '改这几个文件' } : {}),
            });
            return;
          }
          case 'item/permissions/requestApproval': {
            approvals.set(ref, { id, method, params: p });
            const what = describePermissions(p.permissions ?? {});
            out.push({ type: 'approval', ref, tool: 'permissions', title: '想要更多权限', command: what, ...(p.reason ? { detail: String(p.reason) } : {}), always: what });
            return;
          }
          case 'item/tool/requestUserInput': {
            const list = (p.questions ?? []) as { id: string; header?: string; question: string; isSecret?: boolean; options?: { label: string; description?: string }[] | null }[];
            // 要人输入保密内容（密码、令牌）的不收：会话内容会存下来、显示在界面上
            if (list.some((q) => q.isSecret)) {
              server.respond(id, { answers: {} });
              out.push({ type: 'notice', text: 'Codex 想让你输入保密的内容（比如密码）。AMOTask 不收集这类内容，已经跳过，需要的话请在终端里自己处理。' });
              return;
            }
            const qs: Question[] = list.map((q) => ({
              id: q.id,
              question: q.question,
              ...(q.header ? { header: q.header } : {}),
              options: (q.options ?? []).map((o) => ({ label: o.label, ...(o.description ? { description: o.description } : {}) })),
              multiSelect: false,
            }));
            if (!qs.length) return void server.respond(id, { answers: {} });
            questions.set(ref, { id });
            out.push({ type: 'question', ref, questions: qs });
            return;
          }
          case 'mcpServer/elicitation/request':
            server.respond(id, { action: 'decline', content: null, _meta: null });
            out.push({ type: 'notice', text: `MCP 服务 ${p.serverName ?? ''} 想让你填写内容：${short(String(p.message ?? ''), 120)}。AMOTask 还不支持，已经替你拒绝。` });
            return;
          default:
            server.fail(id, -32601, `AMOTask 不支持 ${method}`);
        }
      };

      // 开线程：接着原来的对话，接不上就重新开始并说明
      const ready = (async () => {
        await server.initialize(version);
        const { approvalPolicy, sandbox } = policyOf(mode);
        const base = { cwd, approvalPolicy, sandbox, approvalsReviewer: 'user', ...(model ? { model } : {}) };
        let res: { thread: { id: string }; model?: string } | undefined;
        if (start.resume) {
          try {
            res = await server.request('thread/resume', { threadId: start.resume, ...base, excludeTurns: true });
          } catch (e) {
            out.push({ type: 'notice', text: `没能接上 Codex 原来的对话（${errorText(e)}），已经重新开始。它不记得前面的内容。` });
          }
        }
        const opened = res ?? (await server.request<{ thread: { id: string }; model?: string }>('thread/start', base));
        threadId = opened.thread.id;
        out.push({ type: 'session', sessionRef: threadId, ...(opened.model ? { model: opened.model } : {}) });
      })();

      const startTurn = (text: string, images?: ImageInput[]) => {
        busy = true;
        current = (async () => {
          try {
            await ready;
            const { sandbox, approvalPolicy } = policyOf(mode);
            // 换回了默认的：按 Codex 配置里的值明确交回去，不然线程会一直用上次选的
            let pick = model;
            let eff = effort;
            if ((!pick && modelReset) || (!eff && effortReset)) {
              const config = (await server.request<{ config?: { model?: string | null; model_reasoning_effort?: string | null } }>('config/read', { cwd }).catch(() => null))?.config;
              if (!pick && modelReset) pick = config?.model ?? null;
              if (!eff && effortReset) eff = config?.model_reasoning_effort ?? null;
            }
            modelReset = effortReset = false;
            const r = await server.request<{ turn: { id: string; status: string } }>('turn/start', {
              threadId, input: textInput(text, images), approvalPolicy, sandboxPolicy: sandboxPolicy(sandbox), ...(pick ? { model: pick } : {}), ...(eff ? { effort: eff } : {}),
            });
            if (busy && r.turn.status === 'inProgress') turnId ??= r.turn.id;
          } catch (e) {
            busy = false;
            // 线程都没开起来：这个 Codex 进程用不了了，下次发消息会重新起一个
            if (!threadId) finish({ type: 'turn', outcome: 'failed', error: errorText(e) });
            else out.push({ type: 'turn', outcome: 'failed', error: errorText(e) });
          }
        })();
        return current;
      };
      void startTurn(start.prompt, start.images);

      return {
        events: out,
        async send(text, images) {
          if (busy && !turnId) await current;
          if (turnId) {
            try {
              await server.request('turn/steer', { threadId, expectedTurnId: turnId, input: textInput(text, images) });
              return;
            } catch { /* 这一轮刚好结束了：当成新的一轮 */ }
          }
          await startTurn(text, images);
        },
        // Codex 只能在两轮之间换模型和权限：这一轮做完，下一轮开始时生效
        async setModel(m) {
          model = m && m !== 'default' ? m : null;
          modelReset = !model;
        },
        async setPermissionMode(m) {
          mode = m;
        },
        async setEffort(e) {
          effort = e && e !== 'default' ? e : null;
          effortReset = !effort;
        },
        async respond(ref, decision, o) {
          const p = approvals.get(ref);
          if (!p) throw new Error(`没有等待中的审批 ${ref}`);
          approvals.delete(ref);
          if (p.method === 'item/permissions/requestApproval') {
            server.respond(p.id, decision === 'approve' ? { permissions: granted(p.params.permissions ?? {}), scope: o?.always ? 'session' : 'turn' } : { permissions: {}, scope: 'turn' });
          } else {
            server.respond(p.id, { decision: decision === 'approve' ? (o?.always ? 'acceptForSession' : 'accept') : 'decline' });
          }
          // Codex 的拒绝不带理由：人写了理由，就作为插话告诉它
          const note = o?.note?.trim();
          if (decision === 'deny' && note && turnId) void server.request('turn/steer', { threadId, expectedTurnId: turnId, input: textInput(DENIED_NOTE(note)) }).catch(() => {});
        },
        async answer(ref, answers: Answer[] | null) {
          const q = questions.get(ref);
          if (!q) throw new Error(`没有等待中的提问 ${ref}`);
          questions.delete(ref);
          server.respond(q.id, { answers: Object.fromEntries((answers ?? []).map((a) => [a.id, { answers: a.values.filter(Boolean) }])) });
        },
        async interrupt() {
          if (turnId) await server.request('turn/interrupt', { threadId, turnId });
          else if (busy) interruptWanted = true;
          else out.push({ type: 'turn', outcome: 'interrupted' });
        },
        async dispose() {
          finish();
          await server.close();
        },
      };
    },
  };
}
