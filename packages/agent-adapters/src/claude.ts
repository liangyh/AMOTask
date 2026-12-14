import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, relative } from 'node:path';
import { query, type PermissionResult, type PermissionUpdate, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Answer, Question } from '@amotask/protocol';
import { EventQueue, type AgentAdapter, type AgentAvailability, type AgentEvent, type AgentSession, type ImageInput, type ModelChoice, type StartOptions } from './types';
import { compareVersions, EFFORT_LEVELS, isRepo, runInTerminal, subdirs } from './util';

// Claude Code 适配器：用官方的 Agent SDK 驱动本机装好的 Claude Code，用的是用户自己的登录。
// Claude 特有的东西（消息格式、审批回调、AskUserQuestion）都关在这个文件里，翻译成归一化事件再出去。

const DENIED = '用户在 AMOTask 里拒绝了这次操作。';
const NOT_ANSWERED = '用户没有回答这些问题。不要马上再问一遍：按你已知的信息继续，并说明你做的假设；确实做不下去就停下来说明需要什么。';

// 找本机的 claude。Host 可能是从桌面应用拉起的，那时 PATH 很短，所以常见的安装位置也要看。
export function findClaude(explicit?: string): string | null {
  const win = process.platform === 'win32';
  const names = win ? ['claude.exe'] : ['claude'];
  const home = homedir();
  const dirs = [
    ...(process.env.PATH ?? '').split(delimiter).filter(Boolean),
    join(home, '.local', 'bin'),
    join(home, '.claude', 'local'),
    ...(win ? [] : ['/opt/homebrew/bin', '/usr/local/bin']),
  ];
  const candidates = [explicit, process.env.CLAUDE_CODE_EXECUTABLE, ...dirs.flatMap((d) => names.map((n) => join(d, n)))];
  // 命令行版优先；都没有时，用 Claude 桌面版自带的那一份（只装了桌面版的电脑）
  return candidates.find((c): c is string => !!c && existsSync(c)) ?? desktopClaude();
}

// 这台电脑上 Claude 桌面版自带的 Claude Code，没有给 null
const desktopClaude = () => (process.platform === 'darwin' ? findDesktopClaude() : process.platform === 'win32' ? findWindowsDesktopClaude() : null);

// Claude 桌面版把自带的 Claude Code 放在 <root>/<版本>/<哈希>/ 下面，exe 是程序在这个目录里的相对路径。
// 这是桌面版内部的安装结构，没有公开承诺过，以后可能会变。桌面版更新后会删掉旧版本，所以每次都重新找，挑最新的；
// 下载校验完的目录里有 .verified，优先用这种，没下载完的不要拿来跑
function newestDesktopClaude(roots: string[], exe: string): string | null {
  const found = roots.flatMap((root) =>
    subdirs(root).flatMap((version) =>
      subdirs(join(root, version)).map((hash) => {
        const dir = join(root, version, hash);
        return { version, verified: existsSync(join(dir, '.verified')), exe: join(dir, exe) };
      }),
    ),
  ).filter((c) => existsSync(c.exe));
  found.sort((a, b) => Number(b.verified) - Number(a.verified) || compareVersions(b.version, a.version));
  return found[0]?.exe ?? null;
}

// 桌面版的数据目录叫什么。走第三方推理（公司自建的网关、Bedrock、Vertex 这些，不用 claude.ai 账号登录）的桌面版，
// 数据单独放在 Claude-3p 里，自带的 Claude Code 也在那下面（官方文档：claude.com/docs/third-party/claude-desktop/data-storage）
const DESKTOP_DIRS = ['Claude', 'Claude-3p'];
// 这份程序是不是走第三方推理的桌面版带的
export const isThirdPartyClaude = (exe: string) => /[\\/]Claude-3p[\\/]/i.test(exe);

// macOS：~/Library/Application Support/Claude/claude-code/<版本>/<哈希>/claude.app/Contents/MacOS/claude（第三方推理的在 Claude-3p 下）
export function findDesktopClaude(home = homedir()): string | null {
  return newestDesktopClaude(DESKTOP_DIRS.map((d) => join(home, 'Library', 'Application Support', d, 'claude-code')), join('claude.app', 'Contents', 'MacOS', 'claude'));
}

// Windows：%LOCALAPPDATA%\Claude-Data\<包名>\claude-code\<版本>\<哈希>\claude.exe（从应用商店或 MSIX 装的桌面版，
// 包名形如 claude_pzs8sxrjxfjjc）。早先不是 MSIX 的桌面版，数据在 %APPDATA%\Claude 里，也看一下那里的 claude-code。
// 走第三方推理（API 网关）的桌面版在 %LOCALAPPDATA%\Claude-3p\claude-code；MSIX 装的可能被系统挪到
// %LOCALAPPDATA%\Packages\Claude_<…>\LocalCache\Local（或 Roaming）\Claude-3p 下，早先的在 %APPDATA%\Claude-3p。这些位置都看
export function findWindowsDesktopClaude(env: { LOCALAPPDATA?: string; APPDATA?: string } = process.env): string | null {
  const local = env.LOCALAPPDATA;
  // MSIX 的包自己的那一份 AppData
  const packaged = local ? subdirs(join(local, 'Packages')).filter((p) => /^claude/i.test(p)).flatMap((p) => ['Local', 'Roaming'].map((d) => join(local, 'Packages', p, 'LocalCache', d))) : [];
  const roots = [
    ...(local ? subdirs(join(local, 'Claude-Data')).map((pkg) => join(local, 'Claude-Data', pkg, 'claude-code')) : []),
    ...[local, env.APPDATA, ...packaged].flatMap((base) => (base ? DESKTOP_DIRS.map((d) => join(base, d, 'claude-code')) : [])),
  ];
  return newestDesktopClaude(roots, 'claude.exe');
}

// `claude auth status` 的输出（JSON）→ 登录方式。看不懂（老版本没有这个命令）给 undefined，由调用方退回去看配置文件
export function parseClaudeAuthStatus(out: string): 'subscription' | 'apiKey' | 'none' | undefined {
  let s: { loggedIn?: unknown; authMethod?: unknown };
  try {
    s = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
  } catch {
    return undefined;
  }
  if (typeof s.loggedIn !== 'boolean') return undefined;
  if (!s.loggedIn) return 'none';
  // oauth_token 也是账号登录（订阅），不是 API key：Windows 上 2.1.325、2.1.346 用 claude.ai 账号登录后给的就是它
  return s.authMethod === 'claude.ai' || s.authMethod === 'oauth_token' ? 'subscription' : 'apiKey';
}

// 问的时候不带桌面版留在环境里的这两个变量：带着它们，Claude Code 会以为凭据由桌面版管着，把自己配置里的网关和密钥都当成没有
const authStatus = (exe: string) =>
  new Promise<string>((resolve) => {
    const { CLAUDE_CODE_ENTRYPOINT: _e, CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: _m, ...env } = process.env;
    execFile(exe, ['auth', 'status'], { timeout: 8000, env, windowsHide: true }, (_err, stdout) => resolve(stdout ?? ''));
  });


const versionOf = (exe: string) =>
  new Promise<string | undefined>((resolve) => {
    execFile(exe, ['--version'], { timeout: 8000 }, (err, stdout) => resolve(err ? undefined : stdout.trim().split(/\s+/)[0]));
  });

// 工具调用在对话里怎么显示：一个动词加一个对象
function describeTool(name: string, input: Record<string, unknown>, cwd: string): { verb: string; target: string } {
  const str = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '');
  const file = (p: string) => (p && isAbsolute(p) && !relative(cwd, p).startsWith('..') ? relative(cwd, p) : p);
  switch (name) {
    case 'Read': return { verb: '读取', target: file(str('file_path')) };
    case 'Write': return { verb: '写入', target: file(str('file_path')) };
    case 'Edit':
    case 'MultiEdit': return { verb: '编辑', target: file(str('file_path')) };
    case 'NotebookEdit': return { verb: '编辑', target: file(str('notebook_path')) };
    case 'Bash':
    case 'PowerShell': return { verb: '运行', target: str('command') };
    case 'Glob': return { verb: '查找文件', target: str('pattern') };
    case 'Grep': return { verb: '搜索', target: str('pattern') };
    case 'WebFetch': return { verb: '打开网页', target: str('url') };
    case 'WebSearch': return { verb: '搜索网页', target: str('query') };
    case 'Task':
    case 'Agent': return { verb: '交给子 agent', target: str('description') };
    case 'TodoWrite': return { verb: '更新待办', target: '' };
    default: return { verb: name, target: str('description') || str('command') || str('file_path') || '' };
  }
}

// AskUserQuestion 的输入 → 归一化的提问。问题原文当作 id，回答时要按它对回去。
function parseQuestions(input: Record<string, unknown>): Question[] {
  const list = Array.isArray(input.questions) ? (input.questions as Record<string, unknown>[]) : [];
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  return list
    .filter((q) => q && typeof q === 'object' && str(q.question))
    .map((q) => ({
      id: str(q.question),
      question: str(q.question),
      ...(str(q.header) ? { header: str(q.header) } : {}),
      options: (Array.isArray(q.options) ? (q.options as Record<string, unknown>[]) : [])
        .filter((o) => o && typeof o === 'object' && str(o.label))
        .map((o) => ({ label: str(o.label), ...(str(o.description) ? { description: str(o.description) } : {}) })),
      multiSelect: q.multiSelect === true,
    }));
}

// 流式事件里我们用到的那几个字段
interface StreamEvent {
  type: string;
  index?: number;
  message?: { id?: string };
  content_block?: { type?: string };
  delta?: { type?: string; text?: string };
}
interface Block { type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown>; tool_use_id?: string; is_error?: boolean }

// 把 Claude Code 给的「总是允许」建议说成人话。有看不懂的、或者会放开太多的建议，就整个不提供这个选项。
function describeAlways(list: PermissionUpdate[] | undefined): string | undefined {
  const parts: string[] = [];
  for (const s of list ?? []) {
    if (s.type === 'addRules' && s.behavior === 'allow') parts.push(...s.rules.map((r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName)));
    else if (s.type === 'setMode' && s.mode === 'acceptEdits') parts.push('编辑文件');
    else if (s.type === 'addDirectories') parts.push(...s.directories.map((d) => `访问 ${d}`));
    else return undefined;
  }
  return parts.length ? parts.join('、') : undefined;
}

const EFFORTS = EFFORT_LEVELS.slice(1).map((e) => e.id);

// 能切换到的权限模式。跳过审批的模式（bypassPermissions、dontAsk、auto）不让切
const SAFE_MODES = ['default', 'acceptEdits', 'plan'];

// Claude Code 自己的配置文件（~/.claude.json）。只在本机读，不往外发。读不到就当没有
// 人自己指定的默认模型：环境变量 ANTHROPIC_MODEL，其次是 Claude Code 用户设置里的 model。只在本机读
function configuredModel(): string | null {
  if (process.env.ANTHROPIC_MODEL?.trim()) return process.env.ANTHROPIC_MODEL.trim();
  const dir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  try {
    const m = (JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as { model?: unknown }).model;
    return typeof m === 'string' && m.trim() ? m.trim() : null;
  } catch {
    return null;
  }
}

function claudeConfig(): { oauthAccount?: unknown; projects?: Record<string, { lastSessionModified?: unknown }> } | null {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  for (const f of [dir && join(dir, '.claude.json'), join(homedir(), '.claude.json')]) {
    if (!f || !existsSync(f)) continue;
    try {
      return JSON.parse(readFileSync(f, 'utf8'));
    } catch {
      return null;
    }
  }
  return null;
}

// Claude Code 给的模型列表整理成界面用的：
// 「默认」那一项写明它现在指向哪个模型；和默认指向同一个模型的其他项（比如 opus 这个别名）不重复列；
// 每个系列（Opus、Fable、Sonnet、Haiku）第一次出现的算主要的，其余的是老版本，按系列排在后面
// configured：人在 Claude Code 设置里（或用 ANTHROPIC_MODEL）指定的默认模型。给了的话，「默认」指向它，而不是账号层面的默认
export function normalizeModels(rows: { value: string; resolvedModel?: string; displayName: string; description: string }[], configured: string | null = null): ModelChoice[] {
  const family = (r: { value: string; resolvedModel?: string }) => /claude-([a-z]+)/.exec(r.resolvedModel ?? r.value)?.[1] ?? r.value;
  const def = rows.find((r) => r.value === 'default');
  // 设置里写的可能是别名（opus）、带后缀的写法（claude-fable-5-2[1m]）或者完整的模型名
  const bare = (v: string) => v.replace(/\[.*\]$/, '');
  const chosen = configured ? rows.find((r) => r !== def && (r.value === configured || bare(r.value) === bare(configured) || r.resolvedModel === bare(configured))) : undefined;
  // 「默认」实际指向的模型：设置里指定的那个；没指定就是账号的默认
  const resolved = chosen?.resolvedModel ?? (configured ? bare(configured) : def?.resolvedModel);
  const same = chosen ?? (resolved ? rows.find((r) => r !== def && r.resolvedModel === resolved) : undefined);
  // 默认指向的模型叫什么：有同一个模型的那一项就用它的名字；设置里写的模型不在列表里就照写；都没有就取说明里「 · 」前面的部分（Opus 5.5 · Best for…）
  const [head, ...tail] = def?.description.split(' · ') ?? [];
  const main: ModelChoice[] = [];
  const older: (ModelChoice & { family: string })[] = [];
  const seen: string[] = [];
  if (def) {
    const label = same?.displayName ?? (configured ? configured : tail.length ? head! : '');
    const description = same?.description ?? (configured ? '' : tail.join(' · '));
    main.push({ id: 'default', label, description, isDefault: true, main: true });
    seen.push(family(same ?? def));
  }
  for (const r of rows) {
    if (r === def || r === same || (resolved && r.resolvedModel === resolved)) continue;
    const f = family(r);
    if (seen.includes(f)) older.push({ id: r.value, label: r.displayName, description: r.description, main: false, family: f });
    else {
      seen.push(f);
      main.push({ id: r.value, label: r.displayName, description: r.description, main: true });
    }
  }
  older.sort((a, b) => seen.indexOf(a.family) - seen.indexOf(b.family));
  return [...main, ...older.map(({ family: _, ...o }) => o)];
}

export function createClaudeAdapter(opts: { executable?: string } = {}): AgentAdapter {
  return {
    id: 'claude',
    label: 'Claude Code',
    // models 是备用的：平时模型列表向 Claude Code 实时要（listModels），要不到时才用这几个别名。
    // 权限模式不提供「跳过所有审批」，审批是这个应用的核心
    capabilities: {
      needsProject: true, questions: true, resume: true, steer: true, images: true,
      models: ['default', 'fable', 'opus', 'sonnet', 'haiku'],
      permissionModes: [
        { id: 'default', label: '每次询问', description: '改文件、跑命令之前都问你' },
        { id: 'acceptEdits', label: '自动允许改文件', description: '改文件不问你，跑命令还是要问' },
        { id: 'plan', label: '只做计划，不改文件', description: '只读代码、出方案，不动文件' },
      ],
      efforts: EFFORT_LEVELS,
    },

    async probe(): Promise<AgentAvailability> {
      const exe = findClaude(opts.executable);
      if (!exe) return { installed: false, detail: '没有找到 Claude Code。装好并登录后重启 AMOTask。' };
      const [version, status] = await Promise.all([versionOf(exe), authStatus(exe)]);
      // 登录了没有：先问 Claude Code 自己（auth status，不调用模型）；老版本没有这个命令时，
      // 退回看配置：有账号信息就是用订阅登录的，没有但设了 API key 也能用。
      // 只装了桌面版时配置里可能有账号信息，但桌面版的登录不一定给它自带的程序单独用，所以以 auth status 为准
      const config = claudeConfig();
      const login = parseClaudeAuthStatus(status)
        ?? (config?.oauthAccount ? 'subscription' : process.env.ANTHROPIC_API_KEY ? 'apiKey' : config ? 'none' : undefined);
      const desktop = exe === desktopClaude();
      // 没登录时 detail 说清楚怎么登录，界面直接显示它。用的是桌面版自带的程序时，终端里没有 claude 这个命令，给完整路径
      const howToLogin = desktop ? `${runInTerminal(exe, 'auth login')} 登录一次，再重启 AMOTask` : '在终端里运行 claude 登录一次，再重启 AMOTask';
      const source = desktop ? `Claude 桌面版自带的 Claude Code（${exe}）` : `本机的 Claude Code（${exe}）`;
      // 桌面版走的是 API 网关（第三方推理）：网关的地址和密钥只在桌面版自己启动 Claude Code 时才交给它，别的程序拉起来的拿不到。
      // 这时让人用账号登录没有用，要把网关写进 Claude Code 自己的配置里
      if (login === 'none' && desktop && isThirdPartyClaude(exe)) {
        const settings = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json');
        return { installed: true, version, login, detail: `找到了 Claude 桌面版自带的 Claude Code（${exe}），但桌面版里配的 API 网关不会交给别的应用。在 ${settings} 的 env 里填上网关地址和密钥（ANTHROPIC_BASE_URL、ANTHROPIC_AUTH_TOKEN），再重启 AMOTask` };
      }
      return { installed: true, version, ...(login ? { login } : {}), detail: login === 'none' ? `还没登录。${howToLogin}` : `用${source}和你现有的登录` };
    },

    // 向 Claude Code 要它现在能选的模型（按账号、订阅和设置）。只启动它问一句，不发消息、不调用模型，问完就关
    async listModels() {
      const exe = findClaude(opts.executable);
      if (!exe) throw new Error('没有找到 Claude Code');
      let release = () => {};
      const idle = (async function* (): AsyncGenerator<SDKUserMessage> {
        await new Promise<void>((r) => (release = r));
      })();
      const q = query({ prompt: idle, options: { cwd: homedir(), pathToClaudeCodeExecutable: exe, settingSources: ['user', 'project', 'local'] } });
      let timer: NodeJS.Timeout | undefined;
      try {
        const rows = await Promise.race([
          q.supportedModels(),
          new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('Claude Code 没有及时给出模型列表')), 30_000))),
        ]);
        return normalizeModels(rows, configuredModel());
      } finally {
        clearTimeout(timer);
        release();
        q.close();
      }
    },

    async recentProjects() {
      const projects = claudeConfig()?.projects ?? {};
      const when = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) || 0 : 0);
      return Object.entries(projects)
        .filter(([p]) => isAbsolute(p) && isRepo(p))
        .sort((a, b) => when(b[1]?.lastSessionModified) - when(a[1]?.lastSessionModified))
        .map(([p]) => p)
        .slice(0, 8);
    },

    async start(start: StartOptions): Promise<AgentSession> {
      const exe = findClaude(opts.executable);
      if (!exe) throw new Error('没有找到 Claude Code');
      if (!start.cwd) throw new Error('Claude Code 需要在一个项目目录里干活，先给任务选一个项目');
      // 用解析过符号链接的路径：工具调用里的文件路径是真实路径，这样才能显示成相对路径
      const cwd = realpathSync(start.cwd);

      const out = new EventQueue<AgentEvent>();
      const input = new EventQueue<SDKUserMessage>();
      // 带图片时，消息内容是一串块：先是图片，再是文字
      const userMessage = (text: string, images: ImageInput[] = []): SDKUserMessage => ({
        type: 'user',
        message: {
          role: 'user',
          content: images.length
            ? [...images.map((i) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: i.mediaType as 'image/png', data: i.data } })), { type: 'text' as const, text }]
            : text,
        },
        parent_tool_use_id: null,
      });

      const approvals = new Map<string, { input: Record<string, unknown>; suggestions?: PermissionUpdate[]; resolve: (r: PermissionResult) => void }>();
      const questions = new Map<string, { input: Record<string, unknown>; questions: Question[]; resolve: (r: PermissionResult) => void }>();
      let interrupting = false;
      const stderr: string[] = [];

      // 等人：审批或提问。会话被中断时，SDK 会通过 signal 通知，这里把卡片标成已取消。
      const waitForPerson = <T extends { resolve: (r: PermissionResult) => void }>(map: Map<string, T>, ref: string, entry: Omit<T, 'resolve'>, signal: AbortSignal) =>
        new Promise<PermissionResult>((resolve) => {
          map.set(ref, { ...entry, resolve } as T);
          signal.addEventListener('abort', () => {
            if (!map.delete(ref)) return;
            out.push({ type: 'cancelled', ref });
            resolve({ behavior: 'deny', message: 'aborted' });
          });
        });

      const q = query({
        prompt: input,
        options: {
          cwd,
          pathToClaudeCodeExecutable: exe,
          // 必须明确写 default：不写的话 CLI 可能用 auto，由分类器代人审批，审批卡片就不会出现
          permissionMode: (start.permissionMode && SAFE_MODES.includes(start.permissionMode) ? start.permissionMode : 'default') as 'default',
          ...(start.model && start.model !== 'default' ? { model: start.model } : {}),
          ...(start.effort && EFFORTS.includes(start.effort) ? { effort: start.effort as 'high' } : {}),
          // 和在终端里用 Claude Code 一样：读用户和项目的 CLAUDE.md、设置、已经允许过的命令
          settingSources: ['user', 'project', 'local'],
          systemPrompt: { type: 'preset', preset: 'claude_code' },
          includePartialMessages: true,
          ...(start.resume ? { resume: start.resume } : {}),
          stderr: (data) => {
            stderr.push(data);
            if (stderr.length > 20) stderr.shift();
          },
          canUseTool: (toolName, toolInput, ctx) => {
            const ref = ctx.toolUseID ?? randomUUID();
            if (toolName === 'AskUserQuestion') {
              const qs = parseQuestions(toolInput);
              if (qs.length) {
                out.push({ type: 'question', ref, questions: qs });
                return waitForPerson(questions, ref, { input: toolInput, questions: qs }, ctx.signal);
              }
            }
            const d = describeTool(toolName, toolInput, cwd);
            const always = describeAlways(ctx.suggestions);
            out.push({
              type: 'approval', ref, tool: toolName,
              title: ctx.title ?? `想${d.verb}`,
              command: d.target || toolName,
              ...(ctx.description ? { detail: ctx.description } : {}),
              ...(always ? { always } : {}),
            });
            return waitForPerson(approvals, ref, { input: toolInput, ...(always ? { suggestions: ctx.suggestions } : {}) }, ctx.signal);
          },
        },
      });
      input.push(userMessage(start.prompt, start.images));

      // ---- 把 SDK 的消息翻译成归一化事件 ----
      let streamId = '';
      const blocks = new Map<string, { ref: string; text: string; sentAt: number }>();
      const streamed = new Set<string>(); // 已经通过流式片段出过文字的消息
      const tools = new Map<string, { verb: string; target: string }>();

      const handle = (msg: SDKMessage) => {
        if (msg.type === 'system' && msg.subtype === 'init') return void out.push({ type: 'session', sessionRef: msg.session_id, ...(msg.model ? { model: msg.model } : {}) });
        // 子 agent 内部的消息先不展示，只显示主对话
        if ('parent_tool_use_id' in msg && msg.parent_tool_use_id) return;

        if (msg.type === 'stream_event') {
          const e = msg.event as StreamEvent;
          if (e.type === 'message_start') streamId = e.message?.id ?? '';
          const key = `${streamId}:${e.index ?? 0}`;
          if (e.type === 'content_block_start' && e.content_block?.type === 'text') {
            blocks.set(key, { ref: `m:${key}`, text: '', sentAt: 0 });
            streamed.add(streamId);
          } else if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') {
            const b = blocks.get(key);
            if (!b) return;
            b.text += e.delta.text ?? '';
            // 每个片段都落库太频繁，隔一小段时间发一次；最后一次在 block 结束时补上
            if (Date.now() - b.sentAt >= 80) {
              b.sentAt = Date.now();
              out.push({ type: 'message', ref: b.ref, text: b.text, done: false });
            }
          } else if (e.type === 'content_block_stop') {
            const b = blocks.get(key);
            if (b) out.push({ type: 'message', ref: b.ref, text: b.text, done: true });
            blocks.delete(key);
          }
          return;
        }

        if (msg.type === 'assistant') {
          const content = (msg.message.content ?? []) as Block[];
          content.forEach((b, i) => {
            if (b.type === 'text' && b.text && !streamed.has(msg.message.id)) out.push({ type: 'message', ref: `m:${msg.uuid}:${i}`, text: b.text, done: true });
            if (b.type === 'tool_use' && b.id && b.name && b.name !== 'AskUserQuestion') {
              const d = describeTool(b.name, b.input ?? {}, cwd);
              tools.set(b.id, d);
              out.push({ type: 'tool', ref: b.id, ...d, state: 'running' });
            }
          });
          return;
        }

        if (msg.type === 'user' && Array.isArray(msg.message.content)) {
          for (const b of msg.message.content as Block[]) {
            const t = b.type === 'tool_result' && b.tool_use_id ? tools.get(b.tool_use_id) : undefined;
            if (t) out.push({ type: 'tool', ref: b.tool_use_id!, ...t, state: b.is_error ? 'error' : 'ok' });
          }
          return;
        }

        if (msg.type === 'result') {
          if (interrupting) {
            interrupting = false;
            return void out.push({ type: 'turn', outcome: 'interrupted' });
          }
          if (msg.subtype === 'success' && !msg.is_error) return void out.push({ type: 'turn', outcome: 'done' });
          const error = msg.subtype === 'success' ? msg.result : msg.errors.join('；') || msg.subtype;
          out.push({ type: 'turn', outcome: 'failed', error });
        }
      };

      void (async () => {
        try {
          for await (const msg of q) handle(msg);
        } catch (e) {
          const tail = stderr.join('').trim().split('\n').slice(-3).join(' ');
          out.push({ type: 'turn', outcome: 'failed', error: `${e instanceof Error ? e.message : String(e)}${tail ? `（${tail}）` : ''}` });
        } finally {
          out.end();
        }
      })();

      return {
        events: out,
        async send(text, images) {
          input.push(userMessage(text, images));
        },
        async setModel(model) {
          await q.setModel(model && model !== 'default' ? model : undefined);
        },
        async setPermissionMode(mode) {
          await q.setPermissionMode((mode && SAFE_MODES.includes(mode) ? mode : 'default') as 'default');
        },
        // 只在这次会话里生效（flag 设置层），不写进用户的设置文件；null 是回到模型的默认强度
        async setEffort(effort) {
          await q.applyFlagSettings({ effortLevel: effort && EFFORTS.includes(effort) ? (effort as 'high') : null });
        },
        async respond(ref, decision, opts) {
          const p = approvals.get(ref);
          if (!p) throw new Error(`没有等待中的审批 ${ref}`);
          approvals.delete(ref);
          if (decision === 'deny') return p.resolve({ behavior: 'deny', message: opts?.note?.trim() || DENIED });
          // 总是允许：把 Claude Code 自己给的放行规则交回去，但只在这次会话里生效，不写进用户或项目的设置文件
          const rules = opts?.always && p.suggestions?.length ? p.suggestions.map((s) => ({ ...s, destination: 'session' as const })) : undefined;
          p.resolve({ behavior: 'allow', updatedInput: p.input, ...(rules ? { updatedPermissions: rules } : {}) });
        },
        async answer(ref, answers: Answer[] | null) {
          const p = questions.get(ref);
          if (!p) throw new Error(`没有等待中的提问 ${ref}`);
          questions.delete(ref);
          if (!answers) return p.resolve({ behavior: 'deny', message: NOT_ANSWERED });
          // Claude Code 自己的对话框就是这样回填的：按问题原文做键，多选用逗号连起来
          const filled: Record<string, string> = {};
          for (const qu of p.questions) {
            const values = answers.find((a) => a.id === qu.id)?.values.filter(Boolean) ?? [];
            if (values.length) filled[qu.question] = qu.multiSelect ? values.join(', ') : values[0]!;
          }
          p.resolve({ behavior: 'allow', updatedInput: { ...p.input, answers: filled } });
        },
        async interrupt() {
          interrupting = true;
          await q.interrupt();
        },
        async dispose() {
          input.end();
          q.close();
        },
      };
    },
  };
}
