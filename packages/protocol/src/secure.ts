import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, sign, verify } from 'node:crypto';

// 设备和 Hub 之间的配对与加密，见 docs/architecture.md §5.7、§5.8。只在 Node 里用（从 @amotask/protocol/node 引）。
// 三件事：
// 1. 身份：每台设备、每个 Hub 一对 Ed25519 密钥。
// 2. 申请加入：新设备还不认识主机，第一次连上时记下主机亮出的公钥（之后每次连接都核对它）；
//    两边各显示一个由双方公钥算出的核对码，批准的人可以和申请的人对一下。申请要等所有者或管理员批准才算数。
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

// ---------- 核对码 ----------
// 申请加入时两边都显示的 6 位数字：由主机的公钥和申请设备的公钥算出来。
// 批准的人和申请的人对一下，一样就说明中间没有别的设备冒充其中一方
export function pairingCode(hubKey: string, deviceKey: string): string {
  const n = sha256('amotask-pair-v1|', unb64(hubKey), unb64(deviceKey)).readUInt32BE(0) % 1_000_000;
  return String(n).padStart(6, '0');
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
