import { createSocket, type Socket } from 'node:dgram';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { migrate, openDb, type Db } from '@amotask/kernel';
import {
  DISCOVERY_PORT, DevicePolicySchema, DeviceReportSchema, HUB_PORT, ItemSchema, LINK_PATH, LINK_VERSION, SessionSchema, TaskSchema, WorkspaceSchema, newId,
  type ApplyResult, type AuditEntry, type CommandResult, type DeviceMethods, type DevicePolicy, type DeviceReport, type Directory, type DiscoverReply, type DispatchRequest, type Hello, type HubMethods, type HubNotices,
  type Item, type JoinApplication, type JoinRequest, type LinkFrom, type LinkMessage, type Member, type MemberRole, type OrgDevice, type OrgTask, type RemotePending, type Session, type Task, type UplinkEvent,
} from '@amotask/protocol';
import { linkChannel, newEphemeral, newIdentity, newNonce, pairingCode, signTranscript, verifyTranscript, type Channel, type LinkTranscript } from '@amotask/protocol/node';

// Hub：一个组织的服务。管成员、设备、加入申请和组织任务板；在设备之间转发命令和会话事件；存一份会话内容，执行设备不在线时别人也能看历史。
// 它不含任何功能模块的逻辑，也不接触代码和模型账号：命令原样转给执行设备，让不让由那台设备的策略决定。
// 默认内嵌在创建组织的那台设备的 Host 进程里（host 包装配）；数据是数据目录下的一个 SQLite 文件，可以整个搬到别处。

export const hubFile = (dataDir: string) => join(dataDir, 'hub.db');
export const hubExists = (dataDir: string) => existsSync(hubFile(dataDir));
export function destroyHub(dataDir: string): void {
  for (const suffix of ['', '-wal', '-shm']) rmSync(hubFile(dataDir) + suffix, { force: true });
}

export interface HubOptions {
  dataDir: string;
  port?: number; // 第一次监听用哪个端口（0 是随便找一个）。之后一直用上次的；被占了换一个空闲的
  bind?: string; // 监听哪个地址。默认所有网卡（局域网里的设备要连进来）；测试里只听回环
  discoveryPort?: number | false; // 局域网发现用的 UDP 端口；false 是不应答
}
export interface HubHandle {
  port: number;
  orgId: string;
  publicKey: string;
  discoveryPort: number | null;
  close(): Promise<void>;
}
export interface CreateOrgInput { orgName: string; memberName: string; device: { publicKey: string; report: DeviceReport } }

class HubError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const MAX_REQUESTS = 30; // 同时最多有这么多个加入申请等着批准（局域网里谁都能发申请，不能让它无限涨）
const REQUEST_DAYS = 7; // 没人处理的申请留这么多天
const ACTIVE = new Set(['queued', 'preparing', 'running', 'needs_input', 'finishing']);
// 存在 Hub 这边、能直接回答的查询；别的查询转给执行设备
const STORED_QUERIES = new Set(['session.byTask', 'session.items', 'workspace.get', 'task.get']);

interface MemberRow { id: string; name: string; role: string; joined_at: number; removed: number }
interface DeviceRow { id: string; member_id: string; public_key: string; report: string; policy: string; last_seen: number; is_host: number; removed: number; cursor: number | null }
interface RequestRow { id: string; public_key: string; member_name: string; report: string; state: string; created_at: number }
interface TaskRow { id: string; device_id: string; request: string; data: string; resume_after: number }

function openHubDb(dataDir: string): Db {
  mkdirSync(dataDir, { recursive: true });
  const db = openDb(hubFile(dataDir));
  migrate(db, 'hub', [
    `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
    `CREATE TABLE members (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, joined_at INTEGER NOT NULL, removed INTEGER NOT NULL DEFAULT 0)`,
    `CREATE TABLE devices (
      id TEXT PRIMARY KEY, member_id TEXT NOT NULL, public_key TEXT NOT NULL, report TEXT NOT NULL, policy TEXT NOT NULL,
      last_seen INTEGER NOT NULL, is_host INTEGER NOT NULL DEFAULT 0, removed INTEGER NOT NULL DEFAULT 0, cursor INTEGER
    )`,
    `CREATE TABLE invites (
      slot TEXT PRIMARY KEY, code TEXT NOT NULL, salt TEXT NOT NULL, verifier TEXT NOT NULL, member_id TEXT, created_by TEXT NOT NULL,
      expires_at INTEGER NOT NULL, uses_left INTEGER NOT NULL, fails INTEGER NOT NULL DEFAULT 0
    )`,
    // data 是 OrgTask；request 是派发时的内容，执行设备不在线时留着等它上线再送
    `CREATE TABLE tasks (id TEXT PRIMARY KEY, device_id TEXT NOT NULL, request TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE TABLE sessions (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL)`,
    `CREATE TABLE items (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL)`,
    `CREATE INDEX items_by_session ON items (session_id, seq)`,
    `CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, member_id TEXT, device_id TEXT, task_id TEXT, action TEXT NOT NULL, detail TEXT NOT NULL)`,
    // 加入改成申请加批准（D27）：邀请码不用了。state 是 pending 或 rejected；批准后这一行就删掉，设备进 devices
    `DROP TABLE invites`,
    `CREATE TABLE join_requests (id TEXT PRIMARY KEY, public_key TEXT NOT NULL UNIQUE, member_name TEXT NOT NULL, report TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL)`,
    // 同一台设备的几次入组可能各有一批任务，补传时每批已收到的位置不同。
    `ALTER TABLE tasks ADD COLUMN resume_after INTEGER NOT NULL DEFAULT 0`,
  ]);
  return db;
}
const getMeta = (db: Db, key: string) => (db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value;
const setMeta = (db: Db, key: string, value: string) => db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
const audit = (db: Db, a: { memberId?: string | null; deviceId?: string | null; taskId?: string | null; action: string; detail: string }) =>
  db.prepare('INSERT INTO audit (at, member_id, device_id, task_id, action, detail) VALUES (?, ?, ?, ?, ?, ?)').run(Date.now(), a.memberId ?? null, a.deviceId ?? null, a.taskId ?? null, a.action, a.detail);

// 创建组织：只写数据，不监听。创建它的那台设备直接登记成第一个成员（所有者）的设备，不用申请
export function createOrg(dataDir: string, input: CreateOrgInput): { orgId: string; memberId: string; deviceId: string; hubKey: string } {
  const db = openHubDb(dataDir);
  try {
    if (getMeta(db, 'org_id')) throw new Error('这个数据目录里已经有一个组织了');
    const id = newIdentity();
    const orgId = newId('org');
    const memberId = newId('mem');
    const deviceId = newId('dev');
    const now = Date.now();
    setMeta(db, 'org_id', orgId);
    setMeta(db, 'org_name', input.orgName);
    setMeta(db, 'public_key', id.publicKey);
    setMeta(db, 'private_key', id.privateKey);
    db.prepare('INSERT INTO members (id, name, role, joined_at) VALUES (?, ?, ?, ?)').run(memberId, input.memberName, 'owner', now);
    db.prepare('INSERT INTO devices (id, member_id, public_key, report, policy, last_seen, is_host) VALUES (?, ?, ?, ?, ?, ?, 1)')
      .run(deviceId, memberId, input.device.publicKey, JSON.stringify(input.device.report), JSON.stringify(DevicePolicySchema.parse({})), now);
    audit(db, { memberId, deviceId, action: 'org.created', detail: `创建了组织「${input.orgName}」` });
    return { orgId, memberId, deviceId, hubKey: id.publicKey };
  } finally {
    db.close();
  }
}

interface Conn {
  ws: WebSocket;
  stage: 'hello' | 'auth' | 'apply' | 'open' | 'closed';
  chan: Channel | null;
  deviceId: string;
  memberId: string;
  alive: boolean;
  synced?: boolean;
  watch: Set<string>;
  waiting: Map<string, { resolve(d: unknown): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }>;
  auth?: { t: LinkTranscript; publicKey: string; device: DeviceRow | null; shared: Buffer }; // device 是 null：还没加入的设备来申请
  applyKey?: string; // 来申请的设备的公钥（握手时验过它确实有对应的私钥）
}

export async function startHub(opts: HubOptions): Promise<HubHandle> {
  const db = openHubDb(opts.dataDir);
  const orgId = getMeta(db, 'org_id');
  const publicKey = getMeta(db, 'public_key');
  const privateKey = getMeta(db, 'private_key');
  if (!orgId || !publicKey || !privateKey) {
    db.close();
    throw new Error('这个数据目录里还没有组织');
  }
  const orgName = () => getMeta(db, 'org_name') ?? '';
  const online = new Map<string, Conn>(); // 设备编号 → 现在的连接
  let closing = false; // 正在关：之后数据库就不能用了
  const relayed = new Map<string, string>(); // 最近转发过的命令编号 → 谁发的（审计时用来认出事件是不是远程操作引起的）

  // ---------- 读写 ----------
  const memberRow = (id: string) => db.prepare('SELECT * FROM members WHERE id = ?').get(id) as MemberRow | undefined;
  const deviceRow = (id: string) => db.prepare('SELECT * FROM devices WHERE id = ?').get(id) as DeviceRow | undefined;
  const toMember = (r: MemberRow): Member => ({ id: r.id, name: r.name, role: r.role as MemberRole, joinedAt: r.joined_at });
  const reportOf = (d: DeviceRow) => JSON.parse(d.report) as DeviceReport;
  const policyOf = (d: DeviceRow) => JSON.parse(d.policy) as DevicePolicy;
  const taskRow = (id: string) => db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined;
  // 以前存下的任务没有 participants、shelved
  const readTask = (text: string): OrgTask => ({ participants: [], shelved: null, ...(JSON.parse(text) as Partial<OrgTask>) }) as OrgTask;
  const orgTask = (id: string): OrgTask | null => {
    const r = taskRow(id);
    return r ? readTask(r.data) : null;
  };
  const allTasks = () => (db.prepare('SELECT data FROM tasks ORDER BY created_at').all() as { data: string }[]).map((r) => readTask(r.data));
  const saveTask = (t: OrgTask) => db.prepare('UPDATE tasks SET data = ? WHERE id = ?').run(JSON.stringify(t), t.task.id);
  const dropTask = (taskId: string) => {
    db.prepare('DELETE FROM items WHERE session_id IN (SELECT id FROM sessions WHERE task_id = ?)').run(taskId);
    db.prepare('DELETE FROM sessions WHERE task_id = ?').run(taskId);
    db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
  };
  const fromOf = (c: Conn): LinkFrom => ({ memberId: c.memberId, memberName: memberRow(c.memberId)?.name ?? '', deviceId: c.deviceId });
  const isAdmin = (c: Conn) => ['owner', 'admin'].includes(memberRow(c.memberId)?.role ?? '');
  const deviceName = (id: string) => {
    const d = deviceRow(id);
    return d ? reportOf(d).name : id;
  };

  const directory = (): Directory => {
    const active = new Map<string, number>();
    for (const t of allTasks()) if (t.delivery === 'delivered' && ACTIVE.has(t.task.status)) active.set(t.deviceId, (active.get(t.deviceId) ?? 0) + 1);
    const devices = (db.prepare('SELECT * FROM devices WHERE removed = 0 ORDER BY rowid').all() as unknown as DeviceRow[]).map((d): OrgDevice => ({
      ...reportOf(d), id: d.id, memberId: d.member_id, online: online.has(d.id), lastSeenAt: d.last_seen, isHost: !!d.is_host, policy: policyOf(d), activeTasks: active.get(d.id) ?? 0,
    }));
    return { members: (db.prepare('SELECT * FROM members WHERE removed = 0 ORDER BY joined_at').all() as unknown as MemberRow[]).map(toMember), devices };
  };

  // ---------- 发消息 ----------
  const send = (c: Conn, msg: LinkMessage) => {
    if (c.stage === 'open' && c.chan && c.ws.readyState === c.ws.OPEN) c.ws.send(c.chan.seal(JSON.stringify(msg)));
  };
  const notify = <M extends keyof HubNotices>(c: Conn, m: M, p: HubNotices[M]) => send(c, { k: 'ev', m, p });
  const broadcast = <M extends keyof HubNotices>(m: M, p: HubNotices[M]) => {
    for (const c of online.values()) notify(c, m, p);
  };
  let directoryTimer: ReturnType<typeof setTimeout> | null = null;
  const directoryChanged = () => {
    if (closing) return;
    directoryTimer ??= setTimeout(() => {
      directoryTimer = null;
      broadcast('directory', directory());
    }, 30);
  };
  const taskChanged = (t: OrgTask) => {
    saveTask(t);
    broadcast('task', { task: t });
    directoryChanged(); // 设备上正在进行的任务数可能变了
  };

  // 重新批准分配的是新身份。只接回本机确实建过、原执行设备公钥也相同的任务，不继承成员权限。
  const resumeTasks = (d: DeviceRow, ids: string[]): number | null => {
    const accepted = new Set(ids);
    const previous = db.prepare(`SELECT t.data, d.cursor FROM tasks t JOIN devices d ON d.id = t.device_id
      WHERE d.public_key = ? AND d.removed = 1`).all(d.public_key) as { data: string; cursor: number | null }[];
    const moved: { task: OrgTask; after: number }[] = [];
    let cursor = d.cursor;
    for (const row of previous) {
      const t = readTask(row.data);
      if (!accepted.has(t.task.id) || t.delivery === 'rejected') continue;
      const after = row.cursor ?? 0;
      cursor = Math.min(cursor ?? after, after);
      // 设备不在的时候被人归档收起来的：设备回来了，放回任务板
      moved.push({ task: { ...t, deviceId: d.id, delivery: 'delivered', reason: '', ...(t.shelved ? { shelved: null, task: { ...t.task, archived: false } } : {}) }, after });
    }
    if (!moved.length) return cursor;
    // 旧版可能已经重新加入并同步了新单。回到最早的缺口时，不重复应用其他单的事件和审计。
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE tasks SET resume_after = MAX(resume_after, ?) WHERE device_id = ?').run(d.cursor ?? 0, d.id);
      const move = db.prepare('UPDATE tasks SET device_id = ?, data = ?, resume_after = MAX(resume_after, ?) WHERE id = ?');
      for (const { task, after } of moved) move.run(d.id, JSON.stringify(task), after, task.task.id);
      db.prepare('UPDATE devices SET cursor = ? WHERE id = ?').run(cursor, d.id);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    for (const { task } of moved) broadcast('task', { task });
    return cursor;
  };
  // 向一台设备发请求，等它应答
  const request = <M extends keyof DeviceMethods>(c: Conn, m: M, p: DeviceMethods[M][0], timeoutMs = 20_000): Promise<DeviceMethods[M][1]> =>
    new Promise((resolve, reject) => {
      const id = newId('rq');
      const timer = setTimeout(() => {
        c.waiting.delete(id);
        reject(new HubError('timeout', `「${deviceName(c.deviceId)}」没有在规定时间内应答`));
      }, timeoutMs);
      c.waiting.set(id, { resolve: resolve as (d: unknown) => void, reject, timer });
      send(c, { k: 'req', id, m, p });
    });
  const connOf = (deviceId: string): Conn => {
    const d = deviceRow(deviceId);
    if (!d || d.removed) throw new HubError('not_found', '组织里没有这台设备');
    const c = online.get(deviceId);
    if (!c) throw new HubError('device_offline', `「${reportOf(d).name}」现在不在线，等它上线再试`);
    return c;
  };

  // ---------- 加入申请 ----------
  const pendingRows = () => db.prepare(`SELECT * FROM join_requests WHERE state = 'pending' ORDER BY created_at`).all() as unknown as RequestRow[];
  const applications = (): JoinApplication[] => pendingRows().map((r) => {
    const report = JSON.parse(r.report) as DeviceReport;
    return { id: r.id, memberName: r.member_name, deviceName: report.name, platform: report.platform, code: pairingCode(publicKey, r.public_key), at: r.created_at };
  });
  const requestsChanged = () => {
    if (!closing) broadcast('requests', { requests: applications() });
  };

  // 还没加入的设备来申请，或者来问申请的结果。key 是它的公钥（握手时验过它有对应的私钥）
  const apply = (key: string, raw: JoinRequest): ApplyResult => {
    const org = { id: orgId, name: orgName() };
    const d = db.prepare('SELECT * FROM devices WHERE public_key = ? AND removed = 0').get(key) as DeviceRow | undefined;
    const m = d ? memberRow(d.member_id) : undefined;
    if (d && m && !m.removed) return { state: 'joined', org, member: toMember(m), deviceId: d.id, hubKey: publicKey };
    const had = db.prepare('SELECT * FROM join_requests WHERE public_key = ?').get(key) as RequestRow | undefined;
    if (raw.cancel) {
      if (had) db.prepare('DELETE FROM join_requests WHERE id = ?').run(had.id);
      if (had?.state === 'pending') requestsChanged();
      return { state: 'cancelled', org, hubKey: publicKey };
    }
    if (had?.state === 'rejected') {
      // 告诉它一次就不留了，之后它可以重新申请
      db.prepare('DELETE FROM join_requests WHERE id = ?').run(had.id);
      return { state: 'rejected', org, hubKey: publicKey };
    }
    const report = DeviceReportSchema.safeParse(raw.device?.report);
    if (!report.success || raw.device?.publicKey !== key) throw new HubError('bad_request', '申请的内容不对');
    const name = String(raw.memberName ?? '').trim().slice(0, 40);
    if (!name) throw new HubError('bad_request', '要填一个名字');
    const text = JSON.stringify(report.data);
    if (had) {
      // 同一台设备又发了一次（它隔几秒来问一次结果）：内容变了才更新
      if (had.member_name !== name || had.report !== text) {
        db.prepare('UPDATE join_requests SET member_name = ?, report = ? WHERE id = ?').run(name, text, had.id);
        requestsChanged();
      }
    } else {
      db.prepare('DELETE FROM join_requests WHERE created_at < ?').run(Date.now() - REQUEST_DAYS * 86_400_000);
      if (pendingRows().length >= MAX_REQUESTS) throw new HubError('too_many_requests', '等着批准的申请太多了，让组织的所有者或管理员先处理一些');
      db.prepare(`INSERT INTO join_requests (id, public_key, member_name, report, state, created_at) VALUES (?, ?, ?, ?, 'pending', ?)`).run(newId('req'), key, name, text, Date.now());
      audit(db, { action: 'request.created', detail: `「${name}」申请加入，设备是「${report.data.name}」` });
      requestsChanged();
    }
    return { state: 'pending', org, hubKey: publicKey };
  };

  // ---------- 派发 ----------
  // 把一个排着队的任务送到执行设备。设备不在线就留着，它上线同步时再送
  const deliver = async (taskId: string): Promise<void> => {
    const row = taskRow(taskId);
    const t = row ? readTask(row.data) : null;
    const c = row ? online.get(row.device_id) : undefined;
    if (!row || !t || t.delivery !== 'queued' || !c) return;
    const creator = memberRow(t.createdBy);
    try {
      const r = await request(c, 'dispatch', { task: JSON.parse(row.request) as DispatchRequest, from: { memberId: t.createdBy, memberName: creator?.name ?? '', deviceId: '' } });
      const now = orgTask(taskId);
      if (!now || now.delivery !== 'queued') return; // 这期间任务的事件已经传上来了，或者被撤回了
      if (r.state === 'rejected') audit(db, { memberId: deviceRow(row.device_id)?.member_id, deviceId: row.device_id, taskId, action: 'task.rejected', detail: `没有接受任务「${t.task.title}」：${r.reason ?? ''}` });
      taskChanged({ ...now, delivery: r.state === 'accepted' ? 'delivered' : r.state, reason: r.reason ?? '' });
    } catch {
      // 没送到（断线、超时）：还是排队，下次同步再送
    }
  };

  // ---------- 设备传上来的事件 ----------
  const sessionRow = (id: string) => db.prepare('SELECT task_id, data FROM sessions WHERE id = ?').get(id) as { task_id: string; data: string } | undefined;
  const waitingOf = (taskId: string): OrgTask['waiting'] => {
    const kinds = (db.prepare(`SELECT json_extract(i.data, '$.kind') AS kind FROM items i JOIN sessions s ON s.id = i.session_id
      WHERE s.task_id = ? AND json_extract(i.data, '$.state') = 'pending' AND json_extract(i.data, '$.kind') IN ('approval', 'question')`).all(taskId) as { kind: string }[]).map((r) => r.kind);
    return kinds.includes('approval') ? 'approval' : kinds.includes('question') ? 'question' : null;
  };
  const causedRemotely = (commandId: string | null) => !!commandId && [...relayed.keys()].some((id) => commandId === id || commandId.startsWith(`${id}:`));

  function applyEvent(deviceId: string, e: UplinkEvent): void {
    const p = (e.payload ?? {}) as Record<string, unknown>;
    // 只认这台设备自己的组织任务：别的设备的、没派发过的都不理
    const mine = (id: unknown): OrgTask | null => {
      const row = typeof id === 'string' ? taskRow(id) : null;
      return row && row.device_id === deviceId && e.seq > row.resume_after ? readTask(row.data) : null;
    };
    let t: OrgTask | null = null;
    let changed = false;
    if (e.type === 'task.created' || e.type === 'task.updated' || e.type === 'task.unarchived') {
      const task = TaskSchema.safeParse(p.task);
      t = task.success ? mine(task.data.id) : null;
      if (!t || !task.success) return;
      // 标题、需求、agent 以事件里的为准；状态变化走 task.statusChanged
      t = { ...t, task: e.type === 'task.updated' ? { ...task.data, status: t.task.status } : task.data, ...(e.type === 'task.created' ? { delivery: 'delivered' as const, reason: '' } : {}) };
      changed = true;
    } else if (e.type === 'task.statusChanged' || e.type === 'task.archived') {
      t = mine(p.taskId);
      if (!t) return;
      const status = TaskSchema.shape.status.safeParse(p.to);
      t = { ...t, task: e.type === 'task.archived' ? { ...t.task, archived: true } : { ...t.task, status: status.success ? status.data : t.task.status, updatedAt: e.at } };
      changed = true;
    } else if (e.type === 'task.deleted') {
      t = mine(p.taskId);
      if (!t) return;
      dropTask(t.task.id);
      broadcast('taskRemoved', { taskId: t.task.id });
      directoryChanged();
      return;
    } else if (e.type === 'session.started' || e.type === 'session.updated') {
      const s = SessionSchema.safeParse(p.session);
      t = s.success ? mine(s.data.taskId) : null;
      if (!t || !s.success) return;
      db.prepare('INSERT INTO sessions (id, task_id, created_at, data) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(s.data.id, s.data.taskId, s.data.createdAt, JSON.stringify(s.data));
    } else if (e.type === 'session.statusChanged') {
      t = mine(p.taskId);
      const s = typeof p.sessionId === 'string' ? sessionRow(p.sessionId) : undefined;
      if (!t || !s || s.task_id !== t.task.id) return;
      db.prepare('UPDATE sessions SET data = ? WHERE id = ?').run(JSON.stringify({ ...(JSON.parse(s.data) as Session), status: p.status }), p.sessionId as string);
    } else if (e.type === 'session.purged') {
      t = mine(p.taskId);
      if (!t) return;
      db.prepare('DELETE FROM items WHERE session_id IN (SELECT id FROM sessions WHERE task_id = ?)').run(t.task.id);
      db.prepare('DELETE FROM sessions WHERE task_id = ?').run(t.task.id);
    } else if (e.type === 'session.itemAppended' || e.type === 'session.itemUpdated') {
      const item = ItemSchema.safeParse(p.item);
      const s = item.success ? sessionRow(item.data.sessionId) : undefined;
      t = s ? mine(s.task_id) : null;
      if (!t || !item.success) return;
      db.prepare('INSERT INTO items (id, session_id, seq, data) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(item.data.id, item.data.sessionId, item.data.seq, JSON.stringify(item.data));
      if (item.data.kind === 'approval' || item.data.kind === 'question') {
        const waiting = waitingOf(t.task.id);
        if (waiting !== t.waiting) {
          t = { ...t, waiting };
          changed = true;
        }
      }
    } else if (e.type === 'workspace.ready' || e.type === 'workspace.finished') {
      const w = WorkspaceSchema.safeParse(p.workspace);
      t = w.success ? mine(w.data.taskId) : null;
      if (!t || !w.success) return;
      t = { ...t, workspace: w.data };
      changed = true;
      if (e.type === 'workspace.finished' && !causedRemotely(e.commandId)) audit(db, { memberId: deviceRow(deviceId)?.member_id, deviceId, taskId: t.task.id, action: 'run.finish', detail: `在设备上收尾了「${t.task.title}」：${FINISH[String(p.action)] ?? String(p.action)}` });
    } else {
      t = mine(p.taskId);
      if (!t) return;
      if (e.type === 'workspace.forgotten') {
        t = { ...t, workspace: null };
        changed = true;
      }
      if (e.type === 'approval.resolved' && !causedRemotely(e.commandId)) audit(db, { memberId: deviceRow(deviceId)?.member_id, deviceId, taskId: t.task.id, action: 'approval.respond', detail: `在设备上${p.decision === 'approve' ? '批准' : '拒绝'}了「${t.task.title}」里的一个操作` });
    }
    if (!t) return;
    const taskId = t.task.id;
    if (changed) taskChanged(t);
    // 正在看这个任务的设备，把原始事件转给它们
    for (const c of online.values()) if (c.watch.has(taskId) && c.deviceId !== deviceId) notify(c, 'event', { deviceId, taskId, event: { type: e.type, payload: e.payload, at: e.at } });
  }

  // ---------- 设备发来的请求 ----------
  const handlers: { [M in keyof HubMethods]: (c: Conn, p: HubMethods[M][0]) => HubMethods[M][1] | Promise<HubMethods[M][1]> } = {
    sync(c, p) {
      const d = deviceRow(c.deviceId)!;
      const next = DevicePolicySchema.parse(p.policy);
      // 主机不在线的时候在设备上改过策略：同步上来时补记一笔
      if (JSON.stringify(next) !== JSON.stringify(DevicePolicySchema.parse(policyOf(d)))) audit(db, { memberId: c.memberId, deviceId: d.id, action: 'policy.changed', detail: `改了「${reportOf(d).name}」的派发策略：${describePolicy(next)}` });
      db.prepare('UPDATE devices SET report = ?, policy = ?, last_seen = ? WHERE id = ?').run(JSON.stringify(DeviceReportSchema.parse(p.report)), JSON.stringify(next), Date.now(), d.id);
      const cursor = Array.isArray(p.resumeTaskIds) && p.resumeTaskIds.length ? resumeTasks(d, p.resumeTaskIds) : d.cursor;
      const previousDeviceIds = (db.prepare('SELECT id FROM devices WHERE public_key = ? AND removed = 1').all(d.public_key) as { id: string }[]).map((x) => x.id);
      directoryChanged();
      const m = memberRow(c.memberId)!;
      // 旧版补回派发记录时会再同步一次。同一条连接只投递一次，连接失效就留给下一次。
      if (!c.synced) {
        c.synced = true;
        setTimeout(() => {
          if (closing || online.get(c.deviceId) !== c) return;
          for (const t of allTasks()) if (t.deviceId === c.deviceId && t.delivery === 'queued') void deliver(t.task.id);
        }, 0);
      }
      return { org: { id: orgId, name: orgName() }, me: { memberId: m.id, name: m.name, role: m.role as MemberRole, deviceId: d.id }, directory: directory(), tasks: allTasks(), cursor, previousDeviceIds, requests: applications() };
    },
    report(c, p) {
      db.prepare('UPDATE devices SET report = ? WHERE id = ?').run(JSON.stringify(DeviceReportSchema.parse(p.report)), c.deviceId);
      directoryChanged();
      return {};
    },
    policy(c, p) {
      const next = DevicePolicySchema.parse(p.policy);
      db.prepare('UPDATE devices SET policy = ? WHERE id = ?').run(JSON.stringify(next), c.deviceId);
      audit(db, { memberId: c.memberId, deviceId: c.deviceId, action: 'policy.changed', detail: `改了「${deviceName(c.deviceId)}」的派发策略：${describePolicy(next)}` });
      directoryChanged();
      return {};
    },
    'request.resolve'(c, p) {
      const r = db.prepare(`SELECT * FROM join_requests WHERE id = ? AND state = 'pending'`).get(String(p.requestId)) as RequestRow | undefined;
      if (!r) throw new HubError('not_found', '这个申请已经处理过了，或者对方撤回了');
      const report = JSON.parse(r.report) as DeviceReport;
      if (!p.approve) {
        if (!isAdmin(c)) throw new HubError('not_permitted', '只有所有者和管理员能拒绝加入申请');
        db.prepare(`UPDATE join_requests SET state = 'rejected' WHERE id = ?`).run(r.id);
        audit(db, { memberId: c.memberId, action: 'request.rejected', detail: `拒绝了「${r.member_name}」的加入申请（设备「${report.name}」）` });
        requestsChanged();
        return {};
      }
      const now = Date.now();
      let member: MemberRow;
      if (p.asMine) member = memberRow(c.memberId)!; // 是我的另一台设备：算在我名下，申请里填的名字不算数
      else {
        if (!isAdmin(c)) throw new HubError('not_permitted', '只有所有者和管理员能批准新成员加入');
        member = { id: newId('mem'), name: r.member_name, role: 'member', joined_at: now, removed: 0 };
        db.prepare('INSERT INTO members (id, name, role, joined_at) VALUES (?, ?, ?, ?)').run(member.id, member.name, member.role, now);
      }
      const deviceId = newId('dev');
      db.prepare('INSERT INTO devices (id, member_id, public_key, report, policy, last_seen) VALUES (?, ?, ?, ?, ?, ?)').run(deviceId, member.id, r.public_key, r.report, JSON.stringify(DevicePolicySchema.parse({})), now);
      db.prepare('DELETE FROM join_requests WHERE id = ?').run(r.id);
      audit(db, { memberId: c.memberId, deviceId, action: p.asMine ? 'device.joined' : 'member.joined', detail: p.asMine ? `加了自己的另一台设备「${report.name}」` : `批准「${member.name}」加入了组织，设备是「${report.name}」` });
      directoryChanged();
      requestsChanged();
      return {};
    },
    'device.remove'(c, p) {
      const d = deviceRow(p.deviceId);
      if (!d || d.removed) throw new HubError('not_found', '组织里没有这台设备');
      if (d.member_id !== c.memberId && !isAdmin(c)) throw new HubError('not_permitted', '只能移除自己的设备；所有者和管理员可以移除别人的');
      if (d.is_host) throw new HubError('is_host', '这台设备是组织的主机，不能移除');
      removeDevice(d, c.memberId);
      dropEmptyMember(d.member_id);
      return {};
    },
    'member.remove'(c, p) {
      const m = memberRow(p.memberId);
      if (!m || m.removed) throw new HubError('not_found', '组织里没有这个成员');
      if (!isAdmin(c)) throw new HubError('not_permitted', '只有所有者和管理员能移除成员');
      if (m.role === 'owner') throw new HubError('is_owner', '不能移除组织的所有者');
      for (const d of db.prepare('SELECT * FROM devices WHERE member_id = ? AND removed = 0').all(m.id) as unknown as DeviceRow[]) removeDevice(d, c.memberId);
      db.prepare('UPDATE members SET removed = 1 WHERE id = ?').run(m.id);
      audit(db, { memberId: c.memberId, action: 'member.removed', detail: `把「${m.name}」移出了组织` });
      dropParticipant(m.id);
      directoryChanged();
      return {};
    },
    'member.role'(c, p) {
      const m = memberRow(p.memberId);
      if (!m || m.removed) throw new HubError('not_found', '组织里没有这个成员');
      if (memberRow(c.memberId)?.role !== 'owner') throw new HubError('not_permitted', '只有所有者能改成员的角色');
      if (m.role === 'owner' || (p.role !== 'admin' && p.role !== 'member')) throw new HubError('bad_request', '只能在管理员和成员之间改');
      db.prepare('UPDATE members SET role = ? WHERE id = ?').run(p.role, m.id);
      audit(db, { memberId: c.memberId, action: 'member.role', detail: `把「${m.name}」设成了${p.role === 'admin' ? '管理员' : '成员'}` });
      directoryChanged();
      return {};
    },
    leave(c) {
      const d = deviceRow(c.deviceId)!;
      if (d.is_host) throw new HubError('is_host', '这台设备是组织的主机，不能退出');
      removeDevice(d, c.memberId);
      dropEmptyMember(d.member_id);
      return {};
    },
    async dispatch(c, p) {
      const d = deviceRow(p.deviceId);
      if (!d || d.removed) throw new HubError('not_found', '组织里没有这台设备');
      const req = p.task;
      if (!/^task_[a-z0-9]{8,40}$/.test(String(req?.id)) || !String(req.title ?? '').trim()) throw new HubError('bad_request', '派发的内容不对');
      const had = orgTask(req.id);
      if (had) return { task: had }; // 同一个任务重复送达：不重复建
      const report = reportOf(d);
      // 先按那台设备上报的策略粗查一遍，好给出明白的理由；设备自己还会再把一次关
      const pol = policyOf(d);
      if (d.member_id !== c.memberId) {
        if (pol.dispatch === 'owner') throw new HubError('not_permitted', `「${report.name}」只接受它的主人自己派的任务。要它的主人在那台设备的派发策略里放开`);
        if (pol.dispatch === 'members' && !pol.members.includes(c.memberId)) throw new HubError('not_permitted', `「${report.name}」的主人没有允许你给它派任务`);
        if (req.projectId && pol.projects !== 'all' && !pol.projects.includes(req.projectId)) throw new HubError('not_permitted', `「${report.name}」的主人没有开放这个项目`);
      }
      const project = req.projectId ? report.projects.find((x) => x.id === req.projectId) : undefined;
      if (req.projectId && !project) throw new HubError('no_project', `「${report.name}」上没有配置这个项目`);
      const now = Date.now();
      const task: Task = {
        id: req.id, title: req.title.trim(), need: '', status: 'backlog', agent: req.agent ?? report.agents.find((a) => a.installed)?.id ?? '',
        projectId: req.projectId ?? null, workspaceMode: req.projectId ? (req.workspaceMode ?? null) : null, baseBranch: req.baseBranch ?? null, archived: false, number: 0, createdAt: now, updatedAt: now,
      };
      const t: OrgTask = { task, deviceId: d.id, createdBy: c.memberId, delivery: 'queued', reason: '', projectName: project?.name ?? '', workspace: null, waiting: null, participants: [], shelved: null };
      db.prepare('INSERT INTO tasks (id, device_id, request, data, created_at) VALUES (?, ?, ?, ?, ?)').run(task.id, d.id, JSON.stringify(req), JSON.stringify(t), now);
      audit(db, { memberId: c.memberId, deviceId: d.id, taskId: task.id, action: 'task.dispatched', detail: `把任务「${task.title}」派给了「${report.name}」` });
      broadcast('task', { task: t });
      await deliver(task.id);
      return { task: orgTask(task.id) ?? t };
    },
    withdraw(c, p) {
      const t = orgTask(p.taskId);
      if (!t) return {};
      if (t.createdBy !== c.memberId && !isAdmin(c)) throw new HubError('not_permitted', '只有发起人能撤回这个任务');
      if (t.delivery === 'delivered') throw new HubError('delivered', '任务已经送到那台设备了，要放弃它请在任务里操作');
      dropTask(t.task.id);
      audit(db, { memberId: c.memberId, deviceId: t.deviceId, taskId: t.task.id, action: 'task.withdrawn', detail: `撤回了任务「${t.task.title}」` });
      const target = online.get(t.deviceId);
      if (target) notify(target, 'withdrawn', { taskId: t.task.id });
      broadcast('taskRemoved', { taskId: t.task.id });
      return {};
    },
    delivery(c, p) {
      const t = orgTask(p.taskId);
      if (!t || t.deviceId !== c.deviceId || t.delivery === 'delivered') return {};
      audit(db, { memberId: c.memberId, deviceId: c.deviceId, taskId: t.task.id, action: 'task.rejected', detail: `没有接受任务「${t.task.title}」：${p.reason}` });
      taskChanged({ ...t, delivery: 'rejected', reason: String(p.reason ?? '').slice(0, 500) });
      return {};
    },
    async command(c, p) {
      // 建任务只能走派发：那条路上有「等设备主人接受」这一步
      if (p.type === 'task.create') throw new HubError('not_permitted', '在别的设备上建任务要用派发');
      const target = connOf(p.deviceId);
      const from = fromOf(c);
      relayed.set(p.id, c.memberId);
      if (relayed.size > 500) relayed.delete(relayed.keys().next().value!);
      // 命令原样转给执行设备，让不让由它的策略决定。开始任务要等工作区准备好，所以等得久一些
      const r = (await request(target, 'command', { id: p.id, type: p.type, payload: p.payload, from }, 30 * 60_000)) as CommandResult;
      const what = describeCommand(p.type, p.payload);
      if (what) {
        const pl = (p.payload ?? {}) as Record<string, unknown>;
        const taskId = typeof pl.taskId === 'string' ? pl.taskId : typeof pl.sessionId === 'string' ? (sessionRow(pl.sessionId)?.task_id ?? null) : null;
        const title = taskId ? (orgTask(taskId)?.task.title ?? '') : '';
        audit(db, { memberId: c.memberId, deviceId: p.deviceId, taskId, action: p.type, detail: `${what}${title ? `「${title}」` : ''}${r.ok ? '' : `（没成：${r.message}）`}` });
      }
      return r;
    },
    async query(c, p) {
      const params = (p.params ?? {}) as Record<string, unknown>;
      if (STORED_QUERIES.has(p.type)) {
        if (p.type === 'session.items') {
          const s = typeof params.sessionId === 'string' ? sessionRow(params.sessionId) : undefined;
          return { data: s ? (db.prepare('SELECT data FROM items WHERE session_id = ? ORDER BY seq').all(params.sessionId as string) as { data: string }[]).map((r) => JSON.parse(r.data) as Item) : [] };
        }
        const t = typeof params.taskId === 'string' ? orgTask(params.taskId) : null;
        if (p.type === 'session.byTask') return { data: t ? (db.prepare('SELECT data FROM sessions WHERE task_id = ? ORDER BY created_at').all(t.task.id) as { data: string }[]).map((r) => JSON.parse(r.data) as Session) : [] };
        return { data: p.type === 'task.get' ? (t?.task ?? null) : (t?.workspace ?? null) };
      }
      return request(connOf(p.deviceId), 'query', { type: p.type, params: p.params, from: fromOf(c) }, 60_000);
    },
    events(c, p) {
      const d = deviceRow(c.deviceId)!;
      const cursor = d.cursor ?? 0;
      for (const e of Array.isArray(p.events) ? p.events : []) {
        if (typeof e?.seq !== 'number' || e.seq <= cursor) continue; // 重复送达的不再算
        try {
          applyEvent(c.deviceId, e);
        } catch (err) {
          console.error(`[hub] 处理 ${deviceName(c.deviceId)} 传来的 ${e.type} 出错`, err);
        }
      }
      const upTo = Math.max(cursor, Number(p.upTo) || 0);
      db.prepare('UPDATE devices SET cursor = ? WHERE id = ?').run(upTo, c.deviceId);
      return { cursor: upTo };
    },
    watch(c, p) {
      if (p.on) c.watch.add(p.taskId);
      else c.watch.delete(p.taskId);
      return {};
    },
    pending(c) {
      const rows = db.prepare(`SELECT i.data AS data, s.task_id AS task_id FROM items i JOIN sessions s ON s.id = i.session_id
        WHERE json_extract(i.data, '$.state') = 'pending' AND json_extract(i.data, '$.kind') IN ('approval', 'question')`).all() as { data: string; task_id: string }[];
      const out: RemotePending[] = [];
      for (const r of rows) {
        const t = orgTask(r.task_id);
        const d = t ? deviceRow(t.deviceId) : undefined;
        // 本机的任务本机自己会显示。能答的人：设备主人；发起人和协作成员（那台设备没有收紧成只有主人能答时）
        if (!t || !d || t.deviceId === c.deviceId || t.task.archived) continue;
        if (d.member_id !== c.memberId && !((t.createdBy === c.memberId || t.participants.includes(c.memberId)) && policyOf(d).approvals === 'both')) continue;
        const item = JSON.parse(r.data) as Item;
        out.push({ taskId: t.task.id, sessionId: item.sessionId, deviceId: t.deviceId, item });
      }
      return out.sort((a, b) => a.item.at - b.item.at);
    },
    async participant(c, p) {
      const t = orgTask(String(p.taskId));
      if (!t) throw new HubError('not_found', '组织任务板上没有这个任务');
      const d = deviceRow(t.deviceId);
      const target = memberRow(String(p.memberId));
      const on = !!p.on;
      // 移除时不要求那个人还在组织里（他可能刚被移出）；加人要
      if (on && (!target || target.removed)) throw new HubError('not_found', '组织里没有这个成员');
      const memberId = target?.id ?? String(p.memberId);
      const leaving = !on && memberId === c.memberId; // 协作成员自己退出
      if (t.createdBy !== c.memberId && d?.member_id !== c.memberId && !leaving) throw new HubError('not_permitted', '只有任务的发起人和执行设备的主人能加人、移除协作成员');
      if (t.delivery !== 'delivered') throw new HubError('not_delivered', '任务送到那台设备之后才能加协作成员');
      if (on && (memberId === t.createdBy || memberId === d?.member_id)) throw new HubError('bad_request', `「${target!.name}」是这个任务的发起人或设备的主人，本来就能操作它`);
      if (on === t.participants.includes(memberId)) return { task: t }; // 已经是这样了
      // 让不让由执行设备按它的策略决定；它记下之后这边才改
      const r = await request(connOf(t.deviceId), 'participants', { taskId: t.task.id, memberId, on, from: fromOf(c) });
      const now = orgTask(t.task.id);
      if (!now) throw new HubError('not_found', '这个任务已经不在组织任务板上了');
      const list = (Array.isArray(r.participants) ? r.participants : []).filter((id) => typeof id === 'string' && !!memberRow(id) && !memberRow(id)!.removed);
      const next: OrgTask = { ...now, participants: list };
      const name = target?.name ?? '一个已经不在组织里的成员';
      audit(db, { memberId: c.memberId, deviceId: t.deviceId, taskId: t.task.id, action: on ? 'task.participantAdded' : 'task.participantRemoved', detail: on ? `把「${name}」加进了任务「${t.task.title}」当协作成员` : leaving ? `退出了任务「${t.task.title}」的协作` : `把「${name}」移出了任务「${t.task.title}」的协作成员` });
      taskChanged(next);
      return { task: next };
    },
    shelve(c, p) {
      const t = orgTask(String(p.taskId));
      if (!t) throw new HubError('not_found', '组织任务板上没有这个任务');
      if (t.createdBy !== c.memberId && !isAdmin(c)) throw new HubError('not_permitted', '只有任务的发起人、组织的所有者和管理员能处理执行设备已经退出的任务');
      // 设备还在组织里：照常在任务里归档、放弃，那些会落到执行设备上
      const d = deviceRow(t.deviceId);
      if (d && !d.removed) throw new HubError('device_present', `「${reportOf(d).name}」还在组织里，请直接在任务里操作`);
      const name = d ? reportOf(d).name : '执行设备';
      if (p.on) {
        if (t.shelved) return { task: t };
        if (t.task.archived) throw new HubError('archived', '这个任务已经归档了');
        const next: OrgTask = { ...t, task: { ...t.task, archived: true }, shelved: { by: c.memberId, at: Date.now() } };
        audit(db, { memberId: c.memberId, deviceId: t.deviceId, taskId: t.task.id, action: 'task.shelved', detail: `「${name}」已经退出组织，把它上面的任务「${t.task.title}」归档了` });
        taskChanged(next);
        return { task: next };
      }
      if (!t.shelved) return { task: t };
      const next: OrgTask = { ...t, task: { ...t.task, archived: false }, shelved: null };
      audit(db, { memberId: c.memberId, deviceId: t.deviceId, taskId: t.task.id, action: 'task.unshelved', detail: `把「${name}」退出后归档的任务「${t.task.title}」放回了任务板` });
      taskChanged(next);
      return { task: next };
    },
    audit(_c, p) {
      const rows = db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(Math.min(500, Math.max(1, Number(p.limit) || 100))) as { id: number; at: number; member_id: string | null; device_id: string | null; task_id: string | null; action: string; detail: string }[];
      return rows.map((r): AuditEntry => ({ id: r.id, at: r.at, memberId: r.member_id, memberName: r.member_id ? (memberRow(r.member_id)?.name ?? '') : '', deviceId: r.device_id, taskId: r.task_id, action: r.action, detail: r.detail }));
    },
  };

  function removeDevice(d: DeviceRow, by: string): void {
    db.prepare('UPDATE devices SET removed = 1 WHERE id = ?').run(d.id);
    audit(db, { memberId: by, deviceId: d.id, action: 'device.removed', detail: `把设备「${reportOf(d).name}」移出了组织` });
    const c = online.get(d.id);
    if (c) {
      notify(c, 'removed', {});
      online.delete(d.id);
      setTimeout(() => c.ws.close(), 200);
    }
    directoryChanged();
  }

  // 成员是跟着设备走的（没有账号）：最后一台设备移出或退出之后，这个成员也不在组织里了。
  // 不这样的话，他再申请加入会成为一个新成员，名单里就留着一个 0 台设备的旧的。所有者不会走到这里（主机不能移除）
  function dropEmptyMember(memberId: string): void {
    const m = memberRow(memberId);
    if (!m || m.removed || m.role === 'owner') return;
    if ((db.prepare('SELECT COUNT(*) AS n FROM devices WHERE member_id = ? AND removed = 0').get(memberId) as { n: number }).n) return;
    db.prepare('UPDATE members SET removed = 1 WHERE id = ?').run(memberId);
    audit(db, { memberId, action: 'member.left', detail: `「${m.name}」没有设备在组织里了，不再是成员` });
    dropParticipant(memberId);
    directoryChanged();
  }
  // 不在组织里的人不再是任何任务的协作成员。执行设备上记的那份不用管：他已经连不上主机，发不了命令
  function dropParticipant(memberId: string): void {
    for (const t of allTasks()) if (t.participants.includes(memberId)) taskChanged({ ...t, participants: t.participants.filter((x) => x !== memberId) });
  }
  // 以前移出设备时没有这么做，留下过 0 台设备的成员：启动时清掉
  for (const m of db.prepare(`SELECT id FROM members WHERE removed = 0 AND role != 'owner' AND id NOT IN (SELECT member_id FROM devices WHERE removed = 0)`).all() as { id: string }[]) dropEmptyMember(m.id);

  // ---------- 连接 ----------
  const clear = (c: Conn, msg: unknown) => c.ws.readyState === c.ws.OPEN && c.ws.send(JSON.stringify(msg));
  const refuse = (c: Conn, code: string, message: string) => {
    clear(c, { t: 'error', code, message });
    c.stage = 'closed';
    setTimeout(() => c.ws.close(), 100);
  };

  function onHandshake(c: Conn, text: string): void {
    const msg = JSON.parse(text) as Record<string, unknown>;
    if (c.stage === 'hello') {
      const hello = msg as unknown as Hello;
      if (hello.t !== 'hello' || hello.v !== LINK_VERSION) return refuse(c, 'version', '两边的 AMOTask 版本对不上，先都更新到最新版');
      if (hello.mode === 'device') {
        const d = deviceRow(String(hello.deviceId));
        if (!d || d.removed) return refuse(c, 'removed', '这台设备不在这个组织里（可能已经被移除了）');
        const eph = newEphemeral();
        const t: LinkTranscript = { deviceId: d.id, clientEph: String(hello.eph), clientNonce: String(hello.nonce), hubEph: eph.publicKey, hubNonce: newNonce() };
        c.auth = { t, publicKey: d.public_key, device: d, shared: eph.secret(t.clientEph) };
        c.stage = 'auth';
        return void clear(c, { t: 'hello', eph: t.hubEph, nonce: t.hubNonce, sig: signTranscript(privateKey!, 'hub', t) });
      }
      if (hello.mode === 'apply') {
        // 还没加入的设备：它不认识主机，所以把主机的公钥一起给它（它记下来，之后每次连接都核对）
        const key = String(hello.publicKey);
        if (!/^[A-Za-z0-9_-]{43}$/.test(key)) return refuse(c, 'bad_request', '设备的公钥不对');
        const eph = newEphemeral();
        const t: LinkTranscript = { deviceId: `apply:${key}`, clientEph: String(hello.eph), clientNonce: String(hello.nonce), hubEph: eph.publicKey, hubNonce: newNonce() };
        c.auth = { t, publicKey: key, device: null, shared: eph.secret(t.clientEph) };
        c.stage = 'auth';
        return void clear(c, { t: 'hello', eph: t.hubEph, nonce: t.hubNonce, key: publicKey, sig: signTranscript(privateKey!, 'hub', t) });
      }
      return refuse(c, 'bad_request', '握手的内容不对');
    }
    if (c.stage === 'auth' && c.auth) {
      const { t, publicKey: key, device, shared } = c.auth;
      if (!verifyTranscript(key, 'device', t, String(msg.sig))) return refuse(c, 'bad_signature', '设备的身份验证没有通过');
      c.chan = linkChannel(shared, t, 'server');
      c.auth = undefined;
      if (!device) {
        // 来申请的：接下来只收一条加密的请求（申请、问结果或撤回），答完就断开
        c.applyKey = key;
        c.stage = 'apply';
        return void clear(c, { t: 'ready' });
      }
      c.deviceId = device.id;
      c.memberId = device.member_id;
      // 同一台设备又连了一次：旧的那条不要了
      online.get(device.id)?.ws.terminate();
      online.set(device.id, c);
      clear(c, { t: 'ready' });
      c.stage = 'open';
      db.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').run(Date.now(), device.id);
      return directoryChanged();
    }
    refuse(c, 'bad_request', '握手的内容不对');
  }

  async function onFrame(c: Conn, frame: Buffer): Promise<void> {
    const text = c.chan!.open(frame); // 解不开（被改过、顺序不对）会抛出来，连接随即关掉
    if (c.stage === 'apply' && c.applyKey) {
      let reply: unknown;
      try {
        reply = { t: 'result', ...apply(c.applyKey, JSON.parse(text) as JoinRequest) };
      } catch (e) {
        reply = { t: 'error', code: e instanceof HubError ? e.code : 'bad_request', message: e instanceof HubError ? e.message : '申请的内容不对' };
      }
      c.ws.send(c.chan!.seal(JSON.stringify(reply)));
      c.stage = 'closed';
      return void setTimeout(() => c.ws.close(), 200);
    }
    const msg = JSON.parse(text) as LinkMessage;
    if (msg.k === 'res') {
      const w = c.waiting.get(msg.id);
      if (!w) return;
      c.waiting.delete(msg.id);
      clearTimeout(w.timer);
      return msg.ok ? w.resolve(msg.d) : w.reject(new HubError(msg.code, msg.message));
    }
    if (msg.k !== 'req') return;
    const h = (handlers as Record<string, ((c: Conn, p: unknown) => unknown) | undefined>)[msg.m];
    try {
      if (!h || !Object.hasOwn(handlers, msg.m)) throw new HubError('unknown_method', `主机不认识这个请求：${msg.m}`);
      // 被移出组织的设备，连接还没断的这一小会儿也不再受理
      if (online.get(c.deviceId) !== c) throw new HubError('removed', '这台设备已经不在组织里了');
      send(c, { k: 'res', id: msg.id, ok: true, d: await h(c, msg.p ?? {}) });
    } catch (e) {
      if (!(e instanceof HubError)) console.error(`[hub] 处理 ${msg.m} 出错`, e);
      send(c, { k: 'res', id: msg.id, ok: false, code: e instanceof HubError ? e.code : 'internal', message: e instanceof Error ? e.message : String(e) });
    }
  }

  const server = createServer((_req, res) => res.writeHead(404).end());
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url ?? '/', 'http://localhost').pathname !== LINK_PATH) return void socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      const c: Conn = { ws, stage: 'hello', chan: null, deviceId: '', memberId: '', alive: true, watch: new Set(), waiting: new Map() };
      // 握手要在十几秒内做完，免得半开的连接一直占着
      const slow = setTimeout(() => c.stage !== 'open' && ws.terminate(), 15_000);
      ws.on('pong', () => (c.alive = true));
      ws.on('message', (data, isBinary) => {
        if (c.stage === 'closed' || closing) return;
        try {
          if (!isBinary) onHandshake(c, String(data));
          else if (!c.chan) refuse(c, 'bad_request', '握手的内容不对');
          else void onFrame(c, Buffer.isBuffer(data) ? data : Buffer.concat(data as Buffer[])).catch(() => ws.terminate());
        } catch {
          refuse(c, 'bad_request', '握手的内容不对');
        }
      });
      ws.on('error', () => {});
      ws.on('close', () => {
        clearTimeout(slow);
        for (const w of c.waiting.values()) {
          clearTimeout(w.timer);
          w.reject(new HubError('device_offline', '那台设备断开了，没等到它的应答'));
        }
        c.waiting.clear();
        if (!closing && c.deviceId && online.get(c.deviceId) === c) {
          online.delete(c.deviceId);
          db.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').run(Date.now(), c.deviceId);
          directoryChanged();
        }
      });
    });
  });
  // 每 20 秒探一次，没回应的连接（合上了盖子、拔了网线）当成断开
  const heartbeat = setInterval(() => {
    for (const c of online.values()) {
      if (!c.alive) c.ws.terminate();
      else {
        c.alive = false;
        c.ws.ping();
      }
    }
  }, 20_000);

  const bind = opts.bind ?? '0.0.0.0';
  const listen = (port: number) =>
    new Promise<void>((ok, bad) => {
      server.once('error', bad);
      server.listen(port, bind, () => {
        server.off('error', bad);
        ok();
      });
    });
  // 先用上次的端口（别的设备记着这个地址）；第一次用给的或默认的；被占了就换一个空闲的。实际用的记下来
  const saved = Number(getMeta(db, 'port')) || undefined;
  try {
    await listen(saved ?? opts.port ?? HUB_PORT);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') {
      clearInterval(heartbeat);
      db.close();
      throw e;
    }
    await listen(0);
  }
  const port = (server.address() as AddressInfo).port;
  setMeta(db, 'port', String(port));

  // 局域网发现：有设备在问「这个网络里有哪些组织」时应答一声。绑不上端口不算错，还可以手动填地址
  let udp: Socket | null = null;
  let discoveryPort: number | null = null;
  const wantDiscovery = opts.discoveryPort === false ? null : (opts.discoveryPort ?? DISCOVERY_PORT);
  if (wantDiscovery !== null) {
    udp = createSocket({ type: 'udp4', reuseAddr: true });
    udp.on('error', () => {});
    udp.on('message', (data, from) => {
      try {
        const q = JSON.parse(data.toString('utf8')) as { amotask?: string; v?: number };
        if (q.amotask !== 'discover' || q.v !== LINK_VERSION) return;
        const members = (db.prepare('SELECT COUNT(*) AS n FROM members WHERE removed = 0').get() as { n: number }).n;
        const owner = (db.prepare(`SELECT name FROM members WHERE role = 'owner' AND removed = 0`).get() as { name: string } | undefined)?.name ?? '';
        const reply: DiscoverReply = { amotask: 'hub', v: LINK_VERSION, orgId, orgName: orgName(), ownerName: owner, hostName: hostname().replace(/\.local$/, ''), port, members };
        udp?.send(JSON.stringify(reply), from.port, from.address);
      } catch { /* 不是问我们的 */ }
    });
    discoveryPort = await new Promise<number | null>((ok) => {
      udp!.once('error', () => ok(null));
      udp!.bind(wantDiscovery, bind, () => ok(udp!.address().port));
    });
  }

  return {
    port, orgId, publicKey, discoveryPort,
    close: () =>
      new Promise<void>((ok) => {
        closing = true;
        clearInterval(heartbeat);
        if (directoryTimer) clearTimeout(directoryTimer);
        try {
          udp?.close();
        } catch { /* 没绑上 */ }
        for (const c of wss.clients) c.terminate();
        wss.close();
        server.close(() => {
          db.close();
          ok();
        });
        server.closeAllConnections();
      }),
  };
}

const FINISH: Record<string, string> = { merge: '合并', pr: '推送并开 PR', keep: '只保留分支', discard: '丢弃' };

// 转发的命令里要记进审计的那些：派发、开始、审批、提问、收尾、放弃。日常的对话消息不记
function describeCommand(type: string, payload: unknown): string | null {
  const p = (payload ?? {}) as Record<string, unknown>;
  switch (type) {
    case 'run.start': return '开始了任务';
    case 'approval.respond': return p.decision === 'approve' ? (p.always ? '批准（本次会话内总是允许）了一个操作，任务' : '批准了一个操作，任务') : '拒绝了一个操作，任务';
    case 'question.answer': return p.answers ? '回答了提问，任务' : '跳过了提问，任务';
    case 'run.finish': return `收尾（${FINISH[String(p.action)] ?? String(p.action)}）了任务`;
    case 'run.cancel': return '放弃了任务';
    case 'run.reopen': return '重新打开了任务';
    case 'run.restart': return '重新开始了任务';
    case 'run.switchAgent': return `换成 ${String(p.agent)} 接着做任务`;
    case 'task.archive': return '归档了任务';
    default: return null;
  }
}

function describePolicy(p: DevicePolicy): string {
  const who = p.dispatch === 'owner' ? '只有主人能派' : p.dispatch === 'org' ? '全组织都能派' : `${p.members.length} 个指定成员能派`;
  return `${who}；${p.projects === 'all' ? '全部项目' : `${p.projects.length} 个项目`}；${p.permission === 'ask' ? '只能每次询问' : '权限模式不限'}；${p.accept === 'auto' ? '自动接受' : '要主人点接受'}；最多同时 ${p.maxConcurrent} 个；${p.approvals === 'both' ? '发起人和主人都能答审批' : '只有主人能答审批'}`;
}
