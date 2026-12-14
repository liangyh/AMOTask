import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeAdapter, type AgentAdapter } from '@amotask/agent-adapters';
import { startHost, type HostHandle, type HostOptions } from '@amotask/host';
import { HostClient, type EventEnvelope, type EventType } from '@amotask/protocol';

// 测试用：起一个真的 Host（临时数据目录、随机端口、不带延迟的假 agent），
// 再给一个和界面、命令行用的一模一样的客户端。

export interface TestHost {
  host: HostHandle;
  client: HostClient;
  dataDir: string;
  events: EventEnvelope[];
  // 等到出现一个满足条件的事件（已经收到过的也算）
  waitFor<T extends EventType>(type: T, match?: (e: EventEnvelope<T>) => boolean, timeoutMs?: number): Promise<EventEnvelope<T>>;
  halt(): Promise<void>; // 停掉 Host，数据留着（模拟这台电脑关机）；之后用 restart 再开
  restart(): Promise<void>; // 同一个数据目录上停掉再启动，模拟 Host 重启
  stop(): Promise<void>;
}

export async function createTestHost(opts: { dataDir?: string; keepData?: boolean; adapters?: AgentAdapter[]; open?: HostOptions['open']; gh?: HostOptions['gh']; build?: string; launchedBy?: 'desktop' } = {}): Promise<TestHost> {
  const dataDir = opts.dataDir ?? mkdtempSync(join(tmpdir(), 'amotask-test-'));
  const events: EventEnvelope[] = [];
  const waiters = new Set<() => void>();
  let off: () => void = () => {};

  const boot = async () => {
    const host = await startHost({ dataDir, port: 0, adapters: opts.adapters ?? [createFakeAdapter({ delayMs: 0 })],
      // 测试里不真的去开文件管理器和终端
      open: opts.open ?? (async () => {}),
      ...(opts.build ? { build: opts.build } : {}),
      ...(opts.launchedBy ? { launchedBy: opts.launchedBy } : {}),
      // 测试里默认当作没装 gh
      gh: opts.gh ?? (async () => { throw Object.assign(new Error('没装 gh'), { code: 'ENOENT' }); }),
      // 组网只在回环地址上进行，端口随便找，不在局域网里广播
      org: { lan: false, hubPort: 0, discoveryPort: false, retryMs: [100, 200, 400], pollMs: 60 },
    });
    const client = new HostClient({ url: host.url, token: host.token }, 'cli');
    off = client.subscribe(events.at(-1)?.seq ?? 0, (e) => {
      events.push(e);
      for (const w of [...waiters]) w();
    });
    return { host, client };
  };
  let { host, client } = await boot();
  let halted = false;

  const t: TestHost = {
    host,
    client,
    dataDir,
    events,
    waitFor(type, match = () => true, timeoutMs = 5000) {
      return new Promise((resolve, reject) => {
        const look = () => {
          const hit = events.find((e) => e.type === type && match(e as EventEnvelope<typeof type>));
          if (!hit) return false;
          waiters.delete(look);
          clearTimeout(timer);
          resolve(hit as EventEnvelope<typeof type>);
          return true;
        };
        const timer = setTimeout(() => {
          waiters.delete(look);
          reject(new Error(`等了 ${timeoutMs} 毫秒没等到事件 ${type}；收到过：${events.map((e) => e.type).join(', ')}`));
        }, timeoutMs);
        if (!look()) waiters.add(look);
      });
    },
    async halt() {
      if (halted) return;
      halted = true;
      off();
      await host.stop();
    },
    async restart() {
      await t.halt();
      ({ host, client } = await boot());
      halted = false;
      t.host = host;
      t.client = client;
    },
    async stop() {
      await t.halt();
      if (!opts.keepData) rmSync(dataDir, { recursive: true, force: true });
    },
  };
  return t;
}
