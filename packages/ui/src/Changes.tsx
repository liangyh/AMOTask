import { useEffect, useState, type ReactNode } from 'react';
import type { ChangedFile, FinishAction, QueryResult, Task, Workspace } from '@amotask/protocol';
import { host, isMac } from './host';
import { t, tr } from './i18n';
import { useStore } from './store';
import { Button, Icon, Mono, Popup } from './ui';

// 「改动」标签页，照设计稿的 review：左边文件列表，中间 diff，右边收尾。
// 改动是向 Host 查出来的（Host 调 git），界面自己不碰文件系统。

export type Changes = QueryResult<'workspace.changes'>;

// 取任务的工作区和改动。refresh 变了就重新取（比如 agent 又干完一轮）。
export function useChanges(taskId: string, refresh: unknown): { workspace: Workspace | null; changes: Changes | null; problem: string | null; reload(): void } {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [changes, setChanges] = useState<Changes | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let stale = false;
    void (async () => {
      const h = await host();
      const [w, c, pr] = await Promise.all([
        h.query('workspace.get', { taskId }),
        h.query('workspace.changes', { taskId }),
        h.query('workspace.problem', { taskId }).then((r) => r.data, () => ({ reason: null })),
      ]);
      if (stale) return;
      setWorkspace(w.data);
      setChanges(c.data);
      setProblem(pr.reason);
    })();
    return () => {
      stale = true;
    };
  }, [taskId, refresh, tick]);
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

function Diff({ taskId, file, refresh }: { taskId: string; file: ChangedFile; refresh: unknown }) {
  const [lines, setLines] = useState<DiffLine[] | null>(null);
  useEffect(() => {
    let stale = false;
    setLines(null);
    void (async () => {
      const r = await (await host()).query('workspace.diff', { taskId, path: file.path });
      if (!stale) setLines(parseDiff(r.data.diff));
    })();
    return () => {
      stale = true;
    };
  }, [taskId, file.path, refresh]);

  const ln = (n: number | undefined) => <span className="w-[34px] shrink-0 select-none pr-2 text-right text-fg3">{n ?? ''}</span>;
  return (
    <div className="flex min-w-0 flex-[999_1_420px] flex-col">
      <div className="flex min-h-10 flex-wrap items-center gap-2 border-b border-line px-3 py-1">
        <Mono className="min-w-0 truncate">{file.path}</Mono>
        <Stat add={file.additions} del={file.deletions} />
      </div>
      <div className="min-h-0 flex-1 overflow-auto py-2 font-mono text-xs leading-5">
        {!lines ? (
          <p className="m-0 px-3 font-sans text-fg3">{t('changes.loading')}</p>
        ) : !lines.length ? (
          <p className="m-0 px-3 font-sans text-fg3">{t('changes.noText')}</p>
        ) : (
          lines.map((l, i) =>
            l.kind === 'hunk' ? (
              <div key={i} className="bg-surface px-3 py-0.5 text-fg3">{l.text}</div>
            ) : (
              <div key={i} className={`flex w-max min-w-full ${l.kind === 'add' ? 'bg-add-bg' : l.kind === 'del' ? 'bg-del-bg' : ''}`}>
                {ln(l.old)}
                {ln(l.neu)}
                <span className={`w-4 shrink-0 select-none text-center ${l.kind === 'add' ? 'text-green' : l.kind === 'del' ? 'text-red' : ''}`}>{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''}</span>
                <span className="whitespace-pre pr-3">{l.text}</span>
              </div>
            ),
          )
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

function Finish({ task, workspace, changes, onDone, agentLabel }: { task: Task; workspace: Workspace | null; changes: Changes | null; onDone(): void; agentLabel: string }) {
  const [action, setAction] = useState<FinishAction>('merge');
  const [method, setMethod] = useState<'squash' | 'merge'>('squash');
  const [message, setMessage] = useState(task.title);
  const [deleteBranch, setDeleteBranch] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leftover, setLeftover] = useState<string | null>(null);
  // agent 起草好了，就填进提交说明里（人还可以再改）
  const draft = useStore((s) => s.drafts[task.id]);
  const [drafting, setDrafting] = useState(false);
  useEffect(() => {
    if (draft) {
      setMessage(draft);
      setDrafting(false);
    }
  }, [draft]);
  const askDraft = async () => {
    setError(null);
    setDrafting(true);
    const r = await (await host()).command('run.draftCommit', { taskId: task.id });
    if (!r.ok) {
      setDrafting(false);
      setError(r.message);
    }
  };

  const run = async (a: FinishAction) => {
    if (a === 'discard' && !confirming) return setConfirming(true);
    setBusy(true);
    setError(null);
    const r = await (await host()).command('run.finish', { taskId: task.id, action: a, method, message, ...(a === 'merge' && !deleteBranch ? { keepBranch: true } : {}) });
    setBusy(false);
    setConfirming(false);
    if (!r.ok) setError(r.message);
    else setLeftover(r.data.leftover);
    onDone();
  };

  const finished = workspace && workspace.status !== 'active';
  const result: Record<Workspace['status'], string> = {
    merged: t('finish.resultMerged', { base: workspace?.baseBranch ?? '' }),
    kept: workspace?.branch ? t('finish.resultKept', { branch: workspace.branch }) : t('finish.resultDone'),
    discarded: t('finish.resultDiscarded'),
    active: '',
  };
  const closed = task.status === 'done' || task.status === 'cancelled';
  const plain = !workspace || workspace.mode === 'in_place'; // 没有分支可合并
  const base = workspace?.baseBranch ?? t('finish.baseFallback');

  // 合并这个选项下面那行说明：项目目录能不能直接合并
  const mergeDesc = changes?.onBase === false
    ? t('finish.mergeNotOnBase', { base })
    : changes?.repoClean === false
      ? t('finish.mergeDirty')
      : t('finish.mergeClean');
  const options: { id: FinishAction; name: string; desc: string; warn?: boolean }[] = [
    { id: 'merge', name: t('finish.merge', { base }), desc: mergeDesc, warn: changes?.onBase === false || changes?.repoClean === false },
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
    <aside aria-label={t('finish.title')} className="box-border flex flex-[1_1_290px] flex-col gap-3.5 border-l border-line p-4">
      <h2 className="m-0 text-[length:var(--fs)] font-semibold">{t('finish.title')}</h2>
      {workspace?.status === 'active' && workspace.mode === 'worktree' && (
        <div className="flex flex-col rounded-[calc(var(--radius-card)-2px)] border border-line bg-surface px-2.5 py-1.5">
          {kv(t('finish.branch'), <Mono>{workspace.branch}</Mono>)}
          {kv(t('finish.base'), <><Mono>{workspace.baseBranch ?? '—'}</Mono><span className="text-[length:var(--fs2)] text-fg3">　{changes?.baseAhead ? t('finish.baseAhead', { n: changes.baseAhead }) : t('finish.baseSame')}</span></>)}
          {kv(t('finish.commitsLabel'), commits)}
        </div>
      )}
      {finished || closed ? (
        <p className="m-0 text-fg2">{finished ? result[workspace.status] : t('finish.closed')}</p>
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
              <label key={o.id} className={`flex cursor-pointer gap-2.5 px-2.5 py-2 ${i ? 'border-t border-line' : ''} ${action === o.id ? 'bg-accent-soft' : ''}`}>
                <input type="radio" name="finish" checked={action === o.id} onChange={() => { setAction(o.id); setConfirming(false); }} className="mt-[3px] accent-accent" />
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
            </div>
          )}
          {action === 'merge' && changes && !changes.files.length && <p className="m-0 text-[length:var(--fs2)] text-fg3">{t('finish.nothing')}</p>}
          {action === 'merge' && (
            <Button kind="primary" icon="merge" disabled={busy || !changes?.files.length} onClick={() => void run('merge')}>{busy ? t('common.working') : t('finish.mergeButton')}</Button>
          )}
          {action === 'keep' && (
            <Button kind="primary" icon="branch" disabled={busy} onClick={() => void run('keep')}>{busy ? t('common.working') : t('finish.keepButton')}</Button>
          )}
          {action === 'discard' && (
            <Button kind="danger" icon="trash" disabled={busy} onClick={() => void run('discard')}>{busy ? t('common.working') : confirming ? t('finish.discardConfirm') : t('finish.discardButton')}</Button>
          )}
        </>
      )}
      {leftover && <p className="m-0 break-all text-[length:var(--fs2)] text-fg3">{tr('finish.leftover', { path: <Mono>{leftover}</Mono> })}</p>}
      {error && <p role="alert" className="m-0 text-[length:var(--fs2)] text-red">{error}</p>}
    </aside>
  );
}

export function ChangesTab({ task, workspace, changes, refresh, onDone, agentLabel }: { task: Task; workspace: Workspace | null; changes: Changes | null; refresh: unknown; onDone(): void; agentLabel: string }) {
  const [selected, setSelected] = useState<string | null>(null);
  const files = changes?.files ?? [];
  const file = files.find((f) => f.path === selected) ?? files[0];
  const mark = { added: 'changes.added', deleted: 'changes.deleted', renamed: 'changes.renamed', modified: null } as const;

  return (
    <div className="flex min-h-0 flex-1 flex-wrap overflow-y-auto">
      <div className="box-border flex flex-[1_1_200px] flex-col gap-0.5 border-r border-line px-2 py-3">
        <div className="px-2 pb-1.5 text-[length:var(--fs2)] text-fg3">
          {t('changes.files', { n: files.length })}　<Stat add={changes?.additions ?? 0} del={changes?.deletions ?? 0} />
        </div>
        {workspace?.mode === 'in_place' && workspace.status === 'active' && workspace.baseCommit && (
          <p className="m-0 px-2 pb-1.5 text-[11px] leading-4 text-fg3">{t('changes.inPlaceNote')}</p>
        )}
        {files.map((f) => {
          const m = mark[f.status];
          return (
            <button key={f.path} type="button" title={f.path} aria-current={f === file ? 'true' : undefined} onClick={() => setSelected(f.path)} className={`flex items-center gap-2 rounded-ctrl px-2 text-left text-[length:var(--fs2)] ${isMac ? 'min-h-7' : 'min-h-8'} ${f === file ? 'bg-sel text-fg' : 'text-fg2 hover:text-fg'}`}>
              <span className="flex text-fg3"><Icon name="file" size={14} /></span>
              <span className="min-w-0 flex-1 truncate">{f.path}</span>
              {m && <span className={f.status === 'deleted' ? 'text-red' : 'text-green'}>{t(m)}</span>}
              <span className={`whitespace-nowrap ${f === file ? 'text-fg2' : 'text-fg3'}`}>+{f.additions} −{f.deletions}</span>
            </button>
          );
        })}
      </div>
      {file ? (
        <Diff taskId={task.id} file={file} refresh={refresh} />
      ) : (
        <div className="flex min-w-0 flex-[999_1_420px] items-start p-4 text-fg3">
          {!workspace ? t('changes.noWorkspace') : workspace.status !== 'active' ? t('changes.finished') : !workspace.baseCommit ? t('changes.notGit') : t('changes.none')}
        </div>
      )}
      <Finish task={task} workspace={workspace} changes={changes} onDone={onDone} agentLabel={agentLabel} />
    </div>
  );
}
