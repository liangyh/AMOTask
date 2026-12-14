import { useEffect, useState, type ReactNode } from 'react';
import { host, isMac, keyHint } from './host';
import { t } from './i18n';
import { useStore, useTilde } from './store';
import { Button, Dialog, Mono, Popup, order } from './ui';

// 项目设置：
// - 新建任务时预先选的 agent 和基线分支（建的时候还能改；在哪里干活还是每次由人选，D9）
// - 只用在「独立的 worktree」上的：开始前要不要 git fetch、要复制哪些被 git 忽略的文件、建好之后跑什么 setup 脚本
// 只记在 AMOTask 里，不往项目目录里写东西；项目里的 .worktreeinclude 只读地显示出来。
// 左下角可以把项目从 AMOTask 里移除（只是从列表里拿掉，不动磁盘）。
export function ProjectSettings({ projectId, onClose }: { projectId: string; onClose(): void }) {
  const project = useStore((s) => s.projects[projectId]);
  const agents = useStore((s) => s.agents);
  const tilde = useTilde();
  const [setup, setSetup] = useState(project?.setupScript ?? '');
  const [include, setInclude] = useState(project?.include ?? '');
  const [fetch, setFetch] = useState(project?.fetch ?? true);
  const [agent, setAgent] = useState(project?.defaultAgent ?? '');
  const [base, setBase] = useState(project?.baseBranch ?? '');
  const [repoInclude, setRepoInclude] = useState<string | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  useEffect(() => {
    void (async () => {
      const r = await (await host()).query('project.git', { projectId }).then((x) => x.data, () => null);
      setRepoInclude(r?.worktreeInclude ?? null);
      setBranches(r?.branches ?? []);
    })();
  }, [projectId]);
  if (!project) return null;
  if (removing) return <RemoveProject name={project.name} projectId={projectId} onBack={() => setRemoving(false)} onDone={onClose} />;

  const save = async () => {
    setBusy(true);
    const r = await (await host()).command('project.configure', { projectId, setupScript: setup, include, fetch, defaultAgent: agent, baseBranch: base });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    onClose();
  };
  const field = (label: string, hint: ReactNode, control: ReactNode) => (
    <div className="flex flex-col gap-1.5">
      <span className="font-semibold">{label}</span>
      {control}
      <span className="text-[length:var(--fs2)] text-fg3">{hint}</span>
    </div>
  );
  const area = 'box-border block w-full resize-y rounded-ctrl border border-line bg-field px-2.5 py-1.5 font-mono text-xs leading-5 text-fg outline-0 placeholder:text-fg3 placeholder:opacity-70';
  const usable = agents.filter((a) => a.installed || a.id === agent);
  // 记着的分支现在没有了（被删了、改名了），也放进列表里，免得显示成空的
  const branchList = base && !branches.includes(base) ? [base, ...branches] : branches;

  return (
    <Dialog
      id="ps-title"
      width={560}
      title={t('project.settingsTitle', { name: project.name })}
      onClose={onClose}
      footer={
        <>
          <Button kind="danger" small onClick={() => setRemoving(true)}>{t('project.remove')}</Button>
          {error && <span role="alert" className="min-w-0 flex-1 text-[length:var(--fs2)] text-red">{error}</span>}
          <span className="flex-1" />
          {order(<Button kind="primary" disabled={busy} onClick={() => void save()}>{busy ? t('common.working') : t('project.save')}</Button>, <Button hint={keyHint('esc')} onClick={onClose}>{t('common.cancel')}</Button>)}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Mono className="text-[length:var(--fs2)] text-fg3">{tilde(project.path)}</Mono>
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap gap-3">
            <div className="flex min-w-0 flex-[1_1_200px] flex-col gap-1.5">
              <span className="font-semibold">{t('project.defaultAgent')}</span>
              <Popup block icon="spark" label={t('project.defaultAgent')} value={agent} onChange={setAgent} options={[{ value: '', label: t('project.noDefaultAgent') }, ...usable.map((a) => ({ value: a.id, label: a.label }))]} />
            </div>
            <div className="flex min-w-0 flex-[1_1_200px] flex-col gap-1.5">
              <span className="font-semibold">{t('project.baseBranch')}</span>
              <Popup block mono icon="branch" label={t('project.baseBranch')} value={base} onChange={setBase} options={[{ value: '', label: t('project.currentBranch') }, ...branchList.map((b) => ({ value: b, label: b }))]} />
            </div>
          </div>
          <span className="text-[length:var(--fs2)] text-fg3">{t('project.defaultsHint')}</span>
        </div>
        <div className="h-px bg-line" />
        <p className="m-0 text-[length:var(--fs2)] text-fg2">{t('project.settingsScope')}</p>
        <label className={`flex items-start gap-2 ${isMac ? '' : 'min-h-8'}`}>
          <input type="checkbox" checked={fetch} onChange={(e) => setFetch(e.target.checked)} className="m-0 mt-[3px] accent-accent" />
          <span className="flex flex-col gap-0.5">
            <span className="font-semibold">{t('project.fetch')}</span>
            <span className="text-[length:var(--fs2)] text-fg3">{t('project.fetchHint')}</span>
          </span>
        </label>
        {field(
          t('project.include'),
          <>
            {t('project.includeHint')}
            {repoInclude !== null && (
              <span className="mt-1.5 block">
                {t('project.repoInclude')}
                <pre className="m-0 mt-1 max-h-24 overflow-auto rounded-ctrl border border-line bg-surface px-2.5 py-1.5 font-mono text-xs text-fg2">{repoInclude.trim() || t('project.repoIncludeEmpty')}</pre>
              </span>
            )}
          </>,
          <textarea aria-label={t('project.include')} rows={3} value={include} placeholder={t('project.includeExample')} onChange={(e) => setInclude(e.target.value)} className={area} />,
        )}
        {field(
          t('project.setup'),
          t('project.setupHint'),
          <textarea aria-label={t('project.setup')} rows={3} value={setup} placeholder={t('project.setupExample')} onChange={(e) => setSetup(e.target.value)} className={area} />,
        )}
      </div>
    </Dialog>
  );
}

// 移除项目前说清楚：只是从列表里拿掉，磁盘上的东西都不动。项目下还有没结束的任务时 Host 会拒绝，原因显示在这里
function RemoveProject({ name, projectId, onBack, onDone }: { name: string; projectId: string; onBack(): void; onDone(): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    const r = await (await host()).command('run.removeProject', { projectId });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    // 看板正在只看这个项目的话，回到全部
    if (useStore.getState().projectFilter === projectId) useStore.getState().setProjectFilter('');
    onDone();
  };
  return (
    <Dialog
      id="rp-title"
      role="alertdialog"
      width={480}
      title={t('project.removeTitle', { name })}
      onClose={onBack}
      footer={<><span className="flex-1" />{order(<Button kind="danger" disabled={busy} onClick={() => void remove()}>{busy ? t('common.working') : t('project.removeConfirm')}</Button>, <Button hint={keyHint('esc')} onClick={onBack}>{t('project.removeKeep')}</Button>)}</>}
    >
      <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-fg2">
        <li>{t('project.removeDisk')}</li>
        <li>{t('project.removeTasks')}</li>
        <li>{t('project.removeAgain')}</li>
      </ul>
      {error && <span role="alert" className="text-[length:var(--fs2)] text-red">{error}</span>}
    </Dialog>
  );
}
