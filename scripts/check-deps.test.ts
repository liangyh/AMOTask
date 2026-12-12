import { expect, test } from 'vitest';
// @ts-expect-error 这是个没有类型声明的 .mjs 脚本
import { check } from './check-deps.mjs';

test('包之间的依赖符合架构规则', () => {
  expect(check()).toEqual([]);
});
