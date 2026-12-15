import type { AgentAdapter, AgentEvent, AgentSession } from '@amotask/agent-adapters';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { CommandError, migrate, type Kernel, type Module } from '@amotask/kernel';
import { newId, type AgentInfo, type Item, type ModelOption, type Session, type SessionStatus } from '@amotask/protocol';

// session 模块：agent 会话、会话内容、审批、提问。
// 它不知道任务的状态机，也不知道 git；也不知道背后是哪家的 agent，只认适配器吐出来的归一化事件。

interface SessionRow { id: string; task_id: string; agent: string; status: string; cwd: string | null; agent_ref: string | null; model: string | null; permission_mode: string | null; effort: string | null; active_model: string | null; created_at: number }
interface ItemRow { id: string; session_id: string; seq: number; at: number; data: string }

const toSession = (r: SessionRow): Session => ({
  id: r.id, taskId: r.task_id, agent: r.agent, status: r.status as SessionStatus, cwd: r.cwd, agentRef: r.agent_ref, model: r.model, permissionMode: r.permission_mode, effort: r.effort ?? null, activeModel: r.active_model ?? null, createdAt: r.created_at,
});

// 分配式的 Omit：对联合类型的每个成员分别去掉键，保住各自的字段
type Body<T> = T extends unknown ? Omit<T, 'id' | 'sessionId' | 'seq' | 'at'> : never;

interface Live {
  agent: AgentSession;
  // agent 侧的编号 → item id。同一个工具调用的「调用」「审批」「提问」会用同一个编号，所以键里带上种类。
  refs: Map<string, string>;
}

export function sessionModule(opts: { adapters: AgentAdapter[]; attachmentsDir?: string }): Module {
  const adapters = new Map(opts.adapters.map((a) => [a.id, a]));
  const live = new Map<string, Live>();
  const reconnecting = new Set<string>(); // 正在重新起 agent 的会话，防止连发两条消息起出两个进程
  let agents: AgentInfo[] = [];
  // 探测一个 agent，整理成给界面看的样子
  const describe = async (a: AgentAdapter): Promise<AgentInfo> => {
    const p = await a.probe().catch((e) => ({ installed: false, detail: String(e) }) as const);
    return { id: a.id, label: a.label, installed: p.installed, ...('version' in p && p.version ? { version: p.version } : {}), ...(p.detail ? { detail: p.detail } : {}), needsProject: a.capabilities.needsProject, login: 'login' in p && p.login ? p.login : null, steer: a.capabilities.steer, models: a.capabilities.models ?? [], permissionModes: (a.capabilities.permissionModes ?? []).map((m) => ({ id: m.id, label: m.label, description: m.description ?? '' })), efforts: (a.capabilities.efforts ?? []).map((m) => ({ id: m.id, label: m.label, description: m.description ?? '' })), images: !!a.capabilities.images };
  };
  let stopped = false;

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
        `ALTER TABLE sessions ADD COLUMN cwd TEXT`,
        `ALTER TABLE sessions ADD COLUMN agent_ref TEXT`,
        `ALTER TABLE sessions ADD COLUMN model TEXT`,
        `ALTER TABLE sessions ADD COLUMN permission_mode TEXT`,
        `ALTER TABLE sessions ADD COLUMN active_model TEXT`,
        `ALTER TABLE sessions ADD COLUMN effort TEXT`,
      ]);

      const getSession = (id: string) => k.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined;
      const getItem = (id: string | undefined): Item | undefined => {
        if (!id) return undefined;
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

      // 还有没有在等人的审批或提问；都答完了会话才回到运行中
      const stillWaiting = (sessionId: string): SessionStatus | null => {
        const rows = k.db.prepare('SELECT data FROM items WHERE session_id = ?').all(sessionId) as { data: string }[];
        const pending = rows.map((r) => JSON.parse(r.data) as Item).filter((i) => (i.kind === 'approval' || i.kind === 'question') && i.state === 'pending');
        if (!pending.length) return null;
        return pending.some((i) => i.kind === 'approval') ? 'waiting_approval' : 'waiting_answer';
      };

      // 重新探测一个 agent。和记着的不一样就发事件：界面跟着更新，在组织里的话别的设备也会看到。十秒内不重复
      const checkedAt = new Map<string, number>();
      const recheck = (agentId: string) => {
        const a = adapters.get(agentId);
        if (!a || Date.now() - (checkedAt.get(agentId) ?? 0) < 10_000) return;
        checkedAt.set(agentId, Date.now());
        void describe(a).then((info) => {
          const old = agents.find((x) => x.id === agentId);
          if (stopped || !old || JSON.stringify(old) === JSON.stringify(info)) return;
          agents = agents.map((x) => (x.id === agentId ? info : x));
          modelCache.delete(agentId); // 模型列表也可能是没登录时要不到、用备用的顶上的
          k.events.append('agent.changed', { agents });
        });
      };

      // 把 agent 吐出来的归一化事件落成 item 和事件
      const onAgentEvent = (s: SessionRow, l: Live, e: AgentEvent) => {
        if (e.type === 'session') {
          // 会话开起来了，记的却是「没登录」：是启动之后才登录的，重新看一下
          if (agents.find((a) => a.id === s.agent)?.login === 'none') recheck(s.agent);
          // 每一轮开头 agent 都会报一次；模型可能中途换过，跟着更新
          if (s.agent_ref === e.sessionRef && (!e.model || s.active_model === e.model)) return;
          s.agent_ref = e.sessionRef;
          if (e.model) s.active_model = e.model;
          k.db.prepare('UPDATE sessions SET agent_ref = ?, active_model = ? WHERE id = ?').run(s.agent_ref, s.active_model ?? null, s.id);
          k.events.append('session.updated', { session: toSession(s) });
          return;
        }
        if (e.type === 'notice') return void appendItem(s.id, { kind: 'notice', text: e.text });
        if (e.type === 'turn') {
          setStatus(s, e.outcome === 'failed' ? 'failed' : 'idle');
          if (e.error) appendItem(s.id, { kind: 'notice', text: `会话出错：${e.error}` });
          k.events.append('session.turnCompleted', { sessionId: s.id, taskId: s.task_id, outcome: e.outcome });
          return;
        }
        if (e.type === 'cancelled') {
          for (const kind of ['approval', 'question'] as const) {
            const item = getItem(l.refs.get(`${kind}:${e.ref}`));
            if (item && (item.kind === 'approval' || item.kind === 'question') && item.state === 'pending') updateItem({ ...item, state: 'cancelled' });
          }
          return;
        }
        const key = `${e.type}:${e.ref}`;
        const old = getItem(l.refs.get(key));
        if (e.type === 'message') {
          if (old?.kind === 'agent') updateItem({ ...old, text: e.text, done: e.done });
          else l.refs.set(key, appendItem(s.id, { kind: 'agent', text: e.text, done: e.done }).id);
        } else if (e.type === 'tool') {
          if (old?.kind === 'tool') updateItem({ ...old, meta: e.meta ?? old.meta, state: e.state });
          else l.refs.set(key, appendItem(s.id, { kind: 'tool', verb: e.verb, target: e.target, meta: e.meta, state: e.state }).id);
        } else if (e.type === 'approval') {
          const item = appendItem(s.id, { kind: 'approval', title: e.title, command: e.command, tool: e.tool, detail: e.detail, always: e.always, state: 'pending' });
          l.refs.set(key, item.id);
          setStatus(s, 'waiting_approval');
          k.events.append('approval.requested', { sessionId: s.id, taskId: s.task_id, itemId: item.id });
        } else {
          const item = appendItem(s.id, { kind: 'question', questions: e.questions, state: 'pending' });
          l.refs.set(key, item.id);
          setStatus(s, 'waiting_answer');
          k.events.append('question.asked', { sessionId: s.id, taskId: s.task_id, itemId: item.id });
        }
      };

      // 每个事件都按数据库里现在的会话来处理：发消息、换模型时改的是另一份读出来的记录，
      // 一直拿着启动时那份，会以为状态没变而漏写（比如第二轮结束时不回到空闲）
      const pump = async (s: SessionRow, l: Live) => {
        const now = () => getSession(s.id) ?? s;
        try {
          for await (const e of l.agent.events) {
            // 这个 agent 已经被摘掉了（会话结束了，或者换了新的 agent）：它之后吐的事件不再算数
            if (live.get(s.id) !== l) break;
            onAgentEvent(now(), l, e);
          }
        } catch (err) {
          if (live.get(s.id) !== l) return;
          console.error(`[session] ${s.id} 的事件流出错`, err);
          onAgentEvent(now(), l, { type: 'turn', outcome: 'failed', error: err instanceof Error ? err.message : String(err) });
        } finally {
          // 只摘掉自己：会话重新接上之后，这个位置上可能已经是新的 agent 了
          if (live.get(s.id) === l) live.delete(s.id);
        }
      };

      const liveOf = (sessionId: string): { s: SessionRow; l: Live } => {
        const s = getSession(sessionId);
        if (!s) throw new CommandError('not_found', `没有会话 ${sessionId}`);
        const l = live.get(sessionId);
        if (!l) throw new CommandError('session_not_live', '这个会话已经结束，没有在运行的 agent');
        return { s, l };
      };
      const refOf = (l: Live, kind: 'approval' | 'question', itemId: string): string => {
        const key = [...l.refs.entries()].find(([k2, id]) => id === itemId && k2.startsWith(`${kind}:`))?.[0];
        if (!key) throw new CommandError('session_not_live', '找不到它对应的 agent 请求');
        return key.slice(kind.length + 1);
      };

      // 图片存成文件，不进数据库。没给目录（测试里用内存数据库）就放在内存里
      const memory = new Map<string, { mediaType: string; data: string }>();
      const saveImage = (id: string, img: { mediaType: string; data: string }) => {
        if (!opts.attachmentsDir) return void memory.set(id, img);
        mkdirSync(opts.attachmentsDir, { recursive: true });
        writeFileSync(join(opts.attachmentsDir, `${id}.json`), JSON.stringify(img));
      };
      const removeImage = (id: string) => {
        if (!/^att_[A-Za-z0-9]+$/.test(id)) return;
        if (!opts.attachmentsDir) return void memory.delete(id);
        rmSync(join(opts.attachmentsDir, `${id}.json`), { force: true });
      };
      const loadImage = (id: string): { mediaType: string; data: string } | null => {
        if (!/^att_[A-Za-z0-9]+$/.test(id)) return null;
        if (!opts.attachmentsDir) return memory.get(id) ?? null;
        const f = join(opts.attachmentsDir, `${id}.json`);
        return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as { mediaType: string; data: string }) : null;
      };
      // 消息带的图片：找到每一张；agent 不支持图片时报错，免得人以为发出去了
      const imagesOf = (ids: string[] | undefined, adapter: AgentAdapter | undefined) => {
        if (!ids?.length) return { images: undefined, meta: undefined };
        if (!adapter?.capabilities.images) throw new CommandError('no_images', `${adapter?.label ?? 'agent'} 不支持图片`);
        const images = ids.map((id) => {
          const img = loadImage(id);
          if (!img) throw new CommandError('not_found', '有一张图片找不到了，重新附上再发');
          return img;
        });
        return { images, meta: ids.map((id, i) => ({ id, mediaType: images[i]!.mediaType })) };
      };

      // 模型列表：向 agent 要，记住 6 小时。要不到（没装、没登录、超时）就用 agent 自带的备用列表，下次再要
      const modelCache = new Map<string, { at: number; list: Promise<ModelOption[]> }>();
      const fallbackModels = (a: AgentAdapter): ModelOption[] =>
        (a.capabilities.models ?? []).map((id, i) => ({ id, label: i === 0 ? '' : id[0]!.toUpperCase() + id.slice(1), description: '', isDefault: i === 0, main: true }));
      const modelsOf = (a: AgentAdapter): Promise<ModelOption[]> => {
        if (!a.listModels) return Promise.resolve(fallbackModels(a));
        const hit = modelCache.get(a.id);
        if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.list;
        const list = a.listModels().then(
          (l) => (l.length ? l.map((m) => ({ id: m.id, label: m.label, description: m.description ?? '', isDefault: !!m.isDefault, main: m.main ?? true })) : fallbackModels(a)),
          () => {
            modelCache.delete(a.id);
            return fallbackModels(a);
          },
        );
        modelCache.set(a.id, { at: Date.now(), list });
        return list;
      };
      k.queries.register('agent.models', async (p) => {
        const a = adapters.get(p.agent);
        return a && (a.capabilities.models?.length || a.listModels) ? modelsOf(a) : [];
      });

      k.commands.register('attachment.add', 'session', async (p) => {
        const id = newId('att');
        saveImage(id, { mediaType: p.mediaType, data: p.data });
        return { id };
      });
      k.queries.register('attachment.get', (p) => loadImage(p.id));

      k.commands.register('session.start', 'session', async (p, ctx) => {
        const adapter = adapters.get(p.agent);
        if (!adapter) throw new CommandError('unknown_agent', `没有名为 ${p.agent} 的 agent`);
        if (adapter.capabilities.needsProject && !p.cwd) throw new CommandError('needs_project', `${adapter.label} 需要在一个项目目录里干活，先给任务选一个项目`);
        // 只记 agent 认得的模型和权限模式；选的是「默认」就不记
        const picked = p.model ? (await modelsOf(adapter)).find((m) => m.id === p.model) : undefined;
        const model = picked && !picked.isDefault ? picked.id : null;
        const modes = adapter.capabilities.permissionModes?.map((m) => m.id) ?? [];
        const mode = p.permissionMode && modes.includes(p.permissionMode) && p.permissionMode !== modes[0] ? p.permissionMode : null;
        const efforts = adapter.capabilities.efforts?.map((m) => m.id) ?? [];
        const effort = p.effort && efforts.includes(p.effort) && p.effort !== efforts[0] ? p.effort : null;
        const row: SessionRow = { id: newId('sess'), task_id: p.taskId, agent: p.agent, status: 'running', cwd: p.cwd ?? null, agent_ref: null, model, permission_mode: mode, effort, active_model: null, created_at: Date.now() };
        k.db
          .prepare('INSERT INTO sessions (id, task_id, agent, status, cwd, model, permission_mode, effort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(row.id, row.task_id, row.agent, row.status, row.cwd, row.model, row.permission_mode, row.effort, row.created_at);
        const att = imagesOf(p.attachments, adapter);
        ctx.emit('session.started', { session: toSession(row) });
        appendItem(row.id, { kind: 'user', text: p.prompt, ...(att.meta ? { attachments: att.meta } : {}), ...(p.by ? { by: p.by } : {}) }, ctx.commandId);

        let agent: AgentSession;
        try {
          agent = await adapter.start({ prompt: p.prompt, cwd: p.cwd, ...(model ? { model } : {}), ...(mode ? { permissionMode: mode } : {}), ...(effort ? { effort } : {}), ...(att.images ? { images: att.images } : {}) });
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          appendItem(row.id, { kind: 'notice', text: `${adapter.label} 没能启动：${message}` });
          setStatus(row, 'failed');
          throw new CommandError('agent_start_failed', message);
        }
        const l: Live = { agent, refs: new Map() };
        live.set(row.id, l);
        void pump(row, l);
        return { sessionId: row.id };
      });

      k.commands.register('session.send', 'session', async (p, ctx) => {
        const s = getSession(p.sessionId);
        if (!s) throw new CommandError('not_found', `没有会话 ${p.sessionId}`);
        if (s.status === 'closed') throw new CommandError('session_closed', '任务已经收尾，这个会话不能再接着聊');
        const att = imagesOf(p.attachments, adapters.get(s.agent));
        // 经主机从别的设备发来的，记下是谁发的（一个任务可能有好几个人在说话）。发给 agent 的还是原话
        const userItem = { kind: 'user' as const, text: p.text, ...(att.meta ? { attachments: att.meta } : {}), ...(ctx.origin === 'hub' ? { by: ctx.actor.id } : {}) };
        const l = live.get(s.id);
        if (l) {
          // agent 正在干活时发消息是插话：要 agent 支持才行。它在等人的时候不能插，先把审批或提问处理掉。
          if (s.status === 'waiting_approval' || s.status === 'waiting_answer') throw new CommandError('waiting_for_you', 'agent 在等你处理上面的审批或提问，先处理它');
          if (s.status === 'running' && !adapters.get(s.agent)?.capabilities.steer) throw new CommandError('cannot_steer', '这个 agent 干活途中不能插话，等它做完这一轮再发');
          appendItem(s.id, userItem, ctx.commandId);
          setStatus(s, 'running', ctx.commandId);
          void l.agent.send(p.text, att.images).catch((e) => onAgentEvent(s, l, { type: 'turn', outcome: 'failed', error: String(e) }));
          return {};
        }

        // 没有在跑的 agent 进程（Host 重启过、进程退出了、或者上次没启动成）：重新起一个。
        // agent 支持的话接上原来的对话；不支持就重新开始，并明说它不记得前面的内容。
        const adapter = adapters.get(s.agent);
        if (!adapter) throw new CommandError('unknown_agent', `没有名为 ${s.agent} 的 agent`);
        if (reconnecting.has(s.id)) throw new CommandError('busy', '正在重新连接 agent，稍等一下');
        reconnecting.add(s.id);
        try {
          const resume = adapter.capabilities.resume && s.agent_ref ? s.agent_ref : undefined;
          const talked = (k.db.prepare('SELECT data FROM items WHERE session_id = ?').all(s.id) as { data: string }[]).some((r) => (JSON.parse(r.data) as Item).kind === 'agent');
          appendItem(s.id, userItem, ctx.commandId);
          if (!resume && talked) appendItem(s.id, { kind: 'notice', text: `${adapter.label} 不能接着之前的对话，已经重新开始。它不记得前面的内容。` });
          setStatus(s, 'running', ctx.commandId);
          let agent: AgentSession;
          try {
            agent = await adapter.start({ prompt: p.text, cwd: s.cwd ?? undefined, ...(resume ? { resume } : {}), ...(att.images ? { images: att.images } : {}), ...(s.model ? { model: s.model } : {}), ...(s.permission_mode ? { permissionMode: s.permission_mode } : {}), ...(s.effort ? { effort: s.effort } : {}) });
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            appendItem(s.id, { kind: 'notice', text: `${adapter.label} 没能启动：${message}` });
            setStatus(s, 'failed');
            k.events.append('session.turnCompleted', { sessionId: s.id, taskId: s.task_id, outcome: 'failed' });
            throw new CommandError('agent_start_failed', message);
          }
          const fresh: Live = { agent, refs: new Map() };
          live.set(s.id, fresh);
          void pump(s, fresh);
          return {};
        } finally {
          reconnecting.delete(s.id);
        }
      });

      k.commands.register('session.configure', 'session', async (p) => {
        const s = getSession(p.sessionId);
        if (!s) throw new CommandError('not_found', `没有会话 ${p.sessionId}`);
        const caps = adapters.get(s.agent)?.capabilities;
        const pick = (v: string | null | undefined, list: string[] | undefined, what: string): string | null | undefined => {
          if (v === undefined) return undefined;
          if (v === null || v === list?.[0]) return null; // 选回第一个，就是用 agent 的默认
          if (!list?.includes(v)) throw new CommandError('unsupported', `这个 agent 不支持${what}「${v}」`);
          return v;
        };
        const adapter = adapters.get(s.agent);
        let model: string | null | undefined;
        if (p.model === null) model = null;
        else if (p.model !== undefined) {
          const picked = adapter ? (await modelsOf(adapter)).find((m) => m.id === p.model) : undefined;
          if (!picked) throw new CommandError('unsupported', `这个 agent 不支持模型「${p.model}」`);
          model = picked.isDefault ? null : picked.id;
        }
        const mode = pick(p.permissionMode, caps?.permissionModes?.map((m) => m.id), '权限模式');
        const effort = pick(p.effort, caps?.efforts?.map((m) => m.id), '思考强度');
        const l = live.get(s.id);
        if (model !== undefined) {
          s.model = model;
          if (l?.agent.setModel) await l.agent.setModel(model);
        }
        if (mode !== undefined) {
          s.permission_mode = mode;
          if (l?.agent.setPermissionMode) await l.agent.setPermissionMode(mode);
        }
        if (effort !== undefined) {
          s.effort = effort;
          if (l?.agent.setEffort) await l.agent.setEffort(effort);
        }
        k.db.prepare('UPDATE sessions SET model = ?, permission_mode = ?, effort = ? WHERE id = ?').run(s.model, s.permission_mode, s.effort, s.id);
        // 重新读一遍再发：等 agent 换模型的时候，它可能已经报了实际在用的模型（写进了库里），手上这份记录还是旧的
        k.events.append('session.updated', { session: toSession(getSession(s.id) ?? s) });
        return {};
      });

      k.commands.register('session.interrupt', 'session', async (p) => {
        const { l } = liveOf(p.sessionId);
        await l.agent.interrupt();
        return {};
      });

      // 结束一个任务的所有会话：停掉还在跑的 agent 进程，并标成已结束。会话内容都留着，只是不能再接着聊。
      k.commands.register('session.close', 'session', async (p, ctx) => {
        const rows = k.db.prepare('SELECT * FROM sessions WHERE task_id = ?').all(p.taskId) as unknown as SessionRow[];
        for (const s of rows) {
          const l = live.get(s.id);
          if (l) {
            live.delete(s.id);
            await l.agent.dispose();
          }
          // 还在等人的审批和提问不再需要回答了
          for (const r of k.db.prepare('SELECT data FROM items WHERE session_id = ?').all(s.id) as { data: string }[]) {
            const item = JSON.parse(r.data) as Item;
            if ((item.kind === 'approval' || item.kind === 'question') && item.state === 'pending') updateItem({ ...item, state: 'cancelled' } as Item, ctx.commandId);
          }
          setStatus(s, 'closed', ctx.commandId);
        }
        return {};
      });

      // 彻底删除任务时：删掉它的会话、会话内容和附上的图片。还有 agent 在跑的不能删
      k.commands.register('session.purge', 'session', (p, ctx) => {
        const rows = k.db.prepare('SELECT * FROM sessions WHERE task_id = ?').all(p.taskId) as unknown as SessionRow[];
        if (rows.some((s) => live.has(s.id))) throw new CommandError('session_live', '这个任务还有 agent 在跑，先结束它');
        for (const s of rows) {
          for (const r of k.db.prepare('SELECT data FROM items WHERE session_id = ?').all(s.id) as { data: string }[]) {
            const item = JSON.parse(r.data) as Item;
            if (item.kind === 'user') for (const a of item.attachments ?? []) removeImage(a.id);
          }
          k.db.prepare('DELETE FROM items WHERE session_id = ?').run(s.id);
          k.db.prepare('DELETE FROM sessions WHERE id = ?').run(s.id);
        }
        ctx.emit('session.purged', { taskId: p.taskId });
        return {};
      });

      k.commands.register('approval.respond', 'session', async (p, ctx) => {
        const { s, l } = liveOf(p.sessionId);
        const item = getItem(p.itemId);
        if (!item || item.kind !== 'approval' || item.sessionId !== s.id) throw new CommandError('not_found', `没有审批 ${p.itemId}`);
        // 先答为准：已经答过的，重复同一个答案算成功，不同的答案报冲突
        if (item.state !== 'pending') {
          const same = (item.state === 'approved') === (p.decision === 'approve');
          if (same && item.state !== 'cancelled') return {};
          throw new CommandError('answer_conflict', item.state === 'cancelled' ? '这个审批已经取消了' : '这个审批已经有别的答复了');
        }
        const ref = refOf(l, 'approval', item.id);
        // 总是允许：只有 agent 说了会放行什么（item.always）时才算数
        const always = p.decision === 'approve' && !!p.always && !!item.always;
        updateItem({ ...item, state: p.decision === 'approve' ? 'approved' : 'denied', note: p.note, ...(always ? { alwaysAllowed: true } : {}) }, ctx.commandId);
        ctx.emit('approval.resolved', { sessionId: s.id, taskId: s.task_id, itemId: item.id, decision: p.decision });
        setStatus(s, stillWaiting(s.id) ?? 'running', ctx.commandId);
        await l.agent.respond(ref, p.decision, { note: p.note, always });
        return {};
      });

      k.commands.register('question.answer', 'session', async (p, ctx) => {
        const { s, l } = liveOf(p.sessionId);
        const item = getItem(p.itemId);
        if (!item || item.kind !== 'question' || item.sessionId !== s.id) throw new CommandError('not_found', `没有提问 ${p.itemId}`);
        if (item.state !== 'pending') throw new CommandError('answer_conflict', '这个提问已经处理过了');
        const ref = refOf(l, 'question', item.id);
        updateItem(p.answers ? { ...item, state: 'answered', answers: p.answers } : { ...item, state: 'dismissed' }, ctx.commandId);
        ctx.emit('question.resolved', { sessionId: s.id, taskId: s.task_id, itemId: item.id, answered: !!p.answers });
        setStatus(s, stillWaiting(s.id) ?? 'running', ctx.commandId);
        await l.agent.answer(ref, p.answers);
        return {};
      });

      k.queries.register('session.byTask', (p) =>
        (k.db.prepare('SELECT * FROM sessions WHERE task_id = ? ORDER BY created_at').all(p.taskId) as unknown as SessionRow[]).map(toSession),
      );
      k.queries.register('session.pending', () =>
        (
          k.db
            .prepare(
              `SELECT s.task_id AS task_id, s.id AS session_id, i.data AS data FROM items i JOIN sessions s ON s.id = i.session_id
               WHERE json_extract(i.data, '$.state') = 'pending' AND json_extract(i.data, '$.kind') IN ('approval', 'question')
               ORDER BY i.at`,
            )
            .all() as { task_id: string; session_id: string; data: string }[]
        ).map((r) => ({ taskId: r.task_id, sessionId: r.session_id, item: JSON.parse(r.data) as Item })),
      );
      // 在会话内容里找字：只找人和 agent 说的话，一个任务只取最早找到的一句
      k.queries.register('session.search', (p) => {
        const rows = k.db
          .prepare(
            `SELECT s.task_id AS task_id, json_extract(i.data, '$.text') AS text FROM items i JOIN sessions s ON s.id = i.session_id
             WHERE json_extract(i.data, '$.kind') IN ('user', 'agent') AND instr(lower(json_extract(i.data, '$.text')), lower(?)) > 0
             ORDER BY i.at LIMIT 500`,
          )
          .all(p.text) as { task_id: string; text: string }[];
        const seen = new Map<string, string>();
        for (const r of rows) if (!seen.has(r.task_id)) seen.set(r.task_id, r.text);
        return [...seen].map(([taskId, text]) => ({ taskId, text }));
      });
      k.queries.register('session.items', (p) =>
        (k.db.prepare('SELECT * FROM items WHERE session_id = ? ORDER BY seq').all(p.sessionId) as unknown as ItemRow[]).map(
          (r) => JSON.parse(r.data) as Item,
        ),
      );
      k.queries.register('agent.list', () => agents);
      k.queries.register('agent.recentProjects', async () => {
        const seen = new Set<string>();
        const out: { path: string; name: string; agent: string }[] = [];
        for (const a of adapters.values()) {
          if (!a.recentProjects || !agents.find((x) => x.id === a.id)?.installed) continue;
          for (const path of await a.recentProjects().catch(() => [] as string[])) {
            if (seen.has(path)) continue;
            seen.add(path);
            out.push({ path, name: basename(path), agent: a.label });
          }
        }
        return out;
      });
    },

    async start(k: Kernel) {
      // 这台设备上有哪些 agent 能用。启动时探测一次。
      stopped = false;
      agents = await Promise.all([...adapters.values()].map(describe));

      // 没人用的附件：上传了但最后没发出去（在输入框里去掉了、页面关了）。放了一天以上、哪条消息都没带它的就删掉
      if (opts.attachmentsDir && existsSync(opts.attachmentsDir)) {
        const used = new Set<string>();
        for (const r of k.db.prepare(`SELECT data FROM items WHERE json_extract(data, '$.kind') = 'user'`).all() as { data: string }[]) {
          const item = JSON.parse(r.data) as Item;
          if (item.kind === 'user') for (const a of item.attachments ?? []) used.add(a.id);
        }
        const dayAgo = Date.now() - 24 * 3600_000;
        for (const f of readdirSync(opts.attachmentsDir)) {
          const m = /^(att_[A-Za-z0-9]+)\.json$/.exec(f);
          if (!m || used.has(m[1]!)) continue;
          const file = join(opts.attachmentsDir, f);
          try {
            if (statSync(file).mtimeMs < dayAgo) rmSync(file, { force: true });
          } catch { /* 删不掉下次再说 */ }
        }
      }

      // Host 重启后，上次还在跑的会话已经没有 agent 进程了：标成中断，让任务状态跟着变。
      // 之后人再发一条消息，session.send 会重新起 agent，能接上原来的对话就接上。
      const stale = k.db.prepare(`SELECT * FROM sessions WHERE status IN ('running', 'waiting_approval', 'waiting_answer')`).all() as unknown as SessionRow[];
      for (const s of stale) {
        const rows = k.db.prepare('SELECT data FROM items WHERE session_id = ?').all(s.id) as { data: string }[];
        for (const item of rows.map((r) => JSON.parse(r.data) as Item)) {
          if ((item.kind === 'approval' || item.kind === 'question') && item.state === 'pending') {
            const cancelled = { ...item, state: 'cancelled' } as Item;
            k.db.prepare('UPDATE items SET data = ? WHERE id = ?').run(JSON.stringify(cancelled), item.id);
            k.events.append('session.itemUpdated', { item: cancelled });
          }
        }
        const next = (k.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM items WHERE session_id = ?').get(s.id) as { n: number }).n;
        const notice = { id: newId('item'), sessionId: s.id, seq: next, at: Date.now(), kind: 'notice', text: 'Host 重启了，这个会话在中途断开。发一条消息可以接着聊。' } as Item;
        k.db.prepare('INSERT INTO items (id, session_id, seq, at, data) VALUES (?, ?, ?, ?, ?)').run(notice.id, s.id, notice.seq, notice.at, JSON.stringify(notice));
        k.events.append('session.itemAppended', { item: notice });
        k.db.prepare('UPDATE sessions SET status = ? WHERE id = ?').run('failed', s.id);
        k.events.append('session.statusChanged', { sessionId: s.id, taskId: s.task_id, status: 'failed' });
        k.events.append('session.turnCompleted', { sessionId: s.id, taskId: s.task_id, outcome: 'failed' });
      }
    },

    async stop() {
      stopped = true;
      for (const l of live.values()) await l.agent.dispose();
      live.clear();
    },
  };
}
