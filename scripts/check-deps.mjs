// 依赖规则检查，见 docs/architecture.md §5.4「依赖规则」。
// 规则写在下面这张表里；改架构时先改表，再改代码。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

// 每个包允许依赖哪些工作区包
export const ALLOWED = {
  protocol: [],
  kernel: ['protocol'],
  'agent-adapters': ['protocol'],
  modules: ['protocol', 'kernel', 'agent-adapters'],
  transports: ['protocol', 'kernel'],
  hub: ['protocol', 'kernel'], // 组织服务：不依赖功能模块，所以既能内嵌在 Host 里，也能单独运行
  host: ['protocol', 'kernel', 'agent-adapters', 'modules', 'transports', 'hub'],
  ui: ['protocol'],
  cli: ['protocol'],
  desktop: ['protocol'],
  testkit: ['protocol', 'kernel', 'agent-adapters', 'modules', 'transports', 'hub', 'host'],
};

// 仅测试文件可以用的公开入口，不给测试 Host 增加运行时依赖。
const TEST_IMPORTS = { testkit: ['@amotask/ui/workbench'] };

// 这些地方的代码要能在浏览器里跑，不能用 node: 模块
const BROWSER_SAFE = [
  { dir: 'packages/ui/src', except: [] },
  { dir: 'packages/protocol/src', except: ['node.ts', 'secure.ts', 'secure.test.ts'] },
];

const walk = (dir) =>
  !existsSync(dir)
    ? []
    : readdirSync(dir).flatMap((f) => {
        const p = join(dir, f);
        if (f === 'node_modules' || f === 'dist') return [];
        return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx|mts)$/.test(f) ? [p] : [];
      });

const importsOf = (file) =>
  [...readFileSync(file, 'utf8').matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)].map((m) => m[1]);

export function check(root = join(import.meta.dirname, '..')) {
  const problems = [];
  const packages = [
    ...readdirSync(join(root, 'packages')).map((n) => ({ name: n, dir: join(root, 'packages', n) })),
    ...readdirSync(join(root, 'apps')).map((n) => ({ name: n, dir: join(root, 'apps', n) })),
  ].filter((p) => existsSync(join(p.dir, 'package.json')));

  for (const { name, dir } of packages) {
    const allowed = ALLOWED[name];
    if (!allowed) {
      problems.push(`${name}：依赖规则表里没有这个包，先在 scripts/check-deps.mjs 的 ALLOWED 里登记`);
      continue;
    }
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const declared = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })
      .filter((d) => d.startsWith('@amotask/'))
      .map((d) => d.slice('@amotask/'.length));
    const tests = TEST_IMPORTS[name] ?? [];
    for (const d of declared) {
      const testOnly = !pkg.dependencies?.[`@amotask/${d}`] && tests.some((spec) => spec.startsWith(`@amotask/${d}/`));
      if (!allowed.includes(d) && !testOnly) problems.push(`${name} 的 package.json 依赖了 ${d}，规则不允许`);
    }

    for (const file of walk(join(dir, 'src'))) {
      for (const spec of importsOf(file)) {
        if (spec.startsWith('.')) {
          const target = resolve(dirname(file), spec);
          if (packages.some((p) => p.dir !== dir && (target === p.dir || target.startsWith(p.dir + sep)))) {
            problems.push(`${relative(root, file)} 引用了 ${spec}，跨包引用请使用 @amotask/ 公开入口`);
          }
        }
        if (file.endsWith('.test.ts') && tests.includes(spec)) continue;
        const m = /^@amotask\/([^/]+)/.exec(spec);
        if (m && m[1] !== name && !allowed.includes(m[1])) {
          problems.push(`${relative(root, file)} 引用了 ${spec}，${name} 不允许依赖 ${m[1]}`);
        }
      }
    }
  }

  // 功能模块之间不直接互相引用：要协作就发命令或订阅事件
  const modulesSrc = join(root, 'packages/modules/src');
  for (const file of walk(modulesSrc)) {
    const own = relative(modulesSrc, file).split(/[\\/]/)[0];
    for (const spec of importsOf(file)) {
      const m = /^\.\.\/([^/]+)/.exec(spec);
      if (m && m[1] !== own && file !== join(modulesSrc, 'index.ts')) {
        problems.push(`${relative(root, file)} 引用了另一个模块 ${m[1]}，模块之间只能通过命令和事件协作`);
      }
    }
  }

  for (const { dir, except } of BROWSER_SAFE) {
    for (const file of walk(join(root, dir))) {
      if (except.some((e) => file.endsWith(e))) continue;
      for (const spec of importsOf(file)) {
        if (spec.startsWith('node:') || spec === '@amotask/protocol/node') {
          problems.push(`${relative(root, file)} 引用了 ${spec}，这里的代码要能在浏览器里运行`);
        }
      }
    }
  }
  return problems;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('check-deps.mjs')) {
  const problems = check();
  if (problems.length) {
    console.error(`依赖规则有 ${problems.length} 处违反：`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('依赖规则检查通过');
}
