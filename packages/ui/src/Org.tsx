import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AuditEntry, DevicePolicy, DiscoveredOrg, Invite, MemberRole, OrgDevice, OrgState } from '@amotask/protocol';
import { host, isMac, keyHint } from './host';
import { formatAgo, formatDate, t, type MsgKey } from './i18n';
import { Header, PageTitle } from './Shell';
import { useStore, type OrgTab } from './store';
import { Button, Chip, Dialog, Dot, Empty, Icon, Menu, Mono, Popup, Ring, order, useMinuteTick, type IconName } from './ui';

// 组织：设备与成员页、创建组织、加入组织。样子照设计稿的 Devices、OrgNew、OrgJoin。
// 界面只发命令（org.create、org.join、org.setPolicy……）和做查询；连主机、配对、转发都是 Host 的事。

export const ROLE: Record<MemberRole, MsgKey> = { owner: 'org.role.owner', admin: 'org.role.admin', member: 'org.role.member' };
export const platformIcon = (platform: string): IconName => (platform === 'darwin' ? 'laptop' : 'monitor');
// 邀请码显示成 KQ7M-2XTP
const showCode = (code: string) => (code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code);

const fieldLabel = (text: string) => <div className="mb-1.5 text-[length:var(--fs2)] font-semibold text-fg2">{text}</div>;
const inputClass = 'block h-[calc(var(--ctrl-h)+4px)] w-full rounded-ctrl border border-line bg-field px-2.5 text-fg outline-0 focus:border-accent-fg';

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      icon="file"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? t('invite.copied') : t('invite.copy')}
    </Button>
  );
}

function CodeBox({ code, extra }: { code: string; extra?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-card border border-line bg-field px-4 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-[length:var(--fs2)] text-fg2">{t('invite.code')}</span>
        <span className="select-all font-mono text-[24px] font-semibold leading-8 tracking-[0.08em]">{showCode(code)}</span>
      </div>
      <CopyButton text={showCode(code)} />
      {extra}
    </div>
  );
}

// ---------- 创建组织 ----------
export function OrgNew() {
  const close = () => useStore.getState().setOrgDialog(null);
  const device = useStore((s) => s.device);
  const [name, setName] = useState('');
  const [me, setMe] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ name: string; invite: Invite } | null>(null);
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => box.current?.focus(), []);
  const ready = !!name.trim() && !!me.trim() && !busy;
  const create = async () => {
    if (!ready) return;
    setBusy(true);
    const r = await (await host()).command('org.create', { name: name.trim(), memberName: me.trim() });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setMade({ name: name.trim(), invite: r.data.invite });
  };

  if (made) {
    return (
      <Dialog
        id="on-title"
        width={520}
        title={t('orgNew.done', { name: made.name })}
        onClose={close}
        footer={
          <>
            <span className="inline-flex min-w-0 flex-1 items-center gap-1.5 text-[length:var(--fs2)] text-fg2"><Dot className="bg-green-dot" />{device?.name.replace(/\.local$/, '')}（{t('org.thisDevice')}）</span>
            <Button kind="primary" onClick={close}>{t('orgNew.finish')}</Button>
          </>
        }
      >
        <p className="m-0 text-fg2">{t('orgNew.doneBody')}</p>
        <CodeBox code={made.invite.code} />
        <p className="m-0 text-[length:var(--fs2)] text-fg3">{t('orgNew.doneValid')}</p>
        <div className="flex gap-2.5 rounded-card border border-line px-3.5 py-3 text-[length:var(--fs2)] text-fg2">
          <span className="mt-0.5 flex text-fg3"><Icon name={isMac ? 'laptop' : 'monitor'} size={14} /></span>
          <span>{t('orgNew.doneHost')}</span>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog
      id="on-title"
      width={520}
      title={t('orgNew.title')}
      head={<button type="button" onClick={() => useStore.getState().setOrgDialog('join')} className="text-[length:var(--fs2)] text-accent-fg hover:underline">{t('orgNew.toJoin')}</button>}
      onClose={close}
      footer={<><span className="flex-1" />{order(<Button kind="primary" hint={keyHint('enter')} disabled={!ready} onClick={() => void create()}>{busy ? t('common.working') : t('orgNew.create')}</Button>, <Button hint={keyHint('esc')} onClick={close}>{t('common.cancel')}</Button>)}</>}
    >
      <div className="flex flex-col gap-4" onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void create()}>
        <div className="flex flex-wrap gap-3">
          <div className="min-w-0 flex-[1_1_200px]">
            {fieldLabel(t('orgNew.name'))}
            <input ref={box} type="text" aria-label={t('orgNew.name')} value={name} maxLength={60} placeholder={t('orgNew.namePlaceholder')} onChange={(e) => setName(e.target.value)} className={inputClass} />
          </div>
          <div className="min-w-0 flex-[1_1_160px]">
            {fieldLabel(t('orgNew.me'))}
            <input type="text" aria-label={t('orgNew.me')} value={me} maxLength={40} placeholder={t('orgNew.mePlaceholder')} onChange={(e) => setMe(e.target.value)} className={inputClass} />
          </div>
        </div>
        <p className="m-0 text-[length:var(--fs2)] leading-[18px] text-fg2">{t('orgNew.note')}</p>
        {error && <span role="alert" className="font-semibold text-red">{error}</span>}
      </div>
    </Dialog>
  );
}

// ---------- 加入组织 ----------
export function OrgJoin() {
  const close = () => useStore.getState().setOrgDialog(null);
  const device = useStore((s) => s.device);
  const [found, setFound] = useState<DiscoveredOrg[] | null>(null); // null：正在找
  const [picked, setPicked] = useState('');
  const [manual, setManual] = useState(false);
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const [me, setMe] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scan = async () => {
    setFound(null);
    const list = await (await host()).query('org.discover', {}).then((r) => r.data, () => []);
    setFound(list);
    setPicked((p) => (list.some((o) => o.address === p) ? p : (list[0]?.address ?? '')));
  };
  useEffect(() => {
    void scan();
  }, []);
  const target = manual ? address.trim() : picked;
  const ready = !!target && code.replace(/[^A-Za-z0-9]/g, '').length >= 8 && !!me.trim() && !busy;
  const join = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    const r = await (await host()).command('org.join', { address: target, code: code.trim(), memberName: me.trim() });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    close();
    useStore.getState().open({ name: 'org' });
  };

  return (
    <Dialog
      id="oj-title"
      width={520}
      title={t('orgJoin.title')}
      head={<button type="button" onClick={() => useStore.getState().setOrgDialog('new')} className="text-[length:var(--fs2)] text-accent-fg hover:underline">{t('orgJoin.toNew')}</button>}
      onClose={close}
      footer={
        <>
          <span className="min-w-0 flex-[1_1_200px] text-[length:var(--fs2)] text-fg3">{t('orgJoin.note', { device: device?.name.replace(/\.local$/, '') ?? t('nav.thisDevice') })}</span>
          {order(<Button kind="primary" hint={keyHint('enter')} disabled={!ready} onClick={() => void join()}>{busy ? t('orgJoin.joining') : t('orgJoin.join')}</Button>, <Button hint={keyHint('esc')} onClick={close}>{t('common.cancel')}</Button>)}
        </>
      }
    >
      <div className="flex flex-col gap-4" onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && void join()}>
        {manual ? (
          <div>
            {fieldLabel(t('orgJoin.address'))}
            <input type="text" autoFocus aria-label={t('orgJoin.address')} value={address} placeholder={t('orgJoin.addressPlaceholder')} onChange={(e) => setAddress(e.target.value)} className={`${inputClass} font-mono`} />
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2 text-[length:var(--fs2)] font-semibold text-fg2">
              <span className="min-w-0 flex-1">{found === null ? t('orgJoin.searching') : found.length ? t('orgJoin.found', { n: found.length }) : t('orgJoin.none')}</span>
              {found !== null && <button type="button" onClick={() => void scan()} className="font-normal text-accent-fg hover:underline">{t('orgJoin.rescan')}</button>}
            </div>
            {found?.map((o) => (
              <label key={o.orgId} className={`flex cursor-pointer items-center gap-3 rounded-[calc(var(--radius-ctrl)+2px)] border px-3 py-2.5 ${picked === o.address ? 'border-accent-fg bg-accent-soft' : 'border-line bg-surface'}`}>
                <input type="radio" name="org" checked={picked === o.address} onChange={() => setPicked(o.address)} className="accent-accent" />
                <span aria-hidden="true" className="inline-flex size-6 shrink-0 items-center justify-center rounded-[6px] bg-accent text-[12px] font-semibold text-on-accent">{o.orgName.slice(0, 1)}</span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-semibold">{o.orgName}</span>
                  <span className="truncate text-[length:var(--fs2)] text-fg2">{t('orgJoin.hostIs', { host: o.hostName, n: o.members })}</span>
                </span>
              </label>
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-3">
          <div className="min-w-0 flex-[1_1_200px]">
            {fieldLabel(t('orgJoin.code'))}
            <input type="text" autoFocus={!manual} aria-label={t('orgJoin.code')} value={code} maxLength={20} placeholder={t('orgJoin.codePlaceholder')} onChange={(e) => setCode(e.target.value.toUpperCase())} className={`${inputClass} font-mono tracking-[0.06em]`} />
          </div>
          <div className="min-w-0 flex-[1_1_160px]">
            {fieldLabel(t('orgJoin.me'))}
            <input type="text" aria-label={t('orgJoin.me')} value={me} maxLength={40} onChange={(e) => setMe(e.target.value)} className={inputClass} />
          </div>
        </div>
        <button type="button" onClick={() => setManual(!manual)} className="w-fit text-[length:var(--fs2)] text-accent-fg hover:underline">{manual ? t('orgJoin.auto') : t('orgJoin.manual')}</button>
        {error && <span role="alert" className="font-semibold text-red">{error}</span>}
      </div>
    </Dialog>
  );
}

// ---------- 退出、解散 ----------
function LeaveOrg({ org, onClose }: { org: OrgState; onClose(): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const host_ = org.isHost;
  const confirm = async () => {
    setBusy(true);
    const r = await (await host()).command('org.leave', host_ ? { dissolve: true } : {});
    setBusy(false);
    if (!r.ok) return setError(r.message);
    onClose();
    useStore.getState().open({ name: 'board' });
  };
  return (
    <Dialog
      id="lo-title"
      role="alertdialog"
      width={480}
      title={t(host_ ? 'org.dissolveTitle' : 'org.leaveTitle', { name: org.org?.name ?? '' })}
      onClose={onClose}
      footer={<><span className="flex-1" />{order(<Button kind="danger" disabled={busy} onClick={() => void confirm()}>{busy ? t('common.working') : t(host_ ? 'org.dissolveConfirm' : 'org.leaveConfirm')}</Button>, <Button hint={keyHint('esc')} onClick={onClose}>{t('common.cancel')}</Button>)}</>}
    >
      <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-fg2">
        {host_ ? (
          <>
            <li>{t('org.dissolve1')}<span className="font-semibold text-red">{t('org.dissolveWarn')}</span></li>
            <li>{t('org.dissolve2')}</li>
            <li>{t('org.leave2')}</li>
          </>
        ) : (
          <>
            <li>{t('org.leave1')}</li>
            <li>{t('org.leave2')}</li>
            <li>{t('org.leave3')}</li>
          </>
        )}
      </ul>
      {error && <span role="alert" className="text-[length:var(--fs2)] text-red">{error}</span>}
    </Dialog>
  );
}

// ---------- 设备策略 ----------
const whoText = (p: DevicePolicy, mine: boolean) => t(p.dispatch === 'org' ? 'org.who.org' : p.dispatch === 'members' ? 'org.who.members' : mine ? 'org.who.ownerMe' : 'org.who.owner');

function PolicyPanel({ org, device }: { org: OrgState; device: OrgDevice }) {
  const projects = useStore((s) => s.projects);
  const [error, setError] = useState<string | null>(null);
  const mine = device.id === org.me?.deviceId;
  // 本机的策略以 Host 里存的为准（主机不在线时也能改）；别的设备的看它上报的
  const p = mine ? org.policy : device.policy;
  const set = async (change: Partial<DevicePolicy>) => {
    const r = await (await host()).command('org.setPolicy', change);
    setError(r.ok ? null : r.message);
  };
  const others = org.members.filter((m) => m.id !== org.me?.memberId);
  const list = mine ? Object.values(projects).sort((a, b) => a.createdAt - b.createdAt).map((x) => ({ id: x.id, name: x.name })) : device.projects;
  const canRemove = !device.isHost && (device.memberId === org.me?.memberId || org.me?.role !== 'member');
  const remove = async () => {
    if (!window.confirm(t('policy.removeConfirm', { device: device.name }))) return;
    const r = await (await host()).command('org.removeDevice', { deviceId: device.id });
    setError(r.ok ? null : r.message);
  };
  const section = (label: string, body: ReactNode) => (
    <div className="flex flex-col gap-1.5">
      <span className="text-[length:var(--fs2)] font-semibold text-fg2">{label}</span>
      {body}
    </div>
  );
  const radio = (value: DevicePolicy['dispatch'], label: string) => (
    <label className={`flex items-center gap-2 ${mine ? 'cursor-pointer' : ''}`}>
      <input type="radio" name="dispatch" checked={p.dispatch === value} disabled={!mine} onChange={() => void set({ dispatch: value })} className="m-0 accent-accent" />
      {label}
    </label>
  );
  const tick = (key: string, label: string, checked: boolean, onChange: (v: boolean) => void) => (
    <label key={key} className={`flex items-center gap-2 ${mine ? 'cursor-pointer' : ''}`}>
      <input type="checkbox" checked={checked} disabled={!mine} onChange={(e) => onChange(e.target.checked)} className="m-0 accent-accent" />
      <span className="min-w-0 truncate">{label}</span>
    </label>
  );
  const toggle = (ids: string[], id: string, on: boolean) => (on ? [...new Set([...ids, id])] : ids.filter((x) => x !== id));

  return (
    <aside className="flex w-[300px] shrink-0 flex-col gap-4 overflow-y-auto border-l border-line px-4 py-4">
      <div className="flex flex-col gap-0.5">
        <span className="font-semibold">{t('policy.title', { device: device.name })}</span>
        <span className="text-[length:var(--fs2)] text-fg3">{t(mine ? 'policy.mine' : 'policy.readonly')}</span>
      </div>
      {section(t('policy.who'), (
        <>
          {radio('owner', mine ? t('policy.whoOwner') : t('org.who.owner'))}
          {radio('members', t('policy.whoMembers'))}
          {p.dispatch === 'members' && (
            <div className="ml-6 flex flex-col gap-1.5">
              {others.length ? others.map((m) => tick(m.id, m.name, p.members.includes(m.id), (on) => void set({ members: toggle(p.members, m.id, on) }))) : <span className="text-[length:var(--fs2)] text-fg3">{t('policy.noOthers')}</span>}
            </div>
          )}
          {radio('org', t('policy.whoOrg'))}
        </>
      ))}
      {section(t('policy.projects'), (
        <>
          {tick('all', t('policy.allProjects'), p.projects === 'all', (on) => void set({ projects: on ? 'all' : list.map((x) => x.id) }))}
          {p.projects !== 'all' && list.map((x) => tick(x.id, x.name, p.projects.includes(x.id), (on) => void set({ projects: toggle(p.projects === 'all' ? [] : p.projects, x.id, on) })))}
          {p.projects !== 'all' && !list.length && <span className="text-[length:var(--fs2)] text-fg3">{t('org.noProjects')}</span>}
        </>
      ))}
      {section(t('policy.permission'), <Popup block icon="shield" label={t('policy.permission')} disabled={!mine} value={p.permission} onChange={(v) => void set({ permission: v })} options={[{ value: 'ask', label: t('policy.permAsk') }, { value: 'any', label: t('policy.permAny') }]} />)}
      {section(t('policy.accept'), <Popup block label={t('policy.accept')} disabled={!mine} value={p.accept} onChange={(v) => void set({ accept: v })} options={[{ value: 'manual', label: t('policy.acceptManual') }, { value: 'auto', label: t('policy.acceptAuto') }]} />)}
      {section(t('policy.concurrent'), <Popup block label={t('policy.concurrent')} disabled={!mine} value={String(p.maxConcurrent)} onChange={(v) => void set({ maxConcurrent: Number(v) })} options={[...new Set([1, 2, 3, 4, 6, 8, p.maxConcurrent])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: t('policy.concurrentN', { n }) }))} />)}
      {section(t('policy.approvals'), <Popup block label={t('policy.approvals')} disabled={!mine} value={p.approvals} onChange={(v) => void set({ approvals: v })} options={[{ value: 'both', label: t('policy.approvalsBoth') }, { value: 'owner', label: t('policy.approvalsOwner') }]} />)}
      {mine && (
        <div className="flex gap-2 rounded-card border border-line px-3 py-2.5 text-[length:var(--fs2)] leading-[18px] text-fg2">
          <span className="mt-0.5 flex text-fg3"><Icon name="shield" size={14} /></span>
          <span>{p.dispatch === 'owner' ? t('policy.ownerNote') : `${t('policy.accountNote')} ${t('policy.ownerNote')}`}</span>
        </div>
      )}
      {error && <span role="alert" className="text-[length:var(--fs2)] text-red">{error}</span>}
      {canRemove && !mine && <Button kind="danger" onClick={() => void remove()}>{t('policy.remove')}</Button>}
    </aside>
  );
}

// ---------- 各个分页 ----------
const th = (text: string, cls = '') => <th scope="col" className={`border-b border-line px-3 py-2 text-left text-[length:var(--fs2)] font-semibold text-fg3 ${cls}`}>{text}</th>;
const td = 'border-b border-line px-3 py-2.5 align-middle';
const tableClass = 'w-full min-w-[640px] border-separate border-spacing-0 [&_tbody_tr:last-child_td]:border-b-0';

function DevicesTab({ org, selected, onSelect }: { org: OrgState; selected: string; onSelect(id: string): void }) {
  const now = useMinuteTick();
  const memberName = (id: string) => org.members.find((m) => m.id === id)?.name ?? '—';
  return (
    <div className="overflow-x-auto rounded-card border border-line bg-surface">
      <table className={tableClass}>
        <thead><tr>{th(t('org.colDevice'))}{th(t('org.colOwner'))}{th(t('org.colStatus'))}{th('Agent')}{th(t('org.colProjects'))}{th(t('org.colWho'))}</tr></thead>
        <tbody>
          {org.devices.map((d) => {
            const mine = d.id === org.me?.deviceId;
            const p = mine ? org.policy : d.policy;
            const agents = d.agents.filter((a) => a.installed && a.id !== 'fake');
            const names = p.projects === 'all' ? null : d.projects.filter((x) => p.projects.includes(x.id)).map((x) => x.name);
            return (
              <tr key={d.id} onClick={() => onSelect(d.id)} aria-selected={selected === d.id} className={`cursor-pointer ${selected === d.id ? 'bg-accent-soft' : 'hover:bg-sel/40'}`}>
                <td className={td}>
                  <div className="flex items-center gap-2.5">
                    <span className="flex text-fg3"><Icon name={platformIcon(d.platform)} /></span>
                    <span className="flex min-w-0 flex-col">
                      <button type="button" onClick={() => onSelect(d.id)} className="max-w-[220px] truncate text-left font-semibold">{d.name}</button>
                      <span className="text-[length:var(--fs2)] text-fg3">{[mine ? t('org.thisDevice') : '', d.isHost ? t('org.hostTag') : '', { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[d.platform] ?? d.platform].filter(Boolean).join(' · ')}</span>
                    </span>
                  </div>
                </td>
                <td className={td}>{memberName(d.memberId)}</td>
                <td className={td}>
                  <span className={`inline-flex items-center gap-1.5 ${d.online ? 'text-green' : 'text-fg3'}`}>{d.online ? <Dot className="bg-green-dot" /> : <Ring />}{t(d.online ? 'org.online' : 'org.offlineState')}</span>
                  <div className="text-[length:var(--fs2)] text-fg3">{d.online ? (d.activeTasks ? t('org.nTasks', { n: d.activeTasks }) : t('org.idle')) : formatAgo(now - d.lastSeenAt)}</div>
                </td>
                <td className={td}>{agents.length ? agents.map((a) => <div key={a.id}>{a.label}</div>) : <span className="text-fg3">{t('org.noAgents')}</span>}</td>
                <td className={td}>{names === null ? (d.projects.length ? t('org.allProjects') : <span className="text-fg3">{t('org.noProjects')}</span>) : names.length ? names.slice(0, 3).map((n) => <div key={n} className="max-w-[160px] truncate">{n}</div>) : '—'}</td>
                <td className={td}>{whoText(p, mine)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function MembersTab({ org }: { org: OrgState }) {
  const [error, setError] = useState<string | null>(null);
  const run = async (r: Promise<{ ok: true } | { ok: false; message: string }>) => {
    const x = await r;
    setError(x.ok ? null : x.message);
  };
  const isOwner = org.me?.role === 'owner';
  const isAdmin = org.me?.role !== 'member';
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto rounded-card border border-line bg-surface">
        <table className={tableClass}>
          <thead><tr>{th(t('members.colName'))}{th(t('members.colRole'))}{th(t('members.colDevices'))}{th(t('members.colJoined'))}{th('')}</tr></thead>
          <tbody>
            {org.members.map((m) => {
              const me = m.id === org.me?.memberId;
              return (
                <tr key={m.id}>
                  <td className={td}><span className="font-semibold">{m.name}</span>{me && <span className="ml-2 text-[length:var(--fs2)] text-fg3">{t('members.me')}</span>}</td>
                  <td className={td}>
                    {isOwner && m.role !== 'owner' ? (
                      <Popup small label={t('members.colRole')} value={m.role} onChange={(role) => void (async () => run((await host()).command('org.setRole', { memberId: m.id, role: role as 'admin' | 'member' })))()} options={[{ value: 'admin', label: t('org.role.admin') }, { value: 'member', label: t('org.role.member') }]} />
                    ) : t(ROLE[m.role])}
                  </td>
                  <td className={td}>{t('members.nDevices', { n: org.devices.filter((d) => d.memberId === m.id).length })}</td>
                  <td className={`${td} text-fg3`}>{formatDate(m.joinedAt)}</td>
                  <td className={`${td} text-right`}>
                    {isAdmin && m.role !== 'owner' && !me && (
                      <Button small kind="danger" onClick={() => window.confirm(t('members.removeConfirm', { name: m.name })) && void (async () => run((await host()).command('org.removeMember', { memberId: m.id })))()}>{t('members.remove')}</Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {error && <span role="alert" className="text-[length:var(--fs2)] text-red">{error}</span>}
    </div>
  );
}

function InvitesTab({ org, onCount }: { org: OrgState; onCount(n: number): void }) {
  const now = useMinuteTick();
  const [invite, setInvite] = useState<Invite | null | undefined>(undefined);
  const [mine, setMine] = useState<Invite | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isAdmin = org.me?.role !== 'member';
  useEffect(() => {
    if (!org.connected) return;
    void (async () => {
      const r = await (await host()).query('org.invite', {}).then((x) => x.data, () => null);
      setInvite(r);
      onCount(r ? 1 : 0);
    })();
    // 有人加入后成员数会变，邀请码剩几次也跟着变
  }, [org.connected, org.members.length, org.devices.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const create = async (forMe: boolean) => {
    const r = await (await host()).command('org.invite', forMe ? { forMe: true } : {});
    if (!r.ok) return setError(r.message);
    setError(null);
    if (forMe) setMine(r.data);
    else {
      setInvite(r.data);
      onCount(1);
    }
  };
  if (!org.connected) return <Empty>{t('invite.offline')}</Empty>;
  return (
    <div className="flex max-w-[640px] flex-col gap-5">
      {isAdmin ? (
        <section className="flex flex-col gap-2.5">
          <p className="m-0 text-fg2">{t('invite.howto')}</p>
          {invite ? (
            <>
              <CodeBox code={invite.code} extra={<Button onClick={() => void create(false)}>{t('invite.renew')}</Button>} />
              <span className="text-[length:var(--fs2)] text-fg3">{t('invite.valid', { t: formatAgo(Math.max(60_000, invite.expiresAt - now), false), n: invite.usesLeft })}</span>
            </>
          ) : invite === null ? (
            <div className="flex flex-wrap items-center gap-3"><span className="text-fg3">{t('invite.none')}</span><Button kind="primary" onClick={() => void create(false)}>{t('invite.create')}</Button></div>
          ) : null}
          {org.isHost && org.addresses.length > 0 && (
            <span className="text-[length:var(--fs2)] text-fg3">{t('invite.address')}{org.addresses.map((a) => <Mono key={a} className="ml-1.5 select-all text-fg2">{a}</Mono>)}</span>
          )}
        </section>
      ) : <p className="m-0 text-fg3">{t('invite.memberOnly')}</p>}
      <section className="flex flex-col gap-2.5 border-t border-line pt-4">
        <span className="font-semibold">{t('invite.mineTitle')}</span>
        <p className="m-0 text-[length:var(--fs2)] text-fg2">{t('invite.mineHint')}</p>
        {mine ? <CodeBox code={mine.code} /> : <div><Button onClick={() => void create(true)}>{t('invite.mineCreate')}</Button></div>}
      </section>
      {error && <span role="alert" className="text-[length:var(--fs2)] text-red">{error}</span>}
    </div>
  );
}

function AuditTab({ org }: { org: OrgState }) {
  const [list, setList] = useState<AuditEntry[] | null | undefined>(undefined);
  useEffect(() => {
    void (async () => setList(await (await host()).query('org.audit', { limit: 200 }).then((r) => r.data, () => null)))();
  }, [org.connected]);
  if (list === undefined) return <p className="m-0 text-fg3">{t('common.loading')}</p>;
  if (list === null) return <Empty>{t('audit.offline')}</Empty>;
  if (!list.length) return <Empty>{t('audit.empty')}</Empty>;
  return (
    <div className="overflow-hidden rounded-card border border-line bg-surface">
      {list.map((a) => (
        <div key={a.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-t border-line px-3.5 py-2 first:border-t-0">
          <span className="w-[128px] shrink-0 whitespace-nowrap text-[length:var(--fs2)] text-fg3">{new Date(a.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
          <span className="w-[88px] shrink-0 truncate font-semibold">{a.memberName || '—'}</span>
          <span className="min-w-0 flex-1 break-words text-fg2">{a.detail}</span>
        </div>
      ))}
    </div>
  );
}

export function OrgPage() {
  const org = useStore((s) => s.org);
  const view = useStore((s) => s.view);
  const [tab, setTab] = useState<OrgTab>(view.name === 'org' && view.tab ? view.tab : 'devices');
  const [selected, setSelected] = useState('');
  const [invites, setInvites] = useState(0);
  const [leaving, setLeaving] = useState(false);
  if (!org?.org) return null;
  const device = org.devices.find((d) => d.id === selected) ?? org.devices.find((d) => d.id === org.me?.deviceId) ?? org.devices[0];
  const pad = isMac ? 'px-4' : 'px-5';
  const tabButton = (key: OrgTab, label: string, count?: number) => (
    <button type="button" aria-current={tab === key ? 'page' : undefined} onClick={() => setTab(key)} className={`box-border inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 ${isMac ? 'h-9' : 'h-10'} ${tab === key ? 'border-accent-fg font-semibold text-fg' : 'border-transparent text-fg2 hover:text-fg'}`}>
      {label}
      {count !== undefined && <span className="inline-flex h-4 items-center rounded-full bg-bubble px-[5px] text-[11px] font-medium leading-none text-fg2">{count}</span>}
    </button>
  );
  return (
    <>
      <Header
        left={<><PageTitle>{t('org.title')}</PageTitle><Chip>{org.org.name}</Chip>{org.me && <span className="whitespace-nowrap text-[length:var(--fs2)] text-fg3">{org.me.name} · {t(ROLE[org.me.role])}</span>}</>}
        right={
          <>
            <Button kind="primary" icon="plus" onClick={() => setTab('invites')}>{t('org.invite')}</Button>
            <Menu label={t('org.more')} items={[{ label: t(org.isHost ? 'org.dissolve' : 'org.leave'), icon: 'trash', danger: true, onSelect: () => setLeaving(true) }]} />
          </>
        }
      />
      <div className={`flex shrink-0 flex-wrap items-center gap-x-5 border-b border-line ${pad}`}>
        {tabButton('devices', t('org.tabDevices'), org.devices.length)}
        {tabButton('members', t('org.tabMembers'), org.members.length)}
        {tabButton('invites', t('org.tabInvites'), invites || undefined)}
        {tabButton('audit', t('org.tabAudit'))}
      </div>
      <div className="flex min-h-0 flex-1">
        <div className={`min-w-0 flex-1 overflow-y-auto py-4 ${pad}`}>
          {tab === 'devices' && <DevicesTab org={org} selected={device?.id ?? ''} onSelect={setSelected} />}
          {tab === 'members' && <MembersTab org={org} />}
          {tab === 'invites' && <InvitesTab org={org} onCount={setInvites} />}
          {tab === 'audit' && <AuditTab org={org} />}
        </div>
        {tab === 'devices' && device && <PolicyPanel key={device.id} org={org} device={device} />}
      </div>
      {leaving && <LeaveOrg org={org} onClose={() => setLeaving(false)} />}
    </>
  );
}
