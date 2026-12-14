import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { probeAcp, startAcpSession, type AcpLaunch, type AcpModel } from './acp';
import type { AgentAdapter, AgentAvailability, ModeChoice, ModelChoice } from './types';
import { EFFORT_LEVELS, findProgram, shellPath, stripAnsi } from './util';

// Antigravity 适配器：驱动本机装好的 Antigravity 命令行（`agy`），用的是用户自己的登录。
// 会话走 `agy acp`（Antigravity 官方的 ACP 服务，Zed、JetBrains 接它用的也是这个），协议的部分在 acp.ts。
// Google 的条款允许第三方界面这样调用没改过的 Antigravity；不能做的是绕过它直接拿它的登录去调模型，所以这里不碰它的凭据。
// Antigravity 桌面版不带 agy，要另外装命令行。

export function findAgy(explicit?: string): string | null {
  // 明确指定了就只认它（测试里指向假的 agy，找不到也不能退回去用真的）
  if (explicit) return existsSync(explicit) ? resolve(explicit) : null;
  const win = process.platform === 'win32';
  const local = process.env.LOCALAPPDATA;
  // 官方安装脚本：macOS 和 Linux 装到 ~/.local/bin/agy（findProgram 本来就会看），Windows 装到 %LOCALAPPDATA%\agy\bin
  const extra = win && local ? [join(local, 'agy', 'bin')] : [];
  const found = findProgram(win ? ['agy.exe'] : ['agy'], extra, [process.env.AGY_EXECUTABLE]);
  // 用完整路径：会话开在任务的目录里、探测开在临时目录里，相对路径到那里就找不到了
  return found ? resolve(found) : null;
}

// agy 平常会装在哪些目录：这些地方人自己的终端里本来就找得到 agy（Homebrew、官方安装脚本的位置，加上 Host 自己的 PATH）
const usualDirs = (): string[] => {
  const local = process.env.LOCALAPPDATA;
  return [
    ...(process.env.PATH ?? '').split(delimiter).filter(Boolean),
    join(homedir(), '.local', 'bin'),
    ...(process.platform === 'win32' ? (local ? [join(local, 'agy', 'bin')] : []) : ['/opt/homebrew/bin', '/usr/local/bin']),
  ];
};

// 提示里让人运行的 agy 命令怎么写。装在平常的位置就只写 agy：写成 /opt/homebrew/bin/agy 这样的完整路径，人会以为路径写错了；
// 装在别处（终端里直接敲 agy 找不到）才写完整路径
export function agyCommand(exe: string, dirs = usualDirs(), platform = process.platform): string {
  const same = (a: string, b: string) => (platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  const usual = /^agy(\.exe)?$/i.test(basename(exe)) && dirs.some((d) => same(resolve(d), dirname(exe)));
  return usual ? 'agy' : shellPath(exe, platform);
}

// agy 是原生程序，直接跑。测试里的假 agy 是 node 脚本，用 Host 自己的运行时跑（在 Electron 里时只给这个子进程打开「当 Node 用」）
function launchOf(exe: string, args: string[]): AcpLaunch {
  if (!/\.[cm]?js$/i.test(exe)) return { command: exe, args };
  return { command: process.execPath, args: [exe, ...args], ...(process.versions.electron ? { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } } : {}) };
}

const run = (exe: string, args: string[], timeout = 15_000) =>
  new Promise<{ ok: boolean; out: string }>((resolve) => {
    const l = launchOf(exe, args);
    const child = execFile(l.command, l.args, { timeout, windowsHide: true, ...(l.env ? { env: l.env } : {}) }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: stripAnsi(`${stdout}\n${stderr}`).trim() }));
    // 不给它输入：命令行发现没登录时可能停下来等人，关掉输入它就直接结束
    child.stdin?.on('error', () => {});
    child.stdin?.end();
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

// ---- 模型 ----

// 模型列表用会话自己报的（ACP 的 model 设置项）：id 就是交给会话的写法，换模型时原样交回去。
// 不用 `agy models`：它的输出格式文档里没有保证，1.5.22 上按原来猜的格式一行都认不出来
// 第一项「默认」的名字是 Antigravity 自己的设置现在用的那个模型（界面显示成「默认（Gemini …）」），不知道就留空
export const modelChoices = (models: AcpModel[], defaultModel = ''): ModelChoice[] => [
  { id: 'default', label: defaultModel, description: '跟随 Antigravity 自己的设置', isDefault: true, main: true },
  ...models.filter((m) => m.id !== 'default').map((m) => ({ id: m.id, label: m.label, main: true })),
];

// ---- 适配器 ----

export function createAntigravityAdapter(opts: { executable?: string; clientVersion?: string } = {}): AgentAdapter {
  const version = opts.clientVersion ?? '0.0.0';
  // 两条路都写上：agy login 是不进界面直接登录；直接运行 agy，第一次它也会带着人登录。
  // Windows 上完整路径是按 PowerShell 的语法写的，所以写明在 PowerShell 里运行
  const loginHint = (exe: string) => {
    const cmd = agyCommand(exe);
    return `在${process.platform === 'win32' ? ' PowerShell ' : '终端'}里运行 ${cmd} login 登录一次（或者直接运行 ${cmd}，按它的提示登录）`;
  };

  // 最近一次从会话那里知道的：登录是好的，能选这些模型。真的会话开起来时、探测时都会更新
  let known: { exe: string; models: AcpModel[]; defaultModel: string; at: number } | null = null;
  const learn = (exe: string, models: AcpModel[], defaultModel?: string) => {
    const old = known?.exe === exe ? known : null;
    // 中途的设置更新可能不带模型、不知道默认是哪个，这时留着原来的
    known = { exe, models: models.length ? models : old?.models ?? [], defaultModel: defaultModel ?? old?.defaultModel ?? '', at: Date.now() };
  };
  // 开一个空会话问一下（不发消息、不调用模型）。同时来的几次合成一次
  let asking: { exe: string; result: ReturnType<typeof probeAcp> } | null = null;
  const ask = (exe: string) => {
    if (asking?.exe === exe) return asking.result;
    const result = probeAcp({ name: 'Antigravity', launch: launchOf(exe, ['acp']), clientVersion: version, timeoutMs: 15_000 }).then((r) => {
      if (r.auth === 'ok') learn(exe, r.models, r.defaultModel);
      else if (r.auth === 'required') known = null;
      return r;
    }).finally(() => {
      if (asking?.result === result) asking = null;
    });
    asking = { exe, result };
    return result;
  };

  return {
    id: 'antigravity',
    label: 'Antigravity',
    // models 是备用的：平时模型列表向会话要（listModels）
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
      // agy login --status：文档说登录了退出码是 0。它说登录了就信；
      // 它说没登录不直接信（1.5.22 上碰到过任务跑得通、它却报没登录），再开一个空会话问一下，以会话为准
      const [v, s] = await Promise.all([run(exe, ['--version']), run(exe, ['login', '--status'], 8000)]);
      const ver = /(\d+\.\d+\.\d+\S*)/.exec(v.out)?.[1];
      const base = { installed: true, ...(ver ? { version: ver } : {}) };
      const ready = { ...base, login: 'subscription' as const, detail: `用本机的 Antigravity 命令行（${exe}）和你现有的登录` };
      // 刚有会话开起来过，不用再问
      if (s.ok || (known?.exe === exe && Date.now() - known.at < 60_000)) return ready;
      const r = await ask(exe);
      if (r.auth === 'ok') return ready;
      if (r.auth === 'required') return { ...base, login: 'none', detail: `还没登录。${loginHint(exe)}，再在任务里发一条消息，这里会跟着更新` };
      // 看不出来就不说登录了没有，免得把能用的说成没登录
      return { ...base, detail: `没能确认 Antigravity 登录了没有（${r.error ?? '没有回应'}）。可以直接在任务里发一条消息试试；没登录的话，${loginHint(exe)}` };
    },

    // 它现在能选的模型（按账号和套餐）。刚从会话那里知道的直接用；不然开一个空会话问，不发消息、不调用模型
    async listModels() {
      const exe = findAgy(opts.executable);
      if (!exe) throw new Error('没有找到 Antigravity 命令行（agy）');
      if (known?.exe === exe && known.models.length && Date.now() - known.at < 5 * 60_000) return modelChoices(known.models, known.defaultModel);
      const r = await ask(exe);
      if (r.auth === 'required') throw new Error('Antigravity 还没登录');
      if (r.auth !== 'ok' || !r.models.length) throw new Error(r.error ?? 'Antigravity 没有报出能选的模型');
      return modelChoices(r.models, r.defaultModel);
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
        onSetup: (models, defaultModel) => learn(exe, models, defaultModel),
      }, start);
    },
  };
}
