// 把一个 Node 入口（host 或 cli）连同它依赖的工作区包打成单个文件。
// 用法：node scripts/build-node.mjs host|cli [输出文件]
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const root = join(import.meta.dirname, '..');
const name = process.argv[2];
if (name !== 'host' && name !== 'cli') {
  console.error('用法：node scripts/build-node.mjs host|cli [输出文件]');
  process.exit(1);
}
const outfile = process.argv[3] ?? join(root, 'packages', name, 'dist', 'bin.mjs');
mkdirSync(dirname(outfile), { recursive: true });

await build({
  entryPoints: [join(root, 'packages', name, 'src', 'bin.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: true,
  // ws 等 CommonJS 依赖打进 ESM 后要用到 require
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
console.log(`已生成 ${outfile}`);
