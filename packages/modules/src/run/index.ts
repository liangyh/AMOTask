import type { Kernel, Module } from '@amotask/kernel';
import type { CommandPayload, CommandType, EventEnvelope, EventType, Project, Task, TaskStatus } from '@amotask/protocol';

// run 模块：把一个任务从派发到完成串起来。
// 它不直接调 task、project 和 session，只做三件事：听事件、查公开的查询、发命令。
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
      const projectOf = (projectId: string | null): Project | null => {
        if (!projectId) return null;
        const r = k.queries.run('project.get', { projectId });
        return r.ok ? (r.data as Project | null) : null;
      };

      const handle = async (e: EventEnvelope) => {
        if (is(e, 'task.created') && e.payload.autoStart) {
          const t = e.payload.task;
          await move(e, t.id, 'queued');
          // 准备工作区：现在直接在项目目录里干活。建分支和 worktree 由后面的 workspace 模块接手。
          await move(e, t.id, 'preparing');
          const cwd = projectOf(t.projectId)?.path;
          const started = await send(e, 'start', 'session.start', { taskId: t.id, agent: t.agent, prompt: t.need, ...(cwd ? { cwd } : {}) });
          await move(e, t.id, started.ok ? 'running' : 'failed');
        } else if (is(e, 'session.statusChanged')) {
          // 会话在等人（审批或提问）→ 任务「等你」；人答完了 → 回到进行中；审阅时追加要求 → 也回到进行中
          const { taskId, status } = e.payload;
          const now = taskOf(taskId)?.status;
          if ((status === 'waiting_approval' || status === 'waiting_answer') && now === 'running') await move(e, taskId, 'needs_input');
          else if (status === 'running' && (now === 'needs_input' || now === 'in_review')) await move(e, taskId, 'running');
        } else if (is(e, 'session.turnCompleted')) {
          const now = taskOf(e.payload.taskId)?.status;
          if (now !== 'running' && now !== 'needs_input') return;
          // 做完了，或者人让它停下了：都交给人来看。只有出错才算失败。
          await move(e, e.payload.taskId, e.payload.outcome === 'failed' ? 'failed' : 'in_review');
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
