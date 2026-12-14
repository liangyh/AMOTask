import { create } from 'zustand';
import type { AgentInfo, DeviceInfo, EventEnvelope, EventType, Item, ModelOption, PrepStep, Project, QueryResult, Session, Task, Workspace } from '@amotask/protocol';
import { host } from './host';

// 界面的状态 = 查询得到的快照 + 之后收到的事件归并进去。
// 界面自己不改状态：点了什么就发命令，等事件回来再变。

export type TaskTab = 'chat' | 'changes' | 'terminal' | 'info';
export type View = { name: 'board' } | { name: 'task'; taskId: string; tab?: TaskTab } | { name: 'archived' } | { name: 'settings' } | { name: 'inbox' };
export type Pending = QueryResult<'session.pending'>[number];
export interface Stats { files: number; additions: number; deletions: number }

// v 是「这份数据反映到了哪个事件序号」。查询结果晚到时，不会盖掉比它新的事件。
interface Versioned<T> { value: T; v: number }

interface State {
  connected: boolean;
  loaded: boolean;
  error: string | null;
  view: View;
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
  pending: Pending[]; // 所有还在等人处理的审批和提问
  stats: Record<string, Stats>; // 待审阅任务的改动统计，卡片上显示
  query: string; // 搜索框里的字
  projectFilter: string; // 看板只看哪个项目，空是全部
  sessions: Record<string, Session[]>; // 按任务
  items: Record<string, Record<string, Versioned<Item>>>; // 按会话
  open(view: View): void;
  setNewTaskOpen(open: boolean): void;
  setProjectSettings(projectId: string | null): void;
  setQuery(q: string): void;
  setProjectFilter(id: string): void;
  loadTask(taskId: string): Promise<void>;
  loadArchived(): Promise<void>;
  loadDraft(taskId: string): Promise<void>; // 取回 agent 之前起草的提交信息（刷新页面后）
  loadModels(agent: string): Promise<void>;
}

const is = <T extends EventType>(e: EventEnvelope, type: T): e is EventEnvelope<T> => e.type === type;

// 模型列表正在取的 agent：同一个 agent 只取一次（Host 那边第一次要启动 agent 去问，要一两秒）
const loadingModels = new Set<string>();

export const useStore = create<State>((set, get) => ({
  loadModels: async (agent) => {
    if (get().models[agent] || loadingModels.has(agent)) return;
    loadingModels.add(agent);
    try {
      const r = await (await host()).query('agent.models', { agent });
      set((s) => ({ models: { ...s.models, [agent]: r.data } }));
    } catch {
      // 取不到（Host 是旧版本）就不显示模型下拉
    } finally {
      loadingModels.delete(agent);
    }
  },
  connected: false,
  loaded: false,
  error: null,
  view: { name: 'board' },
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
  stats: {},
  query: '',
  projectFilter: '',
  sessions: {},
  items: {},

  open: (view) => {
    set({ view });
    if (view.name === 'task') void get().loadTask(view.taskId);
  },
  setNewTaskOpen: (newTaskOpen) => set({ newTaskOpen }),
  setProjectSettings: (projectSettings) => set({ projectSettings }),
  // 搜索结果显示在看板上
  setQuery: (query) => set((s) => ({ query, ...(query && s.view.name !== 'board' ? { view: { name: 'board' as const } } : {}) })),
  setProjectFilter: (projectFilter) => set({ projectFilter, view: { name: 'board' } }),

  async loadArchived() {
    const r = await (await host()).query('task.list', { includeArchived: true });
    set({ archived: Object.fromEntries(r.data.filter((t) => t.archived).map((t) => [t.id, t])) });
  },

  async loadDraft(taskId) {
    const r = await (await host()).query('run.draft', { taskId }).catch(() => null);
    const message = r?.data?.message;
    // 这期间收到了新起草的，就用新的
    if (message) set((s) => (s.drafts[taskId] ? {} : { drafts: { ...s.drafts, [taskId]: message } }));
  },

  // 打开任务页时取一次会话和内容，之后靠事件更新
  async loadTask(taskId) {
    const h = await host();
    const sessions = (await h.query('session.byTask', { taskId })).data;
    set((s) => ({ sessions: { ...s.sessions, [taskId]: sessions } }));
    for (const sess of sessions) {
      const r = await h.query('session.items', { sessionId: sess.id });
      set((s) => {
        const merged = { ...s.items[sess.id] };
        for (const item of r.data) if (!merged[item.id] || merged[item.id]!.v <= r.seq) merged[item.id] = { value: item, v: r.seq };
        return { items: { ...s.items, [sess.id]: merged } };
      });
    }
  },
}));

const withSession = (s: State, taskId: string, sessionId: string, change: (x: Session) => Session) => {
  const list = s.sessions[taskId];
  return list ? { sessions: { ...s.sessions, [taskId]: list.map((x) => (x.id === sessionId ? change(x) : x)) } } : {};
};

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
async function loadExtras() {
  const h = await host();
  const pending = await h.query('session.pending', {}).then((r) => r.data, () => null);
  if (pending) useStore.setState({ pending });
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
  if (REFETCH.test(e.type)) scheduleRefetch();
  useStore.setState((s) => {
    if (is(e, 'task.created')) return { tasks: { ...s.tasks, [e.payload.task.id]: e.payload.task } };
    if (is(e, 'task.updated')) {
      // 标题或需求改了；状态以仓库里已有的为准（状态变化走 task.statusChanged）
      const t = s.tasks[e.payload.task.id];
      return { tasks: { ...s.tasks, [e.payload.task.id]: { ...e.payload.task, status: t?.status ?? e.payload.task.status } } };
    }
    if (is(e, 'task.archived')) {
      // 归档了的任务从看板上拿掉，挪到归档那一份里；正开着它的话回到看板
      const { [e.payload.taskId]: gone, ...tasks } = s.tasks;
      return {
        tasks,
        ...(gone ? { archived: { ...s.archived, [gone.id]: { ...gone, archived: true, updatedAt: e.at } } } : {}),
        ...(s.view.name === 'task' && s.view.taskId === e.payload.taskId ? { view: { name: 'board' as const } } : {}),
      };
    }
    if (is(e, 'task.deleted')) {
      // 彻底删除了：两份里都拿掉；正开着它的话回到看板
      const { [e.payload.taskId]: _a, ...archived } = s.archived;
      const { [e.payload.taskId]: _t, ...tasks } = s.tasks;
      return { archived, tasks, ...(s.view.name === 'task' && s.view.taskId === e.payload.taskId ? { view: { name: 'board' as const } } : {}) };
    }
    if (is(e, 'session.purged')) {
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
      return t ? { tasks: { ...s.tasks, [t.id]: { ...t, status: e.payload.to, updatedAt: e.at } } } : {};
    }
    if (is(e, 'project.added')) return { projects: { ...s.projects, [e.payload.project.id]: e.payload.project } };
    if (is(e, 'project.updated')) return { projects: { ...s.projects, [e.payload.project.id]: e.payload.project } };
    if (is(e, 'workspace.progress')) return { prep: { ...s.prep, [e.payload.taskId]: e.payload.steps } };
    if (is(e, 'project.removed')) {
      const { [e.payload.projectId]: _gone, ...rest } = s.projects;
      return { projects: rest };
    }
    if (is(e, 'session.started')) {
      const { session } = e.payload;
      const list = s.sessions[session.taskId] ?? [];
      return list.some((x) => x.id === session.id) ? {} : { sessions: { ...s.sessions, [session.taskId]: [...list, session] } };
    }
    if (is(e, 'session.updated')) return withSession(s, e.payload.session.taskId, e.payload.session.id, () => e.payload.session);
    if (is(e, 'session.statusChanged')) return withSession(s, e.payload.taskId, e.payload.sessionId, (x) => ({ ...x, status: e.payload.status }));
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
    const [projects, agents, device, workspaces] = await Promise.all([
      h.query('project.list', {}),
      h.query('agent.list', {}),
      h.query('device.info', {}).then((r) => r.data, () => null),
      h.query('workspace.list', {}).then((r) => r.data, () => []),
    ]);
    useStore.setState({
      tasks: Object.fromEntries(tasks.data.map((t) => [t.id, t])),
      projects: Object.fromEntries(projects.data.map((p) => [p.id, p])),
      agents: agents.data,
      device,
      workspaces: Object.fromEntries(workspaces.map((w) => [w.taskId, w])),
      loaded: true,
      error: null,
    });
    h.subscribe(tasks.seq, apply, (connected) => useStore.setState({ connected }));
    void loadExtras();
  } catch (e) {
    useStore.setState({ error: e instanceof Error ? e.message : String(e) });
  }
}

export const sortItems = (map: Record<string, Versioned<Item>> | undefined): Item[] =>
  Object.values(map ?? {})
    .map((x) => x.value)
    .sort((a, b) => a.seq - b.seq);

// 一个任务，不管它在看板上还是已经归档
export const useTask = (taskId: string): Task | undefined => useStore((s) => s.tasks[taskId] ?? s.archived[taskId]);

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
