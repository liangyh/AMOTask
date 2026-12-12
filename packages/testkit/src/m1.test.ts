import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { EventQueue, createFakeAdapter, type AgentAdapter, type AgentEvent } from '@amotask/agent-adapters';
import { createTestHost, type TestHost } from './index';

// M1 加进来的东西：项目、提问、要求项目目录的 agent。agent 用假的或按剧本走的，不调用模型。

let t: TestHost;
afterEach(async () => {
  await t.stop();
});

// 按给定剧本吐事件的 agent；needsProject 用来模拟 Claude Code 这类必须在项目目录里干活的
function scripted(script: (push: (e: AgentEvent) => void, waitApproval: () => Promise<void>) => Promise<void>, needsProject = false): AgentAdapter & { cwds: (string | undefined)[]; prompts: string[] } {
  const cwds: (string | undefined)[] = [];
  const prompts: string[] = [];
  return {
    id: 'scripted',
    label: '剧本 agent',
    capabilities: { needsProject, questions: false, resume: false, steer: false },
    cwds,
    prompts,
    probe: async () => ({ installed: true }),
    async start(opts) {
      cwds.push(opts.cwd);
      prompts.push(opts.prompt);
      const q = new EventQueue<AgentEvent>();
      let approved: () => void = () => {};
      void script((e) => q.push(e), () => new Promise<void>((r) => (approved = r)));
      return {
        events: q,
        send: async () => {},
        respond: async () => approved(),
        answer: async () => {},
        interrupt: async () => {},
        dispose: async () => q.end(),
      };
    },
  };
}

test('agent 提问 → 任务等你处理 → 回答后继续 → 请求批准 → 待审阅', async () => {
  t = await createTestHost();
  const created = await t.client.command('task.create', { need: '给登录加重试。有不确定的地方先提问。' });
  if (!created.ok) throw new Error(created.message);
  const taskId = created.data.taskId;

  const asked = await t.waitFor('question.asked', (e) => e.payload.taskId === taskId);
  expect((await t.client.query('task.get', { taskId })).data?.status).toBe('needs_input');
  expect((await t.client.query('session.byTask', { taskId })).data[0]?.status).toBe('waiting_answer');

  const answer = { sessionId: asked.payload.sessionId, itemId: asked.payload.itemId };
  expect(await t.client.command('question.answer', { ...answer, answers: [{ id: 'retry429', values: ['也重试'] }] })).toEqual({ ok: true, data: {} });
  // 同一个提问不能答两次
  expect(await t.client.command('question.answer', { ...answer, answers: null })).toMatchObject({ ok: false, code: 'answer_conflict' });

  const approval = await t.waitFor('approval.requested', (e) => e.payload.taskId === taskId);
  await t.client.command('approval.respond', { sessionId: approval.payload.sessionId, itemId: approval.payload.itemId, decision: 'approve' });
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');

  const items = (await t.client.query('session.items', { sessionId: asked.payload.sessionId })).data;
  expect(items.find((i) => i.kind === 'question')).toMatchObject({ state: 'answered', answers: [{ id: 'retry429', values: ['也重试'] }] });
  expect(items.some((i) => i.kind === 'agent' && i.text.includes('也重试'))).toBe(true);
});

test('提问可以不回答，agent 被告知后继续', async () => {
  t = await createTestHost();
  const created = await t.client.command('task.create', { need: '先提问再干活' });
  if (!created.ok) throw new Error(created.message);
  const asked = await t.waitFor('question.asked');
  await t.client.command('question.answer', { sessionId: asked.payload.sessionId, itemId: asked.payload.itemId, answers: null });
  await t.waitFor('approval.requested');
  const items = (await t.client.query('session.items', { sessionId: asked.payload.sessionId })).data;
  expect(items.find((i) => i.kind === 'question')).toMatchObject({ state: 'dismissed' });
});

test('项目：同一个目录只登记一次，不存在的目录被拒绝', async () => {
  t = await createTestHost();
  const dir = mkdtempSync(join(tmpdir(), 'amotask-proj-'));
  try {
    const a = await t.client.command('project.add', { path: dir });
    const b = await t.client.command('project.add', { path: `${dir}/` });
    expect(a.ok && b.ok && a.data.projectId === b.data.projectId).toBe(true);
    const list = (await t.client.query('project.list', {})).data;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ isGit: false });
    expect(await t.client.command('project.add', { path: join(dir, '没有这个目录') })).toMatchObject({ ok: false, code: 'not_a_directory' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('任务的项目目录会作为工作目录交给 agent', async () => {
  const agent = scripted(async (push) => push({ type: 'turn', outcome: 'done' }), true);
  t = await createTestHost({ adapters: [agent] });
  const dir = mkdtempSync(join(tmpdir(), 'amotask-proj-'));
  try {
    const p = await t.client.command('project.add', { path: dir });
    if (!p.ok) throw new Error(p.message);
    const project = (await t.client.query('project.get', { projectId: p.data.projectId })).data!;
    await t.client.command('task.create', { need: '在项目里干活', projectId: project.id, workspaceMode: 'in_place' });
    await t.waitFor('task.statusChanged', (e) => e.payload.to === 'in_review');
    expect(agent.cwds).toEqual([project.path]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('需要项目目录的 agent，没选项目时任务直接失败并说明原因', async () => {
  t = await createTestHost({ adapters: [scripted(async () => {}, true)] });
  const created = await t.client.command('task.create', { need: '没选项目' });
  if (!created.ok) throw new Error(created.message);
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === created.data.taskId && e.payload.to === 'failed');
  // session.start 在建会话之前就被拒绝了，所以没有会话
  expect((await t.client.query('session.byTask', { taskId: created.data.taskId })).data).toHaveLength(0);
});

test('同一个工具调用的「调用」和「审批」用同一个编号时，不会互相覆盖', async () => {
  // Claude Code 就是这样：工具调用和它的审批请求带的是同一个 id
  const agent = scripted(async (push, waitApproval) => {
    push({ type: 'tool', ref: 'x', verb: '写入', target: 'a.txt', state: 'running' });
    push({ type: 'approval', ref: 'x', title: '想写入', command: 'a.txt', tool: 'Write' });
    await waitApproval();
    push({ type: 'tool', ref: 'x', verb: '写入', target: 'a.txt', state: 'ok' });
    push({ type: 'turn', outcome: 'done' });
  });
  t = await createTestHost({ adapters: [agent] });
  await t.client.command('task.create', { need: '写个文件' });
  const ask = await t.waitFor('approval.requested');
  await t.client.command('approval.respond', { sessionId: ask.payload.sessionId, itemId: ask.payload.itemId, decision: 'approve' });
  await t.waitFor('session.turnCompleted');
  const items = (await t.client.query('session.items', { sessionId: ask.payload.sessionId })).data;
  expect(items.map((i) => (i.kind === 'tool' || i.kind === 'approval' ? `${i.kind}:${i.state}` : i.kind))).toEqual(['user', 'tool:ok', 'approval:approved']);
});

test('中断：等待中的审批标成已取消，任务交回给人审阅', async () => {
  t = await createTestHost({ adapters: [createFakeAdapter({ delayMs: 0 })] });
  const created = await t.client.command('task.create', { need: '会被中断' });
  if (!created.ok) throw new Error(created.message);
  const ask = await t.waitFor('approval.requested');
  expect((await t.client.command('session.interrupt', { sessionId: ask.payload.sessionId })).ok).toBe(true);
  await t.waitFor('session.turnCompleted', (e) => e.payload.outcome === 'interrupted');
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === created.data.taskId && e.payload.to === 'in_review');
  const items = (await t.client.query('session.items', { sessionId: ask.payload.sessionId })).data;
  expect(items.find((i) => i.kind === 'approval')).toMatchObject({ state: 'cancelled' });
  expect(await t.client.command('approval.respond', { sessionId: ask.payload.sessionId, itemId: ask.payload.itemId, decision: 'approve' })).toMatchObject({ ok: false, code: 'answer_conflict' });
});

test('只给标题建任务：停在待办，不发给 agent；发起人发出第一条需求时才开始', async () => {
  const agent = scripted(async (push) => push({ type: 'turn', outcome: 'done' }));
  t = await createTestHost({ adapters: [agent] });
  const created = await t.client.command('task.create', { title: '登录加重试' });
  if (!created.ok) throw new Error(created.message);
  const taskId = created.data.taskId;

  // 建完之后：有标题、没有需求、还在待办，agent 没被启动，也没有会话
  expect((await t.client.query('task.get', { taskId })).data).toMatchObject({ title: '登录加重试', need: '', status: 'backlog' });
  expect(agent.prompts).toEqual([]);
  expect((await t.client.query('session.byTask', { taskId })).data).toHaveLength(0);

  // 发起人在任务里写下具体需求
  expect(await t.client.command('run.start', { taskId, prompt: '登录接口偶发 502，加三次重试，补单元测试。' })).toEqual({ ok: true, data: {} });
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
  expect(agent.prompts).toEqual(['登录接口偶发 502，加三次重试，补单元测试。']);
  const task = (await t.client.query('task.get', { taskId })).data!;
  expect(task).toMatchObject({ title: '登录加重试', need: '登录接口偶发 502，加三次重试，补单元测试。' });
  const session = (await t.client.query('session.byTask', { taskId })).data[0]!;
  const items = (await t.client.query('session.items', { sessionId: session.id })).data;
  expect(items[0]).toMatchObject({ kind: 'user', text: '登录接口偶发 502，加三次重试，补单元测试。' });

  // 已经开始过的任务不能再「开始」一次
  expect(await t.client.command('run.start', { taskId, prompt: '再来一次' })).toMatchObject({ ok: false, code: 'already_started' });
  expect(agent.prompts).toHaveLength(1);
});

test('标题和需求都没给：建不了任务', async () => {
  t = await createTestHost({ adapters: [scripted(async () => {})] });
  expect(await t.client.command('task.create', {})).toMatchObject({ ok: false, code: 'invalid_payload' });
  expect(await t.client.command('task.create', { title: '   ' })).toMatchObject({ ok: false, code: 'invalid_payload' });
});

test('开始任务时 agent 起不来：任务标为失败，命令带回原因', async () => {
  // 需要项目目录的 agent，任务却没选项目
  t = await createTestHost({ adapters: [scripted(async () => {}, true)] });
  const created = await t.client.command('task.create', { title: '没选项目' });
  if (!created.ok) throw new Error(created.message);
  const r = await t.client.command('run.start', { taskId: created.data.taskId, prompt: '干活' });
  expect(r).toMatchObject({ ok: false, code: 'start_failed' });
  expect(!r.ok && r.message).toContain('项目');
  expect((await t.client.query('task.get', { taskId: created.data.taskId })).data?.status).toBe('failed');
});
