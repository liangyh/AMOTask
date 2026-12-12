import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isQueryType, queryDefs, type QueryParams, type QueryResult, type QueryType } from '@amotask/protocol';
import { CommandBus, type Policy } from './bus';
import { openDb, type Db } from './db';
import { EventLog } from './events';

export type QueryHandler<T extends QueryType> = (params: QueryParams<T>) => QueryResult<T> | Promise<QueryResult<T>>;

// 查询只读当前状态，不改任何东西
export class QueryBus {
  private readonly handlers = new Map<string, QueryHandler<QueryType>>();

  register<T extends QueryType>(type: T, fn: QueryHandler<T>): void {
    if (this.handlers.has(type)) throw new Error(`查询 ${type} 已经注册过`);
    this.handlers.set(type, fn as unknown as QueryHandler<QueryType>);
  }

  async run(type: string, params: unknown): Promise<{ ok: true; data: unknown } | { ok: false; code: string; message: string }> {
    if (!isQueryType(type)) return { ok: false, code: 'unknown_query', message: `没有这种查询：${type}` };
    const fn = this.handlers.get(type);
    if (!fn) return { ok: false, code: 'no_handler', message: `没有模块回答 ${type}` };
    const p = queryDefs[type].params.safeParse(params ?? {});
    if (!p.success) return { ok: false, code: 'invalid_params', message: p.error.issues.map((i) => i.message).join('; ') };
    try {
      return { ok: true, data: await fn(p.data as QueryParams<QueryType>) };
    } catch (e) {
      return { ok: false, code: 'query_failed', message: e instanceof Error ? e.message : String(e) };
    }
  }
}

export interface Kernel {
  db: Db;
  events: EventLog;
  commands: CommandBus;
  queries: QueryBus;
}

// 功能模块：setup 里建表、注册命令和查询、订阅事件；
// start 在所有模块都 setup 完之后调用，用来做启动时的收尾（比如标记上次没跑完的会话）。
export interface Module {
  name: string;
  setup(k: Kernel): void;
  start?(k: Kernel): void | Promise<void>;
  stop?(): void | Promise<void>;
}

export interface KernelHandle extends Kernel {
  close(): Promise<void>;
}

export async function createKernel(opts: { dataDir: string; modules: Module[]; policy?: Policy }): Promise<KernelHandle> {
  const inMemory = opts.dataDir === ':memory:'; // 测试用
  if (!inMemory) mkdirSync(opts.dataDir, { recursive: true });
  const db = openDb(inMemory ? ':memory:' : join(opts.dataDir, 'amotask.db'));
  const events = new EventLog(db);
  const commands = new CommandBus(db, events, opts.policy);
  const queries = new QueryBus();
  const k: Kernel = { db, events, commands, queries };
  for (const m of opts.modules) m.setup(k);
  for (const m of opts.modules) await m.start?.(k);
  return {
    ...k,
    async close() {
      for (const m of [...opts.modules].reverse()) await m.stop?.();
      db.close();
    },
  };
}
