import type { Incoming, OrgState, OrgTask, Task, Workspace } from '@amotask/protocol';
export { ComposerDrafts, SessionLoads } from './conversation';

export const CHAT_MIN = 400;
export const paneMin = { list: 280, panel: 320 };
export type Pane = keyof typeof paneMin;

// 拖动、方向键和读屏共用同一个上限。列表还要为打开的面板留位置。
export function paneMax(pane: Pane, desk: number, reserve = CHAT_MIN): number {
  return Math.max(paneMin[pane], desk - reserve);
}

// 相对按下时的实际宽度移动，抓住分隔线边缘时不会跳动。右侧面板的方向相反。
export function resizedWidth(pane: Pane, start: number, dx: number, desk: number, reserve = CHAT_MIN): number {
  const requested = pane === 'list' ? start + dx : start - dx;
  return Math.max(paneMin[pane], Math.min(Math.round(requested), paneMax(pane, desk, reserve)));
}

export function keyboardWidth(pane: Pane, current: number, key: 'ArrowLeft' | 'ArrowRight', desk: number, reserve = CHAT_MIN) {
  const next = resizedWidth(pane, current, key === 'ArrowLeft' ? -24 : 24, desk, reserve);
  return next === current ? undefined : next;
}

// 右侧面板打开时任务列表怎么让位（D38）：放得下照旧并排；放不下先把列表压窄，压到最窄还不够才收起。
// reserve 是列表右边要留给对话和面板的宽度。收起后连对话和面板都放不下时，由任务页让面板盖住对话。
// 还没量到工作台宽度（0）时先不收，免得一打开就闪一下。
export function listFit(desk: number, panel: number | null): { reserve: number; hidden: boolean } {
  const reserve = CHAT_MIN + (panel ?? 0);
  return { reserve, hidden: panel !== null && desk > 0 && desk - reserve < paneMin.list };
}

// 只做显示投影。个人、组织、项目和搜索共用一份快照，不复制任务或替 Host 改状态。
export type Area = 'personal' | 'org';
export type Scope = 'mine' | 'sent' | 'all';
export type TaskTab = 'changes' | 'terminal' | 'info';
export type OrgTab = 'devices' | 'members' | 'requests' | 'audit';
export type View = { name: 'board' } | { name: 'task'; taskId: string; tab?: TaskTab; ask?: 'cancel' } | { name: 'archived' } | { name: 'settings' } | { name: 'inbox' } | { name: 'org'; tab?: OrgTab };

// 只在点列表行时延续打开的页签。看板、收件箱等入口仍由各自的打开请求决定。
export function listTaskView(taskId: string, panel: { tab: TaskTab } | null): View {
  return { name: 'task', taskId, ...(panel && { tab: panel.tab }) };
}

// 远端没有终端，临时显示信息，不改变切回本机时的选择。
export function visibleTaskTab(tab: TaskTab, remote: boolean): TaskTab {
  return remote && tab === 'terminal' ? 'info' : tab;
}

// 明确打开的任务可能还没到列表里。不能把它的确认框、面板和快捷键交给自动预览。
export function taskRequest(view: View, taskId: string) {
  return view.name === 'task' && view.taskId === taskId ? view : undefined;
}

export function isConfirmKey(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'isComposing' | 'repeat' | 'defaultPrevented'>) {
  return e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing && !e.repeat && !e.defaultPrevented;
}

// 集中处理刚打开时焦点在页面上；从列表进入任务时焦点可能还在那一行。
export function isApprovalFocus({ tagName, dataset }: Pick<HTMLElement, 'tagName' | 'dataset'>, taskId: string, itemId: string) {
  return tagName === 'BODY' || (tagName === 'BUTTON' && (dataset.taskRow === taskId || dataset.approve === itemId));
}

export function isPendingApproval(item: { kind: string; state?: string }) {
  return item.kind === 'approval' && item.state === 'pending';
}

type Navigation = { area: Area | 'inbox'; projectFilter: string; deviceFilter: string; searchOpen: boolean; query: string };
export function afterCreate(s: Navigation, area: Area, taskId: string) {
  // 有筛选时，新任务即使不在结果里也能单独打开，返回后仍是原来的列表。
  const switchArea = area !== s.area && !s.projectFilter && !s.deviceFilter && !s.query && !s.searchOpen;
  return { newTaskOpen: false, view: { name: 'task' as const, taskId }, ...(switchArea ? { area, scope: 'mine' as const } : {}) };
}

export function afterLeavingOrg(area: Navigation['area'], projectFilter: string, local: boolean): Pick<Navigation, 'area' | 'projectFilter' | 'deviceFilter'> {
  return { area: area === 'org' ? 'personal' : area, deviceFilter: '', projectFilter: local ? projectFilter : '' };
}

export type Sort = 'recent' | 'oldest' | 'created';
export const columns = ['todo', 'doing', 'review', 'done'] as const;
export type Column = typeof columns[number];
export const groups = ['waiting', 'doing', 'review', 'todo', 'done'] as const;
export type Group = typeof groups[number];

type Snapshot = {
  tasks: Record<string, Task>; orgTasks: Record<string, OrgTask>; org: OrgState | null;
  incoming: Incoming[]; pending: { taskId: string }[]; workspaces: Record<string, Workspace>;
};
export type Row = {
  id: string; title: string; projectId: string | null; at: number;
  local: boolean; shared: boolean; sent: boolean; mine: boolean; actionable: boolean;
  joined: boolean; // 我是这个任务的协作成员：能对话、答审批，开始、收尾、放弃轮不到我
  gone: boolean; // 执行设备已经不在组织里了：只剩主机上存的那份，谁也操作不了
  column: Column; group: Group; orgTask?: OrgTask;
} & ({ task: Task; incoming?: never } | { task?: never; incoming: Incoming });

// 我对一个组织任务能做什么。full：发起人、执行设备的主人，什么都能做；collab：协作成员，能对话、答审批、换 agent；view：只能看
export type TaskRole = 'full' | 'collab' | 'view';
export function roleOf(org: OrgState | null | undefined, t: Pick<OrgTask, 'createdBy' | 'deviceId' | 'participants'> | null | undefined): TaskRole {
  const me = org?.me?.memberId;
  if (!t || !me) return 'view';
  if (t.createdBy === me || org.devices.find((d) => d.id === t.deviceId)?.memberId === me) return 'full';
  return (t.participants ?? []).includes(me) ? 'collab' : 'view';
}
// 执行设备已经不在组织里了（退出或被移出）：命令转不过去，只剩主机上存的那份。还在本机等着发出去的不算
export function deviceGone(org: OrgState | null | undefined, t: Pick<OrgTask, 'deviceId' | 'delivery'> | null | undefined): boolean {
  return !!t && !!org?.org && org.devices.length > 0 && t.delivery !== 'outbox' && !org.devices.some((d) => d.id === t.deviceId);
}
// 这类单子谁能归档收起、放回任务板：发起人、组织的所有者和管理员
export function canShelve(org: OrgState | null | undefined, t: Pick<OrgTask, 'deviceId' | 'delivery' | 'createdBy'> | null | undefined): boolean {
  const me = org?.me;
  return !!me && !!t && deviceGone(org, t) && (t.createdBy === me.memberId || me.role !== 'member');
}
// 一条消息是谁发的（成员编号）。带 by 的是经主机从别的设备发来的；不带的是在执行设备上发的，也就是设备的主人
export function senderOf(org: OrgState | null | undefined, t: Pick<OrgTask, 'deviceId'> | null | undefined, by?: string): string | null {
  if (!t || !org?.org) return null;
  return by ?? org.devices.find((d) => d.id === t.deviceId)?.memberId ?? null;
}
// 一个任务还能加谁当协作成员。发起人加人要按执行设备的派发策略（能给它派任务的人才行）；设备的主人自己加不受这个限制
export function addableMembers(org: OrgState | null | undefined, t: Pick<OrgTask, 'createdBy' | 'deviceId' | 'participants'> | null | undefined) {
  const me = org?.me?.memberId;
  const device = org?.devices.find((d) => d.id === t?.deviceId);
  if (!org || !t || !me || !device) return { members: [], ownerOnly: false };
  const byOwner = device.memberId === me;
  const taken = new Set([t.createdBy, device.memberId, ...(t.participants ?? [])]);
  const allowed = (id: string) => byOwner || device.policy.dispatch === 'org' || (device.policy.dispatch === 'members' && device.policy.members.includes(id));
  return { members: org.members.filter((m) => !taken.has(m.id) && allowed(m.id)), ownerOnly: !byOwner && device.policy.dispatch === 'owner' };
}

type Location = Pick<Snapshot, 'orgTasks' | 'tasks' | 'org'> & { archived?: Record<string, Task> };
// 本机已接受的任务即使在组织任务板上，也始终由本机 Host 负责。
export function remoteDeviceOf(s: Location, taskId: string): string | null {
  const t = s.orgTasks[taskId];
  return t && !s.tasks[taskId] && !s.archived?.[taskId] && t.deviceId !== s.org?.me?.deviceId ? t.deviceId : null;
}

export function neverStarted(s: Location & Pick<Snapshot, 'workspaces'>, task: Task): boolean {
  if (task.status !== 'failed' || !task.projectId) return false;
  return !(remoteDeviceOf(s, task.id) ? s.orgTasks[task.id]?.workspace : s.workspaces[task.id]);
}

// 远端任务的历史对话在组织主机上，和实时改动不同，不要求执行设备在线。
export function canReadConversation(connected: boolean, org: OrgState | null, remote: OrgTask | null): boolean {
  return connected && (!remote || (remote.delivery === 'delivered' && !!org?.connected));
}

function phase(task: Task, never: boolean): Column {
  switch (task.status) {
    case 'failed': return never ? 'todo' : 'doing';
    case 'backlog': case 'queued': return 'todo';
    case 'preparing': case 'running': case 'needs_input': return 'doing';
    case 'in_review': case 'finishing': return 'review';
    case 'done': case 'cancelled': return 'done';
  }
}

export function entriesFor(s: Snapshot): Row[] {
  const me = s.org?.me;
  const pending = new Set(s.pending.map((p) => p.taskId));
  const incoming = new Map(s.incoming.map((x) => [x.taskId, x]));
  const devices = new Map(s.org?.devices.map((d) => [d.id, d]));
  const rows: Row[] = [];
  const add = (task: Task, local: boolean) => {
    if (task.archived) return;
    const id = task.id;
    const orgTask = s.orgTasks[id];
    const sent = !!me && orgTask?.createdBy === me.memberId;
    const device = orgTask && devices.get(orgTask.deviceId);
    const owner = !!me && device?.memberId === me.memberId;
    const joined = !local && !sent && !owner && !!me && !!orgTask?.participants?.includes(me.memberId);
    const gone = !local && deviceGone(s.org, orgTask);
    const mine = local || sent || owner || joined;
    // 投递和权限变化可能先于待答快照到达。此处只决定入口是否可见，实际授权由执行端判断。
    const reachable = local || !!(mine && s.org?.connected && device?.online && orgTask?.delivery === 'delivered');
    // 协作成员能答审批和提问，但重试、归档这些轮不到他
    const actionable = reachable && !joined;
    const canAnswer = local || owner || device?.policy.approvals === 'both';
    const column = phase(task, neverStarted(s, task));
    const waiting = (reachable && task.status === 'needs_input' && pending.has(id) && canAnswer) || (actionable && task.status === 'failed');
    rows.push({ id, title: task.title, at: task.updatedAt, projectId: task.projectId, task, orgTask,
      local, shared: !!orgTask || incoming.has(id), sent, mine, joined, gone, actionable, column, group: waiting ? 'waiting' : column });
  };
  for (const task of Object.values(s.tasks)) add(task, true);
  for (const x of Object.values(s.orgTasks)) {
    if (x.deviceId !== me?.deviceId && !s.tasks[x.task.id] && !incoming.has(x.task.id)) add(x.task, false);
  }
  // 收件可能比任务板快，接受后的 task.created 也可能早于收件刷新。始终以本机已经建好的任务为准。
  for (const [id, item] of incoming) {
    if (s.tasks[id]) continue;
    rows.push({ id, title: item.title, projectId: item.projectId, at: item.at, incoming: item, orgTask: s.orgTasks[id],
      local: true, shared: true, sent: false, mine: true, joined: false, gone: false, actionable: true, column: 'todo', group: 'waiting' });
  }
  return rows;
}

export function visibleIn(row: Row, area: Area, scope: Scope): boolean {
  if (area === 'personal') return !row.shared;
  return row.shared && (scope === 'all' || (scope === 'sent' ? row.sent : row.mine));
}

export function sortRows(rows: Row[], sort: Sort) {
  return [...rows].sort((a, b) => {
    if (sort === 'oldest') return a.at - b.at;
    if (sort === 'created') return (b.task?.createdAt ?? b.at) - (a.task?.createdAt ?? a.at);
    return b.at - a.at;
  });
}

export function inInbox(row: Row) {
  return row.group === 'waiting' || (row.mine && !row.joined && !row.gone && row.task?.status === 'in_review');
}

export function matchesQuery(row: Row, query: string, project?: string, branch?: string | null) {
  const q = query.trim().toLowerCase();
  if (/^#\d+$/.test(q)) return row.task?.number === Number(q.slice(1));
  return [row.title, row.task?.need, row.incoming?.projectName, project, row.orgTask?.projectName, branch, row.orgTask?.workspace?.branch]
    .some((v) => v?.toLowerCase().includes(q));
}

export const emptyFilters = { status: '', member: '', agent: '', device: '' };
export type Filters = typeof emptyFilters;
export function matchesFilters(row: Row, f: Partial<Filters>, org: OrgState | null) {
  if (f.device && (row.local ? 'local' : row.orgTask?.deviceId) !== f.device) return false;
  if (f.status && row.group !== f.status && row.column !== f.status) return false;
  if (f.agent && (row.task?.agent ?? row.incoming?.agent) !== f.agent) return false;
  if (!f.member) return true;
  const owner = row.local ? org?.me?.memberId : org?.devices.find((d) => d.id === row.orgTask?.deviceId)?.memberId;
  return owner === f.member || row.orgTask?.createdBy === f.member || row.incoming?.from.memberId === f.member || !!row.orgTask?.participants?.includes(f.member);
}
