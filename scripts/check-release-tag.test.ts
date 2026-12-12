import { expect, test } from 'vitest';
// @ts-expect-error 这是个没有类型声明的 .mjs 脚本
import { parseTag, readVersions } from './check-release-tag.mjs';

test('只认 v 开头的语义化版本号 tag', () => {
  expect(parseTag('v0.1.0')).toEqual({ version: '0.1.0', prerelease: false });
  expect(parseTag('v1.2.3-beta.1')).toEqual({ version: '1.2.3-beta.1', prerelease: true });
  for (const bad of ['0.1.0', 'v1.2', 'v01.2.3', 'v1.2.3.4', 'release-1', 'v1.2.3-', '']) {
    expect(parseTag(bad)).toBeNull();
  }
});

test('根目录和桌面应用的版本号一致', () => {
  const versions = readVersions().map((v: { version: string }) => v.version);
  expect(new Set(versions).size).toBe(1);
});
