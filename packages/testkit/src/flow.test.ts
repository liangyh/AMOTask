import { afterEach, beforeEach, expect, test } from 'vitest';
import type { TaskStatus } from '@amotask/protocol';
import { createTestHost, type TestHost } from './index';

// M0 的完成标准：不开界面，只用命令就能把整条流程跑通。
// 这里走的是真的 Host 和真的本机接口，只有 agent 是假的。

let t: TestHost;
beforeEach(async () => {
  t = await createTestHost();
});
afterEach(async () => {
  await t.stop();
});

const statusesOf = (taskId: string): TaskStatus[] =>
  t.events.flatMap((e) => (e.type === 'task.statusChanged' && (e.payload as { taskId: string }).taskId === taskId ? [(e.payload as { to: TaskStatus }).to] : []));

test('建任务 → agent 干活 → 请求批准 → 批准 → 待审阅', async () => {
  const created = await t.client.command('task.create', { need: '给登录请求加重试。补上单元测试。' });
  expect(created.ok).toBe(true);
  if (!created.ok) return;
  const taskId = created.data.taskId;

  // 标题取需求的第一句
  expect((await t.client.query('task.get', { taskId })).data?.title).toBe('给登录请求加重试');

  const ask = await t.waitFor('approval.requested', (e) => e.payload.taskId === taskId);
  expect((await t.client.query('task.get', { taskId })).data?.status).toBe('needs_input');

  const answered = await t.client.command('approval.respond', { sessionId: ask.payload.sessionId, itemId: ask.payload.itemId, decision: 'approve' });
  expect(answered).toEqual({ ok: true, data: {} });

  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
  expect(statusesOf(taskId)).toEqual(['queued', 'preparing', 'running', 'needs_input', 'running', 'in_review']);

  // 会话内容：需求、agent 的话、工具调用、已批准的审批都在
  const [session] = (await t.client.query('session.byTask', { taskId })).data;
  const items = (await t.client.query('session.items', { sessionId: session!.id })).data;
  expect(items[0]).toMatchObject({ kind: 'user', text: '给登录请求加重试。补上单元测试。' });
  expect(items.filter((i) => i.kind === 'tool').every((i) => i.kind === 'tool' && i.state === 'ok')).toBe(true);
  expect(items.find((i) => i.kind === 'approval')).toMatchObject({ state: 'approved', command: 'npm test -- auth' });
  expect(items.at(-1)).toMatchObject({ kind: 'agent', done: true });
  expect(items.map((i) => i.seq)).toEqual(items.map((_, n) => n + 1));
});

test('审批先答为准：重复同一个答案成功，换一个答案报冲突', async () => {
  const created = await t.client.command('task.create', { need: '改个文案' });
  if (!created.ok) throw new Error(created.message);
  const ask = await t.waitFor('approval.requested');
  const answer = { sessionId: ask.payload.sessionId, itemId: ask.payload.itemId };

  expect((await t.client.command('approval.respond', { ...answer, decision: 'deny' })).ok).toBe(true);
  expect((await t.client.command('approval.respond', { ...answer, decision: 'deny' })).ok).toBe(true);
  expect(await t.client.command('approval.respond', { ...answer, decision: 'approve' })).toMatchObject({ ok: false, code: 'answer_conflict' });
});

test('审阅时追加要求，任务回到进行中，做完再回到待审阅', async () => {
  const created = await t.client.command('task.create', { need: '改个文案' });
  if (!created.ok) throw new Error(created.message);
  const taskId = created.data.taskId;
  const ask = await t.waitFor('approval.requested');
  await t.client.command('approval.respond', { sessionId: ask.payload.sessionId, itemId: ask.payload.itemId, decision: 'approve' });
  const first = await t.waitFor('task.statusChanged', (e) => e.payload.to === 'in_review');

  await t.client.command('session.send', { sessionId: ask.payload.sessionId, text: '按钮文字再短一点' });
  await t.waitFor('task.statusChanged', (e) => e.payload.to === 'in_review' && e.seq > first.seq);
  expect(statusesOf(taskId).slice(-3)).toEqual(['in_review', 'running', 'in_review']);
});

test('同一条命令重复送达只执行一次', async () => {
  const a = await t.client.command('task.create', { need: '只建一次', autoStart: false }, 'cmd_same');
  const b = await t.client.command('task.create', { need: '只建一次', autoStart: false }, 'cmd_same');
  expect(b).toEqual(a);
  expect((await t.client.query('task.list', {})).data).toHaveLength(1);
});

test('非法的状态流转和不合法的 payload 会被拒绝', async () => {
  const created = await t.client.command('task.create', { need: '不自动开始', autoStart: false });
  if (!created.ok) throw new Error(created.message);
  expect(await t.client.command('task.move', { taskId: created.data.taskId, status: 'done' })).toMatchObject({ ok: false, code: 'invalid_transition' });
  expect(await t.client.command('task.create', { need: '' })).toMatchObject({ ok: false, code: 'invalid_payload' });
});

test('不带令牌的请求被拒绝', async () => {
  const res = await fetch(`${t.host.url}/api/query`, { method: 'POST', body: JSON.stringify({ type: 'task.list' }) });
  expect(res.status).toBe(401);
});

test('Host 重启：等批准的会话标成中断，任务变成失败，数据还在', async () => {
  const created = await t.client.command('task.create', { need: '重启前的任务' });
  if (!created.ok) throw new Error(created.message);
  const taskId = created.data.taskId;
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'needs_input');

  await t.restart();

  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'failed');
  const task = (await t.client.query('task.get', { taskId })).data;
  expect(task).toMatchObject({ status: 'failed', need: '重启前的任务' });
  expect((await t.client.query('session.byTask', { taskId })).data[0]).toMatchObject({ status: 'failed' });
});
