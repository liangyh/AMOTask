import { useEffect, useRef, useState } from 'react';
import type { ProjectGit, WorkspaceMode } from '@amotask/protocol';
import { host, keyHint } from './host';
import { t, tr } from './i18n';
import { remember } from './prefs';
import { afterCreate } from './workbench';
import { addProject, pickProjectFolder } from './Shell';
import { deviceLabel, dispatchableProjects, useStore, useTilde } from './store';
import { Button, Dialog, Icon, IconButton, Mono, Popup, order } from './ui';

// 新任务对话框。个人创建和组织派发都遵守两条（docs/decisions.md D9、D10）：
// 只起标题，不发给 agent；在哪里干活必须由人明确选，不预选、不记上次的选择。

const MODES = [
  { id: 'worktree', name: 'desk.worktree', desc: 'desk.isolated' },
  { id: 'in_place', name: 'newTask.inPlace', desc: 'desk.direct' },
] as const;

const label = (text: string) => <div className="mb-1.5 text-[length:var(--fs2)] font-semibold text-fg2">{text}</div>;

export function NewTask() {
  const tilde = useTilde();
  const close = () => useStore.getState().setNewTaskOpen(false);
  const projects = useStore((s) => s.projects);
  const projectFilter = useStore((s) => s.projectFilter);
  const localAgents = useStore((s) => s.agents);
  // 在组织里时可以选在哪台设备上做。选了别的设备，项目和 agent 都是那台设备上报的
  const org = useStore((s) => s.org);
  const deviceFilter = useStore((s) => s.deviceFilter);
  const others = org?.org ? org.devices.filter((d) => d.id !== org.me?.deviceId) : [];
  const area = useStore((s) => s.area);
  const filteredDevice = others.find((d) => d.id === deviceFilter || d.projects.some((p) => p.id === projectFilter));
  // 保留「派发」意图，不把消失的远程设备悄悄换成本机。
  const [dispatching, setDispatching] = useState(!!filteredDevice || (!!org?.org && area === 'org' && !projects[projectFilter]));
  const [deviceId, setDeviceId] = useState(() => dispatching ? (filteredDevice?.id ?? others[0]?.id ?? '') : '');
  const remote = dispatching ? others.find((d) => d.id === deviceId) : undefined;
  const agents = dispatching ? remote?.agents ?? [] : localAgents;
  const usable = agents.filter((a) => a.installed);
  const localList = Object.values(projects).sort((a, b) => a.createdAt - b.createdAt);
  const projectList: { id: string; name: string; isGit: boolean; path?: string; defaultAgent?: string }[] = dispatching ? remote ? dispatchableProjects(org, remote) : [] : localList;
  const remoteLabel = deviceLabel(org, remote);
  // 那台设备的主人让不让我派：不让的话照样能选它，但建之前就说清楚
  const mineToo = remote?.memberId === org?.me?.memberId;
  const denied = !!remote && !mineToo && (remote.policy.dispatch === 'owner' || (remote.policy.dispatch === 'members' && !remote.policy.members.includes(org?.me?.memberId ?? '')));

  const [title, setTitle] = useState('');
  // 看板正在看某个项目时，就预先选它；不然沿用上次选的项目
  const [projectId, setProjectId] = useState(() => (dispatching ? (projectList.find((p) => p.id === projectFilter)?.id ?? projectList[0]?.id ?? '') : projects[projectFilter] ? projectFilter : projects[remember.get('project')] ? remember.get('project') : (localList[0]?.id ?? '')));
  // agent 的显示值每次现算（agent 列表后到时也能选上）：这次对话框里人选的 → 项目设置里的默认 → 设置里的默认（人上次选的）→ 第一个装好的
  const [pickedHere, setAgent] = useState('');
  const projectAgent = dispatching ? undefined : usable.find((a) => a.id === projects[projectId]?.defaultAgent)?.id;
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
  const project = projectList.find((p) => p.id === projectId);
  // 换了设备：项目是那台设备上的，之前选的项目和方式都作废
  const chooseDevice = (id: string) => {
    const d = others.find((x) => x.id === id);
    setDeviceId(id);
    setProjectId(d ? (dispatchableProjects(org, d)[0]?.id ?? '') : projects[remember.get('project')] ? remember.get('project') : (localList[0]?.id ?? ''));
    setAgent('');
    setMode('');
    setModeMissing(false);
    setError(null);
  };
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
    // 别的设备上的项目不在这里查分支：从那台设备上项目目录当前所在的分支开始
    if (!projectId || dispatching) return;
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
  }, [projectId, dispatching]);
  const canWorktree = gitInfo ? gitInfo.isGit && gitInfo.hasCommits : !!project?.isGit;
  const chooseMode = (m: WorkspaceMode) => {
    setMode(m);
    setModeMissing(false);
    setError(null);
  };
  const missingProject = !!chosenAgent?.needsProject && !projectId;
  const unavailable = (dispatching && !remote) || (!!projectId && !project);
  const ready = !!title.trim() && !!agent && !unavailable && !missingProject && !denied && !busy && !(mode === 'worktree' && !canWorktree);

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
    const h = await host();
    // 在别的设备上做：经主机派过去，任务建在那台设备上。同样只起标题，在哪里干活照样是这里明确选的
    const r = remote
      ? await h.command('org.dispatch', { deviceId: remote.id, title: title.trim(), agent, ...(project && mode ? { projectId, workspaceMode: mode } : {}) })
      : await h.command('task.create', {
          title: title.trim(),
          agent,
          ...(project && mode ? { projectId, workspaceMode: mode } : {}),
          // 选的就是项目目录当前所在的分支时不用特意指定
          ...(mode === 'worktree' && base && base !== gitInfo?.current ? { baseBranch: base } : {}),
        });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    // 只记人在这里亲手选的 agent：用了项目的默认，不该改掉设置里的默认。别的设备上的选择不记
    if (pickedHere && !remote) remember.set('agent', pickedHere);
    if (!remote) remember.set('project', projectId);
    useStore.setState((s) => afterCreate(s, dispatching ? 'org' : 'personal', r.data.taskId));
  };

  // 底部左边那行字：会在哪里干活
  const where =
    project && mode === 'worktree' ? (
      <><Icon name="branch" size={13} />{tr('newTask.willBranch', { base: <Mono>{base || gitInfo?.current || 'HEAD'}</Mono> })}</>
    ) : project && mode === 'in_place' ? (
      <><Icon name="folder" size={13} /><span className="min-w-0 truncate">{tr('newTask.willEdit', { path: <Mono>{project.path ? tilde(project.path) : project.name}</Mono> })}</span></>
    ) : null;

  return (
    <Dialog
      id="nt-title" width={470}
      head={<IconButton icon="x" label={t('desk.close')} onClick={close} />}
      title={t('newTask.title')}
      onClose={close}
      onConfirm={create}
      footer={
        <>
          <span className="inline-flex min-w-0 flex-1 items-center gap-1.5 text-[length:var(--fs3)] text-fg3">{where}</span>
          {order(
            <Button kind="primary" title={keyHint('enter')} disabled={!ready} onClick={() => void create()}>{t(dispatching ? 'desk.send' : 'newTask.create')}</Button>,
            <Button kind="ghost" onClick={close}>{t('common.cancel')}</Button>,
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {(org?.org || dispatching) && <div className="grid h-9 grid-cols-2 rounded-ctrl bg-well p-[3px]">
          {[false, true].map((team) => <button type="button" key={String(team)} aria-pressed={dispatching === team}
            onClick={() => {
              if (dispatching === team) return;
              setDispatching(team);
              chooseDevice(team ? (filteredDevice?.id ?? others[0]?.id ?? '') : '');
              if (team && !others.length) setProjectId('');
            }} className={`flex items-center justify-center gap-1.5 rounded-[calc(var(--radius-ctrl)-2px)] text-xs ${dispatching === team ? 'bg-raised font-semibold shadow-xs' : 'text-fg3 hover:text-fg'}`}>
            <Icon name={team ? 'people' : 'lock'} size={14} />{t(team ? 'desk.dispatch' : 'desk.personal')}
          </button>)}
        </div>}
        <div>
          {label(t('newTask.titleLabel'))}
          <input
            ref={box}
            type="text"
            aria-label={t('newTask.titleLabel')}
            value={title}
            maxLength={80}
            placeholder={t('newTask.titlePlaceholder')}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              // 标题里普通回车也可以创建；组合键由整个对话框统一处理。
              if (e.key !== 'Enter' || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing || e.repeat || e.defaultPrevented) return;
              e.preventDefault();
              void create();
            }}
            className="block h-[calc(var(--ctrl-h)+8px)] w-full rounded-ctrl border border-edge bg-field px-2.5 text-fg outline-0 focus:border-accent-fg"
          />
        </div>
        {dispatching && (others.length ? <div>
          {label(t('desk.device'))}
          <Popup block icon="monitor" label={t('desk.device')} value={deviceId} onChange={chooseDevice}
            options={[...(!remote ? [{ value: '', label: t('desk.missingDevice') }] : []), ...others.map((d) => ({ value: d.id, label: d.online ? deviceLabel(org, d) : t('newTask.deviceOffline', { name: deviceLabel(org, d) }) }))]} />
          {denied && <p className="mt-1 text-xs text-red">{t('newTask.remoteDenied', { device: remoteLabel })}</p>}
          {remote && !remote.online && <p className="mt-1 text-xs text-fg2">{t('newTask.remoteOffline')}</p>}
        </div> : <p className="text-xs leading-5 text-fg2">{t('desk.noDevice')}</p>)}
        {unavailable && (!dispatching || !!others.length) && <p role="alert" className="text-xs text-red">{t('desk.missingDevice')}</p>}
        {(!dispatching || remote) && <div className="grid grid-cols-2 gap-3.5">
          <div className="min-w-0">
            {label(t('newTask.project'))}
            <div className="flex items-center gap-1.5">
              <Popup
                block
                icon="folder"
                label={t('newTask.project')}
                value={projectId}
                onChange={chooseProject}
                options={[{ value: '', label: projectList.length ? t('newTask.noProject') : remote ? t('newTask.noRemoteProjects') : t('newTask.noProjects') }, ...projectList.map((p) => ({ value: p.id, label: p.name }))]}
              />
              {!dispatching && <IconButton icon="plus" onClick={() => void add()} label={t('nav.addProject')} />}
            </div>
          </div>
          <div className="min-w-0">
            {label(t('desk.agentLabel'))}
            <Popup block icon="spark" label={t('desk.agentLabel')} value={agent} onChange={setAgent} options={usable.map((a) => ({ value: a.id, label: a.label }))} />
            {!pickedHere && projectAgent && <span className="mt-1 block text-[length:var(--fs2)] text-fg3">{t('newTask.projectAgent')}</span>}
          </div>
        </div>}
        {(!dispatching || remote) && !agent && <span role="alert" className="text-xs text-red">{t('desk.missingAgent')}</span>}
        {missingProject && <span className="-mt-2 text-[length:var(--fs2)] text-red">{t('newTask.needsProject', { agent: chosenAgent?.label ?? '' })}</span>}

        {/* 换项目或设备时把选择作废，两种工作方式都不预选。 */}
        {project && (
          <fieldset aria-required="true" aria-invalid={modeMissing && !mode} className="m-0 min-w-0 border-none p-0">
            <legend className="mb-1.5 text-xs font-semibold text-fg2">{t('desk.where')} <span className={`ml-1 text-[11px] font-normal ${modeMissing ? 'text-red' : 'text-fg3'}`}>{t('desk.chooseEach')}</span></legend>
            <div className="flex flex-col gap-2">
              {MODES.map((m) => {
                const blocked = m.id === 'worktree' && !canWorktree;
                return (
                  <label key={m.id} className={`flex min-w-0 items-center gap-2.5 rounded-ctrl border p-2.5 ${mode === m.id ? 'border-accent-fg bg-accent-soft' : 'border-edge bg-surface'} ${blocked ? 'opacity-55' : 'cursor-pointer'}`}>
                    <input type="radio" name="workspace-mode" value={m.id} checked={mode === m.id} disabled={blocked} onChange={() => chooseMode(m.id)} className="size-3.5 accent-accent" />
                    <Icon name={m.id === 'in_place' ? 'folder' : 'branch'} size={15} />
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
        {(!dispatching || (remote && !denied)) && <p className="m-0 text-xs leading-5 text-fg2">{remote
          ? t('desk.sharedNote', { who: !mineToo && remote.policy.accept === 'manual' ? t('desk.manual', { name: deviceLabel(org, remote, true) }) : '' })
          : t('desk.start')}</p>}
        {error && <span role="alert" className="text-[length:var(--fs)] font-semibold text-red">{error}</span>}
      </div>
    </Dialog>
  );
}
