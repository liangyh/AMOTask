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

// 去掉终端颜色控制符
export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
