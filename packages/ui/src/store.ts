import { create } from 'zustand';
import type { EventEnvelope, EventType, Item, Session, Task } from '@amotask/protocol';
import { host } from './host';

// 界面的状态 = 查询得到的快照 + 之后收到的事件归并进去。
// 界面自己不改状态：点了什么就发命令，等事件回来再变。

type View = { name: 'board' } | { name: 'task'; taskId: string };

// v 是「这份数据反映到了哪个事件序号」。查询结果晚到时，不会盖掉比它新的事件。
interface Versioned<T> { value: T; v: number }

interface State {
  connected: boolean;
  loaded: boolean;
  error: string | null;
  view: View;
  newTaskOpen: boolean;
  tasks: Record<string, Task>;
  sessions: Record<string, Session[]>; // 按任务
  items: Record<string, Record<string, Versioned<Item>>>; // 按会话
  open(view: View): void;
  setNewTaskOpen(open: boolean): void;
  loadTask(taskId: string): Promise<void>;
}

const is = <T extends EventType>(e: EventEnvelope, type: T): e is EventEnvelope<T> => e.type === type;

export const useStore = create<State>((set, get) => ({
  connected: false,
  loaded: false,
  error: null,
  view: { name: 'board' },
  newTaskOpen: false,
  tasks: {},
  sessions: {},
  items: {},

  open: (view) => {
    set({ view });
    if (view.name === 'task') void get().loadTask(view.taskId);
  },
  setNewTaskOpen: (newTaskOpen) => set({ newTaskOpen }),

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

function apply(e: EventEnvelope) {
  useStore.setState((s) => {
    if (is(e, 'task.created')) return { tasks: { ...s.tasks, [e.payload.task.id]: e.payload.task } };
    if (is(e, 'task.statusChanged')) {
      const t = s.tasks[e.payload.taskId];
      return t ? { tasks: { ...s.tasks, [t.id]: { ...t, status: e.payload.to, updatedAt: e.at } } } : {};
    }
    if (is(e, 'session.started')) {
      const { session } = e.payload;
      const list = s.sessions[session.taskId] ?? [];
      return list.some((x) => x.id === session.id) ? {} : { sessions: { ...s.sessions, [session.taskId]: [...list, session] } };
    }
    if (is(e, 'session.statusChanged')) {
      const list = s.sessions[e.payload.taskId];
      if (!list) return {};
      return { sessions: { ...s.sessions, [e.payload.taskId]: list.map((x) => (x.id === e.payload.sessionId ? { ...x, status: e.payload.status } : x)) } };
    }
    if (is(e, 'session.itemAppended') || is(e, 'session.itemUpdated')) {
      const { item } = e.payload;
      return { items: { ...s.items, [item.sessionId]: { ...s.items[item.sessionId], [item.id]: { value: item, v: e.seq } } } };
    }
    return {};
  });
}

// 启动：先取任务列表，再从那个序号开始订阅，中间不会漏事件
export async function start(): Promise<void> {
  try {
    const h = await host();
    const r = await h.query('task.list', {});
    useStore.setState({ tasks: Object.fromEntries(r.data.map((t) => [t.id, t])), loaded: true, error: null });
    h.subscribe(r.seq, apply, (connected) => useStore.setState({ connected }));
  } catch (e) {
    useStore.setState({ error: e instanceof Error ? e.message : String(e) });
  }
}

export const sortItems = (map: Record<string, Versioned<Item>> | undefined): Item[] =>
  Object.values(map ?? {})
    .map((x) => x.value)
    .sort((a, b) => a.seq - b.seq);
