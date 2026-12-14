import { useEffect, useRef, useState } from 'react';
import type { ProjectGit, WorkspaceMode } from '@amotask/protocol';
import { host, keyHint } from './host';
import { t, tr } from './i18n';
import { remember } from './prefs';
import { addProject, pickProjectFolder } from './Shell';
import { useStore, useTilde } from './store';
import { Button, Dialog, Icon, Mono, Popup, order } from './ui';

// 新任务对话框。样子照设计稿（board.mjs 的 dialog），内容按后来定的两条（docs/decisions.md D9、D10）：
// 只起标题，不发给 agent；在哪里干活必须由人明确选，不预选、不记上次的选择。

const MODES: { id: WorkspaceMode; name: 'newTask.worktree' | 'newTask.inPlace'; desc: 'newTask.worktreeDesc' | 'newTask.inPlaceDesc' }[] = [
  { id: 'worktree', name: 'newTask.worktree', desc: 'newTask.worktreeDesc' },
  { id: 'in_place', name: 'newTask.inPlace', desc: 'newTask.inPlaceDesc' },
];

const label = (text: string) => <div className="mb-1.5 text-[length:var(--fs2)] font-semibold text-fg2">{text}</div>;

export function NewTask() {
  const tilde = useTilde();
  const close = () => useStore.getState().setNewTaskOpen(false);
  const projects = useStore((s) => s.projects);
  const projectFilter = useStore((s) => s.projectFilter);
  const agents = useStore((s) => s.agents);
  const usable = agents.filter((a) => a.installed);
  const projectList = Object.values(projects).sort((a, b) => a.createdAt - b.createdAt);

  const [title, setTitle] = useState('');
  // 看板正在看某个项目时，就预先选它；不然沿用上次选的项目
  const [projectId, setProjectId] = useState(() => (projects[projectFilter] ? projectFilter : projects[remember.get('project')] ? remember.get('project') : (projectList[0]?.id ?? '')));
  // agent 的显示值每次现算（agent 列表后到时也能选上）：这次对话框里人选的 → 项目设置里的默认 → 设置里的默认（人上次选的）→ 第一个装好的
  const [pickedHere, setAgent] = useState('');
  const projectAgent = usable.find((a) => a.id === projects[projectId]?.defaultAgent)?.id;
  const agent = usable.find((a) => a.id === pickedHere)?.id ?? projectAgent ?? usable.find((a) => a.id === remember.get('agent'))?.id ?? usable[0]?.id ?? '';
  const [mode, setMode] = useState<WorkspaceMode | ''>('');
  const [modeMissing, setModeMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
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
      // 项目设置里指定了基线分支（而且现在还在）就用它，不然用项目目录当前所在的分支
      const preferred = useStore.getState().projects[projectId]?.baseBranch;
      setBase(preferred && info.branches.includes(preferred) ? preferred : (info.current ?? info.defaultBranch ?? info.branches[0] ?? ''));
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
  const ready = !!title.trim() && !!agent && !missingProject && !busy;

  const add = async () => {
    const dir = await pickProjectFolder();
    if (!dir) return;
    const r = await addProject(dir);
    if (!r.ok) return setError(r.message);
    chooseProject(r.projectId);
  };

  const create = async () => {
    if (!ready) return;
    if (project && !mode) {
      setModeMissing(true);
      return setError(t('newTask.modeMissing'));
    }
    setBusy(true);
    const r = await (await host()).command('task.create', {
      title: title.trim(),
      agent,
      ...(project && mode ? { projectId, workspaceMode: mode } : {}),
      // 选的就是项目目录当前所在的分支时不用特意指定
      ...(mode === 'worktree' && base && base !== gitInfo?.current ? { baseBranch: base } : {}),
    });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    // 只记人在这里亲手选的 agent：用了项目的默认，不该改掉设置里的默认
    if (pickedHere) remember.set('agent', pickedHere);
    remember.set('project', projectId);
    close();
    useStore.getState().open({ name: 'task', taskId: r.data.taskId });
  };

  // 底部左边那行字：会在哪里干活
  const where =
    project && mode === 'worktree' ? (
      <><Icon name="branch" size={13} />{tr('newTask.willBranch', { base: <Mono>{base || gitInfo?.current || 'HEAD'}</Mono> })}</>
    ) : project && mode === 'in_place' ? (
      <><Icon name="folder" size={13} /><span className="min-w-0 truncate">{tr('newTask.willEdit', { path: <Mono>{tilde(project.path)}</Mono> })}</span></>
    ) : null;

  return (
    <Dialog
      id="nt-title"
      title={t('newTask.title')}
      onClose={close}
      footer={
        <>
          <span className="inline-flex min-w-0 flex-[1_1_200px] items-center gap-1.5 text-[length:var(--fs2)] text-fg3">{where}</span>
          {order(
            <Button kind="primary" hint={keyHint('enter')} disabled={!ready} onClick={() => void create()}>{t('newTask.create')}</Button>,
            <Button hint={keyHint('esc')} onClick={close}>{t('common.cancel')}</Button>,
          )}
        </>
      }
    >
      <div
        className="flex flex-col gap-4"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void create();
          }
        }}
      >
        <div className="flex flex-col gap-1.5">
          <input
            ref={box}
            type="text"
            aria-label={t('newTask.titleLabel')}
            value={title}
            maxLength={80}
            placeholder={t('newTask.titlePlaceholder')}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              // 输入法正在选字时的回车不算
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
              // 不往外冒泡：外层 div 也接 Ctrl+Enter，冒上去会再建一个任务
              e.preventDefault();
              e.stopPropagation();
              void create();
            }}
            className="block h-[calc(var(--ctrl-h)+8px)] w-full rounded-ctrl border border-accent-fg bg-field px-2.5 text-fg outline-0"
          />
          <span className="text-[length:var(--fs2)] text-fg3">{t('newTask.titleHint')}</span>
        </div>

        <div className="flex flex-wrap gap-3">
          <div className="min-w-0 flex-[1_1_200px]">
            {label(t('newTask.project'))}
            <div className="flex items-center gap-1.5">
              <Popup
                block
                icon="folder"
                label={t('newTask.project')}
                value={projectId}
                onChange={chooseProject}
                options={[{ value: '', label: projectList.length ? t('newTask.noProject') : t('newTask.noProjects') }, ...projectList.map((p) => ({ value: p.id, label: p.name }))]}
              />
              <Button kind="ghost" icon="plus" onClick={() => void add()} title={t('nav.addProject')}>{t('newTask.addProject')}</Button>
            </div>
          </div>
          <div className="min-w-0 flex-[1_1_200px]">
            {label(t('newTask.agent'))}
            <Popup block icon="spark" label={t('newTask.agent')} value={agent} onChange={setAgent} options={usable.map((a) => ({ value: a.id, label: a.label }))} />
            {!pickedHere && projectAgent && <span className="mt-1 block text-[length:var(--fs2)] text-fg3">{t('newTask.projectAgent')}</span>}
          </div>
        </div>
        {missingProject && <span className="-mt-2 text-[length:var(--fs2)] text-amber">{t('newTask.needsProject', { agent: chosenAgent?.label ?? '' })}</span>}

        {/* 在哪里干活必须由人明确选：这决定 agent 会不会直接改项目目录里的文件。没选时整块用琥珀色提醒。 */}
        {project && (
          <fieldset
            aria-required="true"
            aria-invalid={modeMissing && !mode}
            className={`m-0 flex min-w-0 flex-col gap-2 rounded-[calc(var(--radius-ctrl)+2px)] border-2 px-3 pb-3 pt-1.5 ${mode ? 'border-line' : modeMissing ? 'border-red bg-amber-soft' : 'border-amber-line bg-amber-soft'}`}
          >
            <legend className={`px-1 text-[length:var(--fs2)] font-semibold ${mode ? 'text-fg2' : modeMissing ? 'text-red' : 'text-amber'}`}>{t('newTask.where')}</legend>
            {!mode && <p className={`m-0 text-[length:var(--fs2)] font-medium ${modeMissing ? 'text-red' : 'text-amber'}`}>{t('newTask.whereHint', { agent: chosenAgent?.label ?? 'agent' })}</p>}
            <div className="flex flex-wrap gap-2">
              {MODES.map((m) => {
                const blocked = m.id === 'worktree' && !canWorktree;
                return (
                  <label key={m.id} className={`flex min-w-0 flex-[1_1_200px] gap-2 rounded-[calc(var(--radius-ctrl)+2px)] border p-2.5 ${mode === m.id ? 'border-accent-fg bg-accent-soft' : 'border-line bg-surface'} ${blocked ? 'opacity-55' : 'cursor-pointer'}`}>
                    <input type="radio" name="workspace-mode" value={m.id} checked={mode === m.id} disabled={blocked} onChange={() => chooseMode(m.id)} className="mt-[3px] accent-accent" />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="font-semibold">{t(m.name)}</span>
                      <span className="break-words text-[length:var(--fs2)] leading-[17px] text-fg2">
                        {blocked ? (gitInfo?.isGit ? t('newTask.noCommits') : t('newTask.notGit')) : t(m.desc)}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
            {mode === 'worktree' && !!gitInfo?.branches.length && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="text-[length:var(--fs2)] font-semibold text-fg2">{t('newTask.base')}</span>
                <Popup small mono icon="branch" label={t('newTask.base')} value={base} onChange={setBase} options={gitInfo.branches.map((b) => ({ value: b, label: b }))} className="max-w-[240px]" />
                {base !== gitInfo.current && <span className="text-[length:var(--fs2)] text-fg3">{t('newTask.baseNote', { base })}</span>}
              </div>
            )}
          </fieldset>
        )}
        {error && <span role="alert" className="text-[length:var(--fs)] font-semibold text-red">{error}</span>}
      </div>
    </Dialog>
  );
}
