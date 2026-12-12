import { CommandError, type Kernel, type Module } from '@amotask/kernel';
import type { CommandData, CommandPayload, CommandResult, CommandType, EventEnvelope, EventType, Project, Task, TaskStatus } from '@amotask/protocol';

// run 模块：把一个任务从派发到完成串起来。
// 它不直接调 task、project、workspace 和 session，只做三件事：听事件、查公开的查询、发命令。
// 所以 task 不知道 agent，session 不知道 git，workspace 不知道任务状态，跨模块的流程都在这一个文件里。

const is = <T extends EventType>(e: EventEnvelope, type: T): e is EventEnvelope<T> => e.type === type;

export function runModule(): Module {
  let off: (() => void) | null = null;
  let chain: Promise<void> = Promise.resolve();

  return {
    name: 'run',
    setup(k: Kernel) {
      // 以系统的身份发命令。id 由调用方给：同一个事件、同一条命令重放时不会重复执行。
      const send = async <T extends CommandType>(id: string, type: T, payload: CommandPayload<T>): Promise<CommandResult<T>> => {
        const r = await k.commands.dispatch({ id, type, payload, actor: { kind: 'system', id: 'run' }, origin: 'system' });
        if (!r.ok) console.error(`[run] ${type} 被拒绝（${r.code}）：${r.message}`);
        return r as CommandResult<T>;
      };
      const query = async <T>(type: string, params: unknown): Promise<T | null> => {
        const r = await k.queries.run(type, params);
        return r.ok ? (r.data as T | null) : null;
      };
      const taskOf = (taskId: string) => query<Task>('task.get', { taskId });

      const handle = async (e: EventEnvelope) => {
        const on = <T extends CommandType>(step: string, type: T, payload: CommandPayload<T>) => send(`run:${e.seq}:${step}`, type, payload);
        const move = (taskId: string, status: TaskStatus) => on(`move-${status}`, 'task.move', { taskId, status });

        if (is(e, 'task.created') && e.payload.autoStart) {
          const t = e.payload.task;
          await move(t.id, 'queued');
          await move(t.id, 'preparing');
          // 准备工作区：按建任务时选的方式来——建分支和 worktree，或者直接用项目目录
          let cwd: string | undefined;
          const project = t.projectId ? await query<Project>('project.get', { projectId: t.projectId }) : null;
          if (project) {
            const prepared = await on('prepare', 'workspace.prepare', { taskId: t.id, repoPath: project.path, title: t.title, mode: t.workspaceMode ?? 'in_place' });
            if (!prepared.ok) return void (await move(t.id, 'failed'));
            cwd = (prepared.data as CommandData<'workspace.prepare'>).path;
          }
          const started = await on('start', 'session.start', { taskId: t.id, agent: t.agent, prompt: t.need, ...(cwd ? { cwd } : {}) });
          await move(t.id, started.ok ? 'running' : 'failed');
        } else if (is(e, 'session.statusChanged')) {
          // 会话在等人（审批或提问）→ 任务「等你」；人答完了 → 回到进行中；审阅时追加要求 → 也回到进行中
          const { taskId, status } = e.payload;
          const now = (await taskOf(taskId))?.status;
          if ((status === 'waiting_approval' || status === 'waiting_answer') && now === 'running') await move(taskId, 'needs_input');
          else if (status === 'running' && (now === 'needs_input' || now === 'in_review')) await move(taskId, 'running');
        } else if (is(e, 'session.turnCompleted')) {
          const now = (await taskOf(e.payload.taskId))?.status;
          if (now !== 'running' && now !== 'needs_input') return;
          // 做完了，或者人让它停下了：都交给人来看。只有出错才算失败。
          await move(e.payload.taskId, e.payload.outcome === 'failed' ? 'failed' : 'in_review');
        }
      };

      // 事件按到达顺序一个个处理，前一个的命令发完再处理下一个
      off = k.events.subscribe((e) => {
        chain = chain.then(() => handle(e)).catch((err) => console.error('[run] 处理事件出错', err));
      });

      // 收尾：界面只发这一条。顺序很重要：
      // 先处理改动的去向（可能失败，比如合并冲突）——这时 agent 还在，失败了可以接着让它解决；
      // 成功之后才结束 agent 进程（进程开着的话目录删不掉），再清理工作区。
      k.commands.register('run.finish', 'run', async (p, ctx) => {
        const task = await taskOf(p.taskId);
        if (!task) throw new CommandError('not_found', `没有任务 ${p.taskId}`);
        if (task.status !== 'in_review') throw new CommandError('not_in_review', '只有待审阅的任务可以收尾');
        const step = <T extends CommandType>(name: string, type: T, payload: CommandPayload<T>) => send(`${ctx.commandId}:${name}`, type, payload);

        await step('finishing', 'task.move', { taskId: task.id, status: 'finishing' });
        const finished = await step('workspace', 'workspace.finish', { taskId: task.id, action: p.action, method: p.method, message: p.message?.trim() || task.title });
        // 没有工作区的任务（没选项目）没有东西可收，直接算完成
        const noWorkspace = !finished.ok && finished.code === 'not_found';
        if (!finished.ok && !noWorkspace) {
          await step('back', 'task.move', { taskId: task.id, status: 'in_review' });
          throw new CommandError(finished.code, finished.message);
        }
        await step('close', 'session.close', { taskId: task.id });
        const cleaned = noWorkspace ? null : await step('cleanup', 'workspace.cleanup', { taskId: task.id });
        await step('done', 'task.move', { taskId: task.id, status: p.action === 'discard' ? 'cancelled' : 'done' });
        return { leftover: cleaned?.ok ? (cleaned.data as CommandData<'workspace.cleanup'>).leftover : null };
      });
    },
    async stop() {
      off?.();
      await chain;
    },
  };
}
