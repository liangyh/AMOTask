import { useMemo, useState } from 'react';
import type { Incoming, ItemOf, Task } from '@amotask/protocol';
import { host, isMac, keyHint } from './host';
import { formatAgo, t } from './i18n';
import { platformIcon } from './Org';
import { Header, PageTitle } from './Shell';
import { hostFor, neverStarted, resumeTask, retryTask, useEntries, useDevice, useDeviceLabel, useRemote, useStore, type Pending } from './store';
import { Avatar, Button, Chip, Empty, Icon, IconButton, ProjectIcon, deviceIcon, useApprovalShortcut, useMinuteTick } from './ui';
import { isPendingApproval } from './workbench';

// 「需要你」，照设计稿的 inbox：所有等你处理的事放在一页里——待批准、待回答、出错停下的、待审阅。
// 能在这里直接处理的就直接处理（批准、选一个答案），复杂的点「打开任务」去任务页。

export interface InboxEntry { kind: 'pending'; at: number; task: Task; pending: Pending }
export interface ReviewEntry { kind: 'review'; at: number; task: Task }
// 出错停下的任务（D36）：不算结束，等人决定重试、接着做还是放弃
export interface StoppedEntry { kind: 'stopped'; at: number; task: Task }
export interface IncomingEntry { kind: 'incoming'; at: number; incoming: Incoming }

// 等你处理的事：别人派来等你接受的在最前，然后是审批和提问（按等了多久排），再是出错停下的，待审阅的任务在后。
// 别的设备上的任务也算：轮到我答的审批和提问，和我发起的、做完了等我审阅的
function useInbox(): (IncomingEntry | InboxEntry | StoppedEntry | ReviewEntry)[] {
  const rows = useEntries();
  const pending = useStore((s) => s.pending);
  return useMemo(() => {
    const incoming: IncomingEntry[] = [], asks: InboxEntry[] = [], stopped: StoppedEntry[] = [], reviews: ReviewEntry[] = [];
    for (const r of rows) {
      if (r.incoming) incoming.push({ kind: 'incoming', incoming: r.incoming, at: r.at });
      else if (r.group === 'waiting') {
        if (r.task.status === 'failed') stopped.push({ kind: 'stopped', task: r.task, at: r.at });
        else for (const p of pending) if (r.id === p.taskId) asks.push({ kind: 'pending', task: r.task, pending: p, at: p.item.at });
      } else if (r.mine && !r.joined && !r.gone && r.task.status === 'in_review') reviews.push({ kind: 'review', task: r.task, at: r.at });
    }
    return [incoming, asks, stopped, reviews].map((list) => list.sort((a, b) => a.at - b.at)).flat();
  }, [rows, pending]);
}

function Meta({ task, at, now }: { task: Task; at: number; now: number }) {
  const device = useStore((s) => s.device);
  const remote = useDevice(useRemote(task.id)?.deviceId);
  const remoteLabel = useDeviceLabel(remote?.id);
  const localAgent = useStore((s) => s.agents.find((a) => a.id === task.agent)?.label ?? task.agent);
  const agent = remote ? (remote.agents.find((a) => a.id === task.agent)?.label ?? task.agent) : localAgent;
  return (
    <span className="inline-flex items-center gap-[5px] whitespace-nowrap text-[length:var(--fs2)] text-fg3">
      <Icon name={remote ? platformIcon(remote.platform) : deviceIcon} size={13} />
      {[remote ? remoteLabel : device?.name.replace(/\.local$/, ''), agent, formatAgo(now - at)].filter(Boolean).join(' · ')}
    </span>
  );
}

// 别人派到这台电脑、等我点接受的任务。接受之前本机什么都没建；在哪里干活是发起人选的，这里写明白
export function IncomingDetail({ incoming, now, solo, batch = false }: { incoming: Incoming; now: number; solo?: boolean; batch?: boolean }) {
  const me = useStore((s) => s.org?.me);
  const org = useStore((s) => s.org?.org);
  const device = useStore((s) => s.device?.name);
  const number = useStore((s) => s.orgTasks[incoming.taskId]?.task.number);
  const project = incoming.projectId ? incoming.projectName || incoming.projectId : t('inbox.incomingNoProject');
  const direct = incoming.workspaceMode === 'in_place';
  const sender = incoming.from.name;
  const agent = useStore((s) => s.agents.find((a) => a.id === incoming.agent)?.label ?? (incoming.agent || 'agent'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const answer = async (accept: boolean) => {
    setBusy(true);
    const r = await (await host()).command('org.accept', { taskId: incoming.taskId, accept, ...(accept || !reason.trim() ? {} : { reason: reason.trim() }) });
    setBusy(false);
    if (!r.ok) setError(r.message);
  };
  const card = (
    <article className="overflow-hidden rounded-card border border-line bg-surface shadow-xs">
      {batch ? <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3"><Chip tone="amber">{t('desk.receiving')}</Chip><strong className="min-w-0 flex-1 truncate">{incoming.title}</strong><span className="text-xs text-fg3">{t('desk.by', { name: sender })} · {formatAgo(now - incoming.at)}</span></div>
        : <div className="grid grid-cols-[1fr_22%_1fr] items-center border-b border-line bg-queue px-5 py-5 text-center">
          <div className="flex min-w-0 flex-col items-center gap-1"><Avatar name={sender} large /><strong className="mt-1 max-w-full truncate">{sender}</strong><span className="text-xs text-fg3">{t('desk.sender')}</span></div>
          <div className="-mt-11 flex h-px items-center justify-center border-t border-dashed border-edge"><span className="flex size-8 items-center justify-center rounded-full border border-line bg-surface text-accent-fg shadow-xs"><Icon name="arrow" /></span></div>
          <div className="flex min-w-0 flex-col items-center gap-1"><Avatar name={me?.name || t('org.me')} large /><strong className="mt-1">{t('org.me')}</strong><span className="max-w-full truncate text-xs text-fg3">{device?.replace(/\.local$/, '')}</span></div>
        </div>}
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-4 border-b border-line px-5 py-5 text-xs [&_dt]:text-fg3 [&_dd]:flex [&_dd]:min-w-0 [&_dd]:items-center [&_dd]:gap-1.5 [&_dd]:break-all [&_dd]:text-[13px]">
        <dt>{t('desk.project')}</dt><dd><ProjectIcon id={incoming.projectId} />{project}</dd>
        {incoming.projectId && <><dt>{t('desk.mode')}</dt><dd className={direct ? 'font-semibold' : ''}><Icon name={direct ? 'folder' : 'branch'} size={14} />{t(direct ? 'inbox.incomingInPlace' : 'desk.worktree')}{!direct && incoming.baseBranch && ` · ${incoming.baseBranch}`}</dd></>}
        <dt>{t('desk.agent')}</dt><dd><Icon name="spark" size={15} />{agent}</dd>
        <dt>{t('desk.visibility')}</dt><dd><Icon name="people" size={14} />{t('desk.members', { name: org?.name ?? '' })}</dd>
      </dl>
      <div className="flex flex-col gap-3.5 px-5 py-4">
        <p className="m-0 text-xs leading-[22px] text-fg2">{t('desk.acceptNote', { name: sender, agent })}</p>
        {rejecting && <input type="text" autoFocus aria-label={t('inbox.rejectReason')} placeholder={t('inbox.rejectReason')} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} className="h-[var(--ctrl-h)] rounded-ctrl border border-edge bg-field px-2.5 text-fg" />}
        {error && <span role="alert" className="text-xs text-red">{error}</span>}
        <div className="flex flex-wrap justify-end gap-2">
          {rejecting ? <><Button kind="ghost" disabled={busy} onClick={() => setRejecting(false)}>{t('common.cancel')}</Button>
            <Button kind="danger" disabled={busy} onClick={() => void answer(false)}>{t('inbox.reject')}</Button></> : <>
            <Button disabled={busy} onClick={() => setRejecting(true)}>{t('inbox.reject')}</Button>
            <Button kind="amber" disabled={busy} onClick={() => void answer(true)}><Icon name="check" size={14} />{t('desk.receive')}</Button></>}
        </div>
      </div>
    </article>
  );
  if (batch) return card;
  return <>
    <Header left={<>{solo && <IconButton icon="left" label={t('desk.backList')} onClick={() => useStore.getState().open({ name: 'board' })} />}<ProjectIcon id={incoming.projectId} /><strong className="truncate text-fg2">{project}</strong>{!!number && <span className="text-fg3">/　#{number}</span>}</>} />
    <div className="min-h-0 flex-1 overflow-auto px-[var(--chat-pad)] py-5">
      <div className="mx-auto max-w-[710px]">
        <h1 className="break-words text-xl font-semibold">{incoming.title}</h1>
        <div className="mb-6 mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-fg3"><span className="flex items-center gap-1 text-amber"><Icon name="inbox" size={14} />{t('desk.receiving')}</span> · {t('desk.by', { name: sender })} · {formatAgo(now - incoming.at)}</div>
        {card}
      </div>
    </div>
  </>;
}

function Card({ urgent, chip, tone, task, at, now, children, actions }: {
  urgent?: boolean; chip: string; tone: 'amber' | 'neutral' | 'red'; task: Task; at: number; now: number; children: React.ReactNode; actions: React.ReactNode;
}) {
  const open = useStore((s) => s.open);
  return (
    <article className={`rounded-card border bg-surface ${urgent ? 'border-amber-line' : 'border-line'}`}>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 px-3 py-2.5">
        <Chip tone={tone}>{chip}</Chip>
        <button type="button" onClick={() => open({ name: 'task', taskId: task.id })} className="min-w-0 flex-[1_1_240px] truncate text-left font-semibold hover:underline">{task.title}</button>
        <Meta task={task} at={at} now={now} />
      </div>
      <div className="flex flex-col gap-2.5 px-3 pb-3">
        {children}
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </div>
    </article>
  );
}

function OpenTask({ task, tab }: { task: Task; tab?: 'changes' }) {
  const open = useStore((s) => s.open);
  return (
    <button type="button" onClick={() => open({ name: 'task', taskId: task.id, ...(tab ? { tab } : {}) })} className="ml-auto inline-flex items-center gap-1 whitespace-nowrap text-[length:var(--fs2)] text-accent-fg hover:underline">
      {t('inbox.openTask')}
      <Icon name="right" size={13} />
    </button>
  );
}

function ApprovalCard({ task, item, at, now, first }: { task: Task; item: ItemOf<'approval'>; at: number; now: number; first: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [denying, setDenying] = useState(false);
  const [note, setNote] = useState('');
  const answer = async (decision: 'approve' | 'deny', o: { always?: boolean; note?: string } = {}) => {
    setBusy(true);
    const r = await (await hostFor(task.id)).command('approval.respond', { sessionId: item.sessionId, itemId: item.id, decision, ...(o.always ? { always: true } : {}), ...(o.note?.trim() ? { note: o.note.trim() } : {}) });
    setBusy(false);
    if (!r.ok) setError(r.message);
  };
  useApprovalShortcut(first && !denying && !busy, task.id, item.id, () => void answer('approve'));
  return (
    <Card
      urgent
      chip={t('inbox.approval')}
      tone="amber"
      task={task}
      at={at}
      now={now}
      actions={
        denying ? (
          <>
            <Button kind="danger" disabled={busy} onClick={() => void answer('deny', { note })}>{t('approval.deny')}</Button>
            <Button kind="ghost" disabled={busy} onClick={() => setDenying(false)}>{t('common.cancel')}</Button>
          </>
        ) : (
          <>
            {/* 最上面那一件可以用 ⌘↩ 直接批准 */}
            <Button kind="primary" data-approve={item.id} hint={first ? keyHint('enter') : undefined} disabled={busy} onClick={() => void answer('approve')}>{t('approval.approve')}</Button>
            {item.always && <Button disabled={busy} onClick={() => void answer('approve', { always: true })}>{t('approval.always', { what: item.always })}</Button>}
            <Button kind="ghost" disabled={busy} onClick={() => setDenying(true)}>{t('approval.denyWithNote')}</Button>
            <OpenTask task={task} />
          </>
        )
      }
    >
      <span className="text-[length:var(--fs2)] text-fg2">{item.title}</span>
      <pre className="m-0 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-ctrl border border-line bg-field px-3 py-[9px] font-mono text-[12.5px] leading-[18px]">{item.command}</pre>
      {denying && (
        <textarea rows={2} autoFocus aria-label={t('approval.noteLabel')} placeholder={t('approval.notePlaceholder', { agent: 'agent' })} value={note} onChange={(e) => setNote(e.target.value)} className="block w-full resize-none rounded-ctrl border border-line bg-field px-2.5 py-1.5 text-fg outline-0" />
      )}
      {error && <span role="alert" className="text-[length:var(--fs2)] text-red">{error}</span>}
    </Card>
  );
}

function QuestionCard({ task, item, at, now }: { task: Task; item: ItemOf<'question'>; at: number; now: number }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState('');
  const q = item.questions[0];
  // 只有一个单选问题时，选项直接做成按钮；别的情况到任务页里答
  const simple = item.questions.length === 1 && q && !q.multiSelect;
  const answer = async (value: string) => {
    if (!q || !value.trim()) return;
    setBusy(true);
    const r = await (await hostFor(task.id)).command('question.answer', { sessionId: item.sessionId, itemId: item.id, answers: [{ id: q.id, values: [value.trim()] }] });
    setBusy(false);
    if (!r.ok) setError(r.message);
  };
  return (
    <Card
      urgent
      chip={t('inbox.question')}
      tone="amber"
      task={task}
      at={at}
      now={now}
      actions={
        <>
          {simple && !writing && q.options.map((o) => <Button key={o.label} disabled={busy} title={o.description} onClick={() => void answer(o.label)}>{o.label}</Button>)}
          {simple && !writing && <Button kind="ghost" disabled={busy} onClick={() => setWriting(true)}>{t('inbox.writeAnswer')}</Button>}
          {simple && writing && (
            <>
              <Button kind="primary" disabled={busy || !text.trim()} onClick={() => void answer(text)}>{t('question.submit')}</Button>
              <Button kind="ghost" disabled={busy} onClick={() => setWriting(false)}>{t('common.cancel')}</Button>
            </>
          )}
          <OpenTask task={task} />
        </>
      }
    >
      <p className="m-0 text-pretty">{q?.question}</p>
      {item.questions.length > 1 && <span className="text-[length:var(--fs2)] text-fg3">{t('inbox.moreQuestions', { n: item.questions.length })}</span>}
      {simple && writing && (
        <input type="text" autoFocus aria-label={t('question.otherPlaceholder')} placeholder={t('question.otherPlaceholder')} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void answer(text)} className="h-[var(--ctrl-h)] rounded-ctrl border border-line bg-field px-2.5 text-fg outline-0" />
      )}
      {error && <span role="alert" className="text-[length:var(--fs2)] text-red">{error}</span>}
    </Card>
  );
}

function ReviewCard({ task, at, now }: { task: Task; at: number; now: number }) {
  const stats = useStore((s) => s.stats[task.id]);
  const open = useStore((s) => s.open);
  return (
    <Card chip={t('inbox.review')} tone="neutral" task={task} at={at} now={now} actions={<Button onClick={() => open({ name: 'task', taskId: task.id, tab: 'changes' })}>{t('inbox.viewChanges')}</Button>}>
      <span className="text-[length:var(--fs2)]">
        {stats ? (
          <>
            <span className="text-green">+{stats.additions}</span> <span className="text-red">−{stats.deletions}</span>
            <span className="text-fg3">　{t('inbox.files', { n: stats.files })}</span>
          </>
        ) : (
          <span className="text-fg3">{t('inbox.noChanges')}</span>
        )}
      </span>
    </Card>
  );
}

// 出错停下的任务：没开始成的可以重试，做到一半断了的可以接着做；放弃要先确认，打开任务去点
function StoppedCard({ task, at, now }: { task: Task; at: number; now: number }) {
  const never = useStore((s) => neverStarted(s, task));
  const open = useStore((s) => s.open);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    const r = await (never ? retryTask(task) : resumeTask(task));
    setBusy(false);
    setError(r.ok ? null : r.message);
  };
  return (
    <Card
      chip={t(never ? 'inbox.neverStarted' : 'inbox.stopped')}
      tone="red"
      task={task}
      at={at}
      now={now}
      actions={
        <>
          <Button kind="primary" disabled={busy} onClick={() => void go()}>{busy ? t('common.working') : t(never ? 'card.retry' : 'card.resume')}</Button>
          <Button kind="ghost" disabled={busy} onClick={() => open({ name: 'task', taskId: task.id, ask: 'cancel' })}>{t('card.giveUp')}</Button>
          <OpenTask task={task} />
        </>
      }
    >
      <span className="text-[length:var(--fs2)] text-fg2">{t(never ? 'inbox.neverStartedBody' : 'inbox.stoppedBody')}</span>
      {error && <span role="alert" className="text-[length:var(--fs2)] text-red">{error}</span>}
    </Card>
  );
}

export function InboxPage() {
  const entries = useInbox();
  const now = useMinuteTick();
  const oldest = entries.length ? Math.min(...entries.map((e) => e.at)) : 0;
  const firstApproval = entries.find((e) => e.kind === 'pending' && isPendingApproval(e.pending.item));
  return (
    <>
      <Header
        left={
          <>
            <PageTitle>{t('inbox.title')}</PageTitle>
            {entries.length > 0 && <span className="whitespace-nowrap text-[length:var(--fs2)] text-fg3">{now - oldest < 60_000 ? t('inbox.summaryNew', { n: entries.length }) : t('inbox.summary', { n: entries.length, wait: formatAgo(now - oldest, false) })}</span>}
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={`mx-auto flex w-full max-w-[820px] flex-col gap-3 pb-6 pt-4 ${isMac ? 'px-5' : 'px-5'}`}>
          {!entries.length && <Empty>{t('inbox.empty')}</Empty>}
          {entries.map((e) => {
            if (e.kind === 'incoming') return <IncomingDetail batch key={`i:${e.incoming.taskId}`} incoming={e.incoming} now={now} />;
            if (e.kind === 'review') return <ReviewCard key={`r:${e.task.id}`} task={e.task} at={e.at} now={now} />;
            if (e.kind === 'stopped') return <StoppedCard key={`s:${e.task.id}`} task={e.task} at={e.at} now={now} />;
            const item = e.pending.item;
            if (item.kind === 'approval') return <ApprovalCard key={item.id} task={e.task} item={item} at={e.at} now={now} first={e === firstApproval} />;
            if (item.kind === 'question') return <QuestionCard key={item.id} task={e.task} item={item} at={e.at} now={now} />;
            return null;
          })}
        </div>
      </div>
    </>
  );
}
