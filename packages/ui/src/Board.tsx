import type { Task, TaskStatus } from '@amotask/protocol';
import { host, isMac, keyHint } from './host';
import { formatElapsed, t } from './i18n';
import { Header, PageTitle } from './Shell';
import { useStore, type Pending } from './store';
import { Button, Dot, Empty, Icon, Popup, StatusLine, useMinuteTick } from './ui';

// 看板，照设计稿的 board.mjs：四列，卡片上有项目、agent、标题、分支、一行状态；在等人的卡片底下多一条琥珀色，写着要批准或回答什么。

const COLUMNS: { name: 'board.todo' | 'board.doing' | 'board.review' | 'board.done'; statuses: TaskStatus[] }[] = [
  { name: 'board.todo', statuses: ['backlog', 'queued'] },
  // 「等你」的任务排在进行中那一列的最前面
  { name: 'board.doing', statuses: ['needs_input', 'preparing', 'running'] },
  { name: 'board.review', statuses: ['in_review', 'finishing'] },
  { name: 'board.done', statuses: ['done', 'failed', 'cancelled'] },
];

// 等人处理的那件事用一句话说出来：要批准的操作，或者要回答的问题
export function pendingText(p: Pending): string {
  if (p.item.kind === 'approval') return `${p.item.title} ${p.item.command}`.trim();
  if (p.item.kind === 'question') return p.item.questions[0]?.question ?? '';
  return '';
}

function Card({ task, now }: { task: Task; now: number }) {
  const open = useStore((s) => s.open);
  const project = useStore((s) => (task.projectId ? s.projects[task.projectId]?.name : undefined));
  const agent = useStore((s) => s.agents.find((a) => a.id === task.agent)?.label ?? task.agent);
  const workspace = useStore((s) => s.workspaces[task.id]);
  const pending = useStore((s) => s.pending.find((p) => p.taskId === task.id));
  const stats = useStore((s) => s.stats[task.id]);
  const waiting = task.status === 'needs_input';
  const branch = workspace && (workspace.status === 'active' || workspace.status === 'kept') ? workspace.branch : null;
  const inPlace = workspace?.mode === 'in_place' && workspace.status === 'active';

  // 状态那一行写什么：进行中写已经多久，待审阅写改了多少，完成写结果
  const status = ((): string | undefined => {
    switch (task.status) {
      case 'running':
        return `${t('status.running')} · ${formatElapsed(now - task.updatedAt)}`;
      case 'needs_input':
        return pending?.item.kind === 'question' ? t('card.waitingAnswer') : t('card.waitingApproval');
      case 'in_review':
        return stats ? t('card.stats', { add: stats.additions, del: stats.deletions, files: stats.files }) : undefined;
      case 'done':
        if (workspace?.status === 'merged') return t('card.merged');
        if (workspace?.status === 'kept' && workspace.branch) return t('card.kept');
        return undefined;
      default:
        return undefined;
    }
  })();

  return (
    <button
      type="button"
      onClick={() => open({ name: 'task', taskId: task.id, ...(task.status === 'in_review' ? { tab: 'changes' as const } : {}) })}
      className={`flex flex-col gap-2 rounded-card border bg-surface p-3 text-left ${waiting ? 'border-amber-line' : 'border-line'}`}
    >
      <span className="flex items-center justify-between gap-2 text-[length:var(--fs2)] text-fg3">
        <span className="inline-flex min-w-0 items-center gap-[5px]"><Icon name="folder" size={13} /><span className="truncate">{project ?? t('card.noProject')}</span></span>
        <span className="whitespace-nowrap">{agent}</span>
      </span>
      <span className="font-semibold leading-[19px]">{task.title}</span>
      {(branch || inPlace) && (
        <span className="flex min-w-0 items-center gap-[5px] text-fg3">
          <Icon name={branch ? 'branch' : 'folder'} size={13} />
          <span className={`min-w-0 truncate ${branch ? 'font-mono text-[11.5px]' : 'text-[length:var(--fs2)]'}`}>{branch ?? t('card.inPlace')}</span>
        </span>
      )}
      <span className="flex min-w-0 text-[length:var(--fs2)]"><StatusLine status={task.status}>{status}</StatusLine></span>
      {waiting && pending && (
        <span className="-mx-3 -mb-3 mt-0.5 truncate rounded-b-[calc(var(--radius-card)-1px)] border-t border-amber-line bg-amber-soft px-3 py-2 text-[length:var(--fs2)] text-amber">
          {pendingText(pending)}
        </span>
      )}
    </button>
  );
}

const isOver = (x: Task) => x.status === 'done' || x.status === 'cancelled';
async function archiveAll(tasks: Task[]) {
  const h = await host();
  for (const x of tasks) await h.command('task.archive', { taskId: x.id });
}

export function BoardPage() {
  const tasks = useStore((s) => s.tasks);
  const projects = useStore((s) => s.projects);
  const workspaces = useStore((s) => s.workspaces);
  const query = useStore((s) => s.query);
  const setQuery = useStore((s) => s.setQuery);
  const projectFilter = useStore((s) => s.projectFilter);
  const setProjectFilter = useStore((s) => s.setProjectFilter);
  const setNewTaskOpen = useStore((s) => s.setNewTaskOpen);
  const now = useMinuteTick();

  // 搜索：标题、需求、项目名、分支里有这几个字就算
  const q = query.trim().toLowerCase();
  const all = Object.values(tasks)
    .filter((x) => !projectFilter || x.projectId === projectFilter)
    .filter((x) => !q || [x.title, x.need, x.projectId ? projects[x.projectId]?.name : '', workspaces[x.id]?.branch].some((v) => v?.toLowerCase().includes(q)))
    .sort((a, b) => b.createdAt - a.createdAt);
  const waiting = Object.values(tasks).filter((x) => x.status === 'needs_input' && (!projectFilter || x.projectId === projectFilter)).length;
  const projectOptions = [{ value: '', label: t('board.allProjects') }, ...Object.values(projects).sort((a, b) => a.createdAt - b.createdAt).map((p) => ({ value: p.id, label: p.name }))];
  const pad = isMac ? 'px-4' : 'px-5';

  return (
    <>
      <Header
        left={<PageTitle>{t('board.title')}</PageTitle>}
        right={<Button kind="primary" icon="plus" hint={keyHint('N')} onClick={() => setNewTaskOpen(true)}>{t('board.newTask')}</Button>}
      />
      <div className={`flex shrink-0 flex-wrap items-center gap-2 pt-2.5 ${pad}`}>
        <Popup small icon="folder" label={t('board.filterProject')} value={projectFilter} options={projectOptions} onChange={setProjectFilter} />
        {q && (
          <span className="inline-flex items-center gap-1.5 text-[length:var(--fs2)] text-fg2">
            {t('board.searchResult', { query: query.trim(), n: all.length })}
            <button type="button" onClick={() => setQuery('')} className="text-accent-fg hover:underline">{t('board.clearSearch')}</button>
          </span>
        )}
        <span className="flex-1" />
        {waiting > 0 && (
          <span className="inline-flex items-center gap-1.5 text-[length:var(--fs2)] text-amber"><Dot className="bg-amber" />{t('board.waiting', { n: waiting })}</span>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={`flex flex-wrap items-start gap-3 pb-5 pt-3 ${pad}`}>
          {COLUMNS.map((col) => {
            const list = all.filter((x) => col.statuses.includes(x.status)).sort((a, b) => col.statuses.indexOf(a.status) - col.statuses.indexOf(b.status));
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
                  {/* 完成和已取消的可以一次收起来；失败的留着，它们还能接着聊或者放弃 */}
                  {col.name === 'board.done' && over.length > 0 && (
                    <button type="button" title={t('board.archiveAllHint')} onClick={() => void archiveAll(over)} className="rounded-ctrl px-1 text-[length:var(--fs2)] text-fg3 hover:text-fg">{t('board.archiveAll')}</button>
                  )}
                </div>
                {list.length ? list.map((x) => <Card key={x.id} task={x} now={now} />) : <Empty>{q ? t('board.noMatch') : t('board.empty')}</Empty>}
              </section>
            );
          })}
        </div>
      </div>
    </>
  );
}
