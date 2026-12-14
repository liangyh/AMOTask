import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createAntigravityAdapter, createClaudeAdapter, createCodexAdapter, createFakeAdapter, type AgentAdapter } from '@amotask/agent-adapters';
import { createKernel, type KernelHandle } from '@amotask/kernel';
import { createOrg, destroyHub, hubExists, startHub, type HubHandle } from '@amotask/hub';
import { deviceModule, orgModule, projectModule, runModule, sessionModule, taskModule, terminalModule, workspaceModule, type GhRunner, type Opener } from '@amotask/modules';
import { defaultDataDir, hostFilePath, readHostFile, tokenFilePath, type HostFile } from '@amotask/protocol/node';
import { applyHub, connectHub, discoverHubs, startLocalServer } from '@amotask/transports';
import pkg from '../../../package.json' with { type: 'json' };

// Host：每台设备一个的常驻进程。这里只做装配：内核 + 功能模块 + 入口适配。

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

export class HostAlreadyRunning extends Error {
  constructor(readonly file: HostFile) {
    super(`这个数据目录已经有一个 Host 在运行（进程 ${file.pid}，${file.url}）`);
  }
}

export interface HostHandle {
  url: string;
  token: string;
  dataDir: string;
  kernel: KernelHandle;
  stop(): Promise<void>;
}

export interface HostOptions {
  dataDir?: string;
  port?: number;
  uiDir?: string;
  corsOrigins?: string[];
  adapters?: AgentAdapter[];
  open?: Opener; // 怎么在这台设备上打开目录和终端；不给就用系统自带的程序
  gh?: GhRunner; // 怎么调 gh 开 PR；不给就用系统里装的 gh
  onShutdownRequest?: () => void;
  build?: string; // 构建号，写进 host.json：桌面应用用它判断 Host 是不是旧版本
  launchedBy?: 'desktop'; // 谁拉起的，写进 host.json：桌面应用退出时只停自己拉起的 Host
  org?: OrgNetOptions;
}

// 组网用的网络设置。平时都不用给；测试和本机试用时把它们收在回环地址上
export interface OrgNetOptions {
  lan?: boolean; // false：Hub 只听回环地址，也不在局域网里广播找组织（同一台电脑上起两个 Host 试用时用）
  hubPort?: number; // 这台设备创建组织时 Hub 第一次用哪个端口；0 是随便找一个
  discoveryPort?: number | false; // 局域网发现用的 UDP 端口；false 是不应答、也不去找
  retryMs?: number[]; // 和主机断线后隔多久重连；测试里给短的
  pollMs?: number; // 加入申请发出后隔多久问一次结果；测试里给短的
}

export const DEFAULT_PORT = 47600;

export async function startHost(opts: HostOptions = {}): Promise<HostHandle> {
  // 一律用绝对路径：数据目录下的 worktree 路径会交给 git 和 agent，它们的当前目录不是 Host 的
  const dataDir = resolve(opts.dataDir ?? defaultDataDir());
  mkdirSync(dataDir, { recursive: true });
  const hostFile = hostFilePath(dataDir);
  const tokenFile = tokenFilePath(dataDir);

  // 每个数据目录只能有一个 Host
  // host.json 坏了或里面的进程已经不在，就当成没有，接着启动
  const old = readHostFile(dataDir);
  if (old && old.pid !== process.pid && alive(old.pid)) throw new HostAlreadyRunning(old);

  // 本机令牌：保留已有的，窗口和命令行重启后还能连上
  let token: string;
  if (existsSync(tokenFile)) token = readFileSync(tokenFile, 'utf8').trim();
  else {
    token = randomBytes(32).toString('hex');
    writeFileSync(tokenFile, token, { mode: 0o600 });
  }
  if (process.platform !== 'win32') chmodSync(tokenFile, 0o600);

  // 接一种新的 agent：在这里加一个适配器。演示 agent 一直留着，没装任何 agent 时也能把流程走一遍。
  const adapters = opts.adapters ?? [createClaudeAdapter(), createCodexAdapter({ clientVersion: pkg.version }), createAntigravityAdapter({ clientVersion: pkg.version }), createFakeAdapter()];
  // 新任务默认用第一个装好的 agent
  const installed = await Promise.all(adapters.map((a) => a.probe().then((p) => p.installed, () => false)));
  const defaultAgent = adapters.find((_, i) => installed[i])?.id ?? adapters.at(-1)!.id;
  // 组织：这台设备创建组织后，Hub 就在这个进程里启动（数据是数据目录下的 hub.db）；加入别人的组织时只用到连接
  const lan = opts.org?.lan !== false;
  const discoveryPort = opts.org?.discoveryPort;
  let hub: HubHandle | null = null;
  const org = orgModule({
    dataDir, version: pkg.version,
    net: {
      connect: (o) => connectHub({ ...o, ...(opts.org?.retryMs ? { retryMs: opts.org.retryMs } : {}) }),
      apply: applyHub,
      discover: (deep) => (discoveryPort === false ? Promise.resolve([]) : discoverHubs({ lan, deep: !!deep, ...(discoveryPort ? { port: discoveryPort } : {}) })),
    },
    ...(opts.org?.pollMs ? { pollMs: opts.org.pollMs } : {}),
    hub: {
      exists: () => hubExists(dataDir),
      create: (input) => createOrg(dataDir, input),
      async start() {
        hub ??= await startHub({ dataDir, bind: lan ? '0.0.0.0' : '127.0.0.1', ...(opts.org?.hubPort !== undefined ? { port: opts.org.hubPort } : {}), ...(discoveryPort !== undefined ? { discoveryPort } : {}) });
        return { port: hub.port };
      },
      async stop() {
        await hub?.close();
        hub = null;
      },
      async destroy() {
        destroyHub(dataDir);
      },
    },
  });
  const kernel = await createKernel({
    dataDir,
    // 任务的 worktree 放在数据目录下面，不放进项目仓库里。org 放在最后：它启动时要问别的模块这台设备有哪些 agent 和项目
    modules: [deviceModule({ dataDir, version: pkg.version }), projectModule(), taskModule({ defaultAgent }), sessionModule({ adapters, attachmentsDir: join(dataDir, 'attachments') }), workspaceModule({ worktreesDir: join(dataDir, 'worktrees'), open: opts.open, gh: opts.gh }), terminalModule(), runModule(), org],
    // 经主机转来的命令，让不让在这台设备上执行，由设备策略决定
    policy: org.policy,
  });

  const listen = (port: number) =>
    startLocalServer({
      kernel, token, port, uiDir: opts.uiDir, corsOrigins: opts.corsOrigins, onShutdown: opts.onShutdownRequest,
      info: { defaultAgent },
    });
  let server;
  try {
    server = await listen(opts.port ?? DEFAULT_PORT);
  } catch (e) {
    // 默认端口被占用时换一个空闲的；明确指定了端口就照实报错
    if (opts.port !== undefined || (e as NodeJS.ErrnoException).code !== 'EADDRINUSE') {
      await kernel.close();
      throw e;
    }
    server = await listen(0);
  }

  const file: HostFile = { url: server.url, port: server.port, pid: process.pid, startedAt: Date.now(), ...(opts.build ? { build: opts.build } : {}), ...(opts.launchedBy ? { launchedBy: opts.launchedBy } : {}) };
  writeFileSync(hostFile, JSON.stringify(file, null, 2));

  return {
    url: server.url,
    token,
    dataDir,
    kernel,
    async stop() {
      await server.close();
      await kernel.close();
      rmSync(hostFile, { force: true });
    },
  };
}
