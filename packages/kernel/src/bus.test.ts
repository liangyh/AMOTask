import { afterEach, beforeEach, expect, test } from 'vitest';
import type { CommandEnvelope } from '@amotask/protocol';
import { CommandError } from './bus';
import { createKernel, type KernelHandle } from './kernel';

// 只测总线本身：用一个内存数据库，自己注册一个处理函数

let k: KernelHandle;
let calls = 0;
const cmd = (over: Partial<CommandEnvelope> = {}): CommandEnvelope => ({
  id: `c${Math.random()}`, type: 'task.create', payload: { need: '做点事' }, actor: { kind: 'member', id: 'local' }, origin: 'app', ...over,
});

beforeEach(async () => {
  calls = 0;
  k = await createKernel({ dataDir: ':memory:', modules: [] });
  k.commands.register('task.create', 'test', (p) => {
    calls++;
    if (p.need === '拒绝我') throw new CommandError('nope', '就是不行');
    return { taskId: `t${calls}` };
  });
});
afterEach(() => k.close());

test('正常的命令交给处理函数，返回它的结果', async () => {
  expect(await k.commands.dispatch(cmd())).toEqual({ ok: true, data: { taskId: 't1' } });
});

test('信封、命令类型、payload 不对都在进处理函数之前被拒绝', async () => {
  expect(await k.commands.dispatch({ type: 'task.create' })).toMatchObject({ ok: false, code: 'invalid_envelope' });
  expect(await k.commands.dispatch(cmd({ type: 'task.fly' }))).toMatchObject({ ok: false, code: 'unknown_command' });
  expect(await k.commands.dispatch(cmd({ payload: { need: 3 } }))).toMatchObject({ ok: false, code: 'invalid_payload' });
  expect(await k.commands.dispatch(cmd({ type: 'task.move', payload: { taskId: 'x', status: 'done' } }))).toMatchObject({ ok: false, code: 'no_handler' });
  expect(calls).toBe(0);
});

test('入口决定能发哪些命令：agent 的工具（mcp）建不了任务', async () => {
  expect(await k.commands.dispatch(cmd({ origin: 'mcp' }))).toMatchObject({ ok: false, code: 'not_permitted' });
  expect(await k.commands.dispatch(cmd({ origin: 'hub' }))).toMatchObject({ ok: true });
  expect(await k.commands.dispatch(cmd({ origin: 'hub', type: 'task.move', payload: { taskId: 'x', status: 'done' } }))).toMatchObject({ ok: false, code: 'not_permitted' });
});

test('同一个 id 重复送达：返回第一次的结果，处理函数只跑一次', async () => {
  const first = await k.commands.dispatch(cmd({ id: 'same' }));
  const again = await k.commands.dispatch(cmd({ id: 'same', payload: { need: '内容变了也不重跑' } }));
  expect(again).toEqual(first);
  expect(calls).toBe(1);
});

test('处理函数拒绝时，code 和 message 原样返回，并且同样记入去重', async () => {
  const r = await k.commands.dispatch(cmd({ id: 'rej', payload: { need: '拒绝我' } }));
  expect(r).toEqual({ ok: false, code: 'nope', message: '就是不行' });
  expect(await k.commands.dispatch(cmd({ id: 'rej', payload: { need: '拒绝我' } }))).toEqual(r);
  expect(calls).toBe(1);
});

test('事件按序号追加，可以从任意序号之后补齐；不合 schema 的事件发不出去', () => {
  const task = { id: 't', title: 't', need: 'n', status: 'backlog' as const, agent: 'fake', projectId: null, workspaceMode: null, baseBranch: null, archived: false, number: 1, createdAt: 1, updatedAt: 1 };
  const a = k.events.append('task.created', { task, autoStart: false });
  const b = k.events.append('task.statusChanged', { taskId: 't', from: 'backlog', to: 'queued' });
  expect([a.seq, b.seq]).toEqual([1, 2]);
  expect(k.events.since(1).map((e) => e.type)).toEqual(['task.statusChanged']);
  expect(k.events.head()).toBe(2);
  // @ts-expect-error 故意传错
  expect(() => k.events.append('task.statusChanged', { taskId: 't', from: 'backlog', to: '飞了' })).toThrow();
});
