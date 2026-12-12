import type { Kernel, Module } from '@amotask/kernel';
import type { CommandPayload, CommandType, EventEnvelope, EventType, Task, TaskStatus } from '@amotask/protocol';

// run 模块：把一个任务从派发到完成串起来。
// 它不直接调 task 和 session，只做两件事：听事件，发命令。
// 所以 task 不知道 agent，session 不知道任务状态，跨模块的流程都在这一个文件里。

const is = <T extends EventType>(e: EventEnvelope, type: T): e is EventEnvelope<T> => e.type === type;

export function runModule(): Module {
  let off: (() => void) | null = null;
  let chain: Promise<void> = Promise.resolve();

  return {
    name: 'run',
    setup(k: Kernel) {
      // 命令 id 由事件序号推出来：同一个事件重放时不会重复执行
      const send = async <T extends CommandType>(e: EventEnvelope, step: string, type: T, payload: CommandPayload<T>) => {
        const r = await k.commands.dispatch({
          id: `run:${e.seq}:${step}`, type, payload, actor: { kind: 'system', id: 'run' }, origin: 'system',
        });
        if (!r.ok) console.error(`[run] ${type} 被拒绝（${r.code}）：${r.message}`);
        return r;
      };
      const move = (e: EventEnvelope, taskId: string, status: TaskStatus, step: string = status) =>
        send(e, `move-${step}`, 'task.move', { taskId, status });
      const taskOf = (taskId: string): Task | null => {
        const r = k.queries.run('task.get', { taskId });
        return r.ok ? (r.data as Task | null) : null;
      };

      const handle = async (e: EventEnvelope) => {
        if (is(e, 'task.created') && e.payload.autoStart) {
          const t = e.payload.task;
          await move(e, t.id, 'queued');
          // 准备工作区（建分支和 worktree）是 M1 的 workspace 模块的事，这里先直接通过
          await move(e, t.id, 'preparing');
          await move(e, t.id, 'running');
          await send(e, 'start', 'session.start', { taskId: t.id, agent: t.agent, prompt: t.need });
        } else if (is(e, 'approval.requested')) {
          await move(e, e.payload.taskId, 'needs_input');
        } else if (is(e, 'approval.resolved')) {
          await move(e, e.payload.taskId, 'running');
        } else if (is(e, 'session.statusChanged') && e.payload.status === 'running') {
          // 审阅时追加了要求，任务回到进行中
          if (taskOf(e.payload.taskId)?.status === 'in_review') await move(e, e.payload.taskId, 'running');
        } else if (is(e, 'session.turnCompleted')) {
          const status = taskOf(e.payload.taskId)?.status;
          if (status !== 'running' && status !== 'needs_input') return;
          await move(e, e.payload.taskId, e.payload.outcome === 'done' ? 'in_review' : 'failed');
        }
      };

      // 事件按到达顺序一个个处理，前一个的命令发完再处理下一个
      off = k.events.subscribe((e) => {
        chain = chain.then(() => handle(e)).catch((err) => console.error('[run] 处理事件出错', err));
      });
    },
    async stop() {
      off?.();
      await chain;
    },
  };
}
