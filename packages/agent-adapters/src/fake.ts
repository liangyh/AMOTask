import { EventQueue, type AgentAdapter, type AgentEvent, type AgentSession, type StartOptions } from './types';

// 假 agent：不调任何模型，按固定剧本走一遍「说话 → 用工具 → 请求批准 → 收尾」。
// M0 用它把命令、事件、界面整条链路跑通；测试里把 delayMs 设成 0。

export function createFakeAdapter(opts: { delayMs?: number } = {}): AgentAdapter {
  const delay = opts.delayMs ?? 350;
  const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());

  return {
    id: 'fake',
    label: '假 agent（演示用）',
    async probe() {
      return { installed: true, version: '0', loggedIn: true, detail: '内置的演示 agent，不调用模型' };
    },
    async start(start: StartOptions): Promise<AgentSession> {
      const q = new EventQueue<AgentEvent>();
      let n = 0;
      let stopped = false;
      let pending: { ref: string; resolve: (d: 'approve' | 'deny') => void } | null = null;
      const ref = (p: string) => `${p}${++n}`;

      // 一段话分几次吐出来，模拟流式输出
      const say = async (text: string) => {
        const r = ref('m');
        const parts = text.match(/.{1,12}/gs) ?? [text];
        let acc = '';
        for (const part of parts) {
          if (stopped) return;
          acc += part;
          q.push({ type: 'message', ref: r, text: acc, done: false });
          await sleep(delay / 4);
        }
        q.push({ type: 'message', ref: r, text: acc, done: true });
      };
      const tool = async (verb: string, target: string, meta?: string) => {
        const r = ref('t');
        q.push({ type: 'tool', ref: r, verb, target, state: 'running' });
        await sleep(delay);
        q.push({ type: 'tool', ref: r, verb, target, meta, state: 'ok' });
      };
      const ask = (title: string, command: string) =>
        new Promise<'approve' | 'deny'>((resolve) => {
          const r = ref('a');
          pending = { ref: r, resolve };
          q.push({ type: 'approval', ref: r, title, command });
        });

      const firstTurn = async () => {
        await say('收到。我先看一下现在的实现。');
        await tool('读取', 'src/auth/login.ts');
        await tool('编辑', 'src/auth/login.ts', '+38 −6');
        await say('改好了。接下来跑一遍测试，确认没有破坏现有行为。');
        const decision = await ask('想运行一条命令', 'npm test -- auth');
        if (stopped) return;
        if (decision === 'approve') {
          await tool('运行', 'npm test -- auth', '12 个通过');
          await say('测试通过，改动已完成，可以审阅了。');
        } else {
          await say('好的，不运行测试。改动已经做完，测试需要你自己跑一下。');
        }
        q.push({ type: 'turn', outcome: 'done' });
      };
      void firstTurn().catch((e) => q.push({ type: 'turn', outcome: 'failed', error: String(e) }));

      return {
        sessionRef: `fake-${Date.now()}`,
        events: q,
        async send(text) {
          await say(`收到补充要求：${text}。这是演示 agent，不会真的改代码。`);
          q.push({ type: 'turn', outcome: 'done' });
        },
        async respond(r, decision) {
          if (!pending || pending.ref !== r) throw new Error(`没有等待中的审批 ${r}`);
          const p = pending;
          pending = null;
          p.resolve(decision);
        },
        async interrupt() {
          stopped = true;
          pending?.resolve('deny');
          pending = null;
          q.push({ type: 'turn', outcome: 'interrupted' });
        },
        async dispose() {
          stopped = true;
          q.end();
        },
      };
    },
  };
}
