// 改版本号：同时改根目录和桌面应用的 package.json，并同步 package-lock.json。
// 用法：npm run release:version -- 0.1.0
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseTag, VERSION_FILES } from './check-release-tag.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const input = (process.argv[2] ?? '').replace(/^v/, '');
const parsed = parseTag(`v${input}`);
if (!parsed) {
  console.error(`「${process.argv[2] ?? ''}」不是版本号格式，应为 <主>.<次>.<修订>，如 0.1.0 或 1.0.0-beta.1`);
  process.exit(1);
}

for (const file of VERSION_FILES) {
  const path = join(root, file);
  const pkg = JSON.parse(readFileSync(path, 'utf8'));
  console.log(`${file}: ${pkg.version} → ${parsed.version}`);
  pkg.version = parsed.version;
  writeFileSync(path, JSON.stringify(pkg, null, 2) + '\n');
}

// 只更新锁文件，不改 node_modules
execSync('npm install --package-lock-only --ignore-scripts', { cwd: root, stdio: 'inherit' });

const tag = `v${parsed.version}`;
console.log(`
版本号已改为 ${parsed.version}。接下来：
  git commit -am "chore: 发布 ${tag}"
  git tag ${tag}
  git push origin main ${tag}
推送 tag 后 GitHub Actions 会自动打包并发布到 Releases。`);
