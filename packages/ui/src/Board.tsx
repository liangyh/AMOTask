import type { Item, Task, TaskStatus } from '@amotask/protocol';
import { host, isMac } from './host';
import { formatAgo, formatElapsed, t } from './i18n';
import { remember } from './prefs';
import { Header } from './Shell';
import { deviceLabel, hostFor, neverStarted, remoteDeviceOf, resumeTask, retryTask, useBoardTasks, useCanOperate, useDevice, useDeviceLabel, useRemote, useStore, type Pending } from './store';
import { useEffect, useState } from 'react';
import { Button, Empty, Icon, Popup, StatusLine, useMinuteTick } from './ui';

// 看板：四列（待办、进行中、待审阅、完成）照设计稿的 board.mjs。卡片按用户的要求重做过两轮（D30、D35），现在是三行：
// 任务名字；进度（走到哪了、为什么停在这）；一行小字写项目、agent、在哪里干活，主人不是我自己时写在这行末尾。
// 等我处理的审批和提问在卡片底下用琥珀色标出来，可以直接批准、拒绝或选答案。
// 顶上只有一行：「看板」「列表」两个页签，右边是设备筛选和搜索。按项目筛选在侧栏里点。
// 出错停下的任务不算结束（D36）：没开始成的留在待办，做到一半断了的留在进行中，卡片上直接能重试或接着做。
// 「完成」那一列只放人亲手结束的：完成的和已取消的。

// statuses 的先后就是这一列里从上到下的顺序：要人处理的（等你、出错停下）排在最前面。
// failed 在两列里都有：没开始成的算待办，做到一半断了的算进行中（见 neverStarted）
const COLUMNS: { name: 'board.todo' | 'board.doing' | 'board.review' | 'board.done'; statuses: TaskStatus[] }[] = [
  { name: 'board.todo', statuses: ['failed', 'backlog', 'queued'] },
  { name: 'board.doing', statuses: ['needs_input', 'failed', 'preparing', 'running'] },
  { name: 'board.review', statuses: ['in_review', 'finishing'] },
  { name: 'board.done', statuses: ['done', 'cancelled'] },
];

// 等人处理的那件事用一句话说出来：要批准的操作，或者要回答的问题
export function pendingText(p: Pending): string {
  if (p.item.kind === 'approval') return `${p.item.title} ${p.item.command}`.trim();
  if (p.item.kind === 'question') return p.item.questions[0]?.question ?? '';
  return '';
}

// 卡片和列表共用：任务的项目、agent、主人、分支，进度那一行写什么，轮到我处理的是哪一件
function useCardInfo(task: Task, now: number) {
  // 项目被移除了的任务还记着项目编号，写明「项目已移除」，不和没选项目的混在一起
  const localProject = useStore((s) => (task.projectId ? (s.projects[task.projectId]?.name ?? t('card.projectRemoved')) : undefined));
  const localAgent = useStore((s) => s.agents.find((a) => a.id === task.agent)?.label ?? task.agent);
  const localWorkspace = useStore((s) => s.workspaces[task.id]);
  // 轮到我处理的审批或提问（别的设备上的任务，只有我能答的才在这里面）
  const pending = useStore((s) => s.pending.find((p) => p.taskId === task.id));
  const stats = useStore((s) => s.stats[task.id]);
  // 别的设备上的任务：项目、agent、分支都是那台设备上的，从组织任务板上那一条里取
  const remote = useRemote(task.id);
  const remoteDevice = useDevice(remote?.deviceId);
  const project = remote ? remote.projectName || undefined : localProject;
  const agent = remote ? (remoteDevice?.agents.find((a) => a.id === task.agent)?.label ?? task.agent) : localAgent;
  const workspace = remote ? (remote.workspace ?? undefined) : localWorkspace;
  // 主人：任务在谁的设备上（在组织里才写）。本机的任务是我；别人派来的写明是谁派的
  const owner = useStore((s) => {
    if (!s.org?.org) return null;
    const o = s.orgTasks[task.id];
    const deviceId = remoteDeviceOf(s, task.id);
    const d = deviceId ? s.org.devices.find((x) => x.id === deviceId) : undefined;
    const name = deviceId ? deviceLabel(s.org, d, true) : t('org.me');
    const by = o && o.createdBy !== (deviceId ? d?.memberId : s.org.me?.memberId) ? (o.createdBy === s.org.me?.memberId ? t('org.me') : s.org.members.find((m) => m.id === o.createdBy)?.name) : undefined;
    // 圆圈里的字用主人真名的第一个字（「我」的话是我自己名字的第一个字），放在最前面，后面用 | 隔开
    const real = (deviceId ? s.org.members.find((m) => m.id === d?.memberId)?.name : s.org.me?.name) ?? name;
    return `${real.slice(0, 1)}|${[name, by ? t('card.by', { name: by }) : '', d && !d.online ? t('org.offlineState') : ''].filter(Boolean).join(' · ')}`;
  });
  // 主人就是我自己、也不是别人派来的：卡片上不用每张都写一遍「我」
  const ownerIsJustMe = !owner || owner.slice(owner.indexOf('|') + 1) === t('org.me');
  const deviceName = useDeviceLabel(remote?.deviceId);
  // 出错停下的是哪一种：没开始成的，还是做到一半断了的
  const never = useStore((s) => neverStarted(s, task));
  // 还没送到那台设备：卡片上写它卡在哪一步
  const undelivered = remote && remote.delivery !== 'delivered' ? (remote.delivery === 'rejected' ? t('delivery.rejected') : t(`delivery.${remote.delivery}`, { device: deviceName })) : undefined;
  const branch = workspace && (workspace.status === 'active' || workspace.status === 'kept' || workspace.status === 'pr') ? workspace.branch : null;
  const inPlace = workspace?.mode === 'in_place' && workspace.status === 'active';
  // 正在干活的任务现在在做什么：会话里最新的那一步（界面收到过这个任务的会话内容时才知道）
  const doing = useStore((s) => {
    if (task.status !== 'running') return '';
    const session = s.sessions[task.id]?.at(-1);
    let last: Item | undefined;
    for (const x of Object.values((session && s.items[session.id]) ?? {})) if (!last || x.value.seq > last.seq) last = x.value;
    if (last?.kind === 'tool') return `${last.verb} ${last.target}`.trim();
    return last?.kind === 'agent' ? (last.text.trim().split('\n').at(-1) ?? '').slice(0, 80) : '';
  });

  // 进度那一行：不只写状态的名字，还写明走到哪了、为什么停在这
  const status = ((): string | undefined => {
    if (undelivered) return undelivered;
    switch (task.status) {
      case 'backlog':
        return t('card.notStarted');
      case 'preparing':
        return t('card.preparing');
      case 'running':
        // 知道它现在在做哪一步，就写「多久 · 在做什么」；不知道就写「进行中 · 多久」
        return doing ? `${formatElapsed(now - task.updatedAt)} · ${doing}` : `${t('status.running')} · ${formatElapsed(now - task.updatedAt)}`;
      case 'needs_input': {
        const kind = pending?.item.kind ?? remote?.waiting;
        // 等的不是我（别人设备上的任务，轮不到我答）：写在等人，不写「等你」
        if (!pending && remote) return t(kind === 'question' ? 'card.waitingOtherAnswer' : 'card.waitingOtherApproval');
        return kind === 'question' ? t('card.waitingAnswer') : t('card.waitingApproval');
      }
      case 'in_review':
        // agent 每说完一轮停下来，任务就到这里：写明这一轮是改了东西等验收，还是只回了话
        if (stats) return t('card.reviewChanges', { add: stats.additions, del: stats.deletions, files: stats.files });
        if (remote) return t('card.reviewRemote');
        return t(task.projectId ? 'card.reviewNoChanges' : 'card.reviewReply');
      case 'failed':
        return t(never ? 'card.neverStarted' : 'card.stopped');
      case 'done':
        if (workspace?.status === 'merged') return t('card.merged');
        if (workspace?.status === 'kept' && workspace.branch) return t('card.kept');
        if (workspace?.status === 'pr') {
          const n = /\/pull\/(\d+)/.exec(workspace.prUrl ?? '')?.[1];
          return n ? t('card.prOpened', { n }) : t('card.pushed');
        }
        return undefined;
      default:
        return undefined;
    }
  })();
  return { project, agent, workspace, pending, branch, inPlace, status, owner, ownerIsJustMe, never };
}

// 主人：名字前面一个圆的首字
function Owner({ owner, className = '' }: { owner: string | null; className?: string }) {
  if (!owner) return null;
  const [initial, text] = [owner.slice(0, owner.indexOf('|')), owner.slice(owner.indexOf('|') + 1)];
  return (
    <span title={text} className={`flex min-w-0 items-center gap-1.5 text-[length:var(--fs2)] text-fg2 ${className}`}>
      <span aria-hidden="true" className="inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-line bg-raised text-[10px] leading-none">{initial}</span>
      <span className="min-w-0 truncate">{text}</span>
    </span>
  );
}

const openTask = (task: Task) => useStore.getState().open({ name: 'task', taskId: task.id, ...(task.status === 'in_review' ? { tab: 'changes' as const } : {}) });

// 等我处理的那一件，直接在卡片上答：审批是批准或拒绝；只有一个单选问题的提问，选项就是按钮。
// 别的情况（好几个问题、多选、想自己写、拒绝时想说明原因）打开任务去答。点这一块不会打开任务
function Todo({ task, pending, compact }: { task: Task; pending: Pending; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const item = pending.item;
  const run = async (send: (h: Awaited<ReturnType<typeof hostFor>>) => Promise<{ ok: true } | { ok: false; message: string }>) => {
    setBusy(true);
    const r = await send(await hostFor(task.id));
    setBusy(false);
    setError(r.ok ? null : r.message);
  };
  if (item.kind !== 'approval' && item.kind !== 'question') return null;
  const q = item.kind === 'question' ? item.questions[0] : undefined;
  const simple = item.kind === 'question' && item.questions.length === 1 && !!q && !q.multiSelect && q.options.length > 0;
  return (
    <div role="group" aria-label={t('card.todo')} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} className={`flex cursor-default flex-col gap-2 text-[length:var(--fs2)] ${compact ? '' : '-mx-3 -mb-3 mt-0.5 rounded-b-[calc(var(--radius-card)-1px)] border-t border-amber-line bg-amber-soft px-3 py-2.5'}`}>
      {item.kind === 'approval' ? (
        <>
          {!compact && <span className="text-amber">{item.title}</span>}
          <span className={`break-all font-mono text-[11.5px] leading-[16px] text-fg ${compact ? 'line-clamp-1' : 'line-clamp-3'}`}>{item.command || item.title}</span>
          <span className="flex flex-wrap items-center gap-1.5">
            <Button small kind="primary" disabled={busy} onClick={() => void run((h) => h.command('approval.respond', { sessionId: item.sessionId, itemId: item.id, decision: 'approve' }))}>{t('approval.approve')}</Button>
            <Button small disabled={busy} onClick={() => void run((h) => h.command('approval.respond', { sessionId: item.sessionId, itemId: item.id, decision: 'deny' }))}>{t('approval.deny')}</Button>
          </span>
        </>
      ) : (
        <>
          <span className={`text-fg ${compact ? 'line-clamp-1' : 'line-clamp-3'}`}>{q?.question}</span>
          <span className="flex flex-wrap items-center gap-1.5">
            {simple && q!.options.map((o) => (
              <Button key={o.label} small disabled={busy} title={o.description} className="max-w-full" onClick={() => void run((h) => h.command('question.answer', { sessionId: item.sessionId, itemId: item.id, answers: [{ id: q!.id, values: [o.label] }] }))}>
                <span className="min-w-0 truncate">{o.label}</span>
              </Button>
            ))}
            <button type="button" onClick={() => openTask(task)} className="text-accent-fg hover:underline">{simple ? t('card.answerOther') : item.questions.length > 1 ? t('card.answerMany', { n: item.questions.length }) : t('card.answerOpen')}</button>
          </span>
        </>
      )}
      {error && <span role="alert" className="text-red">{error}</span>}
    </div>
  );
}

// 出错停下的任务，卡片上直接给出路（D36）：没开始成的「重试」（用上次写的需求再开始一次），做到一半断了的「接着做」。
// 放弃会删掉 worktree 和里面的改动，要先看清后果再确认：点了打开任务，在那里弹确认框。点这一块不会打开任务
function Stopped({ task, never, compact }: { task: Task; never: boolean; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    const r = await (never ? retryTask(task) : resumeTask(task));
    setBusy(false);
    setError(r.ok ? null : r.message);
  };
  return (
    <div role="group" aria-label={t('card.stoppedActions')} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} className={`flex cursor-default flex-col gap-1.5 text-[length:var(--fs2)] ${compact ? '' : 'mt-0.5'}`}>
      <span className="flex flex-wrap items-center gap-1.5">
        <Button small kind="primary" disabled={busy} onClick={() => void go()}>{busy ? t('common.working') : t(never ? 'card.retry' : 'card.resume')}</Button>
        <Button small disabled={busy} onClick={() => useStore.getState().open({ name: 'task', taskId: task.id, ask: 'cancel' })}>{t('card.giveUp')}</Button>
      </span>
      {error && <span role="alert" className="text-red">{error}</span>}
    </div>
  );
}

// 搜索命中会话内容时，在卡片上显示找到的那句话（截出关键字前后一段）
const around = (text: string, q: string) => {
  const flat = text.replace(/\s+/g, ' ');
  const i = flat.toLowerCase().indexOf(q);
  const from = Math.max(0, i - 16);
  return (from ? '…' : '') + flat.slice(from, from + 80);
};
function Hit({ text }: { text?: string }) {
  return text ? <span className="line-clamp-2 text-[length:var(--fs2)] text-fg3">{t('board.hitInSession', { text })}</span> : null;
}

// 卡片三行：任务名字；进度（走到哪了、为什么停在这）；一行小字写项目、agent、在哪里干活，主人不是我自己时写在这行末尾。
// 等我处理的那一件在最底下，可以直接答
function Card({ task, now, hit }: { task: Task; now: number; hit?: string }) {
  const { project, agent, pending, status, owner, ownerIsJustMe, branch, workspace, never } = useCardInfo(task, now);
  const waiting = task.status === 'needs_input' && !!pending;
  const canOperate = useCanOperate(task.id);
  // 在哪里干活：用 worktree 的写分支名（有分支名就说明是 worktree）；直接在项目目录里的写明，后面是开始时所在的分支。
  // 没选项目的、还没建出分支的不写
  const mode = task.projectId ? (workspace?.mode ?? task.workspaceMode) : null;
  const ref = mode === 'worktree' ? branch : mode === 'in_place' ? (workspace?.baseBranch ?? null) : null;
  // 完成那一列的（做完的、取消的）名字淡一些，把注意力留给前面三列
  const over = task.status === 'done' || task.status === 'cancelled';
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => openTask(task)}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          openTask(task);
        }
      }}
      className={`flex cursor-pointer flex-col gap-1.5 rounded-card border bg-surface p-3 text-left hover:border-fg3/50 ${waiting ? 'border-amber-line' : 'border-line'}`}
    >
      <span className={`line-clamp-2 font-semibold leading-[19px] ${over ? 'text-fg2' : ''}`}>{task.title}</span>
      <span className="flex min-w-0 text-[length:var(--fs2)]"><StatusLine status={task.status}>{status}</StatusLine></span>
      <span className="flex min-w-0 items-center gap-2 text-[length:var(--fs2)] text-fg3">
        <span className="min-w-0 flex-1 truncate" title={ref ?? undefined}>
          {[project ?? t('card.noProject'), agent].filter(Boolean).join(' · ')}
          {mode === 'in_place' && ` · ${t('card.inPlace')}`}
          {ref && <> · <span className="font-mono text-[11.5px]">{ref}</span></>}
        </span>
        {!ownerIsJustMe && <Owner owner={owner} className="max-w-[55%] shrink-0" />}
      </span>
      <Hit text={hit} />
      {waiting && <Todo task={task} pending={pending!} />}
      {task.status === 'failed' && canOperate && <Stopped task={task} never={never} />}
    </div>
  );
}

// 列表视图：一行一个任务，等你的排在最前面
const ORDER: TaskStatus[] = ['needs_input', 'failed', 'running', 'preparing', 'queued', 'in_review', 'finishing', 'backlog', 'failed', 'done', 'cancelled'];
function Row({ task, now, hit }: { task: Task; now: number; hit?: string }) {
  const { project, agent, pending, branch, inPlace, status, owner, never } = useCardInfo(task, now);
  const waiting = task.status === 'needs_input' && !!pending;
  const canOperate = useCanOperate(task.id);
  return (
    <tr onClick={() => openTask(task)} className="cursor-pointer hover:bg-sel/40">
      <td className="relative border-b border-line py-2 pl-3 pr-2.5 align-middle">
        {waiting && <span aria-hidden="true" className="absolute inset-y-1.5 left-0 w-[3px] rounded-[2px] bg-amber" />}
        <button type="button" onClick={(e) => { e.stopPropagation(); openTask(task); }} className="block max-w-full truncate text-left font-semibold">{task.title}</button>
        <span className="mt-0.5 flex min-w-0 items-center gap-[5px] text-[length:var(--fs2)] text-fg3"><Icon name="folder" size={12} /><span className="truncate">{project ?? t('card.noProject')}</span></span>
        <Hit text={hit} />
      </td>
      <td className="border-b border-line px-2.5 py-2 align-middle"><Owner owner={owner} /></td>
      <td className="border-b border-line px-2.5 py-2 align-middle text-[length:var(--fs2)]">
        <span className="flex min-w-0"><StatusLine status={task.status}>{status}</StatusLine></span>
        {waiting && <div className="mt-1.5"><Todo task={task} pending={pending!} compact /></div>}
        {task.status === 'failed' && canOperate && <div className="mt-1.5"><Stopped task={task} never={never} compact /></div>}
      </td>
      <td className="border-b border-line px-2.5 py-2 align-middle text-fg3">
        {(branch || inPlace) && <span className={`block truncate ${branch ? 'font-mono text-[11.5px]' : 'text-[length:var(--fs2)]'}`}>{branch ?? t('card.inPlace')}</span>}
      </td>
      <td className="whitespace-nowrap border-b border-line px-2.5 py-2 align-middle text-[length:var(--fs2)] text-fg2">{agent}</td>
      <td className="whitespace-nowrap border-b border-line py-2 pl-2.5 pr-3 text-right align-middle text-[length:var(--fs2)] text-fg3">{formatAgo(now - task.updatedAt)}</td>
    </tr>
  );
}

function ListView({ tasks, now, empty, hits }: { tasks: Task[]; now: number; empty: string; hits: Record<string, string> }) {
  const list = [...tasks].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || b.updatedAt - a.updatedAt);
  if (!list.length) return <Empty>{empty}</Empty>;
  const th = (text: string, cls = '') => <th scope="col" className={`border-b border-line px-2.5 py-2 text-left text-[length:var(--fs2)] font-semibold text-fg3 ${cls}`}>{text}</th>;
  return (
    <div className="overflow-x-auto rounded-card border border-line bg-surface">
      <table className="w-full min-w-[720px] table-fixed border-separate border-spacing-0 [&_tbody_tr:last-child_td]:border-b-0">
        <colgroup><col className="w-[28%]" /><col className="w-[13%]" /><col className="w-[27%]" /><col className="w-[14%]" /><col className="w-[9%]" /><col className="w-[9%]" /></colgroup>
        <thead><tr>{th(t('list.task'), 'pl-3')}{th(t('org.colOwner'))}{th(t('list.status'))}{th(t('list.branch'))}{th('Agent')}{th(t('list.updated'), 'pr-3 text-right')}</tr></thead>
        <tbody>{list.map((x) => <Row key={x.id} task={x} now={now} hit={hits[x.id]} />)}</tbody>
      </table>
    </div>
  );
}

const isOver = (x: Task) => x.status === 'done' || x.status === 'cancelled';
async function archiveAll(tasks: Task[]) {
  for (const x of tasks) await (await hostFor(x.id)).command('task.archive', { taskId: x.id });
}

export function BoardPage() {
  // 本机的任务，加上别的设备上的组织任务
  const tasks = useBoardTasks();
  const local = useStore((s) => s.tasks);
  const orgTasks = useStore((s) => s.orgTasks);
  const org = useStore((s) => s.org);
  const deviceFilter = useStore((s) => s.deviceFilter);
  const setDeviceFilter = useStore((s) => s.setDeviceFilter);
  const onDevice = (x: Task) => !deviceFilter || (deviceFilter === 'local' ? !!local[x.id] : !local[x.id] && orgTasks[x.id]?.deviceId === deviceFilter);
  const projects = useStore((s) => s.projects);
  const workspaces = useStore((s) => s.workspaces);
  const archived = useStore((s) => s.archived);
  // 出错停下的任务放哪一列：没开始成的在待办，做到一半断了的在进行中
  const never = (x: Task) => neverStarted({ workspaces, orgTasks, tasks: local, archived, org }, x);
  const query = useStore((s) => s.query);
  const setQuery = useStore((s) => s.setQuery);
  const projectFilter = useStore((s) => s.projectFilter);
  const setNewTaskOpen = useStore((s) => s.setNewTaskOpen);
  const now = useMinuteTick();
  // 看板还是列表，记在这台设备上
  const [mode, setMode] = useState<'board' | 'list'>(() => (remember.get('boardView') === 'list' ? 'list' : 'board'));
  const chooseMode = (m: 'board' | 'list') => {
    setMode(m);
    remember.set('boardView', m);
  };

  // 搜索：标题、需求、项目名、分支里有这几个字就算；「#12」找编号；会话里说过的话向 Host 查（停手 0.25 秒再查）
  const q = query.trim().toLowerCase();
  const [session, setSession] = useState<{ q: string; hits: Record<string, string> }>({ q: '', hits: {} });
  useEffect(() => {
    if (!q || /^#\d+$/.test(q)) return;
    let live = true;
    const timer = setTimeout(async () => {
      const r = await (await host()).query('session.search', { text: q.slice(0, 200) }).then((x) => x.data, () => []);
      if (live) setSession({ q, hits: Object.fromEntries(r.map((h) => [h.taskId, around(h.text, q)])) });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);
  const hits = q && session.q === q ? session.hits : {};
  const matches = (x: Task) =>
    /^#\d+$/.test(q) ? x.number === Number(q.slice(1)) : [x.title, x.need, x.projectId ? (projects[x.projectId]?.name ?? orgTasks[x.id]?.projectName) : '', workspaces[x.id]?.branch].some((v) => v?.toLowerCase().includes(q));
  const all = tasks
    .filter(onDevice)
    .filter((x) => !projectFilter || x.projectId === projectFilter)
    .filter((x) => !q || matches(x) || x.id in hits)
    .sort((a, b) => b.createdAt - a.createdAt);
  // 只是会话里命中的才显示那句话；标题本身就命中的不用
  const hitOf = (x: Task) => (q && !matches(x) ? hits[x.id] : undefined);
  const deviceOptions = [{ value: '', label: t('board.allDevices') }, ...(org?.devices ?? []).map((d) => (d.id === org?.me?.deviceId ? { value: 'local', label: `${d.name}（${t('org.thisDevice')}）` } : { value: d.id, label: deviceLabel(org, d) }))];
  const pad = isMac ? 'px-4' : 'px-5';
  // 顶上的两个页签：当前这一页加粗、底下一道强调色的线
  const tab = (key: 'board' | 'list', label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === key}
      onClick={() => chooseMode(key)}
      className={`no-drag relative inline-flex h-7 items-center whitespace-nowrap px-0.5 text-[15px] ${mode === key ? 'font-semibold text-fg' : 'text-fg3 hover:text-fg'}`}
    >
      {label}
      {mode === key && <span aria-hidden="true" className="absolute inset-x-0 -bottom-1 h-0.5 rounded-full bg-accent-fg" />}
    </button>
  );

  return (
    <>
      <Header
        left={<div role="tablist" aria-label={t('board.viewMode')} className="flex items-center gap-5">{tab('board', t('board.viewBoard'))}{tab('list', t('board.viewList'))}</div>}
        right={org?.org ? <Popup icon="monitor" label={t('board.filterDevice')} value={deviceFilter} options={deviceOptions} onChange={setDeviceFilter} /> : undefined}
      />
      {/* 搜索时才多出一行：找的是什么、找到几个 */}
      {q && (
        <div className={`flex shrink-0 flex-wrap items-center gap-1.5 pt-2.5 text-[length:var(--fs2)] text-fg2 ${pad}`}>
          {t('board.searchResult', { query: query.trim(), n: all.length })}
          <button type="button" onClick={() => setQuery('')} className="text-accent-fg hover:underline">{t('board.clearSearch')}</button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {mode === 'list' ? (
          <div className={`pb-5 pt-3 ${pad}`}><ListView tasks={all} now={now} hits={Object.fromEntries(all.flatMap((x) => (hitOf(x) ? [[x.id, hitOf(x)!]] : [])))} empty={q ? t('board.noMatch') : t('board.empty')} /></div>
        ) : (
        <div className={`flex flex-wrap items-start gap-3 pb-5 pt-3 ${pad}`}>
          {COLUMNS.map((col) => {
            const list = all
              .filter((x) => col.statuses.includes(x.status) && (x.status !== 'failed' || (col.name === 'board.todo') === never(x)))
              .sort((a, b) => col.statuses.indexOf(a.status) - col.statuses.indexOf(b.status));
            const over = list.filter(isOver);
            return (
              <section key={col.name} className="flex min-w-0 flex-[1_1_220px] flex-col gap-2">
                <div className="flex h-7 items-center gap-2 px-1">
                  <h2 className="m-0 text-[length:var(--fs)] font-semibold">{t(col.name)}</h2>
                  <span className="text-[length:var(--fs2)] text-fg3">{list.length}</span>
                  <span className="flex-1" />
                  {col.name === 'board.todo' && (
                    <button type="button" aria-label={t('board.addTodo')} title={t('board.addTodo')} onClick={() => setNewTaskOpen(true)} className="inline-flex size-6 items-center justify-center rounded-ctrl text-fg3 hover:text-fg">
                      <Icon name="plus" size={14} />
                    </button>
                  )}
                  {/* 完成和已取消的可以一次收起来 */}
                  {col.name === 'board.done' && over.length > 0 && (
                    <button type="button" title={t('board.archiveAllHint')} onClick={() => void archiveAll(over)} className="rounded-ctrl px-1 text-[length:var(--fs2)] text-fg3 hover:text-fg">{t('board.archiveAll')}</button>
                  )}
                </div>
                {list.length ? list.map((x) => <Card key={x.id} task={x} now={now} hit={hitOf(x)} />) : <Empty>{q ? t('board.noMatch') : t('board.empty')}</Empty>}
              </section>
            );
          })}
        </div>
        )}
      </div>
    </>
  );
}
