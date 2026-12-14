import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

// 几个适配器都用得到的小工具。

// 是一个普通的 git 仓库（.git 是目录）。worktree 的 .git 是个文件，会被排除：任务的 worktree 不该出现在「最近的仓库」里
export const isRepo = (p: string) => {
  try {
    return statSync(join(p, '.git')).isDirectory();
  } catch {
    return false;
  }
};

// 找本机装的命令行程序。Host 可能是从桌面应用拉起的，那时 PATH 很短，所以常见的安装位置也要看
export function findProgram(names: string[], extraDirs: string[], explicit: (string | undefined)[] = []): string | null {
  const win = process.platform === 'win32';
  const home = homedir();
  // 用 nvm 装的 node，全局命令在各个版本的 bin 下面
  const nvm = (() => {
    const root = join(home, '.nvm', 'versions', 'node');
    try {
      return readdirSync(root).sort().reverse().map((v) => join(root, v, 'bin'));
    } catch {
      return [];
    }
  })();
  const dirs = [
    ...(process.env.PATH ?? '').split(delimiter).filter(Boolean),
    join(home, '.local', 'bin'),
    ...extraDirs,
    ...(win ? [] : ['/opt/homebrew/bin', '/usr/local/bin', join(home, '.volta', 'bin'), ...nvm]),
  ];
  const candidates = [...explicit, ...dirs.flatMap((d) => names.map((n) => join(d, n)))];
  return candidates.find((c): c is string => !!c && existsSync(c)) ?? null;
}

// 比较两个版本号（2.1.345 和 2.1.40、0.167.0-alpha.3.2 和 0.167.0），按 semver 的规则：
// 主体逐段按数字比；主体一样时，正式版比预发布版（带 -alpha 之类的）新；都是预发布版时，后缀逐段比，数字按数字、别的按字母。
// 看不懂的段当 0
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const dash = v.indexOf('-');
    const core = (dash < 0 ? v : v.slice(0, dash)).split('.').map((s) => Number.parseInt(s, 10) || 0);
    return { core, pre: dash < 0 ? [] : v.slice(dash + 1).split('.') };
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.core.length, pb.core.length); i++) {
    const d = (pa.core[i] ?? 0) - (pb.core[i] ?? 0);
    if (d) return d;
  }
  if (!pa.pre.length || !pb.pre.length) return pb.pre.length - pa.pre.length;
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const nx = /^\d+$/.test(x) ? Number(x) : null;
    const ny = /^\d+$/.test(y) ? Number(y) : null;
    const d = nx !== null && ny !== null ? nx - ny : nx !== null ? -1 : ny !== null ? 1 : x < y ? -1 : x > y ? 1 : 0;
    if (d) return d;
  }
  return 0;
}

// 在终端里能直接粘贴、当命令运行的路径。macOS 和 Linux：有空格（比如 Application Support）或别的特殊字符就加单引号。
// Windows 按 PowerShell（Windows 终端默认的）写：加了引号的路径要在前面放 & 才会被当成命令
export const shellPath = (p: string, platform = process.platform) =>
  platform === 'win32' ? `& '${p.replace(/'/g, `''`)}'` : /^[\w./-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`;

// 「在哪里运行哪条命令」的说法，给没登录时的提示用。exe 是完整路径，args 是跟在后面的参数。
// Windows 上 shellPath 写的是 PowerShell 的语法（cmd 不认 &），所以要写明在 PowerShell 里运行
export const runInTerminal = (exe: string, args: string, platform = process.platform) =>
  `在${platform === 'win32' ? ' PowerShell ' : '终端'}里运行 ${shellPath(exe, platform)} ${args}`;

// 列出目录里的子目录名，读不到给空
export function subdirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

// 读文件的第一行（最多读 max 字节）。读不到给 null
export function firstLine(file: string, max = 256 * 1024): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(max);
    const n = readSync(fd, buf, 0, max, 0);
    const text = buf.subarray(0, n).toString('utf8');
    const end = text.indexOf('\n');
    return end >= 0 ? text.slice(0, end) : text;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// 思考强度。Claude Code 和 Codex 都是这五档（具体模型不支持的档，agent 会自己降下来）；第一项「默认」是跟随 agent 自己的设置
export const EFFORT_LEVELS = [
  { id: 'default', label: '思考：默认', description: '跟随 agent 自己的设置' },
  { id: 'low', label: '思考：低', description: '想得少、回得快，适合简单的活' },
  { id: 'medium', label: '思考：中' },
  { id: 'high', label: '思考：高' },
  { id: 'xhigh', label: '思考：很高', description: '适合写代码和需要很多步的活' },
  { id: 'max', label: '思考：最高', description: '最慢、最费额度，留给最难的问题' },
];

// 去掉终端颜色控制符
export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
