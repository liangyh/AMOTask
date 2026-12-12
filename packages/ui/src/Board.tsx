import type { Task, TaskStatus } from '@amotask/protocol';
import { host } from './host';
import { useStore } from './store';
import { Empty, Icon, StatusLine } from './ui';

// 看板四列。「等你」的任务排在进行中那一列的最前面，带琥珀色描边。
const COLUMNS: { name: string; statuses: TaskStatus[] }[] = [
  { name: '待办', statuses: ['backlog', 'queued'] },
  { name: '进行中', statuses: ['needs_input', 'preparing', 'running'] },
  { name: '待审阅', statuses: ['in_review', 'finishing'] },
  { name: '完成', statuses: ['done', 'failed', 'cancelled'] },
];

function Card({ task }: { task: Task }) {
  const open = useStore((s) => s.open);
  const project = useStore((s) => (task.projectId ? s.projects[task.projectId]?.name : undefined));
  const agent = useStore((s) => s.agents.find((a) => a.id === task.agent)?.label ?? task.agent);
  const waiting = task.status === 'needs_input';
  // 任务在哪干活：有分支就显示分支；直接在项目目录里干活的也标出来
  const workspace = useStore((s) => s.workspaces[task.id]);
  const branch = workspace && (workspace.status === 'active' || workspace.status === 'kept') ? workspace.branch : null;
  const inPlace = workspace?.mode === 'in_place' && workspace.status === 'active';
  return (
    <button
      type="button"
      onClick={() => open({ name: 'task', taskId: task.id })}
      className={`flex flex-col gap-2 rounded-card border bg-surface p-3 text-left ${waiting ? 'border-amber-line' : 'border-line'}`}
    >
      <span className="flex items-center justify-between gap-2 text-xs text-fg3">
        <span className="min-w-0 truncate">{project ?? '没有项目'}</span>
        <span className="whitespace-nowrap">{agent}</span>
      </span>
      <span className="font-semibold leading-[19px]">{task.title}</span>
      {(branch || inPlace) && (
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-fg3">
          <span className="flex shrink-0"><Icon name={branch ? 'branch' : 'folder'} size={13} /></span>
          <span className={`min-w-0 truncate ${branch ? 'font-mono' : ''}`}>{branch ?? '直接在项目目录里'}</span>
        </span>
      )}
      <StatusLine status={task.status} />
    </button>
  );
}

const isOver = (t: Task) => t.status === 'done' || t.status === 'cancelled';
async function archiveAll(tasks: Task[]) {
  const h = await host();
  for (const t of tasks) await h.command('task.archive', { taskId: t.id });
}

export function Board() {
  const tasks = useStore((s) => s.tasks);
  const all = Object.values(tasks).sort((a, b) => b.createdAt - a.createdAt);
  return (
    <div className="flex flex-wrap items-start gap-3 p-4">
      {COLUMNS.map((col) => {
        const list = all
          .filter((t) => col.statuses.includes(t.status))
          .sort((a, b) => col.statuses.indexOf(a.status) - col.statuses.indexOf(b.status));
        return (
          <section key={col.name} className="flex min-w-0 flex-[1_1_220px] flex-col gap-2">
            <div className="flex h-7 items-center gap-2 px-1">
              <h2 className="m-0 text-[13px] font-semibold">{col.name}</h2>
              <span className="text-xs text-fg3">{list.length}</span>
              <span className="flex-1" />
              {/* 完成和已取消的任务可以一次收起来；失败的留着，它们还能接着聊或者放弃 */}
              {col.name === '完成' && list.some(isOver) && (
                <button type="button" onClick={() => void archiveAll(list.filter(isOver))} className="rounded-ctrl px-1.5 text-xs text-fg3 hover:text-fg">全部归档</button>
              )}
            </div>
            {list.length ? list.map((t) => <Card key={t.id} task={t} />) : <Empty>没有任务</Empty>}
          </section>
        );
      })}
    </div>
  );
}
