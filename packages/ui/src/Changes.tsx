import { useEffect, useState } from 'react';
import type { ChangedFile, FinishAction, QueryResult, Task, Workspace } from '@amotask/protocol';
import { host } from './host';
import { useStore } from './store';
import { Button, Icon } from './ui';

// 「改动」标签页：左边文件列表，中间 diff，右边收尾。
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
      const [w, c, pr] = await Promise.all([h.query('workspace.get', { taskId }), h.query('workspace.changes', { taskId }), h.query('workspace.problem', { taskId })]);
      if (stale) return;
      setWorkspace(w.data);
      setChanges(c.data);
      setProblem(pr.data.reason);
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

  const bg = { add: 'bg-[color-mix(in_srgb,var(--green-dot)_16%,transparent)]', del: 'bg-[color-mix(in_srgb,var(--red)_16%,transparent)]', ctx: '', hunk: 'bg-surface text-fg3' };
  return (
    <div className="flex min-w-0 flex-[999_1_420px] flex-col">
      <div className="flex min-h-10 items-center gap-2 border-b border-line px-3 py-1">
        <span className="min-w-0 truncate font-mono text-xs">{file.path}</span>
        <span className="whitespace-nowrap text-xs"><span className="text-green">+{file.additions}</span> <span className="text-red">−{file.deletions}</span></span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto py-2 font-mono text-xs leading-5">
        {!lines ? (
          <p className="m-0 px-3 font-sans text-fg3">正在读取…</p>
        ) : !lines.length ? (
          <p className="m-0 px-3 font-sans text-fg3">这个文件没有可显示的文本改动。</p>
        ) : (
          lines.map((l, i) =>
            l.kind === 'hunk' ? (
              <div key={i} className={`px-3 py-0.5 ${bg.hunk}`}>{l.text}</div>
            ) : (
              <div key={i} className={`flex w-max min-w-full ${bg[l.kind]}`}>
                <span className="w-[42px] shrink-0 select-none pr-2 text-right text-fg3">{l.old ?? ''}</span>
                <span className="w-[42px] shrink-0 select-none pr-2 text-right text-fg3">{l.neu ?? ''}</span>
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

const ACTIONS: { id: FinishAction; name: (base: string) => string; desc: (w: Workspace) => string; button: string }[] = [
  { id: 'merge', name: (base) => `合并进 ${base}`, desc: (w) => `提交改动，合并进 ${w.baseBranch ?? '基线分支'}，然后删掉任务的 worktree 和分支`, button: '合并并清理' },
  { id: 'keep', name: () => '只保留分支', desc: (w) => `提交改动，删掉 worktree，分支 ${w.branch} 留着`, button: '保留分支并清理' },
  { id: 'discard', name: () => '丢弃', desc: () => '删掉 worktree 和分支，改动不保留，不能恢复', button: '丢弃改动' },
];

function Finish({ task, workspace, changes, onDone }: { task: Task; workspace: Workspace | null; changes: Changes | null; onDone(): void }) {
  const [action, setAction] = useState<FinishAction>('merge');
  const [method, setMethod] = useState<'squash' | 'merge'>('squash');
  const [message, setMessage] = useState(task.title);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leftover, setLeftover] = useState<string | null>(null);
  // agent 起草好了，就填进提交说明里（人还可以再改）
  const draft = useStore((s) => s.drafts[task.id]);
  useEffect(() => {
    if (draft) setMessage(draft);
  }, [draft]);
  const askDraft = async () => {
    setError(null);
    const r = await (await host()).command('run.draftCommit', { taskId: task.id });
    if (!r.ok) setError(r.message);
  };

  const run = async (a: FinishAction) => {
    if (a === 'discard' && !confirming) return setConfirming(true);
    setBusy(true);
    setError(null);
    const r = await (await host()).command('run.finish', { taskId: task.id, action: a, method, message });
    setBusy(false);
    setConfirming(false);
    if (!r.ok) setError(r.message);
    else setLeftover(r.data.leftover);
    onDone();
  };

  const kv = (k: string, v: string | null) => (
    <div className="flex min-h-6 items-baseline gap-2.5">
      <span className="w-11 shrink-0 text-xs text-fg3">{k}</span>
      <span className="min-w-0 break-all font-mono text-xs">{v ?? '—'}</span>
    </div>
  );
  const finished = workspace && workspace.status !== 'active';
  const result = { merged: `已合并进 ${workspace?.baseBranch ?? '基线分支'}，worktree 和分支已清理`, kept: workspace?.branch ? `改动留在分支 ${workspace.branch} 上，worktree 已清理` : '已完成', discarded: '改动已丢弃', active: '' };
  const closed = task.status === 'done' || task.status === 'cancelled';
  const plain = !workspace || workspace.mode === 'in_place'; // 没有分支可合并

  return (
    <aside aria-label="收尾" className="box-border flex flex-[1_1_290px] flex-col gap-3.5 border-l border-line p-4">
      <h2 className="m-0 text-[13px] font-semibold">收尾</h2>
      {workspace?.status === 'active' && (
        <div className="flex flex-col rounded-[8px] border border-line bg-surface px-2.5 py-1.5">
          {kv('方式', workspace.mode === 'worktree' ? '独立的 worktree' : '直接在项目目录里')}
          {kv('分支', workspace.branch)}
          {kv('基线', workspace.baseBranch)}
          {kv('目录', workspace.path)}
        </div>
      )}
      {finished || closed ? (
        <p className="m-0 text-fg2">{finished ? result[workspace.status] : '任务已经结束。'}</p>
      ) : task.status !== 'in_review' ? (
        <p className="m-0 text-xs text-fg3">{task.status === 'backlog' ? '任务还没开始。' : 'agent 还在干活。它做完、任务到了「待审阅」，就可以在这里收尾。'}</p>
      ) : plain ? (
        <>
          <p className="m-0 text-xs text-fg3">{workspace ? '这个任务是直接在项目目录里改的，没有任务分支，不需要合并：改动已经在项目目录里了。' : '这个任务没有选项目，没有工作区。'}</p>
          <Button kind="primary" disabled={busy} onClick={() => void run('keep')}>标记完成</Button>
        </>
      ) : (
        <>
          <div className="overflow-hidden rounded-[8px] border border-line">
            {ACTIONS.map((a, i) => (
              <label key={a.id} className={`flex cursor-pointer gap-2.5 px-2.5 py-2 ${i ? 'border-t border-line' : ''} ${action === a.id ? 'bg-accent-soft' : ''}`}>
                <input type="radio" name="finish" checked={action === a.id} onChange={() => { setAction(a.id); setConfirming(false); }} className="mt-1 accent-accent" />
                <span className="flex min-w-0 flex-col">
                  <span className={action === a.id ? 'font-semibold' : ''}>{a.name(workspace.baseBranch ?? '基线分支')}</span>
                  <span className={`text-xs leading-[17px] ${action === a.id ? 'text-fg2' : 'text-fg3'}`}>{a.desc(workspace)}</span>
                </span>
              </label>
            ))}
          </div>
          {action === 'merge' && (
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-fg2">合并方式</span>
              <select value={method} onChange={(e) => setMethod(e.target.value as 'squash' | 'merge')} className="h-7 rounded-ctrl border border-line bg-raised px-2 text-fg outline-0 [[data-platform=win]_&]:h-8">
                <option value="squash">压成一个提交（squash）</option>
                <option value="merge">保留任务分支上的提交（merge）</option>
              </select>
            </label>
          )}
          {action !== 'discard' && (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2">
                <label htmlFor="commit-message" className="flex-1 text-xs font-semibold text-fg2">提交说明</label>
                <button type="button" title="在对话里请 agent 根据改动写一条，写好后填到这里" onClick={() => void askDraft()} className="rounded-ctrl text-xs text-accent-fg hover:underline">让 agent 起草</button>
              </div>
              <textarea id="commit-message" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} className="block w-full resize-y rounded-ctrl border border-line bg-field px-2.5 py-1.5 text-fg outline-0" />
            </div>
          )}
          {action === 'merge' && changes && !changes.files.length && <p className="m-0 text-xs text-fg3">任务没有改动任何文件，没有东西可以合并。</p>}
          <Button kind={action === 'discard' ? 'secondary' : 'primary'} disabled={busy || (action === 'merge' && !changes?.files.length)} onClick={() => void run(action)} className={action === 'discard' ? 'text-red' : ''}>
            {busy ? '正在处理…' : confirming ? '确认丢弃，不能恢复' : ACTIONS.find((a) => a.id === action)!.button}
          </Button>
        </>
      )}
      {leftover && <p className="m-0 break-all text-xs text-fg3">工作区的目录没能删掉，可以手动删除：<span className="font-mono">{leftover}</span></p>}
      {error && <p className="m-0 text-xs text-red">{error}</p>}
    </aside>
  );
}

export function ChangesTab({ task, workspace, changes, refresh, onDone }: { task: Task; workspace: Workspace | null; changes: Changes | null; refresh: unknown; onDone(): void }) {
  const [selected, setSelected] = useState<string | null>(null);
  const files = changes?.files ?? [];
  const file = files.find((f) => f.path === selected) ?? files[0];
  const mark = { added: '新', deleted: '删', renamed: '改名', modified: '' };

  return (
    <div className="flex min-h-0 flex-1 flex-wrap overflow-y-auto">
      <div className="box-border flex flex-[1_1_200px] flex-col gap-0.5 border-r border-line px-2 py-3">
        <div className="px-2 pb-1.5 text-xs text-fg3">
          {files.length} 个文件　<span className="text-green">+{changes?.additions ?? 0}</span> <span className="text-red">−{changes?.deletions ?? 0}</span>
        </div>
        {workspace?.mode === 'in_place' && workspace.status === 'active' && workspace.baseCommit && (
          <p className="m-0 px-2 pb-1.5 text-[11px] leading-4 text-fg3">直接在项目目录里改的：这里是项目目录相对任务开始时那次提交的全部改动，开始前就有的未提交改动也算在内。</p>
        )}
        {files.map((f) => (
          <button key={f.path} type="button" title={f.path} aria-current={f === file ? 'true' : undefined} onClick={() => setSelected(f.path)} className={`flex min-h-7 items-center gap-2 rounded-ctrl px-2 text-left text-xs [[data-platform=win]_&]:min-h-8 ${f === file ? 'bg-sel text-fg' : 'text-fg2'}`}>
            <span className="flex text-fg3"><Icon name="file" size={14} /></span>
            <span className="min-w-0 flex-1 truncate">{f.path}</span>
            {mark[f.status] && <span className={f.status === 'deleted' ? 'text-red' : 'text-green'}>{mark[f.status]}</span>}
            <span className="whitespace-nowrap text-fg3">+{f.additions} −{f.deletions}</span>
          </button>
        ))}
      </div>
      {file ? (
        <Diff taskId={task.id} file={file} refresh={refresh} />
      ) : (
        <div className="flex min-w-0 flex-[999_1_420px] items-start p-4 text-fg3">
          {!workspace ? '这个任务没有工作区。' : workspace.status !== 'active' ? '工作区已经收尾，改动不在这里了。' : !workspace.baseCommit ? '这个项目不是 git 仓库，看不到改动。' : '还没有改动。'}
        </div>
      )}
      <Finish task={task} workspace={workspace} changes={changes} onDone={onDone} />
    </div>
  );
}
