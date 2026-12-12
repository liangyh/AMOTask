import { z } from 'zod';
import { AgentInfoSchema, AnswerSchema, ItemSchema, ProjectSchema, SessionSchema, SessionStatusSchema, TaskSchema, TaskStatusSchema } from './entities';

// 三种消息：命令、事件、查询。命名规则见 docs/architecture.md §5.4。
// 新增一条消息只改这个文件：在对应的表里加一项，类型和校验都从这里推导。

export const commandDefs = {
  'project.add': {
    payload: z.object({ path: z.string().min(1), name: z.string().optional() }),
    result: z.object({ projectId: z.string() }),
  },
  'project.remove': {
    payload: z.object({ projectId: z.string() }),
    result: z.object({}),
  },
  'task.create': {
    payload: z.object({
      need: z.string().min(1),
      title: z.string().optional(),
      agent: z.string().optional(),
      projectId: z.string().optional(),
      autoStart: z.boolean().optional(),
    }),
    result: z.object({ taskId: z.string() }),
  },
  'task.move': {
    payload: z.object({ taskId: z.string(), status: TaskStatusSchema }),
    result: z.object({}),
  },
  'session.start': {
    payload: z.object({ taskId: z.string(), agent: z.string(), prompt: z.string().min(1), cwd: z.string().optional() }),
    result: z.object({ sessionId: z.string() }),
  },
  'session.send': {
    payload: z.object({ sessionId: z.string(), text: z.string().min(1) }),
    result: z.object({}),
  },
  'session.interrupt': {
    payload: z.object({ sessionId: z.string() }),
    result: z.object({}),
  },
  'approval.respond': {
    payload: z.object({
      sessionId: z.string(),
      itemId: z.string(),
      decision: z.enum(['approve', 'deny']),
      note: z.string().optional(),
    }),
    result: z.object({}),
  },
  'question.answer': {
    // answers 为 null 表示不回答，agent 会被告知并继续
    payload: z.object({ sessionId: z.string(), itemId: z.string(), answers: z.array(AnswerSchema).nullable() }),
    result: z.object({}),
  },
} as const;

export const eventDefs = {
  'project.added': z.object({ project: ProjectSchema }),
  'project.removed': z.object({ projectId: z.string() }),
  'task.created': z.object({ task: TaskSchema, autoStart: z.boolean() }),
  'task.statusChanged': z.object({ taskId: z.string(), from: TaskStatusSchema, to: TaskStatusSchema }),
  'session.started': z.object({ session: SessionSchema }),
  'session.updated': z.object({ session: SessionSchema }),
  'session.statusChanged': z.object({ sessionId: z.string(), taskId: z.string(), status: SessionStatusSchema }),
  'session.itemAppended': z.object({ item: ItemSchema }),
  'session.itemUpdated': z.object({ item: ItemSchema }),
  'approval.requested': z.object({ sessionId: z.string(), taskId: z.string(), itemId: z.string() }),
  'approval.resolved': z.object({
    sessionId: z.string(), taskId: z.string(), itemId: z.string(), decision: z.enum(['approve', 'deny']),
  }),
  'question.asked': z.object({ sessionId: z.string(), taskId: z.string(), itemId: z.string() }),
  'question.resolved': z.object({ sessionId: z.string(), taskId: z.string(), itemId: z.string(), answered: z.boolean() }),
  'session.turnCompleted': z.object({
    sessionId: z.string(), taskId: z.string(), outcome: z.enum(['done', 'interrupted', 'failed']),
  }),
} as const;

export const queryDefs = {
  'project.list': { params: z.object({}), result: z.array(ProjectSchema) },
  'project.get': { params: z.object({ projectId: z.string() }), result: ProjectSchema.nullable() },
  'agent.list': { params: z.object({}), result: z.array(AgentInfoSchema) },
  'task.list': { params: z.object({}), result: z.array(TaskSchema) },
  'task.get': { params: z.object({ taskId: z.string() }), result: TaskSchema.nullable() },
  'session.byTask': { params: z.object({ taskId: z.string() }), result: z.array(SessionSchema) },
  'session.items': { params: z.object({ sessionId: z.string() }), result: z.array(ItemSchema) },
} as const;

export type CommandType = keyof typeof commandDefs;
export type EventType = keyof typeof eventDefs;
export type QueryType = keyof typeof queryDefs;

export type CommandPayload<T extends CommandType> = z.infer<(typeof commandDefs)[T]['payload']>;
export type CommandData<T extends CommandType> = z.infer<(typeof commandDefs)[T]['result']>;
export type EventPayload<T extends EventType> = z.infer<(typeof eventDefs)[T]>;
export type QueryParams<T extends QueryType> = z.infer<(typeof queryDefs)[T]['params']>;
export type QueryResult<T extends QueryType> = z.infer<(typeof queryDefs)[T]['result']>;

export const isCommandType = (t: string): t is CommandType => Object.hasOwn(commandDefs, t);
export const isQueryType = (t: string): t is QueryType => Object.hasOwn(queryDefs, t);
