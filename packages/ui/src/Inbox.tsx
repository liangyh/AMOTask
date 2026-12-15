import { useMemo, useState } from 'react';
import type { Incoming, ItemOf, Task } from '@amotask/protocol';
import { host, isMac, keyHint } from './host';
import { formatAgo, t } from './i18n';
import { platformIcon } from './Org';
import { Header, PageTitle } from './Shell';
import { hostFor, neverStarted, resumeTask, retryTask, useBoardTasks, useDevice, useDeviceLabel, useRemote, useStore, type Pending } from './store';
import { Button, Chip, Empty, Icon, deviceIcon, useMinuteTick } from './ui';

// 「需要你」，照设计稿的 inbox：所有等你处理的事放在一页里——待批准、待回答、出错停下的、待审阅。
// 能在这里直接处理的就直接处理（批准、选一个答案），复杂的点「打开任务」去任务页。

export interface InboxEntry { kind: 'pending'; at: number; task: Task; pending: Pending }
export interface ReviewEntry { kind: 'review'; at: number; task: Task }
// 出错停下的任务（D36）：不算结束，等人决定重试、接着做还是放弃
export interface StoppedEntry { kind: 'stopped'; at: number; task: Task }
export interface IncomingEntry { kind: 'incoming'; at: number; incoming: Incoming }

// 等你处理的事：别人派来等你接受的在最前，然后是审批和提问（按等了多久排），再是出错停下的，待审阅的任务在后。
// 别的设备上的任务也算：轮到我答的审批和提问，和我发起的、做完了等我审阅的
export function useInbox(): (IncomingEntry | InboxEntry | StoppedEntry | ReviewEntry)[] {
  const list = useBoardTasks();
  const pending = useStore((s) => s.pending);
  const incoming = useStore((s) => s.incoming);
  const local = useStore((s) => s.tasks);
  const orgTasks = useStore((s) => s.orgTasks);
  const me = useStore((s) => s.org?.me?.memberId);
  return useMemo(() => {
    const tasks = Object.fromEntries(list.map((x) => [x.id, x]));
    const asks: InboxEntry[] = pending.flatMap((p) => (tasks[p.taskId] ? [{ kind: 'pending' as const, at: p.item.at, task: tasks[p.taskId]!, pending: p }] : []));
    const mine = (x: Task) => !!local[x.id] || orgTasks[x.id]?.createdBy === me;
    const stopped: StoppedEntry[] = list.filter((x) => x.status === 'failed' && mine(x)).map((x) => ({ kind: 'stopped' as const, at: x.updatedAt, task: x }));
    const reviews: ReviewEntry[] = list.filter((x) => x.status === 'in_review' && mine(x)).map((x) => ({ kind: 'review' as const, at: x.updatedAt, task: x }));
    return [...incoming.map((x) => ({ kind: 'incoming' as const, at: x.at, incoming: x })), ...asks.sort((a, b) => a.at - b.at), ...stopped.sort((a, b) => a.at - b.at), ...reviews.sort((a, b) => a.at - b.at)];
  }, [list, pending, incoming, local, orgTasks, me]);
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
function IncomingCard({ incoming, now }: { incoming: Incoming; now: number }) {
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
  return (
    <article className="rounded-card border border-amber-line bg-surface">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 px-3 py-2.5">
        <Chip tone="amber">{t('inbox.incoming')}</Chip>
        <span className="min-w-0 flex-[1_1_240px] truncate font-semibold">{incoming.title}</span>
        <span className="inline-flex items-center gap-[5px] whitespace-nowrap text-[length:var(--fs2)] text-fg3"><Icon name="people" size={13} />{[incoming.from.name, formatAgo(now - incoming.at)].join(' · ')}</span>
      </div>
      <div className="flex flex-col gap-2.5 px-3 pb-3">
        <span className="text-[length:var(--fs2)] text-fg2">{t('inbox.incomingFrom', { name: incoming.from.name })}</span>
        <div className="flex flex-col gap-1 rounded-ctrl border border-line bg-field px-3 py-2 text-[length:var(--fs2)]">
          <span className="inline-flex items-center gap-1.5"><Icon name="folder" size={13} />{incoming.projectId ? incoming.projectName || incoming.projectId : t('inbox.incomingNoProject')}</span>
          {incoming.projectId && (
            <span className={`inline-flex items-center gap-1.5 ${incoming.workspaceMode === 'in_place' ? 'font-semibold text-fg' : 'text-fg2'}`}>
              <Icon name={incoming.workspaceMode === 'in_place' ? 'pencil' : 'branch'} size={13} />
              {t(incoming.workspaceMode === 'in_place' ? 'inbox.incomingInPlace' : 'inbox.incomingWorktree')}
            </span>
          )}
          <span className="text-fg3">{t('inbox.incomingNote', { agent })}</span>
        </div>
        {rejecting && <input type="text" autoFocus aria-label={t('inbox.rejectReason')} placeholder={t('inbox.rejectReason')} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} className="h-[var(--ctrl-h)] rounded-ctrl border border-line bg-field px-2.5 text-fg outline-0" />}
        <div className="flex flex-wrap items-center gap-2">
          {rejecting ? (
            <>
              <Button kind="danger" disabled={busy} onClick={() => void answer(false)}>{t('inbox.reject')}</Button>
              <Button kind="ghost" disabled={busy} onClick={() => setRejecting(false)}>{t('common.cancel')}</Button>
            </>
          ) : (
            <>
              <Button kind="primary" disabled={busy} onClick={() => void answer(true)}>{t('inbox.accept')}</Button>
              <Button kind="ghost" disabled={busy} onClick={() => setRejecting(true)}>{t('inbox.reject')}</Button>
            </>
          )}
        </div>
        {error && <span role="alert" className="text-[length:var(--fs2)] text-red">{error}</span>}
      </div>
    </article>
  );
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
            <Button kind="primary" hint={first ? keyHint('enter') : undefined} disabled={busy} onClick={() => void answer('approve')}>{t('approval.approve')}</Button>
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
  const firstApproval = entries.find((e) => e.kind === 'pending' && e.pending.item.kind === 'approval');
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
      <div
        className="min-h-0 flex-1 overflow-y-auto"
        tabIndex={-1}
        onKeyDown={(e) => {
          // ⌘↩ 批准最上面那一件
          if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || firstApproval?.kind !== 'pending') return;
          if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
          const item = firstApproval.pending.item;
          void (async () => (await hostFor(firstApproval.task.id)).command('approval.respond', { sessionId: item.sessionId, itemId: item.id, decision: 'approve' }))();
        }}
      >
        <div className={`mx-auto flex w-full max-w-[820px] flex-col gap-3 pb-6 pt-4 ${isMac ? 'px-5' : 'px-5'}`}>
          {!entries.length && <Empty>{t('inbox.empty')}</Empty>}
          {entries.map((e) => {
            if (e.kind === 'incoming') return <IncomingCard key={`i:${e.incoming.taskId}`} incoming={e.incoming} now={now} />;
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
