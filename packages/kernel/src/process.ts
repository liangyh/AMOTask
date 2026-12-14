import { execFileSync, spawn, type ChildProcess } from 'node:child_process';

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

// 把命令的输出字节解成文字。mac 和 Linux 上都是 UTF-8。
// Windows 上混着两种：node、git 这类程序输出 UTF-8，cmd 自己（echo、dir、报错）按系统代码页输出，中文系统是 GBK。
// 没有窗口的 cmd 不认 chcp 65001，所以在读这一侧按行判断：这一行是合法 UTF-8 就按 UTF-8，不是就按系统代码页。
// 不带换行的半行（提示符、进度）如果已经是合法 UTF-8 就先显示，不然等换行或结束再解。
export interface OutputDecoder {
  write(chunk: Buffer): string;
  end(): string;
}

const CODE_PAGES: Record<number, string> = { 936: 'gb18030', 54936: 'gb18030', 950: 'big5', 932: 'shift_jis', 949: 'euc-kr', 866: 'ibm866', 1252: 'windows-1252' };
let legacy: TextDecoder | null | undefined;
function legacyDecoder(): TextDecoder | null {
  if (legacy !== undefined) return legacy;
  legacy = null;
  try {
    const out = execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'chcp'], { windowsHide: true, timeout: 5000 }).toString('latin1');
    const label = CODE_PAGES[Number(/(\d+)\s*$/.exec(out.trim())?.[1])];
    if (label) legacy = new TextDecoder(label);
  } catch {
    // 查不到就只按 UTF-8 解
  }
  return legacy;
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });
const looseUtf8 = new TextDecoder('utf-8');
function decodeLine(bytes: Buffer): string {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return (legacyDecoder() ?? looseUtf8).decode(bytes);
  }
}

const MAX_PENDING = 8 * 1024; // 一直不换行的话，攒到这么多也解出来

export function outputDecoder(): OutputDecoder {
  if (process.platform !== 'win32') {
    const d = new TextDecoder('utf-8');
    return { write: (c) => d.decode(c, { stream: true }), end: () => d.decode() };
  }
  let pending: Buffer = Buffer.alloc(0);
  return {
    write(chunk) {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      const nl = pending.lastIndexOf(0x0a);
      let text = '';
      if (nl >= 0) {
        for (let start = 0; start <= nl; ) {
          const i = pending.indexOf(0x0a, start);
          text += decodeLine(pending.subarray(start, i + 1));
          start = i + 1;
        }
        pending = pending.subarray(nl + 1);
      }
      if (pending.length) {
        try {
          text += strictUtf8.decode(pending);
          pending = Buffer.alloc(0);
        } catch {
          if (pending.length > MAX_PENDING) {
            text += decodeLine(pending);
            pending = Buffer.alloc(0);
          }
        }
      }
      return text;
    },
    end() {
      const text = pending.length ? decodeLine(pending) : '';
      pending = Buffer.alloc(0);
      return text;
    },
  };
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
