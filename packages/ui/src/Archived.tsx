import { useEffect, useState } from 'react';
import type { Task } from '@amotask/protocol';
import { host, isMac, keyHint } from './host';
import { formatDate, t } from './i18n';
import { Header, PageTitle } from './Shell';
import { useStore } from './store';
import { canShelve } from './workbench';
import { Button, Dialog, Empty, Icon, StatusLine, order } from './ui';

// 已归档的任务：只是不在看板上显示，记录都在。可以打开看，也可以放回看板，或者彻底删除。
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
  // 执行设备退出组织后被归档收起来的组织任务：记录在主机上，不在本机
  const org = useStore((s) => s.org);
  const orgTasks = useStore((s) => s.orgTasks);
  const shelved = Object.values(orgTasks).filter((x) => x.shelved).sort((a, b) => b.shelved!.at - a.shelved!.at);
  const [error, setError] = useState<string | null>(null);
  const putBack = async (taskId: string) => {
    const r = await (await host()).command('org.shelve', { taskId, on: false });
    setError(r.ok ? null : r.message);
  };
  const [deleting, setDeleting] = useState<Task | null>(null);
  return (
    <>
      {deleting && <DeleteTask task={deleting} onClose={() => setDeleting(null)} />}
      <Header left={<PageTitle>{t('archived.title')}</PageTitle>} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={`flex max-w-[860px] flex-col gap-2 pb-5 pt-3 ${isMac ? 'px-4' : 'px-5'}`}>
          {!list.length && !shelved.length && <Empty>{t('archived.empty')}</Empty>}
          {list.map((x) => (
            <div key={x.id} className="flex items-center gap-3 rounded-card border border-line bg-surface px-3 py-2.5">
              <button type="button" onClick={() => open({ name: 'task', taskId: x.id })} className="flex min-w-0 flex-1 flex-col gap-1.5 text-left">
                <span className="min-w-0 truncate font-semibold">{x.title}</span>
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--fs2)] text-fg3">
                  <StatusLine status={x.status} />
                  <span className="inline-flex items-center gap-[5px]"><Icon name="folder" size={13} />{x.projectId ? (projects[x.projectId]?.name ?? t('card.projectRemoved')) : t('card.noProject')}</span>
                  <span>{t('archived.at', { date: formatDate(x.updatedAt) })}</span>
                </span>
              </button>
              <Button small onClick={async () => void (await host()).command('task.unarchive', { taskId: x.id })}>{t('archived.restore')}</Button>
              <Button small kind="danger" icon="trash" onClick={() => setDeleting(x)}>{t('archived.delete')}</Button>
            </div>
          ))}
          {!!shelved.length && (
            <section aria-label={t('archived.goneTitle')} className="mt-3 flex flex-col gap-2">
              <h2 className="m-0 text-[length:var(--fs)] font-semibold">{t('archived.goneTitle')}</h2>
              <p className="m-0 text-[length:var(--fs2)] text-fg3">{t('archived.goneNote')}</p>
              {shelved.map((x) => (
                <div key={x.task.id} className="flex items-center gap-3 rounded-card border border-line bg-surface px-3 py-2.5">
                  <button type="button" onClick={() => open({ name: 'task', taskId: x.task.id })} className="flex min-w-0 flex-1 flex-col gap-1.5 text-left">
                    <span className="min-w-0 truncate font-semibold">{x.task.title}</span>
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--fs2)] text-fg3">
                      <StatusLine status={x.task.status} />
                      {x.projectName && <span className="inline-flex items-center gap-[5px]"><Icon name="folder" size={13} />{x.projectName}</span>}
                      <span>{t('archived.goneBy', { name: x.shelved!.by === org?.me?.memberId ? t('org.me') : (org?.members.find((m) => m.id === x.shelved!.by)?.name ?? t('collab.gone')), date: formatDate(x.shelved!.at) })}</span>
                    </span>
                  </button>
                  {canShelve(org, x) && <Button small onClick={() => void putBack(x.task.id)}>{t('task.unshelve')}</Button>}
                </div>
              ))}
              {error && <span role="alert" className="text-[length:var(--fs2)] text-red">{error}</span>}
            </section>
          )}
        </div>
      </div>
    </>
  );
}

// 彻底删除前说清楚删什么、不删什么。不能恢复
function DeleteTask({ task, onClose }: { task: Task; onClose(): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    const r = await (await host()).command('run.deleteTask', { taskId: task.id });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    onClose();
  };
  return (
    <Dialog
      id="dt-title"
      role="alertdialog"
      width={480}
      title={t('archived.deleteTitle', { title: task.title })}
      onClose={onClose}
      footer={<><span className="flex-1" />{order(<Button kind="danger" disabled={busy} onClick={() => void confirm()}>{busy ? t('common.working') : t('archived.deleteConfirm')}</Button>, <Button hint={keyHint('esc')} onClick={onClose}>{t('archived.deleteKeep')}</Button>)}</>}
    >
      <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-fg2">
        <li>{t('archived.deleteWhat')}<span className="font-semibold text-red">{t('archived.deleteWarn')}</span></li>
        <li>{t('archived.deleteGit')}</li>
      </ul>
      {error && <span role="alert" className="text-[length:var(--fs2)] text-red">{error}</span>}
    </Dialog>
  );
}
