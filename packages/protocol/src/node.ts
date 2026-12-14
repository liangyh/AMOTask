import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { HostAddress } from './client';

export * from './secure';

// 只在 Node 里用的部分：数据目录在哪、怎么找到正在运行的 Host。
// 这是 Host 和各个入口（桌面壳、命令行）之间的约定，所以放在协议包里，
// 但单独一个入口（@amotask/protocol/node），不让界面的打包带上 node 模块。

export interface HostFile {
  url: string;
  port: number;
  pid: number;
  startedAt: number;
  build?: string; // 桌面应用拉起时带上的构建号，用来看正在跑的 Host 和应用是不是同一个版本；在终端里起的没有
  launchedBy?: 'desktop'; // 桌面应用拉起的：退出应用时一起停掉。在终端里起的没有这个，退出应用不管它
}

// 数据不放在程序文件夹里。可以用 AMOTASK_DATA_DIR 改位置。
export function defaultDataDir(): string {
  if (process.env.AMOTASK_DATA_DIR) return process.env.AMOTASK_DATA_DIR;
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'AMOTask');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'AMOTask');
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'amotask');
}

export const hostFilePath = (dataDir: string) => join(dataDir, 'host.json');
export const tokenFilePath = (dataDir: string) => join(dataDir, 'host-token');

export function readHostFile(dataDir: string): HostFile | null {
  try {
    return JSON.parse(readFileSync(hostFilePath(dataDir), 'utf8')) as HostFile;
  } catch {
    return null;
  }
}

// 找到正在运行的 Host：读 host.json 和令牌，再问一次健康检查确认它真的活着
export async function locateHost(dataDir = defaultDataDir()): Promise<HostAddress | null> {
  const file = readHostFile(dataDir);
  if (!file || !existsSync(tokenFilePath(dataDir))) return null;
  try {
    const res = await fetch(`${file.url}/api/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await res.json()) as { ok?: boolean; name?: string };
    if (!body.ok || body.name !== 'amotask-host') return null;
  } catch {
    return null;
  }
  return { url: file.url, token: readFileSync(tokenFilePath(dataDir), 'utf8').trim() };
}
