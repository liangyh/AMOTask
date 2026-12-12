// 检查发布 tag 是否合规：格式为 v<语义化版本>，且和 package.json 里的版本号一致。
// 用法：node scripts/check-release-tag.mjs v0.1.0
import { readFileSync, appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// 版本号必须一致的文件：根目录和桌面应用（安装包的版本号取自后者）
export const VERSION_FILES = ['package.json', 'apps/desktop/package.json'];

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export function parseTag(tag) {
  if (!tag?.startsWith('v')) return null;
  const version = tag.slice(1);
  const m = SEMVER.exec(version);
  if (!m) return null;
  return { version, prerelease: m[4] !== undefined };
}

export function readVersions(dir = root) {
  return VERSION_FILES.map((file) => ({
    file,
    version: JSON.parse(readFileSync(join(dir, file), 'utf8')).version,
  }));
}

function main() {
  const tag = process.argv[2];
  const parsed = parseTag(tag);
  if (!parsed) {
    console.error(`tag「${tag ?? ''}」不是版本号格式，应为 v<主>.<次>.<修订>，如 v0.1.0 或 v1.0.0-beta.1`);
    process.exit(1);
  }

  const mismatched = readVersions().filter((v) => v.version !== parsed.version);
  if (mismatched.length > 0) {
    console.error(`tag ${tag} 和 package.json 里的版本号不一致：`);
    for (const v of mismatched) console.error(`  ${v.file}: ${v.version}`);
    console.error(`先运行 npm run release:version -- ${parsed.version}，提交后再打 tag。`);
    process.exit(1);
  }

  console.log(`版本号检查通过：${parsed.version}${parsed.prerelease ? '（预发布）' : ''}`);
  // 在 GitHub Actions 里把结果交给后续步骤
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `version=${parsed.version}\nprerelease=${parsed.prerelease}\n`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
