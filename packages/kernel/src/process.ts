import { spawn, type ChildProcess } from 'node:child_process';

// 在这台设备上用用户自己的 shell 跑一段命令：终端标签页和项目的 setup 脚本都用它。
// 不是真正的终端（没有 PTY），要人按键的程序用不了。

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g; // 颜色之类的控制字符，界面上显示不了

// 输出整理成界面能显示的：去掉控制字符，换行统一成 \n
export const cleanOutput = (s: string): string => s.replace(ANSI, '').replace(/\r\n/g, '\n');

// mac 和 Linux 用登录 shell（读得到 PATH 里的 node、npm），Windows 用 cmd
export function shellCommand(command: string): [string, string[]] {
  if (process.platform === 'win32') return [process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command]];
  return [process.env.SHELL || '/bin/sh', ['-lc', command]];
}

export function spawnShell(command: string, opts: { cwd: string; env?: Record<string, string> }): ChildProcess {
  const [cmd, args] = shellCommand(command);
  return spawn(cmd, args, {
    cwd: opts.cwd,
    detached: process.platform !== 'win32', // 自成一个进程组，停的时候能连子进程一起停
    windowsHide: true,
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', TERM: 'dumb', CI: '1', ...opts.env },
  });
}

// 停掉一个进程，连同它起的子进程
export function killTree(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
  else {
    try {
      process.kill(-child.pid, 'SIGTERM'); // 整个进程组
    } catch {
      child.kill('SIGTERM');
    }
  }
}
