import { useEffect, useState } from 'react';
import { ArchivedPage } from './Archived';
import { BoardPage } from './Board';
import { InboxPage } from './Inbox';
import { t } from './i18n';
import { NewTask } from './NewTask';
import { OrgJoin, OrgNew, OrgPage } from './Org';
import { ProjectSettings } from './ProjectSettings';
import { SettingsPage, SettingsWindow } from './Settings';
import { Shell, addProject, openSettings, pickProjectFolder } from './Shell';
import { start, useStore } from './store';
import { TaskPage } from './TaskPage';
import { Welcome, isWelcomed } from './Welcome';

// 主窗口：外壳（侧栏）加上当前这一页。每一页自己画顶上的工具栏。

export function App() {
  const view = useStore((s) => s.view);
  const tasks = useStore((s) => s.tasks);
  const archived = useStore((s) => s.archived);
  const loaded = useStore((s) => s.loaded);
  const error = useStore((s) => s.error);
  const projectSettings = useStore((s) => s.projectSettings);
  const newTaskOpen = useStore((s) => s.newTaskOpen);
  const orgDialog = useStore((s) => s.orgDialog);
  const inOrg = useStore((s) => !!s.org?.org);
  const setNewTaskOpen = useStore((s) => s.setNewTaskOpen);
  const [welcomed, setWelcomed] = useState(isWelcomed());
  const [addError, setAddError] = useState<string | null>(null);

  useEffect(() => {
    void start();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (document.querySelector('[aria-modal=true]')) return;
      const k = e.key.toLowerCase();
      // ⌘N 新任务；⌘, 设置
      if (k === 'n') {
        e.preventDefault();
        setNewTaskOpen(true);
      } else if (k === 'k') {
        e.preventDefault();
        useStore.getState().search();
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>('[data-quick-search]')?.select());
      } else if (k === ',') {
        e.preventDefault();
        openSettings();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setNewTaskOpen]);
  // 托盘菜单里点了「新任务」；点了系统通知，打开那个任务
  useEffect(() => {
    window.amotask?.onNewTask?.(() => useStore.getState().setNewTaskOpen(true));
    window.amotask?.onOpenTask?.((taskId) => useStore.getState().open({ name: 'task', taskId }));
  }, []);

  const onAddProject = async () => {
    const dir = await pickProjectFolder();
    if (!dir) return;
    const r = await addProject(dir);
    setAddError(r.ok ? null : r.message);
    if (r.ok) useStore.getState().setProjectFilter(r.projectId);
  };

  if (error) return <p className="m-6 text-red">{t('host.failed', { error })}</p>;
  if (!loaded) return <p className="m-6 text-fg3">{t('common.loading')}</p>;
  // 第一次打开、还一个任务都没有：先看欢迎页
  if (!welcomed && !inOrg && !Object.keys(tasks).length) {
    return (
      <>
        <Welcome onDone={() => setWelcomed(true)} />
        {newTaskOpen && <NewTask />}
      </>
    );
  }

  // 归档记录单独打开，活跃任务都在同一个工作台里切换。
  const task = view.name === 'task' ? archived[view.taskId] : undefined;
  return (
    <Shell onAddProject={() => void onAddProject()}>
      {addError && <div role="alert" className="shrink-0 border-b border-line bg-red-soft px-4 py-1.5 text-[length:var(--fs2)] text-red">{addError}</div>}
      {task ? <TaskPage key={task.id} taskId={task.id} /> : view.name === 'settings' ? <SettingsPage /> : view.name === 'archived' ? <ArchivedPage /> : view.name === 'inbox' ? <InboxPage /> : view.name === 'org' && inOrg ? <OrgPage /> : <BoardPage />}
      {newTaskOpen && <NewTask />}
      {orgDialog === 'new' && <OrgNew />}
      {orgDialog === 'join' && <OrgJoin />}
      {projectSettings && <ProjectSettings projectId={projectSettings} onClose={() => useStore.getState().setProjectSettings(null)} />}
    </Shell>
  );
}

// mac 桌面壳里单独的设置窗口
export function SettingsApp() {
  useEffect(() => {
    void start();
  }, []);
  return <SettingsWindow />;
}
