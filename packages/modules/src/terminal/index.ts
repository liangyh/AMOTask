import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { CommandError, type Kernel, type Module } from '@amotask/kernel';
import { newId, type TerminalRun } from '@amotask/protocol';

// terminal 模块：在任务的目录里跑一次性的命令（npm test、git status 这类），实时看输出。
// 它不是真正的终端（没有 PTY）：交互式程序（vim、要你按键的命令）用不了，要完整终端用「在终端里打开」。
// 输出只放在内存里、不进事件日志，界面边跑边来取；每个任务只留最近几次。开始和结束发事件。

const MAX_OUTPUT = 256 * 1024; // 每次最多留这么多输出，多了丢掉开头
const KEEP_RUNS = 20; // 每个任务最多留几次
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g; // 颜色之类的控制字符，界面上显示不了

interface Run extends TerminalRun { child: ChildProcess | null }

// 用这台设备上用户自己的 shell 跑：mac 和 Linux 用登录 shell（读得到 PATH 里的 node、npm），Windows 用 cmd
function shellOf(command: string): [string, string[]] {
  if (process.platform === 'win32') return [process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command]];
  return [process.env.SHELL || '/bin/sh', ['-lc', command]];
}

// 停掉一次命令，连同它起的子进程
function kill(child: ChildProcess) {
  if (!child.pid) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
  else {
    try {
      process.kill(-child.pid, 'SIGTERM'); // 整个进程组
    } catch {
      child.kill('SIGTERM');
    }
  }
}

export function terminalModule(): Module {
  const runs = new Map<string, Run>();
  const byTask = new Map<string, string[]>();
  const view = ({ child: _c, ...r }: Run): TerminalRun => r;

  return {
    name: 'terminal',
    setup(k: Kernel) {
      k.commands.register('terminal.run', 'terminal', async (p, ctx) => {
        const cwd = p.cwd;
        if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new CommandError('not_a_directory', `这个目录不在了：${cwd}`);
        const [cmd, args] = shellOf(p.command);
        const run: Run = { id: newId('term'), taskId: p.taskId, command: p.command, cwd, output: '', exitCode: null, running: true, startedAt: Date.now(), endedAt: null, child: null };
        const child = spawn(cmd, args, {
          cwd,
          detached: process.platform !== 'win32', // 自成一个进程组，停的时候能连子进程一起停
          windowsHide: true,
          env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', TERM: 'dumb', CI: '1' },
        });
        run.child = child;
        const add = (chunk: Buffer) => {
          run.output = (run.output + chunk.toString('utf8').replace(ANSI, '').replace(/\r\n/g, '\n')).slice(-MAX_OUTPUT);
        };
        child.stdout?.on('data', add);
        child.stderr?.on('data', add);
        const end = (code: number | null, error?: string) => {
          if (!run.running) return;
          if (error) run.output += `\n${error}\n`;
          run.running = false;
          run.exitCode = code;
          run.endedAt = Date.now();
          run.child = null;
          k.events.append('terminal.exited', { runId: run.id, taskId: run.taskId, exitCode: code });
        };
        child.on('error', (e) => end(null, e.message));
        child.on('close', (code) => end(code));
        runs.set(run.id, run);
        // 每个任务只留最近几次
        const list = [...(byTask.get(p.taskId) ?? []), run.id];
        while (list.length > KEEP_RUNS) runs.delete(list.shift()!);
        byTask.set(p.taskId, list);
        ctx.emit('terminal.started', { run: view(run) });
        return { runId: run.id };
      });

      k.commands.register('terminal.kill', 'terminal', async (p) => {
        const run = runs.get(p.runId);
        if (!run) throw new CommandError('not_found', '这次命令已经不在了');
        if (run.child) kill(run.child);
        return {};
      });

      k.queries.register('terminal.runs', (p) => (byTask.get(p.taskId) ?? []).flatMap((id) => (runs.has(id) ? [view(runs.get(id)!)] : [])));
    },
    async stop() {
      for (const r of runs.values()) if (r.child) kill(r.child);
    },
  };
}
