import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, randomInt, sign, timingSafeEqual, verify } from 'node:crypto';
import { SRP_G, SRP_N_HEX } from './srp-group';

// 设备和 Hub 之间的配对与加密，见 docs/architecture.md §5.7、§5.8。只在 Node 里用（从 @amotask/protocol/node 引）。
// 三件事：
// 1. 身份：每台设备、每个 Hub 一对 Ed25519 密钥。
// 2. 配对：新设备只有一个短的邀请码。用 SRP-6a 把邀请码当口令做密钥交换：两边都得知道邀请码才能算出同一个密钥，
//    中间人看不到邀请码，也没法拿抓到的包离线去试，只能一次次连上来猜（Hub 限制了次数）。
//    配对成功后在这个密钥保护下互换身份公钥，之后就不再用邀请码。
// 3. 连接：每次连接用一次性的 X25519 密钥做交换，两边各用身份私钥给握手内容签名，再用导出的密钥给每一帧加密（AES-256-GCM）。
// 用的都是 node:crypto 里现成的算法，这里只负责把它们按顺序拼起来。

const b64 = (b: Buffer) => b.toString('base64url');
const unb64 = (s: string) => Buffer.from(s, 'base64url');
const sha256 = (...parts: (Buffer | string)[]) => {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest();
};

// ---------- 身份 ----------
export interface Identity { publicKey: string; privateKey: string } // 公钥是原始 32 字节的 base64url，私钥是 PKCS8 PEM

export function newIdentity(): Identity {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { publicKey: String(publicKey.export({ format: 'jwk' }).x), privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString() };
}
const edPublic = (publicKey: string) => createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' });
export const signWith = (privateKey: string, data: Buffer): string => b64(sign(null, data, createPrivateKey(privateKey)));
export function verifyWith(publicKey: string, data: Buffer, signature: string): boolean {
  try {
    return verify(null, data, edPublic(publicKey), unb64(signature));
  } catch {
    return false;
  }
}
// 公钥的指纹，给人核对用：16 个十六进制字符，四个一组
export const fingerprint = (publicKey: string): string => sha256(unb64(publicKey)).toString('hex').slice(0, 16).toUpperCase().replace(/(.{4})(?=.)/g, '$1 ');

// ---------- 邀请码 ----------
// 8 个字符，去掉了容易看错的 0、O、1、I。第一个字符是「第几号邀请」（不保密，Hub 靠它知道该用哪个邀请码验证），后 7 个是随机的
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newInviteCode(slot: string): string {
  let s = slot;
  for (let i = 0; i < 7; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return s;
}
// 人输入的邀请码：不分大小写，中间的横线和空格不算
export const normalizeCode = (input: string): string => [...input.toUpperCase()].filter((c) => CODE_ALPHABET.includes(c)).join('');
export const formatCode = (code: string): string => (code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code);

// ---------- SRP-6a（RFC 5054 的算法，SHA-256，3072 位的群）----------
const N = BigInt(`0x${SRP_N_HEX}`);
const N_BYTES = SRP_N_HEX.length / 2;
const pad = (x: bigint) => Buffer.from(x.toString(16).padStart(N_BYTES * 2, '0'), 'hex');
const big = (b: Buffer) => BigInt(`0x${b.toString('hex') || '0'}`);
const K_MULT = big(sha256(pad(N), pad(SRP_G)));
const mod = (x: bigint) => ((x % N) + N) % N;
function modPow(base: bigint, exp: bigint): bigint {
  let r = 1n;
  let b = mod(base);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % N;
    b = (b * b) % N;
    e >>= 1n;
  }
  return r;
}
const srpX = (salt: Buffer, code: string) => big(sha256(salt, sha256(`invite:${code}`)));
const proof1 = (A: bigint, B: bigint, key: Buffer) => sha256(pad(A), pad(B), key);
const proof2 = (A: bigint, m1: Buffer, key: Buffer) => sha256(pad(A), m1, key);

// Hub 这边：只留盐和验证值就够了
export function srpVerifier(code: string): { salt: string; verifier: string } {
  const salt = randomBytes(16);
  return { salt: salt.toString('hex'), verifier: modPow(SRP_G, srpX(salt, code)).toString(16) };
}

export class SrpServer {
  private readonly b = big(randomBytes(32));
  private readonly v: bigint;
  readonly B: string;
  constructor(verifier: string) {
    this.v = BigInt(`0x${verifier}`);
    this.B = mod(K_MULT * this.v + modPow(SRP_G, this.b)).toString(16);
  }
  // 核对对方的证明。对了才给出自己的证明和密钥；错了返回 null（说明对方不知道邀请码）
  verify(Ahex: string, m1hex: string): { M2: string; key: Buffer } | null {
    if (!/^[0-9a-f]{1,800}$/i.test(Ahex) || !/^[0-9a-f]{64}$/i.test(m1hex)) return null;
    const A = BigInt(`0x${Ahex}`);
    if (A % N === 0n) return null;
    const B = BigInt(`0x${this.B}`);
    const u = big(sha256(pad(A), pad(B)));
    const key = sha256(pad(modPow(A * modPow(this.v, u), this.b)));
    const m1 = proof1(A, B, key);
    if (!timingSafeEqual(m1, Buffer.from(m1hex, 'hex'))) return null;
    return { M2: proof2(A, m1, key).toString('hex'), key };
  }
}

export class SrpClient {
  private readonly a = big(randomBytes(32));
  readonly A = modPow(SRP_G, this.a).toString(16);
  constructor(private readonly code: string) {}
  // 收到 Hub 的盐和 B 之后算出密钥和自己的证明；check 用来核对 Hub 的证明（它也得知道邀请码）
  finish(saltHex: string, Bhex: string): { M1: string; key: Buffer; check(m2hex: string): boolean } {
    if (!/^[0-9a-f]{1,64}$/i.test(saltHex) || !/^[0-9a-f]{1,800}$/i.test(Bhex)) throw new Error('主机发来的握手内容不对');
    const A = BigInt(`0x${this.A}`);
    const B = BigInt(`0x${Bhex}`);
    const u = big(sha256(pad(A), pad(B)));
    if (B % N === 0n || u === 0n) throw new Error('主机发来的握手内容不对');
    const x = srpX(Buffer.from(saltHex, 'hex'), this.code);
    const key = sha256(pad(modPow(B - K_MULT * modPow(SRP_G, x), this.a + u * x)));
    const m1 = proof1(A, B, key);
    return {
      M1: m1.toString('hex'), key,
      check: (m2hex) => /^[0-9a-f]{64}$/i.test(m2hex) && timingSafeEqual(proof2(A, m1, key), Buffer.from(m2hex, 'hex')),
    };
  }
}

// ---------- 加密信道 ----------
// 每个方向一把密钥、一个从 0 往上数的计数器。帧 = 8 字节计数器 + 密文 + 16 字节校验。
// 计数器必须正好是下一个：被改过、重放、漏掉、调换顺序的帧都会在这里被拒绝
export interface Channel { seal(plain: string): Buffer; open(frame: Buffer): string }

function channel(sendKey: Buffer, recvKey: Buffer): Channel {
  let sent = 0n;
  let received = 0n;
  const iv = (n: bigint) => {
    const b = Buffer.alloc(12);
    b.writeBigUInt64BE(n, 4);
    return b;
  };
  return {
    seal(plain) {
      const n = sent++;
      const c = createCipheriv('aes-256-gcm', sendKey, iv(n));
      const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return Buffer.concat([iv(n).subarray(4), body, c.getAuthTag()]);
    },
    open(frame) {
      if (frame.length < 24) throw new Error('收到的数据不完整');
      const n = frame.readBigUInt64BE(0);
      if (n !== received) throw new Error('收到的数据顺序不对');
      const d = createDecipheriv('aes-256-gcm', recvKey, iv(n));
      d.setAuthTag(frame.subarray(frame.length - 16));
      const plain = Buffer.concat([d.update(frame.subarray(8, frame.length - 16)), d.final()]).toString('utf8');
      received++;
      return plain;
    },
  };
}
function channelFrom(secret: Buffer, salt: Buffer, info: string, role: 'client' | 'server'): Channel {
  const okm = Buffer.from(hkdfSync('sha256', secret, salt, info, 64));
  const c2s = okm.subarray(0, 32);
  const s2c = okm.subarray(32);
  return role === 'client' ? channel(c2s, s2c) : channel(s2c, c2s);
}

// 配对时用：SRP 算出的密钥导出信道
export const joinChannel = (srpKey: Buffer, A: string, B: string, role: 'client' | 'server'): Channel => channelFrom(srpKey, sha256(`${A}|${B}`), 'amotask-join-v1', role);

// 平时连接用：一次性的 X25519 密钥
export interface Ephemeral { publicKey: string; secret(peer: string): Buffer }
export function newEphemeral(): Ephemeral {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  return {
    publicKey: String(publicKey.export({ format: 'jwk' }).x),
    secret: (peer) => diffieHellman({ privateKey, publicKey: createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: peer }, format: 'jwk' }) }),
  };
}
export const newNonce = (): string => b64(randomBytes(16));

// 握手的内容：两边签名和导出密钥时都用它，所以任何一项被改了都对不上
export interface LinkTranscript { deviceId: string; clientEph: string; clientNonce: string; hubEph: string; hubNonce: string }
const transcriptBytes = (t: LinkTranscript) => Buffer.from(JSON.stringify(['amotask-link-v1', t.deviceId, t.clientEph, t.clientNonce, t.hubEph, t.hubNonce]));
export const signTranscript = (privateKey: string, who: 'hub' | 'device', t: LinkTranscript): string => signWith(privateKey, Buffer.concat([Buffer.from(`amotask-link-v1|${who}|`), transcriptBytes(t)]));
export const verifyTranscript = (publicKey: string, who: 'hub' | 'device', t: LinkTranscript, signature: string): boolean => verifyWith(publicKey, Buffer.concat([Buffer.from(`amotask-link-v1|${who}|`), transcriptBytes(t)]), signature);
export const linkChannel = (shared: Buffer, t: LinkTranscript, role: 'client' | 'server'): Channel => channelFrom(shared, sha256(transcriptBytes(t)), 'amotask-link-v1', role);
