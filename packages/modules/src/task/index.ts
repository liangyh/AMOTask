import { CommandError, migrate, type Kernel, type Module } from '@amotask/kernel';
import { TASK_TRANSITIONS, newId, type Task, type TaskStatus } from '@amotask/protocol';

// task 模块：任务和看板的状态机。它不知道 agent，也不知道 git。

interface Row {
  id: string; title: string; need: string; status: string; agent: string; project_id: string | null; created_at: number; updated_at: number;
}
const toTask = (r: Row): Task => ({
  id: r.id, title: r.title, need: r.need, status: r.status as TaskStatus, agent: r.agent, projectId: r.project_id, createdAt: r.created_at, updatedAt: r.updated_at,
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
      ]);
      const get = (id: string) => k.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Row | undefined;

      k.commands.register('task.create', 'task', (p, ctx) => {
        const now = Date.now();
        const task: Task = {
          id: newId('task'), title: p.title?.trim() || titleOf(p.need), need: p.need, status: 'backlog',
          agent: p.agent ?? opts.defaultAgent, projectId: p.projectId ?? null, createdAt: now, updatedAt: now,
        };
        k.db
          .prepare('INSERT INTO tasks (id, title, need, status, agent, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(task.id, task.title, task.need, task.status, task.agent, task.projectId, now, now);
        ctx.emit('task.created', { task, autoStart: p.autoStart ?? true });
        return { taskId: task.id };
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
