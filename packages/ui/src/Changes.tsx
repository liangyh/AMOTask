import { useEffect, useState, type ReactNode } from 'react';
import type { ChangedFile, FinishAction, QueryResult, Task, Workspace } from '@amotask/protocol';
import { addComment, commentsMessage, markSent, removeComment, useComments, type Comment } from './comments';
import { keyHint } from './host';
import { t, tr } from './i18n';
import { hostFor, useStore } from './store';
import { Button, Chip, Icon, Mono, Popup } from './ui';
import { isConfirmKey } from './workbench';

// 「改动」标签页，照设计稿的 review：左边文件列表，中间 diff，右边收尾。
// 改动是向 Host 查出来的（Host 调 git），界面自己不碰文件系统。

export type Changes = QueryResult<'workspace.changes'>;

// 取任务的工作区和改动。refresh 变了就重新取（比如 agent 又干完一轮）。
export function useChanges(taskId: string, refresh: unknown, enabled = true): { workspace: Workspace | null; changes: Changes | null; problem: string | null; reload(): void } {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [changes, setChanges] = useState<Changes | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let stale = false;
    void (async () => {
      // 别的设备上的任务：工作区是主机上存的那份，改动要现向那台设备要（它不在线就取不到，留着上次的）
      const h = await hostFor(taskId);
      const [w, c, pr] = await Promise.all([
        h.query('workspace.get', { taskId }).then((r) => ({ data: r.data }), () => null),
        h.query('workspace.changes', { taskId }).then((r) => ({ data: r.data }), () => null),
        h.query('workspace.problem', { taskId }).then((r) => r.data, () => ({ reason: null })),
      ]);
      if (stale) return;
      if (w) setWorkspace(w.data);
      if (c) setChanges(c.data);
      setProblem(pr.reason);
    })();
    return () => {
      stale = true;
    };
  }, [taskId, refresh, tick, enabled]);
  return { workspace, changes, problem, reload: () => setTick((n) => n + 1) };
}

interface DiffLine { kind: 'hunk' | 'add' | 'del' | 'ctx'; old?: number; neu?: number; text: string }

// 把 git 的 unified diff 拆成一行行，带上新旧行号
function parseDiff(diff: string): DiffLine[] {
  const out: DiffLine[] = [];
  let old = 0;
  let neu = 0;
  let inHunk = false;
  for (const line of diff.split('\n')) {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (m) {
      old = Number(m[1]);
      neu = Number(m[2]);
      inHunk = true;
      out.push({ kind: 'hunk', text: line });
    } else if (!inHunk || line.startsWith('\\')) continue;
    else if (line.startsWith('+')) out.push({ kind: 'add', neu: neu++, text: line.slice(1) });
    else if (line.startsWith('-')) out.push({ kind: 'del', old: old++, text: line.slice(1) });
    else if (line.startsWith(' ')) out.push({ kind: 'ctx', old: old++, neu: neu++, text: line.slice(1) });
  }
  return out;
}

const Stat = ({ add, del }: { add: number; del: number }) => (
  <span className="whitespace-nowrap text-[length:var(--fs2)]"><span className="text-green">+{add}</span> <span className="text-red">−{del}</span></span>
);

// 一条批注的样子，照设计稿：灰底小卡片，右边是「待发回」或「已发回」
function Note({ c, onRemove }: { c: Comment; onRemove(): void }) {
  return (
    <div className="my-1.5 ml-[100px] mr-3 flex max-w-[640px] items-start gap-2 rounded-[calc(var(--radius-card)-2px)] border border-line bg-raised px-2.5 py-2 font-sans text-[length:var(--fs2)] leading-[18px]">
      <span className="mt-0.5 flex text-fg3"><Icon name="comment" size={14} /></span>
      <span className="min-w-0 flex-1 whitespace-pre-wrap">{c.text}</span>
      <Chip tone={c.sent ? 'neutral' : 'accent'}>{c.sent ? t('comments.sent') : t('comments.unsent')}</Chip>
      <button type="button" aria-label={t('comments.remove')} title={t('comments.remove')} onClick={onRemove} className="flex text-fg3 hover:text-fg"><Icon name="x" size={13} /></button>
    </div>
  );
}

function NoteEditor({ onSave, onCancel }: { onSave(text: string): void; onCancel(): void }) {
  const [text, setText] = useState('');
  return (
    <div className="my-1.5 ml-[100px] mr-3 flex max-w-[640px] flex-col gap-2 rounded-[calc(var(--radius-card)-2px)] border border-accent-fg bg-raised p-2 font-sans">
      <textarea
        rows={2}
        autoFocus
        aria-label={t('comments.editorLabel')}
        placeholder={t('comments.placeholder')}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (isConfirmKey(e.nativeEvent) && text.trim()) {
            e.preventDefault();
            onSave(text);
          }
          if (e.key === 'Escape') onCancel();
        }}
        className="block w-full resize-none border-0 bg-transparent p-0 text-[length:var(--fs)] text-fg outline-0"
      />
      <div className="flex items-center gap-2">
        <Button small kind="primary" hint={keyHint('enter')} disabled={!text.trim()} onClick={() => onSave(text)}>{t('comments.add')}</Button>
        <Button small kind="ghost" onClick={onCancel}>{t('common.cancel')}</Button>
      </div>
    </div>
  );
}

function Diff({ taskId, file, refresh, comments, onSend, sendState, canComment }: {
  canComment: boolean; taskId: string; file: ChangedFile; refresh: unknown; comments: Comment[]; onSend(): void; sendState: { count: number; can: boolean; busy: boolean; agent: string };
}) {
  const [lines, setLines] = useState<DiffLine[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null); // 正在哪一行上写批注
  useEffect(() => {
    let stale = false;
    setLines(null);
    void (async () => {
      const diff = await (await hostFor(taskId)).query('workspace.diff', { taskId, path: file.path }).then((r) => r.data.diff, () => '');
      if (!stale) setLines(parseDiff(diff));
    })();
    return () => {
      stale = true;
    };
  }, [taskId, file.path, refresh]);

  const mine = comments.filter((c) => c.path === file.path);
  // 删掉的行批在旧行号上，别的批在新行号上
  const anchor = (l: DiffLine) => (l.kind === 'del' ? { side: 'old' as const, line: l.old! } : { side: 'new' as const, line: l.neu! });
  const lineKey = (l: DiffLine) => { const a = anchor(l); return `${a.side}:${a.line}`; };
  const ln = (n: number | undefined) => <span className="w-[34px] shrink-0 select-none pr-2 text-right text-fg3">{n ?? ''}</span>;
  return (
    <div className="mx-3 mb-3 flex min-w-0 shrink-0 flex-col overflow-hidden rounded-ctrl border border-line bg-surface @3xl:flex-[999_1_420px]">
      <div className="flex min-h-10 flex-wrap items-center gap-2 border-b border-line px-3 py-1">
        <Mono className="min-w-0 truncate">{file.path}</Mono>
        <Stat add={file.additions} del={file.deletions} />
        <span className="flex-1" />
        {sendState.count > 0 && (
          <Button small icon="comment" disabled={!sendState.can || sendState.busy} title={sendState.can ? undefined : t('comments.cannotSend', { agent: sendState.agent })} onClick={onSend}>
            {t('comments.send', { n: sendState.count, agent: sendState.agent })}
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto py-2 font-mono text-xs leading-5">
        {!lines ? (
          <p className="m-0 px-3 font-sans text-fg3">{t('changes.loading')}</p>
        ) : !lines.length ? (
          <p className="m-0 px-3 font-sans text-fg3">{t('changes.noText')}</p>
        ) : (
          lines.map((l, i) => {
            if (l.kind === 'hunk') return <div key={i} className="bg-surface px-3 py-0.5 text-fg3">{l.text}</div>;
            const k = lineKey(l);
            const notes = mine.filter((c) => `${c.side}:${c.line}` === k);
            return (
              <div key={i}>
                <div className={`group relative flex w-max min-w-full ${l.kind === 'add' ? 'bg-add-bg' : l.kind === 'del' ? 'bg-del-bg' : ''}`}>
                  {/* 鼠标移到行上，行号左边出现「+」，点了在这一行写批注 */}
                  {canComment && <button type="button" aria-label={t('comments.addOnLine')} title={t('comments.addOnLine')} onClick={() => setEditing(k)} className="absolute left-0.5 top-0.5 hidden size-4 items-center justify-center rounded-[3px] bg-accent text-on-accent group-hover:flex focus-visible:flex">
                    <Icon name="plus" size={11} />
                  </button>}
                  {ln(l.old)}
                  {ln(l.neu)}
                  <span className={`w-4 shrink-0 select-none text-center ${l.kind === 'add' ? 'text-green' : l.kind === 'del' ? 'text-red' : ''}`}>{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''}</span>
                  <span className="whitespace-pre pr-3">{l.text}</span>
                </div>
                {notes.map((c) => <Note key={c.id} c={c} onRemove={() => removeComment(taskId, c.id)} />)}
                {canComment && editing === k && (
                  <NoteEditor
                    onCancel={() => setEditing(null)}
                    onSave={(text) => {
                      addComment(taskId, { path: file.path, ...anchor(l), code: l.text, text: text.trim() });
                      setEditing(null);
                    }}
                  />
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

const small = (text: string) => <h3 className="m-0 mb-1.5 text-[length:var(--fs2)] font-semibold text-fg2">{text}</h3>;
const kv = (k: string, v: ReactNode) => (
  <div className="flex min-h-6 items-baseline gap-2.5">
    <span className="w-11 shrink-0 text-[length:var(--fs2)] text-fg3">{k}</span>
    <span className="min-w-0 break-words">{v}</span>
  </div>
);

type Send = { can: boolean; run(text: string): Promise<{ ok: true } | { ok: false; message: string }> };

function Finish({ task, workspace, changes, onDone, agentLabel, send }: { task: Task; workspace: Workspace | null; changes: Changes | null; onDone(): void; agentLabel: string; send: Send }) {
  const [action, setAction] = useState<FinishAction>('merge');
  const [method, setMethod] = useState<'squash' | 'merge'>('squash');
  const [message, setMessage] = useState(task.title);
  const [deleteBranch, setDeleteBranch] = useState(true);
  const [deleteRemote, setDeleteRemote] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leftover, setLeftover] = useState<string | null>(null);
  // 合并冲突：冲突的文件从事件里来；可以一键整理成一段话交给 agent
  const conflicts = useStore((s) => s.conflicts[task.id]);
  const [handedOff, setHandedOff] = useState(false);
  const [handing, setHanding] = useState(false);
  const handOff = async () => {
    if (!conflicts) return;
    setHanding(true);
    const base = workspace?.baseBranch ?? t('finish.baseFallback');
    const r = await send.run(t('conflict.prompt', { base, files: conflicts.map((f) => `- ${f}`).join('\n') }));
    setHanding(false);
    if (r.ok) setHandedOff(true);
    else setError(r.message);
  };
  // agent 起草好了，就填进提交说明里（人还可以再改）
  const draft = useStore((s) => s.drafts[task.id]);
  const [drafting, setDrafting] = useState(false);
  // 刷新过页面的话，之前起草的在 Host 那里还有一份
  useEffect(() => {
    void useStore.getState().loadDraft(task.id);
  }, [task.id]);
  useEffect(() => {
    if (draft) {
      setMessage(draft);
      setDrafting(false);
    }
  }, [draft]);
  const askDraft = async () => {
    setError(null);
    setDrafting(true);
    const r = await (await hostFor(task.id)).command('run.draftCommit', { taskId: task.id });
    if (!r.ok) {
      setDrafting(false);
      setError(r.message);
    }
  };

  const run = async (a: FinishAction) => {
    if (a === 'discard' && !confirming) return setConfirming(true);
    setBusy(true);
    setError(null);
    const r = await (await hostFor(task.id)).command('run.finish', { taskId: task.id, action: a, method, message, ...(a === 'merge' && !deleteBranch ? { keepBranch: true } : {}), ...(a === 'merge' && deleteRemote && changes?.remoteBranch ? { deleteRemote: true } : {}) });
    setBusy(false);
    setConfirming(false);
    // 冲突时下面有专门的说明和按钮，不再重复显示错误
    if (!r.ok) {
      setError(r.code === 'conflict' ? null : r.message);
      setHandedOff(false);
    } else {
      setLeftover(r.data.leftover);
      setRemoteError(r.data.remoteError ?? null);
    }
    onDone();
  };

  const finished = workspace && workspace.status !== 'active';
  const result: Record<Workspace['status'], string> = {
    merged: t('finish.resultMerged', { base: workspace?.baseBranch ?? '' }),
    kept: workspace?.branch ? t('finish.resultKept', { branch: workspace.branch }) : t('finish.resultDone'),
    discarded: t('finish.resultDiscarded'),
    pr: '',
    active: '',
  };
  const device = useStore((s) => s.device);
  const closed = task.status === 'done' || task.status === 'cancelled';
  const plain = !workspace || workspace.mode === 'in_place'; // 没有分支可合并
  const base = workspace?.baseBranch ?? t('finish.baseFallback');

  // 合并这个选项下面那行说明：项目目录能不能直接合并
  const mergeDesc = changes?.onBase === false
    ? t('finish.mergeNotOnBase', { base })
    : changes?.repoClean === false
      ? t('finish.mergeDirty')
      : t('finish.mergeClean');
  const options: { id: FinishAction; name: string; desc: string; warn?: boolean; disabled?: boolean }[] = [
    { id: 'merge', name: t('finish.merge', { base }), desc: mergeDesc, warn: changes?.onBase === false || changes?.repoClean === false },
    {
      id: 'pr',
      name: t('finish.pr'),
      desc: !changes?.remote ? t('finish.prNoRemote') : device?.gh.installed ? t('finish.prDesc') : t('finish.prNoGh'),
      disabled: !changes?.remote,
    },
    { id: 'keep', name: t('finish.keep'), desc: t('finish.keepDesc', { branch: workspace?.branch ?? '' }) },
    { id: 'discard', name: t('finish.discard'), desc: t('finish.discardDesc') },
  ];
  // 提交那一行：几次提交，加上工作区里还有没有没提交的（合并和保留分支时会先提交掉）
  const commits = !changes
    ? '…'
    : changes.commits
      ? t('finish.commits', { n: changes.commits }) + (changes.uncommitted ? t('finish.uncommitted') : '')
      : changes.uncommitted
        ? t('finish.onlyUncommitted')
        : t('finish.noCommits');

  return (
    <aside aria-label={t('finish.title')} className="box-border flex shrink-0 flex-col gap-3.5 border-t border-line p-4 @3xl:flex-[1_1_290px] @3xl:border-l @3xl:border-t-0">
      <h2 className="m-0 text-[length:var(--fs)] font-semibold">{t('finish.title')}</h2>
      {workspace?.status === 'active' && workspace.mode === 'worktree' && (
        <div className="flex flex-col rounded-[calc(var(--radius-card)-2px)] border border-line bg-surface px-2.5 py-1.5">
          {kv(t('finish.branch'), <Mono>{workspace.branch}</Mono>)}
          {kv(t('finish.base'), <><Mono>{workspace.baseBranch ?? '—'}</Mono><span className="text-[length:var(--fs2)] text-fg3">　{changes?.baseAhead ? t('finish.baseAhead', { n: changes.baseAhead }) : t('finish.baseSame')}</span></>)}
          {kv(t('finish.commitsLabel'), commits)}
        </div>
      )}
      {finished || closed ? (
        workspace?.status === 'pr' ? (
          <p className="m-0 break-words text-fg2">
            {tr('finish.resultPr', { branch: <Mono>{workspace.branch}</Mono> })}
            {workspace.prUrl && <> <a href={workspace.prUrl} target="_blank" rel="noreferrer noopener" className="text-accent-fg underline underline-offset-2">{/\/pull\/\d+/.test(workspace.prUrl) ? t('finish.openPr') : t('finish.createPr')}</a></>}
          </p>
        ) : (
          <p className="m-0 text-fg2">{finished ? result[workspace.status] : t('finish.closed')}</p>
        )
      ) : task.status !== 'in_review' ? (
        <p className="m-0 text-[length:var(--fs2)] text-fg3">{task.status === 'backlog' ? t('finish.notStarted') : t('finish.working', { agent: agentLabel })}</p>
      ) : plain ? (
        <>
          <p className="m-0 text-[length:var(--fs2)] text-fg3">{workspace ? t('finish.inPlace') : t('finish.noWorkspace')}</p>
          <Button kind="primary" icon="check" disabled={busy} onClick={() => void run('keep')}>{t('finish.markDone')}</Button>
        </>
      ) : (
        <>
          <div className="overflow-hidden rounded-[calc(var(--radius-card)-2px)] border border-line">
            {options.map((o, i) => (
              <label key={o.id} className={`flex gap-2.5 px-2.5 py-2 ${i ? 'border-t border-line' : ''} ${action === o.id ? 'bg-accent-soft' : ''} ${o.disabled ? 'opacity-55' : 'cursor-pointer'}`}>
                <input type="radio" name="finish" checked={action === o.id} disabled={o.disabled} onChange={() => { setAction(o.id); setConfirming(false); }} className="mt-[3px] accent-accent" />
                <span className="flex min-w-0 flex-col">
                  <span className={action === o.id ? 'font-semibold' : ''}>{o.name}</span>
                  <span className={`text-[length:var(--fs2)] leading-[17px] ${o.warn ? 'text-amber' : action === o.id ? 'text-fg2' : 'text-fg3'}`}>{o.desc}</span>
                </span>
              </label>
            ))}
          </div>
          {action === 'merge' && (
            <div>
              {small(t('finish.method'))}
              <Popup<'squash' | 'merge'> block label={t('finish.method')} value={method} onChange={setMethod} options={[{ value: 'squash', label: t('finish.squash') }, { value: 'merge', label: t('finish.mergeCommit') }]} />
            </div>
          )}
          {action !== 'discard' && (
            <div>
              <div className="mb-1.5 flex items-center gap-2">
                <label htmlFor="commit-message" className="flex-1 text-[length:var(--fs2)] font-semibold text-fg2">{t('finish.message')}</label>
                <button type="button" title={t('finish.draftHint', { agent: agentLabel })} disabled={drafting} onClick={() => void askDraft()} className="rounded-ctrl text-[length:var(--fs2)] text-accent-fg hover:underline disabled:text-fg3 disabled:no-underline">
                  {drafting ? t('finish.drafting', { agent: agentLabel }) : t('finish.draft', { agent: agentLabel })}
                </button>
              </div>
              <textarea id="commit-message" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} className="block w-full resize-y rounded-ctrl border border-line bg-field px-2.5 py-1.5 text-fg outline-0" />
            </div>
          )}
          {action === 'merge' && (
            <div>
              {small(t('finish.cleanup'))}
              <label className="flex min-h-6 items-center gap-2 text-fg3">
                <input type="checkbox" checked disabled className="m-0 accent-accent" />
                <span>{t('finish.deleteWorktree')}</span>
              </label>
              <label className="flex min-h-6 cursor-pointer items-center gap-2">
                <input type="checkbox" checked={deleteBranch} onChange={(e) => setDeleteBranch(e.target.checked)} className="m-0 accent-accent" />
                <span className="min-w-0">{tr('finish.deleteBranch', { branch: <Mono>{workspace.branch}</Mono> })}</span>
              </label>
              {/* 有远端才显示；远端上没有这个分支（没推过）时不能勾。默认不勾：远端是大家共用的 */}
              {changes?.remote && (
                <label className={`flex min-h-6 items-center gap-2 ${changes.remoteBranch ? 'cursor-pointer' : 'text-fg3'}`}>
                  <input type="checkbox" checked={deleteRemote && changes.remoteBranch} disabled={!changes.remoteBranch} onChange={(e) => setDeleteRemote(e.target.checked)} className="m-0 accent-accent" />
                  <span>{t('finish.deleteRemote')}</span>
                  {!changes.remoteBranch && <span className="text-[length:var(--fs2)]">{t('finish.noRemoteBranch')}</span>}
                </label>
              )}
            </div>
          )}
          {action === 'merge' && changes && !changes.files.length && <p className="m-0 text-[length:var(--fs2)] text-fg3">{t('finish.nothing')}</p>}
          {action === 'merge' && (
            <Button kind="primary" icon="merge" disabled={busy || !changes?.files.length} onClick={() => void run('merge')}>{busy ? t('common.working') : t('finish.mergeButton')}</Button>
          )}
          {action === 'pr' && (
            <Button kind="primary" icon="pr" disabled={busy || !changes?.remote} onClick={() => void run('pr')}>{busy ? t('common.working') : t('finish.prButton')}</Button>
          )}
          {action === 'keep' && (
            <Button kind="primary" icon="branch" disabled={busy} onClick={() => void run('keep')}>{busy ? t('common.working') : t('finish.keepButton')}</Button>
          )}
          {action === 'discard' && (
            <Button kind="danger" icon="trash" disabled={busy} onClick={() => void run('discard')}>{busy ? t('common.working') : confirming ? t('finish.discardConfirm') : t('finish.discardButton')}</Button>
          )}
        </>
      )}
      {conflicts && task.status === 'in_review' && workspace?.status === 'active' && (
        <div role="alert" className="flex flex-col gap-2 rounded-[calc(var(--radius-card)-2px)] border border-line bg-red-soft px-2.5 py-2 text-[length:var(--fs2)]">
          <span className="text-red">{t('conflict.title', { base: workspace.baseBranch ?? t('finish.baseFallback') })}</span>
          <span className="flex flex-col gap-0.5 font-mono text-xs text-fg2">
            {conflicts.slice(0, 8).map((f) => <span key={f} className="break-all">{f}</span>)}
            {conflicts.length > 8 && <span className="font-sans">{t('conflict.more', { n: conflicts.length - 8 })}</span>}
          </span>
          {handedOff ? (
            <span className="text-fg2">{t('conflict.sent', { agent: agentLabel })}</span>
          ) : send.can ? (
            <Button small kind="primary" icon="merge" disabled={handing} className="self-start" onClick={() => void handOff()}>{handing ? t('common.working') : t('conflict.handOff', { agent: agentLabel })}</Button>
          ) : (
            <span className="text-fg3">{t('conflict.cantSend', { agent: agentLabel })}</span>
          )}
        </div>
      )}
      {leftover && <p className="m-0 break-all text-[length:var(--fs2)] text-fg3">{tr('finish.leftover', { path: <Mono>{leftover}</Mono> })}</p>}
      {remoteError && <p className="m-0 break-words text-[length:var(--fs2)] text-amber">{t('finish.remoteFailed', { reason: remoteError })}</p>}
      {error && <p role="alert" className="m-0 text-[length:var(--fs2)] text-red">{error}</p>}
    </aside>
  );
}

// canOperate：能收尾（发起人、设备主人）；canComment：能把批注发回会话（协作成员也能）
export function ChangesTab({ task, workspace, changes, refresh, onDone, agentLabel, send, canOperate, canComment = canOperate, onContinue }: {
  canOperate: boolean; canComment?: boolean; onContinue(): void;
  task: Task; workspace: Workspace | null; changes: Changes | null; refresh: unknown; onDone(): void; agentLabel: string;
  send: { can: boolean; run(text: string): Promise<{ ok: true } | { ok: false; message: string }> };
}) {
  const [choosing, setChoosing] = useState(false);
  const reviewing = canOperate && task.status === 'in_review';
  const showOptions = reviewing && choosing;
  useEffect(() => { if (!reviewing) setChoosing(false); }, [reviewing]);
  const [selected, setSelected] = useState<string | null>(null);
  const comments = useComments(task.id);
  const unsent = comments.filter((c) => !c.sent);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  // 把还没发回的批注合成一段话，发到会话里；agent 开始改，任务回到进行中
  const sendComments = async () => {
    setSending(true);
    const r = await send.run(commentsMessage(unsent));
    setSending(false);
    setSendError(r.ok ? null : r.message);
    if (r.ok) markSent(task.id, unsent.map((c) => c.id));
  };
  const files = changes?.files ?? [];
  const file = files.find((f) => f.path === selected) ?? files[0];
  const mark = { added: 'changes.added', deleted: 'changes.deleted', renamed: 'changes.renamed', modified: null } as const;

  return (
    // 审阅和收尾分两步。切换时保留文件、滚动位置、批注和提交信息；第一步绝不直接合并。
    <div className="@container flex min-h-0 flex-1 flex-col">
      {showOptions && <div className="shrink-0 px-2 py-2">
        <Button kind="ghost" icon="left" onClick={() => setChoosing(false)}>{t('desk.backChanges')}</Button>
      </div>}
      <div className={showOptions ? 'hidden' : 'flex min-h-0 flex-1 flex-col overflow-y-auto @3xl:flex-row @3xl:flex-wrap'}>
        <div className="box-border flex shrink-0 flex-col gap-0.5 border-line px-2 py-3 @3xl:flex-[1_1_200px] @3xl:border-b-0 @3xl:border-r">
          <div className="px-2 pb-1.5 text-[length:var(--fs2)] font-medium text-fg">
            {t('changes.files', { n: files.length })}　<Stat add={changes?.additions ?? 0} del={changes?.deletions ?? 0} />
          </div>
          {workspace?.mode === 'worktree' && workspace.status === 'active' && <p className="m-0 truncate px-2 pb-2 text-xs text-fg3">{t('desk.compare', { base: workspace.baseBranch ?? workspace.baseCommit?.slice(0, 8) ?? '—' })}</p>}
          {workspace?.mode === 'in_place' && workspace.status === 'active' && workspace.baseCommit && (
            <p className="m-0 px-2 pb-1.5 text-[11px] leading-4 text-fg3">{t('changes.inPlaceNote')}</p>
          )}
          {files.map((f) => {
            const m = mark[f.status];
            return (
              <button key={f.path} type="button" title={f.path} data-comments={comments.filter((c) => c.path === f.path && !c.sent).length || undefined} aria-current={f === file ? 'true' : undefined} onClick={() => setSelected(f.path)} className={`flex items-center gap-2 rounded-ctrl px-2 text-left text-[length:var(--fs2)] min-h-[34px] ${f === file ? 'bg-accent-soft font-semibold text-fg' : 'text-fg2 hover:text-fg'}`}>
                <span className="flex text-fg3"><Icon name="file" size={14} /></span>
                <span className="min-w-0 flex-1 truncate">{f.path}</span>
                {comments.some((c) => c.path === f.path && !c.sent) && <span className="flex text-accent-fg" title={t('comments.hasUnsent')}><Icon name="comment" size={12} /></span>}
                {m && <span className={f.status === 'deleted' ? 'text-red' : 'text-green'}>{t(m)}</span>}
                <Stat add={f.additions} del={f.deletions} />
              </button>
            );
          })}
        </div>
        {file ? (
          <Diff canComment={canComment} taskId={task.id} file={file} refresh={refresh} comments={comments} onSend={() => void sendComments()} sendState={{ count: unsent.length, can: send.can, busy: sending, agent: agentLabel }} />
        ) : (
          <div className="flex min-w-0 shrink-0 items-start p-4 text-fg3 @3xl:flex-[999_1_420px]">
            {!workspace ? t('changes.noWorkspace') : workspace.status !== 'active' ? t('changes.finished') : !workspace.baseCommit ? t('changes.notGit') : t('changes.none')}
          </div>
        )}
        {sendError && <p role="alert" className="m-0 w-full border-t border-line px-3 py-1.5 text-[length:var(--fs2)] text-red">{sendError}</p>}
      </div>
      {canOperate && <div className={reviewing && !choosing ? 'hidden' : showOptions ? 'min-h-0 flex-1 overflow-y-auto' : 'max-h-[40%] overflow-y-auto'}>
        <Finish task={task} workspace={workspace} changes={changes} onDone={onDone} agentLabel={agentLabel} send={send} />
      </div>}
      {reviewing && !choosing && <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-queue px-4 py-3">
        {workspace?.mode === 'worktree' && !!files.length && <p className="w-full pb-1 text-xs text-fg3">{t('desk.checkMerge', { base: workspace.baseBranch ?? t('finish.baseFallback') })}</p>}
        {send.can && <Button kind="ghost" onClick={onContinue}>{t('desk.continue')}</Button>}
        <Button kind="primary" title={t('desk.finishOptions')} onClick={() => setChoosing(true)}>{t(workspace?.mode === 'worktree' && files.length ? 'desk.merge' : 'desk.finish')}</Button>
      </div>}
    </div>
  );
}
