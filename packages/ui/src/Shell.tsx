import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { host, inShell, isMac, keyHint, type UpdateInfo } from './host';
import { t } from './i18n';
import { useInbox } from './Inbox';
import { ROLE, platformIcon } from './Org';
import { remember } from './prefs';
import { deviceLabel, remoteProjectGroups, useStore } from './store';
import { Button, Dot, Icon, Ring, deviceIcon, type IconName } from './ui';

// 窗口外壳：侧栏 + 内容区，照设计稿的 shell()。
// mac：侧栏从窗口顶到底，红绿灯嵌在侧栏左上角，内容区顶上是工具栏（标题在左，搜索和按钮在右）。
// Windows：最上面一条 44 高的标题栏（应用名在左、搜索居中、系统窗口按钮在右），下面是侧栏和一块左上圆角的内容区。

export function SearchBox({ wide }: { wide?: boolean }) {
  const query = useStore((s) => s.query);
  const setQuery = useStore((s) => s.setQuery);
  const box = useRef<HTMLInputElement>(null);
  // ⌘K / Ctrl+K 跳到搜索框
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        box.current?.focus();
        box.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <label className={`no-drag flex h-[var(--ctrl-h)] max-w-full items-center gap-1.5 rounded-ctrl border border-line bg-field px-2 text-fg3 ${wide ? 'w-full' : 'w-[220px]'}`}>
      <Icon name="search" size={14} />
      <input
        ref={box}
        type="search"
        aria-label={t('search.label')}
        placeholder={t('search.placeholder')}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setQuery('');
            box.current?.blur();
          }
        }}
        className="min-w-0 flex-1 border-0 bg-transparent p-0 text-fg outline-0 [&::-webkit-search-cancel-button]:hidden"
      />
      {!query && <span className="whitespace-nowrap text-[length:var(--fs3)]">{keyHint('K')}</span>}
    </label>
  );
}

// 内容区顶上的工具栏。mac 上它也是拖动窗口的地方。
export function Header({ left, right }: { left: ReactNode; right?: ReactNode }) {
  return (
    <header className={`flex shrink-0 flex-wrap items-center gap-2.5 border-b border-line py-2 ${isMac ? 'drag min-h-[52px] px-4' : 'min-h-14 px-5'}`}>
      <div className="flex min-w-0 flex-[1_1_240px] items-center gap-2.5">{left}</div>
      <div className="no-drag flex items-center gap-2">
        {isMac && <SearchBox />}
        {right}
      </div>
    </header>
  );
}

export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className="m-0 min-w-0 truncate text-[15px] font-semibold">{children}</h1>;
}

// action：鼠标移上去（或键盘移到这一行）时在右边出现的小按钮，比如项目设置；出现时盖住数字
function NavItem({ icon, label, active, badge, count, trail, onClick, title, action }: {
  icon: IconName; label: string; active?: boolean; badge?: number; count?: number; trail?: ReactNode; onClick(): void; title?: string;
  action?: { icon: IconName; label: string; onClick(): void };
}) {
  const row = (
    <button
      type="button"
      title={title}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      className={`relative flex h-[var(--nav-h)] shrink-0 items-center gap-2 rounded-ctrl text-left ${isMac ? 'px-2' : 'px-3'} ${active ? 'bg-sel text-fg' : 'text-fg2 hover:text-fg'}`}
    >
      {/* Windows：选中项左边有一根强调色的短条 */}
      {!isMac && active && <span aria-hidden="true" className="absolute left-0 top-1/2 -mt-2 h-4 w-[3px] rounded-[2px] bg-accent-fg" />}
      <span className={`flex ${active ? 'text-accent-fg' : 'text-fg3'}`}><Icon name={icon} /></span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {!!badge && <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[9px] bg-amber-solid px-[5px] text-[11px] font-semibold leading-none text-on-amber">{badge}</span>}
      {!!count && <span className={`text-[length:var(--fs2)] ${active ? 'text-fg2' : 'text-fg3'} ${action ? 'group-hover:invisible group-focus-within:invisible' : ''}`}>{count}</span>}
      {trail}
    </button>
  );
  if (!action) return row;
  return (
    <div className="group relative flex shrink-0 flex-col">
      {row}
      <button
        type="button"
        aria-label={action.label}
        title={action.label}
        onClick={action.onClick}
        className={`absolute top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-[5px] text-fg3 opacity-0 hover:text-fg focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 ${isMac ? 'right-1' : 'right-2'}`}
      >
        <Icon name={action.icon} size={13} />
      </button>
    </div>
  );
}

function Sidebar({ onAddProject }: { onAddProject(): void }) {
  const view = useStore((s) => s.view);
  const open = useStore((s) => s.open);
  const tasks = useStore((s) => s.tasks);
  const projects = useStore((s) => s.projects);
  const projectFilter = useStore((s) => s.projectFilter);
  const setProjectFilter = useStore((s) => s.setProjectFilter);
  const device = useStore((s) => s.device);
  const connected = useStore((s) => s.connected);
  const archived = useStore((s) => s.archived);
  const inbox = useInbox().length;
  const org = useStore((s) => s.org);
  const deviceFilter = useStore((s) => s.deviceFilter);
  const setDeviceFilter = useStore((s) => s.setDeviceFilter);
  const inOrg = !!org?.org;
  const orgTasks = useStore((s) => s.orgTasks);
  // 等批准的加入申请：所有者和管理员要处理，在「设备与成员」上标出来
  const requests = useStore((s) => (s.org?.me && s.org.me.role !== 'member' ? s.requests.length : 0));
  const application = org?.application ?? null;
  const remoteGroups = remoteProjectGroups(org);
  const openTask = view.name === 'task' ? (tasks[view.taskId] ? 'board' : archived[view.taskId] ? 'archived' : 'board') : null;
  const onBoard = (view.name === 'board' || openTask === 'board') && !projectFilter && !deviceFilter;
  const list = Object.values(projects).sort((a, b) => a.createdAt - b.createdAt);
  const pad = isMac ? 'px-2' : 'px-3';

  return (
    <>
      {inOrg ? (
        // 在一个组织里：顶上是组织的名字，点了去「设备与成员」
        <button type="button" title={t('org.navDevices')} onClick={() => open({ name: 'org' })} className={`no-drag mb-1.5 flex h-[calc(var(--nav-h)+6px)] shrink-0 items-center gap-2 rounded-ctrl text-left font-semibold hover:bg-sel/60 ${pad}`}>
          <span aria-hidden="true" className="inline-flex size-5 shrink-0 items-center justify-center rounded-[5px] bg-accent text-[11px] text-on-accent">{org!.org!.name.slice(0, 1)}</span>
          <span className="min-w-0 flex-1 truncate">{org!.org!.name}</span>
        </button>
      ) : (
        // 还没加入组织：只有这台电脑上的东西
        <div className={`mb-1.5 flex h-[calc(var(--nav-h)+6px)] shrink-0 items-center gap-2 font-semibold ${pad}`}>
          <span aria-hidden="true" className="inline-flex size-5 items-center justify-center rounded-[5px] bg-bubble text-fg2"><Icon name={deviceIcon} size={13} /></span>
          <span className="min-w-0 flex-1 truncate">{t('nav.local')}</span>
        </div>
      )}
      <NavItem icon="bell" label={t('nav.inbox')} active={view.name === 'inbox'} badge={inbox} onClick={() => open({ name: 'inbox' })} />
      <NavItem icon="board" label={t('nav.board')} active={onBoard} onClick={() => { setDeviceFilter(''); setProjectFilter(''); }} />
      {inOrg && <NavItem icon="people" label={t('org.navDevices')} active={view.name === 'org'} badge={requests} onClick={() => open(requests ? { name: 'org', tab: 'requests' } : { name: 'org' })} />}
      <div className={`mt-3 flex h-6 shrink-0 items-center justify-between text-[length:var(--fs3)] font-semibold text-fg3 ${pad}`}>
        <span>{t('nav.projects')}</span>
        <button type="button" aria-label={t('nav.addProject')} title={t('nav.addProject')} onClick={onAddProject} className="inline-flex size-5 items-center justify-center rounded-[4px] text-fg3 hover:text-fg">
          <Icon name="plus" size={13} />
        </button>
      </div>
      {list.map((p) => (
        <NavItem
          key={p.id}
          icon="folder"
          label={p.name}
          title={p.path}
          active={view.name === 'board' && projectFilter === p.id}
          count={Object.values(tasks).filter((x) => x.projectId === p.id).length}
          onClick={() => setProjectFilter(projectFilter === p.id ? '' : p.id)}
          action={{ icon: 'gear', label: t('nav.projectSettings'), onClick: () => useStore.getState().setProjectSettings(p.id) }}
        />
      ))}
      {!list.length && <p className={`m-0 text-[length:var(--fs2)] text-fg3 ${pad}`}>{t('nav.noProjects')}</p>}
      {/* 组织里别的设备上的项目：按主人和设备分开列，点一个看板只看它的任务。只有名字，路径和代码都在那台设备上 */}
      {remoteGroups.map((g) => (
        <Fragment key={g.device.id}>
          <div className={`mt-2 flex h-6 shrink-0 items-center gap-1.5 text-[length:var(--fs3)] font-semibold text-fg3 ${pad}`} title={g.label}>
            <Icon name={platformIcon(g.device.platform)} size={12} />
            <span className="min-w-0 truncate">{t('nav.projectsOf', { who: g.label })}</span>
          </div>
          {g.projects.map((p) => (
            <NavItem
              key={p.id}
              icon="folder"
              label={p.name}
              title={`${g.label} · ${p.name}`}
              active={view.name === 'board' && projectFilter === p.id}
              count={Object.values(orgTasks).filter((x) => x.task.projectId === p.id && !x.task.archived).length}
              onClick={() => setProjectFilter(projectFilter === p.id ? '' : p.id)}
            />
          ))}
        </Fragment>
      ))}
      {/* 组织里的设备：点一台，看板只看它上面的任务 */}
      {inOrg && (
        <>
          <div className={`mt-3 flex h-6 shrink-0 items-center text-[length:var(--fs3)] font-semibold text-fg3 ${pad}`}>{t('org.navSection')}</div>
          {org!.devices.map((d) => {
            const mine = d.id === org!.me?.deviceId;
            const key = mine ? 'local' : d.id;
            return (
              <NavItem
                key={d.id}
                icon={platformIcon(d.platform)}
                label={mine ? `${d.name}（${t('org.thisDevice')}）` : deviceLabel(org, d)}
                active={view.name === 'board' && deviceFilter === key}
                trail={d.online ? <Dot className="bg-green-dot" /> : <Ring />}
                title={`${deviceLabel(org, d)} · ${t(d.online ? 'org.online' : 'org.offlineState')}`}
                onClick={() => setDeviceFilter(deviceFilter === key ? '' : key)}
              />
            );
          })}
        </>
      )}
      <div className="flex-[1_1_12px]" />
      {/* 还没有组织：在这里创建或加入（Host 是旧版本、不认识组织时不显示） */}
      {org && !inOrg && (
        <button type="button" onClick={() => useStore.getState().setOrgDialog('join')} className={`mb-1.5 flex shrink-0 items-start gap-2 rounded-card border border-dashed border-line py-2 text-left text-[length:var(--fs2)] leading-[17px] text-fg3 hover:text-fg2 ${pad}`}>
          <span className="mt-px flex"><Icon name="people" size={14} /></span>
          <span>{application ? t(application.state === 'rejected' ? 'org.appliedRejected' : 'org.applied', { name: application.orgName }) : t('org.hint')}</span>
        </button>
      )}
      <NavItem icon="archive" label={t('nav.archived')} active={view.name === 'archived' || openTask === 'archived'} onClick={() => open({ name: 'archived' })} />
      {/* 设置入口放在侧栏底部。mac 桌面应用里点了打开单独的设置窗口（应用菜单里的「设置…」⌘, 也行），别的情况在主窗口里打开 */}
      <NavItem icon="gear" label={t('nav.settings')} active={view.name === 'settings'} onClick={() => openSettings()} />
      {/* 最底下：在组织里是我是谁、什么角色；不在组织里是这台设备的名字。右边的点是 Host 连没连上 */}
      <div className={`flex h-[calc(var(--nav-h)+8px)] shrink-0 items-center gap-2 ${pad}`} title={connected ? t('nav.hostOnline') : t('nav.hostOffline')}>
        {inOrg && org!.me ? (
          <>
            <span aria-hidden="true" className="inline-flex size-[22px] items-center justify-center rounded-full border border-line bg-raised text-[11px] text-fg2">{org!.me.name.slice(0, 1)}</span>
            <span className="min-w-0 flex-1 truncate text-fg2">{org!.me.name}</span>
            <span className="whitespace-nowrap text-[length:var(--fs2)] text-fg3">{t(ROLE[org!.me.role])}</span>
          </>
        ) : (
          <>
            <span aria-hidden="true" className="inline-flex size-[22px] items-center justify-center rounded-full border border-line bg-raised text-fg2"><Icon name={deviceIcon} size={12} /></span>
            <span className="min-w-0 flex-1 truncate text-fg2">{device?.name.replace(/\.local$/, '') ?? t('nav.thisDevice')}</span>
          </>
        )}
        <Dot className={connected ? 'bg-green-dot' : 'border border-fg3'} />
      </div>
    </>
  );
}

// mac 桌面壳里设置是单独的窗口；别的情况在主窗口里打开设置页
export function openSettings() {
  if (isMac && window.amotask?.openSettings) void window.amotask.openSettings();
  else useStore.getState().open({ name: 'settings' });
}

// 添加项目：桌面应用里弹系统的选文件夹对话框；浏览器里只能手动填路径
export async function pickProjectFolder(): Promise<string | null> {
  if (window.amotask?.pickFolder) return window.amotask.pickFolder();
  return window.prompt(t('project.pathPrompt'))?.trim() || null;
}
export async function addProject(dir: string): Promise<{ ok: true; projectId: string } | { ok: false; message: string }> {
  const r = await (await host()).command('project.add', { path: dir });
  return r.ok ? { ok: true, projectId: r.data.projectId } : { ok: false, message: r.message };
}

// Windows 的标题栏：应用图标和名字在左（任务页前面有返回），搜索居中，右边给系统画的窗口按钮让出位置
function TitleBar({ search = true }: { search?: boolean }) {
  const view = useStore((s) => s.view);
  const open = useStore((s) => s.open);
  const archived = useStore((s) => s.archived);
  const back = view.name === 'task' ? () => open({ name: archived[view.taskId] ? 'archived' : 'board' }) : null;
  return (
    <div className="drag flex h-11 shrink-0 items-center">
      <div className={`flex min-w-0 flex-1 items-center gap-2.5 ${back ? 'pl-1' : 'pl-4'}`}>
        {back && (
          <button type="button" aria-label={t('common.back')} onClick={back} className="no-drag inline-flex h-9 w-10 items-center justify-center rounded-[4px] text-fg hover:bg-sel">
            <Icon name="left" />
          </button>
        )}
        <span aria-hidden="true" className="inline-flex size-4 items-center justify-center rounded-[4px] bg-accent text-on-accent"><Icon name="spark" size={11} /></span>
        <span className="whitespace-nowrap text-xs">AMOTask</span>
      </div>
      <div className="min-w-0 flex-[0_1_380px]">{search && <SearchBox wide />}</div>
      {/* 系统的最小化、最大化、关闭三个按钮画在这里（46 × 3） */}
      <div className={`flex-1 ${inShell ? 'min-w-[138px]' : ''}`} />
    </div>
  );
}

// 连不上 Host 时，在内容区最上面说一声；连上了就不显示
function HostBanner() {
  const connected = useStore((s) => s.connected);
  const loaded = useStore((s) => s.loaded);
  const [show, setShow] = useState(false);
  // 刚打开时会有一下没连上，过一秒还没连上再提示
  useEffect(() => {
    if (connected || !loaded) return setShow(false);
    const id = setTimeout(() => setShow(true), 1000);
    return () => clearTimeout(id);
  }, [connected, loaded]);
  if (!show) return null;
  return <div role="status" className="shrink-0 border-b border-amber-line bg-amber-soft px-4 py-1.5 text-[length:var(--fs2)] text-amber">{t('host.reconnecting')}</div>;
}

// 在组织里但连不上主机：说清楚哪些照常、哪些要等。刚打开和主机刚断的那一下不提示，过两秒还没连上再说
function HubBanner() {
  const org = useStore((s) => s.org);
  const offline = !!org?.org && !org.connected;
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!offline) return setShow(false);
    const id = setTimeout(() => setShow(true), 2000);
    return () => clearTimeout(id);
  }, [offline]);
  if (!show || !org) return null;
  return (
    <div role="status" className="shrink-0 border-b border-line bg-raised px-4 py-1.5 text-[length:var(--fs2)] text-fg2">
      {t(org.isHost ? 'org.offlineHost' : 'org.offline')}
      {org.outbox > 0 && <span className="text-fg"> {t('org.outbox', { n: org.outbox })}</span>}
    </div>
  );
}

// 应用更新过、后台的 Host 还是旧的：提示重启。由人来点，有任务在跑时写清楚会打断什么，不自动重启
// 有新版本：桌面壳（正式版）去 GitHub 上查到的。点「去下载」打开发布页；「以后再说」这个版本就不再提
function UpdateBanner() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  useEffect(() => {
    void window.amotask?.updateStatus?.().then(setInfo, () => {});
    window.amotask?.onUpdate?.(setInfo);
  }, []);
  if (!info || remember.get('skipUpdate') === info.version) return null;
  return (
    <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-accent-soft px-4 py-1.5 text-[length:var(--fs2)]">
      <span className="min-w-0 flex-1">{t('update.available', { version: info.version, current: info.current })}</span>
      <Button small kind="ghost" onClick={() => { remember.set('skipUpdate', info.version); setInfo(null); }}>{t('update.later')}</Button>
      <Button small kind="primary" onClick={() => void window.amotask?.openUpdate?.()}>{t('update.download')}</Button>
    </div>
  );
}

function OutdatedBanner() {
  const tasks = useStore((s) => s.tasks);
  const [outdated, setOutdated] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void window.amotask?.hostStatus?.().then((r) => setOutdated(r.outdated), () => {});
  }, []);
  if (!outdated) return null;
  const active = Object.values(tasks).filter((x) => x.status === 'running' || x.status === 'needs_input' || x.status === 'preparing' || x.status === 'finishing').length;
  const restart = async () => {
    setBusy(true);
    await window.amotask?.restartHost?.().catch(() => setBusy(false));
  };
  return (
    <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-accent-soft px-4 py-1.5 text-[length:var(--fs2)]">
      <span className="min-w-0 flex-1">
        {t('host.outdated')}
        {active > 0 && <span className="text-fg2"> {t('host.outdatedBusy', { n: active })}</span>}
      </span>
      <Button small kind="primary" disabled={busy} onClick={() => void restart()}>{busy ? t('host.restarting') : t('host.restart')}</Button>
    </div>
  );
}

export function Shell({ children, onAddProject }: { children: ReactNode; onAddProject(): void }) {
  if (isMac) {
    return (
      <div className="relative flex h-full bg-window">
        <nav aria-label={t('nav.label')} className="flex w-[232px] shrink-0 flex-col gap-0.5 border-r border-line bg-chrome px-2.5 pb-2.5">
          {/* 红绿灯的位置；在浏览器里没有红绿灯，留一点边距就行 */}
          <div className={`drag shrink-0 ${inShell ? 'h-[52px]' : 'h-3'}`} />
          <Sidebar onAddProject={onAddProject} />
        </nav>
        <main className="flex min-w-0 flex-1 flex-col">
          <UpdateBanner />
          <OutdatedBanner />
          <HostBanner />
          <HubBanner />
          {children}
        </main>
      </div>
    );
  }
  return (
    <div className="relative flex h-full flex-col bg-chrome">
      <TitleBar />
      <div className="flex min-h-0 flex-1">
        <nav aria-label={t('nav.label')} className="flex w-[232px] shrink-0 flex-col gap-0.5 px-1.5 pb-2 pt-1">
          <Sidebar onAddProject={onAddProject} />
        </nav>
        <main className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-tl-[8px] border-l border-t border-line bg-window">
          <UpdateBanner />
          <OutdatedBanner />
          <HostBanner />
          <HubBanner />
          {children}
        </main>
      </div>
    </div>
  );
}

// 没有侧栏的窗口，首次启动时用
export function Bare({ children }: { children: ReactNode }) {
  if (isMac) {
    return (
      <div className="flex h-full flex-col bg-window">
        <div className={`drag shrink-0 ${inShell ? 'h-[52px]' : 'h-3'}`} />
        {children}
      </div>
    );
  }
  return (
    <div className="flex h-full flex-col bg-chrome">
      <TitleBar search={false} />
      <main className="flex min-h-0 flex-1 flex-col border-t border-line bg-window">{children}</main>
    </div>
  );
}
