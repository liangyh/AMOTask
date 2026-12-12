import { useEffect, useState } from 'react';
import type { ProjectGit } from '@amotask/protocol';
import { host, isMac, keyHint } from './host';
import { t } from './i18n';
import { remember } from './prefs';
import { Bare, addProject, pickProjectFolder } from './Shell';
import { useStore } from './store';
import { Button, Icon, Ring } from './ui';

// 首次启动，照设计稿的 welcome：没有侧栏的窗口，列出这台电脑上检测到了什么，选一个项目，然后开始用。
// 和设计稿不一样的地方：不检测登录状态，也不列「最近用过的仓库」（各家 agent 记的方式不一样），项目由人选一次。

export const isWelcomed = () => remember.get('welcomed') === '1';

export function Welcome({ onDone }: { onDone(): void }) {
  const agents = useStore((s) => s.agents);
  const device = useStore((s) => s.device);
  const projects = useStore((s) => s.projects);
  const list = Object.values(projects).sort((a, b) => a.createdAt - b.createdAt);
  const [chosen, setChosen] = useState('');
  const [branches, setBranches] = useState<Record<string, string | null>>({});
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!chosen && list[0]) setChosen(list[0].id);
  }, [chosen, list]);
  // 每个项目现在在哪个分支上
  useEffect(() => {
    void (async () => {
      const h = await host();
      for (const p of list) {
        if (p.id in branches) continue;
        const info: ProjectGit | null = await h.query('project.git', { projectId: p.id }).then((r) => r.data, () => null);
        setBranches((b) => ({ ...b, [p.id]: info?.current ?? null }));
      }
    })();
  }, [list.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const realAgents = agents.filter((a) => a.id !== 'fake');
  const ready = !!device?.git.installed && realAgents.some((a) => a.installed);
  const add = async () => {
    const dir = await pickProjectFolder();
    if (!dir) return;
    const r = await addProject(dir);
    if (!r.ok) return setError(r.message);
    setError(null);
    setChosen(r.projectId);
  };
  const start = () => {
    remember.set('welcomed', '1');
    if (chosen) remember.set('project', chosen);
    onDone();
  };

  const box = 'overflow-hidden rounded-card border border-line bg-surface';
  const rowH = isMac ? 'min-h-9' : 'min-h-10';
  const h2 = (text: string, hint?: string) => (
    <div className="mb-2 flex items-baseline justify-between gap-3">
      <h2 className="m-0 text-[length:var(--fs)] font-semibold">{text}</h2>
      {hint && <span className="text-[length:var(--fs2)] text-fg3">{hint}</span>}
    </div>
  );
  const check = (ok: boolean, name: string, detail: string, first?: boolean) => (
    <div key={name} className={`flex flex-wrap items-center gap-x-2.5 gap-y-1 px-3 py-1 ${rowH} ${first ? '' : 'border-t border-line'}`}>
      <span className="flex w-4 justify-center">{ok ? <span className="flex text-green"><Icon name="check" /></span> : <Ring />}</span>
      <span className="font-semibold">{name}</span>
      <span className="min-w-0 flex-[1_1_200px] text-[length:var(--fs2)] text-fg3">{detail}</span>
    </div>
  );

  return (
    <Bare>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6" onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && start()}>
        <div className={`flex w-full max-w-[620px] flex-col gap-6 ${isMac ? 'pb-[52px]' : 'pb-5'}`}>
          <div className="flex flex-col gap-1.5">
            <h1 className="m-0 text-[24px] font-semibold leading-8">{ready ? t('welcome.ready') : t('welcome.almost')}</h1>
            <p className="m-0 text-fg2">{ready ? t('welcome.readyBody') : t('welcome.almostBody')}</p>
          </div>
          <div>
            {h2(t('welcome.found'))}
            <div className={box}>
              {check(!!device?.git.installed, 'Git', !device ? '…' : device.git.installed ? (device.git.version ?? '') : t('welcome.gitMissing'), true)}
              {realAgents.map((a) => check(a.installed, a.label, a.installed ? t('welcome.agentFound', { version: a.version ?? '' }) : t('welcome.agentMissing')))}
            </div>
          </div>
          <div>
            {h2(t('welcome.project'), t('welcome.projectHint'))}
            <div className={box}>
              {list.map((p, i) => (
                <label key={p.id} className={`flex cursor-pointer items-center gap-2.5 px-3 ${rowH} ${i ? 'border-t border-line' : ''} ${chosen === p.id ? 'bg-accent-soft' : ''}`}>
                  <input type="radio" name="repo" checked={chosen === p.id} onChange={() => setChosen(p.id)} className="m-0 accent-accent" />
                  <span className="flex text-fg3"><Icon name="folder" /></span>
                  <span className={chosen === p.id ? 'font-semibold' : ''}>{p.name}</span>
                  <span className={`min-w-0 flex-1 truncate font-mono text-xs ${chosen === p.id ? 'text-fg2' : 'text-fg3'}`}>{p.path}</span>
                  {branches[p.id] && <span className={`inline-flex items-center gap-1 text-[length:var(--fs2)] ${chosen === p.id ? 'text-fg2' : 'text-fg3'}`}><Icon name="branch" size={13} />{branches[p.id]}</span>}
                </label>
              ))}
              {!list.length && <div className={`flex items-center px-3 text-fg3 ${rowH}`}>{t('welcome.noProject')}</div>}
            </div>
            <div className="mt-2"><Button small kind="ghost" icon="folder" onClick={() => void add()}>{list.length ? t('welcome.pickOther') : t('welcome.pick')}</Button></div>
            {error && <p role="alert" className="m-0 mt-1 text-[length:var(--fs2)] text-red">{error}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button kind="primary" hint={keyHint('enter')} onClick={start}>{t('welcome.start')}</Button>
            <span className="min-w-0 flex-[1_1_240px] text-[length:var(--fs2)] text-fg3">{t('welcome.later')}</span>
          </div>
        </div>
      </div>
    </Bare>
  );
}
