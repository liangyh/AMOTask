import { z } from 'zod';
import type { CommandData, CommandType, EventPayload, EventType } from './messages';

// 谁发的命令
export const ActorSchema = z.object({
  kind: z.enum(['member', 'device', 'agent', 'system']),
  id: z.string().min(1),
});
export type Actor = z.infer<typeof ActorSchema>;

// 命令从哪个入口来。权限检查按入口限定能发哪些命令。
export const ORIGINS = ['app', 'tray', 'cli', 'hub', 'mcp', 'automation', 'system'] as const;
export const OriginSchema = z.enum(ORIGINS);
export type Origin = z.infer<typeof OriginSchema>;

export const CommandEnvelopeSchema = z.object({
  id: z.string().min(1), // 发起方生成；总线按它去重
  type: z.string().min(1),
  payload: z.unknown(),
  actor: ActorSchema,
  origin: OriginSchema,
});
export type CommandEnvelope = z.infer<typeof CommandEnvelopeSchema>;

// 命令的返回值只表示「接受了」或「被拒绝及原因」，后续进展靠事件
export type CommandResult<T extends CommandType = CommandType> =
  | { ok: true; data: CommandData<T> }
  | { ok: false; code: string; message: string };

export interface EventEnvelope<T extends EventType = EventType> {
  seq: number; // 全局递增，重连时按它补齐
  type: T;
  payload: EventPayload<T>;
  at: number;
  commandId: string | null; // 由哪条命令引起；agent 自己产生的事件是 null
}

// 每个入口允许发的命令。'*' 表示不限。
// mcp（agent 的工具）在 M0 还没有可发的命令，先列空表，保证它不是后门。
export const ORIGIN_ALLOWED: Record<Origin, readonly CommandType[] | '*'> = {
  app: '*',
  tray: '*',
  cli: '*',
  system: '*',
  // 经主机转来的远程操作：建任务、开始、对话、审批、收尾这一组。项目、终端、打开目录、组织设置这些只能在本机做。
  // 具体让不让（谁派的、哪个任务、什么权限）由设备策略再把一次关
  hub: [
    'task.create', 'task.update', 'task.archive', 'task.unarchive',
    'run.start', 'run.finish', 'run.cancel', 'run.reopen', 'run.restart', 'run.draftCommit', 'run.switchAgent', 'workspace.cancelPrepare',
    'session.send', 'session.interrupt', 'session.configure', 'approval.respond', 'question.answer',
  ],
  automation: ['task.create'],
  mcp: [],
};

export const newId = (prefix: string): string => `${prefix}_${globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
