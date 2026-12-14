import { useEffect, useState, type ReactNode } from 'react';
import { inShell, isMac, type ShellPrefs } from './host';
import { t } from './i18n';
import { getAppearance, remember, setAppearance, type Appearance } from './prefs';
import { Header, PageTitle } from './Shell';
import { useStore, useTilde } from './store';
import { Button, Icon, Mono, Popup, Ring, type IconName } from './ui';

// 设置，照设计稿的 settings.mjs。macOS 是单独的偏好设置窗口（顶上一排图标标签，标签在左、控件在右）；
// Windows 是主窗口里的一页（一张张卡片）。外观、默认 agent 记在这台设备上；开机启动、关窗后留在托盘是桌面壳的设置。

const APPEARANCES: { id: Appearance; name: 'settings.system' | 'settings.light' | 'settings.dark' }[] = [
  { id: 'system', name: 'settings.system' },
  { id: 'light', name: 'settings.light' },
  { id: 'dark', name: 'settings.dark' },
];

// 桌面壳的设置；在浏览器里打开时没有
function useShellPrefs(): [ShellPrefs | null, <K extends keyof ShellPrefs>(k: K, v: ShellPrefs[K]) => void] {
  const [prefs, setPrefs] = useState<ShellPrefs | null>(null);
  useEffect(() => {
    void window.amotask?.getShellPrefs?.().then(setPrefs);
  }, []);
  const set = <K extends keyof ShellPrefs>(k: K, v: ShellPrefs[K]) => {
    setPrefs((p) => (p ? { ...p, [k]: v } : p));
    void window.amotask?.setShellPref?.(k, v);
  };
  return [prefs, set];
}

function useAppearance(): [Appearance, (a: Appearance) => void] {
  const [look, setLook] = useState(getAppearance());
  return [look, (a) => { setLook(a); setAppearance(a); }];
}

function useDefaultAgent(): [string, (id: string) => void, { value: string; label: string }[]] {
  const agents = useStore((s) => s.agents);
  const usable = agents.filter((a) => a.installed);
  // 只记人选过的；显示的值每次现算。设置窗口打开时 agent 列表还没取到，不能在一开始就定下来（那样会一直是空的）
  const [picked, setPicked] = useState(() => remember.get('agent'));
  const agent = usable.find((a) => a.id === picked)?.id ?? usable[0]?.id ?? '';
  return [agent, (id) => { setPicked(id); remember.set('agent', id); }, usable.map((a) => ({ value: a.id, label: a.label }))];
}

// 这台电脑上检测到了什么：agent 放在 Agent 那里；git、gh 这些工具单独一块
function Detected({ show }: { show: 'agents' | 'tools' }) {
  const agents = useStore((s) => s.agents);
  const device = useStore((s) => s.device);
  const row = (ok: boolean, name: string, detail: string, first?: boolean) => (
    <div key={name} className={`flex flex-wrap items-center gap-x-2.5 gap-y-0.5 px-3 py-1.5 ${isMac ? 'min-h-9' : 'min-h-10'} ${first ? '' : 'border-t border-line'}`}>
      <span className="flex w-4 justify-center">{ok ? <span className="flex text-green"><Icon name="check" /></span> : <Ring />}</span>
      <span className="font-semibold">{name}</span>
      <span className="min-w-0 flex-[1_1_200px] text-[length:var(--fs2)] text-fg3">{detail}</span>
    </div>
  );
  return (
    // Windows 的设置页里和上下的卡片一样用控件圆角
    <div className={`overflow-hidden border border-line bg-surface ${isMac ? 'rounded-card' : 'rounded-ctrl'}`}>
      {show === 'tools' && (
        <>
          {row(!!device?.git.installed, 'Git', !device ? '…' : device.git.installed ? (device.git.version ?? '') : t('settings.gitMissing'), true)}
          {row(!!device?.gh.installed, 'GitHub CLI（gh）', !device ? '…' : device.gh.installed ? (device.gh.version ?? '') : t('settings.ghMissing'))}
        </>
      )}
      {show === 'agents' && agents.map((a, i) =>
        row(
          a.installed && a.login !== 'none',
          a.label,
          !a.installed
            ? (a.detail ?? t('settings.agentMissing'))
            : [a.version && a.version !== '0' ? a.version : '', a.login === 'subscription' ? t('welcome.loggedIn') : a.login === 'apiKey' ? t('welcome.apiKey') : a.login === 'none' ? a.detail || t('welcome.notLoggedIn', { agent: a.label }) : a.detail].filter(Boolean).join(' · '),
          i === 0,
        ),
      )}
    </div>
  );
}

// 外观的小缩略图：一个迷你窗口，跟随系统是左浅右深
function Thumb({ kind, selected }: { kind: Appearance; selected: boolean }) {
  const pal = { light: ['#FFFFFF', '#E9EBEF', '#D5D8DE'], dark: ['#1C1D20', '#2B2D31', '#42454C'] } as const;
  const mini = ([bg, side, bar]: readonly [string, string, string]) => (
    <span className="flex flex-1" style={{ background: bg }}>
      <span className="w-[30%]" style={{ background: side }} />
      <span className="flex flex-1 flex-col gap-1 px-1.5 py-[7px]">
        <span className="h-[5px] w-[70%] rounded-[3px]" style={{ background: bar }} />
        <span className="flex-1 rounded-[3px]" style={{ background: side }} />
      </span>
    </span>
  );
  return (
    <span aria-hidden="true" className={`box-border flex h-[68px] w-[108px] overflow-hidden rounded-[9px] border-2 ${selected ? 'border-accent-fg' : 'border-line'}`}>
      {kind === 'system' ? <>{mini(pal.light)}{mini(pal.dark)}</> : mini(pal[kind])}
    </span>
  );
}

// ---------- macOS：偏好设置窗口的内容 ----------
function MacPane() {
  const [tab, setTab] = useState<'general' | 'agent'>('general');
  const [look, setLook] = useAppearance();
  const [agent, setAgent, agentOptions] = useDefaultAgent();
  const [prefs, setPref] = useShellPrefs();
  const device = useStore((s) => s.device);
  const tilde = useTilde();
  const tabBtn = (key: 'general' | 'agent', icon: IconName, label: string) => (
    <button type="button" aria-pressed={tab === key} onClick={() => setTab(key)} className={`no-drag flex min-w-16 flex-col items-center gap-[3px] rounded-[6px] px-2 pb-[5px] pt-1.5 text-[11px] ${tab === key ? 'bg-sel text-accent-fg' : 'text-fg2 hover:text-fg'}`}>
      <Icon name={icon} size={20} />
      <span>{label}</span>
    </button>
  );
  const row = (label: string, control: ReactNode, top?: boolean) => (
    <div className={`flex gap-3.5 ${top ? 'items-start' : 'items-center'}`}>
      <span className={`w-[150px] shrink-0 text-right text-fg2 ${top ? 'pt-0.5' : ''}`}>{label}</span>
      <div className="min-w-0 flex-1">{control}</div>
    </div>
  );
  const tick = (text: string, checked: boolean, onChange: (v: boolean) => void, disabled?: boolean) => (
    <label className={`inline-flex items-center gap-2 ${disabled ? 'text-fg3' : 'cursor-pointer'}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="m-0 accent-accent" />
      <span>{text}</span>
    </label>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="drag shrink-0 border-b border-line bg-chrome pb-2">
        <div className="relative flex h-[38px] items-center justify-center">
          <h1 className="m-0 text-[13px] font-semibold">{tab === 'general' ? t('settings.general') : 'Agent'}</h1>
        </div>
        <div className="flex justify-center gap-1">
          {tabBtn('general', 'gear', t('settings.general'))}
          {tabBtn('agent', 'spark', 'Agent')}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'general' ? (
          <div className="flex flex-col gap-[18px] pb-6 pl-6 pr-14 pt-[26px]">
            {row(
              t('settings.appearance'),
              <div className="flex flex-col gap-2">
                <div role="radiogroup" aria-label={t('settings.appearance')} className="flex flex-wrap gap-4">
                  {APPEARANCES.map((a) => (
                    <label key={a.id} className="flex cursor-pointer flex-col items-center gap-1.5">
                      <Thumb kind={a.id} selected={look === a.id} />
                      <span className="inline-flex items-center gap-1.5">
                        <input type="radio" name="appearance" checked={look === a.id} onChange={() => setLook(a.id)} className="m-0 accent-accent" />
                        {t(a.name)}
                      </span>
                    </label>
                  ))}
                </div>
                <span className="text-[length:var(--fs2)] text-fg3">{t('settings.appearanceHintMac')}</span>
              </div>,
              true,
            )}
            {inShell && prefs && (
              <>
                <div className="ml-[164px] h-px bg-line" />
                {row(t('settings.startup'), <div className="flex flex-col gap-0.5">{tick(t('settings.openAtLogin'), prefs.openAtLogin, (v) => setPref('openAtLogin', v), !prefs.canOpenAtLogin)}{!prefs.canOpenAtLogin && <span className="text-[length:var(--fs2)] text-fg3">{t('settings.openAtLoginDev')}</span>}</div>)}
                {row(t('settings.onClose'), <div className="flex flex-col gap-0.5">{tick(t('settings.keepInMenuBar'), prefs.keepInTray, (v) => setPref('keepInTray', v))}<span className="text-[length:var(--fs2)] text-fg3">{t('settings.quitHint')}</span></div>)}
                {row(t('settings.notify'), <div className="flex flex-col gap-0.5">{tick(t('settings.notifyTick'), prefs.notify, (v) => setPref('notify', v))}<span className="text-[length:var(--fs2)] text-fg3">{t('settings.notifyHint')}</span></div>)}
                {row(t('settings.updates'), <div className="flex flex-col gap-0.5">{tick(t('settings.updatesTick'), prefs.checkUpdates, (v) => setPref('checkUpdates', v), !prefs.canCheckUpdates)}<span className="text-[length:var(--fs2)] text-fg3">{prefs.canCheckUpdates ? t('settings.updatesHint') : t('settings.updatesDev')}</span></div>)}
              </>
            )}
            {row(t('settings.tools'), <Detected show="tools" />, true)}
            {row(
              t('settings.dataDir'),
              <div className="flex flex-wrap items-center gap-2.5">
                <Mono className="break-all text-fg2">{device ? tilde(device.dataDir) : '…'}</Mono>
                {window.amotask?.revealDataDir && <Button small onClick={() => void window.amotask?.revealDataDir?.()}>{t('settings.revealMac')}</Button>}
              </div>,
            )}
            {row('', <span className="text-[length:var(--fs2)] text-fg3">{t('settings.about', { version: device?.version ?? '…', device: device?.name.replace(/\.local$/, '') ?? '…' })}</span>)}
          </div>
        ) : (
          <div className="flex flex-col gap-[18px] pb-6 pl-6 pr-14 pt-[26px]">
            {row(t('settings.defaultAgent'), <div className="flex flex-col gap-1.5"><span className="w-fit"><Popup label={t('settings.defaultAgent')} value={agent} onChange={setAgent} options={agentOptions} /></span><span className="text-[length:var(--fs2)] text-fg3">{t('settings.defaultAgentHint')}</span></div>)}
            {row(t('settings.detectedAgents'), <Detected show="agents" />, true)}
          </div>
        )}
      </div>
    </div>
  );
}

// mac 桌面壳里单独打开的设置窗口（760 × 480）
export function SettingsWindow() {
  return (
    <div className="flex h-full flex-col bg-window">
      <MacPane />
    </div>
  );
}

// ---------- Windows：主窗口里的一页 ----------
function WinPage() {
  const [look, setLook] = useAppearance();
  const [agent, setAgent, agentOptions] = useDefaultAgent();
  const [prefs, setPref] = useShellPrefs();
  const device = useStore((s) => s.device);
  const tilde = useTilde();
  const group = (text: string) => <h2 className="m-0 mt-3 text-[length:var(--fs)] font-semibold">{text}</h2>;
  const card = (icon: IconName, title: string, desc: ReactNode, control?: ReactNode, extra?: ReactNode) => (
    <div className="rounded-ctrl border border-line bg-surface">
      <div className="box-border flex min-h-16 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
        <span className="flex text-fg2"><Icon name={icon} size={18} /></span>
        <div className="flex min-w-0 flex-[1_1_260px] flex-col">
          <span>{title}</span>
          <span className="text-[length:var(--fs2)] text-fg3">{desc}</span>
        </div>
        {control}
      </div>
      {extra}
    </div>
  );
  const toggle = (on: boolean, onChange: (v: boolean) => void, label: string, disabled?: boolean) => (
    <span className={`inline-flex items-center gap-2.5 ${disabled ? 'opacity-50' : ''}`}>
      <span>{on ? t('settings.on') : t('settings.off')}</span>
      <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} className={`relative h-5 w-10 rounded-[10px] border p-0 ${on ? 'border-accent bg-accent' : 'border-fg3 bg-transparent'}`}>
        <span className={`absolute top-[3px] size-3 rounded-full ${on ? 'right-[3px] bg-on-accent' : 'left-[3px] bg-fg2'}`} />
      </button>
    </span>
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="flex max-w-[820px] flex-col gap-1.5 px-5 pb-6 pt-2">
        {group(t('settings.appearance'))}
        {card(
          'monitor',
          t('settings.theme'),
          t('settings.appearanceHintWin'),
          <span className="text-fg2">{t(APPEARANCES.find((a) => a.id === look)!.name)}</span>,
          APPEARANCES.map((a) => (
            <label key={a.id} className="flex min-h-9 cursor-pointer items-center gap-2.5 border-t border-line pl-[50px] pr-4">
              <input type="radio" name="theme" checked={look === a.id} onChange={() => setLook(a.id)} className="m-0 accent-accent" />
              <span>{t(a.name)}</span>
            </label>
          )),
        )}
        {inShell && prefs && (
          <>
            {group(t('settings.general'))}
            {card('up', t('settings.openAtLoginWin'), prefs.canOpenAtLogin ? t('settings.openAtLoginWinHint') : t('settings.openAtLoginDev'), toggle(prefs.openAtLogin, (v) => setPref('openAtLogin', v), t('settings.openAtLoginWin'), !prefs.canOpenAtLogin))}
            {card('bell', t('settings.notify'), t('settings.notifyHint'), toggle(prefs.notify, (v) => setPref('notify', v), t('settings.notify')))}
            {card('up', t('settings.updates'), prefs.canCheckUpdates ? t('settings.updatesHint') : t('settings.updatesDev'), toggle(prefs.checkUpdates, (v) => setPref('checkUpdates', v), t('settings.updates'), !prefs.canCheckUpdates))}
            {card('x', t('settings.onCloseWin'), t('settings.onCloseWinHint'), (
              <Popup
                label={t('settings.onCloseWin')}
                value={prefs.keepInTray ? 'tray' : 'quit'}
                onChange={(v) => setPref('keepInTray', v === 'tray')}
                options={[{ value: 'tray', label: t('settings.keepInTray') }, { value: 'quit', label: t('settings.quitOnClose') }]}
              />
            ))}
          </>
        )}
        {group('Agent')}
        {card('spark', t('settings.defaultAgent'), t('settings.defaultAgentHint'), <Popup label={t('settings.defaultAgent')} value={agent} onChange={setAgent} options={agentOptions} />)}
        <Detected show="agents" />
        {group(t('settings.tools'))}
        <Detected show="tools" />
        {group(t('settings.data'))}
        {card('folder', t('settings.dataDir'), <Mono className="break-all">{device ? tilde(device.dataDir) : '…'}</Mono>, window.amotask?.revealDataDir ? <Button onClick={() => void window.amotask?.revealDataDir?.()}>{t('settings.revealWin')}</Button> : undefined)}
        <p className="m-0 mt-3 text-[length:var(--fs2)] text-fg3">{t('settings.about', { version: device?.version ?? '…', device: device?.name ?? '…' })}</p>
      </div>
    </div>
  );
}

// 主窗口里的设置页：Windows 用卡片的样子；mac 在浏览器里打开时（没有单独的窗口）把偏好设置的内容放在这里
export function SettingsPage() {
  return (
    <>
      <Header left={<PageTitle>{t('settings.title')}</PageTitle>} />
      {isMac ? (
        <div className="flex min-h-0 flex-1 justify-center overflow-y-auto p-6">
          <div className="flex h-[480px] w-[760px] max-w-full overflow-hidden rounded-card border border-line">
            <MacPane />
          </div>
        </div>
      ) : (
        <WinPage />
      )}
    </>
  );
}
