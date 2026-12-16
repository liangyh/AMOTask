import type { AuditEntry, DevicePolicy, DeviceReport, DiscoveredOrg, JoinApplication, Member, MemberRole, OrgDevice, OrgTask, RemotePending, WorkspaceMode } from './entities';
import type { CommandResult } from './envelope';

// 设备和 Hub（组织的主机）之间说的话，见 docs/architecture.md §5.7、§5.9。
// 连接由设备主动发起（出站的 WebSocket），握手之后每一帧都加密（见 secure.ts）。
// 握手完成后两边互发三种消息：请求、应答、通知。Hub 也会向设备发请求（让它建任务、执行命令、回答查询）。

export const LINK_VERSION = 2; // 2：加入改成申请加批准，不再用邀请码
export const HUB_PORT = 47610; // Hub 默认监听的端口；被占用时换一个，并记住
export const DISCOVERY_PORT = 47611; // 局域网发现用的 UDP 端口
export const LINK_PATH = '/hub/link';

export type LinkMessage =
  | { k: 'req'; id: string; m: string; p: unknown }
  | { k: 'res'; id: string; ok: true; d: unknown }
  | { k: 'res'; id: string; ok: false; code: string; message: string }
  | { k: 'ev'; m: string; p: unknown };

// 握手阶段的明文消息。device：登记过的设备平时的连接；apply：还没加入的设备来申请、来问申请的结果（publicKey 是它的身份公钥）
export type Hello =
  | { t: 'hello'; v: number; mode: 'device'; deviceId: string; eph: string; nonce: string }
  | { t: 'hello'; v: number; mode: 'apply'; publicKey: string; eph: string; nonce: string };

// 谁发起的远程操作
export interface LinkFrom { memberId: string; memberName: string; deviceId: string }

// 派发的内容：就是 task.create 的参数，编号由发起方给
export interface DispatchRequest { id: string; title: string; agent?: string; projectId?: string; workspaceMode?: WorkspaceMode; baseBranch?: string }

// 设备往上传的一条事件（它本机事件日志里的原样）
export interface UplinkEvent { seq: number; type: string; payload: unknown; at: number; commandId: string | null }

export interface Directory { members: Member[]; devices: OrgDevice[] }

export interface SyncResult {
  org: { id: string; name: string };
  me: { memberId: string; name: string; role: MemberRole; deviceId: string };
  directory: Directory;
  tasks: OrgTask[];
  cursor: number | null; // 这台设备的事件已经传到了哪个序号；第一次是 null
  previousDeviceIds?: string[]; // 同一把设备公钥在本组织用过的旧编号，供旧版本升级时找回派发记录
  requests: JoinApplication[]; // 等批准的加入申请
}

// 申请加入。同一台设备（同一个公钥）重复发就是问结果；cancel 是撤回还没批的申请
export interface JoinRequest { memberName: string; device: { publicKey: string; report: DeviceReport }; cancel?: boolean }
export interface JoinResult { org: { id: string; name: string }; member: Member; deviceId: string; hubKey: string }
// 申请的结果：还在等、批准了（带上成员和设备编号）、被拒绝了。hubKey 是主机的公钥，申请的设备第一次见到时记下
export type ApplyResult =
  | ({ state: 'joined' } & JoinResult)
  | { state: 'pending' | 'rejected' | 'cancelled'; org: { id: string; name: string }; hubKey: string };

// 设备 → Hub 的请求：[参数, 结果]
export interface HubMethods {
  sync: [{ report: DeviceReport; policy: DevicePolicy; resumeTaskIds?: string[] }, SyncResult];
  report: [{ report: DeviceReport }, Record<string, never>];
  policy: [{ policy: DevicePolicy }, Record<string, never>];
  // 处理一个加入申请。approve + asMine：是我的另一台设备，算在我名下（任何成员都能对自己这么做）；
  // 只 approve：作为新成员加入；不 approve：拒绝。后两种只有所有者和管理员能做
  'request.resolve': [{ requestId: string; approve: boolean; asMine?: boolean }, Record<string, never>];
  'device.remove': [{ deviceId: string }, Record<string, never>];
  'member.remove': [{ memberId: string }, Record<string, never>];
  'member.role': [{ memberId: string; role: MemberRole }, Record<string, never>];
  leave: [Record<string, never>, Record<string, never>];
  dispatch: [{ deviceId: string; task: DispatchRequest }, { task: OrgTask }];
  withdraw: [{ taskId: string }, Record<string, never>];
  delivery: [{ taskId: string; state: 'rejected'; reason: string }, Record<string, never>]; // 设备主人拒绝了；接受不用说，任务建好后事件会传上来
  command: [{ deviceId: string; id: string; type: string; payload: unknown }, CommandResult];
  query: [{ deviceId: string; type: string; params: unknown }, { data: unknown }];
  events: [{ events: UplinkEvent[]; upTo: number }, { cursor: number }];
  watch: [{ taskId: string; on: boolean }, Record<string, never>];
  pending: [Record<string, never>, RemotePending[]];
  audit: [{ limit: number }, AuditEntry[]];
  participant: [{ taskId: string; memberId: string; on: boolean }, { task: OrgTask }]; // 加、移除协作成员
  shelve: [{ taskId: string; on: boolean }, { task: OrgTask }]; // 执行设备已退出的单子：归档收起，或放回任务板
}

// Hub → 设备的请求
export interface DeviceMethods {
  dispatch: [{ task: DispatchRequest; from: LinkFrom }, { state: 'accepted' | 'pending' | 'rejected'; reason?: string }];
  command: [{ id: string; type: string; payload: unknown; from: LinkFrom }, CommandResult];
  query: [{ type: string; params: unknown; from: LinkFrom }, { data: unknown }];
  // 加、移除一个任务的协作成员。设备按自己的策略把关，返回现在的协作成员
  participants: [{ taskId: string; memberId: string; on: boolean; from: LinkFrom }, { participants: string[] }];
}

// Hub → 设备的通知
export interface HubNotices {
  directory: Directory;
  requests: { requests: JoinApplication[] }; // 等批准的加入申请变了
  task: { task: OrgTask };
  taskRemoved: { taskId: string };
  event: { deviceId: string; taskId: string; event: { type: string; payload: unknown; at: number } };
  withdrawn: { taskId: string }; // 发起人撤回了一个还在等这台设备接受的任务
  removed: Record<string, never>; // 这台设备被移出了组织
}

// 局域网发现：问的和答的各一个 UDP 包
export const DISCOVER_QUERY = { amotask: 'discover', v: LINK_VERSION } as const;
export interface DiscoverReply extends Omit<DiscoveredOrg, 'address'> { amotask: 'hub'; v: number; port: number }

// 主机地址的写法：192.168.1.20、192.168.1.20:47610、ws://… 都认；没写端口就用默认的
export function normalizeHubAddress(input: string): string {
  const s = input.trim().replace(/^(ws|wss|http|https):\/\//i, '').replace(/\/.*$/, '');
  if (!s) return '';
  // 带方括号的 IPv6，或者 host:port
  if (/^\[.*\](:\d+)?$/.test(s)) return /\]:\d+$/.test(s) ? s : `${s}:${HUB_PORT}`;
  return /:\d+$/.test(s) ? s : `${s}:${HUB_PORT}`;
}

// 同一个仓库在不同设备上的 origin 写法不一样（https、ssh、带不带 .git），规范成 host/owner/repo
export function normalizeRemote(url: string | null | undefined): string | null {
  if (!url) return null;
  let s = url.trim();
  const scp = /^[\w.-]+@([\w.-]+):(.+)$/.exec(s); // git@github.com:owner/repo.git
  if (scp) s = `${scp[1]}/${scp[2]}`;
  else s = s.replace(/^[a-z+]+:\/\//i, '').replace(/^[^@/]+@/, '');
  s = s.replace(/\.git$/i, '').replace(/\/+$/, '');
  const [host, ...rest] = s.split('/');
  return host && rest.length ? `${host.toLowerCase().replace(/:\d+$/, '')}/${rest.join('/')}` : null;
}
