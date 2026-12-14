import { afterEach, expect, test } from 'vitest';
import { EventQueue, normalizeModels, type AgentAdapter, type AgentEvent } from '@amotask/agent-adapters';
import { createTestHost, type TestHost } from './index';

// 会话断开之后接着聊、审批里的「本次会话内总是允许」、干活途中插话。

let t: TestHost;
// 有的测试不起 Host（只测整理规则），收尾时没起就不停
afterEach(async () => {
  await (t as TestHost | undefined)?.stop();
  t = undefined as unknown as TestHost;
});

interface Start { prompt: string; cwd?: string; resume?: string }

// 记下每次启动和每次审批答复的 agent。behave 决定第 n 次启动后吐什么事件。
function recorder(resume: boolean, behave: (n: number, push: (e: AgentEvent) => void) => void, steer = false, onSend?: (text: string, push: (e: AgentEvent) => void) => void) {
  const starts: Start[] = [];
  const sends: string[] = [];
  const responds: { decision: string; note?: string; always?: boolean }[] = [];
  const adapter: AgentAdapter = {
    id: 'rec',
    label: '记录 agent',
    capabilities: { needsProject: false, questions: false, resume, steer },
    probe: async () => ({ installed: true }),
    async start(o) {
      starts.push({ prompt: o.prompt, cwd: o.cwd, resume: o.resume });
      const q = new EventQueue<AgentEvent>();
      q.push({ type: 'session', sessionRef: `ref-${starts.length}` });
      behave(starts.length, (e) => q.push(e));
      return {
        events: q,
        send: async (text) => {
          sends.push(text);
          onSend?.(text, (e) => q.push(e));
        },
        respond: async (_ref, decision, opts) => {
          responds.push({ decision, ...opts });
          q.push({ type: 'turn', outcome: 'done' });
        },
        answer: async () => {},
        interrupt: async () => {},
        dispose: async () => q.end(),
      };
    },
  };
  return Object.assign(adapter, { starts, responds, sends });
}

const done = (push: (e: AgentEvent) => void) => {
  push({ type: 'message', ref: 'm', text: '好了', done: true });
  push({ type: 'turn', outcome: 'done' });
};
const lastSeq = () => t.events.at(-1)?.seq ?? 0;

async function create(need: string) {
  const r = await t.client.command('task.create', { need });
  if (!r.ok) throw new Error(r.message);
  return r.data.taskId;
}
const sessionOf = async (taskId: string) => (await t.client.query('session.byTask', { taskId })).data;

test('Host 重启打断了正在跑的会话：再发一条消息就接上原来的对话，任务回到进行中', async () => {
  // 第一次启动停在审批上；重新接上之后直接做完
  const agent = recorder(true, (n, push) => (n === 1 ? push({ type: 'approval', ref: 'a', title: '想运行', command: 'npm test' }) : done(push)));
  t = await createTestHost({ adapters: [agent] });
  const taskId = await create('重启前的任务');
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'needs_input');

  await t.restart();
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'failed');
  const [before] = await sessionOf(taskId);
  expect(before).toMatchObject({ status: 'failed', agentRef: 'ref-1' });

  const mark = lastSeq();
  expect((await t.client.command('session.send', { sessionId: before!.id, text: '接着干' })).ok).toBe(true);
  await t.waitFor('task.statusChanged', (e) => e.seq > mark && e.payload.taskId === taskId && e.payload.to === 'in_review');

  // 用的是 agent 自己的会话编号来接上，还是同一个会话，没有另开一个
  expect(agent.starts).toEqual([{ prompt: '重启前的任务', cwd: undefined, resume: undefined }, { prompt: '接着干', cwd: undefined, resume: 'ref-1' }]);
  const sessions = await sessionOf(taskId);
  expect(sessions).toHaveLength(1);
  expect(sessions[0]).toMatchObject({ id: before!.id, status: 'idle' });
  const kinds = (await t.client.query('session.items', { sessionId: before!.id })).data.map((i) => i.kind);
  expect(kinds).toEqual(['user', 'approval', 'notice', 'user', 'agent']);
  // 失败 → 进行中 → 待审阅
  const moves = t.events.filter((e) => e.seq > mark && e.type === 'task.statusChanged').map((e) => (e.payload as { to: string }).to);
  expect(moves).toEqual(['running', 'in_review']);
});

test('待审阅的任务在 Host 重启之后也能接着聊', async () => {
  const agent = recorder(true, (_n, push) => done(push));
  t = await createTestHost({ adapters: [agent] });
  const taskId = await create('先做完一轮');
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');

  await t.restart();
  const [s] = await sessionOf(taskId);
  expect(s).toMatchObject({ status: 'idle' });
  const mark = lastSeq();
  expect((await t.client.command('session.send', { sessionId: s!.id, text: '再改一下' })).ok).toBe(true);
  await t.waitFor('task.statusChanged', (e) => e.seq > mark && e.payload.to === 'in_review');
  expect(agent.starts.at(-1)).toEqual({ prompt: '再改一下', cwd: undefined, resume: 'ref-1' });
});

test('agent 不支持接着聊：重新开始，并明说它不记得前面的内容', async () => {
  const agent = recorder(false, (_n, push) => done(push));
  t = await createTestHost({ adapters: [agent] });
  const taskId = await create('先做完一轮');
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
  await t.restart();

  const [s] = await sessionOf(taskId);
  const mark = lastSeq();
  expect((await t.client.command('session.send', { sessionId: s!.id, text: '再改一下' })).ok).toBe(true);
  await t.waitFor('task.statusChanged', (e) => e.seq > mark && e.payload.to === 'in_review');
  expect(agent.starts.at(-1)).toEqual({ prompt: '再改一下', cwd: undefined, resume: undefined });
  const notices = (await t.client.query('session.items', { sessionId: s!.id })).data.filter((i) => i.kind === 'notice');
  expect(notices.map((n) => n.kind === 'notice' && n.text).join()).toContain('不记得前面的内容');
});

test('任务收尾之后会话标为已结束，不能再发消息，重启之后也一样', async () => {
  const agent = recorder(true, (_n, push) => done(push));
  t = await createTestHost({ adapters: [agent] });
  const taskId = await create('做完就收尾');
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
  expect((await t.client.command('run.finish', { taskId, action: 'keep' })).ok).toBe(true);

  const [s] = await sessionOf(taskId);
  expect(s).toMatchObject({ status: 'closed' });
  expect(await t.client.command('session.send', { sessionId: s!.id, text: '还在吗' })).toMatchObject({ ok: false, code: 'session_closed' });
  await t.restart();
  expect(await t.client.command('session.send', { sessionId: s!.id, text: '还在吗' })).toMatchObject({ ok: false, code: 'session_closed' });
  expect(agent.starts).toHaveLength(1);
  expect((await t.client.query('task.get', { taskId })).data?.status).toBe('done');
});

test('审批选「本次会话内总是允许」：告诉 agent，并记在审批项上', async () => {
  const agent = recorder(true, (_n, push) => push({ type: 'approval', ref: 'a', title: '想运行', command: 'npm test', always: 'Bash(npm test:*)' }));
  t = await createTestHost({ adapters: [agent] });
  const taskId = await create('跑测试');
  const asked = await t.waitFor('approval.requested', (e) => e.payload.taskId === taskId);
  const { sessionId, itemId } = asked.payload;
  expect((await t.client.query('session.items', { sessionId })).data.find((i) => i.id === itemId)).toMatchObject({ always: 'Bash(npm test:*)', state: 'pending' });

  expect((await t.client.command('approval.respond', { sessionId, itemId, decision: 'approve', always: true })).ok).toBe(true);
  expect(agent.responds).toEqual([{ decision: 'approve', note: undefined, always: true }]);
  expect((await t.client.query('session.items', { sessionId })).data.find((i) => i.id === itemId)).toMatchObject({ state: 'approved', alwaysAllowed: true });
});

test('agent 没说会放行什么时，「总是允许」不生效，只当成普通的批准', async () => {
  const agent = recorder(true, (_n, push) => push({ type: 'approval', ref: 'a', title: '想运行', command: 'rm -rf build' }));
  t = await createTestHost({ adapters: [agent] });
  const taskId = await create('清理');
  const { sessionId, itemId } = (await t.waitFor('approval.requested', (e) => e.payload.taskId === taskId)).payload;
  expect((await t.client.command('approval.respond', { sessionId, itemId, decision: 'approve', always: true })).ok).toBe(true);
  expect(agent.responds).toEqual([{ decision: 'approve', note: undefined, always: false }]);
  const item = (await t.client.query('session.items', { sessionId })).data.find((i) => i.id === itemId);
  expect(item).toMatchObject({ state: 'approved' });
  expect(item && 'alwaysAllowed' in item).toBe(false);
});

test('agent 干活途中插话：支持的 agent 收得到，消息记进会话，任务还是进行中', async () => {
  // 启动后一直在干活，不结束
  const agent = recorder(true, (_n, push) => push({ type: 'tool', ref: 't', verb: '读取', target: 'a.ts', state: 'running' }), true);
  t = await createTestHost({ adapters: [agent] });
  const taskId = await create('长任务');
  await t.waitFor('session.itemAppended', (e) => e.payload.item.kind === 'tool');
  const [s] = await sessionOf(taskId);
  expect(s).toMatchObject({ status: 'running' });

  expect((await t.client.command('session.send', { sessionId: s!.id, text: '顺便把 b.ts 也改了' })).ok).toBe(true);
  expect(agent.sends).toEqual(['顺便把 b.ts 也改了']);
  expect(agent.starts).toHaveLength(1);
  const items = (await t.client.query('session.items', { sessionId: s!.id })).data;
  expect(items.at(-1)).toMatchObject({ kind: 'user', text: '顺便把 b.ts 也改了' });
  expect((await t.client.query('task.get', { taskId })).data?.status).toBe('running');
  expect((await t.client.query('agent.list', {})).data[0]).toMatchObject({ steer: true });
});

test('同一个 agent 进程上接着聊第二轮：这一轮结束后会话回到空闲，不会一直停在运行中', async () => {
  // 第一轮做完后 agent 进程还在（像 Claude Code、Codex 那样），第二条消息直接交给它
  const agent = recorder(false, (_n, push) => done(push), false, (_text, push) => done(push));
  t = await createTestHost({ adapters: [agent] });
  const taskId = await create('聊两轮');
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
  const [s] = await sessionOf(taskId);
  expect(s!.status).toBe('idle');

  const mark = lastSeq();
  expect((await t.client.command('session.send', { sessionId: s!.id, text: '再改一点' })).ok).toBe(true);
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review' && e.seq > mark);
  expect(agent.starts).toHaveLength(1);
  expect((await sessionOf(taskId))[0]!.status).toBe('idle');
  // 第三条消息也照常交给它，不会被当成「干活途中插话」拒掉（这个 agent 不支持插话）
  expect((await t.client.command('session.send', { sessionId: s!.id, text: '最后一点' })).ok).toBe(true);
});

test('不支持插话的 agent，干活途中发消息会被拒绝', async () => {
  const agent = recorder(true, (_n, push) => push({ type: 'tool', ref: 't', verb: '读取', target: 'a.ts', state: 'running' }));
  t = await createTestHost({ adapters: [agent] });
  const taskId = await create('长任务');
  await t.waitFor('session.itemAppended', (e) => e.payload.item.kind === 'tool');
  const [s] = await sessionOf(taskId);
  expect(await t.client.command('session.send', { sessionId: s!.id, text: '插一句' })).toMatchObject({ ok: false, code: 'cannot_steer' });
  expect(agent.sends).toEqual([]);
});

test('agent 在等审批时不能插话，要先处理审批', async () => {
  const agent = recorder(true, (_n, push) => push({ type: 'approval', ref: 'a', title: '想运行', command: 'npm test' }), true);
  t = await createTestHost({ adapters: [agent] });
  const taskId = await create('跑测试');
  await t.waitFor('approval.requested', (e) => e.payload.taskId === taskId);
  const [s] = await sessionOf(taskId);
  expect(await t.client.command('session.send', { sessionId: s!.id, text: '插一句' })).toMatchObject({ ok: false, code: 'waiting_for_you' });
  expect(agent.sends).toEqual([]);
  expect((await sessionOf(taskId))[0]).toMatchObject({ status: 'waiting_approval' });
});

test('放弃一个正在等审批的任务：agent 被停掉，审批标为已取消，之后 agent 再吐的事件不算数', async () => {
  let late: (e: AgentEvent) => void = () => {};
  const agent = recorder(true, (_n, push) => {
    late = push;
    push({ type: 'approval', ref: 'a', title: '想运行', command: 'npm test' });
  });
  t = await createTestHost({ adapters: [agent] });
  const taskId = await create('会被放弃');
  const { sessionId, itemId } = (await t.waitFor('approval.requested', (e) => e.payload.taskId === taskId)).payload;

  expect((await t.client.command('run.cancel', { taskId })).ok).toBe(true);
  expect((await t.client.query('task.get', { taskId })).data?.status).toBe('cancelled');
  expect((await sessionOf(taskId))[0]).toMatchObject({ status: 'closed' });
  expect((await t.client.query('session.items', { sessionId })).data.find((i) => i.id === itemId)).toMatchObject({ state: 'cancelled' });

  // 被停掉的 agent 就算还吐出一个「失败」，会话和任务的状态也不会被它改掉
  const before = (await t.client.query('session.items', { sessionId })).data.length;
  late({ type: 'turn', outcome: 'failed', error: '进程被杀了' });
  await new Promise((r) => setTimeout(r, 50));
  expect((await sessionOf(taskId))[0]).toMatchObject({ status: 'closed' });
  expect((await t.client.query('task.get', { taskId })).data?.status).toBe('cancelled');
  expect((await t.client.query('session.items', { sessionId })).data).toHaveLength(before);
});

test('放弃还在待办的任务；已取消的任务可以归档，归档后不在任务列表里', async () => {
  t = await createTestHost({ adapters: [recorder(true, () => {})] });
  const created = await t.client.command('task.create', { title: '只起了个标题' });
  if (!created.ok) throw new Error(created.message);
  const taskId = created.data.taskId;

  // 没结束的任务不能归档
  expect(await t.client.command('task.archive', { taskId })).toMatchObject({ ok: false, code: 'not_finished' });
  expect((await t.client.command('run.cancel', { taskId })).ok).toBe(true);
  expect((await t.client.query('task.get', { taskId })).data).toMatchObject({ status: 'cancelled', archived: false });

  expect((await t.client.command('task.archive', { taskId })).ok).toBe(true);
  expect((await t.client.query('task.list', {})).data).toEqual([]);
  expect((await t.client.query('task.list', { includeArchived: true })).data).toHaveLength(1);
  expect((await t.client.query('task.get', { taskId })).data).toMatchObject({ archived: true });
});

test('让 agent 起草提交信息：在会话里问它，这一轮结束时把它的回答作为草稿发出来', async () => {
  // 被问到时用代码块包着回答，草稿里应该去掉这层
  const agent = recorder(true, (_n, push) => done(push), false, (_text, push) => {
    push({ type: 'message', ref: 'draft', text: '```\n给登录加重试\n\n失败时最多重试 3 次。\n```', done: true });
    push({ type: 'turn', outcome: 'done' });
  });
  t = await createTestHost({ adapters: [agent] });
  const taskId = await create('登录加重试');
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');

  const mark = lastSeq();
  expect((await t.client.command('run.draftCommit', { taskId })).ok).toBe(true);
  const drafted = await t.waitFor('run.commitDrafted', (e) => e.payload.taskId === taskId);
  expect(drafted.payload.message).toBe('给登录加重试\n\n失败时最多重试 3 次。');
  expect(agent.sends[0]).toContain('提交信息');
  // 问的那句话留在对话里；任务先回到进行中，再回到待审阅
  await t.waitFor('task.statusChanged', (e) => e.seq > mark && e.payload.to === 'in_review');
  const [s] = await sessionOf(taskId);
  expect((await t.client.query('session.items', { sessionId: s!.id })).data.filter((i) => i.kind === 'user')).toHaveLength(2);
  // 草稿在 Host 那里也记了一份：界面刷新、Host 重启之后还能取回来
  expect((await t.client.query('run.draft', { taskId })).data?.message).toBe('给登录加重试\n\n失败时最多重试 3 次。');
  await t.restart();
  expect((await t.client.query('run.draft', { taskId })).data?.message).toBe('给登录加重试\n\n失败时最多重试 3 次。');
  expect((await t.client.query('run.draft', { taskId: 'task_没有' })).data).toBeNull();
});

test('还没到待审阅的任务不能起草提交信息', async () => {
  t = await createTestHost({ adapters: [recorder(true, (_n, push) => push({ type: 'tool', ref: 't', verb: '读取', target: 'a.ts', state: 'running' }))] });
  const taskId = await create('还在干活');
  await t.waitFor('session.itemAppended', (e) => e.payload.item.kind === 'tool');
  expect(await t.client.command('run.draftCommit', { taskId })).toMatchObject({ ok: false, code: 'not_in_review' });
});

test('归档的任务可以放回看板', async () => {
  t = await createTestHost({ adapters: [recorder(true, () => {})] });
  const created = await t.client.command('task.create', { title: '归档再放回' });
  if (!created.ok) throw new Error(created.message);
  const taskId = created.data.taskId;
  await t.client.command('run.cancel', { taskId });
  await t.client.command('task.archive', { taskId });
  expect((await t.client.query('task.list', {})).data).toEqual([]);
  expect((await t.client.command('task.unarchive', { taskId })).ok).toBe(true);
  expect((await t.client.query('task.list', {})).data).toMatchObject([{ id: taskId, archived: false, status: 'cancelled' }]);
  expect((await t.waitFor('task.unarchived')).payload.task).toMatchObject({ id: taskId, archived: false });
});

test('本机信息：数据目录、版本、有没有 git', async () => {
  t = await createTestHost({ adapters: [recorder(true, () => {})] });
  const info = (await t.client.query('device.info', {})).data;
  expect(info.dataDir).toBe(t.dataDir);
  expect(info.version).toMatch(/^\d+\.\d+\.\d+/);
  expect(info.git.installed).toBe(true);
  expect(info.git.version).toMatch(/^\d+\.\d+/);
  expect(info.platform).toBe(process.platform);
});

test('session.pending 列出所有还在等人的审批和提问，处理掉之后就不在了', async () => {
  const agent = recorder(true, (_n, push) => push({ type: 'approval', ref: 'a', title: '想运行', command: 'npm test' }));
  t = await createTestHost({ adapters: [agent] });
  const taskId = await create('跑测试');
  const { sessionId, itemId } = (await t.waitFor('approval.requested', (e) => e.payload.taskId === taskId)).payload;
  expect((await t.client.query('session.pending', {})).data).toMatchObject([{ taskId, sessionId, item: { id: itemId, kind: 'approval', command: 'npm test' } }]);
  await t.client.command('approval.respond', { sessionId, itemId, decision: 'approve' });
  expect((await t.client.query('session.pending', {})).data).toEqual([]);
});

test('切模型和权限：开始时带上的会交给 agent；中途换的当场生效，断开重连时也沿用', async () => {
  const set: string[] = [];
  const agent = recorder(true, (_n, push) => done(push));
  agent.capabilities.models = ['default', 'opus', 'sonnet'];
  agent.capabilities.permissionModes = [{ id: 'default', label: '每次询问' }, { id: 'acceptEdits', label: '自动允许改文件' }, { id: 'plan', label: '只做计划' }];
  const start = agent.start.bind(agent);
  agent.start = async (o) => {
    const s = await start(o);
    s.setModel = async (m) => void set.push(`model:${m}`);
    s.setPermissionMode = async (m) => void set.push(`mode:${m}`);
    return s;
  };
  const starts: unknown[] = [];
  const orig = agent.start;
  agent.start = async (o) => {
    starts.push({ model: o.model, permissionMode: o.permissionMode });
    return orig(o);
  };
  t = await createTestHost({ adapters: [agent] });
  expect((await t.client.query('agent.list', {})).data[0]).toMatchObject({ models: ['default', 'opus', 'sonnet'], permissionModes: [{ id: 'default', label: '每次询问', description: '' }, { id: 'acceptEdits', label: '自动允许改文件', description: '' }, { id: 'plan', label: '只做计划', description: '' }] });

  const created = await t.client.command('task.create', { title: '换模型' });
  if (!created.ok) throw new Error(created.message);
  const taskId = created.data.taskId;
  expect((await t.client.command('run.start', { taskId, prompt: '干活', model: 'opus', permissionMode: 'plan' })).ok).toBe(true);
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
  expect(starts[0]).toEqual({ model: 'opus', permissionMode: 'plan' });
  const [s] = await sessionOf(taskId);
  expect(s).toMatchObject({ model: 'opus', permissionMode: 'plan' });

  // 中途换：agent 当场收到；换回第一个就是用默认
  expect((await t.client.command('session.configure', { sessionId: s!.id, model: 'sonnet', permissionMode: 'default' })).ok).toBe(true);
  expect(set).toEqual(['model:sonnet', 'mode:null']);
  expect((await sessionOf(taskId))[0]).toMatchObject({ model: 'sonnet', permissionMode: null });
  // 不支持的拒绝
  expect(await t.client.command('session.configure', { sessionId: s!.id, permissionMode: 'bypassPermissions' })).toMatchObject({ ok: false, code: 'unsupported' });

  // 重启后接上：沿用会话上记的模型
  await t.restart();
  const mark = lastSeq();
  await t.client.command('session.send', { sessionId: s!.id, text: '接着干' });
  await t.waitFor('task.statusChanged', (e) => e.seq > mark && e.payload.to === 'in_review');
  expect(starts.at(-1)).toEqual({ model: 'sonnet', permissionMode: undefined });
});

test('思考强度：开始时带上的交给 agent，中途换的当场交给它，换回第一个就是用默认；断开重连时沿用', async () => {
  const set: (string | null)[] = [];
  const starts: (string | undefined)[] = [];
  const agent = recorder(true, (_n, push) => done(push));
  agent.capabilities.efforts = [{ id: 'default', label: '思考：默认' }, { id: 'low', label: '思考：低' }, { id: 'high', label: '思考：高' }];
  const start = agent.start.bind(agent);
  agent.start = async (o) => {
    starts.push(o.effort);
    const s = await start(o);
    s.setEffort = async (e) => void set.push(e);
    return s;
  };
  t = await createTestHost({ adapters: [agent] });
  expect((await t.client.query('agent.list', {})).data[0]!.efforts.map((e) => e.id)).toEqual(['default', 'low', 'high']);

  const created = await t.client.command('task.create', { title: '想深一点' });
  if (!created.ok) throw new Error(created.message);
  const taskId = created.data.taskId;
  expect((await t.client.command('run.start', { taskId, prompt: '干活', effort: 'high' })).ok).toBe(true);
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
  expect(starts).toEqual(['high']);
  const [s] = await sessionOf(taskId);
  expect(s).toMatchObject({ effort: 'high' });

  expect((await t.client.command('session.configure', { sessionId: s!.id, effort: 'low' })).ok).toBe(true);
  expect((await t.client.command('session.configure', { sessionId: s!.id, effort: 'default' })).ok).toBe(true);
  expect(set).toEqual(['low', null]);
  expect((await sessionOf(taskId))[0]).toMatchObject({ effort: null });
  expect(await t.client.command('session.configure', { sessionId: s!.id, effort: 'ultra' })).toMatchObject({ ok: false, code: 'unsupported' });

  await t.client.command('session.configure', { sessionId: s!.id, effort: 'low' });
  await t.restart();
  const mark = lastSeq();
  await t.client.command('session.send', { sessionId: s!.id, text: '接着干' });
  await t.waitFor('task.statusChanged', (e) => e.seq > mark && e.payload.to === 'in_review');
  expect(starts.at(-1)).toBe('low');
});

test('最近用过的仓库：汇总各个 agent 给的，去掉重复；没装的 agent 不算', async () => {
  const a = recorder(true, () => {});
  a.recentProjects = async () => ['/a/web', '/a/api'];
  const b = { ...recorder(true, () => {}), id: 'other', label: '另一个' };
  b.recentProjects = async () => ['/a/api', '/a/docs'];
  b.probe = async () => ({ installed: false });
  t = await createTestHost({ adapters: [a, b] });
  expect((await t.client.query('agent.recentProjects', {})).data).toEqual([
    { path: '/a/web', name: 'web', agent: '记录 agent' },
    { path: '/a/api', name: 'api', agent: '记录 agent' },
  ]);
});

test('附上图片：先上传拿编号，发消息时带上，agent 收到图片，会话里记下编号；命令记录里不留图片内容', async () => {
  const got: unknown[] = [];
  const agent = recorder(true, (_n, push) => done(push));
  agent.capabilities.images = true;
  const start = agent.start.bind(agent);
  agent.start = async (o) => {
    got.push(o.images);
    return start(o);
  };
  t = await createTestHost({ adapters: [agent] });
  const up = await t.client.command('attachment.add', { mediaType: 'image/png', data: 'iVBORw0KGgo=' });
  if (!up.ok) throw new Error(up.message);
  expect((await t.client.query('attachment.get', { id: up.data.id })).data).toEqual({ mediaType: 'image/png', data: 'iVBORw0KGgo=' });

  const created = await t.client.command('task.create', { title: '看图' });
  if (!created.ok) throw new Error(created.message);
  expect((await t.client.command('run.start', { taskId: created.data.taskId, prompt: '照着图改', attachments: [up.data.id] })).ok).toBe(true);
  await t.waitFor('task.statusChanged', (e) => e.payload.to === 'in_review');
  expect(got[0]).toEqual([{ mediaType: 'image/png', data: 'iVBORw0KGgo=' }]);
  const [s] = await sessionOf(created.data.taskId);
  expect((await t.client.query('session.items', { sessionId: s!.id })).data[0]).toMatchObject({ kind: 'user', attachments: [{ id: up.data.id, mediaType: 'image/png' }] });
  // 命令记录里只留了空的内容
  const row = t.host.kernel.db.prepare("SELECT payload FROM command_log WHERE type = 'attachment.add'").get() as { payload: string };
  expect(row.payload).toBe('{}');
  // 找不到的图片、不支持图片的 agent：都报错
  expect(await t.client.command('session.send', { sessionId: s!.id, text: 'x', attachments: ['att_nope'] })).toMatchObject({ ok: false, code: 'not_found' });
});

test('搜索会话内容：人和 agent 说过的话能找到，一个任务一条；agent 报上来的实际模型记在会话上', async () => {
  const agent = recorder(true, (_n, push) => {
    push({ type: 'session', sessionRef: 'ref-1', model: 'claude-opus-5-5' });
    push({ type: 'message', ref: 'm1', text: '已经把重试的间隔改成指数退避了', done: true });
    done(push);
  });
  t = await createTestHost({ adapters: [agent] });
  const created = await t.client.command('task.create', { title: '搜索' });
  if (!created.ok) throw new Error(created.message);
  expect((await t.client.command('run.start', { taskId: created.data.taskId, prompt: '登录接口偶发 502，加上重试' })).ok).toBe(true);
  await t.waitFor('task.statusChanged', (e) => e.payload.to === 'in_review');
  expect((await t.client.query('session.search', { text: '指数退避' })).data).toEqual([{ taskId: created.data.taskId, text: '已经把重试的间隔改成指数退避了' }]);
  expect((await t.client.query('session.search', { text: '502' })).data.map((h) => h.taskId)).toEqual([created.data.taskId]);
  expect((await t.client.query('session.search', { text: '没说过的话' })).data).toEqual([]);
  const [s] = await sessionOf(created.data.taskId);
  expect(s).toMatchObject({ agentRef: 'ref-1', activeModel: 'claude-opus-5-5' });
  expect((await t.client.query('device.info', {})).data.home).toBeTruthy();
});

test('模型列表：向 agent 实时要，Host 记住；开始和中途换模型都按这个列表认；要不到时用 agent 自带的备用列表', async () => {
  let asked = 0;
  let broken = false;
  const agent = recorder(true, (_n, push) => done(push));
  agent.capabilities.models = ['default', 'opus'];
  agent.listModels = async () => {
    asked++;
    if (broken) throw new Error('没登录');
    return [
      { id: 'default', label: 'Opus 5.5', isDefault: true },
      { id: 'claude-fable-5-2[1m]', label: 'Fable 5.2' },
      { id: 'claude-opus-4-8', label: 'Opus 4.8', main: false },
    ];
  };
  const models: (string | undefined)[] = [];
  const start = agent.start.bind(agent);
  agent.start = async (o) => {
    models.push(o.model);
    const sess = await start(o);
    sess.setModel = async () => {};
    return sess;
  };
  t = await createTestHost({ adapters: [agent] });
  const list = (await t.client.query('agent.models', { agent: 'rec' })).data;
  expect(list).toEqual([
    { id: 'default', label: 'Opus 5.5', description: '', isDefault: true, main: true },
    { id: 'claude-fable-5-2[1m]', label: 'Fable 5.2', description: '', isDefault: false, main: true },
    { id: 'claude-opus-4-8', label: 'Opus 4.8', description: '', isDefault: false, main: false },
  ]);
  await t.client.query('agent.models', { agent: 'rec' });
  expect(asked).toBe(1); // 记住了，不重复去问

  const created = await t.client.command('task.create', { title: '换模型' });
  if (!created.ok) throw new Error(created.message);
  expect((await t.client.command('run.start', { taskId: created.data.taskId, prompt: '干活', model: 'claude-fable-5-2[1m]' })).ok).toBe(true);
  await t.waitFor('task.statusChanged', (e) => e.payload.to === 'in_review');
  expect(models[0]).toBe('claude-fable-5-2[1m]');
  const [s] = await sessionOf(created.data.taskId);
  expect(s?.model).toBe('claude-fable-5-2[1m]');
  // 换成列表里的老版本可以；选回「默认」就不记；列表里没有的拒绝（备用列表里的 opus 也不算了）
  expect((await t.client.command('session.configure', { sessionId: s!.id, model: 'claude-opus-4-8' })).ok).toBe(true);
  expect((await t.client.command('session.configure', { sessionId: s!.id, model: 'default' })).ok).toBe(true);
  expect((await sessionOf(created.data.taskId))[0]?.model).toBeNull();
  expect(await t.client.command('session.configure', { sessionId: s!.id, model: 'opus' })).toMatchObject({ ok: false, code: 'unsupported' });

  // 要不到（比如没登录）：给备用列表，下次再要
  await t.restart();
  broken = true;
  expect((await t.client.query('agent.models', { agent: 'rec' })).data.map((m) => [m.id, m.isDefault])).toEqual([['default', true], ['opus', false]]);
  broken = false;
  expect((await t.client.query('agent.models', { agent: 'rec' })).data.map((m) => m.id)).toEqual(['default', 'claude-fable-5-2[1m]', 'claude-opus-4-8']);
});

test('整理 Claude Code 给的模型列表：默认写明指向哪个模型，同一个模型不重复，每个系列的最新版在前，老版本按系列排在后面', () => {
  // 本机 Claude Code 实际给的（2026-12-12）
  const rows = [
    { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks' },
    { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', description: 'Best for everyday, complex tasks' },
    { value: 'claude-fable-5-2[1m]', resolvedModel: 'claude-fable-5-2', displayName: 'Fable 5.2', description: 'Most capable for your hardest and longest-running tasks' },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', description: 'Efficient for routine tasks' },
    { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku 5.5', description: 'Fastest for quick answers' },
    { value: 'claude-fable-5-1', resolvedModel: 'claude-fable-5-1', displayName: 'Fable 5.1', description: '' },
    { value: 'claude-haiku-4-5-20251001', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5', description: '' },
    { value: 'claude-sonnet-5', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet 5', description: '' },
    { value: 'claude-opus-5', resolvedModel: 'claude-opus-5', displayName: 'Opus 5', description: '' },
    { value: 'claude-opus-4-8', resolvedModel: 'claude-opus-4-8', displayName: 'Opus 4.8', description: '' },
  ];
  const out = normalizeModels(rows);
  expect(out.filter((m) => m.main).map((m) => [m.id, m.label])).toEqual([
    ['default', 'Opus 5.5'],
    ['claude-fable-5-2[1m]', 'Fable 5.2'],
    ['sonnet', 'Sonnet 5.5'],
    ['haiku', 'Haiku 5.5'],
  ]);
  expect(out[0]).toMatchObject({ isDefault: true, description: 'Best for everyday, complex tasks' });
  expect(out.filter((m) => !m.main).map((m) => m.label)).toEqual(['Opus 5', 'Opus 4.8', 'Fable 5.1', 'Sonnet 5', 'Haiku 4.5']);
  // 没有同一个模型的那一项时，从默认的说明里取名字
  expect(normalizeModels([rows[0]!])[0]).toMatchObject({ id: 'default', label: 'Opus 5.5', isDefault: true });

  // 人在 Claude Code 设置里指定了默认模型（实测：settings.json 里写的是 claude-fable-5-2[1m]）：「默认」指向它，
  // 它不再单独列一遍；账号层面的默认（Opus 5.5）照常作为一项列出来
  const mine = normalizeModels(rows, 'claude-fable-5-2[1m]');
  expect(mine.filter((m) => m.main).map((m) => [m.id, m.label])).toEqual([
    ['default', 'Fable 5.2'],
    ['opus', 'Opus 5.5'],
    ['sonnet', 'Sonnet 5.5'],
    ['haiku', 'Haiku 5.5'],
  ]);
  // 写的是别名、或者写了列表里没有的模型
  expect(normalizeModels(rows, 'sonnet')[0]).toMatchObject({ id: 'default', label: 'Sonnet 5.5' });
  expect(normalizeModels(rows, 'claude-custom-9')[0]).toMatchObject({ id: 'default', label: 'claude-custom-9' });
});
