import { CommandError, migrate, type CommandContext, type Kernel, type Module } from '@amotask/kernel';
import type { AgentInfo, CommandData, CommandPayload, CommandResult, CommandType, EventEnvelope, EventType, Item, Project, Session, Task, TaskStatus, Workspace } from '@amotask/protocol';

// run 模块：把一个任务从派发到完成串起来。
// 它不直接调 task、project、workspace 和 session，只做三件事：听事件、查公开的查询、发命令。
// 所以 task 不知道 agent，session 不知道 git，workspace 不知道任务状态，跨模块的流程都在这一个文件里。

const is = <T extends EventType>(e: EventEnvelope, type: T): e is EventEnvelope<T> => e.type === type;

const DRAFT_PROMPT =
  '请根据这个任务到目前为止的全部改动，起草一条 git 提交信息。第一行是不超过 50 个字的摘要；需要的话空一行再写正文，说明改了什么、为什么。只输出提交信息本身，不要用代码块包起来，不要加任何解释，也不要执行提交。';

export function runModule(): Module {
  const drafting = new Set<string>(); // 正在等 agent 起草提交信息的任务
  let off: (() => void) | null = null;
  let chain: Promise<void> = Promise.resolve();
  let recover: (() => Promise<void>) | null = null;

  return {
    name: 'run',
    setup(k: Kernel) {
      // agent 起草的提交信息记一份，界面刷新后还能找回来
      // run_reopening：正在重新打开的任务。准备到一半 Host 重启了，靠它知道该放回「完成」而不是「待办」
      migrate(k.db, 'run', [
        `CREATE TABLE run_drafts (task_id TEXT PRIMARY KEY, message TEXT NOT NULL, at INTEGER NOT NULL)`,
        `CREATE TABLE run_reopening (task_id TEXT PRIMARY KEY)`,
      ]);
      k.queries.register('run.draft', (p) => (k.db.prepare('SELECT message, at FROM run_drafts WHERE task_id = ?').get(p.taskId) as { message: string; at: number } | undefined) ?? null);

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

      type Step = <T extends CommandType>(name: string, type: T, payload: CommandPayload<T>) => Promise<CommandResult<T>>;
      // 经主机从别的设备发来的：第一条消息记在发的那个成员名下
      const byOf = (ctx: CommandContext) => (ctx.origin === 'hub' ? { by: ctx.actor.id } : {});

      // 开始一个任务：（调用方已经把任务移到「准备中」）准备工作区 → 启动 agent 会话，prompt 是发给 agent 的第一条消息。
      // 准备工作区可能要很久（git fetch、复制文件、setup 脚本），这段不排在事件队列里，免得别的任务的状态变化跟着等；
      // 前后改任务状态、启动会话还是排在队里。没开始成时任务标为失败；人取消了准备，任务回到待办。
      // reopen：重新打开一个完成的任务（D36）。工作区按「重新打开」来准备；没准备成或者取消了，任务回到完成，什么都不变
      type Begun = { ok: true } | { ok: false; code: string; message: string };
      const begin = async (t: Task, prompt: string, step: Step, extra: { model?: string; permissionMode?: string; effort?: string; attachments?: string[]; by?: string } = {}, reopen = false): Promise<Begun> => {
        const move = (status: TaskStatus) => step(`move-${status}`, 'task.move', { taskId: t.id, status });
        // 准备工作区：按建任务时选的方式来——建分支和 worktree，或者直接用项目目录；worktree 带上项目设置
        let cwd: string | undefined;
        const project = t.projectId ? await query<Project>('project.get', { projectId: t.projectId }) : null;
        if (project) {
          const prepared = await step('prepare', 'workspace.prepare', {
            taskId: t.id, repoPath: project.path, title: t.title, mode: t.workspaceMode ?? 'in_place',
            ...(t.baseBranch ? { base: t.baseBranch } : {}), ...(t.number ? { number: t.number } : {}),
            setup: project.setupScript, include: project.include, fetch: project.fetch, ...(reopen ? { reopen: true } : {}),
          });
          if (!prepared.ok) {
            await serial(() => move(reopen ? 'done' : prepared.code === 'cancelled' ? 'backlog' : 'failed'));
            return { ok: false, code: prepared.code, message: prepared.message };
          }
          cwd = (prepared.data as CommandData<'workspace.prepare'>).path;
        }
        return serial(async (): Promise<Begun> => {
          const started = await step('start', 'session.start', { taskId: t.id, agent: t.agent, prompt, ...(cwd ? { cwd } : {}), ...extra });
          await move(started.ok ? 'running' : 'failed');
          return started.ok ? { ok: true } : { ok: false, code: started.code, message: started.message };
        });
      };
      const queueUp = async (t: Task, step: Step) => {
        await step('move-queued', 'task.move', { taskId: t.id, status: 'queued' });
        await step('move-preparing', 'task.move', { taskId: t.id, status: 'preparing' });
      };

      const handle = async (e: EventEnvelope) => {
        const on: Step = (step, type, payload) => send(`run:${e.seq}:${step}`, type, payload);
        const move = (taskId: string, status: TaskStatus) => on(`move-${status}`, 'task.move', { taskId, status });

        if (is(e, 'task.deleted')) k.db.prepare('DELETE FROM run_drafts WHERE task_id = ?').run(e.payload.taskId);
        else if (is(e, 'task.created') && e.payload.autoStart) {
          // 建任务时就给了需求的（命令行、以后的派发）：直接开始。准备工作区不占着队列，所以这里不等它
          const task = e.payload.task;
          await queueUp(task, on);
          void begin(task, task.need, on).catch((err) => console.error('[run] 开始任务出错', err));
        } else if (is(e, 'session.statusChanged')) {
          // 会话在等人（审批或提问）→ 任务「等你」；人答完了 → 回到进行中；审阅时追加要求 → 也回到进行中
          const { taskId, status } = e.payload;
          const now = (await taskOf(taskId))?.status;
          if ((status === 'waiting_approval' || status === 'waiting_answer') && now === 'running') await move(taskId, 'needs_input');
          // 断开的会话重新接上了（失败的任务里再发一条消息）→ 也回到进行中
          else if (status === 'running' && (now === 'needs_input' || now === 'in_review' || now === 'failed')) await move(taskId, 'running');
        } else if (is(e, 'session.turnCompleted')) {
          // 这一轮是在起草提交信息：把 agent 最后说的那段话当成草稿发出去
          if (drafting.delete(e.payload.taskId) && e.payload.outcome === 'done') {
            const items = (await query<Item[]>('session.items', { sessionId: e.payload.sessionId })) ?? [];
            const said = items.filter((i) => i.kind === 'agent').at(-1);
            // 有的 agent 还是会包一层代码块，去掉
            const message = said?.kind === 'agent' ? said.text.trim().replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/, '').trim() : '';
            if (message) {
              k.db.prepare('INSERT INTO run_drafts (task_id, message, at) VALUES (?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET message = excluded.message, at = excluded.at').run(e.payload.taskId, message, Date.now());
              k.events.append('run.commitDrafted', { taskId: e.payload.taskId, message });
            }
          }
          const now = (await taskOf(e.payload.taskId))?.status;
          if (now !== 'running' && now !== 'needs_input') return;
          // 做完了，或者人让它停下了：都交给人来看。只有出错才算失败。
          await move(e.payload.taskId, e.payload.outcome === 'failed' ? 'failed' : 'in_review');
        }
      };

      // Host 重启后：上次停在半路上的任务放回能接着走的状态（start 时调用）。正在跑的会话由 session 模块标成中断，
      // 任务跟着变成失败（发一条消息就能接着聊）；这里管的是准备和收尾：
      // - 排队中、准备中：agent 还什么都没收到，回到待办（workspace 模块已经删掉了建了一半的 worktree）
      // - 收尾中：改动还没处理的回到待审阅；已经处理了（合并了、丢弃了……）的把清理做完、标成完成。分支一律留着，免得删掉人想留的
      recover = async () => {
        for (const t of (await query<Task[]>('task.list', {})) ?? []) {
          const step: Step = (name, type, payload) => send(`run:recover:${t.id}:${t.updatedAt}:${name}`, type, payload);
          if (t.status === 'queued' || t.status === 'preparing') {
            // 重新打开到一半的放回完成，别的回到待办
            const reopening = !!k.db.prepare('SELECT 1 FROM run_reopening WHERE task_id = ?').get(t.id);
            await step('back', 'task.move', { taskId: t.id, status: reopening ? 'done' : 'backlog' });
          } else if (t.status === 'finishing') {
            const ws = await query<Workspace>('workspace.get', { taskId: t.id });
            if (!ws || ws.status === 'active') await step('back', 'task.move', { taskId: t.id, status: 'in_review' });
            else {
              await step('cleanup', 'workspace.cleanup', { taskId: t.id, keepBranch: true });
              await step('done', 'task.move', { taskId: t.id, status: ws.status === 'discarded' ? 'cancelled' : 'done' });
            }
          }
        }
      };

      // 事件按到达顺序一个个处理，前一个的命令发完再处理下一个
      off = k.events.subscribe((e) => {
        chain = chain.then(() => handle(e)).catch((err) => console.error('[run] 处理事件出错', err));
      });
      // 让一段流程和事件处理排在同一条队里：它跑完之前，它引出的事件不会被提前处理
      const serial = <T>(fn: () => Promise<T>): Promise<T> => {
        const done = chain.then(fn);
        chain = done.then(() => {}, () => {});
        return done;
      };

      // 发起人在任务里发出第一条具体需求：这时任务才真的开始，agent 才第一次收到内容
      k.commands.register('run.start', 'run', async (p, ctx) => {
        const step: Step = (name, type, payload) => send(`${ctx.commandId}:${name}`, type, payload);
        const prompt = p.prompt.trim();
        // 检查、记下需求、移到准备中：一起排在队里，连点两下也只会开始一次
        const task = await serial(async () => {
          const t = await taskOf(p.taskId);
          if (!t) throw new CommandError('not_found', `没有任务 ${p.taskId}`);
          // 待办的任务可以开始；上次没开始成、连会话都没有的失败任务可以再试一次
          const sessions = (await query<Session[]>('session.byTask', { taskId: t.id })) ?? [];
          const retry = t.status === 'failed' && !sessions.length;
          if (t.status !== 'backlog' && !retry) throw new CommandError('already_started', '这个任务已经开始过了');
          await step('need', 'task.update', { taskId: t.id, need: prompt });
          await queueUp(t, step);
          return t;
        });
        const r = await begin(task, prompt, step, { ...(p.model ? { model: p.model } : {}), ...(p.permissionMode ? { permissionMode: p.permissionMode } : {}), ...(p.effort ? { effort: p.effort } : {}), ...(p.attachments?.length ? { attachments: p.attachments } : {}), ...byOf(ctx) });
        if (!r.ok) throw new CommandError(r.code === 'cancelled' ? 'cancelled' : 'start_failed', r.message);
        return {};
      });

      // 重新打开一个完成的任务（D36）：重建工作区，开一个新对话。新对话不带之前的内容（用户定的），prompt 就是它收到的第一条消息。
      // 原来的需求不改；之前的会话都已经关了，留着能看。
      k.commands.register('run.reopen', 'run', async (p, ctx) => {
        const step: Step = (name, type, payload) => send(`${ctx.commandId}:${name}`, type, payload);
        const prompt = p.prompt.trim();
        const task = await serial(async () => {
          const t = await taskOf(p.taskId);
          if (!t) throw new CommandError('not_found', `没有任务 ${p.taskId}`);
          if (t.status !== 'done') throw new CommandError('not_done', '只有已经完成的任务可以重新打开');
          if (t.archived) throw new CommandError('archived', '这个任务已经归档了。先取消归档，再重新打开');
          if (t.projectId && !(await query<Project>('project.get', { projectId: t.projectId }))) throw new CommandError('project_removed', '这个任务的项目已经从 AMOTask 里移除了，没法重新打开。把项目加回来再试');
          k.db.prepare('INSERT OR REPLACE INTO run_reopening (task_id) VALUES (?)').run(t.id);
          await queueUp(t, step);
          return t;
        });
        try {
          const r = await begin(task, prompt, step, { ...(p.model ? { model: p.model } : {}), ...(p.permissionMode ? { permissionMode: p.permissionMode } : {}), ...(p.effort ? { effort: p.effort } : {}), ...(p.attachments?.length ? { attachments: p.attachments } : {}), ...byOf(ctx) }, true);
          if (!r.ok) throw new CommandError(r.code === 'cancelled' ? 'cancelled' : 'start_failed', r.message);
        } finally {
          k.db.prepare('DELETE FROM run_reopening WHERE task_id = ?').run(task.id);
        }
        return {};
      });

      // 重新开始一个已取消的任务（D36）：忘掉上次的工作区（放弃时已经清掉了）→ 任务回到待办。
      // 标题、需求、之前的对话都在；改动在放弃时已经丢了，要重新发需求从头做
      k.commands.register('run.restart', 'run', (p, ctx) =>
        serial(async () => {
          const task = await taskOf(p.taskId);
          if (!task) throw new CommandError('not_found', `没有任务 ${p.taskId}`);
          if (task.status !== 'cancelled') throw new CommandError('not_cancelled', '只有已取消的任务可以重新开始');
          if (task.archived) throw new CommandError('archived', '这个任务已经归档了。先取消归档，再重新开始');
          if (task.projectId && !(await query<Project>('project.get', { projectId: task.projectId }))) throw new CommandError('project_removed', '这个任务的项目已经从 AMOTask 里移除了，没法重新开始。把项目加回来再试');
          const step: Step = (name, type, payload) => send(`${ctx.commandId}:${name}`, type, payload);
          if (await query<Workspace>('workspace.get', { taskId: task.id })) {
            const forgot = await step('forget', 'workspace.forget', { taskId: task.id });
            if (!forgot.ok) throw new CommandError(forgot.code, forgot.message);
          }
          const moved = await step('backlog', 'task.move', { taskId: task.id, status: 'backlog' });
          if (!moved.ok) throw new CommandError(moved.code, moved.message);
          return {};
        }),
      );

      // 换个 agent 接着做（D22）。新的 agent 看不到前面的对话，交接的话由界面写好、人可以改，作为它收到的第一条消息。
      // 顺序：停掉旧的（会话标成已结束，等着的审批和提问取消）→ 任务改成新的 agent → 在同一个工作区里起新的会话 → 任务回到进行中
      k.commands.register('run.switchAgent', 'run', (p, ctx) =>
        serial(async () => {
          const task = await taskOf(p.taskId);
          if (!task) throw new CommandError('not_found', `没有任务 ${p.taskId}`);
          const agents = (await query<AgentInfo[]>('agent.list', {})) ?? [];
          const to = agents.find((a) => a.id === p.agent);
          if (!to?.installed) throw new CommandError('unknown_agent', `没有找到可用的 agent「${p.agent}」`);
          if (task.agent === p.agent) throw new CommandError('same_agent', `已经是 ${to.label} 在做了`);
          const step: Step = (name, type, payload) => send(`${ctx.commandId}:${name}`, type, payload);
          const sessions = (await query<Session[]>('session.byTask', { taskId: task.id })) ?? [];
          // 还没开始的（待办，或者上次没开始成、连会话都没有的）：只改 agent
          if (task.status === 'backlog' || (task.status === 'failed' && !sessions.length)) {
            const r = await step('agent', 'task.update', { taskId: task.id, agent: p.agent });
            if (!r.ok) throw new CommandError(r.code, r.message);
            return {};
          }
          if (!['running', 'needs_input', 'in_review', 'failed'].includes(task.status)) throw new CommandError('cannot_switch', '只有进行中、等你处理、待审阅或失败的任务可以换 agent');
          const prompt = p.prompt?.trim();
          if (!prompt) throw new CommandError('no_prompt', '要写一段交接的话给新的 agent');
          // 有项目的任务要在原来的工作区里接着做；工作区已经收尾了就接不上
          const ws = await query<Workspace>('workspace.get', { taskId: task.id });
          const cwd = ws?.status === 'active' ? ws.path : undefined;
          if (task.projectId && !cwd) throw new CommandError('no_workspace', '这个任务的工作区已经收尾了，没法接着做');
          if (to.needsProject && !cwd) throw new CommandError('needs_project', `${to.label} 需要在一个项目目录里干活，这个任务没有选项目`);

          await step('close', 'session.close', { taskId: task.id });
          const updated = await step('agent', 'task.update', { taskId: task.id, agent: p.agent });
          if (!updated.ok) throw new CommandError(updated.code, updated.message);
          const started = await step('start', 'session.start', { taskId: task.id, agent: p.agent, prompt, ...(cwd ? { cwd } : {}), ...byOf(ctx) });
          if (task.status !== 'running') await step(started.ok ? 'running' : 'failed', 'task.move', { taskId: task.id, status: started.ok ? 'running' : 'failed' });
          else if (!started.ok) await step('failed', 'task.move', { taskId: task.id, status: 'failed' });
          if (!started.ok) throw new CommandError(started.code, started.message);
          return {};
        }),
      );

      // 移除项目：项目下还有没结束的任务就不让移除，免得任务找不到自己的项目。只是从列表里拿掉，不动磁盘上的文件夹
      k.commands.register('run.removeProject', 'run', (p, ctx) =>
        serial(async () => {
          const tasks = (await query<Task[]>('task.list', { includeArchived: true })) ?? [];
          const open = tasks.filter((t) => t.projectId === p.projectId && t.status !== 'done' && t.status !== 'cancelled');
          if (open.length) {
            const names = open.slice(0, 3).map((t) => `「${t.title}」`).join('、');
            throw new CommandError('has_open_tasks', `这个项目下还有 ${open.length} 个任务没结束：${names}${open.length > 3 ? ' 等' : ''}。先收尾或放弃它们，再移除项目`);
          }
          const removed = await send(`${ctx.commandId}:remove`, 'project.remove', { projectId: p.projectId });
          if (!removed.ok) throw new CommandError(removed.code, removed.message);
          return {};
        }),
      );

      // 彻底删除一个已归档的任务：会话内容和附上的图片 → 工作区的记录 → 任务本身。不动 git，留着的分支还在仓库里
      k.commands.register('run.deleteTask', 'run', (p, ctx) =>
        serial(async () => {
          const task = await taskOf(p.taskId);
          if (!task) throw new CommandError('not_found', `没有任务 ${p.taskId}`);
          if (!task.archived) throw new CommandError('not_archived', '只有已归档的任务可以彻底删除');
          const step: Step = (name, type, payload) => send(`${ctx.commandId}:${name}`, type, payload);
          for (const [name, type] of [['sessions', 'session.purge'], ['workspace', 'workspace.forget'], ['task', 'task.delete']] as const) {
            const r = await step(name, type, { taskId: task.id });
            if (!r.ok) throw new CommandError(r.code, r.message);
          }
          return {};
        }),
      );

      // 让 agent 起草提交信息：就是在任务的会话里问它一句，等这一轮结束时取它的回答（见上面 turnCompleted 的处理）。
      // 问的话和它的回答都留在对话里，看得见。
      k.commands.register('run.draftCommit', 'run', (p, ctx) =>
        serial(async () => {
          const task = await taskOf(p.taskId);
          if (!task) throw new CommandError('not_found', `没有任务 ${p.taskId}`);
          if (task.status !== 'in_review') throw new CommandError('not_in_review', '只有待审阅的任务可以起草提交信息');
          const session = ((await query<Session[]>('session.byTask', { taskId: task.id })) ?? []).at(-1);
          if (!session) throw new CommandError('no_session', '这个任务还没有会话');
          drafting.add(task.id);
          const sent = await send(`${ctx.commandId}:ask`, 'session.send', { sessionId: session.id, text: DRAFT_PROMPT });
          if (!sent.ok) {
            drafting.delete(task.id);
            throw new CommandError(sent.code, sent.message);
          }
          return {};
        }),
      );

      // 放弃任务：结束 agent → 丢弃工作区 → 任务标为已取消。和事件处理排在同一条队里，不会和「开始」「收尾」撞上。
      k.commands.register('run.cancel', 'run', (p, ctx) =>
        serial(async () => {
          const task = await taskOf(p.taskId);
          if (!task) throw new CommandError('not_found', `没有任务 ${p.taskId}`);
          if (task.status === 'done' || task.status === 'cancelled') throw new CommandError('already_finished', '这个任务已经结束了');
          if (task.status === 'preparing' || task.status === 'finishing') throw new CommandError('busy', '任务正在准备或收尾，稍等一下再试');
          const step: Step = (name, type, payload) => send(`${ctx.commandId}:${name}`, type, payload);

          await step('close', 'session.close', { taskId: task.id });
          let leftover: string | null = null;
          const workspace = await query<Workspace>('workspace.get', { taskId: task.id });
          if (workspace?.status === 'active') {
            const discarded = await step('discard', 'workspace.finish', { taskId: task.id, action: 'discard' });
            if (!discarded.ok) throw new CommandError(discarded.code, discarded.message);
            const cleaned = await step('cleanup', 'workspace.cleanup', { taskId: task.id });
            leftover = cleaned.ok ? (cleaned.data as CommandData<'workspace.cleanup'>).leftover : null;
          }
          await step('cancelled', 'task.move', { taskId: task.id, status: 'cancelled' });
          return { leftover };
        }),
      );

      // 收尾：界面只发这一条。顺序很重要：
      // 先处理改动的去向（可能失败，比如合并冲突）——这时 agent 还在，失败了可以接着让它解决；
      // 成功之后才结束 agent 进程（进程开着的话目录删不掉），再清理工作区。
      k.commands.register('run.finish', 'run', async (p, ctx) => {
        const task = await taskOf(p.taskId);
        if (!task) throw new CommandError('not_found', `没有任务 ${p.taskId}`);
        if (task.status !== 'in_review') throw new CommandError('not_in_review', '只有待审阅的任务可以收尾');
        const step: Step = (name, type, payload) => send(`${ctx.commandId}:${name}`, type, payload);

        await step('finishing', 'task.move', { taskId: task.id, status: 'finishing' });
        const finished = await step('workspace', 'workspace.finish', { taskId: task.id, action: p.action, method: p.method, message: p.message?.trim() || task.title });
        // 没有工作区的任务（没选项目）没有东西可收，直接算完成
        const noWorkspace = !finished.ok && finished.code === 'not_found';
        if (!finished.ok && !noWorkspace) {
          await step('back', 'task.move', { taskId: task.id, status: 'in_review' });
          throw new CommandError(finished.code, finished.message);
        }
        await step('close', 'session.close', { taskId: task.id });
        const merge = p.action === 'merge';
        const cleaned = noWorkspace ? null : await step('cleanup', 'workspace.cleanup', { taskId: task.id, keepBranch: merge && !!p.keepBranch, deleteRemote: merge && !!p.deleteRemote });
        await step('done', 'task.move', { taskId: task.id, status: p.action === 'discard' ? 'cancelled' : 'done' });
        const c = cleaned?.ok ? (cleaned.data as CommandData<'workspace.cleanup'>) : null;
        return { leftover: c?.leftover ?? null, remoteError: c?.remoteError ?? null };
      });
    },
    async start() {
      await recover?.();
    },
    async stop() {
      off?.();
      await chain;
    },
  };
}
