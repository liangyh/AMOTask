import { expect, test } from 'vitest';
import type { Session } from '@amotask/protocol';
import { createTestHost } from './index';
import { addableMembers, afterCreate, canShelve, deviceGone, afterLeavingOrg, ComposerDrafts, entriesFor, inInbox, roleOf, senderOf, isApprovalFocus, isConfirmKey, isPendingApproval, keyboardWidth, listFit, listTaskView, matchesFilters, matchesQuery, paneMax, resizedWidth, SessionLoads, sortRows, taskRequest, visibleIn, visibleTaskTab } from '@amotask/ui/workbench';

test('拖动分隔线：向右拉会加宽任务列表、缩窄右侧面板，两个方向都保留对话空间', () => {
  expect(resizedWidth('list', 350, 48, 900)).toBe(398);
  expect(resizedWidth('panel', 370, 48, 900)).toBe(322);
  expect(resizedWidth('list', 350, -300, 900)).toBe(280);
  expect(resizedWidth('panel', 370, 300, 900)).toBe(320);
  expect(resizedWidth('list', 315, 200, 736)).toBe(336);
  expect(resizedWidth('panel', 370, -200, 900)).toBe(500);
});

test('方向键只保存实际移动后的宽度，抵住边界不把临时压窄的宽度写成偏好', () => {
  const { reserve } = listFit(1076, 370);
  expect(keyboardWidth('list', 306, 'ArrowRight', 1076, reserve)).toBeUndefined();
  expect(keyboardWidth('list', 306, 'ArrowLeft', 1076, reserve)).toBe(282);
  expect(keyboardWidth('list', 300, 'ArrowRight', 1076, reserve)).toBe(306);
  expect(keyboardWidth('list', 280, 'ArrowLeft', 1076, reserve)).toBeUndefined();
  expect(keyboardWidth('panel', 370, 'ArrowLeft', 1076)).toBe(394);
  expect(keyboardWidth('panel', 370, 'ArrowRight', 1076)).toBe(346);
  expect(keyboardWidth('panel', 676, 'ArrowLeft', 1076)).toBeUndefined();
  expect(keyboardWidth('panel', 320, 'ArrowRight', 1076)).toBeUndefined();
});

test('分隔线上限取决于整个工作台和预留空间，即使分栏本身没变宽也要更新', () => {
  const listMax = (panel: number | null) => paneMax('list', 1236, listFit(1236, panel).reserve);
  expect(listMax(null)).toBe(836);
  expect(listMax(370)).toBe(466);
  expect(listMax(394)).toBe(442);
  expect(listMax(600)).toBe(280);
  expect(paneMax('panel', 1076)).toBe(676);
  expect(paneMax('panel', 1050)).toBe(650);
});

test('打开右侧面板：放得下时列表留着，放不下先把列表压窄，压到最窄还不够才收起', () => {
  // 面板没开：列表右边只给对话留位置
  expect(listFit(1400, null)).toEqual({ reserve: 400, hidden: false });
  expect(listFit(500, null)).toEqual({ reserve: 400, hidden: false });
  // 宽窗口：面板 370、对话 400 之外还有 630，列表照常
  expect(listFit(1400, 370)).toEqual({ reserve: 770, hidden: false });
  // 列表最多剩 380（比默认窄），压窄但不收
  expect(listFit(1150, 370)).toEqual({ reserve: 770, hidden: false });
  // 刚好压到最窄 280
  expect(listFit(1050, 370).hidden).toBe(false);
  // 再窄一点就收起列表，把位置让给面板
  expect(listFit(1049, 370).hidden).toBe(true);
  // 面板拉得越宽，列表越早让
  expect(listFit(1150, 480).hidden).toBe(true);
  // 窄得连对话和面板都放不下（任务页会让面板盖住对话），列表当然也收起
  expect(listFit(700, 370).hidden).toBe(true);
  // 还没量到宽度时不收，免得一打开就闪
  expect(listFit(0, 370).hidden).toBe(false);
});

test('列表按谁能处理分组，看板保留出错时的阶段，切换排序不改变原始快照', async () => {
  const h = await createTestHost();
  try {
    const r = await h.client.command('task.create', { need: '检查任务入口', agent: 'fake' });
    if (!r.ok) throw new Error(r.message);
    await h.waitFor('approval.requested', (e) => e.payload.taskId === r.data.taskId);
    const task = (await h.client.query('task.get', { taskId: r.data.taskId })).data!;
    const pending = (await h.client.query('session.pending', {})).data;
    const tasks = {
      [task.id]: task,
      early: { ...task, id: 'early', status: 'failed' as const, projectId: 'git', updatedAt: 1 },
      late: { ...task, id: 'late', status: 'failed' as const, updatedAt: 2 },
      done: { ...task, id: 'done', status: 'done' as const },
    };
    const snapshot = { tasks, pending, workspaces: {}, org: null, orgTasks: {}, incoming: [] };
    const rows = entriesFor(snapshot);
    expect(rows.map((x) => [x.group, x.column])).toEqual([['waiting', 'doing'], ['waiting', 'todo'], ['waiting', 'doing'], ['done', 'done']]);
    expect(sortRows(rows, 'oldest')[0]?.id).toBe('early');
    expect(rows[0]?.id).toBe(task.id);
    const first = rows[0]!;
    expect(matchesQuery(first, `#${task.number}`)).toBe(true);
    expect(matchesQuery(first, `#${task.number}0`)).toBe(false);
    expect(matchesQuery(first, '检查任务入口')).toBe(true);
    expect(matchesQuery(first, 'api', 'API-Server')).toBe(true);
    expect(matchesQuery(first, 'fix/log', undefined, 'fix/login')).toBe(true);
    expect(matchesFilters(first, { device: 'local', status: 'doing', agent: 'fake' }, null)).toBe(true);
    expect(matchesFilters(first, { status: 'review' }, null)).toBe(false);
    expect(matchesFilters(first, { agent: 'other' }, null)).toBe(false);
    expect(rows.every((x) => visibleIn(x, 'personal', 'mine'))).toBe(true);
    expect(entriesFor({ ...snapshot, pending: [] })[0]?.group).toBe('doing');
  } finally {
    await h.stop();
  }
});

test('协作成员：任务算「与我有关」，轮到我答的审批进「需要你」，待审阅和出错重试不归我；能加谁按执行设备的策略', async () => {
  const h = await createTestHost();
  try {
    const r = await h.client.command('task.create', { need: '占个位', agent: 'fake' });
    if (!r.ok) throw new Error(r.message);
    const base = (await h.client.query('task.get', { taskId: r.data.taskId })).data!;
    const state = (await h.client.query('org.state', {})).data;
    const policy = state.policy;
    const device = (id: string, memberId: string, over: Partial<typeof policy> = {}) => ({ id, memberId, name: id, platform: 'darwin', version: '1', agents: [], projects: [], online: true, lastSeenAt: 0, isHost: false, activeTasks: 0, policy: { ...policy, ...over } });
    const member = (id: string) => ({ id, name: id, role: 'member' as const, joinedAt: 0 });
    const org = {
      ...state, org: { id: 'org', name: '组织' }, connected: true, me: { memberId: 'me', name: '我', role: 'member' as const, deviceId: 'mine' },
      members: ['me', 'creator', 'owner', 'other', 'third'].map(member),
      devices: [device('mine', 'me'), device('theirs', 'owner')],
    };
    const shared = (id: string, status: typeof base.status, participants: string[]) => ({
      task: { ...base, id, status }, deviceId: 'theirs', createdBy: 'creator', delivery: 'delivered' as const, reason: '', projectName: '', workspace: null, waiting: null, participants, shelved: null,
    });
    const orgTasks = { ask: shared('ask', 'needs_input', ['me']), review: shared('review', 'in_review', ['me']), failed: shared('failed', 'failed', ['me']), watch: shared('watch', 'needs_input', []) };
    const snapshot = { tasks: {}, orgTasks, org, incoming: [], pending: [{ taskId: 'ask' }, { taskId: 'watch' }], workspaces: {} };
    const rows = Object.fromEntries(entriesFor(snapshot).map((x) => [x.id, x]));

    expect(roleOf(org, orgTasks.ask)).toBe('collab');
    expect(roleOf(org, orgTasks.watch)).toBe('view');
    expect(roleOf(org, { ...orgTasks.watch, createdBy: 'me' })).toBe('full');
    expect(roleOf(org, { ...orgTasks.watch, deviceId: 'mine' })).toBe('full');
    // 协作的任务在「与我有关」里；轮到我答的审批进「需要你」
    expect(rows.ask).toMatchObject({ joined: true, mine: true, actionable: false, group: 'waiting' });
    expect(visibleIn(rows.ask!, 'org', 'mine')).toBe(true);
    expect(visibleIn(rows.ask!, 'org', 'sent')).toBe(false);
    expect(inInbox(rows.ask!)).toBe(true);
    // 待审阅要发起人或设备主人来收尾，出错了也轮不到协作成员重试：都不进「需要你」
    expect(rows.review).toMatchObject({ joined: true, mine: true, group: 'review' });
    expect(inInbox(rows.review!)).toBe(false);
    expect(rows.failed).toMatchObject({ joined: true, actionable: false, group: 'doing' });
    // 和我无关的任务还是只能看
    expect(rows.watch).toMatchObject({ joined: false, mine: false, group: 'doing' });
    expect(visibleIn(rows.watch!, 'org', 'mine')).toBe(false);
    // 设备收紧成只有主人能答：协作成员的审批不算等我
    const strict = { ...org, devices: [device('mine', 'me'), device('theirs', 'owner', { approvals: 'owner' })] };
    expect(entriesFor({ ...snapshot, org: strict }).find((x) => x.id === 'ask')?.group).toBe('doing');
    // 按成员筛选时，协作成员也算在这个任务里
    expect(matchesFilters(rows.ask!, { member: 'me' }, org)).toBe(true);
    expect(matchesFilters(rows.watch!, { member: 'me' }, org)).toBe(false);

    // 谁说的话：经主机发来的看 by，没有 by 的是执行设备的主人；个人任务不标
    expect(senderOf(org, orgTasks.ask, 'creator')).toBe('creator');
    expect(senderOf(org, orgTasks.ask)).toBe('owner');
    expect(senderOf(org, undefined, 'creator')).toBeNull();

    // 我是发起人：能加的是那台设备允许派任务的人，已经在任务里的不再列
    const sent = { ...orgTasks.watch, createdBy: 'me', participants: ['third'] };
    const withPolicy = (over: Partial<typeof policy>) => ({ ...org, devices: [device('mine', 'me'), device('theirs', 'owner', over)] });
    expect(addableMembers(withPolicy({ dispatch: 'org' }), sent).members.map((m) => m.id)).toEqual(['creator', 'other']);
    expect(addableMembers(withPolicy({ dispatch: 'members', members: ['other', 'third'] }), sent).members.map((m) => m.id)).toEqual(['other']);
    expect(addableMembers(withPolicy({ dispatch: 'owner' }), sent)).toEqual({ members: [], ownerOnly: true });
    // 执行设备已经不在组织里：单子不算等我验收，也不进「需要你」；发起人、所有者、管理员能归档，别的成员不能
    const lost = { ...shared('lost', 'in_review', []), createdBy: 'me', deviceId: 'left' };
    const lostRow = entriesFor({ ...snapshot, orgTasks: { lost } })[0]!;
    expect(lostRow).toMatchObject({ gone: true, mine: true, actionable: false, group: 'review' });
    expect(inInbox(lostRow)).toBe(false);
    expect(deviceGone(org, lost)).toBe(true);
    expect(deviceGone(org, orgTasks.ask)).toBe(false);
    expect(deviceGone(org, { ...lost, delivery: 'outbox' })).toBe(false); // 还在本机等着发出去的不算
    expect(deviceGone({ ...org, devices: [] }, lost)).toBe(false); // 设备名单还没同步到，不乱下结论
    expect(canShelve(org, lost)).toBe(true);
    expect(canShelve(org, { ...lost, createdBy: 'creator' })).toBe(false);
    expect(canShelve({ ...org, me: { ...org.me, role: 'admin' } }, { ...lost, createdBy: 'creator' })).toBe(true);
    expect(canShelve({ ...org, me: { ...org.me, role: 'admin' } }, orgTasks.ask)).toBe(false); // 设备还在：照常在任务里操作
    // 归档之后不在任务板上
    expect(entriesFor({ ...snapshot, orgTasks: { lost: { ...lost, task: { ...lost.task, archived: true }, shelved: { by: 'me', at: 1 } } } })).toEqual([]);

    // 我是设备主人：不受自己的派发策略限制
    const onMine = { ...orgTasks.watch, deviceId: 'mine', participants: [] };
    expect(addableMembers({ ...org, devices: [device('mine', 'me', { dispatch: 'owner' })] }, onMine)).toMatchObject({ ownerOnly: false, members: [{ id: 'owner' }, { id: 'other' }, { id: 'third' }] });
  } finally {
    await h.stop();
  }
});

test('放弃请求只属于明确打开的任务，列表回落到别的预览不能带过去', () => {
  const view = { name: 'task', taskId: 'a', ask: 'cancel' } as const;
  expect(taskRequest(view, 'b')).toBeUndefined();
  expect(taskRequest({ name: 'board' }, 'a')).toBeUndefined();
  expect(taskRequest(view, 'a')?.ask).toBe('cancel');
  expect(taskRequest({ name: 'task', taskId: 'a' }, 'a')?.ask).toBeUndefined();
});

test('在列表切任务只延续打开的页签，关掉就不再打开，远端不显示终端', () => {
  const panel = { tab: 'terminal' as const, width: 370 };
  const view = listTaskView('b', panel);
  expect(view).toEqual({ name: 'task', taskId: 'b', tab: 'terminal' });
  expect(taskRequest(view, 'a')).toBeUndefined();
  expect(visibleTaskTab(panel.tab, true)).toBe('info');
  expect(visibleTaskTab(panel.tab, false)).toBe('terminal');
  for (const tab of ['info', 'changes'] as const) {
    expect(taskRequest(listTaskView('c', { tab }), 'c')?.tab).toBe(tab);
    expect(visibleTaskTab(tab, true)).toBe(tab);
  }
  expect(listTaskView('d', null)).toEqual({ name: 'task', taskId: 'd' });
});

test('确认快捷键：只响应一次 ⌘↩ 或 Ctrl+Enter，不吞输入法和已处理的键，也不把提问当成批准', () => {
  const key = { key: 'Enter', metaKey: true, ctrlKey: false, isComposing: false, repeat: false, defaultPrevented: false };
  expect(isConfirmKey(key)).toBe(true);
  expect(isConfirmKey({ ...key, metaKey: false, ctrlKey: true })).toBe(true);
  for (const ignore of [{ metaKey: false }, { key: ' ' }, { repeat: true }, { isComposing: true }, { defaultPrevented: true }]) {
    expect(isConfirmKey({ ...key, ...ignore })).toBe(false);
  }
  const items = [{ kind: 'question', state: 'pending' }, { kind: 'approval', state: 'approved' }, { kind: 'approval', state: 'pending' }];
  expect(items.find(isPendingApproval)).toBe(items[2]);
});

test('批准的焦点只认页面本身、当前任务行和这次批准按钮，调整分栏时不能误批', () => {
  const allowed = (tagName: string, dataset: DOMStringMap = {}) => isApprovalFocus({ tagName, dataset }, 'a', 'once');
  expect(allowed('BODY')).toBe(true);
  expect(allowed('BUTTON', { taskRow: 'a' })).toBe(true);
  expect(allowed('BUTTON', { approve: 'once' })).toBe(true);
  expect(allowed('BUTTON', { taskRow: 'b' })).toBe(false);
  expect(allowed('BUTTON', { approve: 'other' })).toBe(false);
  for (const name of ['DIV', 'INPUT', 'TEXTAREA', 'SELECT', 'A', 'BUTTON']) expect(allowed(name)).toBe(false);
});

test('新建后保留当前项目、搜索和设备范围；离开组织只回退组织入口', () => {
  const state = { area: 'org', scope: 'all', projectFilter: '', query: '', searchOpen: false, deviceFilter: '' } as const;
  for (const filter of [{ projectFilter: 'api' }, { searchOpen: true, query: '支付' }, { deviceFilter: 'remote' }]) {
    const before = { ...state, ...filter };
    expect({ ...before, ...afterCreate(before, 'personal', 'new') }).toMatchObject({ ...before, newTaskOpen: false, view: { name: 'task', taskId: 'new' } });
  }
  expect(afterCreate(state, 'personal', 'new')).toMatchObject({ area: 'personal', scope: 'mine' });
  expect({ ...state, ...afterCreate(state, 'org', 'new') }).toMatchObject(state);
  expect(afterLeavingOrg('inbox', 'api', true)).toEqual({ area: 'inbox', projectFilter: 'api', deviceFilter: '' });
  expect(afterLeavingOrg('org', 'remote', false)).toEqual({ area: 'personal', projectFilter: '', deviceFilter: '' });
});

test('第一次取对话：快照晚到也保留更新、状态和新会话，不能倒退或重复插入', async () => {
  const h = await createTestHost();
  try {
    const r = await h.client.command('task.create', { need: '验证对话状态', agent: 'fake' });
    if (!r.ok) throw new Error(r.message);
    const { taskId } = r.data;
    await h.waitFor('approval.requested', (e) => e.payload.taskId === taskId);
    const reads = new SessionLoads();
    const read = reads.begin(taskId);
    const snapshot = await h.client.query('session.byTask', { taskId });
    const session = snapshot.data[0]!;
    const event = { at: session.createdAt, commandId: null };
    const status = (seq: number, status: Session['status']) => ({ ...event, seq, type: 'session.statusChanged' as const, payload: { taskId, sessionId: session.id, status } });
    reads.receive({}, status(snapshot.seq, 'closed'));
    reads.receive({}, { ...event, seq: snapshot.seq + 1, type: 'session.updated', payload: { session: { ...session, activeModel: 'test' } } });
    reads.receive({}, status(snapshot.seq + 2, 'idle'));
    const next = { ...session, id: 'next' };
    const started = { ...event, seq: snapshot.seq + 3, type: 'session.started' as const, payload: { session: next } };
    const current = reads.receive({}, started);
    reads.receive(current, started);
    expect(current[taskId]).toEqual([next]);
    expect(read.merge(snapshot)).toEqual([{ ...session, activeModel: 'test', status: 'idle' }, next]);
    read.finish();
    const again = reads.begin(taskId);
    reads.receive({}, status(snapshot.seq, 'closed'));
    expect(again.merge(snapshot)).toEqual(snapshot.data);
    const newer = reads.begin(taskId);
    again.finish();
    expect(again.current()).toBe(false);
    expect(newer.current()).toBe(true);
    reads.invalidate(taskId);
    expect(newer.current()).toBe(false);
  } finally {
    await h.stop();
  }
});

test('草稿只留本轮手动编辑的内容，附件有总量限制，发送、清空或任务失效时释放', () => {
  const drafts = new ComposerDrafts(5);
  const file = new File(['123'], 'a.png', { type: 'image/png' });
  const draft = { text: '待发送', picked: [file] };
  drafts.save('a', 'start', { text: '初始需求', picked: [] }, '初始需求');
  expect(drafts.get('a', 'start')).toBeUndefined();
  drafts.save('a', 'start', { text: '', picked: [] }, '初始需求');
  expect(drafts.get('a', 'start')?.text).toBe('');
  expect(drafts.save('a', 'start', draft, '')).toBe(true);
  expect(drafts.save('b', 's2', draft, '')).toBe(false);
  expect(drafts.get('a', 'start')).toEqual(draft);
  drafts.retain('a', 's1');
  expect(drafts.get('a', 'start')).toBeUndefined();
  expect(drafts.save('b', 's2', draft, '')).toBe(true);
  drafts.save('a', 's1', { text: '保留', picked: [] }, '');
  drafts.clear('b');
  expect(drafts.get('b', 's2')).toBeUndefined();
  expect(drafts.get('a', 's1')?.text).toBe('保留');
  drafts.save('a', 's1', { text: '', picked: [] }, '');
  expect(drafts.get('a', 's1')).toBeUndefined();
});

test('发送途中切走再回来：还能看到这一轮在发送，发完才清草稿，失败或出错时草稿留着', async () => {
  const drafts = new ComposerDrafts();
  const draft = { text: '修一下登录', picked: [] };
  drafts.save('a', 's1', draft, '');
  let finish!: () => void;
  const gate = new Promise<{ ok: true }>((resolve) => { finish = () => resolve({ ok: true }); });
  const job = drafts.track('a', 's1', draft, () => gate);
  // 输入框卸载后重新挂上：按任务和这一轮能找到同一个发送，别的轮次或别的任务找不到
  expect(drafts.sending('a', 's1')).toBe(job);
  expect(drafts.sending('a', 's2')).toBeUndefined();
  expect(drafts.sending('b', 's1')).toBeUndefined();
  expect(drafts.get('a', 's1')).toBe(draft);
  const opened = drafts.open('a', 's1');
  expect(opened.job).toBe(job);
  expect(drafts.track('a', 's1', draft, async () => { throw new Error('不应再发'); })).toBe(job);
  finish();
  await job;
  // 新输入框刚挂上，回执就在监听结果之前到了。仍能等到当时捕获的发送，不会卡住。
  expect(await opened.job).toEqual({ ok: true });
  expect(drafts.open('a', 's1')).toMatchObject({ draft: { text: '', picked: [] }, job: undefined, error: null });
  expect(drafts.sending('a', 's1')).toBeUndefined();
  expect(drafts.get('a', 's1')).toBeUndefined();

  // 失败：草稿还在，可以改了再发
  drafts.save('a', 's1', draft, '');
  expect(await drafts.track('a', 's1', draft, async () => ({ ok: false, message: '连不上主机' }))).toEqual({ ok: false, message: '连不上主机' });
  expect(drafts.get('a', 's1')).toBe(draft);
  expect(drafts.sending('a', 's1')).toBeUndefined();

  // 上传或命令直接抛错：转成失败结果，不会一直停在发送中
  expect(await drafts.track('a', 's1', draft, () => Promise.reject(new Error('Failed to fetch')))).toMatchObject({ ok: false, message: expect.stringContaining('是否送达') });
  expect(drafts.get('a', 's1')).toBe(draft);
  expect(drafts.sending('a', 's1')).toBeUndefined();

  // 发送期间草稿已换成别的内容：发完不清新的
  const newer = { text: '再补一句', picked: [] };
  const late = drafts.track('a', 's1', draft, async () => ({ ok: true }));
  drafts.save('a', 's1', newer, '');
  await late;
  expect(drafts.get('a', 's1')).toBe(newer);
});

test('消息已经送达但回执丢失：切回原草稿重试只交给 agent 一次，之后允许再发相同内容', async () => {
  const h = await createTestHost();
  try {
    const r = await h.client.command('task.create', { need: '先检查登录', agent: 'fake' });
    if (!r.ok) throw new Error(r.message);
    const { taskId } = r.data;
    const { sessionId, itemId } = (await h.waitFor('approval.requested', (e) => e.payload.taskId === taskId)).payload;
    await h.client.command('approval.respond', { sessionId, itemId, decision: 'approve' });
    await h.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
    const drafts = new ComposerDrafts();
    const draft = { text: '再检查退出', picked: [] };
    const send = (id: string) => h.client.command('session.send', { sessionId, text: draft.text }, id);
    const sent = async () => (await h.client.query('session.items', { sessionId })).data.filter((i) => i.kind === 'user' && i.text === draft.text);
    drafts.save(taskId, sessionId, draft, '');
    await drafts.track(taskId, sessionId, draft, async (id) => {
      await send(id);
      throw new Error('回执丢失');
    });
    expect(await sent()).toHaveLength(1);
    const back = drafts.open(taskId, sessionId);
    expect(back.error).toContain('是否送达');
    expect(back.draft).toBe(draft);
    expect(await drafts.track(taskId, sessionId, back.draft, send)).toMatchObject({ ok: true });
    expect(await sent()).toHaveLength(1);
    expect(drafts.get(taskId, sessionId)).toBeUndefined();
    drafts.save(taskId, sessionId, draft, '');
    expect(await drafts.track(taskId, sessionId, draft, send)).toMatchObject({ ok: true });
    expect(await sent()).toHaveLength(2);
  } finally {
    await h.stop();
  }
});

test('只有送达不明的原稿复用命令号；明确被拒、修改文字或图片、换轮都用新号', async () => {
  const drafts = new ComposerDrafts();
  const draft = { text: '上次预填的需求', picked: [] };
  const ids: string[] = [];
  const attempt = (code: string) => async (id: string) => {
    ids.push(id);
    return { ok: false as const, code, message: '暂时发不了' };
  };
  // 预填的需求没经过手动编辑，也要在切走时保住重试信息。
  await drafts.track('a', 'start', draft, attempt('in_progress'));
  expect(drafts.open('a', 'start').draft).toBe(draft);
  for (const code of ['hub_offline', 'timeout', 'device_offline', 'not_permitted']) {
    await drafts.track('a', 'start', draft, attempt(code));
  }
  expect(new Set(ids).size).toBe(1);
  await drafts.track('a', 'start', draft, attempt('timeout'));
  const text = { ...draft, text: '改过的需求' };
  const image = { ...text, picked: [new File(['1'], 'a.png')] };
  for (const next of [text, image]) {
    drafts.save('a', 'start', next, '');
    await drafts.track('a', 'start', next, attempt('timeout'));
  }
  drafts.sync('a', 'running', 's1');
  await drafts.track('a', 's1', image, attempt('timeout'));
  await drafts.track('b', 's1', image, attempt('timeout'));
  expect(new Set(ids).size).toBe(6);
});

test('图文重试保留已经上传的图片编号，编辑后不沿用', async () => {
  const drafts = new ComposerDrafts();
  const draft = { text: '检查图片', picked: [new File(['1'], 'a.png')] };
  drafts.save('a', 's1', draft, '');
  await drafts.track('a', 's1', draft, async (_, uploaded) => {
    uploaded.push('att_a');
    throw new Error('回执丢失');
  });
  const seen: string[][] = [];
  const retry = async (_: string, uploaded: string[]) => {
    seen.push(uploaded);
    return { ok: false as const, code: 'timeout', message: '超时' };
  };
  await drafts.track('a', 's1', draft, retry);
  const next = { ...draft, picked: [new File(['2'], 'b.png')] };
  drafts.save('a', 's1', next, '');
  await drafts.track('a', 's1', next, retry);
  expect(seen).toEqual([['att_a'], []]);
});

test('重新打开丢了回执：还在准备时留原稿，进入新会话就改发普通消息', async () => {
  const drafts = new ComposerDrafts();
  const draft = { text: '追加需求', picked: [] };
  let drop!: () => void;
  const gate = new Promise<never>((_, reject) => { drop = () => reject(new Error('回执丢失')); });
  expect(drafts.keyFor('a', 'done', [{ id: 'old' }])).toBe('reopen');
  const job = drafts.track('a', 'reopen', draft, () => gate);
  expect(drafts.keyFor('a', 'preparing', [{ id: 'old' }])).toBe('reopen');
  drafts.sync('a', 'running', 'new');
  expect(drafts.keyFor('a', 'running', [{ id: 'new' }])).toBe('new');
  drop();
  await job;
  expect(drafts.sending('a', 'reopen')).toBeUndefined();
  expect(drafts.get('a', 'reopen')).toBeUndefined();
  expect(drafts.keyFor('a', 'in_review', [{ id: 'new' }])).toBe('new');
  expect(drafts.open('a', 'new').error).toBeNull();
});

test('远端切走期间换过会话，重新加载快照时清掉旧轮草稿，不清准备中或重新打开的草稿', () => {
  const drafts = new ComposerDrafts();
  const draft = { text: '继续修改', picked: [] };
  expect(drafts.keyFor('a', 'failed', undefined)).toBe('chat');
  expect(drafts.keyFor('a', 'failed', [])).toBe('start');
  expect(drafts.keyFor('a', 'failed', [{ id: 'old' }])).toBe('old');
  expect(drafts.keyFor('a', 'backlog', [{ id: 'old' }])).toBe('start');
  drafts.save('a', 'old', draft, '');
  drafts.sync('a', 'in_review', 'new');
  expect(drafts.get('a', 'old')).toBeUndefined();
  drafts.save('a', 'new', draft, '');
  drafts.sync('a', 'in_review');
  expect(drafts.get('a', 'new')).toBe(draft);
  drafts.sync('a', 'done');
  expect(drafts.get('a', 'new')).toBeUndefined();
  drafts.save('a', 'reopen', draft, '');
  drafts.sync('a', 'done', 'old');
  drafts.sync('a', 'preparing', 'old');
  expect(drafts.get('a', 'reopen')).toBe(draft);
  drafts.sync('a', 'cancelled');
  expect(drafts.get('a', 'reopen')).toBeUndefined();
  drafts.save('a', 'start', draft, '');
  drafts.sync('a', 'backlog', 'old');
  expect(drafts.get('a', 'start')).toBe(draft);
});
