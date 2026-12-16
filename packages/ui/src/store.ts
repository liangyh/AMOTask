import { useMemo } from 'react';
import { create } from 'zustand';
import { RemoteClient, type AgentInfo, type DeviceInfo, type EventEnvelope, type EventType, type Incoming, type Item, type JoinApplication, type ModelOption, type OrgDevice, type OrgState, type OrgTask, type PrepStep, type Project, type QueryResult, type Session, type Task, type TaskHost, type Workspace } from '@amotask/protocol';
import { host } from './host';
import { t } from './i18n';
import { remember } from './prefs';
import { afterLeavingOrg, entriesFor, remoteDeviceOf, roleOf, type Area, type Scope, type TaskRole, type View } from './workbench';
import { SessionLoads, unsent } from './conversation';
export { neverStarted, remoteDeviceOf, type TaskTab, type OrgTab, type View } from './workbench';

// 界面的状态 = 查询得到的快照 + 之后收到的事件归并进去。
// 界面自己不改状态：点了什么就发命令，等事件回来再变。

// 等人处理的审批或提问。deviceId 有值的是别的设备上的
export type Pending = QueryResult<'session.pending'>[number] & { deviceId?: string };
export interface Stats { files: number; additions: number; deletions: number }

// v 是「这份数据反映到了哪个事件序号」。查询结果晚到时，不会盖掉比它新的事件。
interface Versioned<T> { value: T; v: number }

interface State {
  connected: boolean;
  loaded: boolean;
  error: string | null;
  view: View;
  area: Area | 'inbox';
  scope: Scope;
  layout: 'list' | 'board';
  searchOpen: boolean;
  goArea(area: State['area']): void;
  setScope(scope: Scope): void;
  setLayout(layout: State['layout']): void;
  search(): void;
  newTaskOpen: boolean;
  projectSettings: string | null; // 打开着哪个项目的设置
  prep: Record<string, PrepStep[]>; // 准备工作区的进度，按任务（收到 workspace.progress 才有）
  conflicts: Record<string, string[]>; // 上次合并时冲突的文件，按任务；收尾成功后清掉
  tasks: Record<string, Task>; // 看板上的任务
  archived: Record<string, Task>; // 归档了的任务：打开「已归档」时才去取
  projects: Record<string, Project>;
  agents: AgentInfo[];
  models: Record<string, ModelOption[]>; // 每个 agent 现在能选的模型，第一次要用时向 Host 取
  device: DeviceInfo | null;
  workspaces: Record<string, Workspace>; // 按任务
  drafts: Record<string, string>; // agent 起草的提交信息，按任务
  pending: Pending[]; // 所有还在等人处理的审批和提问：本机的，加上别的设备上轮到我答的
  // 组织（M3）。没加入时 org.org 是 null；Host 是旧版本、不认识组织时 org 是 null
  org: OrgState | null;
  orgTasks: Record<string, OrgTask>; // 组织任务板：组织里各台设备上的组织任务（包括派到本机的）
  incoming: Incoming[]; // 别人派到这台设备、等我点接受的
  requests: JoinApplication[]; // 等批准的加入申请（组织里的成员都看得到，所有者和管理员能批）
  orgDialog: 'new' | 'join' | null; // 开着「创建组织」还是「加入组织」
  deviceFilter: string; // 看板只看哪台设备上的任务：空是全部，'local' 是本机
  stats: Record<string, Stats>; // 待审阅任务的改动统计，卡片上显示
  query: string; // 搜索框里的字
  projectFilter: string; // 看板只看哪个项目，空是全部
  sessions: Record<string, Session[]>; // 按任务
  items: Record<string, Record<string, Versioned<Item>>>; // 按会话
  open(view: View): void;
  setNewTaskOpen(open: boolean): void;
  setProjectSettings(projectId: string | null): void;
  setQuery(q: string): void;
  closeSearch(): void;
  setProjectFilter(id: string): void;
  setDeviceFilter(id: string): void;
  setOrgDialog(d: 'new' | 'join' | null): void;
  loadTask(taskId: string, live: () => boolean): Promise<void>;
  loadArchived(): Promise<void>;
  loadDraft(taskId: string): Promise<void>; // 取回 agent 之前起草的提交信息（刷新页面后）
  loadModels(agent: string, deviceId?: string | null): Promise<void>; // deviceId：别的设备上的 agent
}

// 模型列表按「哪台设备上的哪个 agent」记
export const modelsKey = (agent: string, deviceId?: string | null) => (deviceId ? `${deviceId}:${agent}` : agent);

const is = <T extends EventType>(e: EventEnvelope, type: T): e is EventEnvelope<T> => e.type === type;

// 模型列表正在取的 agent：同一个 agent 只取一次（Host 那边第一次要启动 agent 去问，要一两秒）
const loadingModels = new Set<string>();
const sessionLoads = new SessionLoads();

function forgetConversation(taskId: string) {
  sessionLoads.invalidate(taskId);
  unsent.clear(taskId);
}

export const useStore = create<State>((set, get) => ({
  loadModels: async (agent, deviceId) => {
    const key = modelsKey(agent, deviceId);
    if (get().models[key] || loadingModels.has(key)) return;
    loadingModels.add(key);
    try {
      const h = await host();
      const r = await (deviceId ? new RemoteClient(h, deviceId) : h).query('agent.models', { agent });
      set((s) => ({ models: { ...s.models, [key]: r.data } }));
    } catch {
      // 取不到（Host 是旧版本、那台设备不在线）就不显示模型下拉
    } finally {
      loadingModels.delete(key);
    }
  },
  connected: false,
  loaded: false,
  error: null,
  view: { name: 'board' },
  area: 'personal',
  scope: 'mine',
  layout: remember.get('boardView') === 'board' ? 'board' : 'list',
  searchOpen: false,
  newTaskOpen: false,
  projectSettings: null,
  prep: {},
  conflicts: {},
  tasks: {},
  archived: {},
  projects: {},
  agents: [],
  models: {},
  device: null,
  workspaces: {},
  drafts: {},
  pending: [],
  org: null,
  orgTasks: {},
  incoming: [],
  requests: [],
  orgDialog: null,
  deviceFilter: '',
  stats: {},
  query: '',
  projectFilter: '',
  sessions: {},
  items: {},

  open: (view) => set({ view }),
  goArea: (area) => set({ area, view: { name: 'board' }, projectFilter: '', deviceFilter: '', query: '', searchOpen: false, scope: 'mine' }),
  setScope: (scope) => set({ scope, view: { name: 'board' } }),
  setLayout: (layout) => {
    remember.set('boardView', layout);
    set({ layout, view: { name: 'board' } });
  },
  setDeviceFilter: (deviceFilter) => set({ deviceFilter, view: { name: 'board' } }),
  setOrgDialog: (orgDialog) => set({ orgDialog }),
  setNewTaskOpen: (newTaskOpen) => set({ newTaskOpen }),
  setProjectSettings: (projectSettings) => set({ projectSettings }),
  // 搜索跨个人与组织，清空后回到原来的任务范围。
  search: () => set({ searchOpen: true, view: { name: 'board' } }),
  setQuery: (query) => set({ query, searchOpen: true, view: { name: 'board' } }),
  closeSearch: () => set({ query: '', searchOpen: false, view: { name: 'board' } }),
  setProjectFilter: (projectFilter) => set({ projectFilter, deviceFilter: '', query: '', searchOpen: false, view: { name: 'board' } }),

  async loadArchived() {
    const r = await (await host()).query('task.list', { includeArchived: true });
    set({ archived: Object.fromEntries(r.data.filter((t) => t.archived).map((t) => [t.id, t])) });
  },

  async loadDraft(taskId) {
    const r = await (await hostFor(taskId)).query('run.draft', { taskId }).catch(() => null);
    const message = r?.data?.message;
    // 这期间收到了新起草的，就用新的
    if (message) set((s) => (s.drafts[taskId] ? {} : { drafts: { ...s.drafts, [taskId]: message } }));
  },

  // 打开任务页时取一次会话和内容，之后靠事件更新
  async loadTask(taskId, live) {
    const read = sessionLoads.begin(taskId);
    try {
      const h = await hostFor(taskId);
      const snapshot = await h.query('session.byTask', { taskId });
      if (!live() || !read.current()) return;
      const sessions = read.merge(snapshot);
      const s = get();
      const task = s.tasks[taskId] ?? s.orgTasks[taskId]?.task;
      if (task) unsent.sync(taskId, task.status, sessions.at(-1)?.id);
      set((s) => ({ sessions: { ...s.sessions, [taskId]: sessions } }));
      for (const sess of sessions) {
        const r = await h.query('session.items', { sessionId: sess.id });
        if (!live() || !read.current()) return;
        set((s) => {
          const merged = { ...s.items[sess.id] };
          for (const item of r.data) if (!merged[item.id] || merged[item.id]!.v <= r.seq) merged[item.id] = { value: item, v: r.seq };
          return { items: { ...s.items, [sess.id]: merged } };
        });
      }
    } finally {
      read.finish();
    }
  },
}));

// 等人处理的事和待审阅任务的改动统计不随事件一条条推过来，相关的事件来了就重新取一次（合并成一次）
let refetch: ReturnType<typeof setTimeout> | null = null;
const REFETCH = /^(approval|question)\.|^session\.(itemUpdated|statusChanged|turnCompleted)$|^task\.statusChanged$|^workspace\./;
function scheduleRefetch() {
  if (refetch) return;
  refetch = setTimeout(() => {
    refetch = null;
    void loadExtras();
  }, 150);
}
async function readInbox(h: Awaited<ReturnType<typeof host>>) {
  const [mine, remote, incoming, requests] = await Promise.all([
    h.query('session.pending', {}).then((r) => r.data, () => null),
    h.query('org.pending', {}).then((r) => r.data, () => []),
    h.query('org.incoming', {}).then((r) => r.data, () => []),
    h.query('org.requests', {}).then((r) => r.data, () => []),
  ]);
  return mine ? { pending: [...mine, ...remote], incoming, requests } : null;
}
async function loadExtras() {
  const h = await host();
  const inbox = await readInbox(h);
  if (inbox) useStore.setState(inbox);
  await loadStats(h);
}
async function loadStats(h: Awaited<ReturnType<typeof host>>) {
  const review = Object.values(useStore.getState().tasks).filter((t) => t.status === 'in_review');
  const stats: Record<string, Stats> = {};
  await Promise.all(
    review.map(async (t) => {
      const c = await h.query('workspace.changes', { taskId: t.id }).then((r) => r.data, () => null);
      if (c && c.files.length) stats[t.id] = { files: c.files.length, additions: c.additions, deletions: c.deletions };
    }),
  );
  useStore.setState({ stats });
}

function apply(e: EventEnvelope) {
  // 别的设备上的任务发生的事：就是那台设备上的原始事件，照样归并。任务本身的变化走 org.taskChanged，这里不管
  if (is(e, 'org.remoteEvent')) {
    const inner = e.payload.event;
    if (/^(task|project|org|terminal)\./.test(inner.type)) return;
    return apply({ seq: e.seq, type: inner.type as EventType, payload: inner.payload as never, at: inner.at, commandId: null });
  }
  if (REFETCH.test(e.type) || e.type === 'org.pendingChanged' || e.type === 'org.incomingChanged' || e.type === 'org.requestsChanged') scheduleRefetch();
  useStore.setState((s) => {
    if (is(e, 'org.changed')) {
      // 不在组织里了：组织任务板清掉
      const { state } = e.payload;
      if (!state.org) {
        for (const id of Object.keys(s.orgTasks)) if (remoteDeviceOf(s, id)) forgetConversation(id);
        const remoteOpen = s.view.name === 'task' && !s.tasks[s.view.taskId] && !s.archived[s.view.taskId];
        return {
          org: state, orgTasks: {}, incoming: [], requests: [], pending: s.pending.filter((p) => !p.deviceId),
          ...afterLeavingOrg(s.area, s.projectFilter, !!s.projects[s.projectFilter]),
          ...(remoteOpen ? { view: { name: 'board' as const } } : {}),
        };
      }
      // 哪台设备上 agent 的情况变了（比如那边登录了），它的模型列表下次用时重新取
      const before = new Map((s.org?.devices ?? []).map((d) => [d.id, JSON.stringify(d.agents)]));
      const changed = state.devices.filter((d) => before.has(d.id) && before.get(d.id) !== JSON.stringify(d.agents)).map((d) => `${d.id}:`);
      return { org: state, ...(changed.length ? { models: Object.fromEntries(Object.entries(s.models).filter(([k]) => !changed.some((p) => k.startsWith(p)))) } : {}) };
    }
    if (is(e, 'org.taskChanged')) {
      const { task } = e.payload.task;
      if (!s.tasks[task.id] && !s.archived[task.id]) {
        if (task.archived) unsent.clear(task.id);
        else unsent.sync(task.id, task.status);
      }
      return { orgTasks: { ...s.orgTasks, [task.id]: e.payload.task } };
    }
    if (is(e, 'org.taskRemoved')) {
      const { [e.payload.taskId]: gone, ...orgTasks } = s.orgTasks;
      if (remoteDeviceOf(s, e.payload.taskId)) forgetConversation(e.payload.taskId);
      // 正开着的是这个（别的设备上的）任务，回到看板
      const viewing = s.view.name === 'task' && s.view.taskId === e.payload.taskId && !s.tasks[e.payload.taskId] && !s.archived[e.payload.taskId];
      return { orgTasks, ...(gone && viewing ? { view: { name: 'board' as const } } : {}) };
    }
    if (is(e, 'task.created')) return { tasks: { ...s.tasks, [e.payload.task.id]: e.payload.task } };
    if (is(e, 'task.updated')) {
      // 标题或需求改了；状态以仓库里已有的为准（状态变化走 task.statusChanged）
      const t = s.tasks[e.payload.task.id];
      return { tasks: { ...s.tasks, [e.payload.task.id]: { ...e.payload.task, status: t?.status ?? e.payload.task.status } } };
    }
    if (is(e, 'task.archived')) {
      unsent.clear(e.payload.taskId);
      // 归档了的任务从看板上拿掉，挪到归档那一份里；正开着它的话回到看板
      const { [e.payload.taskId]: gone, ...tasks } = s.tasks;
      return {
        tasks,
        ...(gone ? { archived: { ...s.archived, [gone.id]: { ...gone, archived: true, updatedAt: e.at } } } : {}),
        ...(s.view.name === 'task' && s.view.taskId === e.payload.taskId ? { view: { name: 'board' as const } } : {}),
      };
    }
    if (is(e, 'task.deleted')) {
      forgetConversation(e.payload.taskId);
      // 彻底删除了：两份里都拿掉；正开着它的话回到看板
      const { [e.payload.taskId]: _a, ...archived } = s.archived;
      const { [e.payload.taskId]: _t, ...tasks } = s.tasks;
      return { archived, tasks, ...(s.view.name === 'task' && s.view.taskId === e.payload.taskId ? { view: { name: 'board' as const } } : {}) };
    }
    if (is(e, 'session.purged')) {
      forgetConversation(e.payload.taskId);
      const gone = s.sessions[e.payload.taskId] ?? [];
      const { [e.payload.taskId]: _s, ...sessions } = s.sessions;
      const items = Object.fromEntries(Object.entries(s.items).filter(([sid]) => !gone.some((x) => x.id === sid)));
      return { sessions, items };
    }
    if (is(e, 'workspace.forgotten')) {
      const { [e.payload.taskId]: _w, ...workspaces } = s.workspaces;
      return { workspaces };
    }
    if (is(e, 'task.unarchived')) {
      const { [e.payload.task.id]: _back, ...archived } = s.archived;
      return { archived, tasks: { ...s.tasks, [e.payload.task.id]: e.payload.task } };
    }
    if (is(e, 'run.commitDrafted')) return { drafts: { ...s.drafts, [e.payload.taskId]: e.payload.message } };
    if (is(e, 'workspace.ready') || is(e, 'workspace.finished')) {
      const { [e.payload.workspace.taskId]: _resolved, ...conflicts } = s.conflicts;
      return { workspaces: { ...s.workspaces, [e.payload.workspace.taskId]: e.payload.workspace }, conflicts };
    }
    if (is(e, 'workspace.finishFailed') && e.payload.conflicts?.length) return { conflicts: { ...s.conflicts, [e.payload.taskId]: e.payload.conflicts } };
    if (is(e, 'task.statusChanged')) {
      const t = s.tasks[e.payload.taskId];
      unsent.sync(e.payload.taskId, e.payload.to);
      return t ? { tasks: { ...s.tasks, [t.id]: { ...t, status: e.payload.to, updatedAt: e.at } } } : {};
    }
    // agent 的情况变了（比如启动之后才登录）：换上新的，本机的模型列表下次用时重新取
    if (is(e, 'agent.changed')) return { agents: e.payload.agents, models: Object.fromEntries(Object.entries(s.models).filter(([k]) => k.includes(':'))) };
    if (is(e, 'project.added')) return { projects: { ...s.projects, [e.payload.project.id]: e.payload.project } };
    if (is(e, 'project.updated')) return { projects: { ...s.projects, [e.payload.project.id]: e.payload.project } };
    if (is(e, 'workspace.progress')) return { prep: { ...s.prep, [e.payload.taskId]: e.payload.steps } };
    if (is(e, 'project.removed')) {
      const { [e.payload.projectId]: _gone, ...rest } = s.projects;
      return { projects: rest };
    }
    if (is(e, 'session.started') || is(e, 'session.updated') || is(e, 'session.statusChanged')) {
      const sessions = sessionLoads.receive(s.sessions, e);
      if (is(e, 'session.started') && sessions !== s.sessions) unsent.retain(e.payload.session.taskId, e.payload.session.id);
      return { sessions };
    }
    if (is(e, 'session.itemAppended') || is(e, 'session.itemUpdated')) {
      const { item } = e.payload;
      return { items: { ...s.items, [item.sessionId]: { ...s.items[item.sessionId], [item.id]: { value: item, v: e.seq } } } };
    }
    return {};
  });
}

// 启动：先取快照，再从最早那次查询的序号开始订阅。事件的归并是幂等的，重复收到不会出错。
export async function start(): Promise<void> {
  try {
    const h = await host();
    const tasks = await h.query('task.list', {});
    // 本机信息和工作区列表是后来加的查询。Host 是独立进程，可能比界面旧（界面更新了、Host 还没重启），这两样取不到时界面照样能用。
    const [projects, agents, device, workspaces, org, orgTasks, inbox] = await Promise.all([
      h.query('project.list', {}),
      h.query('agent.list', {}),
      h.query('device.info', {}).then((r) => r.data, () => null),
      h.query('workspace.list', {}).then((r) => r.data, () => []),
      // 组织是后来加的：Host 是旧版本时取不到，界面就当没有组织这回事
      h.query('org.state', {}).then((r) => r.data, () => null),
      h.query('org.tasks', {}).then((r) => r.data, () => []),
      // 自动预览按列表顺序选第一项，首次渲染前先确定哪些任务在等人处理。
      readInbox(h),
    ]);
    useStore.setState({
      tasks: Object.fromEntries(tasks.data.map((t) => [t.id, t])),
      projects: Object.fromEntries(projects.data.map((p) => [p.id, p])),
      agents: agents.data,
      device,
      workspaces: Object.fromEntries(workspaces.map((w) => [w.taskId, w])),
      org,
      orgTasks: Object.fromEntries(orgTasks.map((x) => [x.task.id, x])),
      ...inbox,
      loaded: true,
      error: null,
    });
    h.subscribe(tasks.seq, apply, (connected) => useStore.setState({ connected }));
    void loadStats(h);
  } catch (e) {
    useStore.setState({ error: e instanceof Error ? e.message : String(e) });
  }
}

export const sortItems = (map: Record<string, Versioned<Item>> | undefined): Item[] =>
  Object.values(map ?? {})
    .map((x) => x.value)
    .sort((a, b) => a.seq - b.seq);

// ---------- 别的设备上的任务 ----------
// 对一个任务发命令、做查询该找谁：本机的任务直接找 Host；别的设备上的经主机转过去
export async function hostFor(taskId: string): Promise<TaskHost> {
  const h = await host();
  const deviceId = remoteDeviceOf(useStore.getState(), taskId);
  return deviceId ? new RemoteClient(h, deviceId) : h;
}
export function useEntries() {
  const tasks = useStore((s) => s.tasks);
  const org = useStore((s) => s.org);
  const orgTasks = useStore((s) => s.orgTasks);
  const pending = useStore((s) => s.pending);
  const incoming = useStore((s) => s.incoming);
  const workspaces = useStore((s) => s.workspaces);
  return useMemo(() => entriesFor({ tasks, org, orgTasks, pending, incoming, workspaces }), [tasks, org, orgTasks, pending, incoming, workspaces]);
}
type Done = { ok: true } | { ok: false; message: string };
// 重试一个没开始成的任务：用上次写的需求再开始一次
export async function retryTask(task: Task): Promise<Done> {
  return (await hostFor(task.id)).command('run.start', { taskId: task.id, prompt: task.need.trim() || task.title });
}
// 接着做一个做到一半断了的任务：在它最后那个会话里说一句「接着做」，会话会重新接上 agent。
// 连会话都没有的（agent 没启动起来）当成没开始成的，重试
export async function resumeTask(task: Task): Promise<Done> {
  const h = await hostFor(task.id);
  const session = (await h.query('session.byTask', { taskId: task.id })).data.at(-1);
  if (!session) return retryTask(task);
  return h.command('session.send', { sessionId: session.id, text: t('task.resumeText') });
}
// 别的设备上的任务在组织任务板上的那一条；本机的任务是 null
export const useRemote = (taskId: string): OrgTask | null => useStore((s) => (remoteDeviceOf(s, taskId) ? s.orgTasks[taskId]! : null));
export const useDevice = (deviceId: string | null | undefined): OrgDevice | undefined => useStore((s) => (deviceId ? s.org?.devices.find((d) => d.id === deviceId) : undefined));
// 一台设备怎么称呼：主人的名字在前，设备名在后（机器名往往是一串认不出来的编号，主人是谁才好认）。
// 自己的设备写「我」；同一个人只有一台设备、又不需要区分时，short 只给主人的名字
export function deviceLabel(org: OrgState | null | undefined, d: Pick<OrgDevice, 'id' | 'memberId' | 'name'> | undefined, short = false): string {
  if (!d) return '—';
  const owner = d.memberId === org?.me?.memberId ? t('org.me') : (org?.members.find((m) => m.id === d.memberId)?.name ?? '');
  if (!owner) return d.name;
  return short && (org?.devices.filter((x) => x.memberId === d.memberId).length ?? 0) <= 1 ? owner : `${owner} · ${d.name}`;
}
// 给了设备编号、组织里却找不到：那台设备已经退出或被移出了
export const useDeviceLabel = (deviceId: string | null | undefined, short = false): string => useStore((s) => {
  const d = deviceId ? s.org?.devices.find((x) => x.id === deviceId) : undefined;
  return deviceId && !d && s.org?.devices.length ? t('org.deviceGone') : deviceLabel(s.org, d, short);
});
// 别的设备上我能派任务的项目：主人自己的另一台设备是全部，别人的设备按它的派发策略开放了哪些
export function dispatchableProjects(org: OrgState | null | undefined, d: OrgDevice): OrgDevice['projects'] {
  return d.memberId === org?.me?.memberId || d.policy.projects === 'all' ? d.projects : d.projects.filter((p) => (d.policy.projects as string[]).includes(p.id));
}
// 组织里别的设备，和它们各自的项目（按主人和设备分组显示用）
export function remoteProjectGroups(org: OrgState | null | undefined): { device: OrgDevice; label: string; projects: OrgDevice['projects'] }[] {
  if (!org?.org) return [];
  return org.devices.filter((d) => d.id !== org.me?.deviceId).map((d) => ({ device: d, label: deviceLabel(org, d), projects: dispatchableProjects(org, d) })).filter((g) => g.projects.length > 0);
}
// 任务所在的设备上有哪些 agent：本机的任务就是本机的
export function useAgentsFor(taskId: string): AgentInfo[] {
  const local = useStore((s) => s.agents);
  const remote = useDevice(useRemote(taskId)?.deviceId);
  return remote?.agents ?? local;
}
// 我对这个任务能做什么：本机的都能；别的设备上的，发起人和那台设备的主人都能，协作成员能对话、答审批、换 agent，其余的人只能看
export function useTaskRole(taskId: string): TaskRole {
  const remote = useRemote(taskId);
  return useStore((s) => (remote ? roleOf(s.org, remote) : 'full'));
}

// 一个任务，不管它在看板上、已经归档，还是在别的设备上
export const useTask = (taskId: string): Task | undefined => useStore((s) => s.tasks[taskId] ?? s.archived[taskId] ?? (remoteDeviceOf(s, taskId) ? s.orgTasks[taskId]!.task : undefined));

// 显示路径时把家目录缩成 ~。只用在显示上：打开目录、跑命令还是用完整路径
export function tilde(p: string, home?: string | null): string {
  const h = home?.replace(/[\\/]+$/, '');
  if (!h) return p;
  const win = h.includes('\\');
  // Windows 的路径不分大小写
  if (!(win ? p.toLowerCase().startsWith(h.toLowerCase()) : p.startsWith(h))) return p;
  const rest = p.slice(h.length);
  return rest === '' ? '~' : rest[0] === '/' || rest[0] === '\\' ? `~${rest}` : p;
}
export function useTilde(): (p: string) => string {
  const home = useStore((s) => s.device?.home);
  return (p) => tilde(p, home);
}

// agent 报上来的模型 id 换成好读的名字：claude-opus-5-5 → Opus 5.5；认不出来的原样显示
export function prettyModel(id: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[.*\])?$/.exec(id);
  return m ? `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : id;
}
