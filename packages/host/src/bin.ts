import { resolve } from 'node:path';
import { defaultDataDir } from '@amotask/protocol/node';
import { HostAlreadyRunning, startHost } from './host';
import { startLog } from './log';

// Host 的入口。用法：amotask-host [--data 目录] [--port 端口] [--ui 界面目录] [--cors 来源] [--org-local] [--hub-port 端口]
// --org-local：组织只在这台电脑上试（Hub 只听回环地址，不在局域网里广播）。同一台电脑上起两个 Host 试组网时用
// 桌面应用用 Electron 自带的 Node 以独立进程拉起它：关掉窗口会话不会断，退出应用时桌面应用会请它停下。

// 桌面应用用 Electron 自带的 Node 拉起 Host 时会带上这个变量。它不能传给 agent 和 agent 跑的命令，
// 否则它们启动的 Electron 程序（比如编辑器）会被当成 Node 来跑。
delete process.env.ELECTRON_RUN_AS_NODE;
// 桌面应用带来的构建号和「是桌面应用拉起的」标记，同样不往下传
const build = process.env.AMOTASK_BUILD;
const launchedBy = process.env.AMOTASK_LAUNCHED_BY === 'desktop' ? ('desktop' as const) : undefined;
delete process.env.AMOTASK_BUILD;
delete process.env.AMOTASK_LAUNCHED_BY;

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main() {
  // 先开日志，启动时出的错也能留下来
  startLog(resolve(flag('data') ?? defaultDataDir()));
  let stopping = false;
  const stop = async (why: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[host] 正在停止（${why}）`);
    await host.stop();
    process.exit(0);
  };

  const port = flag('port');
  const cors = flag('cors');
  const host = await startHost({
    dataDir: flag('data'),
    port: port === undefined ? undefined : Number(port),
    uiDir: flag('ui'),
    corsOrigins: cors ? cors.split(',') : undefined,
    onShutdownRequest: () => void stop('收到停止请求'),
    ...(args.includes('--org-local') || flag('hub-port') ? { org: { ...(args.includes('--org-local') ? { lan: false } : {}), ...(flag('hub-port') ? { hubPort: Number(flag('hub-port')) } : {}) } } : {}),
    ...(build ? { build } : {}),
    ...(launchedBy ? { launchedBy } : {}),
  });
  console.log(`[host] 已启动 ${host.url}　数据目录 ${host.dataDir}`);
  process.on('SIGINT', () => void stop('SIGINT'));
  process.on('SIGTERM', () => void stop('SIGTERM'));
}

main().catch((e) => {
  if (e instanceof HostAlreadyRunning) {
    console.error(`[host] ${e.message}`);
    process.exit(2);
  }
  console.error('[host] 启动失败', e);
  process.exit(1);
});
