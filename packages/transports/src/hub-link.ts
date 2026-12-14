import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';
import WebSocket from 'ws';
import {
  DISCOVERY_PORT, DISCOVER_QUERY, LINK_PATH, LINK_VERSION, newId,
  type ApplyResult, type DiscoverReply, type DiscoveredOrg, type HubMethods, type JoinRequest, type LinkMessage,
} from '@amotask/protocol';
import { linkChannel, newEphemeral, newNonce, signTranscript, verifyTranscript, type Channel, type LinkTranscript } from '@amotask/protocol/node';

// 设备连 Hub（组织的主机）的这一头：由设备主动连出去，握手、加密、断线重连、请求和应答的配对都在这里。
// 它不含业务规则：Hub 让这台设备做什么（onRequest）、通知了什么（onNotice），都交给 org 模块处理。

export class LinkError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export interface HubLinkOptions {
  address: string; // 主机的地址，host:port
  hubKey: string; // 加入时记下的主机公钥：每次连接都要核对，对不上就不连
  deviceId: string;
  privateKey: string;
  onRequest(m: string, p: unknown): Promise<unknown>;
  onNotice(m: string, p: unknown): void;
  // 连上了、断开了。problem 是没连上的原因；code 是 removed 时这台设备已经不在组织里，不会再重连
  onStatus(connected: boolean, problem?: { code: string; message: string }): void;
  retryMs?: number[]; // 断线后隔多久重连，一次比一次久；测试里给短的
}

export interface HubLink {
  request<M extends keyof HubMethods>(m: M, p: HubMethods[M][0], timeoutMs?: number): Promise<HubMethods[M][1]>;
  setAddress(address: string): void; // 主机换了地址：下次重连用新的
  close(): void;
}

const MAX_FRAME = 32 * 1024 * 1024;
const RETRY = [400, 1000, 2000, 5000, 10_000];
const toBuffer = (data: WebSocket.RawData) => (Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data));

export function connectHub(opts: HubLinkOptions): HubLink {
  let address = opts.address;
  let ws: WebSocket | null = null;
  let chan: Channel | null = null; // 握手完成后才有
  let closed = false;
  let attempt = 0;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let lastHeard = Date.now();
  const waiting = new Map<string, { resolve(d: unknown): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }>();

  const send = (msg: LinkMessage) => {
    if (chan && ws?.readyState === WebSocket.OPEN) ws.send(chan.seal(JSON.stringify(msg)));
  };
  const handle = (msg: LinkMessage) => {
    if (msg.k === 'res') {
      const w = waiting.get(msg.id);
      if (!w) return;
      waiting.delete(msg.id);
      clearTimeout(w.timer);
      return msg.ok ? w.resolve(msg.d) : w.reject(new LinkError(msg.code, msg.message));
    }
    if (msg.k === 'ev') return opts.onNotice(msg.m, msg.p);
    opts.onRequest(msg.m, msg.p).then(
      (d) => send({ k: 'res', id: msg.id, ok: true, d }),
      (e: unknown) => send({ k: 'res', id: msg.id, ok: false, code: String((e as { code?: unknown })?.code ?? 'internal'), message: e instanceof Error ? e.message : String(e) }),
    );
  };

  const connect = () => {
    if (closed) return;
    const sock = new WebSocket(`ws://${address}${LINK_PATH}`, { handshakeTimeout: 8000, maxPayload: MAX_FRAME });
    ws = sock;
    const eph = newEphemeral();
    const nonce = newNonce();
    let pending: Channel | null = null;
    let up = false;
    let problem: { code: string; message: string } | undefined;
    sock.on('open', () => sock.send(JSON.stringify({ t: 'hello', v: LINK_VERSION, mode: 'device', deviceId: opts.deviceId, eph: eph.publicKey, nonce })));
    sock.on('ping', () => (lastHeard = Date.now()));
    sock.on('message', (data, isBinary) => {
      lastHeard = Date.now();
      try {
        if (isBinary) {
          if (up && chan) handle(JSON.parse(chan.open(toBuffer(data))) as LinkMessage);
          return;
        }
        const msg = JSON.parse(String(data)) as Record<string, string>;
        if (msg.t === 'error') {
          problem = { code: String(msg.code), message: String(msg.message) };
          return sock.close();
        }
        if (msg.t === 'hello' && !pending) {
          const t: LinkTranscript = { deviceId: opts.deviceId, clientEph: eph.publicKey, clientNonce: nonce, hubEph: String(msg.eph), hubNonce: String(msg.nonce) };
          // 对面得拿得出主机的私钥签名，不然就不是当初加入的那台主机
          if (!verifyTranscript(opts.hubKey, 'hub', t, String(msg.sig))) {
            problem = { code: 'bad_hub', message: '连上的不是当初加入的那台主机（身份对不上），没有继续' };
            return sock.close();
          }
          pending = linkChannel(eph.secret(t.hubEph), t, 'client');
          return sock.send(JSON.stringify({ t: 'auth', sig: signTranscript(opts.privateKey, 'device', t) }));
        }
        if (msg.t === 'ready' && pending && !up) {
          chan = pending;
          up = true;
          attempt = 0;
          opts.onStatus(true);
        }
      } catch {
        sock.terminate(); // 解不开的帧：这条连接不能再信
      }
    });
    sock.on('error', (e) => {
      problem ??= { code: 'unreachable', message: `连不上主机 ${address}：${e.message}` };
    });
    sock.on('close', () => {
      if (ws !== sock) return;
      ws = null;
      chan = null;
      for (const w of waiting.values()) {
        clearTimeout(w.timer);
        w.reject(new LinkError('hub_offline', '和主机的连接断了，这次没发成'));
      }
      waiting.clear();
      if (closed) return;
      opts.onStatus(false, problem ?? { code: 'unreachable', message: `和主机 ${address} 的连接断了` });
      if (problem?.code === 'removed') return;
      const delays = opts.retryMs ?? RETRY;
      retry = setTimeout(connect, delays[Math.min(attempt++, delays.length - 1)]);
    });
  };
  connect();
  // 主机每 20 秒探一次。一分钟没动静，就当这条连接已经死了（合上盖子、换了网络），重连
  const watchdog = setInterval(() => {
    if (chan && Date.now() - lastHeard > 60_000) ws?.terminate();
  }, 15_000);

  return {
    request: (m, p, timeoutMs = 20_000) =>
      new Promise((resolve, reject) => {
        if (!chan) return reject(new LinkError('hub_offline', '现在连不上组织的主机'));
        const id = newId('rq');
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(new LinkError('timeout', '主机没有在规定时间内应答'));
        }, timeoutMs);
        waiting.set(id, { resolve: resolve as (d: unknown) => void, reject, timer });
        send({ k: 'req', id, m, p });
      }),
    setAddress(next) {
      address = next;
    },
    close() {
      closed = true;
      clearInterval(watchdog);
      if (retry) clearTimeout(retry);
      ws?.terminate();
    },
  };
}

// 申请加入组织，或者问申请的结果（同一台设备重复发就是问结果，request.cancel 是撤回）。
// 这台设备还不认识主机：握手时主机亮出公钥并用它签名，这里验签名、把公钥交回去（org 模块记下来，之后每次连接都核对）；
// hubKey 给了的话（已经申请过，来问结果）就必须是同一把，不然不继续。申请的内容在加密的信道里发
export function applyHub(o: { address: string; identity: { publicKey: string; privateKey: string }; request: JoinRequest; hubKey?: string }): Promise<ApplyResult> {
  return new Promise((resolve, reject) => {
    const sock = new WebSocket(`ws://${o.address}${LINK_PATH}`, { handshakeTimeout: 8000, maxPayload: MAX_FRAME });
    const eph = newEphemeral();
    const nonce = newNonce();
    let done = false;
    let pending: Channel | null = null;
    let chan: Channel | null = null;
    const end = (e: LinkError | null, r?: ApplyResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.terminate();
      if (e) reject(e);
      else resolve(r!);
    };
    const timer = setTimeout(() => end(new LinkError('timeout', `主机 ${o.address} 没有应答`)), 20_000);
    sock.on('open', () => sock.send(JSON.stringify({ t: 'hello', v: LINK_VERSION, mode: 'apply', publicKey: o.identity.publicKey, eph: eph.publicKey, nonce })));
    sock.on('message', (data, isBinary) => {
      try {
        if (isBinary) {
          if (!chan) return;
          const msg = JSON.parse(chan.open(toBuffer(data))) as { t: string; code?: string; message?: string } & ApplyResult;
          if (msg.t !== 'result') return end(new LinkError(msg.code ?? 'join_failed', msg.message ?? '主机没有接受这次申请'));
          const { t: _t, ...result } = msg;
          return end(null, result as ApplyResult);
        }
        const msg = JSON.parse(String(data)) as Record<string, string>;
        if (msg.t === 'error') return end(new LinkError(String(msg.code), String(msg.message)));
        if (msg.t === 'hello' && !pending) {
          const hubKey = String(msg.key);
          const t: LinkTranscript = { deviceId: `apply:${o.identity.publicKey}`, clientEph: eph.publicKey, clientNonce: nonce, hubEph: String(msg.eph), hubNonce: String(msg.nonce) };
          if (o.hubKey && o.hubKey !== hubKey) return end(new LinkError('bad_hub', '应答的不是当初申请的那台主机（身份对不上），没有继续'));
          if (!verifyTranscript(hubKey, 'hub', t, String(msg.sig))) return end(new LinkError('bad_hub', '主机的身份验证没有通过，没有继续'));
          pending = linkChannel(eph.secret(t.hubEph), t, 'client');
          return sock.send(JSON.stringify({ t: 'auth', sig: signTranscript(o.identity.privateKey, 'device', t) }));
        }
        if (msg.t === 'ready' && pending && !chan) {
          chan = pending;
          sock.send(chan.seal(JSON.stringify(o.request)));
        }
      } catch (e) {
        end(new LinkError('bad_hub', e instanceof Error ? e.message : String(e)));
      }
    });
    sock.on('error', (e) => end(new LinkError('unreachable', `连不上主机 ${o.address}：${e.message}。确认地址没填错、这台电脑能访问到主机，主机上的 AMOTask 开着`)));
    sock.on('close', () => end(new LinkError('unreachable', '主机中途断开了，再试一次')));
  });
}

// 在局域网里找组织：往广播地址（和本机）发一个 UDP 包，创建了组织的设备会应答。等一小会儿，把收到的都列出来。
// 广播过不了路由器，所以 deep 时再把附近的网段挨个地址问一遍（见 sweepTargets），这样同一个局域网里别的网段上的组织也找得到。
// 网络不让这个端口通过时还是找不到，界面上可以手动填主机地址
export function discoverHubs(o: { port?: number; targets?: string[]; timeoutMs?: number; lan?: boolean; deep?: boolean } = {}): Promise<DiscoveredOrg[]> {
  return new Promise((resolve) => {
    const found = new Map<string, DiscoveredOrg>();
    const sock = createSocket({ type: 'udp4', reuseAddr: true });
    let done = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try {
        sock.close();
      } catch { /* 没绑上 */ }
      resolve([...found.values()]);
    };
    sock.on('error', finish);
    sock.on('message', (data, from) => {
      try {
        const r = JSON.parse(data.toString('utf8')) as DiscoverReply;
        if (r.amotask !== 'hub' || r.v !== LINK_VERSION || typeof r.orgId !== 'string' || found.has(r.orgId)) return;
        found.set(r.orgId, { orgId: r.orgId, orgName: String(r.orgName), ownerName: String(r.ownerName ?? ''), hostName: String(r.hostName), members: Number(r.members) || 0, address: `${from.address}:${Number(r.port)}` });
      } catch { /* 不是给我们的 */ }
    });
    const lan = o.lan !== false;
    sock.bind(0, lan ? undefined : '127.0.0.1', () => {
      if (lan) {
        try {
          sock.setBroadcast(true);
        } catch { /* 有的系统不让 */ }
      }
      const query = Buffer.from(JSON.stringify(DISCOVER_QUERY));
      const port = o.port ?? DISCOVERY_PORT;
      const send = (target: string) => {
        try {
          sock.send(query, port, target, () => {});
        } catch { /* 已经关了 */ }
      };
      for (const target of o.targets ?? ['127.0.0.1', ...(lan ? broadcastAddresses() : [])]) send(target);
      const wait = o.timeoutMs ?? 1200;
      const sweep = o.deep && lan && !o.targets ? sweepTargets() : [];
      if (!sweep.length) return void (timer = setTimeout(finish, wait));
      // 一次发太多系统会丢包：每 15 毫秒发一小批，六万多个地址两秒左右发完，发完再等应答
      let i = 0;
      const step = () => {
        if (done) return;
        for (const end = Math.min(i + SWEEP_BATCH, sweep.length); i < end; i++) send(sweep[i]!);
        timer = i < sweep.length ? setTimeout(step, 15) : setTimeout(finish, wait);
      };
      step();
    });
  });
}

const SWEEP_BATCH = 512;
const SWEEP_MAX = 3 * 65_536; // 最多问这么多个地址（三块网卡各一个 /16）
type Nic = { address: string; netmask: string; family: string | number; internal: boolean };

// 每块网卡所在网段的广播地址
function broadcastAddresses(): string[] {
  const out = new Set(['255.255.255.255']);
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      out.add(ip.map((n, i) => (n | (~mask[i]! & 255)) & 255).join('.'));
    }
  }
  return [...out];
}

// 跨网段找组织时挨个问的地址：这台电脑每个内网地址所在的 /16（比如本机是 192.168.3.25，就问 192.168.0.1 到 192.168.255.254）。
// 公司和家里的局域网，各个网段通常就差在第三段上。只问内网地址（10.x、172.16–31.x、192.168.x），不往公网发；
// VPN、虚拟网卡那一类的网卡不算（它们那头不是这个局域网）。本机所在的 /24 排在最前面，近的先问到
export function sweepTargets(nics: Record<string, Nic[] | undefined> = networkInterfaces()): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const [name, list] of Object.entries(nics)) {
    if (/^(utun|tun|tap|ppp|ipsec|wg|tailscale|zt|docker|veth|br-|vmnet|vEthernet|bridge)/i.test(name)) continue;
    for (const a of list ?? []) {
      if ((a.family !== 'IPv4' && a.family !== 4) || a.internal) continue;
      const [p, q, r] = a.address.split('.').map(Number) as [number, number, number, number];
      const isPrivate = p === 10 || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168);
      if (!isPrivate || seen.has(`${p}.${q}`)) continue;
      seen.add(`${p}.${q}`);
      for (const third of [r, ...Array.from({ length: 256 }, (_, i) => i).filter((i) => i !== r)]) {
        for (let host = 1; host < 255; host++) {
          const ip = `${p}.${q}.${third}.${host}`;
          if (ip !== a.address) out.push(ip);
        }
      }
    }
  }
  return out.slice(0, SWEEP_MAX);
}
