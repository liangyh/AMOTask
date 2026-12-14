import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { compareVersions, findDesktopClaude, findDesktopCodex, findWindowsDesktopClaude, findWindowsDesktopCodex, isThirdPartyClaude, parseClaudeAuthStatus, runInTerminal, shellPath } from '@amotask/agent-adapters';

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

test('走 API 网关（第三方推理）的 Claude 桌面版：数据在 Claude-3p 里，自带的 Claude Code 也要找得到', () => {
  const at = (base: string, version: string) => {
    touch(join(base, version, 'h1', 'claude.exe'));
    touch(join(base, version, 'h1', '.verified'));
    return join(base, version, 'h1', 'claude.exe');
  };
  // Windows：%LOCALAPPDATA%\\Claude-3p\\claude-code
  const env = { LOCALAPPDATA: join(root, 'Local'), APPDATA: join(root, 'Roaming') };
  const direct = at(join(env.LOCALAPPDATA, 'Claude-3p', 'claude-code'), '2.1.300');
  expect(findWindowsDesktopClaude(env)).toBe(direct);
  expect(isThirdPartyClaude(direct)).toBe(true);
  // MSIX 装的被系统挪进包自己的目录；早先的版本在 %APPDATA%\\Claude-3p
  const packaged = at(join(env.LOCALAPPDATA, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Local', 'Claude-3p', 'claude-code'), '2.1.310');
  expect(findWindowsDesktopClaude(env)).toBe(packaged);
  const roaming = at(join(env.APPDATA, 'Claude-3p', 'claude-code'), '2.1.320');
  expect(findWindowsDesktopClaude(env)).toBe(roaming);
  // 别的应用的包目录不看
  at(join(env.LOCALAPPDATA, 'Packages', 'Other_abc', 'LocalCache', 'Local', 'Claude-3p', 'claude-code'), '9.9.9');
  expect(findWindowsDesktopClaude(env)).toBe(roaming);
  // 用账号登录的桌面版带的那份不算第三方推理的
  expect(isThirdPartyClaude(join(env.LOCALAPPDATA, 'Claude-Data', 'claude_pzs8sxrjxfjjc', 'claude-code', '2.1.325', 'h', 'claude.exe'))).toBe(false);

  // macOS：~/Library/Application Support/Claude-3p/claude-code
  const dir = join(root, 'Library', 'Application Support', 'Claude-3p', 'claude-code', '2.1.300', 'h1');
  touch(join(dir, 'claude.app', 'Contents', 'MacOS', 'claude'));
  touch(join(dir, '.verified'));
  expect(findDesktopClaude(root)).toBe(join(dir, 'claude.app', 'Contents', 'MacOS', 'claude'));
  expect(isThirdPartyClaude(findDesktopClaude(root)!)).toBe(true);
});

test('Windows 上 Codex 桌面版自带的 Codex：%LOCALAPPDATA%\\OpenAI\\Codex\\bin 下挑版本号最新的那份，不看修改时间', () => {
  const env = { LOCALAPPDATA: join(root, 'Local') };
  // 版本号由替身给（真的会跑 codex.exe --version）：按文件所在的目录名查
  const table: Record<string, string | null> = {};
  const versionOf = (exe: string) => table[basename(dirname(exe))] ?? null;
  expect(findWindowsDesktopCodex(env, versionOf)).toBeNull();
  expect(findWindowsDesktopCodex({}, versionOf)).toBeNull();

  const bin = join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
  const at = (hash: string, version: string | null, mtime: string) => {
    const exe = join(bin, hash, 'codex.exe');
    touch(exe);
    utimesSync(exe, new Date(mtime), new Date(mtime));
    table[hash] = version;
    return exe;
  };
  mkdirSync(join(bin, 'beef'), { recursive: true }); // 空目录跳过

  // 版本新的那份修改时间反而更早（拷贝时保留了打包时间、或者桌面版降级过）：照样按版本挑
  const newer = at('0abc', '0.167.0', '2026-12-01');
  at('f00d', '0.166.2', '2026-12-10');
  expect(findWindowsDesktopCodex(env, versionOf)).toBe(newer);

  // 预发布版排在同号的正式版前面
  at('a1a1', '0.167.0-alpha.3.2', '2026-12-12');
  expect(findWindowsDesktopCodex(env, versionOf)).toBe(newer);

  // 问不出版本的排在后面；全都问不出时按修改时间
  at('dead', null, '2026-12-13');
  expect(findWindowsDesktopCodex(env, versionOf)).toBe(newer);
  for (const k of Object.keys(table)) table[k] = null;
  expect(findWindowsDesktopCodex(env, versionOf)).toBe(join(bin, 'dead', 'codex.exe'));
});

test('比较版本号：数字逐段比，正式版比同号的预发布版新，预发布后缀逐段比', () => {
  expect(compareVersions('2.1.345', '2.1.40')).toBeGreaterThan(0);
  expect(compareVersions('2.1', '2.1.0')).toBe(0);
  expect(compareVersions('0.167.0', '0.167.0-alpha.3.2')).toBeGreaterThan(0);
  expect(compareVersions('0.167.0-alpha.3.2', '0.166.9')).toBeGreaterThan(0);
  expect(compareVersions('0.167.0-alpha.10', '0.167.0-alpha.9')).toBeGreaterThan(0);
  expect(compareVersions('0.167.0-beta.1', '0.167.0-alpha.9')).toBeGreaterThan(0);
  expect(compareVersions('0.167.0-alpha.3.2', '0.167.0-alpha.3')).toBeGreaterThan(0);
  expect(compareVersions('0.167.0-alpha', '0.167.0-1')).toBeGreaterThan(0); // 数字段比字母段旧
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
