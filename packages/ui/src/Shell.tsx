import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { host, inShell, isMac, keyHint, type UpdateInfo } from './host';
import { t } from './i18n';
import { inInbox } from './workbench';
import { ROLE } from './Org';
import { remember } from './prefs';
import { deviceLabel, remoteProjectGroups, useEntries, useStore } from './store';
import { Button, Dot, Icon, IconButton, ProjectIcon, deviceIcon, type IconName } from './ui';

// 窄窗口把导航变成抽屉，看板在空间不足时也优先让四列并排。
export function useCompact(max: number) {
  const query = useMemo(() => window.matchMedia(`(max-width: ${max}px)`), [max]);
  const [matches, setMatches] = useState(query.matches);
  useEffect(() => {
    const changed = () => setMatches(query.matches);
    changed();
    query.addEventListener('change', changed);
    return () => query.removeEventListener('change', changed);
  }, [query]);
  return matches;
}

const Rail = createContext({ hidden: false, toggle: () => {} });
export const useRail = () => useContext(Rail);
export function Reveal() {
  const { hidden, toggle } = useRail();
  return hidden ? <span className="reveal shrink-0 items-center"><IconButton icon="sidebar" label={t('desk.sidebarOpen')} onClick={toggle} /></span> : null;
}

export function SearchBox({ wide = false }: { wide?: boolean }) {
  const query = useStore((s) => s.query);
  const setQuery = useStore((s) => s.setQuery);
  const close = useStore((s) => s.closeSearch);
  return (
    <label className="no-drag flex h-8 w-full items-center gap-1.5 rounded-ctrl border border-edge bg-field px-2 text-fg3 focus-within:border-accent-fg">
      <Icon name="search" size={14} />
      <input type="search" data-quick-search autoFocus={!wide} aria-label={t('desk.searchAll')} placeholder={t('search.placeholder')}
        value={query} onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); close(); e.currentTarget.blur(); } }}
        className="min-w-0 flex-1 border-0 bg-transparent p-0 text-fg outline-0 [&::-webkit-search-cancel-button]:hidden" />
      {(!wide || query) ? <button type="button" aria-label={t('board.clearSearch')} className="flex" onClick={close}><Icon name="x" size={14} /></button> : <span className="whitespace-nowrap text-[length:var(--fs3)]">{keyHint('K')}</span>}
    </label>
  );
}

// 内容区顶上的工具栏。mac 上它也是拖动窗口的地方。
export function Header({ left, right }: { left: ReactNode; right?: ReactNode }) {
  return (
    <header className={`flex shrink-0 flex-wrap items-center gap-2.5 border-b border-line py-2 ${isMac ? 'drag min-h-[var(--bar)] px-4' : 'min-h-[var(--bar)] px-5'}`}>
      <div className="flex min-w-0 flex-[1_1_148px] items-center gap-2"><Reveal />{left}</div>
      <div className="no-drag flex items-center gap-2">
        {right}
      </div>
    </header>
  );
}

export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className="m-0 min-w-0 truncate text-[15px] font-semibold">{children}</h1>;
}

// action：鼠标移上去（或键盘移到这一行）时在右边出现的小按钮，比如项目设置；出现时盖住数字
// note：名字后面的小字（别的设备上的项目是谁的）；mark：数字前面的点（这个项目里有事）
function NavItem({ icon, projectId, label, note, active, badge, count, mark, onClick, title, action, quiet }: {
  icon: IconName; projectId?: string; label: string; note?: string; active?: boolean; badge?: number; count?: number; mark?: ReactNode; onClick(): void; title?: string; quiet?: boolean;
  action?: { icon: IconName; label: string; onClick(): void };
}) {
  const row = (
    <button
      type="button"
      title={title}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      className={`relative flex h-[var(--nav-h)] shrink-0 items-center gap-2.5 rounded-ctrl hover:bg-sel/60 text-left ${isMac ? 'px-2' : 'px-3'} ${active ? 'bg-sel font-semibold text-fg' : quiet ? 'text-fg3 hover:text-fg' : 'text-fg2 hover:text-fg'}`}
    >
      {/* Windows：选中项左边有一根强调色的短条 */}
      {!isMac && active && <span aria-hidden="true" className="absolute left-0 top-1/2 -mt-2 h-4 w-[3px] rounded-[2px] bg-accent-fg" />}
      {projectId ? <ProjectIcon id={projectId} /> : <Icon name={icon} />}
      <span className="min-w-0 flex-1 truncate">{label}{note && <span className="text-fg3"> · {note}</span>}</span>
      {mark && <span className={action ? 'group-hover:invisible group-focus-within:invisible' : undefined}>{mark}</span>}
      {!!badge && <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-md bg-badge px-[5px] text-[11px] font-semibold leading-none text-amber">{badge}</span>}
      {!!count && <span className={`text-[length:var(--fs2)] ${active ? 'text-fg2' : 'text-fg3'} ${action ? 'group-hover:invisible group-focus-within:invisible' : ''}`}>{count}</span>}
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
        className={`absolute top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-[5px] bg-chrome text-fg3 opacity-0 hover:text-fg focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 ${isMac ? 'right-1' : 'right-2'}`}
      >
        <Icon name={action.icon} size={13} />
      </button>
    </div>
  );
}

// 侧栏里的项目先列这么多个，其余收在「全部项目」那一行里
const PROJECTS_SHOWN = 5;
const BUSY: string[] = ['needs_input', 'preparing', 'running', 'finishing'];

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
  const boardTasks = useEntries();
  const inbox = boardTasks.filter(inInbox).length;
  const org = useStore((s) => s.org);
  const area = useStore((s) => s.area);
  const go = useStore((s) => s.goArea);
  const { toggle } = useRail();
  const [collapsed, setCollapsed] = useState(() => remember.get('nav.collapsed') === '1');
  const inOrg = !!org?.org;
  // 等批准的加入申请：所有者和管理员要处理，在「设备与成员」上标出来
  const requests = useStore((s) => (s.org?.me && s.org.me.role !== 'member' ? s.requests.length : 0));
  const application = org?.application ?? null;
  const openTask = view.name === 'task' ? (tasks[view.taskId] ? 'board' : archived[view.taskId] ? 'archived' : 'board') : null;
  const onBoard = (view.name === 'board' || openTask === 'board') && !projectFilter;
  const pad = isMac ? 'px-2' : 'px-3';
  // 「全部项目」展开没有，记在这台设备上
  const [showAll, setShowAll] = useState(() => remember.get('nav.allProjects') === '1');
  const toggleAll = () => {
    remember.set('nav.allProjects', showAll ? '0' : '1');
    setShowAll(!showAll);
  };

  // 项目：本机的和组织里别的设备上的放在一起（别的设备上的在名字后面写是谁的；只有名字，路径和代码都在那台设备上）。
  // 有事的排前面：有等我处理的，其次是 agent 正在干活的，再是有任务的；一样的里面本机的在前，再按最近有动静的排，最后是先加的在前
  const entries = useMemo(() => {
    const list = [
      ...Object.values(projects).sort((a, b) => a.createdAt - b.createdAt).map((p) => ({ id: p.id, name: p.name, who: '', title: p.path, local: true })),
      ...remoteProjectGroups(org).flatMap((g) => g.projects.map((p) => ({ id: p.id, name: p.name, who: deviceLabel(org, g.device, true), title: `${g.label} · ${p.name}`, local: false }))),
    ].map((p, order) => {
      const mine = boardTasks.filter((x) => x.projectId === p.id);
      return { ...p, order, count: mine.length, waiting: mine.some((x) => x.group === 'waiting'), busy: mine.some((x) => x.task && BUSY.includes(x.task.status)), last: Math.max(0, ...mine.map((x) => x.at)) };
    });
    return list.sort((a, b) => Number(b.waiting) - Number(a.waiting) || Number(b.busy) - Number(a.busy) || Number(b.count > 0) - Number(a.count > 0) || Number(b.local) - Number(a.local) || b.last - a.last || a.order - b.order);
  }, [projects, org, boardTasks]);
  // 收着的时候只列前几个；正在看的那个项目不在里面的话也带上，免得看板筛着它、侧栏里却找不到
  const shown = showAll || entries.length <= PROJECTS_SHOWN ? entries : [...entries.slice(0, PROJECTS_SHOWN), ...entries.slice(PROJECTS_SHOWN).filter((p) => p.id === projectFilter)];

  const who = org?.me?.name;
  const deviceName = device?.name.replace(/\.local$/, '') || t('nav.thisDevice');
  return (
    <>
      <div className={`rail-title flex shrink-0 items-center justify-between pl-2 text-xs font-semibold text-fg2 ${isMac ? 'drag h-[var(--bar)]' : 'h-10'}`}>
        {isMac && <span className="truncate">AMOTask</span>}
        <IconButton icon="sidebar" label={t('desk.sidebarClose')} onClick={toggle} />
      </div>
      <button type="button" onClick={() => useStore.getState().setNewTaskOpen(true)} className="mx-1 mb-2 mt-1 flex h-9 shrink-0 items-center gap-2 rounded-ctrl bg-accent px-3 font-medium text-on-accent shadow-xs">
        <Icon name="plus" />{t('board.newTask')}<span className="ml-auto text-[11px] font-normal opacity-90">{keyHint('N')}</span>
      </button>
      <NavItem icon="search" label={t('desk.search')} mark={<span className="text-[11px] text-fg3">{keyHint('K')}</span>} onClick={() => {
        useStore.getState().search();
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>('[data-quick-search]')?.select());
      }} />
      <NavItem icon="inbox" label={t('nav.inbox')} active={view.name === 'inbox' || (onBoard && area === 'inbox')} badge={inbox} onClick={() => go('inbox')} />
      <NavItem icon="tasks" label={t(inOrg ? 'desk.personal' : 'desk.myTasks')} title={inOrg ? t('desk.private') : undefined} active={onBoard && area === 'personal'} mark={inOrg && <Icon name="lock" size={13} />} onClick={() => go('personal')} />
      {org?.org && <>
        <button type="button" title={t('org.navDevices')} className="mt-2.5 flex h-7 shrink-0 items-center gap-2 px-2 text-[11px] font-semibold text-fg3 hover:text-fg" onClick={() => open({ name: 'org' })}>
          <Dot className={org.connected ? 'bg-green-dot' : 'border border-fg3'} /><span className="truncate">{org.org.name}</span>
        </button>
        <NavItem icon="people" label={t('desk.org')} active={onBoard && area === 'org'} onClick={() => go('org')} />
      </>}
      <div className="mb-1 mt-4 flex h-6 shrink-0 items-center justify-between pl-2 text-[length:var(--fs3)] font-semibold text-fg3">
        <button type="button" aria-expanded={!collapsed} className="inline-flex items-center gap-1 hover:text-fg" onClick={() => { remember.set('nav.collapsed', collapsed ? '0' : '1'); setCollapsed(!collapsed); }}>
          {t('nav.projects')}<Icon name={collapsed ? 'right' : 'down'} size={12} />
        </button>
        <IconButton icon="plus" label={t('nav.addProject')} onClick={onAddProject} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto">
        {!collapsed && <>
          {shown.map((p) => <NavItem key={p.id} icon="folder" projectId={p.id} label={p.name} note={p.who} title={p.title}
            active={(view.name === 'board' || view.name === 'task') && projectFilter === p.id}
            mark={p.waiting ? <span title={t('nav.projectWaiting')} className="flex"><Dot className="bg-amber" /></span> : p.busy ? <span title={t('nav.projectBusy')} className="flex"><Dot className="bg-accent-fg" /></span> : undefined}
            onClick={() => setProjectFilter(projectFilter === p.id ? '' : p.id)}
            action={p.local ? { icon: 'gear', label: t('nav.projectSettings'), onClick: () => useStore.getState().setProjectSettings(p.id) } : undefined}
          />)}
          {!entries.length && <p className={`m-0 text-[length:var(--fs2)] text-fg3 ${pad}`}>{t('nav.noProjects')}</p>}
          {entries.length > PROJECTS_SHOWN && <NavItem quiet icon={showAll ? 'down' : 'right'} label={showAll ? t('nav.fewerProjects') : t('desk.allProjects', { n: entries.length })} onClick={toggleAll} />}
        </>}
      </div>
      {org && !inOrg && <NavItem icon="join" label={application ? t(application.state === 'rejected' ? 'org.appliedRejected' : 'org.applied', { name: application.orgName }) : t('desk.join')} title={t('org.hint')} onClick={() => useStore.getState().setOrgDialog('join')} />}
      {inOrg && <NavItem icon="laptop" label={t('org.navDevices')} active={view.name === 'org'} badge={requests} onClick={() => open(requests ? { name: 'org', tab: 'requests' } : { name: 'org' })} />}
      <NavItem icon="archive" label={t('nav.archived')} active={view.name === 'archived' || openTask === 'archived'} onClick={() => open({ name: 'archived' })} />
      <div className="mx-1 mb-2 mt-2.5 h-px shrink-0 bg-line" />
      <div className="flex shrink-0 items-center gap-1.5 pl-1" title={connected ? t('nav.hostOnline') : t('nav.hostOffline')}>
        <span className={`inline-flex size-[31px] shrink-0 items-center justify-center border border-selected bg-accent-soft font-semibold text-accent-fg ${who ? 'rounded-full' : 'rounded-lg'}`}>{who ? Array.from(who)[0] : <Icon name={deviceIcon} />}</span>
        <div className="min-w-0 flex-1 text-xs" title={org?.me ? t(ROLE[org.me.role]) : deviceName}>
          <div className="truncate font-semibold">{who || t('desk.space')}</div>
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-fg3"><Dot className={connected ? 'bg-green-dot' : 'border border-fg3'} /><span className="truncate">{deviceName}</span></div>
        </div>
        <IconButton icon="gear" label={t('nav.settings')} filled={view.name === 'settings'} onClick={openSettings} />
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

// Windows 的标题栏：应用图标和名字在左，搜索居中，右边给系统画的窗口按钮让出位置
function TitleBar({ search = true }: { search?: boolean }) {
  return (
    <div className="drag flex h-11 shrink-0 items-center">
      <div className="flex min-w-0 flex-1 items-center gap-2.5 pl-4">
        <span aria-hidden="true" className="inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] bg-accent text-on-accent"><Icon name="spark" size={11} /></span>
        <span className="truncate text-xs">AMOTask</span>
      </div>
      <div className="min-w-0 flex-[0_1_min(52%,380px)]">{search && <SearchBox wide />}</div>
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
  const view = useStore((s) => s.view);
  const board = useStore((s) => s.layout === 'board' && s.view.name === 'board');
  const small = useCompact(923);
  const compactBoard = useCompact(1159);
  const overlay = small || (board && compactBoard);
  const [drawer, setDrawer] = useState(false);
  const [collapsed, setCollapsed] = useState(() => remember.get('nav.hidden') === '1');
  const hidden = overlay ? !drawer : collapsed;
  const toggle = () => {
    if (overlay) return setDrawer(!drawer);
    remember.set('nav.hidden', collapsed ? '0' : '1');
    setCollapsed(!collapsed);
  };
  const dialog = useStore((s) => !!(s.newTaskOpen || s.orgDialog || s.projectSettings));
  useEffect(() => { setDrawer(false); }, [view, overlay, dialog]);
  useEffect(() => {
    if (!drawer) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setDrawer(false); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [drawer]);
  return (
    <Rail.Provider value={{ hidden, toggle }}>
      <div className="relative flex h-full flex-col bg-chrome">
        {!isMac && <TitleBar />}
        <div className="relative flex min-h-0 flex-1">
          {overlay && drawer && <button type="button" aria-label={t('desk.sidebarClose')} className="absolute inset-0 z-20 bg-scrim" onClick={toggle} />}
          {!hidden && <nav aria-label={t('nav.label')} className={`desk-rail flex w-[var(--rail)] shrink-0 flex-col gap-0.5 border-r border-line bg-chrome px-2.5 pb-3 ${overlay ? 'absolute inset-y-0 left-0 z-[21] shadow-dialog' : ''}`}>
            <Sidebar onAddProject={onAddProject} />
          </nav>}
          <main className={`flex min-w-0 flex-1 flex-col overflow-hidden bg-window ${!isMac ? 'rounded-tl-lg border-t border-line' : ''}`}>
            <UpdateBanner />
            <OutdatedBanner />
            <HostBanner />
            <HubBanner />
            {children}
          </main>
        </div>
      </div>
    </Rail.Provider>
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
