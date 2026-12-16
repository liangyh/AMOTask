import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { CommandError, migrate, type Kernel, type Module, type Policy } from '@amotask/kernel';
import {
  DevicePolicySchema, ORIGIN_ALLOWED, commandDefs, isCommandType, isQueryType, newId, normalizeHubAddress, normalizeRemote,
  type AgentInfo, type ApplyResult, type CommandEnvelope, type CommandResult, type CommandType, type DeviceInfo, type DeviceMethods, type DevicePolicy, type DeviceReport, type Directory, type DiscoveredOrg, type DispatchRequest,
  type EventEnvelope, type EventType, type HubMethods, type HubNotices, type Incoming, type JoinApplication, type JoinRequest, type JoinResult, type MemberRole, type OrgState, type OrgTask, type Project, type ProjectGit, type RemotePending, type Task,
} from '@amotask/protocol';
import { newIdentity, pairingCode, type Identity } from '@amotask/protocol/node';

// org 模块：这台设备和组织的关系，见 docs/architecture.md §5.7–§5.9。
// - 创建组织（这台设备成为主机，Host 在同一个进程里启动 Hub）、申请加入（等所有者或管理员批准，这期间隔几秒问一次结果）、处理别人的加入申请、退出；
// - 向主机上报这台设备的能力（装了哪些 agent、配置了哪些项目）和派发策略；
// - 把别人经主机派来的任务、转来的命令交给本机的命令总线（origin 是 hub），让不让由设备策略决定（policy）；
// - 把组织任务在本机发生的事件按序号传给主机，断线后从上次传到的地方接着传；
// - 把任务派给别的设备、把对远程任务的操作经主机转过去；主机不在线时派发先记在本机。
// 它不认识别的功能模块：建任务、开始、审批都是发命令；设备能力靠公开的查询。和主机怎么连（握手、加密、重连）在 transports 里。

export interface OrgLink {
  request<M extends keyof HubMethods>(m: M, p: HubMethods[M][0], timeoutMs?: number): Promise<HubMethods[M][1]>;
  setAddress(address: string): void;
  close(): void;
}
// 和主机打交道的三件事，由 host 用 transports 里的实现装配进来
export interface OrgNet {
  connect(o: {
    address: string; hubKey: string; deviceId: string; privateKey: string;
    onRequest(m: string, p: unknown): Promise<unknown>;
    onNotice(m: string, p: unknown): void;
    onStatus(connected: boolean, problem?: { code: string; message: string }): void;
  }): OrgLink;
  // 申请加入，或者问申请的结果。hubKey 给了就必须是这台主机，不然不继续
  apply(o: { address: string; identity: Identity; request: JoinRequest; hubKey?: string }): Promise<ApplyResult>;
  discover(deep?: boolean): Promise<DiscoveredOrg[]>; // deep：连附近的其他网段一起找
}
// 内嵌的 Hub，由 host 用 hub 包装配进来。只有组织的主机才会用到
export interface OrgHub {
  exists(): boolean;
  create(input: { orgName: string; memberName: string; device: { publicKey: string; report: DeviceReport } }): { orgId: string; memberId: string; deviceId: string; hubKey: string };
  start(): Promise<{ port: number }>;
  stop(): Promise<void>;
  destroy(): Promise<void>;
}
export interface OrgOptions { dataDir: string; version: string; net: OrgNet; hub: OrgHub; pollMs?: number } // pollMs：申请发出后隔多久问一次结果；测试里给短的

interface Membership { org_id: string; org_name: string; member_id: string; member_name: string; role: string; device_id: string; hub_address: string; hub_key: string; is_host: number }
// 发出去的加入申请。hubKey 是第一次连上时主机亮出的公钥：之后问结果、批准后连接，都只认这一把
interface StoredApplication { orgId: string; orgName: string; address: string; hubKey: string; memberName: string; at: number; state: 'pending' | 'rejected' }
interface IncomingData { task: DispatchRequest; from: { memberId: string; name: string }; projectName: string }

// 能经主机转给别的设备的命令（建任务走派发，不在这里）
const RELAYABLE: readonly CommandType[] = (ORIGIN_ALLOWED.hub as readonly CommandType[]).filter((t) => t !== 'task.create');
// 别的设备能向这台设备做的查询
const REMOTE_QUERIES = new Set(['workspace.changes', 'workspace.diff', 'workspace.preparation', 'workspace.problem', 'workspace.get', 'run.draft', 'agent.models', 'project.git', 'session.byTask', 'session.items', 'attachment.get', 'task.get']);
const RUNNING = ['queued', 'preparing', 'running', 'needs_input'];
// 协作成员能做的：对话、打断、换模型和权限、答审批和提问、换 agent。开始、重新打开、收尾、放弃、归档、改名还是只有发起人和设备主人能做
const COLLAB: ReadonlySet<string> = new Set(['session.send', 'session.interrupt', 'session.configure', 'approval.respond', 'question.answer', 'run.switchAgent']);
const MAX_PARTICIPANTS = 20;
const is = <T extends EventType>(e: EventEnvelope, type: T): e is EventEnvelope<T> => e.type === type;

// 以前存下的组织任务没有 participants、shelved
const readTask = (text: string): OrgTask => ({ participants: [], shelved: null, ...(JSON.parse(text) as Partial<OrgTask>) }) as OrgTask;
const codeOf = (e: unknown) => String((e as { code?: unknown })?.code ?? 'link_failed');
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function orgModule(opts: OrgOptions): Module & { policy: Policy } {
  let k: Kernel;
  let link: OrgLink | null = null;
  let connected = false;
  let stopped = false;
  let failures = 0;
  let directory: Directory = { members: [], devices: [] };
  let pending: RemotePending[] = [];
  let requests: JoinApplication[] = []; // 等批准的加入申请（主机告诉的）
  let agents: AgentInfo[] = [];
  let off: (() => void) | null = null;
  // 往主机传事件：cursor 是已经传到的本机事件序号；同步之后才知道从哪里接着传
  let cursor = 0;
  let pinned = 0; // 主机那边记到了哪
  let uplink = false;
  let pumping = false;
  const watched = new Set<string>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (fn: () => void, ms: number) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
  };

  // ---------- 本机存的东西 ----------
  const membership = () => k.db.prepare('SELECT * FROM org_membership WHERE id = 1').get() as Membership | undefined;
  const kv = (key: string) => (k.db.prepare('SELECT value FROM org_kv WHERE key = ?').get(key) as { value: string } | undefined)?.value;
  const setKv = (key: string, value: string) => k.db.prepare('INSERT INTO org_kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  const policy = (): DevicePolicy => DevicePolicySchema.parse(JSON.parse(kv('policy') ?? '{}'));
  const application = (): StoredApplication | null => {
    const v = kv('application');
    return v ? (JSON.parse(v) as StoredApplication) : null;
  };
  const setApplication = (a: StoredApplication | null) => {
    if (a) setKv('application', JSON.stringify(a));
    else k.db.prepare(`DELETE FROM org_kv WHERE key = 'application'`).run();
  };
  const setRequests = (list: JoinApplication[]) => {
    if (JSON.stringify(list) === JSON.stringify(requests)) return;
    requests = list;
    k.events.append('org.requestsChanged', {});
  };
  // 退出后只保留本机任务的来源。上传、查询、远程控制和并发计数都只能看到当前组织的任务。
  const localTask = (taskId: string) => {
    const r = k.db.prepare('SELECT created_by, status, participants FROM org_active WHERE task_id = ?').get(taskId) as { created_by: string; status: string; participants: string } | undefined;
    return r ? { created_by: r.created_by, status: r.status, participants: JSON.parse(r.participants) as string[] } : undefined;
  };
  const sessionTask = (sessionId: string) => (k.db.prepare('SELECT task_id FROM org_sessions JOIN org_active USING (task_id) WHERE session_id = ?').get(sessionId) as { task_id: string } | undefined)?.task_id ?? null;
  const cachedTask = (taskId: string) => {
    const r = k.db.prepare('SELECT data FROM org_tasks WHERE task_id = ?').get(taskId) as { data: string } | undefined;
    return r ? readTask(r.data) : null;
  };
  const cachedTasks = () => (k.db.prepare('SELECT data FROM org_tasks').all() as { data: string }[]).map((r) => readTask(r.data)).sort((a, b) => a.task.createdAt - b.task.createdAt);
  const incomingRows = () => (k.db.prepare('SELECT task_id, data, at FROM org_incoming ORDER BY at').all() as { task_id: string; data: string; at: number }[]).map((r) => ({ taskId: r.task_id, at: r.at, ...(JSON.parse(r.data) as IncomingData) }));
  const outboxCount = () => (k.db.prepare('SELECT COUNT(*) AS n FROM org_outbox').get() as { n: number }).n;

  // 设备的身份密钥：第一次要用时生成，放在数据目录里，只有本人能读
  const identity = (): Identity => {
    const file = join(opts.dataDir, 'device-key.json');
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as Identity;
    const id = newIdentity();
    writeFileSync(file, JSON.stringify(id), { mode: 0o600 });
    if (process.platform !== 'win32') chmodSync(file, 0o600);
    return id;
  };

  const query = async <T>(type: string, params: unknown): Promise<T | null> => {
    const r = await k.queries.run(type, params);
    return r.ok ? (r.data as T | null) : null;
  };
  // 这台设备的能力：名字、系统、装了哪些 agent、配置了哪些项目。项目只报名字和仓库地址，不报本机路径
  const report = async (): Promise<DeviceReport> => {
    const info = await query<DeviceInfo>('device.info', {});
    agents = (await query<AgentInfo[]>('agent.list', {})) ?? agents;
    const projects = (await query<Project[]>('project.list', {})) ?? [];
    const list = await Promise.all(projects.map(async (p) => {
      const git = p.isGit ? await query<ProjectGit>('project.git', { projectId: p.id }) : null;
      return { id: p.id, name: p.name, isGit: git?.isGit ?? p.isGit, remote: normalizeRemote(git?.remote) };
    }));
    return { name: (info?.name ?? '这台设备').replace(/\.local$/, ''), platform: info?.platform ?? process.platform, version: opts.version, agents, projects: list };
  };

  const state = (): OrgState => {
    const m = membership();
    if (!m) {
      const a = application();
      return {
        org: null, me: null, isHost: false, connected: false, hubAddress: '', addresses: [], members: [], devices: [], policy: policy(), outbox: 0,
        application: a ? { orgId: a.orgId, orgName: a.orgName, address: a.address, memberName: a.memberName, code: pairingCode(a.hubKey, identity().publicKey), state: a.state, at: a.at } : null,
      };
    }
    const port = /:(\d+)$/.exec(m.hub_address)?.[1] ?? '';
    // 主机上：别的设备手动填地址时可以填这些（这台电脑在各个网络里的地址）
    const addresses = m.is_host ? Object.values(networkInterfaces()).flatMap((list) => (list ?? []).filter((a) => a.family === 'IPv4' && !a.internal).map((a) => `${a.address}:${port}`)) : [];
    return {
      org: { id: m.org_id, name: m.org_name }, me: { memberId: m.member_id, name: m.member_name, role: m.role as MemberRole, deviceId: m.device_id },
      // 连不上主机时不知道别的设备在不在线：都按离线显示，不拿上次同步的状态当现在的
      isHost: !!m.is_host, connected, hubAddress: m.hub_address, addresses, members: directory.members, devices: connected ? directory.devices : directory.devices.map((d) => ({ ...d, online: false })), policy: policy(), outbox: outboxCount(), application: null,
    };
  };
  const changed = () => void k.events.append('org.changed', { state: state() });

  const saveTask = (t: OrgTask) => {
    const text = JSON.stringify(t);
    const had = k.db.prepare('SELECT data FROM org_tasks WHERE task_id = ?').get(t.task.id) as { data: string } | undefined;
    if (had?.data === text) return;
    k.db.prepare('INSERT INTO org_tasks (task_id, data) VALUES (?, ?) ON CONFLICT(task_id) DO UPDATE SET data = excluded.data').run(t.task.id, text);
    k.events.append('org.taskChanged', { task: t });
  };
  const dropTask = (taskId: string) => {
    if (k.db.prepare('DELETE FROM org_tasks WHERE task_id = ?').run(taskId).changes) k.events.append('org.taskRemoved', { taskId });
  };

  // ---------- 设备策略：经主机转来的命令，让不让在这台设备上执行 ----------
  // 这是命令总线的权限检查（host 把它交给内核），所以别人怎么绕也要过这一关
  const check: Policy = (cmd: CommandEnvelope): string | null => {
    if (cmd.origin !== 'hub') return null;
    const m = membership();
    if (!m) return '这台设备没有加入组织';
    const who = cmd.actor.id;
    const mine = who === m.member_id; // 主人自己从他的另一台设备发来的：不受限
    const pol = policy();
    const p = (cmd.payload ?? {}) as Record<string, unknown>;
    if (cmd.type === 'task.create') {
      if (mine) return null;
      if (pol.dispatch === 'owner') return '这台设备只接受它的主人自己派的任务';
      if (pol.dispatch === 'members' && !pol.members.includes(who)) return '这台设备的主人没有允许你给它派任务';
      if (typeof p.projectId === 'string' && pol.projects !== 'all' && !pol.projects.includes(p.projectId)) return '这台设备的主人没有开放这个项目';
      return null;
    }
    // 其余的都是对某个任务的操作：只能动组织派到这台设备上的任务
    const taskId = typeof p.taskId === 'string' ? p.taskId : typeof p.sessionId === 'string' ? sessionTask(p.sessionId) : null;
    const task = taskId ? localTask(taskId) : undefined;
    if (!task) return '这个任务不是组织派到这台设备上的，不能从别的设备操作';
    if (mine) return null;
    const joined = task.created_by !== who && task.participants.includes(who);
    if (task.created_by !== who && !joined) return '只有任务的发起人、协作成员和设备的主人能操作这个任务';
    if (joined && !COLLAB.has(cmd.type)) return '协作成员能在任务里对话、答审批和换 agent；开始、收尾、放弃这些要发起人或设备的主人来做';
    if ((cmd.type === 'approval.respond' || cmd.type === 'question.answer') && pol.approvals === 'owner') return '这台设备上的审批和提问只能由设备的主人处理';
    // 别人派来的任务最高用什么权限：默认只能用每个 agent 的第一种（每次询问）
    if (pol.permission === 'ask' && typeof p.permissionMode === 'string' && !agents.some((a) => a.permissionModes[0]?.id === p.permissionMode)) return '这台设备只允许别人派来的任务用「每次询问」的权限模式';
    // 开始和重新打开都会让 agent 干活，一起算在同时能跑几个里
    if (cmd.type === 'run.start' || cmd.type === 'run.reopen') {
      const running = (k.db.prepare(`SELECT COUNT(*) AS n FROM org_active WHERE created_by != ? AND status IN (${RUNNING.map(() => '?').join(', ')})`).get(m.member_id, ...RUNNING) as { n: number }).n;
      if (running >= pol.maxConcurrent) return `这台设备同时最多跑 ${pol.maxConcurrent} 个别人派来的任务，等前面的做完再开始`;
    }
    return null;
  };

  // 在本机建一个别人派来的任务。先记下「这是组织任务」，它的事件才会被传给主机
  const createLocal = async (task: DispatchRequest, memberId: string): Promise<CommandResult> => {
    if (task.agent && !agents.some((a) => a.id === task.agent && a.installed)) return { ok: false, code: 'unknown_agent', message: `这台设备上没有装 ${task.agent}` };
    const added = k.db.prepare(`INSERT OR IGNORE INTO org_local (task_id, created_by, status, at, org_id, hub_key, device_id)
      SELECT ?, ?, 'backlog', ?, org_id, hub_key, device_id FROM org_membership`).run(task.id, memberId, Date.now());
    if (!added.changes) return { ok: false, code: 'exists', message: '这台设备上已有相同编号的任务，不能重复接收' };
    const r = await k.commands.dispatch({
      id: `org:create:${task.id}`, type: 'task.create', actor: { kind: 'member', id: memberId }, origin: 'hub',
      payload: { id: task.id, title: task.title, autoStart: false, ...(task.agent ? { agent: task.agent } : {}), ...(task.projectId ? { projectId: task.projectId, workspaceMode: task.workspaceMode } : {}), ...(task.baseBranch ? { baseBranch: task.baseBranch } : {}) },
    });
    if (!r.ok) k.db.prepare('DELETE FROM org_local WHERE task_id = ?').run(task.id);
    return r;
  };

  // ---------- 主机让这台设备做的事 ----------
  const onRequest = async (method: string, raw: unknown): Promise<unknown> => {
    const m = membership();
    if (!m) throw new CommandError('no_org', '这台设备没有加入组织');
    if (method === 'dispatch') {
      const { task, from } = raw as DeviceMethods['dispatch'][0];
      // 重复送达的：照原来的状态回答，不再建一遍
      if (localTask(task.id)) return { state: 'accepted' };
      if (k.db.prepare('SELECT 1 FROM org_incoming WHERE task_id = ?').get(task.id)) return { state: 'pending' };
      const denied = check({ id: 'check', type: 'task.create', payload: task, actor: { kind: 'member', id: from.memberId }, origin: 'hub' });
      if (denied) return { state: 'rejected', reason: denied };
      // 别人派来的，默认要主人点了接受才在本机建任务
      if (from.memberId !== m.member_id && policy().accept === 'manual') {
        const projectName = task.projectId ? ((await query<Project>('project.get', { projectId: task.projectId }))?.name ?? '') : '';
        const data: IncomingData = { task, from: { memberId: from.memberId, name: from.memberName }, projectName };
        k.db.prepare('INSERT OR IGNORE INTO org_incoming (task_id, data, at) VALUES (?, ?, ?)').run(task.id, JSON.stringify(data), Date.now());
        k.events.append('org.incomingChanged', {});
        return { state: 'pending' };
      }
      const r = await createLocal(task, from.memberId);
      return r.ok ? { state: 'accepted' } : { state: 'rejected', reason: r.message };
    }
    if (method === 'command') {
      const { id, type, payload, from } = raw as DeviceMethods['command'][0];
      if (type === 'task.create') return { ok: false, code: 'not_permitted', message: '在别的设备上建任务要用派发' } satisfies CommandResult;
      // 和本机的操作走同一条命令总线；入口是 hub，身份是发起的那个成员
      return k.commands.dispatch({ id, type, payload, actor: { kind: 'member', id: from.memberId }, origin: 'hub' });
    }
    if (method === 'participants') {
      const { taskId, memberId, on, from } = raw as DeviceMethods['participants'][0];
      const task = localTask(taskId);
      if (!task) throw new CommandError('not_found', '这个任务不是组织派到这台设备上的');
      const byOwner = from.memberId === m.member_id;
      const leaving = !on && memberId === from.memberId; // 协作成员自己退出
      if (!byOwner && from.memberId !== task.created_by && !leaving) throw new CommandError('not_permitted', '只有任务的发起人和设备的主人能加人、移除协作成员');
      let list = task.participants;
      if (!on) list = list.filter((x) => x !== memberId);
      else if (!list.includes(memberId)) {
        if (memberId === m.member_id || memberId === task.created_by) throw new CommandError('bad_request', '发起人和设备的主人本来就能操作这个任务，不用再加');
        // 发起人加人要按这台设备的派发策略：能给这台设备派任务的人才能加进来。主人自己加的不受这个限制（设备主人说了算）
        if (!byOwner) {
          const pol = policy();
          if (pol.dispatch === 'owner') throw new CommandError('not_permitted', '这台设备只接受它的主人自己派的任务，不能加别人进来协作。可以请设备的主人来加，或者请他在派发策略里放开');
          if (pol.dispatch === 'members' && !pol.members.includes(memberId)) throw new CommandError('not_permitted', '这台设备的主人没有允许这个成员给它派任务，所以不能把他加进来。可以请设备的主人来加');
        }
        if (list.length >= MAX_PARTICIPANTS) throw new CommandError('too_many', `一个任务最多加 ${MAX_PARTICIPANTS} 个协作成员`);
        list = [...list, memberId];
      }
      k.db.prepare('UPDATE org_local SET participants = ? WHERE task_id = ?').run(JSON.stringify(list), taskId);
      return { participants: list };
    }
    if (method === 'query') {
      const { type, params, from } = raw as DeviceMethods['query'][0];
      if (!REMOTE_QUERIES.has(type)) throw new CommandError('not_permitted', `不能从别的设备做这个查询：${type}`);
      const p = (params ?? {}) as Record<string, unknown>;
      // 针对任务的：只能查组织派到这台设备上的任务。不针对任务的（项目的分支、agent 的模型）：能给这台设备派任务的人才能问
      if (typeof p.taskId === 'string') {
        if (!localTask(p.taskId)) throw new CommandError('not_permitted', '这个任务不是组织派到这台设备上的');
      } else if (typeof p.sessionId === 'string') {
        if (!sessionTask(p.sessionId)) throw new CommandError('not_permitted', '这个会话不属于组织派到这台设备上的任务');
      } else if (type !== 'attachment.get') {
        const denied = check({ id: 'check', type: 'task.create', payload: {}, actor: { kind: 'member', id: from.memberId }, origin: 'hub' });
        if (denied) throw new CommandError('not_permitted', denied);
      }
      const r = await k.queries.run(type, params);
      if (!r.ok) throw new CommandError(r.code, r.message);
      return { data: r.data };
    }
    throw new CommandError('unknown_method', `这台设备不认识主机的这个请求：${method}`);
  };

  // ---------- 主机通知的事 ----------
  let pendingTimer = false;
  const refreshPending = () => {
    if (pendingTimer) return;
    pendingTimer = true;
    later(() => {
      pendingTimer = false;
      if (!link || !connected) return;
      link.request('pending', {}).then((list) => {
        if (stopped) return;
        pending = list;
        k.events.append('org.pendingChanged', {});
      }, () => {});
    }, 80);
  };
  const onNotice = (method: string, raw: unknown): void => {
    if (stopped || !membership()) return;
    if (method === 'requests') setRequests((raw as HubNotices['requests']).requests ?? []);
    else if (method === 'directory') {
      directory = raw as HubNotices['directory'];
      setKv('directory', JSON.stringify(directory));
      changed();
      // 哪些审批和提问轮到我答，取决于各台设备的策略和主人是谁：有人改了策略（比如收紧成只有主人能答），这里也要跟着变
      refreshPending();
    } else if (method === 'task') {
      const { task } = raw as HubNotices['task'];
      const had = cachedTask(task.task.id);
      saveTask(task);
      // 协作成员变了：轮到谁答审批也跟着变
      if (had?.waiting !== task.waiting || had?.task.status !== task.task.status || had?.participants.join() !== (task.participants ?? []).join()) refreshPending();
    } else if (method === 'taskRemoved') dropTask((raw as HubNotices['taskRemoved']).taskId);
    else if (method === 'event') k.events.append('org.remoteEvent', raw as HubNotices['event']);
    else if (method === 'withdrawn') {
      if (k.db.prepare('DELETE FROM org_incoming WHERE task_id = ?').run((raw as HubNotices['withdrawn']).taskId).changes) k.events.append('org.incomingChanged', {});
    } else if (method === 'removed') forget();
  };

  // ---------- 往主机传事件 ----------
  // 一个事件属于哪个任务。终端的输出和组织自己的事件不传
  const taskOf = (e: EventEnvelope): string | null => {
    if (e.type.startsWith('org.') || e.type.startsWith('terminal.') || e.type.startsWith('project.')) return null;
    const p = e.payload as { task?: { id?: unknown }; session?: { taskId?: unknown }; workspace?: { taskId?: unknown }; item?: { sessionId?: unknown }; taskId?: unknown };
    if (typeof p.task?.id === 'string') return p.task.id;
    if (typeof p.session?.taskId === 'string') return p.session.taskId;
    if (typeof p.workspace?.taskId === 'string') return p.workspace.taskId;
    if (typeof p.item?.sessionId === 'string') return sessionTask(p.item.sessionId);
    return typeof p.taskId === 'string' ? p.taskId : null;
  };
  const pump = async (): Promise<void> => {
    if (pumping) return;
    pumping = true;
    try {
      while (connected && uplink && link && !stopped) {
        const batch = k.events.since(cursor, 300);
        if (!batch.length) break;
        const upTo = batch.at(-1)!.seq;
        const mine = batch.filter((e) => {
          const taskId = taskOf(e);
          return !!taskId && !!localTask(taskId);
        });
        // 同一条内容在一批里更新了好几次（流式输出）：只传最后一次，它带着完整的内容
        const last = new Map<string, number>();
        for (const e of mine) if (e.type === 'session.itemUpdated') last.set((e.payload as { item: { id: string } }).item.id, e.seq);
        const events = mine.filter((e) => e.type !== 'session.itemUpdated' || last.get((e.payload as { item: { id: string } }).item.id) === e.seq);
        // 没有要传的也隔一阵告诉主机传到哪了，免得重连后从很早的地方重新扫
        if (events.length || upTo - pinned > 2000) {
          const current = link;
          await current.request('events', { events: events.map((e) => ({ seq: e.seq, type: e.type, payload: e.payload, at: e.at, commandId: e.commandId })), upTo });
          if (stopped || link !== current) return;
          pinned = upTo;
          // 离开组织时也能在本机删除。等主机收到删除事件再清理来源，否则补传时认不出它。
          for (const e of events) if (is(e, 'task.deleted')) {
            k.db.prepare('DELETE FROM org_sessions WHERE task_id = ?').run(e.payload.taskId);
            k.db.prepare('DELETE FROM org_local WHERE task_id = ?').run(e.payload.taskId);
          }
        }
        cursor = upTo;
      }
    } catch {
      // 断线了：事件都还在本机的事件日志里，重连同步之后从主机记下的位置接着传
    } finally {
      pumping = false;
    }
  };
  let pumpTimer = false;
  const schedulePump = () => {
    if (pumpTimer || !uplink) return;
    pumpTimer = true;
    later(() => {
      pumpTimer = false;
      void pump();
    }, 25);
  };

  // 等主机上线再发的：派发、拒绝别人派来的任务
  const flushOutbox = async (): Promise<void> => {
    const rows = k.db.prepare('SELECT id, kind, data FROM org_outbox ORDER BY id').all() as { id: number; kind: string; data: string }[];
    for (const row of rows) {
      if (!link || !connected || stopped) return;
      try {
        if (row.kind === 'dispatch') {
          const d = JSON.parse(row.data) as { deviceId: string; task: DispatchRequest };
          saveTask((await link.request('dispatch', d)).task);
        } else await link.request('delivery', JSON.parse(row.data) as HubMethods['delivery'][0]);
      } catch (e) {
        if (stopped || ['hub_offline', 'timeout'].includes(codeOf(e))) return; // 又断了：留着下次再发
        // 主机不接受（比如那台设备的主人没放开）：在任务板上写明没送成的原因
        if (row.kind === 'dispatch') {
          const d = JSON.parse(row.data) as { task: DispatchRequest };
          const t = cachedTask(d.task.id);
          if (t) saveTask({ ...t, delivery: 'rejected', reason: messageOf(e) });
        }
      }
      if (stopped) return;
      k.db.prepare('DELETE FROM org_outbox WHERE id = ?').run(row.id);
    }
  };

  // 即使暂时不在原组织里，也要记下这些任务的新会话和最新状态。
  const indexLocal = (e: EventEnvelope) => {
    if (is(e, 'session.started')) {
      const { id, taskId } = e.payload.session;
      k.db.prepare('INSERT OR IGNORE INTO org_sessions (session_id, task_id) SELECT ?, task_id FROM org_local WHERE task_id = ?').run(id, taskId);
    } else if (is(e, 'task.statusChanged')) {
      k.db.prepare('UPDATE org_local SET status = ? WHERE task_id = ?').run(e.payload.to, e.payload.taskId);
    }
  };

  // 旧版退出时删掉了本机的派发记录。只在主机还有这些单时，从本机事件日志重建索引，
  // 不能仅凭任务板上的编号把个人任务开放给组织。新版本退出保留索引，不用再扫日志。
  const recoverLegacy = (m: Membership, tasks: OrgTask[], previous: string[]): string[] => {
    const devices = new Set([...previous, m.device_id]);
    const known = k.db.prepare('SELECT 1 FROM org_local WHERE task_id = ?');
    const missing = new Map(tasks.filter((t) => devices.has(t.deviceId) && t.delivery === 'delivered' && !known.get(t.task.id)).map((t) => [t.task.id, t]));
    if (!missing.size) return [];
    const restored = new Set<string>();
    let deviceId: string | undefined;
    let seq = 0;
    for (;;) {
      const batch = k.events.since(seq, 300);
      if (!batch.length) break;
      for (const e of batch) {
        seq = e.seq;
        if (is(e, 'org.changed')) {
          const { state } = e.payload;
          deviceId = state.org?.id === m.org_id ? state.me?.deviceId : undefined;
        } else if (is(e, 'task.created')) {
          const { task } = e.payload;
          const t = missing.get(task.id);
          if (!t || t.deviceId !== deviceId || e.commandId !== `org:create:${task.id}`) continue;
          const added = k.db.prepare(`INSERT OR IGNORE INTO org_local (task_id, created_by, status, at, org_id, hub_key, device_id)
            VALUES (?, ?, ?, ?, ?, ?, ?)`).run(task.id, t.createdBy, task.status, e.at, m.org_id, m.hub_key, deviceId);
          if (added.changes) restored.add(task.id);
        } else if (e.type === 'task.statusChanged' || e.type === 'session.started') {
          const taskId = taskOf(e);
          if (taskId && restored.has(taskId)) indexLocal(e);
        }
      }
    }
    return [...restored];
  };

  // 连上主机后先同步一次：上报能力和策略，拿回成员、设备和任务板，然后把攒着的都发出去
  const sync = async (): Promise<void> => {
    const l = link;
    const m = membership();
    if (!l || !m) return;
    const start = k.events.head(); // 上报能力时就可能收到新单，首次同步不能跳过这些事件
    const mine = await report();
    if (stopped || link !== l) return; // 等的这一会儿 Host 在停了、或者换了连接：数据库可能已经关了，不再往下做
    const resumeTaskIds = (k.db.prepare(`SELECT task_id FROM org_local WHERE org_id = ? AND hub_key = ? AND device_id != ?`)
      .all(m.org_id, m.hub_key, m.device_id) as { task_id: string }[]).map((x) => x.task_id);
    let r = await l.request('sync', { report: mine, policy: policy(), resumeTaskIds });
    if (stopped || link !== l || !membership()) return;
    const restored = r.previousDeviceIds && recoverLegacy(m, r.tasks, r.previousDeviceIds);
    if (restored?.length) {
      r = await l.request('sync', { report: mine, policy: policy(), resumeTaskIds: restored });
      if (stopped || link !== l) return;
    }
    // 主机验过设备公钥、确认任务已经转到新编号后，才允许补传和远程操作。
    if (resumeTaskIds.length || restored?.length) {
      const bind = k.db.prepare(`UPDATE org_local SET device_id = ? WHERE task_id = ? AND org_id = ? AND hub_key = ? AND device_id != ?`);
      for (const t of r.tasks) if (t.deviceId === m.device_id && t.delivery === 'delivered') bind.run(m.device_id, t.task.id, m.org_id, m.hub_key, m.device_id);
    }
    k.db.prepare('UPDATE org_membership SET org_name = ?, member_name = ?, role = ? WHERE id = 1').run(r.org.name, r.me.name, r.me.role);
    directory = r.directory;
    setKv('directory', JSON.stringify(directory));
    setRequests(r.requests ?? []);
    // 任务板以主机的为准；还在本机等着发出去的留着
    const waiting = new Set((k.db.prepare(`SELECT data FROM org_outbox WHERE kind = 'dispatch'`).all() as { data: string }[]).map((x) => (JSON.parse(x.data) as { task: DispatchRequest }).task.id));
    const now = new Set(r.tasks.map((t) => t.task.id));
    for (const t of cachedTasks()) if (!now.has(t.task.id) && !waiting.has(t.task.id)) dropTask(t.task.id);
    for (const t of r.tasks) saveTask(t);
    // 等这台设备接受的任务里，主机那边已经没有的（被发起人撤回了）不用再问
    for (const row of incomingRows()) if (!now.has(row.taskId)) k.db.prepare('DELETE FROM org_incoming WHERE task_id = ?').run(row.taskId);
    k.events.append('org.incomingChanged', {});
    // 第一次连上（主机还没有这台设备的位置）：从现在开始传，并马上告诉主机，之后断线重连才接得上
    cursor = r.cursor ?? start;
    pinned = cursor;
    if (r.cursor === null) await l.request('events', { events: [], upTo: cursor });
    if (stopped || link !== l) return;
    uplink = true;
    for (const taskId of watched) void l.request('watch', { taskId, on: true }).catch(() => {});
    changed();
    await flushOutbox();
    if (stopped || link !== l) return;
    changed();
    void pump();
    refreshPending();
  };

  const connect = () => {
    const m = membership();
    if (!m || stopped) return;
    link?.close();
    const id = identity();
    const mine: OrgLink = opts.net.connect({
      address: m.hub_address, hubKey: m.hub_key, deviceId: m.device_id, privateKey: id.privateKey, onRequest, onNotice,
      onStatus(up, problem) {
        if (link !== mine) return;
        connected = up;
        if (up) {
          failures = 0;
          return void sync().catch((e) => !stopped && console.error('[org] 和主机同步出错', e));
        }
        uplink = false;
        if (problem?.code === 'removed') return forget();
        changed();
        // 连着几次都连不上：主机可能换了地址，在局域网里再找一找
        if (++failures % 3 === 0 && !m.is_host) void relocate();
      },
    });
    link = mine;
  };
  // 在局域网里找一个组织现在的地址：先在本网段找，没有再把附近的网段也问一遍
  const locate = async (orgId: string): Promise<string | null> => {
    for (const deep of [false, true]) {
      const found = (await opts.net.discover(deep).catch(() => [])).find((o) => o.orgId === orgId);
      if (found || stopped) return found?.address ?? null;
    }
    return null;
  };
  const relocate = async () => {
    const m = membership();
    if (!m) return;
    const address = await locate(m.org_id);
    const found = address ? { address } : null;
    if (stopped || !found || found.address === m.hub_address || !membership()) return;
    k.db.prepare('UPDATE org_membership SET hub_address = ? WHERE id = 1').run(found.address);
    link?.setAddress(found.address); // 换了地址也要对得上加入时记下的主机公钥，才会连上
  };

  // 不在组织里了（退出、被移除、解散）：断开，清掉组织的数据。本机的任务都留着，包括别人派来的
  function forget(): void {
    link?.close();
    link = null;
    connected = false;
    uplink = false;
    const tasks = cachedTasks();
    for (const table of ['org_membership', 'org_tasks', 'org_outbox', 'org_incoming']) k.db.exec(`DELETE FROM ${table}`);
    k.db.prepare(`DELETE FROM org_kv WHERE key = 'directory'`).run();
    directory = { members: [], devices: [] };
    pending = [];
    setRequests([]);
    watched.clear();
    for (const t of tasks) k.events.append('org.taskRemoved', { taskId: t.task.id });
    k.events.append('org.pendingChanged', {});
    k.events.append('org.incomingChanged', {});
    changed();
  }

  const need = (): { m: Membership; l: OrgLink } => {
    const m = membership();
    if (!m) throw new CommandError('no_org', '这台设备还没有加入组织');
    if (!link || !connected) throw new CommandError('hub_offline', '现在连不上组织的主机，等它上线再试');
    return { m, l: link };
  };
  // 向主机发请求；主机拒绝的理由原样交给人
  const ask = async <M extends keyof HubMethods>(method: M, p: HubMethods[M][0], timeoutMs?: number): Promise<HubMethods[M][1]> => {
    const { l } = need();
    try {
      return await l.request(method, p, timeoutMs);
    } catch (e) {
      throw new CommandError(codeOf(e), messageOf(e));
    }
  };
  // 等第一次同步完成（刚创建、刚加入时）
  const waitSynced = async () => {
    for (let i = 0; i < 100 && !(connected && uplink); i++) await new Promise((r) => setTimeout(r, 50));
  };

  // ---------- 申请加入 ----------
  // 批准了：记下自己在组织里的身份，像别的设备一样连主机
  const enter = (j: JoinResult, address: string) => {
    k.db.prepare('INSERT INTO org_membership (id, org_id, org_name, member_id, member_name, role, device_id, hub_address, hub_key, is_host, joined_at) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)')
      .run(j.org.id, j.org.name, j.member.id, j.member.name, j.member.role, j.deviceId, address, j.hubKey, Date.now());
    setApplication(null);
    connect();
  };
  let appReport: DeviceReport | null = null; // 申请里带的设备能力：等批准的这段时间不用每次都重新查
  const applyTo = async (a: { address: string; memberName: string; hubKey?: string }, cancel = false): Promise<ApplyResult> => {
    const id = identity();
    appReport ??= await report();
    return opts.net.apply({ address: a.address, identity: id, ...(a.hubKey ? { hubKey: a.hubKey } : {}), request: { memberName: a.memberName, device: { publicKey: id.publicKey, report: appReport }, ...(cancel ? { cancel: true } : {}) } });
  };
  // 申请发出去之后隔几秒问一次结果，批准了就加入；Host 重启后接着问
  let polling = false;
  let pollFails = 0;
  const schedulePoll = () => {
    if (polling || stopped) return;
    polling = true;
    later(() => {
      polling = false;
      void checkApplication();
    }, opts.pollMs ?? 3000);
  };
  const checkApplication = async (): Promise<void> => {
    const a = application();
    if (!a || a.state !== 'pending' || membership()) return;
    try {
      const r = await applyTo(a);
      // 等的这一会儿：Host 可能在停了（数据库已经关了），人也可能撤回了、换了一个组织申请
      if (stopped) return;
      const now = application();
      if (membership() || !now || now.at !== a.at) return;
      pollFails = 0;
      if (r.state === 'joined') {
        enter(r, a.address);
        await waitSynced();
        return void (!stopped && changed());
      }
      if (r.state === 'rejected') {
        setApplication({ ...a, state: 'rejected' });
        return changed();
      }
    } catch {
      if (stopped) return;
      // 主机不在线就接着等。连着几次都连不上：它可能换了地址，在局域网里再找一找（换了地址也只认记下的那把公钥）
      if (++pollFails % 5 === 0) {
        const address = await locate(a.orgId);
        if (stopped) return;
        const now = application();
        if (address && now && now.at === a.at && address !== now.address) setApplication({ ...now, address });
      }
    }
    schedulePoll();
  };

  return {
    name: 'org',
    policy: (cmd) => check(cmd),

    setup(kernel: Kernel) {
      k = kernel;
      migrate(k.db, 'org', [
        `CREATE TABLE org_membership (
          id INTEGER PRIMARY KEY CHECK (id = 1), org_id TEXT NOT NULL, org_name TEXT NOT NULL, member_id TEXT NOT NULL, member_name TEXT NOT NULL, role TEXT NOT NULL,
          device_id TEXT NOT NULL, hub_address TEXT NOT NULL, hub_key TEXT NOT NULL, is_host INTEGER NOT NULL, joined_at INTEGER NOT NULL
        )`,
        `CREATE TABLE org_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)`, // 这台设备的策略、上次同步到的成员和设备
        `CREATE TABLE org_tasks (task_id TEXT PRIMARY KEY, data TEXT NOT NULL)`, // 组织任务板（上次同步到的）
        `CREATE TABLE org_local (task_id TEXT PRIMARY KEY, created_by TEXT NOT NULL, status TEXT NOT NULL, at INTEGER NOT NULL)`, // 组织派到这台设备上的任务
        `CREATE TABLE org_sessions (session_id TEXT PRIMARY KEY, task_id TEXT NOT NULL)`, // 这些任务的会话
        `CREATE TABLE org_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL)`, // 等主机上线再发的
        `CREATE TABLE org_incoming (task_id TEXT PRIMARY KEY, data TEXT NOT NULL, at INTEGER NOT NULL)`, // 别人派来、等主人接受的
        `ALTER TABLE org_local ADD COLUMN org_id TEXT;
         ALTER TABLE org_local ADD COLUMN hub_key TEXT;
         ALTER TABLE org_local ADD COLUMN device_id TEXT;
         UPDATE org_local SET (org_id, hub_key, device_id) = (SELECT org_id, hub_key, device_id FROM org_membership);
         CREATE VIEW org_active AS SELECT l.* FROM org_local l JOIN org_membership m USING (org_id, hub_key, device_id)`,
        // 协作成员（成员编号的 JSON 数组）。视图的列在创建时就定了，加了列要重建
        `ALTER TABLE org_local ADD COLUMN participants TEXT NOT NULL DEFAULT '[]';
         DROP VIEW org_active;
         CREATE VIEW org_active AS SELECT l.* FROM org_local l JOIN org_membership m USING (org_id, hub_key, device_id)`,
      ]);

      // 本机发生的事：记下组织任务的会话和状态（策略检查要用）；能力变了重新上报；有新事件就往主机传
      let reportTimer = false;
      off = k.events.subscribe((e) => {
        if (e.type.startsWith('org.')) return;
        indexLocal(e);
        if ((e.type.startsWith('project.') || e.type === 'agent.changed') && connected && !reportTimer) {
          reportTimer = true;
          later(() => {
            reportTimer = false;
            if (link && connected) void report().then((r) => link?.request('report', { report: r })).catch(() => {});
          }, 300);
        }
        schedulePump();
      });

      k.commands.register('org.create', 'org', async (p) => {
        if (membership()) throw new CommandError('already_in_org', '这台设备已经在一个组织里了，先退出才能创建新的');
        if (opts.hub.exists()) throw new CommandError('hub_exists', '数据目录里还留着上一个组织的数据（hub.db），先把它移走');
        const made = opts.hub.create({ orgName: p.name, memberName: p.memberName, device: { publicKey: identity().publicKey, report: await report() } });
        const { port } = await opts.hub.start();
        k.db.prepare('INSERT INTO org_membership (id, org_id, org_name, member_id, member_name, role, device_id, hub_address, hub_key, is_host, joined_at) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)')
          .run(made.orgId, p.name, made.memberId, p.memberName, 'owner', made.deviceId, `127.0.0.1:${port}`, made.hubKey, Date.now());
        // 之前向别的组织发过申请：自己建了组织，那个申请就不要了
        const old = application();
        setApplication(null);
        if (old?.state === 'pending') void applyTo(old, true).catch(() => {});
        connect();
        await waitSynced();
        return { orgId: made.orgId };
      });

      k.commands.register('org.join', 'org', async (p) => {
        if (membership()) throw new CommandError('already_in_org', '这台设备已经在一个组织里了，先退出才能加入别的');
        const address = normalizeHubAddress(p.address);
        if (!address) throw new CommandError('bad_address', '主机地址不对');
        appReport = null; // 重新申请时带上现在的设备能力
        let r: ApplyResult;
        try {
          r = await applyTo({ address, memberName: p.memberName });
          // 上一次的申请被拒绝了，主机这回只是把结果告诉我们：再发一次才是新的申请
          if (r.state === 'rejected') r = await applyTo({ address, memberName: p.memberName });
        } catch (e) {
          throw new CommandError(codeOf(e), messageOf(e));
        }
        if (membership()) throw new CommandError('already_in_org', '这台设备已经在一个组织里了');
        // 这台设备之前已经被批准过（比如申请发出后重装了界面）：直接就在组织里了
        if (r.state === 'joined') {
          enter(r, address);
          await waitSynced();
          changed();
          return { orgId: r.org.id, orgName: r.org.name, state: 'joined' as const };
        }
        if (r.state !== 'pending') throw new CommandError('join_failed', '主机没有收下这次申请，再试一次');
        // 一次只向一个组织申请：之前发给别的组织的撤回
        const old = application();
        if (old?.state === 'pending' && old.orgId !== r.org.id) void applyTo(old, true).catch(() => {});
        setApplication({ orgId: r.org.id, orgName: r.org.name, address, hubKey: r.hubKey, memberName: p.memberName, at: Date.now(), state: 'pending' });
        pollFails = 0;
        changed();
        schedulePoll();
        return { orgId: r.org.id, orgName: r.org.name, state: 'pending' as const };
      });

      k.commands.register('org.cancelJoin', 'org', async () => {
        const a = application();
        if (!a) return {};
        setApplication(null);
        changed();
        // 告诉主机一声，免得那边一直留着这个申请；主机不在线也不要紧，没人批准它就一直不算数
        if (a.state === 'pending') await applyTo(a, true).catch(() => {});
        return {};
      });

      k.commands.register('org.resolveRequest', 'org', async (p) => {
        await ask('request.resolve', { requestId: p.requestId, approve: p.approve, ...(p.asMine ? { asMine: true } : {}) });
        return {};
      });

      k.commands.register('org.leave', 'org', async (p) => {
        const m = membership();
        if (!m) return {};
        if (m.is_host) {
          // 主机退出就是解散：组织的数据在这台电脑上，别的设备之后都连不上
          if (!p.dissolve) throw new CommandError('is_host', '这台电脑是组织的主机。退出等于解散组织：成员、设备、组织任务板和存在这里的会话记录都会删掉，别的设备会连不上。确定的话要明确选择解散');
          link?.close();
          link = null;
          await opts.hub.stop();
          await opts.hub.destroy();
        } else if (link && connected) await link.request('leave', {}).catch(() => {}); // 主机不在线也能退：下次它上线时这台设备已经不认它了
        forget();
        return {};
      });

      k.commands.register('org.setPolicy', 'org', async (p) => {
        if (!membership()) throw new CommandError('no_org', '这台设备还没有加入组织');
        const next = DevicePolicySchema.parse({ ...policy(), ...p });
        setKv('policy', JSON.stringify(next));
        // 主机不在线也先在本机生效（把关的是这台设备自己），连上后同步过去
        if (link && connected) await link.request('policy', { policy: next }).catch(() => {});
        changed();
        return {};
      });

      k.commands.register('org.removeDevice', 'org', async (p) => {
        await ask('device.remove', { deviceId: p.deviceId });
        return {};
      });
      k.commands.register('org.removeMember', 'org', async (p) => {
        await ask('member.remove', { memberId: p.memberId });
        return {};
      });
      k.commands.register('org.setRole', 'org', async (p) => {
        await ask('member.role', { memberId: p.memberId, role: p.role });
        return {};
      });

      // 把任务派给另一台设备。和本机新建任务一样只起标题；在哪里干活同样必须明确选（D9）
      k.commands.register('org.dispatch', 'org', async (p, ctx) => {
        const m = membership();
        if (!m) throw new CommandError('no_org', '这台设备还没有加入组织');
        if (p.projectId && !p.workspaceMode) throw new CommandError('workspace_mode_required', '创建失败：选了项目的任务必须指明在哪里干活——「独立的 worktree」还是「直接在项目目录里」。');
        const target = directory.devices.find((d) => d.id === p.deviceId);
        if (!target) throw new CommandError('not_found', '组织里没有这台设备');
        if (p.deviceId === m.device_id) {
          // 派给本机就是普通的新建任务
          const r = await k.commands.dispatch({ id: `${ctx.commandId}:local`, type: 'task.create', actor: ctx.actor, origin: ctx.origin, payload: { title: p.title, ...(p.agent ? { agent: p.agent } : {}), ...(p.projectId ? { projectId: p.projectId, workspaceMode: p.workspaceMode, ...(p.baseBranch ? { baseBranch: p.baseBranch } : {}) } : {}) } });
          if (!r.ok) throw new CommandError(r.code, r.message);
          return { taskId: (r.data as { taskId: string }).taskId };
        }
        const task: DispatchRequest = { id: newId('task'), title: p.title, ...(p.agent ? { agent: p.agent } : {}), ...(p.projectId ? { projectId: p.projectId, workspaceMode: p.workspaceMode, ...(p.baseBranch ? { baseBranch: p.baseBranch } : {}) } : {}) };
        const now = Date.now();
        const snapshot: Task = { id: task.id, title: p.title, need: '', status: 'backlog', agent: p.agent ?? '', projectId: p.projectId ?? null, workspaceMode: p.projectId ? (p.workspaceMode ?? null) : null, baseBranch: p.baseBranch ?? null, archived: false, number: 0, createdAt: now, updatedAt: now };
        const provisional: OrgTask = { task: snapshot, deviceId: p.deviceId, createdBy: m.member_id, delivery: 'outbox', reason: '', projectName: target.projects.find((x) => x.id === p.projectId)?.name ?? '', workspace: null, waiting: null, participants: [], shelved: null };
        if (link && connected) {
          try {
            saveTask((await link.request('dispatch', { deviceId: p.deviceId, task })).task);
            return { taskId: task.id };
          } catch (e) {
            // 主机明确不接受：照实说。只是没连上的话，和主机不在线一样先记在本机
            if (!['hub_offline', 'timeout'].includes(codeOf(e))) throw new CommandError(codeOf(e), messageOf(e));
          }
        }
        k.db.prepare('INSERT INTO org_outbox (kind, data, at) VALUES (?, ?, ?)').run('dispatch', JSON.stringify({ deviceId: p.deviceId, task }), now);
        saveTask(provisional);
        changed();
        return { taskId: task.id };
      });

      k.commands.register('org.withdraw', 'org', async (p) => {
        // 还没发出去的：从本机拿掉就行
        const rows = k.db.prepare(`SELECT id, data FROM org_outbox WHERE kind = 'dispatch'`).all() as { id: number; data: string }[];
        const queued = rows.find((r) => (JSON.parse(r.data) as { task: DispatchRequest }).task.id === p.taskId);
        if (queued) {
          k.db.prepare('DELETE FROM org_outbox WHERE id = ?').run(queued.id);
          dropTask(p.taskId);
          changed();
          return {};
        }
        await ask('withdraw', { taskId: p.taskId });
        dropTask(p.taskId);
        return {};
      });

      k.commands.register('org.accept', 'org', async (p) => {
        const row = incomingRows().find((r) => r.taskId === p.taskId);
        if (!row) throw new CommandError('not_found', '这个任务已经处理过了，或者被发起人撤回了');
        if (p.accept) {
          const r = await createLocal(row.task, row.from.memberId);
          if (!r.ok) throw new CommandError(r.code, r.message);
          schedulePump();
        } else {
          const notice: HubMethods['delivery'][0] = { taskId: p.taskId, state: 'rejected', reason: p.reason?.trim() || '设备的主人没有接受' };
          const sent = link && connected ? await link.request('delivery', notice).then(() => true, () => false) : false;
          if (!sent) k.db.prepare('INSERT INTO org_outbox (kind, data, at) VALUES (?, ?, ?)').run('delivery', JSON.stringify(notice), Date.now());
        }
        k.db.prepare('DELETE FROM org_incoming WHERE task_id = ?').run(p.taskId);
        k.events.append('org.incomingChanged', {});
        return {};
      });

      // 对别的设备上的任务做一件事：经主机转给那台设备的命令总线，结果原样带回来
      k.commands.register('org.relay', 'org', async (p, ctx) => {
        const m = membership();
        if (!m) throw new CommandError('no_org', '这台设备还没有加入组织');
        const type = p.type;
        if (!isCommandType(type) || !RELAYABLE.includes(type)) throw new CommandError('not_relayable', `这个操作只能在任务所在的那台设备上做：${type}`);
        const id = p.deliveryId ?? ctx.commandId;
        if (p.deviceId === m.device_id) {
          const r = await k.commands.dispatch({ id: `${id}:local`, type, payload: p.payload, actor: ctx.actor, origin: ctx.origin });
          if (!r.ok) throw new CommandError(r.code, r.message);
          return r.data;
        }
        const payload = commandDefs[type].payload.safeParse(p.payload);
        if (!payload.success) throw new CommandError('invalid_payload', payload.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
        // 开始任务要等那台设备把工作区准备好，所以等得久
        const r = await ask('command', { deviceId: p.deviceId, id: `${id}:relay`, type, payload: payload.data }, 30 * 60_000);
        if (!r.ok) throw new CommandError(r.code, r.message);
        return r.data;
      });

      // 加、移除协作成员：经主机转到任务所在的那台设备，由它按自己的策略把关
      k.commands.register('org.addParticipant', 'org', async (p) => {
        saveTask((await ask('participant', { taskId: p.taskId, memberId: p.memberId, on: true })).task);
        return {};
      });
      k.commands.register('org.removeParticipant', 'org', async (p) => {
        saveTask((await ask('participant', { taskId: p.taskId, memberId: p.memberId, on: false })).task);
        return {};
      });

      // 执行设备已经退出组织的单子：归档收起或放回任务板。只改主机上的任务板
      k.commands.register('org.shelve', 'org', async (p) => {
        saveTask((await ask('shelve', { taskId: p.taskId, on: p.on })).task);
        return {};
      });

      k.commands.register('org.watch', 'org', async (p) => {
        if (p.on) watched.add(p.taskId);
        else watched.delete(p.taskId);
        if (link && connected) await link.request('watch', p).catch(() => {});
        return {};
      });

      k.queries.register('org.state', () => state());
      k.queries.register('org.tasks', () => cachedTasks());
      k.queries.register('org.pending', () => pending);
      k.queries.register('org.incoming', () => incomingRows().map((r): Incoming => ({
        taskId: r.taskId, title: r.task.title, projectId: r.task.projectId ?? null, projectName: r.projectName, agent: r.task.agent ?? '',
        workspaceMode: r.task.workspaceMode ?? null, baseBranch: r.task.baseBranch ?? null, from: r.from, at: r.at,
      })));
      k.queries.register('org.requests', () => requests);
      k.queries.register('org.audit', async (p) => {
        if (!link || !connected) throw new Error('现在连不上组织的主机，看不了审计记录');
        return link.request('audit', { limit: p.limit ?? 200 });
      });
      k.queries.register('org.discover', (p) => opts.net.discover(!!p.deep));
      k.queries.register('org.remoteQuery', async (p) => {
        const m = membership();
        if (!m) throw new Error('这台设备还没有加入组织');
        if (!isQueryType(p.type)) throw new Error(`没有这种查询：${p.type}`);
        if (p.deviceId === m.device_id) {
          const r = await k.queries.run(p.type, p.params);
          if (!r.ok) throw new Error(r.message);
          return r.data;
        }
        if (!link || !connected) throw new Error('现在连不上组织的主机，看不了别的设备上的内容');
        return (await link.request('query', { deviceId: p.deviceId, type: p.type, params: p.params }, 60_000)).data;
      });
    },

    async start() {
      const saved = kv('directory');
      if (saved) directory = JSON.parse(saved) as Directory;
      agents = (await query<AgentInfo[]>('agent.list', {})) ?? [];
      const m = membership();
      if (!m) {
        // 上次发的加入申请还没有结果：接着问
        if (application()?.state === 'pending') schedulePoll();
        return;
      }
      if (m.is_host) {
        // 这台设备是主机：先把 Hub 起来，再像别的设备一样连它
        if (!opts.hub.exists()) return void console.error('[org] 这台设备是组织的主机，但数据目录里找不到组织的数据（hub.db）');
        const { port } = await opts.hub.start();
        k.db.prepare('UPDATE org_membership SET hub_address = ? WHERE id = 1').run(`127.0.0.1:${port}`);
      }
      connect();
    },

    async stop() {
      stopped = true;
      off?.();
      for (const t of timers) clearTimeout(t);
      timers.clear();
      link?.close();
      link = null;
      await opts.hub.stop();
    },
  };
}
