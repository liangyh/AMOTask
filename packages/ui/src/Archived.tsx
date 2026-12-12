import { useEffect } from 'react';
import { host } from './host';
import { useStore } from './store';
import { Button, Empty, StatusLine } from './ui';

// 已归档的任务：只是不在看板上显示，记录都在。可以打开看，也可以放回看板。

export function Archived() {
  const archived = useStore((s) => s.archived);
  const projects = useStore((s) => s.projects);
  const open = useStore((s) => s.open);
  const loadArchived = useStore((s) => s.loadArchived);
  useEffect(() => {
    void loadArchived();
  }, [loadArchived]);

  const list = Object.values(archived).sort((a, b) => b.updatedAt - a.updatedAt);
  const day = (t: number) => new Date(t).toLocaleDateString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric' });

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[760px] flex-col gap-2 p-5">
        {!list.length && <Empty>没有归档的任务。已完成或已取消的任务可以在任务页或看板的「完成」一列里归档。</Empty>}
        {list.map((t) => (
          <div key={t.id} className="flex items-center gap-3 rounded-card border border-line bg-surface px-3 py-2.5">
            <button type="button" onClick={() => open({ name: 'task', taskId: t.id })} className="flex min-w-0 flex-1 flex-col gap-1 text-left">
              <span className="min-w-0 truncate font-semibold">{t.title}</span>
              <span className="flex flex-wrap items-center gap-x-3 text-xs text-fg3">
                <StatusLine status={t.status} />
                <span>{(t.projectId && projects[t.projectId]?.name) || '没有项目'}</span>
                <span>{day(t.updatedAt)} 归档</span>
              </span>
            </button>
            <Button onClick={async () => void (await host()).command('task.unarchive', { taskId: t.id })}>放回看板</Button>
          </div>
        ))}
      </div>
    </div>
  );
}
