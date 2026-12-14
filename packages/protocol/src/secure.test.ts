import { expect, test } from 'vitest';
import { normalizeHubAddress, normalizeRemote } from './link';
import { SrpClient, SrpServer, formatCode, joinChannel, linkChannel, newEphemeral, newIdentity, newInviteCode, newNonce, normalizeCode, signTranscript, srpVerifier, verifyTranscript, type LinkTranscript } from './secure';

// 配对和加密信道。两头都是自己的代码，所以这里测的是「该对上的对得上，不该对上的对不上」。

const pair = (hubCode: string, typed: string) => {
  const { salt, verifier } = srpVerifier(hubCode);
  const server = new SrpServer(verifier);
  const client = new SrpClient(normalizeCode(typed));
  const c = client.finish(salt, server.B);
  return { client, server, c, s: server.verify(client.A, c.M1) };
};

test('邀请码对了：两边算出同一个密钥，互相的证明都能通过', () => {
  const code = newInviteCode('K');
  expect(code).toMatch(/^K[A-Z2-9]{7}$/);
  // 人输入时带横线、小写都行
  const { c, s, client, server } = pair(code, formatCode(code).toLowerCase());
  expect(s).not.toBeNull();
  expect(s!.key.equals(c.key)).toBe(true);
  expect(c.check(s!.M2)).toBe(true);

  const a = joinChannel(c.key, client.A, server.B, 'client');
  const b = joinChannel(s!.key, client.A, server.B, 'server');
  expect(b.open(a.seal('加入请求'))).toBe('加入请求');
  expect(a.open(b.seal('欢迎'))).toBe('欢迎');
});

test('邀请码错了：Hub 不认，也不给出自己的证明', () => {
  const { c, s } = pair('KAAAAAAA', 'KAAAAAAB');
  expect(s).toBeNull();
  expect(c.check('0'.repeat(64))).toBe(false);
});

test('不合规矩的握手内容被拒绝', () => {
  const { verifier, salt } = srpVerifier('KAAAAAAA');
  const server = new SrpServer(verifier);
  expect(server.verify('0', '0'.repeat(64))).toBeNull(); // A 是 0
  expect(server.verify('zz', 'zz')).toBeNull();
  expect(() => new SrpClient('KAAAAAAA').finish(salt, '0')).toThrow();
});

test('平时的连接：签名对得上才算数；帧被改过、重放、换了顺序都打不开', () => {
  const hub = newIdentity();
  const device = newIdentity();
  const ce = newEphemeral();
  const he = newEphemeral();
  const t: LinkTranscript = { deviceId: 'dev_1', clientEph: ce.publicKey, clientNonce: newNonce(), hubEph: he.publicKey, hubNonce: newNonce() };

  expect(verifyTranscript(hub.publicKey, 'hub', t, signTranscript(hub.privateKey, 'hub', t))).toBe(true);
  // 别人的签名、另一头的签名、内容被换过的都不行
  expect(verifyTranscript(hub.publicKey, 'hub', t, signTranscript(device.privateKey, 'hub', t))).toBe(false);
  expect(verifyTranscript(hub.publicKey, 'device', t, signTranscript(hub.privateKey, 'hub', t))).toBe(false);
  expect(verifyTranscript(hub.publicKey, 'hub', { ...t, deviceId: 'dev_2' }, signTranscript(hub.privateKey, 'hub', t))).toBe(false);

  const c = linkChannel(ce.secret(he.publicKey), t, 'client');
  const s = linkChannel(he.secret(ce.publicKey), t, 'server');
  const f1 = c.seal('第一条');
  const f2 = c.seal('第二条');
  expect(() => s.open(f2)).toThrow(); // 顺序不对
  expect(s.open(f1)).toBe('第一条');
  expect(() => s.open(f1)).toThrow(); // 重放
  const bad = Buffer.from(f2);
  bad[10] = bad[10]! ^ 1;
  expect(() => s.open(bad)).toThrow(); // 被改过
  expect(s.open(f2)).toBe('第二条');
  // 握手内容不一样，密钥就不一样
  const other = linkChannel(he.secret(ce.publicKey), { ...t, hubNonce: newNonce() }, 'server');
  expect(() => other.open(linkChannel(ce.secret(he.publicKey), t, 'client').seal('x'))).toThrow();
});

test('主机地址和仓库地址的规范化', () => {
  expect(normalizeHubAddress('192.168.1.20')).toBe('192.168.1.20:47610');
  expect(normalizeHubAddress(' ws://192.168.1.20:5000/hub/link ')).toBe('192.168.1.20:5000');
  expect(normalizeHubAddress('mac-mini.local')).toBe('mac-mini.local:47610');
  expect(normalizeRemote('git@github.com:acme/web-app.git')).toBe('github.com/acme/web-app');
  expect(normalizeRemote('https://user@GitHub.com/acme/web-app/')).toBe('github.com/acme/web-app');
  expect(normalizeRemote('ssh://git@git.example.com:2222/team/api.git')).toBe('git.example.com/team/api');
  expect(normalizeRemote('/tmp/local/repo')).toBeNull();
});
