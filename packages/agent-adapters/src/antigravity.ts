import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { startAcpSession, type AcpLaunch } from './acp';
import type { AgentAdapter, AgentAvailability, ModeChoice, ModelChoice } from './types';
import { EFFORT_LEVELS, findProgram, runInTerminal, stripAnsi } from './util';

// Antigravity 适配器：驱动本机装好的 Antigravity 命令行（`agy`），用的是用户自己的登录。
// 会话走 `agy acp`（Antigravity 官方的 ACP 服务，Zed、JetBrains 接它用的也是这个），协议的部分在 acp.ts。
// Google 的条款允许第三方界面这样调用没改过的 Antigravity；不能做的是绕过它直接拿它的登录去调模型，所以这里不碰它的凭据。
// Antigravity 桌面版不带 agy，要另外装命令行。

export function findAgy(explicit?: string): string | null {
  // 明确指定了就只认它（测试里指向假的 agy，找不到也不能退回去用真的）
  if (explicit) return existsSync(explicit) ? explicit : null;
  const win = process.platform === 'win32';
  const local = process.env.LOCALAPPDATA;
  // 官方安装脚本：macOS 和 Linux 装到 ~/.local/bin/agy（findProgram 本来就会看），Windows 装到 %LOCALAPPDATA%\agy\bin
  const extra = win && local ? [join(local, 'agy', 'bin')] : [];
  return findProgram(win ? ['agy.exe'] : ['agy'], extra, [process.env.AGY_EXECUTABLE]);
}

// agy 是原生程序，直接跑。测试里的假 agy 是 node 脚本，用 Host 自己的运行时跑（在 Electron 里时只给这个子进程打开「当 Node 用」）
function launchOf(exe: string, args: string[]): AcpLaunch {
  if (!/\.[cm]?js$/i.test(exe)) return { command: exe, args };
  return { command: process.execPath, args: [exe, ...args], ...(process.versions.electron ? { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } } : {}) };
}

const run = (exe: string, args: string[], timeout = 15_000) =>
  new Promise<{ ok: boolean; out: string }>((resolve) => {
    const l = launchOf(exe, args);
    execFile(l.command, l.args, { timeout, windowsHide: true, ...(l.env ? { env: l.env } : {}) }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: stripAnsi(`${stdout}\n${stderr}`).trim() }));
  });

// ---- 权限模式 ----

// AMOTask 的默认是「每次询问」，开会话时明确设上，不跟随 Antigravity 自己的设置（那可能是 auto，由它自己判断放行）。
// 不提供 auto（它自己判断哪些命令安全、直接放行）和跳过所有审批：审批是这个应用的核心，和 Claude Code 那边一样
const MODES: (ModeChoice & { value: string })[] = [
  { id: 'default', value: 'default', label: '每次询问', description: '改文件、跑命令之前按你在 Antigravity 里的权限规则问你' },
  { id: 'accept-edits', value: 'accept-edits', label: '自动允许改文件', description: '改工作目录里的文件不问你，跑命令还是要问' },
  { id: 'plan', value: 'plan', label: '先做计划', description: '先想清楚、出方案再动手' },
];

// Antigravity 的思考强度叫 None、Low、Medium、High、Extra、Max；「很高」对应它的 Extra
const EFFORT_ALIASES: Record<string, string[]> = { xhigh: ['extra', 'extra high'] };

// ---- 模型：`agy models` 一行一个，前面是交给 --model 的写法，后面是名字 ----

export function parseAgyModels(out: string): ModelChoice[] {
  const rows: ModelChoice[] = [];
  for (const line of out.split('\n')) {
    const m = /^\s*([a-z0-9][\w.:/-]*)\s{2,}(\S.*?)\s*$/i.exec(line);
    if (!m || /^(id|slug|model|name)$/i.test(m[1]!)) continue; // 表头
    if (!rows.some((r) => r.id === m[1])) rows.push({ id: m[1]!, label: m[2]!, main: true });
  }
  return [{ id: 'default', label: '默认', description: '跟随 Antigravity 自己的设置', isDefault: true, main: true }, ...rows];
}

// ---- 适配器 ----

export function createAntigravityAdapter(opts: { executable?: string; clientVersion?: string } = {}): AgentAdapter {
  const version = opts.clientVersion ?? '0.0.0';
  const loginHint = (exe: string) => `${runInTerminal(exe, 'login')} 登录一次`;
  return {
    id: 'antigravity',
    label: 'Antigravity',
    // models 是备用的：平时模型列表向 agy 要（listModels）
    capabilities: {
      needsProject: true, questions: false, resume: true, steer: false, images: true,
      models: ['default'], permissionModes: MODES.map(({ id, label, description }) => ({ id, label, ...(description ? { description } : {}) })), efforts: EFFORT_LEVELS,
    },

    async probe(): Promise<AgentAvailability> {
      const exe = findAgy(opts.executable);
      if (!exe) {
        const how = process.platform === 'win32'
          ? '在 PowerShell 里运行 irm https://antigravity.google/cli/install.ps1 | iex'
          : '在终端里运行 curl -fsSL https://antigravity.google/cli/install.sh | bash';
        return { installed: false, detail: `没有找到 Antigravity 命令行（agy）。桌面版不带它，要另外装：${how}，装好登录后重启 AMOTask。` };
      }
      // agy login --status：登录了退出码是 0
      const [v, s] = await Promise.all([run(exe, ['--version']), run(exe, ['login', '--status'])]);
      const ver = /(\d+\.\d+\.\d+\S*)/.exec(v.out)?.[1];
      const login = s.ok ? 'subscription' : 'none';
      return {
        installed: true, ...(ver ? { version: ver } : {}), login,
        detail: login === 'none' ? `还没登录。${loginHint(exe)}，再重启 AMOTask` : `用本机的 Antigravity 命令行（${exe}）和你现有的登录`,
      };
    },

    // 向 agy 要它现在能选的模型（按账号和套餐）。不开会话、不调用模型
    async listModels() {
      const exe = findAgy(opts.executable);
      if (!exe) throw new Error('没有找到 Antigravity 命令行（agy）');
      const r = await run(exe, ['models']);
      if (!r.ok) throw new Error(r.out.split('\n').at(-1) || 'agy models 没有成功');
      return parseAgyModels(r.out);
    },

    async start(start) {
      const exe = findAgy(opts.executable);
      if (!exe) throw new Error('没有找到 Antigravity 命令行（agy）');
      return startAcpSession({
        name: 'Antigravity',
        launch: launchOf(exe, ['acp']),
        clientVersion: version,
        modes: MODES,
        effortAliases: EFFORT_ALIASES,
        authHint: `Antigravity 还没登录。${loginHint(exe)}，再发一条消息。`,
      }, start);
    },
  };
}
