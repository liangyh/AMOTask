import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
// @ts-expect-error 这是个没有类型声明的 .mjs 脚本
import { check } from './check-deps.mjs';

test('包之间的依赖符合架构规则', () => {
  expect(check()).toEqual([]);
});

test('工作台测试只能从公开入口读界面逻辑，不能用跨包相对路径绕过规则', () => {
  const root = mkdtempSync(join(tmpdir(), 'amo-deps-'));
  try {
    mkdirSync(join(root, 'apps'));
    for (const name of ['ui', 'testkit']) {
      const dir = join(root, 'packages', name);
      mkdirSync(join(dir, 'src'), { recursive: true });
      writeFileSync(join(dir, 'package.json'), name === 'ui' ? '{}' : '{"devDependencies":{"@amotask/ui":"*"}}');
    }
    const src = join(root, 'packages/testkit/src');
    writeFileSync(join(src, 'board.test.ts'), "import '@amotask/ui/workbench';");
    expect(check(root)).toEqual([]);
    writeFileSync(join(src, 'board.test.ts'), "import('../../ui/src/workbench'); import '@amotask/ui/TaskPage';");
    writeFileSync(join(src, 'index.ts'), "import '@amotask/ui/workbench';");
    expect(check(root)).toHaveLength(3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
