import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Answer } from '@amotask/protocol';
import { EventQueue, type AgentAdapter, type AgentEvent, type AgentSession, type StartOptions } from './types';

// 假 agent：不调任何模型，按固定剧本走一遍「说话 → 用工具 → 提问 → 请求批准 → 收尾」。
// 用它把命令、事件、界面整条链路跑通；测试里把 delayMs 设成 0。
// 需求里带「提问」两个字时，剧本里会多一步向人提问。

export function createFakeAdapter(opts: { delayMs?: number } = {}): AgentAdapter {
  const delay = opts.delayMs ?? 350;
  const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());

  return {
    id: 'fake',
    label: '演示 agent',
    capabilities: { needsProject: false, questions: true, resume: false, steer: false },
    async probe() {
      return { installed: true, version: '0', detail: '内置的演示 agent，不调用模型。选了项目时只会往 AMOTASK_DEMO.md 里加一行' };
    },
    async start(start: StartOptions): Promise<AgentSession> {
      const q = new EventQueue<AgentEvent>();
      let n = 0;
      let stopped = false;
      let pendingApproval: { ref: string; resolve: (d: 'approve' | 'deny') => void } | null = null;
      let pendingQuestion: { ref: string; resolve: (a: Answer[] | null) => void } | null = null;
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
      const approve = (title: string, command: string) =>
        new Promise<'approve' | 'deny'>((resolve) => {
          const r = ref('a');
          pendingApproval = { ref: r, resolve };
          q.push({ type: 'approval', ref: r, title, command, tool: 'Bash', always: 'npm test 开头的命令' });
        });
      const ask = () =>
        new Promise<Answer[] | null>((resolve) => {
          const r = ref('q');
          pendingQuestion = { ref: r, resolve };
          q.push({
            type: 'question', ref: r,
            questions: [{
              id: 'retry429', header: '重试范围', question: '429（限流）要不要也重试？', multiSelect: false,
              options: [{ label: '不重试', description: '只重试网络错误和 5xx' }, { label: '也重试', description: '按响应头里的等待时间退避' }],
            }],
          });
        });

      const firstTurn = async () => {
        await say('收到。我先看一下现在的实现。');
        await tool('读取', 'src/auth/login.ts');
        if (start.prompt.includes('提问')) {
          const answers = await ask();
          if (stopped) return;
          await say(answers ? `好的，按「${answers[0]?.values.join('、') ?? ''}」来做。` : '没有收到回答，我按只重试网络错误和 5xx 来做。');
        }
        // 有工作目录时真的写一个文件，这样「改动」里有东西可看、可合并
        if (start.cwd) {
          appendFileSync(join(start.cwd, 'AMOTASK_DEMO.md'), `- ${start.prompt.split('\n')[0]}\n`);
          await tool('编辑', 'AMOTASK_DEMO.md', '+1');
        } else await tool('编辑', 'src/auth/login.ts', '+38 −6');
        await say('改好了。接下来跑一遍测试，确认没有破坏现有行为。');
        const decision = await approve('想运行一条命令', 'npm test -- auth');
        if (stopped) return;
        if (decision === 'approve') {
          await tool('运行', 'npm test -- auth', '12 个通过');
          // 和真的 agent 一样用 Markdown 回复，演示时能看到列表、行内代码和代码块的样子
          await say('测试通过，改动已完成，可以审阅了。\n\n**改了什么**\n\n- `src/auth/login.ts`：登录请求失败时最多重试 3 次，间隔逐次加倍\n- 补了对应的单元测试\n\n验证用的命令：\n\n```bash\nnpm test -- auth\n```');
        } else {
          await say('好的，不运行测试。改动已经做完，测试需要你自己跑一下。');
        }
        q.push({ type: 'turn', outcome: 'done' });
      };
      void firstTurn().catch((e) => q.push({ type: 'turn', outcome: 'failed', error: String(e) }));

      return {
        events: q,
        async send(text) {
          // 被要求起草提交信息时，给一条像样的，演示「让 agent 起草」这一步
          if (text.includes('提交信息')) await say('给登录请求加上失败重试\n\n登录接口偶发 502 时最多重试 3 次，间隔逐次加倍。补了对应的单元测试。');
          else await say(`收到补充要求：${text}。这是演示 agent，不会真的改代码。`);
          q.push({ type: 'turn', outcome: 'done' });
        },
        async respond(r, decision) {
          if (!pendingApproval || pendingApproval.ref !== r) throw new Error(`没有等待中的审批 ${r}`);
          const p = pendingApproval;
          pendingApproval = null;
          p.resolve(decision);
        },
        async answer(r, answers) {
          if (!pendingQuestion || pendingQuestion.ref !== r) throw new Error(`没有等待中的提问 ${r}`);
          const p = pendingQuestion;
          pendingQuestion = null;
          p.resolve(answers);
        },
        async interrupt() {
          stopped = true;
          for (const p of [pendingApproval, pendingQuestion]) if (p) q.push({ type: 'cancelled', ref: p.ref });
          pendingApproval?.resolve('deny');
          pendingQuestion?.resolve(null);
          pendingApproval = pendingQuestion = null;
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
