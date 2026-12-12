// 桌面壳的构建：主进程、preload、Host 各打成一个文件，再把界面的构建产物拷进来。
// 打完以后 dist/ 是自足的，安装包里不需要 node_modules。
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const here = import.meta.dirname;
const root = join(here, '..', '..');
const dist = join(here, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const common = { bundle: true, platform: 'node', target: 'node22', external: ['electron'], sourcemap: true, logLevel: 'warning' };
await build({ ...common, entryPoints: [join(here, 'src/main.ts')], outfile: join(dist, 'main.mjs'), format: 'esm' });
// 沙箱里的 preload 只能是 CommonJS
await build({ ...common, entryPoints: [join(here, 'src/preload.ts')], outfile: join(dist, 'preload.cjs'), format: 'cjs' });

execFileSync(process.execPath, [join(root, 'scripts/build-node.mjs'), 'host', join(dist, 'host.mjs')], { stdio: 'inherit' });

const ui = join(root, 'packages/ui/dist');
if (!existsSync(join(ui, 'index.html'))) {
  console.error('还没有界面的构建产物，先运行 npm run build:ui');
  process.exit(1);
}
cpSync(ui, join(dist, 'ui'), { recursive: true });
console.log(`桌面壳已构建到 ${dist}`);
