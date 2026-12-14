import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { createOrg, startHub } from '@amotask/hub';
import { RemoteClient, type CommandResult, type DeviceReport, type OrgState } from '@amotask/protocol';
import { newIdentity } from '@amotask/protocol/node';
import { connectHub, discoverHubs } from '@amotask/transports';
import { createTestHost, type TestHost } from './index';

// M3 组网：几台真的 Host（各有各的数据目录），在回环地址上用真的连接组成一个组织。
// 创建和加入、派发、远程对话和审批、收尾、设备策略、排队和补传、审计，都只用命令和查询来验证。

// 每个测试要起两三台 Host、建 git 仓库、走配对：Windows 的 CI 上比 mac 慢十倍左右，默认的 15 秒不够
vi.setConfig({ testTimeout: 90_000 });

const hosts: TestHost[] = [];
const dirs: string[] = [];
const boot = async (): Promise<TestHost> => {
  const h = await createTestHost();
  hosts.push(h);
  return h;
};
afterEach(async () => {
  for (const h of hosts.splice(0)) await h.stop().catch(() => {});
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
function makeRepo(): string {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'amotask-org-repo-')));
  dirs.push(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'app.txt'), 'line 1\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  return repo;
}

const must = async <T>(p: Promise<CommandResult>): Promise<T> => {
  const r = await p;
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r.data as T;
};
const SLOW = 30_000; // 等一件事最多等这么久（慢的机器上也够）
const until = async (what: string, fn: () => Promise<unknown> | unknown, ms = SLOW): Promise<void> => {
  const end = Date.now() + ms;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > end) throw new Error(`等了 ${ms} 毫秒还没等到：${what}`);
    await new Promise((r) => setTimeout(r, 30));
  }
};
const stateOf = async (h: TestHost): Promise<OrgState> => (await h.client.query('org.state', {})).data;
const tasksOf = async (h: TestHost) => (await h.client.query('org.tasks', {})).data;
const orgTask = async (h: TestHost, taskId: string) => (await tasksOf(h)).find((t) => t.task.id === taskId);

// 一台设备创建组织，返回邀请码和主机地址
async function found(h: TestHost, memberName = '陈屿') {
  const r = await must<{ orgId: string; invite: { code: string } }>(h.client.command('org.create', { name: '星图工作室', memberName }));
  return { orgId: r.orgId, code: r.invite.code, address: (await stateOf(h)).hubAddress };
}
const joinOrg = (h: TestHost, org: { address: string; code: string }, memberName: string) => h.client.command('org.join', { address: org.address, code: org.code, memberName });
const allow = (h: TestHost, policy: Record<string, unknown> = {}) => must(h.client.command('org.setPolicy', { dispatch: 'org', accept: 'auto', ...policy }));

// 常用的场面：甲创建组织，乙加入并放开「全组织都能派、自动接受」，乙那边有一个 git 项目
async function pair(policy: Record<string, unknown> = {}) {
  const a = await boot();
  const b = await boot();
  const org = await found(a);
  await must(joinOrg(b, org, '林夏'));
  const repo = makeRepo();
  const { projectId } = await must<{ projectId: string }>(b.client.command('project.add', { path: repo }));
  await allow(b, policy);
  const bId = (await stateOf(b)).me!.deviceId;
  await until('甲看到乙的项目和策略', async () => {
    const d = (await stateOf(a)).devices.find((x) => x.id === bId);
    return d?.projects.some((p) => p.id === projectId) && d.policy.dispatch === 'org';
  });
  return { a, b, org, repo, projectId, bId, onB: new RemoteClient(a.client, bId) };
}
const dispatch = (from: TestHost, deviceId: string, projectId: string, title = '给登录加重试') =>
  from.client.command('org.dispatch', { deviceId, title, projectId, workspaceMode: 'worktree', agent: 'fake' });

test('创建组织，另一台设备凭邀请码加入：两边都看到成员、设备、在线状态和上报的能力', async () => {
  const a = await boot();
  const b = await boot();
  const org = await found(a);
  expect(org.code).toMatch(/^[A-Z2-9]{8}$/);
  expect(await stateOf(a)).toMatchObject({ org: { name: '星图工作室' }, me: { name: '陈屿', role: 'owner' }, isHost: true, connected: true });

  // 邀请码怎么输都行：小写、带横线
  const joined = await joinOrg(b, { ...org, code: `${org.code.slice(0, 4)}-${org.code.slice(4)}`.toLowerCase() }, '林夏');
  expect(joined).toMatchObject({ ok: true, data: { orgName: '星图工作室' } });
  const sb = await stateOf(b);
  expect(sb).toMatchObject({ org: { id: org.orgId }, me: { name: '林夏', role: 'member' }, isHost: false, connected: true });
  // 新设备默认最小：只有主人自己能派
  expect(sb.policy).toMatchObject({ dispatch: 'owner', accept: 'manual', permission: 'ask' });

  await until('甲看到两个成员、两台在线的设备', async () => {
    const s = await stateOf(a);
    return s.members.length === 2 && s.devices.length === 2 && s.devices.every((d) => d.online);
  });
  const sa = await stateOf(a);
  expect(sa.members.map((m) => m.name)).toEqual(['陈屿', '林夏']);
  expect(sa.devices.find((d) => d.id === sb.me!.deviceId)).toMatchObject({ memberId: sb.me!.memberId, isHost: false, agents: [{ id: 'fake', installed: true }] });
  expect(sa.devices.find((d) => d.id === sa.me!.deviceId)).toMatchObject({ isHost: true });

  // 乙加了一个项目：甲那边看得到名字和仓库，看不到乙电脑上的路径
  const repo = makeRepo();
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/web-app.git');
  await must(b.client.command('project.add', { path: repo, name: 'web-app' }));
  await until('甲看到乙的项目', async () => (await stateOf(a)).devices.find((d) => d.id === sb.me!.deviceId)?.projects.length === 1);
  const seen = (await stateOf(a)).devices.find((d) => d.id === sb.me!.deviceId)!;
  expect(seen.projects[0]).toMatchObject({ name: 'web-app', isGit: true, remote: 'github.com/acme/web-app' });
  expect(JSON.stringify(seen)).not.toContain(repo);

  // 乙关机：甲看到它离线；再开机又在线了
  await b.halt();
  await until('甲看到乙离线', async () => (await stateOf(a)).devices.find((d) => d.id === sb.me!.deviceId)?.online === false);
  await b.restart();
  await until('甲看到乙又在线', async () => (await stateOf(a)).devices.find((d) => d.id === sb.me!.deviceId)?.online === true);
});

test('邀请码不对加入不了；试错太多这个邀请码作废，要重新生成', async () => {
  const a = await boot();
  const b = await boot();
  const org = await found(a);
  const wrong = org.code.slice(0, 7) + (org.code.endsWith('A') ? 'B' : 'A');
  expect(await joinOrg(b, { ...org, code: wrong }, '林夏')).toMatchObject({ ok: false, code: 'bad_code' });
  expect(await joinOrg(b, { ...org, code: 'ABC' }, '林夏')).toMatchObject({ ok: false, code: 'bad_code' });
  expect(await joinOrg(b, { address: '127.0.0.1:1', code: org.code }, '林夏')).toMatchObject({ ok: false, code: 'unreachable' });
  expect((await stateOf(b)).org).toBeNull();

  for (let i = 0; i < 9; i++) await joinOrg(b, { ...org, code: wrong }, '林夏');
  // 猜了十次：就算这回输对了也不行
  expect(await joinOrg(b, org, '林夏')).toMatchObject({ ok: false, code: 'bad_code' });
  expect((await a.client.query('org.invite', {})).data).toBeNull();

  const fresh = await must<{ code: string; usesLeft: number }>(a.client.command('org.invite', {}));
  expect(fresh.code).not.toBe(org.code);
  expect(await joinOrg(b, { ...org, code: fresh.code }, '林夏')).toMatchObject({ ok: true });
  expect((await a.client.query('org.invite', {})).data).toMatchObject({ code: fresh.code, usesLeft: fresh.usesLeft - 1 });
  // 成员不能邀请新人
  expect(await b.client.command('org.invite', {})).toMatchObject({ ok: false, code: 'not_permitted' });
});

test('甲给乙的电脑派任务：在乙那里建任务、干活，甲实时看对话、批准、看改动、合并', async () => {
  const a = await boot();
  const b = await boot();
  const org = await found(a);
  await must(joinOrg(b, org, '林夏'));
  const repo = makeRepo();
  const { projectId } = await must<{ projectId: string }>(b.client.command('project.add', { path: repo }));
  const bId = (await stateOf(b)).me!.deviceId;
  await until('甲看到乙的项目', async () => (await stateOf(a)).devices.find((d) => d.id === bId)?.projects.length === 1);

  // 乙没放开之前，甲派不了：默认只有主人自己能派
  expect(await dispatch(a, bId, projectId)).toMatchObject({ ok: false, code: 'not_permitted' });
  expect(await tasksOf(a)).toEqual([]);
  await allow(b);
  await until('甲看到乙放开了', async () => (await stateOf(a)).devices.find((d) => d.id === bId)?.policy.dispatch === 'org');

  // 选了项目却没说在哪里干活：和本机一样建不成（D9）
  expect(await a.client.command('org.dispatch', { deviceId: bId, title: '没选在哪里干活', projectId })).toMatchObject({ ok: false, code: 'workspace_mode_required' });

  const { taskId } = await must<{ taskId: string }>(dispatch(a, bId, projectId));
  // 任务建在乙那里，只有标题，agent 还什么都没收到（D10）
  await until('乙那里有了这个任务', async () => (await b.client.query('task.get', { taskId })).data);
  expect((await b.client.query('task.get', { taskId })).data).toMatchObject({ title: '给登录加重试', need: '', status: 'backlog', projectId, workspaceMode: 'worktree' });
  expect((await b.client.query('session.byTask', { taskId })).data).toEqual([]);
  await until('甲的任务板上显示已送达', async () => (await orgTask(a, taskId))?.delivery === 'delivered');
  expect(await orgTask(a, taskId)).toMatchObject({ deviceId: bId, createdBy: (await stateOf(a)).me!.memberId, task: { status: 'backlog', title: '给登录加重试' } });

  // 甲打开这个任务（开始接收会话内容），发出第一条需求：乙那边才开始
  const onB = new RemoteClient(a.client, bId);
  await must(a.client.command('org.watch', { taskId, on: true }));
  expect(await onB.command('run.start', { taskId, prompt: '登录接口偶发 502，加上重试' })).toEqual({ ok: true, data: {} });

  // 乙那边的 agent 要跑命令：甲这边实时收到，「等我处理」里也有
  const asked = await a.waitFor('org.remoteEvent', (e) => e.payload.taskId === taskId && e.payload.event.type === 'approval.requested', SLOW);
  const { sessionId, itemId } = asked.payload.event.payload as { sessionId: string; itemId: string };
  await until('甲的待处理里有这个审批', async () => (await a.client.query('org.pending', {})).data.some((p) => p.item.id === itemId));
  expect((await a.client.query('org.pending', {})).data[0]).toMatchObject({ taskId, deviceId: bId, item: { kind: 'approval', state: 'pending', command: 'npm test -- auth' } });
  expect(await orgTask(a, taskId)).toMatchObject({ waiting: 'approval', task: { status: 'needs_input' } });
  // 乙自己的界面上，这就是一个普通的本机任务在等批准
  expect((await b.client.query('task.get', { taskId })).data).toMatchObject({ status: 'needs_input' });

  // 甲看得到完整的对话（主机上存着一份）
  const sessions = (await onB.query('session.byTask', { taskId })).data;
  expect(sessions).toHaveLength(1);
  const items = (await onB.query('session.items', { sessionId })).data;
  expect(items[0]).toMatchObject({ kind: 'user', text: '登录接口偶发 502，加上重试' });
  expect(items.some((i) => i.kind === 'agent')).toBe(true);
  // 甲实时收到的内容里有 agent 说的话
  expect(a.events.some((e) => e.type === 'org.remoteEvent' && (e.payload as { event: { type: string } }).event.type === 'session.itemAppended')).toBe(true);

  // 甲批准：乙那边的 agent 接着干，做完到待审阅
  expect(await onB.command('approval.respond', { sessionId, itemId, decision: 'approve' })).toEqual({ ok: true, data: {} });
  await until('任务到了待审阅', async () => (await orgTask(a, taskId))?.task.status === 'in_review');
  await until('甲的待处理空了', async () => (await a.client.query('org.pending', {})).data.length === 0);
  expect((await orgTask(a, taskId))?.workspace).toMatchObject({ mode: 'worktree', status: 'active', branch: expect.stringContaining('task/') });

  // 甲看改动：现向乙要的，代码不存在主机上
  const changes = (await onB.query('workspace.changes', { taskId })).data;
  expect(changes.files.map((f) => f.path)).toEqual(['AMOTASK_DEMO.md']);
  expect((await onB.query('workspace.diff', { taskId, path: 'AMOTASK_DEMO.md' })).data.diff).toContain('+- 登录接口偶发 502，加上重试');

  // 甲收尾：合并是在乙的电脑上做的
  expect(await onB.command('run.finish', { taskId, action: 'merge', method: 'squash', message: '给登录加重试' })).toMatchObject({ ok: true });
  expect(git(repo, 'log', '--format=%s', '-1')).toBe('给登录加重试');
  expect(existsSync(join(repo, 'AMOTASK_DEMO.md'))).toBe(true);
  await until('任务板上显示完成、已合并', async () => {
    const t = await orgTask(a, taskId);
    return t?.task.status === 'done' && t.workspace?.status === 'merged';
  });

  // 审计：谁派的、谁批准的、谁收尾的、谁改了策略，主机上都有记录
  const audit = (await a.client.query('org.audit', {})).data;
  const did = (action: string) => audit.find((x) => x.action === action);
  expect(did('task.dispatched')).toMatchObject({ memberName: '陈屿', deviceId: bId, taskId });
  expect(did('run.start')).toMatchObject({ memberName: '陈屿', taskId });
  expect(did('approval.respond')).toMatchObject({ memberName: '陈屿', taskId, detail: expect.stringContaining('批准') });
  expect(did('run.finish')).toMatchObject({ memberName: '陈屿', detail: expect.stringContaining('合并') });
  expect(did('policy.changed')).toMatchObject({ memberName: '林夏', deviceId: bId });
  expect(did('member.joined')).toMatchObject({ memberName: '林夏' });
  // 没成的派发不留任务，也不算派发过
  expect(audit.filter((x) => x.action === 'task.dispatched')).toHaveLength(1);
});

test('执行设备不在线时任务排队，它上线后送达', async () => {
  const { a, b, bId, projectId } = await pair();
  await b.halt();
  await until('甲看到乙离线', async () => (await stateOf(a)).devices.find((d) => d.id === bId)?.online === false);

  const { taskId } = await must<{ taskId: string }>(dispatch(a, bId, projectId, '离线时派的'));
  expect(await orgTask(a, taskId)).toMatchObject({ delivery: 'queued', task: { title: '离线时派的', status: 'backlog' } });
  // 乙不在线，对它的操作发不过去，说明原因
  expect(await new RemoteClient(a.client, bId).command('run.start', { taskId, prompt: '开始' })).toMatchObject({ ok: false, code: 'device_offline' });

  await b.restart();
  await until('任务送到了乙那里', async () => (await orgTask(a, taskId))?.delivery === 'delivered');
  expect((await b.client.query('task.get', { taskId })).data).toMatchObject({ title: '离线时派的', status: 'backlog' });
});

test('主机不在线：本机照常，派发先记在本机，执行设备的事件攒着，主机回来后都补上', async () => {
  const { a, b, org, projectId, bId } = await pair();
  const c = await boot();
  await must(joinOrg(c, org, '周衡'));
  // 丙先派一个任务给乙，这时主机在线
  const first = (await must<{ taskId: string }>(dispatch(c, bId, projectId, '主机在线时派的'))).taskId;
  await until('乙收到了', async () => (await b.client.query('task.get', { taskId: first })).data);

  await a.halt();
  await until('乙和丙都发现主机不在了', async () => !(await stateOf(b)).connected && !(await stateOf(c)).connected);

  // 本机功能照常：乙在自己电脑上把这个任务做到待审阅
  await must(b.client.command('run.start', { taskId: first, prompt: '主机不在的时候干的活' }));
  const ask = await b.waitFor('approval.requested', (e) => e.payload.taskId === first, SLOW);
  await must(b.client.command('approval.respond', { sessionId: ask.payload.sessionId, itemId: ask.payload.itemId, decision: 'approve' }));
  await b.waitFor('task.statusChanged', (e) => e.payload.taskId === first && e.payload.to === 'in_review', SLOW);
  // 丙看到的是上次同步的内容
  expect(await orgTask(c, first)).toMatchObject({ task: { status: 'backlog' } });

  // 丙再派一个：发不出去，先记在本机
  const second = (await must<{ taskId: string }>(dispatch(c, bId, projectId, '主机不在时派的'))).taskId;
  expect(await orgTask(c, second)).toMatchObject({ delivery: 'outbox' });
  expect(await stateOf(c)).toMatchObject({ connected: false, outbox: 1 });
  // 连不上主机时不知道别的设备在不在线：不拿上次同步的状态当现在的
  expect((await stateOf(c)).devices.every((d) => !d.online)).toBe(true);
  // 对别的设备上的任务做操作，说明主机不在线
  expect(await new RemoteClient(c.client, bId).command('run.cancel', { taskId: first })).toMatchObject({ ok: false, code: 'hub_offline' });

  await a.restart();
  await until('丙攒着的派发送到了乙那里', async () => (await b.client.query('task.get', { taskId: second })).data);
  await until('丙的任务板跟上了', async () => (await orgTask(c, second))?.delivery === 'delivered' && (await stateOf(c)).outbox === 0);
  // 乙在主机不在时做的事补传上去了：丙看到任务已经待审阅，对话也看得到
  await until('丙看到第一个任务待审阅', async () => (await orgTask(c, first))?.task.status === 'in_review');
  const onB = new RemoteClient(c.client, bId);
  const [session] = (await onB.query('session.byTask', { taskId: first })).data;
  const items = (await onB.query('session.items', { sessionId: session!.id })).data;
  expect(items[0]).toMatchObject({ kind: 'user', text: '主机不在的时候干的活' });
  expect(items.find((i) => i.kind === 'approval')).toMatchObject({ state: 'approved' });
  // 在设备上直接做的审批，审计里记在设备主人名下
  await until('审计里有乙批准的记录', async () => (await a.client.query('org.audit', {})).data.some((x) => x.action === 'approval.respond' && x.memberName === '林夏' && x.detail.includes('在设备上')));
});

test('别人派来的任务默认要主人点接受：接受后才建任务；拒绝会告诉发起人；发起人可以撤回', async () => {
  const { a, b, bId, projectId } = await pair({ accept: 'manual' });
  const { taskId } = await must<{ taskId: string }>(dispatch(a, bId, projectId, '等乙接受'));
  expect(await orgTask(a, taskId)).toMatchObject({ delivery: 'pending' });
  // 乙那里还没有这个任务，只是在等他处理
  expect((await b.client.query('task.get', { taskId })).data).toBeNull();
  await b.waitFor('org.incomingChanged', () => true, SLOW);
  expect((await b.client.query('org.incoming', {})).data).toMatchObject([{ taskId, title: '等乙接受', workspaceMode: 'worktree', from: { name: '陈屿' } }]);

  await must(b.client.command('org.accept', { taskId, accept: true }));
  expect((await b.client.query('task.get', { taskId })).data).toMatchObject({ title: '等乙接受', status: 'backlog' });
  expect((await b.client.query('org.incoming', {})).data).toEqual([]);
  await until('甲看到已送达', async () => (await orgTask(a, taskId))?.delivery === 'delivered');

  // 拒绝：甲看到原因，可以把它从任务板上拿掉
  const no = (await must<{ taskId: string }>(dispatch(a, bId, projectId, '乙不想接'))).taskId;
  await until('乙收到了第二个', async () => (await b.client.query('org.incoming', {})).data.length === 1);
  await must(b.client.command('org.accept', { taskId: no, accept: false, reason: '这周排不开' }));
  await until('甲看到被拒绝', async () => (await orgTask(a, no))?.delivery === 'rejected');
  expect(await orgTask(a, no)).toMatchObject({ reason: '这周排不开' });
  expect((await b.client.query('task.get', { taskId: no })).data).toBeNull();
  await must(a.client.command('org.withdraw', { taskId: no }));
  expect(await orgTask(a, no)).toBeUndefined();

  // 撤回还在等的：乙那边不用再处理了
  const gone = (await must<{ taskId: string }>(dispatch(a, bId, projectId, '甲改主意了'))).taskId;
  await until('乙收到了第三个', async () => (await b.client.query('org.incoming', {})).data.some((x) => x.taskId === gone));
  await must(a.client.command('org.withdraw', { taskId: gone }));
  await until('乙那边不用处理了', async () => (await b.client.query('org.incoming', {})).data.length === 0);
  // 已经送达的不能撤回，要在任务里放弃
  expect(await a.client.command('org.withdraw', { taskId })).toMatchObject({ ok: false, code: 'delivered' });
});

test('设备策略把关：不相干的人动不了别人的任务，权限模式、同时运行的个数、谁能答审批都按主人定的来', async () => {
  const { a, b, org, bId, projectId, onB } = await pair({ maxConcurrent: 1 });
  const c = await boot();
  await must(joinOrg(c, org, '周衡'));
  const { taskId } = await must<{ taskId: string }>(dispatch(a, bId, projectId));
  await until('送达', async () => (await orgTask(a, taskId))?.delivery === 'delivered');

  // 丙不是发起人也不是设备主人：只能看，不能操作
  const cOnB = new RemoteClient(c.client, bId);
  expect(await cOnB.command('run.start', { taskId, prompt: '我来开始' })).toMatchObject({ ok: false, code: 'not_permitted' });
  expect((await cOnB.query('task.get', { taskId })).data).toMatchObject({ title: '给登录加重试' });

  // 别人派来的任务默认只能用「每次询问」
  expect(await onB.command('run.start', { taskId, prompt: '开始', permissionMode: 'acceptEdits' })).toMatchObject({ ok: false, code: 'not_permitted', message: expect.stringContaining('每次询问') });
  expect((await b.client.query('task.get', { taskId })).data).toMatchObject({ status: 'backlog' });

  // 乙自己的任务不是组织任务：别人看不了、动不了，也不上组织任务板
  const own = await must<{ taskId: string }>(b.client.command('task.create', { title: '乙自己的事', projectId, workspaceMode: 'in_place' }));
  expect(await onB.command('run.start', { taskId: own.taskId, prompt: '开始' })).toMatchObject({ ok: false, code: 'not_permitted' });
  await expect(onB.query('workspace.changes', { taskId: own.taskId })).rejects.toThrow(/不是组织派到这台设备上的/);
  expect((await tasksOf(a)).map((t) => t.task.id)).toEqual([taskId]);

  // 只能转发任务相关的那一组命令；建任务只能走派发
  expect(await onB.command('project.add', { path: '/tmp' })).toMatchObject({ ok: false, code: 'not_relayable' });
  expect(await onB.command('task.create', { title: '绕过接受' })).toMatchObject({ ok: false, code: 'not_relayable' });

  // 开始第一个；乙规定别人的任务同时只能跑一个，第二个开始不了
  await must(onB.command('run.start', { taskId, prompt: '开始' }));
  const asked = await b.waitFor('approval.requested', (e) => e.payload.taskId === taskId, SLOW);
  const second = (await must<{ taskId: string }>(dispatch(a, bId, projectId, '第二个'))).taskId;
  expect(await onB.command('run.start', { taskId: second, prompt: '也开始' })).toMatchObject({ ok: false, code: 'not_permitted', message: expect.stringContaining('最多跑 1 个') });

  // 乙收紧成只有自己能答审批：甲答不了，乙在自己电脑上答。
  // 先等甲的待处理里确实有它、之前的刷新都落定：要验证的是乙的策略一改，甲的待处理跟着变，而不是碰巧赶上别的刷新
  await until('甲的待处理里有这个审批', async () => (await a.client.query('org.pending', {})).data.some((p) => p.item.id === asked.payload.itemId));
  await new Promise((r) => setTimeout(r, 300));
  await must(b.client.command('org.setPolicy', { approvals: 'owner' }));
  const answer = { sessionId: asked.payload.sessionId, itemId: asked.payload.itemId, decision: 'approve' as const };
  expect(await onB.command('approval.respond', answer)).toMatchObject({ ok: false, code: 'not_permitted' });
  await until('甲的待处理里不再有它', async () => (await a.client.query('org.pending', {})).data.length === 0);
  expect(await b.client.command('approval.respond', answer)).toMatchObject({ ok: true });
  await until('做完了', async () => (await orgTask(a, taskId))?.task.status === 'in_review');

  // 甲放弃第二个：乙那边的任务标为已取消
  expect(await onB.command('run.cancel', { taskId: second })).toMatchObject({ ok: true });
  await until('第二个已取消', async () => (await orgTask(a, second))?.task.status === 'cancelled');
});

test('自己的另一台设备：用「加我的设备」的邀请码加入，算在自己名下，直接就能派', async () => {
  const a = await boot();
  const a2 = await boot();
  const org = await found(a);
  const mine = await must<{ code: string; forMember: string; usesLeft: number }>(a.client.command('org.invite', { forMe: true }));
  expect(mine).toMatchObject({ forMember: (await stateOf(a)).me!.memberId, usesLeft: 1 });
  // 填的名字不算数，用的是邀请码主人的
  await must(joinOrg(a2, { ...org, code: mine.code }, '随便填的'));
  expect(await stateOf(a2)).toMatchObject({ me: { name: '陈屿', role: 'owner', memberId: (await stateOf(a)).me!.memberId } });
  await until('一个成员、两台设备', async () => {
    const s = await stateOf(a);
    return s.members.length === 1 && s.devices.length === 2;
  });
  // 这种邀请码只能用一次
  const a3 = await boot();
  expect(await joinOrg(a3, { ...org, code: mine.code }, '再来一台')).toMatchObject({ ok: false, code: 'bad_code' });

  // 策略还是默认的（只有主人能派、要点接受），主人自己从另一台设备派来的不受这些限制
  const repo = makeRepo();
  const { projectId } = await must<{ projectId: string }>(a2.client.command('project.add', { path: repo }));
  const a2Id = (await stateOf(a2)).me!.deviceId;
  await until('看到另一台设备上的项目', async () => (await stateOf(a)).devices.find((d) => d.id === a2Id)?.projects.length === 1);
  const { taskId } = await must<{ taskId: string }>(dispatch(a, a2Id, projectId, '在我的另一台电脑上做'));
  expect(await orgTask(a, taskId)).toMatchObject({ delivery: 'delivered' });
  expect((await a2.client.query('task.get', { taskId })).data).toMatchObject({ title: '在我的另一台电脑上做' });
  // 派给本机就是普通的新建任务
  const local = await must<{ taskId: string }>(a.client.command('org.dispatch', { deviceId: (await stateOf(a)).me!.deviceId, title: '本机的' }));
  expect((await a.client.query('task.get', { taskId: local.taskId })).data).toMatchObject({ title: '本机的', status: 'backlog' });
});

test('移除设备、退出组织、解散组织', async () => {
  const { a, b, org, bId, projectId } = await pair();
  const c = await boot();
  await must(joinOrg(c, org, '周衡'));
  const cState = await stateOf(c);
  const { taskId } = await must<{ taskId: string }>(dispatch(a, bId, projectId, '留在乙那里的任务'));
  await until('送达', async () => (await b.client.query('task.get', { taskId })).data);

  // 成员不能移除别人的设备；所有者可以。被移除的设备自己回到「只在本机」，任务都留着
  expect(await c.client.command('org.removeDevice', { deviceId: bId })).toMatchObject({ ok: false, code: 'not_permitted' });
  await must(a.client.command('org.removeDevice', { deviceId: bId }));
  await until('乙回到只在本机', async () => (await stateOf(b)).org === null);
  expect((await b.client.query('task.get', { taskId })).data).toMatchObject({ title: '留在乙那里的任务' });
  await until('甲那边没有乙的设备了', async () => !(await stateOf(a)).devices.some((d) => d.id === bId));
  // 它之前的身份再也连不上；要回来得重新拿邀请码加入
  const again = await must<{ code: string }>(a.client.command('org.invite', {}));
  await must(joinOrg(b, { ...org, code: again.code }, '林夏'));
  expect((await stateOf(b)).me!.deviceId).not.toBe(bId);

  // 丙自己退出
  await must(c.client.command('org.leave', {}));
  expect((await stateOf(c)).org).toBeNull();
  await until('甲那边没有丙的设备了', async () => !(await stateOf(a)).devices.some((d) => d.id === cState.me!.deviceId));

  // 主机退出等于解散：不明确说解散就不做
  expect(await a.client.command('org.leave', {})).toMatchObject({ ok: false, code: 'is_host' });
  expect(existsSync(join(a.dataDir, 'hub.db'))).toBe(true);
  await must(a.client.command('org.leave', { dissolve: true }));
  expect((await stateOf(a)).org).toBeNull();
  expect(existsSync(join(a.dataDir, 'hub.db'))).toBe(false);
  // 解散之后主机可以重新创建
  expect(await a.client.command('org.create', { name: '新的组织', memberName: '陈屿' })).toMatchObject({ ok: true });
});

test('连接的两头都要验明身份；局域网里能发现组织', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'amotask-hub-'));
  dirs.push(dataDir);
  const report: DeviceReport = { name: '主机', platform: 'darwin', version: '0', agents: [], projects: [] };
  const owner = newIdentity();
  const made = createOrg(dataDir, { orgName: '星图工作室', memberName: '陈屿', device: { publicKey: owner.publicKey, report } });
  const hub = await startHub({ dataDir, bind: '127.0.0.1', port: 0, discoveryPort: 0 });
  try {
    const address = `127.0.0.1:${hub.port}`;
    const attempt = (o: { deviceId: string; privateKey: string; hubKey: string }) =>
      new Promise<{ connected: boolean; code?: string }>((resolve) => {
        const link = connectHub({ address, ...o, onRequest: async () => ({}), onNotice: () => {}, onStatus: (connected, problem) => {
          link.close();
          resolve({ connected, code: problem?.code });
        } });
      });
    // 登记过的设备、对的密钥：连得上
    expect(await attempt({ deviceId: made.deviceId, privateKey: owner.privateKey, hubKey: made.hubKey })).toEqual({ connected: true, code: undefined });
    // 没登记过的设备
    expect(await attempt({ deviceId: 'dev_nobody', privateKey: owner.privateKey, hubKey: made.hubKey })).toMatchObject({ connected: false, code: 'removed' });
    // 冒充一台登记过的设备，但没有它的私钥
    expect(await attempt({ deviceId: made.deviceId, privateKey: newIdentity().privateKey, hubKey: made.hubKey })).toMatchObject({ connected: false, code: 'bad_signature' });
    // 对面不是当初加入的那台主机（公钥对不上）：设备这边不连
    expect(await attempt({ deviceId: made.deviceId, privateKey: owner.privateKey, hubKey: newIdentity().publicKey })).toMatchObject({ connected: false, code: 'bad_hub' });

    const seen = await discoverHubs({ port: hub.discoveryPort!, targets: ['127.0.0.1'], lan: false, timeoutMs: 400 });
    expect(seen).toEqual([{ orgId: made.orgId, orgName: '星图工作室', hostName: expect.any(String), members: 1, address }]);
  } finally {
    await hub.close();
  }
});
