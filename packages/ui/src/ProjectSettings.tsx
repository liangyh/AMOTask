import { useEffect, useState, type ReactNode } from 'react';
import { host, isMac, keyHint } from './host';
import { t } from './i18n';
import { useStore, useTilde } from './store';
import { Button, Dialog, Mono, order } from './ui';

// 项目设置：只用在「独立的 worktree」上——开始前要不要 git fetch、要复制哪些被 git 忽略的文件、建好之后跑什么 setup 脚本。
// 只记在 AMOTask 里，不往项目目录里写东西；项目里的 .worktreeinclude 只读地显示出来。
export function ProjectSettings({ projectId, onClose }: { projectId: string; onClose(): void }) {
  const project = useStore((s) => s.projects[projectId]);
  const tilde = useTilde();
  const [setup, setSetup] = useState(project?.setupScript ?? '');
  const [include, setInclude] = useState(project?.include ?? '');
  const [fetch, setFetch] = useState(project?.fetch ?? true);
  const [repoInclude, setRepoInclude] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void (async () => {
      const r = await (await host()).query('project.git', { projectId }).then((x) => x.data, () => null);
      setRepoInclude(r?.worktreeInclude ?? null);
    })();
  }, [projectId]);
  if (!project) return null;

  const save = async () => {
    setBusy(true);
    const r = await (await host()).command('project.configure', { projectId, setupScript: setup, include, fetch });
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

  return (
    <Dialog
      id="ps-title"
      width={560}
      title={t('project.settingsTitle', { name: project.name })}
      onClose={onClose}
      footer={<>{error && <span role="alert" className="min-w-0 flex-1 text-[length:var(--fs2)] text-red">{error}</span>}<span className="flex-1" />{order(<Button kind="primary" disabled={busy} onClick={() => void save()}>{busy ? t('common.working') : t('project.save')}</Button>, <Button hint={keyHint('esc')} onClick={onClose}>{t('common.cancel')}</Button>)}</>}
    >
      <div className="flex flex-col gap-4">
        <p className="m-0 text-[length:var(--fs2)] text-fg2">
          <Mono className="text-fg3">{tilde(project.path)}</Mono>
          <br />
          {t('project.settingsScope')}
        </p>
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
