import { CommandError, migrate, type Kernel, type Module } from '@amotask/kernel';
import { TASK_TRANSITIONS, newId, type Task, type TaskStatus, type WorkspaceMode } from '@amotask/protocol';

// task 模块：任务和看板的状态机。它不知道 agent，也不知道 git。

interface Row {
  id: string; title: string; need: string; status: string; agent: string; project_id: string | null; workspace_mode: string | null;
  created_at: number; updated_at: number;
}
const toTask = (r: Row): Task => ({
  id: r.id, title: r.title, need: r.need, status: r.status as TaskStatus, agent: r.agent, projectId: r.project_id,
  workspaceMode: r.workspace_mode as WorkspaceMode | null, createdAt: r.created_at, updatedAt: r.updated_at,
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
      ]);
      const get = (id: string) => k.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Row | undefined;

      k.commands.register('task.create', 'task', (p, ctx) => {
        // 在哪里干活必须由人明确选，这里不给默认值
        if (p.projectId && !p.workspaceMode) {
          throw new CommandError('workspace_mode_required', '创建失败：选了项目的任务必须指明在哪里干活——「独立的 worktree」还是「直接在项目目录里」。');
        }
        const now = Date.now();
        // 只给了标题的任务没有需求：等发起人在任务里写
        const need = p.need?.trim() ?? '';
        const task: Task = {
          id: newId('task'), title: p.title?.trim() || titleOf(need), need, status: 'backlog',
          agent: p.agent ?? opts.defaultAgent, projectId: p.projectId ?? null,
          workspaceMode: p.projectId ? p.workspaceMode! : null, createdAt: now, updatedAt: now,
        };
        k.db
          .prepare('INSERT INTO tasks (id, title, need, status, agent, project_id, workspace_mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(task.id, task.title, task.need, task.status, task.agent, task.projectId, task.workspaceMode, now, now);
        // 给了需求的默认立刻开始；只有标题的不开始，也不会发给 agent
        ctx.emit('task.created', { task, autoStart: (p.autoStart ?? true) && !!need });
        return { taskId: task.id };
      });

      k.commands.register('task.update', 'task', (p, ctx) => {
        const row = get(p.taskId);
        if (!row) throw new CommandError('not_found', `没有任务 ${p.taskId}`);
        const title = p.title?.trim() || row.title;
        const need = p.need ?? row.need;
        if (title === row.title && need === row.need) return {};
        const now = Date.now();
        k.db.prepare('UPDATE tasks SET title = ?, need = ?, updated_at = ? WHERE id = ?').run(title, need, now, p.taskId);
        ctx.emit('task.updated', { task: toTask({ ...row, title, need, updated_at: now }) });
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

      k.queries.register('task.list', () =>
        (k.db.prepare('SELECT * FROM tasks ORDER BY created_at DESC').all() as unknown as Row[]).map(toTask),
      );
      k.queries.register('task.get', (p) => {
        const row = get(p.taskId);
        return row ? toTask(row) : null;
      });
    },
  };
}
