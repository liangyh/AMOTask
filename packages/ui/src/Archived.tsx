import { useEffect } from 'react';
import { host, isMac } from './host';
import { formatDate, t } from './i18n';
import { Header, PageTitle } from './Shell';
import { useStore } from './store';
import { Button, Empty, Icon, StatusLine } from './ui';

// 已归档的任务：只是不在看板上显示，记录都在。可以打开看，也可以放回看板。
// 设计稿里没有这一页，样子跟着看板的卡片走。

export function ArchivedPage() {
  const archived = useStore((s) => s.archived);
  const projects = useStore((s) => s.projects);
  const open = useStore((s) => s.open);
  const loadArchived = useStore((s) => s.loadArchived);
  useEffect(() => {
    void loadArchived();
  }, [loadArchived]);

  const list = Object.values(archived).sort((a, b) => b.updatedAt - a.updatedAt);
  return (
    <>
      <Header left={<PageTitle>{t('archived.title')}</PageTitle>} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={`flex max-w-[860px] flex-col gap-2 pb-5 pt-3 ${isMac ? 'px-4' : 'px-5'}`}>
          {!list.length && <Empty>{t('archived.empty')}</Empty>}
          {list.map((x) => (
            <div key={x.id} className="flex items-center gap-3 rounded-card border border-line bg-surface px-3 py-2.5">
              <button type="button" onClick={() => open({ name: 'task', taskId: x.id })} className="flex min-w-0 flex-1 flex-col gap-1.5 text-left">
                <span className="min-w-0 truncate font-semibold">{x.title}</span>
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--fs2)] text-fg3">
                  <StatusLine status={x.status} />
                  <span className="inline-flex items-center gap-[5px]"><Icon name="folder" size={13} />{(x.projectId && projects[x.projectId]?.name) || t('card.noProject')}</span>
                  <span>{t('archived.at', { date: formatDate(x.updatedAt) })}</span>
                </span>
              </button>
              <Button small onClick={async () => void (await host()).command('task.unarchive', { taskId: x.id })}>{t('archived.restore')}</Button>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
