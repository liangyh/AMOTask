import { eventDefs, type EventEnvelope, type EventPayload, type EventType } from '@amotask/protocol';
import { migrate, type Db } from './db';

type Listener = (e: EventEnvelope) => void;

// 事件日志：只追加，全局递增序号。界面重连、Hub 同步都按序号补齐。
export class EventLog {
  private readonly listeners = new Set<Listener>();

  constructor(private readonly db: Db) {
    migrate(db, 'kernel.events', [
      `CREATE TABLE events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL,
        payload TEXT NOT NULL,
        at INTEGER NOT NULL,
        command_id TEXT
      )`,
    ]);
  }

  append<T extends EventType>(type: T, payload: EventPayload<T>, commandId: string | null = null): EventEnvelope<T> {
    // 模块发出的事件也要过 schema，发错了当场报，不留到界面上才发现
    const parsed = eventDefs[type].parse(payload) as EventPayload<T>;
    const at = Date.now();
    const r = this.db
      .prepare('INSERT INTO events (type, payload, at, command_id) VALUES (?, ?, ?, ?)')
      .run(type, JSON.stringify(parsed), at, commandId);
    const e: EventEnvelope<T> = { seq: Number(r.lastInsertRowid), type, payload: parsed, at, commandId };
    for (const l of [...this.listeners]) {
      try {
        l(e as EventEnvelope);
      } catch (err) {
        console.error(`[events] 订阅者处理 ${type} 时出错`, err);
      }
    }
    return e;
  }

  since(seq: number, limit = 1000): EventEnvelope[] {
    const rows = this.db
      .prepare('SELECT seq, type, payload, at, command_id FROM events WHERE seq > ? ORDER BY seq LIMIT ?')
      .all(seq, limit) as { seq: number; type: string; payload: string; at: number; command_id: string | null }[];
    return rows.map((r) => ({ seq: r.seq, type: r.type as EventType, payload: JSON.parse(r.payload), at: r.at, commandId: r.command_id }));
  }

  head(): number {
    return (this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM events').get() as { n: number }).n;
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}
