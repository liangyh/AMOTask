import { z } from 'zod';

// 任务状态，见 docs/architecture.md §5.3
export const TASK_STATUSES = [
  'backlog', 'queued', 'preparing', 'running', 'needs_input', 'in_review', 'finishing', 'done', 'failed', 'cancelled',
] as const;
export const TaskStatusSchema = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

// 允许的状态流转。task 模块按这张表拒绝非法的移动。
export const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  backlog: ['queued', 'cancelled'],
  queued: ['preparing', 'cancelled'],
  preparing: ['running', 'failed'],
  running: ['needs_input', 'in_review', 'failed'],
  needs_input: ['running', 'failed'],
  in_review: ['running', 'finishing'],
  finishing: ['in_review', 'done'],
  done: [],
  failed: ['queued'],
  cancelled: [],
};

export const TaskSchema = z.object({
  id: z.string(),
  title: z.string(),
  need: z.string(),
  status: TaskStatusSchema,
  agent: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Task = z.infer<typeof TaskSchema>;

export const SessionStatusSchema = z.enum(['running', 'waiting_approval', 'idle', 'failed']);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const SessionSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  agent: z.string(),
  status: SessionStatusSchema,
  createdAt: z.number(),
});
export type Session = z.infer<typeof SessionSchema>;

// 会话内容是一串 item。审批和提问也是 item，这样界面、重连补课、远程同步走同一条路。
const itemBase = { id: z.string(), sessionId: z.string(), seq: z.number(), at: z.number() };

export const ItemSchema = z.discriminatedUnion('kind', [
  z.object({ ...itemBase, kind: z.literal('user'), text: z.string() }),
  z.object({ ...itemBase, kind: z.literal('agent'), text: z.string(), done: z.boolean() }),
  z.object({
    ...itemBase, kind: z.literal('tool'), verb: z.string(), target: z.string(), meta: z.string().optional(),
    state: z.enum(['running', 'ok', 'error']),
  }),
  z.object({
    ...itemBase, kind: z.literal('approval'), title: z.string(), command: z.string(),
    state: z.enum(['pending', 'approved', 'denied']), note: z.string().optional(),
  }),
  z.object({ ...itemBase, kind: z.literal('notice'), text: z.string() }),
]);
export type Item = z.infer<typeof ItemSchema>;
export type ItemOf<K extends Item['kind']> = Extract<Item, { kind: K }>;
