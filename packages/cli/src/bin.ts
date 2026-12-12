import { HostClient, isCommandType, isQueryType, type EventEnvelope, type Task } from '@amotask/protocol';
import { defaultDataDir, locateHost } from '@amotask/protocol/node';

// amotask 命令行：和界面一样，只发命令、查询、看事件。
// 用它可以不开界面把同一条流程跑一遍。

const USAGE = `用法：amotask <命令> [--data 数据目录]

  status                     Host 是否在运行
  cmd <类型> '<JSON>'        发一条命令，例如 amotask cmd task.create '{"need":"给登录加重试"}'
  query <类型> ['<JSON>']    查询，例如 amotask query task.list
  watch [--since 序号]       持续打印事件
  demo                       建一个任务，等假 agent 请求批准，批准，等到待审阅
  stop                       让 Host 停下来`;

const argv = process.argv.slice(2);
const dataIdx = argv.indexOf('--data');
const dataDir = dataIdx >= 0 ? argv.splice(dataIdx, 2)[1]! : defaultDataDir();
const sinceIdx = argv.indexOf('--since');
const since = sinceIdx >= 0 ? Number(argv.splice(sinceIdx, 2)[1]) : 0;
const [verb, a, b] = argv;

const print = (x: unknown) => console.log(JSON.stringify(x, null, 2));
const line = (e: EventEnvelope) => `#${e.seq} ${e.type} ${JSON.stringify(e.payload)}`;

async function main(): Promise<number> {
  if (!verb || verb === 'help' || verb === '--help') {
    console.log(USAGE);
    return verb ? 0 : 1;
  }
  const addr = await locateHost(dataDir);
  if (verb === 'status') {
    console.log(addr ? `Host 在运行：${addr.url}（数据目录 ${dataDir}）` : `没有找到运行中的 Host（数据目录 ${dataDir}）`);
    return addr ? 0 : 1;
  }
  if (!addr) {
    console.error(`没有找到运行中的 Host（数据目录 ${dataDir}）。先启动它：npm run host`);
    return 1;
  }
  const host = new HostClient(addr, 'cli');

  if (verb === 'cmd') {
    if (!a || !isCommandType(a)) return bad(`没有这种命令：${a ?? ''}`);
    const r = await host.command(a, JSON.parse(b ?? '{}'));
    print(r);
    return r.ok ? 0 : 1;
  }
  if (verb === 'query') {
    if (!a || !isQueryType(a)) return bad(`没有这种查询：${a ?? ''}`);
    print((await host.query(a, JSON.parse(b ?? '{}'))).data);
    return 0;
  }
  if (verb === 'watch') {
    host.subscribe(since, (e) => console.log(line(e)));
    return new Promise(() => {}); // 一直看，直到 Ctrl+C
  }
  if (verb === 'stop') {
    await fetch(`${addr.url}/api/shutdown`, { method: 'POST', headers: { authorization: `Bearer ${addr.token}` } });
    console.log('已请求 Host 停止');
    return 0;
  }
  if (verb === 'demo') return demo(host);
  return bad(`不认识的命令：${verb}`);
}

function bad(msg: string): number {
  console.error(msg);
  console.error(USAGE);
  return 1;
}

// 不开界面跑通整条流程：这是 M0 的完成标准之一
async function demo(host: HostClient): Promise<number> {
  const { seq } = await host.query('task.list', {});
  let taskId = '';
  let done: (code: number) => void;
  const finished = new Promise<number>((r) => (done = r));
  const timer = setTimeout(() => {
    console.error('等了 30 秒还没走完');
    done(1);
  }, 30_000);

  const off = host.subscribe(seq, (e) => {
    console.log(line(e));
    if (e.type === 'approval.requested' && e.payload && (e.payload as { taskId: string }).taskId === taskId) {
      const p = e.payload as { sessionId: string; itemId: string };
      console.log('→ 批准');
      void host.command('approval.respond', { sessionId: p.sessionId, itemId: p.itemId, decision: 'approve' });
    }
    if (e.type === 'task.statusChanged') {
      const p = e.payload as { taskId: string; to: Task['status'] };
      if (p.taskId === taskId && (p.to === 'in_review' || p.to === 'failed')) done(p.to === 'in_review' ? 0 : 1);
    }
  });

  const r = await host.command('task.create', { need: '登录接口偶发 502。给登录请求加重试，补上单元测试。' });
  if (!r.ok) {
    console.error(`建任务失败：${r.code} ${r.message}`);
    return 1;
  }
  taskId = r.data.taskId;
  console.log(`→ 已建任务 ${taskId}`);
  const code = await finished;
  clearTimeout(timer);
  off();
  console.log(code === 0 ? '流程走通：任务到了待审阅' : '流程没走通');
  return code;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
