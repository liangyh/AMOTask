import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AuditEntry, DevicePolicy, DiscoveredOrg, MemberRole, OrgDevice, OrgState } from '@amotask/protocol';
import { host, isMac, keyHint } from './host';
import { formatAgo, formatDate, t, type MsgKey } from './i18n';
import { Header, PageTitle } from './Shell';
import { deviceLabel, useStore, type OrgTab } from './store';
import { Button, Chip, Dialog, Dot, Empty, Icon, Menu, Mono, Popup, Ring, order, useMinuteTick, type IconName } from './ui';

// 组织：设备与成员页、创建组织、申请加入组织。样子照设计稿的 Devices、OrgNew、OrgJoin；加入从邀请码改成了申请加批准（D27）。
// 界面只发命令（org.create、org.join、org.resolveRequest、org.setPolicy……）和做查询；连主机、握手、转发都是 Host 的事。

export const ROLE: Record<MemberRole, MsgKey> = { owner: 'org.role.owner', admin: 'org.role.admin', member: 'org.role.member' };
export const platformIcon = (platform: string): IconName => (platform === 'darwin' ? 'laptop' : 'monitor');
export const PLATFORM: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };
// 核对码显示成 482 913
const showCode = (code: string) => (code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code);

const fieldLabel = (text: string) => <div className="mb-1.5 text-[length:var(--fs2)] font-semibold text-fg2">{text}</div>;
const inputClass = 'block h-[calc(var(--ctrl-h)+4px)] w-full rounded-ctrl border border-line bg-field px-2.5 text-fg outline-0 focus:border-accent-fg';

// 别的设备搜不到组织时手动填的主机地址
function Addresses({ org, label }: { org: OrgState | null; label: string }) {
  if (!org?.isHost || !org.addresses.length) return null;
  return <span className="text-[length:var(--fs2)] text-fg3">{label}{org.addresses.map((a) => <Mono key={a} className="ml-1.5 select-all text-fg2">{a}</Mono>)}</span>;
}

// ---------- 创建组织 ----------
export function OrgNew() {
  const close = () => useStore.getState().setOrgDialog(null);
  const device = useStore((s) => s.device);
  const [name, setName] = useState('');
  const [me, setMe] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ name: string } | null>(null);
  const org = useStore((s) => s.org);
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => box.current?.focus(), []);
  const ready = !!name.trim() && !!me.trim() && !busy;
  const create = async () => {
    if (!ready) return;
    setBusy(true);
    const r = await (await host()).command('org.create', { name: name.trim(), memberName: me.trim() });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setMade({ name: name.trim() });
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
        <Addresses org={org} label={t('orgNew.doneAddress')} />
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
// 搜到组织、填名字、发申请；之后等所有者或管理员批准。申请发出后这个对话框显示「等批准」，批准了自己关掉
export function OrgJoin() {
  const close = () => useStore.getState().setOrgDialog(null);
  const device = useStore((s) => s.device);
  const joined = useStore((s) => !!s.org?.org);
  const application = useStore((s) => s.org?.application ?? null);
  const [found, setFound] = useState<DiscoveredOrg[] | null>(null); // null：正在找
  const [deep, setDeep] = useState(false); // 本网段找完了，正在找其他网段
  const [picked, setPicked] = useState('');
  const [manual, setManual] = useState(false);
  const [address, setAddress] = useState('');
  const [me, setMe] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const round = useRef(0);
  // 先在这个网段找（很快），马上显示；再把附近的网段挨个问一遍（要几秒），找到的补进来
  const scan = async () => {
    const mine = ++round.current;
    setFound(null);
    setDeep(false);
    const h = await host();
    const show = (list: DiscoveredOrg[]) => {
      setFound((had) => [...(had ?? []), ...list.filter((o) => !(had ?? []).some((x) => x.orgId === o.orgId))]);
      setPicked((p) => p || (list[0]?.address ?? ''));
    };
    const near = await h.query('org.discover', {}).then((r) => r.data, () => []);
    if (round.current !== mine) return;
    setPicked((p) => (near.some((o) => o.address === p) ? p : ''));
    show(near);
    setDeep(true);
    const far = await h.query('org.discover', { deep: true }).then((r) => r.data, () => []);
    if (round.current !== mine) return;
    setDeep(false);
    show(far);
  };
  useEffect(() => {
    if (!application) void scan();
    return () => {
      round.current++;
    };
  }, [!application]); // eslint-disable-line react-hooks/exhaustive-deps
  // 批准了：这台电脑已经在组织里，去「设备与成员」
  useEffect(() => {
    if (!joined) return;
    close();
    useStore.getState().open({ name: 'org' });
  }, [joined]);

  const target = manual ? address.trim() : picked;
  const ready = !!target && !!me.trim() && !busy;
  const run = async (fn: () => Promise<{ ok: true } | { ok: false; message: string }>) => {
    setBusy(true);
    setError(null);
    const r = await fn();
    setBusy(false);
    if (!r.ok) setError(r.message);
    return r.ok;
  };
  const join = () => ready && void run(async () => (await host()).command('org.join', { address: target, memberName: me.trim() }));
  const cancel = () => run(async () => (await host()).command('org.cancelJoin', {}));

  // 申请已经发出去了：等批准，或者被拒绝了
  if (application) {
    const rejected = application.state === 'rejected';
    return (
      <Dialog
        id="oj-title"
        width={520}
        title={t(rejected ? 'orgJoin.rejectedTitle' : 'orgJoin.sentTitle', { name: application.orgName })}
        onClose={close}
        footer={
          <>
            <span className="flex-1" />
            {rejected
              ? order(<Button kind="primary" disabled={busy} onClick={() => void cancel()}>{t('orgJoin.again')}</Button>, <Button hint={keyHint('esc')} disabled={busy} onClick={() => void cancel().then((ok) => ok && close())}>{t('orgJoin.dismiss')}</Button>)
              : order(<Button kind="primary" hint={keyHint('esc')} onClick={close}>{t('orgJoin.close')}</Button>, <Button disabled={busy} onClick={() => void cancel()}>{t('orgJoin.cancel')}</Button>)}
          </>
        }
      >
        <p className="m-0 text-fg2">{t(rejected ? 'orgJoin.rejectedBody' : 'orgJoin.sentBody')}</p>
        {!rejected && (
          <>
            <div className="flex flex-wrap items-center gap-3 rounded-card border border-line bg-field px-4 py-3">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-[length:var(--fs2)] text-fg2">{t('orgJoin.code')}</span>
                <span className="select-all font-mono text-[24px] font-semibold leading-8 tracking-[0.08em]">{showCode(application.code)}</span>
              </div>
              <span className="inline-flex items-center gap-1.5 text-[length:var(--fs2)] text-fg2"><Icon name="people" size={14} />{application.memberName}</span>
            </div>
            <p className="m-0 text-[length:var(--fs2)] text-fg3">{t('orgJoin.codeHint')}</p>
          </>
        )}
        {error && <span role="alert" className="font-semibold text-red">{error}</span>}
      </Dialog>
    );
  }

  return (
    <Dialog
      id="oj-title"
      width={520}
      title={t('orgJoin.title')}
      head={<button type="button" onClick={() => useStore.getState().setOrgDialog('new')} className="text-[length:var(--fs2)] text-accent-fg hover:underline">{t('orgJoin.toNew')}</button>}
      onClose={close}
      footer={<><span className="flex-1" />{order(<Button kind="primary" hint={keyHint('enter')} disabled={!ready} onClick={() => join()}>{busy ? t('orgJoin.joining') : t('orgJoin.join')}</Button>, <Button hint={keyHint('esc')} onClick={close}>{t('common.cancel')}</Button>)}</>}
    >
      <div className="flex flex-col gap-4" onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && join()}>
        {manual ? (
          <div>
            {fieldLabel(t('orgJoin.address'))}
            <input type="text" autoFocus aria-label={t('orgJoin.address')} value={address} placeholder={t('orgJoin.addressPlaceholder')} onChange={(e) => setAddress(e.target.value)} className={`${inputClass} font-mono`} />
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2 text-[length:var(--fs2)] font-semibold text-fg2">
              <span className="min-w-0 flex-1">
                {found === null ? t('orgJoin.searching') : found.length ? t('orgJoin.found', { n: found.length }) : deep ? '' : t('orgJoin.none')}
                {deep && <span className="ml-2 font-normal text-fg3">{t('orgJoin.searchingDeep')}</span>}
              </span>
              <button type="button" disabled={found === null || deep} onClick={() => void scan()} className="inline-flex items-center gap-1 font-normal text-accent-fg hover:underline disabled:text-fg3 disabled:no-underline">{t('orgJoin.rescan')}</button>
            </div>
            <div className="flex max-h-[220px] flex-col gap-2 overflow-y-auto">
              {found?.map((o) => (
                <label key={o.orgId} className={`flex cursor-pointer items-center gap-3 rounded-[calc(var(--radius-ctrl)+2px)] border px-3 py-2.5 ${picked === o.address ? 'border-accent-fg bg-accent-soft' : 'border-line bg-surface'}`}>
                  <input type="radio" name="org" checked={picked === o.address} onChange={() => setPicked(o.address)} className="accent-accent" />
                  <span aria-hidden="true" className="inline-flex size-6 shrink-0 items-center justify-center rounded-[6px] bg-accent text-[12px] font-semibold text-on-accent">{o.orgName.slice(0, 1)}</span>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-semibold">{o.orgName}</span>
                    <span className="truncate text-[length:var(--fs2)] text-fg2">{o.ownerName ? t('orgJoin.hostIs', { owner: o.ownerName, host: o.hostName, n: o.members }) : t('orgJoin.hostOnly', { host: o.hostName, n: o.members })}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        )}
        <div>
          {fieldLabel(t('orgJoin.me'))}
          <input type="text" autoFocus={!manual} aria-label={t('orgJoin.me')} value={me} maxLength={40} placeholder={t('orgJoin.mePlaceholder')} onChange={(e) => setMe(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && !(e.metaKey || e.ctrlKey) && join()} className={inputClass} />
        </div>
        <button type="button" onClick={() => setManual(!manual)} className="w-fit text-[length:var(--fs2)] text-accent-fg hover:underline">{manual ? t('orgJoin.auto') : t('orgJoin.manual')}</button>
        <p className="m-0 text-[length:var(--fs2)] leading-[18px] text-fg3">{t('orgJoin.note', { device: device?.name.replace(/\.local$/, '') ?? t('nav.thisDevice') })}</p>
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
  const saved = mine ? org.policy : device.policy;
  // 改动先放在这里，点了「保存」才生效：改了什么、存没存上都看得见
  const [draft, setDraft] = useState<DevicePolicy | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const p = (mine && draft) || saved;
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(saved);
  const set = (change: Partial<DevicePolicy>) => {
    setDraft({ ...p, ...change });
    setDone(false);
    setError(null);
  };
  const save = async () => {
    if (!draft || busy) return;
    setBusy(true);
    const r = await (await host()).command('org.setPolicy', draft);
    setBusy(false);
    if (!r.ok) return setError(r.message);
    // 存上了：之后显示的是 Host 里存的那份
    setDraft(null);
    setError(null);
    setDone(true);
  };
  const others = org.members.filter((m) => m.id !== org.me?.memberId);
  const list = mine ? Object.values(projects).sort((a, b) => a.createdAt - b.createdAt).map((x) => ({ id: x.id, name: x.name })) : device.projects;
  const canRemove = !device.isHost && (device.memberId === org.me?.memberId || org.me?.role !== 'member');
  const remove = async () => {
    if (!window.confirm(t('policy.removeConfirm', { device: deviceLabel(org, device) }))) return;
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
    <aside className="flex w-[300px] shrink-0 flex-col gap-4 overflow-y-auto border-l border-line px-4 pt-4">
      <div className="flex flex-col gap-0.5">
        <span className="font-semibold">{t('policy.title', { device: deviceLabel(org, device) })}</span>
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
      {canRemove && !mine && <Button kind="danger" onClick={() => void remove()}>{t('policy.remove')}</Button>}
      {!mine && error && <span role="alert" className="text-[length:var(--fs2)] text-red">{error}</span>}
      {/* 保存：一直贴在面板底部，往下翻也看得到 */}
      {mine ? (
        <div className="sticky bottom-0 -mx-4 mt-auto flex flex-col gap-2 border-t border-line bg-window px-4 py-3">
          {error && <span role="alert" className="text-[length:var(--fs2)] text-red">{error}</span>}
          <div className="flex items-center gap-2">
            <span role="status" className={`min-w-0 flex-1 text-[length:var(--fs2)] ${dirty ? 'text-fg2' : 'text-fg3'}`}>{dirty ? t('policy.unsaved') : done ? t('policy.saved') : ''}</span>
            {dirty && <Button disabled={busy} onClick={() => { setDraft(null); setError(null); }}>{t('policy.revert')}</Button>}
            <Button kind="primary" disabled={!dirty || busy} onClick={() => void save()}>{busy ? t('common.working') : t('policy.save')}</Button>
          </div>
        </div>
      ) : <div className="h-0 shrink-0 pb-4" />}
    </aside>
  );
}

// ---------- 各个分页 ----------
const th = (text: string, cls = '') => <th scope="col" className={`border-b border-line px-3 py-2 text-left text-[length:var(--fs2)] font-semibold text-fg3 ${cls}`}>{text}</th>;
const td = 'border-b border-line px-3 py-2.5 align-middle';
const tableClass = 'w-full min-w-[640px] border-separate border-spacing-0 [&_tbody_tr:last-child_td]:border-b-0';

function DevicesTab({ org, selected, onSelect }: { org: OrgState; selected: string; onSelect(id: string): void }) {
  const now = useMinuteTick();
  const memberName = (id: string) => (id === org.me?.memberId ? `${org.me.name}（${t('org.me')}）` : (org.members.find((m) => m.id === id)?.name ?? '—'));
  return (
    <div className="overflow-x-auto rounded-card border border-line bg-surface">
      <table className={tableClass}>
        {/* 主人在前：机器名往往是一串认不出来的编号，是谁的设备才好认 */}
        <thead><tr>{th(`${t('org.colOwner')} / ${t('org.colDevice')}`)}{th(t('org.colStatus'))}{th('Agent')}{th(t('org.colProjects'))}{th(t('org.colWho'))}</tr></thead>
        <tbody>
          {org.devices.map((d) => {
            const mine = d.id === org.me?.deviceId;
            const p = mine ? org.policy : d.policy;
            const agents = d.agents.filter((a) => a.installed && a.id !== 'fake');
            // 这台设备上别人能派的项目，把名字列出来（组织里的人靠这里知道它上面有什么项目）
            const names = d.projects.filter((x) => p.projects === 'all' || p.projects.includes(x.id)).map((x) => x.name);
            return (
              <tr key={d.id} onClick={() => onSelect(d.id)} aria-selected={selected === d.id} className={`cursor-pointer ${selected === d.id ? 'bg-accent-soft' : 'hover:bg-sel/40'}`}>
                <td className={td}>
                  <div className="flex items-center gap-2.5">
                    <span className="flex text-fg3"><Icon name={platformIcon(d.platform)} /></span>
                    <span className="flex min-w-0 flex-col">
                      <button type="button" onClick={() => onSelect(d.id)} className="max-w-[220px] truncate text-left font-semibold">{memberName(d.memberId)}</button>
                      <span className="max-w-[240px] truncate text-[length:var(--fs2)] text-fg3">{[d.name, mine ? t('org.thisDevice') : '', d.isHost ? t('org.hostTag') : '', PLATFORM[d.platform] ?? d.platform].filter(Boolean).join(' · ')}</span>
                    </span>
                  </div>
                </td>
                <td className={td}>
                  <span className={`inline-flex items-center gap-1.5 ${d.online ? 'text-green' : 'text-fg3'}`}>{d.online ? <Dot className="bg-green-dot" /> : <Ring />}{t(d.online ? 'org.online' : 'org.offlineState')}</span>
                  <div className="text-[length:var(--fs2)] text-fg3">{d.online ? (d.activeTasks ? t('org.nTasks', { n: d.activeTasks }) : t('org.idle')) : formatAgo(now - d.lastSeenAt)}</div>
                </td>
                <td className={td}>{agents.length ? agents.map((a) => <div key={a.id}>{a.label}</div>) : <span className="text-fg3">{t('org.noAgents')}</span>}</td>
                <td className={td}>
                  {!d.projects.length ? <span className="text-fg3">{t('org.noProjects')}</span> : names.length ? (
                    <>
                      {names.slice(0, 3).map((n, i) => <div key={i} className="max-w-[160px] truncate">{n}</div>)}
                      {names.length > 3 && <div className="text-[length:var(--fs2)] text-fg3">{t('org.moreProjects', { n: names.length - 3 })}</div>}
                    </>
                  ) : '—'}
                </td>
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

// 加入申请：同事在自己电脑上搜到组织、发出申请后出现在这里。所有者和管理员批准或拒绝；任何成员都可以把自己的另一台电脑认成自己的设备
function RequestsTab({ org }: { org: OrgState }) {
  const now = useMinuteTick();
  const requests = useStore((s) => s.requests);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);
  const isAdmin = org.me?.role !== 'member';
  const resolve = async (requestId: string, approve: boolean, asMine = false) => {
    setBusy(requestId);
    const r = await (await host()).command('org.resolveRequest', { requestId, approve, ...(asMine ? { asMine: true } : {}) });
    setBusy('');
    setError(r.ok ? null : r.message);
  };
  if (!org.connected) return <Empty>{t('requests.offline')}</Empty>;
  return (
    <div className="flex max-w-[680px] flex-col gap-3">
      <p className="m-0 text-fg2">{t('requests.howto')}</p>
      {!isAdmin && <p className="m-0 text-[length:var(--fs2)] text-fg3">{t('requests.memberOnly')}</p>}
      {!requests.length && <Empty>{t('requests.empty')}</Empty>}
      {requests.map((r) => (
        <article key={r.id} className={`flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-card border bg-surface px-3.5 py-3 ${isAdmin ? 'border-amber-line' : 'border-line'}`}>
          <span className="flex text-fg3"><Icon name={platformIcon(r.platform)} /></span>
          <div className="flex min-w-0 flex-[1_1_180px] flex-col gap-0.5">
            <span className="truncate font-semibold">{r.memberName}</span>
            <span className="truncate text-[length:var(--fs2)] text-fg3">{t('requests.device', { device: r.deviceName, platform: PLATFORM[r.platform] ?? r.platform })} · {formatAgo(now - r.at)}</span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[length:var(--fs3)] text-fg3">{t('requests.code')}</span>
            <span className="font-mono font-semibold tracking-[0.06em]">{showCode(r.code)}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isAdmin && <Button kind="primary" disabled={!!busy} onClick={() => void resolve(r.id, true)}>{busy === r.id ? t('common.working') : t('requests.approve')}</Button>}
            <Button disabled={!!busy} title={t('requests.mineHint')} onClick={() => void resolve(r.id, true, true)}>{t('requests.mine')}</Button>
            {isAdmin && <Button kind="danger" disabled={!!busy} onClick={() => window.confirm(t('requests.rejectConfirm', { name: r.memberName })) && void resolve(r.id, false)}>{t('requests.reject')}</Button>}
          </div>
        </article>
      ))}
      {requests.length > 0 && <span className="text-[length:var(--fs2)] text-fg3">{t('requests.codeHint')}</span>}
      {error && <span role="alert" className="text-[length:var(--fs2)] text-red">{error}</span>}
      <Addresses org={org} label={t('requests.address')} />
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
  const requests = useStore((s) => s.requests.length);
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
            <Button kind={requests ? 'primary' : undefined} icon="people" onClick={() => setTab('requests')}>{requests ? t('requests.waiting', { n: requests }) : t('org.requests')}</Button>
            <Menu label={t('org.more')} items={[{ label: t(org.isHost ? 'org.dissolve' : 'org.leave'), icon: 'trash', danger: true, onSelect: () => setLeaving(true) }]} />
          </>
        }
      />
      <div className={`flex shrink-0 flex-wrap items-center gap-x-5 border-b border-line ${pad}`}>
        {tabButton('devices', t('org.tabDevices'), org.devices.length)}
        {tabButton('members', t('org.tabMembers'), org.members.length)}
        {tabButton('requests', t('org.tabRequests'), requests || undefined)}
        {tabButton('audit', t('org.tabAudit'))}
      </div>
      <div className="flex min-h-0 flex-1">
        <div className={`min-w-0 flex-1 overflow-y-auto py-4 ${pad}`}>
          {tab === 'devices' && <DevicesTab org={org} selected={device?.id ?? ''} onSelect={setSelected} />}
          {tab === 'members' && <MembersTab org={org} />}
          {tab === 'requests' && <RequestsTab org={org} />}
          {tab === 'audit' && <AuditTab org={org} />}
        </div>
        {tab === 'devices' && device && <PolicyPanel key={device.id} org={org} device={device} />}
      </div>
      {leaving && <LeaveOrg org={org} onClose={() => setLeaving(false)} />}
    </>
  );
}
