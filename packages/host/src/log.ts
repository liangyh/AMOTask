import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { format } from 'node:util';

// Host 的日志：写到数据目录下的 logs/host.log。桌面应用拉起 Host 时不留任何输出，出了问题就看这里。
// 超过 5MB 就把旧的挪成 host.1.log、host.2.log，最多留三份，不会一直变大。
// 在终端里跑 Host（npm run host）时，终端里照样能看到。

const MAX_SIZE = 5 * 1024 * 1024;
const KEEP = 3; // host.log 加上 host.1.log、host.2.log

// 往 logs/host.log 里追加一行，满了就滚动。单独拿出来，测试不用动全局的 console
export function logWriter(dataDir: string, maxSize = MAX_SIZE): { file: string; write(level: string, args: unknown[]): void } {
  const dir = join(dataDir, 'logs');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'host.log');
  let size = existsSync(file) ? statSync(file).size : 0;
  const rotate = () => {
    rmSync(`${file}.${KEEP - 1}`, { force: true });
    for (let i = KEEP - 2; i >= 1; i--) if (existsSync(`${file}.${i}`)) renameSync(`${file}.${i}`, `${file}.${i + 1}`);
    if (existsSync(file)) renameSync(file, `${file}.1`);
    size = 0;
  };
  const write = (level: string, args: unknown[]) => {
    const line = `${new Date().toISOString()} ${level} ${format(...args)}\n`;
    try {
      if (size > 0 && size + Buffer.byteLength(line) > maxSize) rotate();
      appendFileSync(file, line);
      size += Buffer.byteLength(line);
    } catch {
      // 日志写不进去（磁盘满了、目录没了）不能让 Host 跟着出问题
    }
  };
  return { file, write };
}

// Host 进程开日志：console 的输出照常，同时写进文件；没接住的错误也记下来
export function startLog(dataDir: string): string {
  const { file, write } = logWriter(dataDir);
  for (const [method, level] of [['log', 'INFO'], ['info', 'INFO'], ['warn', 'WARN'], ['error', 'ERROR']] as const) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]) => {
      write(level, args);
      original(...args);
    };
  }
  // 没接住的错误：先记下来。同步代码里的错误会让进程退出，退出前一定要留下原因
  process.on('uncaughtException', (e) => {
    write('FATAL', ['没接住的错误，Host 退出', e]);
    process.exit(1);
  });
  process.on('unhandledRejection', (e) => write('ERROR', ['没接住的 Promise 错误', e]));
  return file;
}
