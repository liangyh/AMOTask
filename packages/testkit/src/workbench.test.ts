import { expect, test } from 'vitest';
import type { Session } from '@amotask/protocol';
import { createTestHost } from './index';
import { afterCreate, afterLeavingOrg, ComposerDrafts, entriesFor, isApprovalFocus, isConfirmKey, isPendingApproval, visibleIn, sortRows, matchesQuery, matchesFilters, resizedWidth, SessionLoads, taskRequest } from '@amotask/ui/workbench';

test('拖动分隔线：向右拉会加宽任务列表、缩窄右侧面板，两个方向都保留对话空间', () => {
  expect(resizedWidth('list', 350, 48, 900)).toBe(398);
  expect(resizedWidth('panel', 370, 48, 900)).toBe(322);
  expect(resizedWidth('list', 350, -300, 900)).toBe(280);
  expect(resizedWidth('panel', 370, 300, 900)).toBe(320);
  expect(resizedWidth('list', 315, 200, 736)).toBe(336);
  expect(resizedWidth('panel', 370, -200, 900)).toBe(500);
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

test('放弃请求只属于明确打开的任务，列表回落到别的预览不能带过去', () => {
  const view = { name: 'task', taskId: 'a', ask: 'cancel' } as const;
  expect(taskRequest(view, 'b')).toBeUndefined();
  expect(taskRequest({ name: 'board' }, 'a')).toBeUndefined();
  expect(taskRequest(view, 'a')?.ask).toBe('cancel');
  expect(taskRequest({ name: 'task', taskId: 'a' }, 'a')?.ask).toBeUndefined();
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
  let finish!: (r: { ok: true } | { ok: false; message: string }) => void;
  const job = drafts.track('a', 's1', draft, new Promise((resolve) => { finish = resolve; }));
  // 输入框卸载后重新挂上：按任务和这一轮能找到同一个发送，别的轮次或别的任务找不到
  expect(drafts.sending('a', 's1')).toBe(job);
  expect(drafts.sending('a', 's2')).toBeUndefined();
  expect(drafts.sending('b', 's1')).toBeUndefined();
  expect(drafts.get('a', 's1')).toBe(draft);
  finish({ ok: true });
  expect(await job).toEqual({ ok: true });
  expect(drafts.sending('a', 's1')).toBeUndefined();
  expect(drafts.get('a', 's1')).toBeUndefined();

  // 失败：草稿还在，可以改了再发
  drafts.save('a', 's1', draft, '');
  expect(await drafts.track('a', 's1', draft, Promise.resolve({ ok: false, message: '连不上主机' }))).toEqual({ ok: false, message: '连不上主机' });
  expect(drafts.get('a', 's1')).toBe(draft);
  expect(drafts.sending('a', 's1')).toBeUndefined();

  // 上传或命令直接抛错：转成失败结果，不会一直停在发送中
  expect(await drafts.track('a', 's1', draft, Promise.reject(new Error('读不到图片')))).toEqual({ ok: false, message: '读不到图片' });
  expect(drafts.get('a', 's1')).toBe(draft);
  expect(drafts.sending('a', 's1')).toBeUndefined();

  // 发送期间草稿已换成别的内容：发完不清新的
  const newer = { text: '再补一句', picked: [] };
  const late = drafts.track('a', 's1', draft, Promise.resolve({ ok: true }));
  drafts.save('a', 's1', newer, '');
  await late;
  expect(drafts.get('a', 's1')).toBe(newer);
});

test('远端切走期间换过会话，重新加载快照时清掉旧轮草稿，不清准备中或重新打开的草稿', () => {
  const drafts = new ComposerDrafts();
  const draft = { text: '继续修改', picked: [] };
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
