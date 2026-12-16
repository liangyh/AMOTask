import type { Item, Task, TaskStatus } from '@amotask/protocol';
import { host, isMac } from './host';
import { formatElapsed, t } from './i18n';
import { Reveal, SearchBox, useCompact, useRail } from './Shell';
import { IncomingDetail } from './Inbox';
import { TaskPage } from './TaskPage';
import { useDesk, WorkbenchPane } from './WorkbenchPane';
import { columns, deviceGone, emptyFilters, groups, inInbox, listTaskView, matchesFilters, matchesQuery, sortRows, visibleIn, type Filters, type Group, type Row } from './workbench';
import { deviceLabel, hostFor, neverStarted, remoteDeviceOf, resumeTask, retryTask, useEntries, useDevice, useDeviceLabel, useRemote, useStore, type Pending } from './store';
import { useEffect, useState } from 'react';
import { Avatar, Button, Dialog, Empty, Icon, IconButton, Popup, ProjectIcon, STATUS, useMinuteTick, type IconName } from './ui';

// 列表按人当前要处理的事分组；看板仍按任务实际走到的阶段分列（D36）。
// 等人处理的那件事用一句话说出来：要批准的操作，或者要回答的问题
export function pendingText(p: Pending): string {
  if (p.item.kind === 'approval') return `${p.item.title} ${p.item.command}`.trim();
  if (p.item.kind === 'question') return p.item.questions[0]?.question ?? '';
  return '';
}

// 卡片和列表共用：任务的项目、agent、主人、分支，进度那一行写什么，轮到我处理的是哪一件
function useCardInfo(task: Task, now: number, waiting: boolean) {
  // 项目被移除了的任务还记着项目编号，写明「项目已移除」，不和没选项目的混在一起
  const localProject = useStore((s) => (task.projectId ? (s.projects[task.projectId]?.name ?? t('card.projectRemoved')) : undefined));
  const localAgent = useStore((s) => s.agents.find((a) => a.id === task.agent)?.label ?? task.agent);
  const localWorkspace = useStore((s) => s.workspaces[task.id]);
  // 轮到我处理的审批或提问（别的设备上的任务，只有我能答的才在这里面）
  const pending = useStore((s) => waiting ? s.pending.find((p) => p.taskId === task.id) : undefined);
  const stats = useStore((s) => s.stats[task.id]);
  // 别的设备上的任务：项目、agent、分支都是那台设备上的，从组织任务板上那一条里取
  const remote = useRemote(task.id);
  const remoteDevice = useDevice(remote?.deviceId);
  const project = remote ? remote.projectName || undefined : localProject;
  const agent = remote ? (remoteDevice?.agents.find((a) => a.id === task.agent)?.label ?? task.agent) : localAgent;
  const workspace = remote ? (remote.workspace ?? undefined) : localWorkspace;
  // 主人：任务在谁的设备上（在组织里才写）。本机的任务是我；别人派来的写明是谁派的
  const owner = useStore((s) => {
    if (!s.org?.org || !s.orgTasks[task.id]) return null;
    const o = s.orgTasks[task.id];
    const deviceId = remoteDeviceOf(s, task.id);
    const d = deviceId ? s.org.devices.find((x) => x.id === deviceId) : undefined;
    const name = deviceId ? (d ? deviceLabel(s.org, d, true) : t('org.deviceGone')) : t('org.me');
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
  const gone = useStore((s) => deviceGone(s.org, remote));
  const status = ((): string | undefined => {
    if (undelivered) return undelivered;
    // 执行设备已经退出组织：看到的是它退出前的状态，不能当成「等你验收」
    if (gone) return t('card.deviceGone');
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
        if (!pending) return t(kind === 'question' ? 'card.waitingOtherAnswer' : 'card.waitingOtherApproval');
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
  return { project, agent, workspace, pending, branch, status, owner, ownerIsJustMe, never };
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
function Todo({ task, pending }: { task: Task; pending: Pending }) {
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
    <div role="group" aria-label={t('card.todo')} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} className="flex cursor-default flex-col gap-2 text-[length:var(--fs2)] -mx-1.5 -mb-1.5 mt-1.5 rounded-ctrl border border-amber-line bg-amber-soft px-2 py-2.5">
      {item.kind === 'approval' ? (
        <>
          <span className="text-amber">{item.title}</span>
          <span className="break-all font-mono text-[11.5px] leading-[16px] text-fg line-clamp-3">{item.command || item.title}</span>
          <span className="flex flex-row-reverse flex-wrap items-center gap-1.5">
            <Button small kind="amber" disabled={busy} onClick={() => void run((h) => h.command('approval.respond', { sessionId: item.sessionId, itemId: item.id, decision: 'approve' }))}>{t('approval.approve')}</Button>
            <Button small disabled={busy} onClick={() => void run((h) => h.command('approval.respond', { sessionId: item.sessionId, itemId: item.id, decision: 'deny' }))}>{t('approval.deny')}</Button>
          </span>
        </>
      ) : (
        <>
          <span className="text-fg line-clamp-3">{q?.question}</span>
          <span className="flex flex-col gap-1.5">
            {simple && q!.options.map((o) => (
              <Button key={o.label} small disabled={busy} title={o.description} className="max-w-full justify-start" onClick={() => void run((h) => h.command('question.answer', { sessionId: item.sessionId, itemId: item.id, answers: [{ id: q!.id, values: [o.label] }] }))}>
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
function Stopped({ task, never }: { task: Task; never: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    const r = await (never ? retryTask(task) : resumeTask(task));
    setBusy(false);
    setError(r.ok ? null : r.message);
  };
  return (
    <div role="group" aria-label={t('card.stoppedActions')} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} className="flex cursor-default flex-col gap-1.5 text-[length:var(--fs2)] mt-0.5">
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

// 项目和分支各留一行，避免长分支挤掉设备主人或助手。
// 等我处理的那一件在最底下，可以直接答
function Card({ task, row, now, hit }: { task: Task; row: Row; now: number; hit?: string }) {
  const { project, agent, pending, status, owner, ownerIsJustMe, branch, workspace, never } = useCardInfo(task, now, row.group === 'waiting');
  const waiting = task.status === 'needs_input' && !!pending;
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
      className="flex cursor-pointer flex-col gap-1 rounded-card border border-line bg-surface p-3 text-left shadow-xs hover:border-accent-fg/50"
    >
      <span className={`line-clamp-2 font-semibold leading-[19px] ${over ? 'text-fg2' : ''}`}>{task.title}</span>
      <span className={`mt-0.5 flex items-center gap-1.5 text-xs ${waiting ? 'text-amber' : task.status === 'failed' ? 'text-red' : 'text-fg2'}`}>
        {waiting && <Icon name={pending.item.kind === 'question' ? 'question' : 'shield'} size={14} />}
        <span className="truncate">{status ?? t(STATUS[task.status].label)}</span>
      </span>
      <span className="mt-1 flex min-w-0 items-center gap-1.5 text-[length:var(--fs3)] leading-4 text-fg3">
        <ProjectIcon id={task.projectId} size={13} /><span className="min-w-0 flex-1 truncate">{project ?? t('card.noProject')} · {agent}</span>
        {!ownerIsJustMe && <Owner owner={owner} className="max-w-[55%] shrink-0" />}
      </span>
      {mode && !over && <span className="flex min-w-0 items-center gap-1.5 text-[length:var(--fs3)] leading-4 text-fg3" title={ref ?? undefined}>
        <Icon name={mode === 'worktree' ? 'branch' : 'folder'} size={13} />
        <span className="truncate">{mode === 'worktree' ? 'worktree' : t('desk.inPlace')}{ref && ` · ${ref}`}</span>
      </span>}
      <Hit text={hit} />
      {waiting && <Todo task={task} pending={pending!} />}
      {task.status === 'failed' && row.actionable && <Stopped task={task} never={never} />}
    </div>
  );
}

const groupLabel = (g: Group) => t(g === 'waiting' ? 'desk.waiting' : `board.${g}`);
const mark: Record<Group, [IconName, string]> = {
  waiting: ['inbox', 'text-amber'], doing: ['progress', 'text-accent-fg'], review: ['eye', 'text-review'],
  todo: ['todo', 'text-fg3'], done: ['complete', 'text-green'],
};
function Mark({ group, status, question, delayed }: { group: Group; status?: TaskStatus; question?: boolean; delayed?: boolean }) {
  const [icon, color] = mark[group];
  const name = status === 'failed' ? 'info' : status === 'cancelled' ? 'x' : status === 'needs_input' ? (question ? 'question' : 'shield') : delayed ? 'clock' : icon;
  return <span className={`inline-flex shrink-0 ${status === 'failed' ? 'text-red' : status === 'cancelled' || (status === 'needs_input' && group !== 'waiting') ? 'text-fg3' : color}`}><Icon name={name} size={15} /></span>;
}

// 组织任务先写和我协作的人；本机上的个人任务只写项目。
function RowMeta({ row }: { row: Row }) {
  const org = useStore((s) => s.org);
  const d = useDevice(row.orgTask?.deviceId);
  const project = useStore((s) => row.projectId ? s.projects[row.projectId]?.name : undefined);
  const from = row.incoming?.from.name ?? org?.members.find((m) => m.id === row.orgTask?.createdBy)?.name;
  const name = row.local ? from : org?.members.find((m) => m.id === d?.memberId)?.name;
  if (!row.shared || !name) return <span className="max-w-[48%] truncate">{row.orgTask?.projectName || project || (row.projectId ? t('card.projectRemoved') : t('card.noProject'))}</span>;
  return <><Avatar name={name} /><span className="max-w-[52%] truncate">{row.local ? t('desk.from', { name }) : [name, d?.name].filter(Boolean).join(' · ')}</span></>;
}

type RowProps = { row: Row; selected: boolean; now: number; hit?: string };
function QueueRow({ row, selected, now, hit, progress, question }: RowProps & { progress: string; question?: boolean }) {
  return (
    <button type="button" data-task-row={row.id} aria-pressed={selected} title={`${row.title} · ${progress}`}
      onClick={() => useStore.getState().open(listTaskView(row.id, row.incoming ? null : useDesk.getState().panel))}
      className={`flex min-h-[60px] w-full items-start gap-2.5 rounded-ctrl border px-2.5 py-2 text-left ${selected ? 'border-selected bg-accent-soft' : 'border-transparent hover:bg-sel/50'}`}>
      <span className="mt-[3px] flex"><Mark group={row.group} status={row.task?.status} question={question} delayed={!!row.orgTask && !row.incoming && row.orgTask.delivery !== 'delivered'} /></span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-baseline gap-2"><span className="min-w-0 flex-1 truncate font-semibold">{row.title}</span><span className="shrink-0 text-[length:var(--fs3)] leading-4 text-fg3">{formatElapsed(now - row.at)}</span></span>
        <span className="flex min-w-0 items-center gap-1.5 text-[length:var(--fs3)] leading-4 text-fg3"><RowMeta row={row} />·<span className={`min-w-0 truncate ${row.task?.status === 'failed' ? 'text-red' : row.group === 'waiting' ? 'text-amber' : ''}`}>{progress}</span></span>
        <Hit text={hit} />
      </span>
    </button>
  );
}
function TaskRow({ task, ...props }: RowProps & { task: Task }) {
  const { status, pending } = useCardInfo(task, props.now, props.row.group === 'waiting');
  const stats = useStore((s) => s.stats[task.id]);
  const progress = props.row.gone ? t('card.deviceGone') : task.status === 'backlog' && (!props.row.orgTask || props.row.orgTask.delivery === 'delivered') ? t('desk.todo')
    : task.status === 'in_review' && stats ? t('desk.changed', { n: stats.files }) : status ?? t(STATUS[task.status].label);
  return <QueueRow {...props} progress={progress} question={(pending?.item.kind ?? props.row.orgTask?.waiting) === 'question'} />;
}

function FilterDialog({ rows, filters, team, apply, close }: { rows: Row[]; filters: Filters; team: boolean; apply(f: Filters): void; close(): void }) {
  const [draft, setDraft] = useState(filters);
  const org = useStore((s) => s.org);
  const localAgents = useStore((s) => s.agents);
  const agents = [...localAgents, ...(org?.devices.flatMap((d) => d.agents) ?? [])];
  const agentIds = [...new Set(rows.map((r) => r.task?.agent ?? r.incoming?.agent).filter((id): id is string => !!id))];
  const field = (key: keyof Filters, label: string, options: { value: string; label: string }[]) => (
    <div className="flex min-w-0 flex-col gap-1.5"><span className="text-xs font-semibold text-fg2">{label}</span>
      <Popup block label={label} value={draft[key]} onChange={(v) => setDraft({ ...draft, [key]: v })} options={[{ value: '', label: t('desk.any') }, ...options]} />
    </div>
  );
  return <Dialog id="filter-title" width={432} title={t('desk.filters')} onClose={close} head={<IconButton icon="x" label={t('desk.close')} onClick={close} />}
    footer={<><Button kind="ghost" onClick={() => apply(emptyFilters)}>{t('desk.clear')}</Button><span className="flex-1" /><Button kind="primary" onClick={() => apply(draft)}>{t('desk.apply')}</Button></>}>
    <div className="grid grid-cols-2 gap-3">
      {field('status', t('desk.status'), groups.map((g) => ({ value: g, label: groupLabel(g) })))}
      {field('agent', t('desk.agentLabel'), agentIds.map((id) => ({ value: id, label: agents.find((a) => a.id === id)?.label ?? id })))}
      {team && field('member', t('desk.member'), (org?.members ?? []).map((m) => ({ value: m.id, label: m.name })))}
      {team && field('device', t('desk.device'), (org?.devices ?? []).map((d) => ({ value: d.id === org?.me?.deviceId ? 'local' : d.id, label: deviceLabel(org, d) })))}
    </div>
  </Dialog>;
}

function Kanban({ rows, now, hits }: { rows: Row[]; now: number; hits: Record<string, string> }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const over = rows.filter((x) => x.column === 'done' && x.actionable);
  const archive = async () => {
    setError('');
    setBusy(true);
    for (const x of over) {
      const r = await (await hostFor(x.id)).command('task.archive', { taskId: x.id });
      if (!r.ok) { setError(r.message); break; }
    }
    setBusy(false);
  };
  return <div className="min-h-0 flex-1 overflow-auto">
    <div className="grid min-w-[876px] grid-cols-4 gap-3.5 px-[18px] pb-5 pt-3.5">
      {columns.map((col) => {
        const list = rows.filter((r) => r.column === col).sort((a, b) => Number(b.group === 'waiting') - Number(a.group === 'waiting'));
        return <section key={col} aria-label={groupLabel(col)} className="flex min-w-0 flex-col gap-3">
          <div className="flex h-6 items-center gap-2 px-0.5 text-xs">
            <Mark group={col} /><h2 className="font-semibold">{groupLabel(col)}</h2><span className="flex-1 text-fg3">{list.length}</span>
            {col === 'todo' && <IconButton icon="plus" label={t('board.addTodo')} onClick={() => useStore.getState().setNewTaskOpen(true)} />}
            {col === 'done' && over.length > 0 && <button type="button" disabled={busy} title={t('board.archiveAllHint')} onClick={() => void archive()} className="text-[11px] text-fg3 hover:text-fg">{t(over.length === list.length ? 'board.archiveAll' : 'desk.archive')}</button>}
          </div>
          {col === 'done' && error && <span role="alert" className="text-red">{error}</span>}
          {!list.length && <Empty>{t('board.empty')}</Empty>}
          {list.map((x) => x.task ? <Card key={x.id} row={x} task={x.task} now={now} hit={hits[x.id]} /> : (
            <button type="button" key={x.id} className="flex flex-col items-start gap-1.5 rounded-card border border-line bg-surface p-3 text-left shadow-xs hover:border-accent-fg" onClick={() => useStore.getState().open({ name: 'task', taskId: x.id })}>
              <span className="line-clamp-2 font-semibold">{x.title}</span><span className="flex items-center gap-1.5 text-xs text-amber"><Mark group="waiting" />{t('desk.receiving')}</span>
              <span className="text-xs text-fg3">{t('desk.by', { name: x.incoming.from.name })}</span>
            </button>
          ))}
        </section>;
      })}
    </div>
  </div>;
}

// 标题、编号、需求、项目和分支直接查；本机会话停手 250ms 后再查，晚到的结果不能串到下一次搜索。
function useSearchHits(q: string) {
  const [session, setSession] = useState<{ q: string; hits: Record<string, string> }>({ q: '', hits: {} });
  useEffect(() => {
    if (!q || /^#\d+$/.test(q)) return;
    let live = true;
    const timer = setTimeout(async () => {
      const r = await (await host()).query('session.search', { text: q.slice(0, 200) }).then((x) => x.data, () => []);
      if (live) setSession({ q, hits: Object.fromEntries(r.map((h) => [h.taskId, around(h.text, q)])) });
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [q]);
  return q && session.q === q ? session.hits : {};
}

export function BoardPage() {
  const all = useEntries();
  const view = useStore((s) => s.view);
  const area = useStore((s) => s.area);
  const scope = useStore((s) => s.scope);
  const layout = useStore((s) => s.layout);
  const project = useStore((s) => s.projectFilter);
  const device = useStore((s) => s.deviceFilter);
  const projects = useStore((s) => s.projects);
  const workspaces = useStore((s) => s.workspaces);
  const org = useStore((s) => s.org);
  const searchOpen = useStore((s) => s.searchOpen);
  const query = useStore((s) => s.query);
  const q = query.trim().toLowerCase();
  const hits = useSearchHits(q);
  const now = useMinuteTick();
  const { hidden } = useRail();
  const compact = useCompact(735);
  const board = layout === 'board';
  const narrow = useCompact(519);
  const tight = narrow || (hidden && !board && !compact);
  const [flat, setFlat] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [filters, setFilters] = useState(emptyFilters);
  const [folded, setFolded] = useState<Partial<Record<Group, boolean>>>({});
  useEffect(() => { setFilters(emptyFilters); setFolded({}); }, [area, project, org?.org?.id]);
  const apply = (f: Filters) => {
    setFilters(f);
    useStore.getState().setDeviceFilter(f.device);
    setFilterOpen(false);
  };
  const filtered = !!(device || filters.agent || filters.member || filters.status);
  const team = !!org?.org && (!!q || !!project || area !== 'personal');
  const inbox = !q && !project && area === 'inbox';
  const matches = (r: Row) => matchesQuery(r, q, r.projectId ? projects[r.projectId]?.name : undefined, workspaces[r.id]?.branch);
  const candidates = all.filter((r) => {
    if (q) return matches(r) || !!hits[r.id];
    if (project) return project === r.projectId;
    if (area === 'inbox') return inInbox(r);
    return visibleIn(r, area, scope);
  });
  const activeFilters = { ...filters, device };
  const rows = sortRows(candidates.filter((r) => matchesFilters(r, activeFilters, org)), flat ? 'created' : inbox ? 'oldest' : 'recent');
  const excerpts = Object.fromEntries(rows.filter((r) => hits[r.id] && !matches(r)).map((r) => [r.id, hits[r.id]!]));
  const sections = groups.map((group) => ({ group, list: rows.filter((x) => x.group === group) })).filter((s) => s.list.length);
  // 只在进入范围时自动选第一条。收到事件、分组变化或列表重排都不抢走正在看的对话。
  const [preview, setPreview] = useState('');
  const target = view.name === 'task' ? all.find((r) => r.id === view.taskId) : undefined;
  const solo = board || compact || (!!target && !rows.includes(target));
  const selected = target ?? (solo ? undefined : rows.find((r) => r.id === preview) ?? (flat ? rows[0] : sections[0]?.list[0]));
  useEffect(() => { setPreview(selected?.id ?? ''); }, [selected?.id]);
  const add = () => useStore.getState().setNewTaskOpen(true);
  const row = (r: Row) => r.task
    ? <TaskRow key={r.id} row={r} task={r.task} selected={selected === r} now={now} hit={excerpts[r.id]} />
    : <QueueRow key={r.id} row={r} selected={selected === r} now={now} progress={t('desk.receiving')} />;
  const tab = (key: 'board' | 'list') => {
    const label = t(key === 'list' ? 'board.viewList' : 'board.viewBoard');
    return (
      <button type="button" role="tab" aria-selected={layout === key} aria-label={label} title={label} onClick={() => useStore.getState().setLayout(key)}
        className={`no-drag flex h-full shrink-0 items-center justify-center gap-1.5 border-b-2 pt-0.5 ${tight ? 'w-6' : ''} ${layout === key ? 'border-accent font-semibold' : 'border-transparent text-fg3 hover:text-fg'}`}>
        <Icon name={key} size={15} />{!tight && label}
      </button>
    );
  };
  return (
    <div className="desk flex min-h-0 flex-1">
      {(!solo || !selected) && <WorkbenchPane pane="list" split={!solo}>
        <div className={`flex h-[var(--bar)] shrink-0 items-center border-b border-line ${isMac ? 'drag' : ''} ${tight ? 'gap-1 px-2' : 'gap-2 px-3.5'}`}>
          <Reveal />
          <div role="tablist" aria-label={t('board.viewMode')} className={`flex h-full items-center ${tight ? 'gap-1' : 'gap-4'}`}>{tab('board')}{tab('list')}</div>
          <div className={`no-drag ml-auto flex shrink-0 items-center ${tight ? '' : 'gap-1'}`}>
            {board && isMac && <IconButton icon="search" label={t('desk.search')} onClick={() => useStore.getState().search()} />}
            {!board && <IconButton icon="sort" label={t(flat ? 'desk.group' : 'desk.sort')} onClick={() => setFlat(!flat)} />}
            {board && !tight ? <>
              <Button kind="ghost" title={t('desk.filters')} onClick={() => setFilterOpen(true)}><Icon name="filter" size={15} />{t('desk.filter')}</Button>
              <Button kind="primary" onClick={add}><Icon name="plus" size={14} />{t('board.newTask')}</Button>
            </> : <>
              <IconButton icon="filter" label={t('desk.filters')} onClick={() => setFilterOpen(true)} />
              {(board || hidden) && <IconButton icon="plus" label={t('board.addTodo')} onClick={add} />}
            </>}
          </div>
        </div>
        {isMac && searchOpen && <div className="px-3 pt-2.5"><SearchBox /></div>}
        {area === 'org' && !q && !project && <div role="tablist" aria-label={t('desk.scope')} className="mx-4 flex h-10 shrink-0 items-center gap-5 border-b border-line text-xs">
          {(['mine', 'sent', 'all'] as const).map((k) => <button key={k} type="button" role="tab" aria-selected={scope === k} onClick={() => useStore.getState().setScope(k)}
            className={`h-full border-b-2 pt-0.5 ${scope === k ? 'border-accent font-semibold' : 'border-transparent text-fg3 hover:text-fg'}`}>{t(`desk.${k}`)}</button>)}
        </div>}
        {(inbox || q || filtered || flat) && <div className="flex items-center gap-2 px-4 pt-2.5 text-xs text-fg3">
          <span className="min-w-0 flex-1 truncate">{q ? t('board.searchResult', { query, n: rows.length }) : inbox ? t('inbox.title') : flat ? t('desk.created') : t('desk.filter')}</span>
          {filtered && <button type="button" className="text-accent-fg" onClick={() => apply(emptyFilters)}>{t('desk.clear')}</button>}
          {inbox && <button type="button" className="text-accent-fg" onClick={() => useStore.getState().open({ name: 'inbox' })}>{t('desk.batch')}</button>}
        </div>}
        {board ? <Kanban rows={rows} now={now} hits={excerpts} /> : <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4 pt-2">
          {!rows.length && <Empty>{t(q || filtered ? 'board.noMatch' : 'board.empty')}</Empty>}
          {flat ? rows.map(row) : sections.map(({ group, list }) => {
            const closed = folded[group] ?? (group === 'done' && sections.length > 1 && !q && selected?.group !== group);
            return <section key={group} className="mb-1.5">
              <button type="button" aria-expanded={!closed} onClick={() => setFolded({ ...folded, [group]: !closed })} className="flex h-7 w-full items-center gap-1.5 px-2 text-xs text-fg3 hover:text-fg">
                <Icon name={closed ? 'right' : 'down'} size={12} /><span className={`font-semibold ${group === 'waiting' ? 'text-amber' : 'text-fg2'}`}>{groupLabel(group)}</span>{list.length}
              </button>
              {!closed && list.map(row)}
            </section>;
          })}
        </div>}
      </WorkbenchPane>}
      {(!solo || selected) && <div className="desk-detail flex min-w-0 flex-1 flex-col">
        {selected?.incoming ? <IncomingDetail key={selected.id} incoming={selected.incoming} now={now} solo={solo} />
          : selected ? <TaskPage key={selected.id} taskId={selected.id} solo={solo} />
          : <div className="m-auto flex max-w-xs flex-col items-center gap-3 p-5 text-center text-fg3">
            <Icon name="tasks" size={30} /><h2 className="font-semibold text-fg">{t(q || filtered ? 'board.noMatch' : area === 'org' ? 'desk.emptyOrg' : 'desk.empty')}</h2>
            <p className="text-xs leading-5">{t('desk.start')}</p><Button onClick={add}><Icon name="plus" />{t('board.newTask')}</Button>
          </div>}
      </div>}
      {filterOpen && <FilterDialog rows={candidates} filters={activeFilters} team={team} apply={apply} close={() => setFilterOpen(false)} />}
    </div>
  );
}
