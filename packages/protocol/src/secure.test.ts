import { expect, test } from 'vitest';
import { normalizeHubAddress, normalizeRemote } from './link';
import { linkChannel, newEphemeral, newIdentity, newNonce, pairingCode, signTranscript, verifyTranscript, type LinkTranscript } from './secure';

// 核对码和加密信道。两头都是自己的代码，所以这里测的是「该对上的对得上，不该对上的对不上」。

test('核对码：两边用同样的两把公钥算出同一个 6 位数；换了任何一把就不一样', () => {
  const hub = newIdentity();
  const device = newIdentity();
  const code = pairingCode(hub.publicKey, device.publicKey);
  expect(code).toMatch(/^\d{6}$/);
  expect(pairingCode(hub.publicKey, device.publicKey)).toBe(code);
  // 有人冒充主机或者冒充申请的设备，两边看到的就对不上（6 位数碰巧一样的可能是百万分之一，这里多试几把）
  const others = Array.from({ length: 5 }, () => newIdentity().publicKey);
  expect(others.some((k) => pairingCode(k, device.publicKey) !== code)).toBe(true);
  expect(others.some((k) => pairingCode(hub.publicKey, k) !== code)).toBe(true);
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
