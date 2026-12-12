import { useEffect, useRef, useState } from 'react';
import { Archived } from './Archived';
import { Board } from './Board';
import type { ProjectGit, Task, Workspace, WorkspaceMode } from '@amotask/protocol';
import { host, inShell, isMac, keyHint } from './host';
import { remember } from './prefs';
import { Settings } from './Settings';
import { start, useStore } from './store';
import { TaskPage } from './TaskPage';
import { Welcome } from './Welcome';
import { Button, Dot, Icon, StatusLine } from './ui';

const selectClass = 'h-7 min-w-0 rounded-ctrl border border-line bg-raised px-2 text-fg outline-0 [[data-platform=win]_&]:h-8';

// 新任务：只写一句需求。项目和 agent 沿用上次的选择。
const MODES: { id: WorkspaceMode; name: string; desc(path: string): string }[] = [
  { id: 'worktree', name: '独立的 worktree', desc: (path) => `新建一个任务分支和一个独立的工作目录，agent 在那里面改，${path} 不受影响。做完再决定合并、只保留分支还是丢弃。` },
  { id: 'in_place', name: '直接在项目目录里', desc: (path) => `不建分支，直接改 ${path} 里的文件。改动立刻生效，不能一键丢弃；多个任务同时改这个目录会互相影响。` },
];

function NewTask() {
  const close = () => useStore.getState().setNewTaskOpen(false);
  const projects = useStore((s) => s.projects);
  const agents = useStore((s) => s.agents);
  const usable = agents.filter((a) => a.installed);
  const projectList = Object.values(projects).sort((a, b) => a.createdAt - b.createdAt);

  // 新建时只起一个标题，不发给 agent。具体需求等进了任务页，由发起人在对话里写
  const [title, setTitle] = useState('');
  const [agent, setAgent] = useState(() => usable.find((a) => a.id === remember.get('agent'))?.id ?? usable[0]?.id ?? '');
  const [projectId, setProjectId] = useState(() => (projects[remember.get('project')] ? remember.get('project') : (projectList[0]?.id ?? '')));
  // 在哪里干活：没有默认值，也不记上次的选择，每个任务都要人明确选一次
  const [mode, setMode] = useState<WorkspaceMode | ''>('');
  const [modeMissing, setModeMissing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [path, setPath] = useState('');
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    box.current?.focus();
  }, []);

  const chosenAgent = usable.find((a) => a.id === agent);
  const project = projects[projectId];
  // 换了项目，之前选的方式作废
  const chooseProject = (id: string) => {
    setProjectId(id);
    setMode('');
    setModeMissing(false);
    setError(null);
  };
  // 项目目录现在的 git 情况：能不能用 worktree、有哪些分支。每次选了项目都现查
  const [gitInfo, setGitInfo] = useState<ProjectGit | null>(null);
  const [base, setBase] = useState('');
  useEffect(() => {
    setGitInfo(null);
    setBase('');
    if (!projectId) return;
    let stale = false;
    void (async () => {
      // 查不到（比如 Host 比界面旧）就按添加项目时记下的「是不是 git 仓库」来
      const info = await (await host()).query('project.git', { projectId }).then((r) => r.data, () => null);
      if (stale || !info) return;
      setGitInfo(info);
      setBase(info.current ?? info.defaultBranch ?? info.branches[0] ?? '');
    })();
    return () => {
      stale = true;
    };
  }, [projectId]);
  const canWorktree = gitInfo ? gitInfo.isGit && gitInfo.hasCommits : !!project?.isGit;
  const chooseMode = (m: WorkspaceMode) => {
    setMode(m);
    setModeMissing(false);
    setError(null);
  };
  const missingProject = !!chosenAgent?.needsProject && !projectId;
  const ready = title.trim() && agent && !missingProject;

  const addProject = async (dir: string) => {
    if (!dir.trim()) return;
    const r = await (await host()).command('project.add', { path: dir.trim() });
    if (!r.ok) return setError(r.message);
    chooseProject(r.data.projectId);
    setAdding(false);
    setPath('');
  };
  // 在桌面应用里弹系统的选文件夹对话框；在浏览器里只能手动填路径
  const pick = async () => {
    if (!window.amotask?.pickFolder) return setAdding(true);
    const dir = await window.amotask.pickFolder();
    if (dir) await addProject(dir);
  };

  const create = async () => {
    if (!ready) return;
    if (project && !mode) {
      setModeMissing(true);
      return setError('创建失败：还没选在哪里干活。请先在上面选「独立的 worktree」或「直接在项目目录里」。');
    }
    const r = await (await host()).command('task.create', { title: title.trim(), agent, ...(project && mode ? { projectId, workspaceMode: mode } : {}),
      // 选的就是项目目录当前所在的分支时不用特意指定
      ...(mode === 'worktree' && base && base !== gitInfo?.current ? { baseBranch: base } : {}),
    });
    if (!r.ok) return setError(r.message);
    remember.set('agent', agent);
    remember.set('project', projectId);
    close();
    useStore.getState().open({ name: 'task', taskId: r.data.taskId });
  };
  const cancel = <Button onClick={close}>取消</Button>;
  const ok = <Button kind="primary" hint={keyHint('enter')} disabled={!ready} onClick={() => void create()}>创建</Button>;

  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/55 p-6" onKeyDown={(e) => e.key === 'Escape' && close()}>
      <div role="dialog" aria-modal="true" aria-labelledby="nt-title" className="w-full max-w-[600px] overflow-hidden rounded-xl border border-line bg-surface shadow-2xl">
        <div className="flex flex-col gap-4 px-5 pb-4 pt-[18px]">
          <h1 id="nt-title" className="m-0 text-[15px] font-semibold">新任务</h1>
          <div className="flex flex-col gap-1.5">
            <input
              ref={box}
              type="text"
              aria-label="任务标题"
              value={title}
              maxLength={80}
              placeholder="给任务起个标题"
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                // 输入法正在选字时的回车不算
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void create();
              }}
              className="block h-9 w-full rounded-ctrl border border-accent-fg bg-field px-2.5 text-[14px] text-fg outline-0"
            />
            <span className="text-xs text-fg3">这里只起标题，不会发给 agent。建好后进任务页，写下具体需求再开始。</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="项目" value={projectId} onChange={(e) => chooseProject(e.target.value)} className={`${selectClass} max-w-[240px]`}>
              <option value="">{projectList.length ? '不选项目' : '还没有项目'}</option>
              {projectList.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <Button kind="ghost" onClick={() => void pick()}>
              <Icon name="plus" size={14} />
              添加项目
            </Button>
            <span className="flex-1" />
            <select aria-label="Agent" value={agent} onChange={(e) => setAgent(e.target.value)} className={selectClass}>
              {usable.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
            </select>
          </div>
          {adding && (
            <div className="flex items-center gap-2">
              <input
                type="text"
                aria-label="项目文件夹的路径"
                autoFocus
                value={path}
                placeholder="项目文件夹的完整路径"
                onChange={(e) => setPath(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void addProject(path)}
                className="h-7 min-w-0 flex-1 rounded-ctrl border border-line bg-field px-2.5 font-mono text-xs text-fg outline-0 [[data-platform=win]_&]:h-8"
              />
              <Button onClick={() => void addProject(path)}>添加</Button>
            </div>
          )}
          {/* 在哪里干活必须由人明确选：这决定 agent 会不会直接改项目目录里的文件。没选时整块用琥珀色提醒。 */}
          {project && (
            <fieldset
              aria-required="true"
              aria-invalid={modeMissing && !mode}
              className={`m-0 flex min-w-0 flex-col gap-2 rounded-[8px] border-2 px-3 pb-3 pt-2 ${mode ? 'border-line' : modeMissing ? 'border-red bg-amber-soft' : 'border-amber-line bg-amber-soft'}`}
            >
              <legend className={`px-1 text-[13px] font-semibold ${mode ? 'text-fg2' : modeMissing ? 'text-red' : 'text-amber'}`}>在哪里干活（必选）</legend>
              {!mode && (
                <p className={`m-0 text-xs font-medium ${modeMissing ? 'text-red' : 'text-amber'}`}>
                  必须选一种，不选建不了任务。这决定 {chosenAgent?.label ?? 'agent'} 会不会直接改你项目目录里的文件。
                </p>
              )}
              {MODES.map((m) => {
                const blocked = m.id === 'worktree' && !canWorktree;
                return (
                  <label key={m.id} className={`flex gap-2.5 rounded-ctrl border px-2.5 py-2 ${mode === m.id ? 'border-accent-fg bg-accent-soft' : 'border-line bg-surface'} ${blocked ? 'opacity-55' : 'cursor-pointer'}`}>
                    <input type="radio" name="workspace-mode" value={m.id} checked={mode === m.id} disabled={blocked} onChange={() => chooseMode(m.id)} className="mt-1 accent-accent" />
                    <span className="flex min-w-0 flex-col">
                      <span className="font-semibold">{m.name}</span>
                      <span className="break-words text-xs leading-[17px] text-fg2">{blocked ? (gitInfo?.isGit ? '这个仓库还没有任何提交，先提交一次才能用这种方式。' : '这个项目不是 git 仓库，用不了这种方式。') : m.desc(project.path)}</span>
                    </span>
                  </label>
                );
              })}
              {mode === 'worktree' && !!gitInfo?.branches.length && (
                <label className="flex flex-wrap items-center gap-2 pl-1 text-xs text-fg2">
                  从哪个分支开始
                  <select aria-label="从哪个分支开始" value={base} onChange={(e) => setBase(e.target.value)} className={`${selectClass} max-w-[240px] font-mono text-xs`}>
                    {gitInfo.branches.map((b) => <option key={b} value={b}>{b}</option>)}
                  </select>
                  {base !== gitInfo.current && <span className="text-fg3">合并时要先把项目目录切到 {base}</span>}
                </label>
              )}
            </fieldset>
          )}
          {missingProject && <span className="text-xs text-amber">{chosenAgent?.label} 需要先选一个项目。</span>}
          {error && <span role="alert" className="text-[13px] font-semibold text-red">{error}</span>}
        </div>
        {/* 按钮顺序跟平台走：mac 主按钮在最右，Windows 主按钮在左 */}
        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          {isMac ? <>{cancel}{ok}</> : <>{ok}{cancel}</>}
        </div>
      </div>
    </div>
  );
}

// 放弃任务前的确认。说清楚会丢掉什么：用 worktree 的任务会连改动一起删，直接在项目目录里干活的不会撤销已经改的文件。
function CancelTask({ task, onClose }: { task: Task; onClose(): void }) {
  const [workspace, setWorkspace] = useState<Workspace | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void (async () => setWorkspace((await (await host()).query('workspace.get', { taskId: task.id })).data))();
  }, [task.id]);

  const active = workspace?.status === 'active' ? workspace : null;
  const working = task.status === 'running' || task.status === 'needs_input';
  const confirm = async () => {
    setBusy(true);
    const r = await (await host()).command('run.cancel', { taskId: task.id });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    if (r.data.leftover) return setError(`任务已放弃，但工作区的目录没能删掉，可以手动删除：${r.data.leftover}`);
    onClose();
  };
  const cancel = <Button onClick={onClose}>不放弃</Button>;
  const ok = <Button disabled={busy || workspace === undefined} onClick={() => void confirm()} className="text-red">{busy ? '正在处理…' : '放弃任务'}</Button>;

  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/55 p-6" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="ct-title" className="w-full max-w-[460px] overflow-hidden rounded-xl border border-line bg-surface shadow-2xl">
        <div className="flex flex-col gap-2.5 px-5 pb-4 pt-[18px]">
          <h1 id="ct-title" className="m-0 text-[15px] font-semibold">放弃「{task.title}」？</h1>
          <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-fg2">
            {working && <li>agent 正在干活，会被立刻停掉。</li>}
            {active?.mode === 'worktree' && (
              <li>
                任务的 worktree 和分支 <span className="font-mono text-fg">{active.branch}</span> 会被删掉，<span className="font-semibold text-red">里面的改动不保留，不能恢复</span>。
              </li>
            )}
            {active?.mode === 'in_place' && <li>这个任务是直接在项目目录里改的，已经改过的文件会留在那里，不会被撤销。</li>}
            <li>任务标为「已取消」，对话记录留着，之后不能再接着聊。</li>
          </ul>
          {error && <span role="alert" className="break-all text-xs text-red">{error}</span>}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          {isMac ? <>{cancel}{ok}</> : <>{ok}{cancel}</>}
        </div>
      </div>
    </div>
  );
}

// 任务页头部的标题：点铅笔可以改
function Title({ task }: { task: Task }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(task.title);
  const save = async () => {
    const title = text.trim();
    setEditing(false);
    if (title && title !== task.title) await (await host()).command('task.update', { taskId: task.id, title });
  };
  if (!editing) {
    return (
      <>
        <h1 className="m-0 min-w-0 truncate text-[15px] font-semibold">{task.title}</h1>
        <button
          type="button"
          aria-label="改标题"
          onClick={() => {
            setText(task.title);
            setEditing(true);
          }}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-ctrl text-fg3 hover:text-fg"
        >
          <Icon name="pencil" size={13} />
        </button>
      </>
    );
  }
  return (
    <input
      type="text"
      aria-label="任务标题"
      autoFocus
      value={text}
      maxLength={80}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => void save()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) void save();
        if (e.key === 'Escape') setEditing(false);
      }}
      className="no-drag h-7 min-w-0 flex-1 rounded-ctrl border border-accent-fg bg-field px-2 text-[15px] font-semibold text-fg outline-0"
    />
  );
}

export function App() {
  const { view, open, tasks, archived, projects, agents, connected, loaded, error, newTaskOpen, setNewTaskOpen } = useStore();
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
  // 托盘菜单里点了「新任务」
  useEffect(() => {
    window.amotask?.onNewTask?.(() => useStore.getState().setNewTaskOpen(true));
  }, []);

  const task = view.name === 'task' ? (tasks[view.taskId] ?? archived[view.taskId]) : undefined;
  // 第一次打开：还没有项目也没有任务
  const firstRun = loaded && !Object.keys(projects).length && !Object.keys(tasks).length;
  const [cancelling, setCancelling] = useState<string | null>(null); // 正在确认要不要放弃的任务
  // 还没结束、也不在准备或收尾中的任务可以放弃；已经结束的可以归档
  const canCancel = !!task && ['backlog', 'queued', 'running', 'needs_input', 'in_review', 'failed'].includes(task.status);
  const canArchive = !!task && !task.archived && (task.status === 'done' || task.status === 'cancelled');
  const waiting = Object.values(tasks).filter((t) => t.status === 'needs_input').length;
  // 在 mac 的桌面壳里，红绿灯压在侧栏左上角，要给它让出位置
  const lights = inShell && isMac;
  const navRow = 'flex h-7 items-center gap-2 rounded-ctrl px-2 text-left [[data-platform=win]_&]:h-9';

  return (
    <div className="relative flex h-full">
      <nav aria-label="主导航" className="flex w-[232px] shrink-0 flex-col gap-0.5 border-r border-line bg-chrome px-2.5 pb-2.5">
        <div className={`drag shrink-0 ${lights ? 'h-[52px]' : 'h-3'}`} />
        <button type="button" onClick={() => open({ name: 'board' })} aria-current={view.name === 'board' ? 'page' : undefined} className={`${navRow} ${view.name === 'board' ? 'bg-sel text-fg' : 'text-fg2'}`}>
          <span className={`flex ${view.name === 'board' ? 'text-accent-fg' : 'text-fg3'}`}><Icon name="board" /></span>
          <span className="flex-1">看板</span>
          {waiting > 0 && <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-amber px-1.5 text-[11px] font-semibold leading-none text-chrome">{waiting}</span>}
        </button>
        <div className="mt-3 flex h-6 items-center px-2 text-[11px] font-semibold text-fg3">项目</div>
        {Object.values(projects).map((p) => (
          <div key={p.id} title={p.path} className={`${navRow} text-fg2`}>
            <span className="flex text-fg3"><Icon name="folder" /></span>
            <span className="min-w-0 flex-1 truncate">{p.name}</span>
            <span className="text-xs text-fg3">{Object.values(tasks).filter((t) => t.projectId === p.id).length || ''}</span>
          </div>
        ))}
        {!Object.keys(projects).length && <div className="px-2 text-xs text-fg3">新建任务时可以添加项目</div>}
        <div className="flex-1" />
        <button type="button" onClick={() => open({ name: 'archived' })} aria-current={view.name === 'archived' ? 'page' : undefined} className={`${navRow} ${view.name === 'archived' ? 'bg-sel text-fg' : 'text-fg2'}`}>
          <span className={`flex ${view.name === 'archived' ? 'text-accent-fg' : 'text-fg3'}`}><Icon name="archive" /></span>
          <span className="flex-1">已归档</span>
        </button>
        <button type="button" onClick={() => open({ name: 'settings' })} aria-current={view.name === 'settings' ? 'page' : undefined} className={`${navRow} mb-2 ${view.name === 'settings' ? 'bg-sel text-fg' : 'text-fg2'}`}>
          <span className={`flex ${view.name === 'settings' ? 'text-accent-fg' : 'text-fg3'}`}><Icon name="sliders" /></span>
          <span className="flex-1">设置</span>
        </button>
        <div className="flex flex-col gap-0.5 px-2 pb-1 text-xs text-fg3">
          {agents.map((a) => (
            <span key={a.id} title={a.detail} className="inline-flex items-center gap-2">
              <Dot className={a.installed ? 'bg-green-dot' : 'border border-fg3'} />
              <span className="min-w-0 truncate">{a.label}{a.version && a.version !== '0' ? ` ${a.version}` : ''}{a.installed ? '' : '（没找到）'}</span>
            </span>
          ))}
        </div>
        <div className="flex h-7 items-center gap-2 px-2 text-xs text-fg3">
          <Dot className={connected ? 'bg-green-dot' : 'border border-fg3'} />
          {error ? '连不上 Host' : connected ? 'Host 已连接' : '正在连接 Host…'}
        </div>
      </nav>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="drag flex min-h-[52px] shrink-0 items-center gap-2.5 border-b border-line px-4 py-2">
          {task ? (
            <>
              <button type="button" aria-label={task.archived ? '回到已归档' : '回到看板'} onClick={() => open({ name: task.archived ? 'archived' : 'board' })} className="inline-flex size-7 shrink-0 items-center justify-center rounded-ctrl text-fg2">
                <Icon name="left" />
              </button>
              <Title key={task.id} task={task} />
              <StatusLine status={task.status} />
              {task.archived && <span className="whitespace-nowrap text-xs text-fg3">已归档</span>}
            </>
          ) : (
            <h1 className="m-0 text-[15px] font-semibold">{view.name === 'settings' ? '设置' : view.name === 'archived' ? '已归档' : '看板'}</h1>
          )}
          <span className="flex-1" />
          {canCancel && <Button kind="ghost" onClick={() => setCancelling(task!.id)}>放弃任务</Button>}
          {canArchive && <Button kind="ghost" title="从看板上收起来，记录留着" onClick={async () => void (await host()).command('task.archive', { taskId: task!.id })}>归档</Button>}
          {task?.archived && <Button kind="ghost" onClick={async () => void (await host()).command('task.unarchive', { taskId: task.id })}>放回看板</Button>}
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
        ) : view.name === 'settings' ? (
          <Settings />
        ) : view.name === 'archived' ? (
          <Archived />
        ) : firstRun ? (
          <Welcome />
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto"><Board /></div>
        )}
      </main>
      {newTaskOpen && <NewTask />}
      {cancelling && tasks[cancelling] && <CancelTask task={tasks[cancelling]} onClose={() => setCancelling(null)} />}
    </div>
  );
}
