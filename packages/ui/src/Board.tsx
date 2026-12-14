import type { Task, TaskStatus } from '@amotask/protocol';
import { host, isMac, keyHint } from './host';
import { formatAgo, formatElapsed, t } from './i18n';
import { remember } from './prefs';
import { Header, PageTitle } from './Shell';
import { platformIcon } from './Org';
import { deviceLabel, hostFor, remoteDeviceOf, remoteProjectGroups, useBoardTasks, useDevice, useDeviceLabel, useRemote, useStore, type Pending } from './store';
import { useEffect, useState } from 'react';
import { Button, Dot, Empty, Icon, IconButton, Popup, Seg, StatusLine, useMinuteTick } from './ui';

// 看板，照设计稿的 board.mjs：四列，卡片上有项目、agent、标题、分支、一行状态；在等人的卡片底下多一条琥珀色，写着要批准或回答什么。

const COLUMNS: { name: 'board.todo' | 'board.doing' | 'board.review' | 'board.done'; statuses: TaskStatus[] }[] = [
  { name: 'board.todo', statuses: ['backlog', 'queued'] },
  // 「等你」的任务排在进行中那一列的最前面
  { name: 'board.doing', statuses: ['needs_input', 'preparing', 'running'] },
  { name: 'board.review', statuses: ['in_review', 'finishing'] },
  { name: 'board.done', statuses: ['done', 'failed', 'cancelled'] },
];

// 等人处理的那件事用一句话说出来：要批准的操作，或者要回答的问题
export function pendingText(p: Pending): string {
  if (p.item.kind === 'approval') return `${p.item.title} ${p.item.command}`.trim();
  if (p.item.kind === 'question') return p.item.questions[0]?.question ?? '';
  return '';
}

// 卡片和列表共用：任务的项目、agent、分支，和状态那一行写什么
function useCardInfo(task: Task, now: number) {
  // 项目被移除了的任务还记着项目编号，写明「项目已移除」，不和没选项目的混在一起
  const localProject = useStore((s) => (task.projectId ? (s.projects[task.projectId]?.name ?? t('card.projectRemoved')) : undefined));
  const localAgent = useStore((s) => s.agents.find((a) => a.id === task.agent)?.label ?? task.agent);
  const localWorkspace = useStore((s) => s.workspaces[task.id]);
  const pending = useStore((s) => s.pending.find((p) => p.taskId === task.id));
  const stats = useStore((s) => s.stats[task.id]);
  // 别的设备上的任务：项目、agent、分支都是那台设备上的，从组织任务板上那一条里取
  const remote = useRemote(task.id);
  const remoteDevice = useDevice(remote?.deviceId);
  const project = remote ? remote.projectName || undefined : localProject;
  const agent = remote ? (remoteDevice?.agents.find((a) => a.id === task.agent)?.label ?? task.agent) : localAgent;
  const workspace = remote ? (remote.workspace ?? undefined) : localWorkspace;
  // 本机的任务如果是别人派来的，写明是谁
  const from = useStore((s) => {
    const o = s.orgTasks[task.id];
    return o && !remoteDeviceOf(s, task.id) && o.createdBy !== s.org?.me?.memberId ? s.org?.members.find((m) => m.id === o.createdBy)?.name : undefined;
  });
  // 在谁的哪台设备上：主人的名字在前
  const deviceName = useDeviceLabel(remote?.deviceId);
  const device = remote ? { name: deviceName, platform: remoteDevice?.platform ?? '', online: !!remoteDevice?.online } : null;
  // 还没送到那台设备：卡片上写它卡在哪一步
  const undelivered = remote && remote.delivery !== 'delivered' ? (remote.delivery === 'rejected' ? t('delivery.rejected') : t(`delivery.${remote.delivery}`, { device: device!.name })) : undefined;
  const branch = workspace && (workspace.status === 'active' || workspace.status === 'kept' || workspace.status === 'pr') ? workspace.branch : null;
  const inPlace = workspace?.mode === 'in_place' && workspace.status === 'active';

  // 状态那一行写什么：进行中写已经多久，待审阅写改了多少，完成写结果
  const status = ((): string | undefined => {
    if (undelivered) return undelivered;
    switch (task.status) {
      case 'running':
        return `${t('status.running')} · ${formatElapsed(now - task.updatedAt)}`;
      case 'needs_input':
        return (pending?.item.kind ?? remote?.waiting) === 'question' ? t('card.waitingAnswer') : t('card.waitingApproval');
      case 'in_review':
        return stats ? t('card.stats', { add: stats.additions, del: stats.deletions, files: stats.files }) : undefined;
      case 'done':
        if (workspace?.status === 'merged') return t('card.merged');
        if (workspace?.status === 'kept' && workspace.branch) return t('card.kept');
        if (workspace?.status === 'pr') {
          const n = /\/pull\/(\d+)/.exec(workspace.prUrl ?? '')?.[1];
          return n ? t('card.prOpened', { n }) : t('card.pushed');
        }
        return undefined;
      default:
        return undefined;
    }
  })();
  return { project, agent, workspace, pending, branch, inPlace, status, device, from };
}

// 卡片上「在哪台设备上」「谁派来的」那一行：别的设备上的任务和别人派来的任务才有
function Where({ device, from }: { device: { name: string; platform: string; online: boolean } | null; from?: string }) {
  if (!device && !from) return null;
  return (
    <span className="flex min-w-0 items-center gap-[5px] text-[length:var(--fs2)] text-fg3">
      <Icon name={device ? platformIcon(device.platform) : 'people'} size={13} />
      <span className="min-w-0 truncate">{device ? device.name : t('card.from', { name: from! })}</span>
      {device && !device.online && <span className="whitespace-nowrap">· {t('org.offlineState')}</span>}
    </span>
  );
}

const openTask = (task: Task) => useStore.getState().open({ name: 'task', taskId: task.id, ...(task.status === 'in_review' ? { tab: 'changes' as const } : {}) });

// 搜索命中会话内容时，在卡片上显示找到的那句话（截出关键字前后一段）
const around = (text: string, q: string) => {
  const flat = text.replace(/\s+/g, ' ');
  const i = flat.toLowerCase().indexOf(q);
  const from = Math.max(0, i - 16);
  return (from ? '…' : '') + flat.slice(from, from + 80);
};
function Hit({ text }: { text?: string }) {
  return text ? <span className="line-clamp-2 text-[length:var(--fs2)] text-fg3">{t('board.hitInSession', { text })}</span> : null;
}

function Card({ task, now, hit }: { task: Task; now: number; hit?: string }) {
  const { project, agent, pending, branch, inPlace, status, device, from } = useCardInfo(task, now);
  const waiting = task.status === 'needs_input';
  return (
    <button
      type="button"
      onClick={() => openTask(task)}
      className={`flex flex-col gap-2 rounded-card border bg-surface p-3 text-left ${waiting ? 'border-amber-line' : 'border-line'}`}
    >
      <span className="flex items-center justify-between gap-2 text-[length:var(--fs2)] text-fg3">
        <span className="inline-flex min-w-0 items-center gap-[5px]"><Icon name="folder" size={13} /><span className="truncate">{project ?? t('card.noProject')}</span></span>
        <span className="whitespace-nowrap">{agent}</span>
      </span>
      <span className="font-semibold leading-[19px]">{task.title}</span>
      <Where device={device} from={from} />
      {(branch || inPlace) && (
        <span className="flex min-w-0 items-center gap-[5px] text-fg3">
          <Icon name={branch ? 'branch' : 'folder'} size={13} />
          <span className={`min-w-0 truncate ${branch ? 'font-mono text-[11.5px]' : 'text-[length:var(--fs2)]'}`}>{branch ?? t('card.inPlace')}</span>
        </span>
      )}
      <span className="flex min-w-0 text-[length:var(--fs2)]"><StatusLine status={task.status}>{status}</StatusLine></span>
      <Hit text={hit} />
      {waiting && pending && (
        <span className="-mx-3 -mb-3 mt-0.5 truncate rounded-b-[calc(var(--radius-card)-1px)] border-t border-amber-line bg-amber-soft px-3 py-2 text-[length:var(--fs2)] text-amber">
          {pendingText(pending)}
        </span>
      )}
    </button>
  );
}

// 列表视图：一行一个任务，等你的排在最前面
const ORDER: TaskStatus[] = ['needs_input', 'running', 'preparing', 'queued', 'in_review', 'finishing', 'backlog', 'failed', 'done', 'cancelled'];
function Row({ task, now, hit }: { task: Task; now: number; hit?: string }) {
  const { project, agent, pending, branch, inPlace, status, device, from } = useCardInfo(task, now);
  const waiting = task.status === 'needs_input';
  return (
    <tr onClick={() => openTask(task)} className="cursor-pointer hover:bg-sel/40">
      <td className="relative border-b border-line py-2 pl-3 pr-2.5 align-middle">
        {waiting && <span aria-hidden="true" className="absolute inset-y-1.5 left-0 w-[3px] rounded-[2px] bg-amber" />}
        <button type="button" onClick={(e) => { e.stopPropagation(); openTask(task); }} className="block max-w-full truncate text-left font-semibold">{task.title}</button>
        <span className="mt-0.5 flex min-w-0 items-center gap-[5px] text-[length:var(--fs2)] text-fg3"><Icon name="folder" size={12} /><span className="truncate">{project ?? t('card.noProject')}</span></span>
        <Where device={device} from={from} />
        <Hit text={hit} />
      </td>
      <td className="border-b border-line px-2.5 py-2 align-middle text-[length:var(--fs2)]">
        <span className="flex min-w-0"><StatusLine status={task.status}>{status}</StatusLine></span>
        {waiting && pending && <span className="mt-0.5 block truncate text-amber">{pendingText(pending)}</span>}
      </td>
      <td className="border-b border-line px-2.5 py-2 align-middle text-fg3">
        {(branch || inPlace) && <span className={`block truncate ${branch ? 'font-mono text-[11.5px]' : 'text-[length:var(--fs2)]'}`}>{branch ?? t('card.inPlace')}</span>}
      </td>
      <td className="whitespace-nowrap border-b border-line px-2.5 py-2 align-middle text-[length:var(--fs2)] text-fg2">{agent}</td>
      <td className="whitespace-nowrap border-b border-line py-2 pl-2.5 pr-3 text-right align-middle text-[length:var(--fs2)] text-fg3">{formatAgo(now - task.updatedAt)}</td>
    </tr>
  );
}

function ListView({ tasks, now, empty, hits }: { tasks: Task[]; now: number; empty: string; hits: Record<string, string> }) {
  const list = [...tasks].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || b.updatedAt - a.updatedAt);
  if (!list.length) return <Empty>{empty}</Empty>;
  const th = (text: string, cls = '') => <th scope="col" className={`border-b border-line px-2.5 py-2 text-left text-[length:var(--fs2)] font-semibold text-fg3 ${cls}`}>{text}</th>;
  return (
    <div className="overflow-x-auto rounded-card border border-line bg-surface">
      <table className="w-full min-w-[720px] table-fixed border-separate border-spacing-0 [&_tbody_tr:last-child_td]:border-b-0">
        <colgroup><col className="w-[38%]" /><col className="w-[24%]" /><col className="w-[18%]" /><col className="w-[10%]" /><col className="w-[10%]" /></colgroup>
        <thead><tr>{th(t('list.task'), 'pl-3')}{th(t('list.status'))}{th(t('list.branch'))}{th('Agent')}{th(t('list.updated'), 'pr-3 text-right')}</tr></thead>
        <tbody>{list.map((x) => <Row key={x.id} task={x} now={now} hit={hits[x.id]} />)}</tbody>
      </table>
    </div>
  );
}

const isOver = (x: Task) => x.status === 'done' || x.status === 'cancelled';
async function archiveAll(tasks: Task[]) {
  for (const x of tasks) await (await hostFor(x.id)).command('task.archive', { taskId: x.id });
}

export function BoardPage() {
  // 本机的任务，加上别的设备上的组织任务
  const tasks = useBoardTasks();
  const local = useStore((s) => s.tasks);
  const orgTasks = useStore((s) => s.orgTasks);
  const org = useStore((s) => s.org);
  const deviceFilter = useStore((s) => s.deviceFilter);
  const setDeviceFilter = useStore((s) => s.setDeviceFilter);
  const onDevice = (x: Task) => !deviceFilter || (deviceFilter === 'local' ? !!local[x.id] : !local[x.id] && orgTasks[x.id]?.deviceId === deviceFilter);
  const projects = useStore((s) => s.projects);
  const workspaces = useStore((s) => s.workspaces);
  const query = useStore((s) => s.query);
  const setQuery = useStore((s) => s.setQuery);
  const projectFilter = useStore((s) => s.projectFilter);
  const setProjectFilter = useStore((s) => s.setProjectFilter);
  const setNewTaskOpen = useStore((s) => s.setNewTaskOpen);
  const now = useMinuteTick();
  // 看板还是列表，记在这台设备上
  const [mode, setMode] = useState<'board' | 'list'>(() => (remember.get('boardView') === 'list' ? 'list' : 'board'));
  const chooseMode = (m: 'board' | 'list') => {
    setMode(m);
    remember.set('boardView', m);
  };

  // 搜索：标题、需求、项目名、分支里有这几个字就算；「#12」找编号；会话里说过的话向 Host 查（停手 0.25 秒再查）
  const q = query.trim().toLowerCase();
  const [session, setSession] = useState<{ q: string; hits: Record<string, string> }>({ q: '', hits: {} });
  useEffect(() => {
    if (!q || /^#\d+$/.test(q)) return;
    let live = true;
    const timer = setTimeout(async () => {
      const r = await (await host()).query('session.search', { text: q.slice(0, 200) }).then((x) => x.data, () => []);
      if (live) setSession({ q, hits: Object.fromEntries(r.map((h) => [h.taskId, around(h.text, q)])) });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);
  const hits = q && session.q === q ? session.hits : {};
  const matches = (x: Task) =>
    /^#\d+$/.test(q) ? x.number === Number(q.slice(1)) : [x.title, x.need, x.projectId ? (projects[x.projectId]?.name ?? orgTasks[x.id]?.projectName) : '', workspaces[x.id]?.branch].some((v) => v?.toLowerCase().includes(q));
  const all = tasks
    .filter(onDevice)
    .filter((x) => !projectFilter || x.projectId === projectFilter)
    .filter((x) => !q || matches(x) || x.id in hits)
    .sort((a, b) => b.createdAt - a.createdAt);
  // 只是会话里命中的才显示那句话；标题本身就命中的不用
  const hitOf = (x: Task) => (q && !matches(x) ? hits[x.id] : undefined);
  const waiting = tasks.filter((x) => x.status === 'needs_input' && onDevice(x) && (!projectFilter || x.projectId === projectFilter)).length;
  const deviceOptions = [{ value: '', label: t('board.allDevices') }, ...(org?.devices ?? []).map((d) => (d.id === org?.me?.deviceId ? { value: 'local', label: `${d.name}（${t('org.thisDevice')}）` } : { value: d.id, label: deviceLabel(org, d) }))];
  // 本机的项目在前；组织里别的设备上的项目按「主人 · 设备」分组列在后面
  const remoteGroups = remoteProjectGroups(org);
  const projectOptions: { value: string; label: string; group?: string }[] = [
    { value: '', label: t('board.allProjects') },
    ...Object.values(projects).sort((a, b) => a.createdAt - b.createdAt).map((p) => ({ value: p.id, label: p.name })),
    ...remoteGroups.flatMap((g) => g.projects.map((p) => ({ value: p.id, label: p.name, group: g.label }))),
  ];
  const pad = isMac ? 'px-4' : 'px-5';

  return (
    <>
      <Header
        left={<><PageTitle>{t('board.title')}</PageTitle><Seg label={t('board.viewMode')} value={mode} onChange={chooseMode} options={[{ value: 'board', label: t('board.viewBoard') }, { value: 'list', label: t('board.viewList') }]} /></>}
        right={<Button kind="primary" icon="plus" hint={keyHint('N')} onClick={() => setNewTaskOpen(true)}>{t('board.newTask')}</Button>}
      />
      <div className={`flex shrink-0 flex-wrap items-center gap-2 pt-2.5 ${pad}`}>
        <Popup small icon="folder" label={t('board.filterProject')} value={projectFilter} options={projectOptions} onChange={setProjectFilter} />
        {projects[projectFilter] && <IconButton icon="gear" label={t('nav.projectSettings')} title={t('nav.projectSettings')} onClick={() => useStore.getState().setProjectSettings(projectFilter)} />}
        {org?.org && <Popup small icon="monitor" label={t('board.filterDevice')} value={deviceFilter} options={deviceOptions} onChange={setDeviceFilter} />}
        {q && (
          <span className="inline-flex items-center gap-1.5 text-[length:var(--fs2)] text-fg2">
            {t('board.searchResult', { query: query.trim(), n: all.length })}
            <button type="button" onClick={() => setQuery('')} className="text-accent-fg hover:underline">{t('board.clearSearch')}</button>
          </span>
        )}
        <span className="flex-1" />
        {waiting > 0 && (
          <span className="inline-flex items-center gap-1.5 text-[length:var(--fs2)] text-amber"><Dot className="bg-amber" />{t('board.waiting', { n: waiting })}</span>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {mode === 'list' ? (
          <div className={`pb-5 pt-3 ${pad}`}><ListView tasks={all} now={now} hits={Object.fromEntries(all.flatMap((x) => (hitOf(x) ? [[x.id, hitOf(x)!]] : [])))} empty={q ? t('board.noMatch') : t('board.empty')} /></div>
        ) : (
        <div className={`flex flex-wrap items-start gap-3 pb-5 pt-3 ${pad}`}>
          {COLUMNS.map((col) => {
            const list = all.filter((x) => col.statuses.includes(x.status)).sort((a, b) => col.statuses.indexOf(a.status) - col.statuses.indexOf(b.status));
            const over = list.filter(isOver);
            return (
              <section key={col.name} className="flex min-w-0 flex-[1_1_220px] flex-col gap-2">
                <div className="flex h-7 items-center gap-2 px-1">
                  <h2 className="m-0 text-[length:var(--fs)] font-semibold">{t(col.name)}</h2>
                  <span className="text-[length:var(--fs2)] text-fg3">{list.length}</span>
                  <span className="flex-1" />
                  {col.name === 'board.todo' && (
                    <button type="button" aria-label={t('board.addTodo')} title={t('board.addTodo')} onClick={() => setNewTaskOpen(true)} className="inline-flex size-6 items-center justify-center rounded-ctrl text-fg3 hover:text-fg">
                      <Icon name="plus" size={14} />
                    </button>
                  )}
                  {/* 完成和已取消的可以一次收起来；失败的留着，它们还能接着聊或者放弃 */}
                  {col.name === 'board.done' && over.length > 0 && (
                    <button type="button" title={t('board.archiveAllHint')} onClick={() => void archiveAll(over)} className="rounded-ctrl px-1 text-[length:var(--fs2)] text-fg3 hover:text-fg">{t('board.archiveAll')}</button>
                  )}
                </div>
                {list.length ? list.map((x) => <Card key={x.id} task={x} now={now} hit={hitOf(x)} />) : <Empty>{q ? t('board.noMatch') : t('board.empty')}</Empty>}
              </section>
            );
          })}
        </div>
        )}
      </div>
    </>
  );
}
