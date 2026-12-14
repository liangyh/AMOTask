import { CommandError, migrate, type Kernel, type Module } from '@amotask/kernel';
import { TASK_TRANSITIONS, newId, type Task, type TaskStatus, type WorkspaceMode } from '@amotask/protocol';

// task 模块：任务和看板的状态机。它不知道 agent，也不知道 git。

interface Row {
  id: string; title: string; need: string; status: string; agent: string; project_id: string | null; workspace_mode: string | null; base_branch: string | null; archived: number;
  number: number; created_at: number; updated_at: number;
}
const toTask = (r: Row): Task => ({
  id: r.id, title: r.title, need: r.need, status: r.status as TaskStatus, agent: r.agent, projectId: r.project_id,
  workspaceMode: r.workspace_mode as WorkspaceMode | null, baseBranch: r.base_branch, archived: !!r.archived, number: r.number, createdAt: r.created_at, updatedAt: r.updated_at,
});

// 没给标题时，取需求的第一句
const titleOf = (need: string): string => {
  const first = need.split(/[。\n.!?！？]/)[0]!.trim();
  return first.length > 40 ? `${first.slice(0, 40)}…` : first || '未命名任务';
};

export function taskModule(opts: { defaultAgent: string }): Module {
  return {
    name: 'task',
    setup(k: Kernel) {
      migrate(k.db, 'task', [
        `CREATE TABLE tasks (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          need TEXT NOT NULL,
          status TEXT NOT NULL,
          agent TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`,
        `ALTER TABLE tasks ADD COLUMN project_id TEXT`,
        `ALTER TABLE tasks ADD COLUMN workspace_mode TEXT`,
        `ALTER TABLE tasks ADD COLUMN archived INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE tasks ADD COLUMN base_branch TEXT`,
        `ALTER TABLE tasks ADD COLUMN number INTEGER NOT NULL DEFAULT 0`,
        // 已有的任务按创建的先后补上编号
        `UPDATE tasks SET number = (SELECT COUNT(*) FROM tasks t2 WHERE t2.created_at < tasks.created_at OR (t2.created_at = tasks.created_at AND t2.id <= tasks.id))`,
      ]);
      const get = (id: string) => k.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Row | undefined;

      k.commands.register('task.create', 'task', (p, ctx) => {
        // 在哪里干活必须由人明确选，这里不给默认值
        if (p.projectId && !p.workspaceMode) {
          throw new CommandError('workspace_mode_required', '创建失败：选了项目的任务必须指明在哪里干活——「独立的 worktree」还是「直接在项目目录里」。');
        }
        // 编号由发起方给的只有组织派来的任务：它在送到这台设备之前就得有编号。本机建的一律由这里生成
        if (p.id && ctx.origin !== 'hub') throw new CommandError('invalid_payload', '任务编号只有组织派来的任务可以自带');
        if (p.id && get(p.id)) throw new CommandError('exists', '这个任务已经在这台设备上了');
        const now = Date.now();
        // 只给了标题的任务没有需求：等发起人在任务里写
        const need = p.need?.trim() ?? '';
        // 编号接着最大的往下数，归档的也算，不会重复
        const number = (k.db.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM tasks').get() as { n: number }).n;
        const task: Task = {
          id: p.id ?? newId('task'), title: p.title?.trim() || titleOf(need), need, status: 'backlog',
          agent: p.agent ?? opts.defaultAgent, projectId: p.projectId ?? null,
          workspaceMode: p.projectId ? p.workspaceMode! : null,
          baseBranch: p.projectId && p.workspaceMode === 'worktree' ? (p.baseBranch ?? null) : null, archived: false, number, createdAt: now, updatedAt: now,
        };
        k.db
          .prepare('INSERT INTO tasks (id, title, need, status, agent, project_id, workspace_mode, base_branch, number, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(task.id, task.title, task.need, task.status, task.agent, task.projectId, task.workspaceMode, task.baseBranch, number, now, now);
        // 给了需求的默认立刻开始；只有标题的不开始，也不会发给 agent
        ctx.emit('task.created', { task, autoStart: (p.autoStart ?? true) && !!need });
        return { taskId: task.id };
      });

      k.commands.register('task.update', 'task', (p, ctx) => {
        const row = get(p.taskId);
        if (!row) throw new CommandError('not_found', `没有任务 ${p.taskId}`);
        const title = p.title?.trim() || row.title;
        const need = p.need ?? row.need;
        const agent = p.agent ?? row.agent;
        if (title === row.title && need === row.need && agent === row.agent) return {};
        const now = Date.now();
        k.db.prepare('UPDATE tasks SET title = ?, need = ?, agent = ?, updated_at = ? WHERE id = ?').run(title, need, agent, now, p.taskId);
        ctx.emit('task.updated', { task: toTask({ ...row, title, need, agent, updated_at: now }) });
        return {};
      });

      k.commands.register('task.archive', 'task', (p, ctx) => {
        const row = get(p.taskId);
        if (!row) throw new CommandError('not_found', `没有任务 ${p.taskId}`);
        if (row.archived) return {};
        // 没结束的任务可能还有 agent 在跑、有工作区没清理，不能直接收起来
        if (row.status !== 'done' && row.status !== 'cancelled') throw new CommandError('not_finished', '只有已完成或已取消的任务可以归档。还没结束的任务先放弃它');
        k.db.prepare('UPDATE tasks SET archived = 1, updated_at = ? WHERE id = ?').run(Date.now(), p.taskId);
        ctx.emit('task.archived', { taskId: p.taskId });
        return {};
      });

      k.commands.register('task.unarchive', 'task', (p, ctx) => {
        const row = get(p.taskId);
        if (!row) throw new CommandError('not_found', `没有任务 ${p.taskId}`);
        if (!row.archived) return {};
        const now = Date.now();
        k.db.prepare('UPDATE tasks SET archived = 0, updated_at = ? WHERE id = ?').run(now, p.taskId);
        ctx.emit('task.unarchived', { task: toTask({ ...row, archived: 0, updated_at: now }) });
        return {};
      });

      // 彻底删除：只删已归档的。会话和工作区的记录由 run.deleteTask 先删掉
      k.commands.register('task.delete', 'task', (p, ctx) => {
        const row = get(p.taskId);
        if (!row) throw new CommandError('not_found', `没有任务 ${p.taskId}`);
        if (!row.archived) throw new CommandError('not_archived', '只有已归档的任务可以彻底删除');
        k.db.prepare('DELETE FROM tasks WHERE id = ?').run(p.taskId);
        ctx.emit('task.deleted', { taskId: p.taskId });
        return {};
      });

      k.commands.register('task.move', 'task', (p, ctx) => {
        const row = get(p.taskId);
        if (!row) throw new CommandError('not_found', `没有任务 ${p.taskId}`);
        const from = row.status as TaskStatus;
        if (from === p.status) return {};
        if (!TASK_TRANSITIONS[from].includes(p.status)) {
          throw new CommandError('invalid_transition', `任务不能从 ${from} 变成 ${p.status}`);
        }
        k.db.prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?').run(p.status, Date.now(), p.taskId);
        ctx.emit('task.statusChanged', { taskId: p.taskId, from, to: p.status });
        return {};
      });

      k.queries.register('task.list', (p) =>
        (k.db.prepare(`SELECT * FROM tasks ${p.includeArchived ? '' : 'WHERE archived = 0'} ORDER BY created_at DESC`).all() as unknown as Row[]).map(toTask),
      );
      k.queries.register('task.get', (p) => {
        const row = get(p.taskId);
        return row ? toTask(row) : null;
      });
    },
  };
}
