import { HostAlreadyRunning, startHost } from './host';

// Host 的入口。用法：amotask-host [--data 目录] [--port 端口] [--ui 界面目录] [--cors 来源]
// 桌面应用用 Electron 自带的 Node 以独立进程拉起它，所以关掉窗口会话不会断。

// 桌面应用用 Electron 自带的 Node 拉起 Host 时会带上这个变量。它不能传给 agent 和 agent 跑的命令，
// 否则它们启动的 Electron 程序（比如编辑器）会被当成 Node 来跑。
delete process.env.ELECTRON_RUN_AS_NODE;

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main() {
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
