import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { outputDecoder, spawnShell } from './process';

// 命令输出的解码：Windows 上 cmd 自己按系统代码页输出，node、git 输出 UTF-8，两种混着来

const decodeAll = (chunks: Buffer[]): string => {
  const d = outputDecoder();
  return chunks.map((c) => d.write(c)).join('') + d.end();
};

test('UTF-8 字符被切在两块之间也能拼回来', () => {
  const bytes = Buffer.from('你好\n世界\n', 'utf8');
  expect(decodeAll([bytes.subarray(0, 2), bytes.subarray(2, 8), bytes.subarray(8)])).toBe('你好\n世界\n');
});

test('不带换行的半行是合法 UTF-8 就先显示', () => {
  const d = outputDecoder();
  expect(d.write(Buffer.from('Password: ', 'utf8'))).toBe('Password: ');
  expect(d.end()).toBe('');
});

const runOutput = (command: string, cwd: string): Promise<string> =>
  new Promise((resolve) => {
    const child = spawnShell(command, { cwd });
    const d = outputDecoder();
    let text = '';
    child.stdout?.on('data', (c: Buffer) => (text += d.write(c)));
    child.on('close', () => resolve(text + d.end()));
  });

// 只在简体中文代码页（936）的 Windows 上有意义：cmd 的 echo 是 GBK，node 是 UTF-8，同一次输出里两种都要对。
// 英文 Windows（比如 CI）的 cmd 根本输出不了中文，跳过。
const chinesePage = process.platform === 'win32' && /\b936\s*$/.test(execFileSync('cmd.exe', ['/d', '/c', 'chcp'], { windowsHide: true }).toString('latin1').trim());
test.skipIf(!chinesePage)('cmd 和 node 的中文输出都不乱码', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amotask-decode-'));
  try {
    writeFileSync(join(dir, 'say.js'), "console.log('中文')\n");
    const out = await runOutput('echo 你好& node say.js', dir);
    expect(out.replace(/\r/g, '')).toBe('你好\n中文\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
