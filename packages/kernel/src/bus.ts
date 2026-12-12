import {
  CommandEnvelopeSchema, ORIGIN_ALLOWED, commandDefs, isCommandType,
  type Actor, type CommandData, type CommandEnvelope, type CommandPayload, type CommandResult, type CommandType,
  type EventEnvelope, type EventPayload, type EventType, type Origin,
} from '@amotask/protocol';
import { migrate, type Db } from './db';
import type { EventLog } from './events';

// 处理函数用它拒绝一条命令。code 给程序看，message 给人看。
export class CommandError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export interface CommandContext {
  commandId: string;
  actor: Actor;
  origin: Origin;
  emit<T extends EventType>(type: T, payload: EventPayload<T>): EventEnvelope<T>;
}

export type CommandHandler<T extends CommandType> = (
  payload: CommandPayload<T>,
  ctx: CommandContext,
) => CommandData<T> | Promise<CommandData<T>>;

// 额外的权限检查。返回一句拒绝理由，或 null 表示放行。设备策略以后挂在这里。
export type Policy = (cmd: CommandEnvelope) => string | null;

// 命令总线。每条命令按固定顺序过：校验 → 权限 → 去重 → 路由 → 记审计。
export class CommandBus {
  private readonly handlers = new Map<string, { owner: string; fn: CommandHandler<CommandType> }>();
  private readonly inFlight = new Set<string>();

  constructor(private readonly db: Db, private readonly events: EventLog, private readonly policy: Policy = () => null) {
    migrate(db, 'kernel.commands', [
      `CREATE TABLE command_log (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        actor TEXT NOT NULL,
        origin TEXT NOT NULL,
        payload TEXT NOT NULL,
        at INTEGER NOT NULL,
        result TEXT NOT NULL
      )`,
    ]);
  }

  register<T extends CommandType>(type: T, owner: string, fn: CommandHandler<T>): void {
    const had = this.handlers.get(type);
    if (had) throw new Error(`命令 ${type} 已经由模块 ${had.owner} 处理，${owner} 不能再注册`);
    this.handlers.set(type, { owner, fn: fn as unknown as CommandHandler<CommandType> });
  }

  async dispatch(raw: unknown): Promise<CommandResult> {
    // 1. 校验信封和 payload
    const env = CommandEnvelopeSchema.safeParse(raw);
    if (!env.success) return fail('invalid_envelope', env.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const cmd = env.data;
    if (!isCommandType(cmd.type)) return fail('unknown_command', `没有这种命令：${cmd.type}`);
    const type = cmd.type;
    const payload = commandDefs[type].payload.safeParse(cmd.payload);
    if (!payload.success) return fail('invalid_payload', payload.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));

    // 2. 权限：先看这个入口能不能发这种命令，再过策略
    const allowed = ORIGIN_ALLOWED[cmd.origin];
    if (allowed !== '*' && !allowed.includes(type)) return fail('not_permitted', `入口 ${cmd.origin} 不能发 ${type}`);
    const denied = this.policy(cmd);
    if (denied) return fail('not_permitted', denied);

    // 3. 去重：同一个 id 重复送达，返回第一次的结果，不重复执行
    const seen = this.db.prepare('SELECT result FROM command_log WHERE id = ?').get(cmd.id) as { result: string } | undefined;
    if (seen) return JSON.parse(seen.result) as CommandResult;
    if (this.inFlight.has(cmd.id)) return fail('in_progress', '这条命令正在处理');

    // 4. 路由到所属模块
    const h = this.handlers.get(type);
    if (!h) return fail('no_handler', `没有模块处理 ${type}`);
    this.inFlight.add(cmd.id);
    let result: CommandResult;
    try {
      const ctx: CommandContext = {
        commandId: cmd.id,
        actor: cmd.actor,
        origin: cmd.origin,
        emit: (t, p) => this.events.append(t, p, cmd.id),
      };
      const data = await h.fn(payload.data as CommandPayload<CommandType>, ctx);
      result = { ok: true, data };
    } catch (e) {
      if (e instanceof CommandError) result = fail(e.code, e.message);
      else {
        console.error(`[bus] ${type} 处理出错`, e);
        result = fail('internal', e instanceof Error ? e.message : String(e));
      }
    } finally {
      this.inFlight.delete(cmd.id);
    }

    // 5. 审计：谁、从哪、发了什么、结果如何
    this.db
      .prepare('INSERT INTO command_log (id, type, actor, origin, payload, at, result) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(cmd.id, type, JSON.stringify(cmd.actor), cmd.origin, 'secretPayload' in commandDefs[type] ? '{}' : JSON.stringify(payload.data), Date.now(), JSON.stringify(result));
    return result;
  }
}

const fail = (code: string, message: string): CommandResult => ({ ok: false, code, message });
