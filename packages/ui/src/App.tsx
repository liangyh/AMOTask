import { useEffect, useRef, useState } from 'react';
import { Board } from './Board';
import { host, inShell, isMac, keyHint } from './host';
import { start, useStore } from './store';
import { TaskPage } from './TaskPage';
import { Button, Dot, Icon, StatusLine } from './ui';

// 新任务：只写一句需求。agent、工作区、设备这些选项从 M1 开始加，默认沿用上次的选择。
function NewTask() {
  const close = () => useStore.getState().setNewTaskOpen(false);
  const [need, setNeed] = useState('');
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    box.current?.focus();
  }, []);

  const create = async () => {
    if (!need.trim()) return;
    const r = await (await host()).command('task.create', { need: need.trim() });
    if (!r.ok) return setError(r.message);
    close();
    useStore.getState().open({ name: 'task', taskId: r.data.taskId });
  };
  const cancel = <Button onClick={close}>取消</Button>;
  const ok = <Button kind="primary" hint={keyHint('enter')} disabled={!need.trim()} onClick={() => void create()}>创建并开始</Button>;

  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/55 p-6" onKeyDown={(e) => e.key === 'Escape' && close()}>
      <div role="dialog" aria-modal="true" aria-labelledby="nt-title" className="w-full max-w-[600px] overflow-hidden rounded-xl border border-line bg-surface shadow-2xl">
        <div className="flex flex-col gap-4 px-5 pb-4 pt-[18px]">
          <h1 id="nt-title" className="m-0 text-[15px] font-semibold">新任务</h1>
          <textarea
            ref={box}
            aria-label="要做什么"
            rows={4}
            value={need}
            placeholder="要做什么？写清楚目标和验收标准"
            onChange={(e) => setNeed(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void create();
            }}
            className="block w-full resize-none rounded-ctrl border border-accent-fg bg-field px-2.5 py-2 text-fg outline-0"
          />
          {error && <span className="text-xs text-red">{error}</span>}
        </div>
        {/* 按钮顺序跟平台走：mac 主按钮在最右，Windows 主按钮在左 */}
        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          {isMac ? <>{cancel}{ok}</> : <>{ok}{cancel}</>}
        </div>
      </div>
    </div>
  );
}

export function App() {
  const { view, open, tasks, connected, loaded, error, newTaskOpen, setNewTaskOpen } = useStore();
  useEffect(() => {
    void start();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setNewTaskOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setNewTaskOpen]);

  const task = view.name === 'task' ? tasks[view.taskId] : undefined;
  const waiting = Object.values(tasks).filter((t) => t.status === 'needs_input').length;
  // 在 mac 的桌面壳里，红绿灯压在侧栏左上角，要给它让出位置
  const lights = inShell && isMac;

  return (
    <div className="relative flex h-full">
      <nav aria-label="主导航" className="flex w-[232px] shrink-0 flex-col gap-0.5 border-r border-line bg-chrome px-2.5 pb-2.5">
        <div className={`drag shrink-0 ${lights ? 'h-[52px]' : 'h-3'}`} />
        <button type="button" onClick={() => open({ name: 'board' })} aria-current={view.name === 'board' ? 'page' : undefined} className={`flex h-7 items-center gap-2 rounded-ctrl px-2 text-left [[data-platform=win]_&]:h-9 ${view.name === 'board' ? 'bg-sel text-fg' : 'text-fg2'}`}>
          <span className={`flex ${view.name === 'board' ? 'text-accent-fg' : 'text-fg3'}`}><Icon name="board" /></span>
          <span className="flex-1">看板</span>
          {waiting > 0 && <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-amber px-1.5 text-[11px] font-semibold leading-none text-chrome">{waiting}</span>}
        </button>
        <div className="flex-1" />
        <div className="flex h-8 items-center gap-2 px-2 text-xs text-fg3">
          <Dot className={connected ? 'bg-green-dot' : 'border border-fg3'} />
          {error ? '连不上 Host' : connected ? 'Host 已连接' : '正在连接 Host…'}
        </div>
      </nav>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="drag flex min-h-[52px] shrink-0 items-center gap-2.5 border-b border-line px-4 py-2">
          {task ? (
            <>
              <button type="button" aria-label="回到看板" onClick={() => open({ name: 'board' })} className="inline-flex size-7 shrink-0 items-center justify-center rounded-ctrl text-fg2">
                <Icon name="left" />
              </button>
              <h1 className="m-0 min-w-0 truncate text-[15px] font-semibold">{task.title}</h1>
              <StatusLine status={task.status} />
            </>
          ) : (
            <h1 className="m-0 text-[15px] font-semibold">看板</h1>
          )}
          <span className="flex-1" />
          {/* Windows 的桌面壳里，右上角是系统画的窗口按钮，要让开 */}
          <div className={inShell && !isMac ? 'mr-[140px]' : ''}>
            <Button kind="primary" hint={keyHint('N')} onClick={() => setNewTaskOpen(true)}>
              <Icon name="plus" size={14} />
              新任务
            </Button>
          </div>
        </header>
        {error ? (
          <p className="m-4 text-red">连不上 Host：{error}</p>
        ) : !loaded ? (
          <p className="m-4 text-fg3">正在加载…</p>
        ) : task ? (
          <TaskPage key={task.id} taskId={task.id} />
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto"><Board /></div>
        )}
      </main>
      {newTaskOpen && <NewTask />}
    </div>
  );
}
