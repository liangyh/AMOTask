import type { CommandResult, EventEnvelope, Origin } from './envelope';
import { newId } from './envelope';
import type { CommandData, CommandPayload, CommandType, QueryParams, QueryResult, QueryType } from './messages';

// 入口用的最小客户端：发命令、查询、订阅事件。
// 只用全局的 fetch 和 WebSocket，浏览器、Electron 渲染进程、Node 24 都能直接用。

export interface HostAddress {
  url: string; // 例如 http://127.0.0.1:47600
  token: string;
}

export type LocalOrigin = Extract<Origin, 'app' | 'tray' | 'cli'>;

export interface QueryResponse<T extends QueryType> {
  data: QueryResult<T>;
  seq: number; // 回答时事件日志的最新序号，之后从它开始订阅就不会漏事件
}

// 界面对一个任务能做的事：发命令、做查询。本机的任务直接找 Host；别的设备上的任务经主机转过去（RemoteClient）
export interface TaskHost {
  command<T extends CommandType>(type: T, payload: CommandPayload<T>, id?: string): Promise<CommandResult<T>>;
  query<T extends QueryType>(type: T, params: QueryParams<T>): Promise<QueryResponse<T>>;
}

export class HostClient implements TaskHost {
  constructor(private readonly addr: HostAddress, private readonly origin: LocalOrigin) {}

  private async post(path: string, body: unknown): Promise<unknown> {
    const res = await fetch(`${this.addr.url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.addr.token}` },
      body: JSON.stringify(body),
    });
    return res.json();
  }

  async command<T extends CommandType>(type: T, payload: CommandPayload<T>, id = newId('cmd')): Promise<CommandResult<T>> {
    return (await this.post('/api/command', { id, type, payload, origin: this.origin })) as CommandResult<T>;
  }

  async query<T extends QueryType>(type: T, params: QueryParams<T>): Promise<QueryResponse<T>> {
    const res = (await this.post('/api/query', { type, params })) as
      | ({ ok: true } & QueryResponse<T>)
      | { ok: false; code: string; message: string };
    if (!res.ok) throw new Error(`${res.code}: ${res.message}`);
    return { data: res.data, seq: res.seq };
  }

  // 订阅 since 之后的事件。断线自动重连，并从收到的最后一个序号接着要。
  subscribe(since: number, onEvent: (e: EventEnvelope) => void, onStatus?: (connected: boolean) => void): () => void {
    let last = since;
    let closed = false;
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      const wsUrl = `${this.addr.url.replace(/^http/, 'ws')}/api/events?token=${encodeURIComponent(this.addr.token)}&since=${last}`;
      ws = new WebSocket(wsUrl);
      ws.onopen = () => onStatus?.(true);
      ws.onmessage = (m) => {
        const e = JSON.parse(String(m.data)) as EventEnvelope;
        if (e.seq <= last) return;
        last = e.seq;
        onEvent(e);
      };
      ws.onclose = () => {
        onStatus?.(false);
        if (!closed) timer = setTimeout(connect, 1000);
      };
      ws.onerror = () => ws?.close();
    };
    connect();

    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    };
  }
}

// 另一台设备上的任务：同样的命令和查询，包成 org.relay、org.remoteQuery 交给本机的 Host，由它经主机转给那台设备
export class RemoteClient implements TaskHost {
  constructor(private readonly host: HostClient, readonly deviceId: string) {}

  async command<T extends CommandType>(type: T, payload: CommandPayload<T>, id?: string): Promise<CommandResult<T>> {
    // 本机每次都重新转发（上次可能断线了），执行设备按原命令号去重。
    const r = await this.host.command('org.relay', { deviceId: this.deviceId, type, payload, deliveryId: id });
    return r.ok ? { ok: true, data: r.data as CommandData<T> } : r;
  }

  async query<T extends QueryType>(type: T, params: QueryParams<T>): Promise<QueryResponse<T>> {
    const r = await this.host.query('org.remoteQuery', { deviceId: this.deviceId, type, params });
    return { data: r.data as QueryResult<T>, seq: r.seq };
  }
}
