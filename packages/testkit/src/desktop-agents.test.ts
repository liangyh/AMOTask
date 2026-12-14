import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { findDesktopClaude, findDesktopCodex, parseClaudeAuthStatus } from '@amotask/agent-adapters';

// 只装了桌面版的电脑：Claude 桌面版和 ChatGPT 桌面版里各自带着完整的命令行程序。
// 照它们在 macOS 上的目录结构，在临时目录里摆一份空文件，看适配器能不能找到对的那个。
// 只是找文件，不运行，所以在别的系统上也能跑。

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'amotask-desktop-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const touch = (file: string, content = '') => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};

// Claude 桌面版的一份 Claude Code：claude-code/<版本>/<哈希>/claude.app/Contents/MacOS/claude
const claudeAt = (version: string, hash: string, verified = true) => {
  const dir = join(root, 'Library', 'Application Support', 'Claude', 'claude-code', version, hash);
  const exe = join(dir, 'claude.app', 'Contents', 'MacOS', 'claude');
  touch(exe);
  if (verified) touch(join(dir, '.verified'));
  return exe;
};

test('Claude 桌面版自带的 Claude Code：有好几个版本时挑最新的，版本号按数字比', () => {
  expect(findDesktopClaude(root)).toBeNull();
  claudeAt('2.1.9', 'aaa');
  const newest = claudeAt('2.1.345', 'bbb');
  claudeAt('2.1.40', 'ccc');
  expect(findDesktopClaude(root)).toBe(newest);
});

test('Claude 桌面版：没下载校验完的（没有 .verified）不用，除非只有它', () => {
  const done = claudeAt('2.1.300', 'aaa');
  claudeAt('2.1.400', 'bbb', false);
  expect(findDesktopClaude(root)).toBe(done);

  rmSync(join(root, 'Library'), { recursive: true });
  const only = claudeAt('2.1.400', 'bbb', false);
  expect(findDesktopClaude(root)).toBe(only);
});

test('Claude 桌面版：版本目录里没有程序（比如正在更新）就跳过', () => {
  const ok = claudeAt('2.1.300', 'aaa');
  mkdirSync(join(root, 'Library', 'Application Support', 'Claude', 'claude-code', '2.1.400', 'bbb'), { recursive: true });
  expect(findDesktopClaude(root)).toBe(ok);
});

test('ChatGPT 桌面版自带的 Codex：按包里 codex-package.json 写的入口找，没有清单时按现在的结构找', () => {
  const apps = join(root, 'Applications');
  const userApps = join(root, 'home', 'Applications');
  expect(findDesktopCodex([apps, userApps])).toBeNull();

  // 装在用户自己的「应用程序」里，没有清单
  const pkg2 = join(userApps, 'ChatGPT.app', 'Contents', 'Resources', 'codex-cli');
  touch(join(pkg2, 'bin', 'codex'), '#!/bin/sh\n');
  expect(findDesktopCodex([apps, userApps])).toBe(join(pkg2, 'bin', 'codex'));

  // 系统的「应用程序」里也有一份，清单换了入口：先找系统的，按清单走
  const pkg = join(apps, 'ChatGPT.app', 'Contents', 'Resources', 'codex-cli');
  touch(join(pkg, 'codex-package.json'), JSON.stringify({ layoutVersion: 1, entrypoint: 'CodexCLI.app/Contents/MacOS/codex' }));
  touch(join(pkg, 'CodexCLI.app', 'Contents', 'MacOS', 'codex'));
  expect(findDesktopCodex([apps, userApps])).toBe(join(pkg, 'CodexCLI.app', 'Contents', 'MacOS', 'codex'));

  // 清单坏了或入口不存在：不认这一份
  touch(join(pkg, 'codex-package.json'), '{');
  expect(findDesktopCodex([apps, userApps])).toBe(join(pkg2, 'bin', 'codex'));
});

test('读 claude auth status 的输出：订阅、API key、没登录；看不懂的交给调用方退回去看配置', () => {
  // 本机 Claude Code 2.1.345 实际给出的格式（去掉了无关字段）
  expect(parseClaudeAuthStatus('{\n  "loggedIn": true,\n  "authMethod": "claude.ai",\n  "apiProvider": "firstParty"\n}\n')).toBe('subscription');
  expect(parseClaudeAuthStatus('{"loggedIn": false, "authMethod": "none"}')).toBe('none');
  expect(parseClaudeAuthStatus('{"loggedIn": true, "authMethod": "api_key"}')).toBe('apiKey');
  // 老版本没有这个命令：报错、没有 JSON
  expect(parseClaudeAuthStatus('')).toBeUndefined();
  expect(parseClaudeAuthStatus("error: unknown command 'auth'")).toBeUndefined();
  expect(parseClaudeAuthStatus('{"something": 1}')).toBeUndefined();
});
