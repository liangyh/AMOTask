import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { findDesktopClaude, findDesktopCodex, findWindowsDesktopClaude, findWindowsDesktopCodex, parseClaudeAuthStatus, runInTerminal, shellPath } from '@amotask/agent-adapters';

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
  // Windows 上 2.1.346 用 claude.ai 账号登录后给的是 oauth_token，也是订阅
  expect(parseClaudeAuthStatus('{\r\n  "loggedIn": true,\r\n  "authMethod": "oauth_token",\r\n  "apiProvider": "firstParty"\r\n}\r\n')).toBe('subscription');
  // 老版本没有这个命令：报错、没有 JSON
  expect(parseClaudeAuthStatus('')).toBeUndefined();
  expect(parseClaudeAuthStatus("error: unknown command 'auth'")).toBeUndefined();
  expect(parseClaudeAuthStatus('{"something": 1}')).toBeUndefined();
});

// ---- Windows ----
// 照这两个桌面版在 Windows 上的目录结构摆文件。路径都从传进去的环境变量拼，在 mac 上也能跑

test('Windows 上 Claude 桌面版自带的 Claude Code：在 Claude-Data 的包目录里挑最新的、校验过的，早先的 %APPDATA%\\Claude 也看', () => {
  const env = { LOCALAPPDATA: join(root, 'Local'), APPDATA: join(root, 'Roaming') };
  expect(findWindowsDesktopClaude(env)).toBeNull();
  expect(findWindowsDesktopClaude({})).toBeNull();

  const at = (base: string, version: string, hash: string, verified = true) => {
    const dir = join(base, version, hash);
    touch(join(dir, 'claude.exe'));
    if (verified) touch(join(dir, '.verified'));
    return join(dir, 'claude.exe');
  };
  const msix = join(env.LOCALAPPDATA, 'Claude-Data', 'claude_pzs8sxrjxfjjc', 'claude-code');
  const old = join(env.APPDATA, 'Claude', 'claude-code');

  const legacy = at(old, '2.1.200', 'aaa');
  expect(findWindowsDesktopClaude(env)).toBe(legacy);

  at(msix, '2.1.9', 'bbb');
  const newest = at(msix, '2.1.325', 'ccc');
  at(msix, '2.1.400', 'ddd', false); // 还没下载校验完
  mkdirSync(join(msix, '2.1.500', 'eee'), { recursive: true }); // 目录在，程序还没放进去
  expect(findWindowsDesktopClaude(env)).toBe(newest);
});

test('Windows 上 Codex 桌面版自带的 Codex：%LOCALAPPDATA%\\OpenAI\\Codex\\bin 下取最近更新的那份', () => {
  const env = { LOCALAPPDATA: join(root, 'Local') };
  expect(findWindowsDesktopCodex(env)).toBeNull();
  expect(findWindowsDesktopCodex({})).toBeNull();

  const bin = join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
  const older = join(bin, 'f00d', 'codex.exe');
  const newer = join(bin, '0abc', 'codex.exe');
  touch(older);
  touch(newer);
  mkdirSync(join(bin, 'beef'), { recursive: true }); // 空目录跳过
  utimesSync(older, new Date('2026-12-01'), new Date('2026-12-01'));
  utimesSync(newer, new Date('2026-12-10'), new Date('2026-12-10'));
  expect(findWindowsDesktopCodex(env)).toBe(newer);
});

test('没登录时给的命令：mac 上路径有空格才加单引号；Windows 上按 PowerShell 写，并写明在 PowerShell 里运行', () => {
  expect(shellPath('/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', 'darwin')).toBe('/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex');
  expect(shellPath('/Users/a/Library/Application Support/Claude/claude', 'darwin')).toBe(`'/Users/a/Library/Application Support/Claude/claude'`);
  expect(shellPath(`/tmp/it's/claude`, 'darwin')).toBe(`'/tmp/it'\\''s/claude'`);
  // PowerShell：加了引号的路径前面要有 & 才会被当成命令；单引号里的单引号写两遍
  expect(shellPath('C:\\Users\\a\\AppData\\Local\\Claude-Data\\claude.exe', 'win32')).toBe(`& 'C:\\Users\\a\\AppData\\Local\\Claude-Data\\claude.exe'`);
  expect(shellPath(`C:\\Users\\O'Brien\\codex.exe`, 'win32')).toBe(`& 'C:\\Users\\O''Brien\\codex.exe'`);

  expect(runInTerminal('/Users/a/Library/Application Support/Claude/claude', 'auth login', 'darwin')).toBe(`在终端里运行 '/Users/a/Library/Application Support/Claude/claude' auth login`);
  expect(runInTerminal('C:\\x\\codex.exe', 'login', 'win32')).toBe(`在 PowerShell 里运行 & 'C:\\x\\codex.exe' login`);
});
