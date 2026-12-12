import type { AgentAdapter, AgentEvent, AgentSession } from '@amotask/agent-adapters';
import { CommandError, migrate, type Kernel, type Module } from '@amotask/kernel';
import { newId, type Item, type Session, type SessionStatus } from '@amotask/protocol';

// session 模块：agent 会话、会话内容、审批。它不知道任务的状态机，也不知道 git。

interface SessionRow { id: string; task_id: string; agent: string; status: string; created_at: number }
interface ItemRow { id: string; session_id: string; seq: number; at: number; data: string }

const toSession = (r: SessionRow): Session => ({
  id: r.id, taskId: r.task_id, agent: r.agent, status: r.status as SessionStatus, createdAt: r.created_at,
});

// 分配式的 Omit：对联合类型的每个成员分别去掉键，保住各自的字段
type Body<T> = T extends unknown ? Omit<T, 'id' | 'sessionId' | 'seq' | 'at'> : never;

interface Live {
  agent: AgentSession;
  refs: Map<string, string>; // agent 侧的编号 → item id
}

export function sessionModule(opts: { adapters: AgentAdapter[] }): Module {
  const adapters = new Map(opts.adapters.map((a) => [a.id, a]));
  const live = new Map<string, Live>();

  return {
    name: 'session',

    setup(k: Kernel) {
      migrate(k.db, 'session', [
        `CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL,
          agent TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )`,
        `CREATE TABLE items (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          at INTEGER NOT NULL,
          data TEXT NOT NULL
        )`,
        `CREATE INDEX items_by_session ON items (session_id, seq)`,
      ]);

      const getSession = (id: string) => k.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined;
      const getItem = (id: string): Item | undefined => {
        const r = k.db.prepare('SELECT * FROM items WHERE id = ?').get(id) as ItemRow | undefined;
        return r ? (JSON.parse(r.data) as Item) : undefined;
      };

      const setStatus = (s: SessionRow, status: SessionStatus, commandId: string | null = null) => {
        if (s.status === status) return;
        s.status = status;
        k.db.prepare('UPDATE sessions SET status = ? WHERE id = ?').run(status, s.id);
        k.events.append('session.statusChanged', { sessionId: s.id, taskId: s.task_id, status }, commandId);
      };

      const appendItem = (sessionId: string, body: Body<Item>, commandId: string | null = null): Item => {
        const next = (k.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM items WHERE session_id = ?').get(sessionId) as { n: number }).n;
        const item = { ...body, id: newId('item'), sessionId, seq: next, at: Date.now() } as Item;
        k.db
          .prepare('INSERT INTO items (id, session_id, seq, at, data) VALUES (?, ?, ?, ?, ?)')
          .run(item.id, sessionId, item.seq, item.at, JSON.stringify(item));
        k.events.append('session.itemAppended', { item }, commandId);
        return item;
      };

      const updateItem = (item: Item, commandId: string | null = null) => {
        k.db.prepare('UPDATE items SET data = ? WHERE id = ?').run(JSON.stringify(item), item.id);
        k.events.append('session.itemUpdated', { item }, commandId);
      };

      // 把 agent 吐出来的归一化事件落成 item 和事件
      const onAgentEvent = (s: SessionRow, l: Live, e: AgentEvent) => {
        if (e.type === 'turn') {
          setStatus(s, e.outcome === 'failed' ? 'failed' : 'idle');
          if (e.error) appendItem(s.id, { kind: 'notice', text: `会话出错：${e.error}` });
          k.events.append('session.turnCompleted', { sessionId: s.id, taskId: s.task_id, outcome: e.outcome });
          return;
        }
        const known = l.refs.get(e.ref);
        const old = known ? getItem(known) : undefined;
        if (e.type === 'message') {
          if (old?.kind === 'agent') updateItem({ ...old, text: e.text, done: e.done });
          else l.refs.set(e.ref, appendItem(s.id, { kind: 'agent', text: e.text, done: e.done }).id);
        } else if (e.type === 'tool') {
          if (old?.kind === 'tool') updateItem({ ...old, meta: e.meta, state: e.state });
          else l.refs.set(e.ref, appendItem(s.id, { kind: 'tool', verb: e.verb, target: e.target, meta: e.meta, state: e.state }).id);
        } else {
          const item = appendItem(s.id, { kind: 'approval', title: e.title, command: e.command, state: 'pending' });
          l.refs.set(e.ref, item.id);
          setStatus(s, 'waiting_approval');
          k.events.append('approval.requested', { sessionId: s.id, taskId: s.task_id, itemId: item.id });
        }
      };

      const pump = async (s: SessionRow, l: Live) => {
        try {
          for await (const e of l.agent.events) onAgentEvent(s, l, e);
        } catch (err) {
          console.error(`[session] ${s.id} 的事件流出错`, err);
          onAgentEvent(s, l, { type: 'turn', outcome: 'failed', error: err instanceof Error ? err.message : String(err) });
        } finally {
          live.delete(s.id);
        }
      };

      const liveOf = (sessionId: string): { s: SessionRow; l: Live } => {
        const s = getSession(sessionId);
        if (!s) throw new CommandError('not_found', `没有会话 ${sessionId}`);
        const l = live.get(sessionId);
        if (!l) throw new CommandError('session_not_live', '这个会话已经结束，没有在运行的 agent');
        return { s, l };
      };

      k.commands.register('session.start', 'session', async (p, ctx) => {
        const adapter = adapters.get(p.agent);
        if (!adapter) throw new CommandError('unknown_agent', `没有名为 ${p.agent} 的 agent`);
        const row: SessionRow = { id: newId('sess'), task_id: p.taskId, agent: p.agent, status: 'running', created_at: Date.now() };
        k.db
          .prepare('INSERT INTO sessions (id, task_id, agent, status, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(row.id, row.task_id, row.agent, row.status, row.created_at);
        ctx.emit('session.started', { session: toSession(row) });
        appendItem(row.id, { kind: 'user', text: p.prompt }, ctx.commandId);

        const agent = await adapter.start({ prompt: p.prompt });
        const l: Live = { agent, refs: new Map() };
        live.set(row.id, l);
        void pump(row, l);
        return { sessionId: row.id };
      });

      k.commands.register('session.send', 'session', async (p, ctx) => {
        const { s, l } = liveOf(p.sessionId);
        appendItem(s.id, { kind: 'user', text: p.text }, ctx.commandId);
        setStatus(s, 'running', ctx.commandId);
        void l.agent.send(p.text).catch((e) => onAgentEvent(s, l, { type: 'turn', outcome: 'failed', error: String(e) }));
        return {};
      });

      k.commands.register('session.interrupt', 'session', async (p) => {
        const { l } = liveOf(p.sessionId);
        await l.agent.interrupt();
        return {};
      });

      k.commands.register('approval.respond', 'session', async (p, ctx) => {
        const { s, l } = liveOf(p.sessionId);
        const item = getItem(p.itemId);
        if (!item || item.kind !== 'approval' || item.sessionId !== s.id) throw new CommandError('not_found', `没有审批 ${p.itemId}`);
        // 先答为准：已经答过的，重复同一个答案算成功，不同的答案报冲突
        if (item.state !== 'pending') {
          const same = (item.state === 'approved') === (p.decision === 'approve');
          if (same) return {};
          throw new CommandError('answer_conflict', '这个审批已经有别的答复了');
        }
        const ref = [...l.refs.entries()].find(([, id]) => id === item.id)?.[0];
        if (!ref) throw new CommandError('session_not_live', '找不到这个审批对应的 agent 请求');
        updateItem({ ...item, state: p.decision === 'approve' ? 'approved' : 'denied', note: p.note }, ctx.commandId);
        ctx.emit('approval.resolved', { sessionId: s.id, taskId: s.task_id, itemId: item.id, decision: p.decision });
        setStatus(s, 'running', ctx.commandId);
        await l.agent.respond(ref, p.decision, p.note);
        return {};
      });

      k.queries.register('session.byTask', (p) =>
        (k.db.prepare('SELECT * FROM sessions WHERE task_id = ? ORDER BY created_at').all(p.taskId) as unknown as SessionRow[]).map(toSession),
      );
      k.queries.register('session.items', (p) =>
        (k.db.prepare('SELECT * FROM items WHERE session_id = ? ORDER BY seq').all(p.sessionId) as unknown as ItemRow[]).map(
          (r) => JSON.parse(r.data) as Item,
        ),
      );
    },

    // Host 重启后，上次还在跑的会话已经没有 agent 进程了：标成中断，让任务状态跟着变。
    // 会话恢复是 M2 的事。
    start(k: Kernel) {
      const stale = k.db.prepare(`SELECT * FROM sessions WHERE status IN ('running', 'waiting_approval')`).all() as unknown as SessionRow[];
      for (const s of stale) {
        k.db.prepare('UPDATE sessions SET status = ? WHERE id = ?').run('idle', s.id);
        k.events.append('session.statusChanged', { sessionId: s.id, taskId: s.task_id, status: 'idle' });
        k.events.append('session.turnCompleted', { sessionId: s.id, taskId: s.task_id, outcome: 'interrupted' });
      }
    },

    async stop() {
      for (const l of live.values()) await l.agent.dispose();
      live.clear();
    },
  };
}
