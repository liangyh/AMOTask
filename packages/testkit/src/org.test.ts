import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { createOrg, hubFile, startHub } from '@amotask/hub';
import { openDb } from '@amotask/kernel';
import { RemoteClient, type CommandResult, type DeviceReport, type OrgState } from '@amotask/protocol';
import { newIdentity } from '@amotask/protocol/node';
import { applyHub, connectHub, discoverHubs, sweepTargets } from '@amotask/transports';
import { EventQueue, createFakeAdapter, type AgentAdapter, type AgentEvent } from '@amotask/agent-adapters';
import { createTestHost, type TestHost } from './index';

// M3 组网：几台真的 Host（各有各的数据目录），在回环地址上用真的连接组成一个组织。
// 创建、申请加入和批准、派发、远程对话和审批、收尾、设备策略、排队和补传、审计，都只用命令和查询来验证。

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
  // Host 停下的时候，它为了上报项目而起的 git 可能还没退出（重启后一连上主机就会查一遍项目的 git 情况）。
  // Windows 上这种进程占着仓库目录，这时删会报 EPERM：隔一会儿再试，等它退出
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 });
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

const requestsOf = async (h: TestHost) => (await h.client.query('org.requests', {})).data;

// 一台设备创建组织，返回主机地址
async function found(h: TestHost, memberName = '陈屿') {
  const r = await must<{ orgId: string }>(h.client.command('org.create', { name: '星图工作室', memberName }));
  return { orgId: r.orgId, address: (await stateOf(h)).hubAddress, host: h };
}
type Org = Awaited<ReturnType<typeof found>>;
const applyTo = (h: TestHost, org: { address: string }, memberName: string) => h.client.command('org.join', { address: org.address, memberName });
const requestFrom = async (approver: TestHost, memberName: string): Promise<string> => {
  let id = '';
  await until(`收到「${memberName}」的加入申请`, async () => (id = (await requestsOf(approver)).find((x) => x.memberName === memberName)?.id ?? ''));
  return id;
};
const inOrg = (h: TestHost) => until('进了组织并连上主机', async () => {
  const st = await stateOf(h);
  return !!st.org && st.connected;
});
// 申请加入，主机上的所有者批准，等申请的那台设备进了组织
async function joinOrg(h: TestHost, org: Org, memberName: string): Promise<CommandResult> {
  const r = await applyTo(h, org, memberName);
  if (!r.ok) return r;
  await must(org.host.client.command('org.resolveRequest', { requestId: await requestFrom(org.host, memberName), approve: true }));
  await inOrg(h);
  return r;
}
const allow = (h: TestHost, policy: Record<string, unknown> = {}) => must(h.client.command('org.setPolicy', { dispatch: 'org', accept: 'auto', ...policy }));

// 常用的场面：甲创建组织，乙加入并设成「全组织都能派、自动接受」，乙那边有一个 git 项目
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
    return d?.projects.some((p) => p.id === projectId) && d.policy.accept === (policy.accept ?? 'auto');
  });
  return { a, b, org, repo, projectId, bId, onB: new RemoteClient(a.client, bId) };
}
const dispatch = (from: TestHost, deviceId: string, projectId: string, title = '给登录加重试') =>
  from.client.command('org.dispatch', { deviceId, title, projectId, workspaceMode: 'worktree', agent: 'fake' });

test('创建组织，另一台设备申请加入、所有者批准：两边都看到成员、设备、在线状态和上报的能力', async () => {
  const a = await boot();
  const b = await boot();
  const org = await found(a);
  expect(await stateOf(a)).toMatchObject({ org: { name: '星图工作室' }, me: { name: '陈屿', role: 'owner' }, isHost: true, connected: true, application: null });

  // 乙填上名字发出申请：还不算加入，等批准
  expect(await applyTo(b, org, '林夏')).toMatchObject({ ok: true, data: { orgName: '星图工作室', state: 'pending' } });
  const waiting = await stateOf(b);
  expect(waiting).toMatchObject({ org: null, application: { orgId: org.orgId, orgName: '星图工作室', memberName: '林夏', state: 'pending' } });
  expect((await stateOf(a)).members).toHaveLength(1);
  // 甲那边看到申请：谁、哪台设备，核对码和乙那边显示的一样
  const requestId = await requestFrom(a, '林夏');
  expect(await requestsOf(a)).toMatchObject([{ id: requestId, memberName: '林夏', deviceName: expect.any(String), code: waiting.application!.code }]);
  expect(waiting.application!.code).toMatch(/^\d{6}$/);
  // 乙等着的时候又点了一次申请：还是那一个申请
  expect(await applyTo(b, org, '林夏')).toMatchObject({ ok: true, data: { state: 'pending' } });
  expect(await requestsOf(a)).toHaveLength(1);

  // 甲批准：乙自己就进来了，不用再做什么
  await must(a.client.command('org.resolveRequest', { requestId, approve: true }));
  await inOrg(b);
  expect(await requestsOf(a)).toEqual([]);
  const sb = await stateOf(b);
  expect(sb).toMatchObject({ org: { id: org.orgId }, me: { name: '林夏', role: 'member' }, isHost: false, connected: true, application: null });
  // 新设备的默认策略（D27、D28）：组织里的成员都能派、全部项目、权限模式不限，但来了任务要主人点接受
  expect(sb.policy).toEqual({ dispatch: 'org', members: [], projects: 'all', permission: 'any', accept: 'manual', maxConcurrent: 2, approvals: 'both' });
  // 一项一项地改：后改的不能把先改的盖回默认值（以前每改一项，别的项都被默认值盖掉，看起来就是「保存不上」）
  await must(b.client.command('org.setPolicy', { dispatch: 'owner' }));
  await must(b.client.command('org.setPolicy', { permission: 'ask' }));
  await must(b.client.command('org.setPolicy', { maxConcurrent: 4 }));
  expect((await stateOf(b)).policy).toEqual({ dispatch: 'owner', members: [], projects: 'all', permission: 'ask', accept: 'manual', maxConcurrent: 4, approvals: 'both' });
  // 重启之后还在，主机那边看到的也一样
  await b.halt();
  await b.restart();
  await inOrg(b);
  expect((await stateOf(b)).policy).toMatchObject({ dispatch: 'owner', permission: 'ask', maxConcurrent: 4 });
  await until('甲看到乙改过的策略', async () => {
    const p = (await stateOf(a)).devices.find((d) => d.id === sb.me!.deviceId)?.policy;
    return p?.dispatch === 'owner' && p.permission === 'ask' && p.maxConcurrent === 4;
  });
  // 不认识的值不收，原来的不变
  expect(await b.client.command('org.setPolicy', { maxConcurrent: 0 })).toMatchObject({ ok: false });
  expect((await stateOf(b)).policy).toMatchObject({ maxConcurrent: 4 });
  await must(b.client.command('org.setPolicy', { dispatch: 'org', permission: 'any', maxConcurrent: 2 }));
  // 处理过的申请不能再处理一次
  expect(await a.client.command('org.resolveRequest', { requestId, approve: true })).toMatchObject({ ok: false, code: 'not_found' });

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

test('申请要批准才算数：拒绝、撤回、重新申请；成员批不了别人，只能认自己的设备', async () => {
  const a = await boot();
  const b = await boot();
  const c = await boot();
  const org = await found(a);
  expect(await applyTo(b, { address: '127.0.0.1:1' }, '林夏')).toMatchObject({ ok: false, code: 'unreachable' });
  expect(await stateOf(b)).toMatchObject({ org: null, application: null });

  // 拒绝：乙那边看到被拒绝了，不在组织里；点掉之后可以重新申请
  await must(applyTo(b, org, '林夏'));
  await must(a.client.command('org.resolveRequest', { requestId: await requestFrom(a, '林夏'), approve: false }));
  await until('乙看到申请被拒绝', async () => (await stateOf(b)).application?.state === 'rejected');
  expect((await stateOf(b)).org).toBeNull();
  expect(await requestsOf(a)).toEqual([]);
  await must(b.client.command('org.cancelJoin', {}));
  expect((await stateOf(b)).application).toBeNull();

  // 撤回：乙重新申请后改了主意，甲那边的申请跟着没了
  await must(applyTo(b, org, '林夏'));
  await requestFrom(a, '林夏');
  await must(b.client.command('org.cancelJoin', {}));
  await until('甲那边的申请没了', async () => (await requestsOf(a)).length === 0);
  expect(await stateOf(b)).toMatchObject({ org: null, application: null });

  // 乙第三次申请，这回批准。乙是普通成员：看得到丙的申请，但批准不了、也拒绝不了
  expect(await joinOrg(b, org, '林夏')).toMatchObject({ ok: true });
  await must(applyTo(c, org, '周衡'));
  const requestId = await requestFrom(b, '周衡');
  expect(await b.client.command('org.resolveRequest', { requestId, approve: true })).toMatchObject({ ok: false, code: 'not_permitted' });
  expect(await b.client.command('org.resolveRequest', { requestId, approve: false })).toMatchObject({ ok: false, code: 'not_permitted' });
  expect((await stateOf(c)).org).toBeNull();
  // 甲把乙设成管理员，乙就能批准了
  await must(a.client.command('org.setRole', { memberId: (await stateOf(b)).me!.memberId, role: 'admin' }));
  await must(b.client.command('org.resolveRequest', { requestId, approve: true }));
  await inOrg(c);
  expect(await stateOf(c)).toMatchObject({ me: { name: '周衡', role: 'member' } });

  // 审计里有申请、拒绝和批准
  const audit = (await a.client.query('org.audit', {})).data;
  expect(audit.find((x) => x.action === 'request.rejected')).toMatchObject({ memberName: '陈屿', detail: expect.stringContaining('林夏') });
  expect(audit.filter((x) => x.action === 'member.joined').map((x) => x.memberName)).toEqual(['林夏', '陈屿']);
  expect(audit.some((x) => x.action === 'request.created')).toBe(true);
});

test('申请发出后重启了 Host：接着等，批准后照样加入', async () => {
  const a = await boot();
  const b = await boot();
  const org = await found(a);
  await must(applyTo(b, org, '林夏'));
  const requestId = await requestFrom(a, '林夏');
  await b.halt();
  await must(a.client.command('org.resolveRequest', { requestId, approve: true }));
  await b.restart();
  await inOrg(b);
  expect(await stateOf(b)).toMatchObject({ org: { id: org.orgId }, me: { name: '林夏' } });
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

  // 乙收紧成只有自己能派：甲派不了，理由说得明白
  await must(b.client.command('org.setPolicy', { dispatch: 'owner' }));
  await until('甲看到乙收紧了', async () => (await stateOf(a)).devices.find((d) => d.id === bId)?.policy.dispatch === 'owner');
  expect(await dispatch(a, bId, projectId)).toMatchObject({ ok: false, code: 'not_permitted', message: expect.stringContaining('只接受它的主人') });
  expect(await tasksOf(a)).toEqual([]);
  await allow(b);
  await until('甲看到乙放开了', async () => (await stateOf(a)).devices.find((d) => d.id === bId)?.policy.accept === 'auto');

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
  expect(did('member.joined')).toMatchObject({ memberName: '陈屿', detail: expect.stringContaining('林夏') }); // 记在批准的人名下
  // 没成的派发不留任务，也不算派发过
  expect(audit.filter((x) => x.action === 'task.dispatched')).toHaveLength(1);
});

test('执行设备不在线时任务排队，上线后能用同一命令号重试且只执行一次', async () => {
  const { a, b, bId, projectId, onB } = await pair();
  await b.halt();
  await until('甲看到乙离线', async () => (await stateOf(a)).devices.find((d) => d.id === bId)?.online === false);

  const { taskId } = await must<{ taskId: string }>(dispatch(a, bId, projectId, '离线时派的'));
  expect(await orgTask(a, taskId)).toMatchObject({ delivery: 'queued', task: { title: '离线时派的', status: 'backlog' } });
  // 乙不在线，对它的操作发不过去，说明原因
  const start = () => onB.command('run.start', { taskId, prompt: '开始' }, 'retry-start');
  expect(await start()).toMatchObject({ ok: false, code: 'device_offline' });

  await b.restart();
  await until('任务送到了乙那里', async () => (await orgTask(a, taskId))?.delivery === 'delivered');
  expect((await b.client.query('task.get', { taskId })).data).toMatchObject({ title: '离线时派的', status: 'backlog' });
  // 不能命中甲那里缓存的离线错误，也不能在乙那里再次执行已收到的命令。
  expect(await start()).toMatchObject({ ok: true });
  expect(await start()).toMatchObject({ ok: true });
  expect((await b.client.query('session.byTask', { taskId })).data).toHaveLength(1);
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
  const { a, b, org, bId, projectId, onB } = await pair({ maxConcurrent: 1, permission: 'ask' });
  const c = await boot();
  await must(joinOrg(c, org, '周衡'));
  const { taskId } = await must<{ taskId: string }>(dispatch(a, bId, projectId));
  await until('送达', async () => (await orgTask(a, taskId))?.delivery === 'delivered');

  // 丙不是发起人也不是设备主人：只能看，不能操作
  const cOnB = new RemoteClient(c.client, bId);
  expect(await cOnB.command('run.start', { taskId, prompt: '我来开始' })).toMatchObject({ ok: false, code: 'not_permitted' });
  expect((await cOnB.query('task.get', { taskId })).data).toMatchObject({ title: '给登录加重试' });

  // 乙规定别人派来的任务只能用「每次询问」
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

test('换 agent：能操作任务的人（发起人、设备主人）都能给别的设备上的任务换，不相干的人不行', async () => {
  // 乙的电脑上装了两个 agent
  const second: AgentAdapter = {
    id: 'second', label: '第二个 agent',
    capabilities: { needsProject: false, questions: false, resume: false, steer: false },
    probe: async () => ({ installed: true }),
    async start() {
      const q = new EventQueue<AgentEvent>();
      q.push({ type: 'message', ref: 'm1', text: '第二个 agent 接手了', done: true });
      q.push({ type: 'turn', outcome: 'done' });
      return { events: q, send: async () => {}, respond: async () => {}, answer: async () => {}, interrupt: async () => {}, dispose: async () => q.end() };
    },
  };
  const a = await boot();
  const b = await createTestHost({ adapters: [createFakeAdapter({ delayMs: 0 }), second] });
  hosts.push(b);
  const c = await boot();
  const org = await found(a);
  await must(joinOrg(b, org, '林夏'));
  await must(joinOrg(c, org, '周衡'));
  await allow(b);
  const bId = (await stateOf(b)).me!.deviceId;
  await until('甲看到乙的两个 agent', async () => (await stateOf(a)).devices.find((d) => d.id === bId)?.agents.filter((x) => x.installed).length === 2);
  const onB = new RemoteClient(a.client, bId);

  const { taskId } = await must<{ taskId: string }>(a.client.command('org.dispatch', { deviceId: bId, title: '换个 agent 试试', agent: 'fake' }));
  await until('送达', async () => (await orgTask(a, taskId))?.delivery === 'delivered');
  // 不相干的丙换不了
  expect(await new RemoteClient(c.client, bId).command('run.switchAgent', { taskId, agent: 'second' })).toMatchObject({ ok: false, code: 'not_permitted' });
  // 乙的电脑上没有的 agent 换不了
  expect(await onB.command('run.switchAgent', { taskId, agent: 'nope' })).toMatchObject({ ok: false, code: 'unknown_agent' });
  // 发起人甲在任务还没开始时换：只是换一个，什么都不发
  expect(await onB.command('run.switchAgent', { taskId, agent: 'second' })).toEqual({ ok: true, data: {} });
  await until('任务板上显示换了', async () => (await orgTask(a, taskId))?.task.agent === 'second');
  expect((await b.client.query('session.byTask', { taskId })).data).toEqual([]);

  // 开始之后，发起人再换回去：要带交接的话，新的 agent 在乙那里接着做
  await must(onB.command('run.start', { taskId, prompt: '先让第二个 agent 做' }));
  await until('第二个 agent 做完一轮', async () => (await orgTask(a, taskId))?.task.status === 'in_review');
  expect(await onB.command('run.switchAgent', { taskId, agent: 'fake' })).toMatchObject({ ok: false, code: 'no_prompt' });
  expect(await onB.command('run.switchAgent', { taskId, agent: 'fake', prompt: '接着前面的做' })).toEqual({ ok: true, data: {} });
  await until('换回了演示 agent，又在干活', async () => {
    const t = await orgTask(a, taskId);
    return t?.task.agent === 'fake' && ['running', 'needs_input'].includes(t.task.status);
  });
  const sessions = (await onB.query('session.byTask', { taskId })).data;
  expect(sessions.map((x) => x.agent)).toEqual(['second', 'fake']);
  // 设备主人乙在自己电脑上当然也能换
  expect(await b.client.command('run.switchAgent', { taskId, agent: 'second', prompt: '主人换回来' })).toEqual({ ok: true, data: {} });
  // 审计里记着是谁换的
  await until('审计里有换 agent 的记录', async () => (await a.client.query('org.audit', {})).data.some((x) => x.action === 'run.switchAgent' && x.memberName === '陈屿'));
});

test('协作成员：发起人和设备主人能把人加进任务；加进来的人能对话、答审批、换 agent，开始、收尾、放弃不行；让不让加由设备的策略定', async () => {
  const { a, b, org, bId, projectId, onB } = await pair();
  const c = await boot();
  await must(joinOrg(c, org, '周衡'));
  const [aMe, bMe, cMe] = [(await stateOf(a)).me!.memberId, (await stateOf(b)).me!.memberId, (await stateOf(c)).me!.memberId];
  const cOnB = new RemoteClient(c.client, bId);
  const add = (h: TestHost, taskId: string, memberId: string) => h.client.command('org.addParticipant', { taskId, memberId });
  const remove = (h: TestHost, taskId: string, memberId: string) => h.client.command('org.removeParticipant', { taskId, memberId });
  const joined = async (h: TestHost, taskId: string) => (await orgTask(h, taskId))?.participants;

  const { taskId } = await must<{ taskId: string }>(dispatch(a, bId, projectId));
  await until('送达', async () => (await orgTask(a, taskId))?.delivery === 'delivered');
  await until('丙看到这个任务', async () => (await orgTask(c, taskId))?.delivery === 'delivered');
  expect(await joined(a, taskId)).toEqual([]);

  // 不相干的丙不能把自己加进来；发起人和设备主人本来就能操作，不用加；不在组织里的人加不了
  expect(await add(c, taskId, cMe)).toMatchObject({ ok: false, code: 'not_permitted' });
  expect(await add(a, taskId, aMe)).toMatchObject({ ok: false, code: 'bad_request' });
  expect(await add(a, taskId, bMe)).toMatchObject({ ok: false, code: 'bad_request' });
  expect(await add(a, taskId, 'mem_nobody')).toMatchObject({ ok: false, code: 'not_found' });

  // 发起人甲把丙加进来：三台设备的任务板上都看得到，重复加不出错
  expect(await add(a, taskId, cMe)).toEqual({ ok: true, data: {} });
  expect(await add(a, taskId, cMe)).toEqual({ ok: true, data: {} });
  for (const h of [a, b, c]) await until('任务板上有协作成员', async () => (await joined(h, taskId))?.join() === cMe);

  // 第一条需求还是发起人发（D10）：协作成员开始不了，也换不了还没开始的任务以外的东西
  expect(await cOnB.command('run.start', { taskId, prompt: '我来开始' })).toMatchObject({ ok: false, code: 'not_permitted', message: expect.stringContaining('协作成员') });
  await must(onB.command('run.start', { taskId, prompt: '登录接口偶发 502，加上重试' }));
  const asked = await b.waitFor('approval.requested', (e) => e.payload.taskId === taskId, SLOW);
  const { sessionId, itemId } = asked.payload;

  // 轮到丙答的审批出现在他的「等我处理」里，他批准了，agent 接着干
  await until('丙的待处理里有这个审批', async () => (await c.client.query('org.pending', {})).data.some((p) => p.item.id === itemId));
  expect(await cOnB.command('approval.respond', { sessionId, itemId, decision: 'approve' })).toEqual({ ok: true, data: {} });
  await until('做完一轮', async () => (await orgTask(a, taskId))?.task.status === 'in_review');

  // 丙在任务里说话；乙在自己电脑上也说一句。每句话记着是谁说的：经主机发来的记成员，在执行设备上发的不记（就是设备主人）
  expect(await cOnB.command('session.send', { sessionId, text: '顺便把超时也调一下' })).toEqual({ ok: true, data: {} });
  await until('丙这句说完了', async () => (await orgTask(a, taskId))?.task.status === 'in_review' && (await onB.query('session.items', { sessionId })).data.some((i) => i.kind === 'agent' && i.text.includes('顺便把超时也调一下')));
  await must(b.client.command('session.send', { sessionId, text: '主人补一句' }));
  await until('主机上有这三句话', async () => (await onB.query('session.items', { sessionId })).data.filter((i) => i.kind === 'user').length === 3);
  const said = (await onB.query('session.items', { sessionId })).data.filter((i) => i.kind === 'user');
  expect(said.map((i) => [i.text, i.kind === 'user' ? i.by : null])).toEqual([['登录接口偶发 502，加上重试', aMe], ['顺便把超时也调一下', cMe], ['主人补一句', undefined]]);

  // 换 agent 轮得到协作成员（这里换一个没有的，过了权限这一关才会说没有这个 agent）；收尾、放弃、改名、归档不行
  expect(await cOnB.command('run.switchAgent', { taskId, agent: 'nope', prompt: '接着做' })).toMatchObject({ ok: false, code: 'unknown_agent' });
  for (const denied of [
    await cOnB.command('run.finish', { taskId, action: 'keep' }),
    await cOnB.command('run.cancel', { taskId }),
    await cOnB.command('task.update', { taskId, title: '我改个名' }),
    await cOnB.command('run.restart', { taskId }),
  ]) expect(denied).toMatchObject({ ok: false, code: 'not_permitted', message: expect.stringContaining('协作成员') });
  expect((await b.client.query('task.get', { taskId })).data).toMatchObject({ status: 'in_review', title: '给登录加重试' });

  // 乙收紧成审批只有主人能答：协作成员和发起人一样答不了
  const second = (await must<{ taskId: string }>(dispatch(a, bId, projectId, '第二个'))).taskId;
  await until('第二个送达', async () => (await orgTask(a, second))?.delivery === 'delivered');
  await must(add(a, second, cMe));
  await must(onB.command('run.start', { taskId: second, prompt: '开始第二个' }));
  const asked2 = (await b.waitFor('approval.requested', (e) => e.payload.taskId === second, SLOW)).payload;
  await until('丙的待处理里有第二个的审批', async () => (await c.client.query('org.pending', {})).data.some((p) => p.item.id === asked2.itemId));
  await must(b.client.command('org.setPolicy', { approvals: 'owner' }));
  await until('丙的待处理里不再有它', async () => (await c.client.query('org.pending', {})).data.length === 0);
  expect(await cOnB.command('approval.respond', { sessionId: asked2.sessionId, itemId: asked2.itemId, decision: 'approve' })).toMatchObject({ ok: false, code: 'not_permitted' });
  await must(b.client.command('approval.respond', { sessionId: asked2.sessionId, itemId: asked2.itemId, decision: 'approve' }));

  // 丙自己退出协作：之后就只能看了
  expect(await remove(c, taskId, cMe)).toEqual({ ok: true, data: {} });
  await until('任务板上没有协作成员了', async () => (await joined(a, taskId))?.length === 0);
  expect(await cOnB.command('session.send', { sessionId, text: '还能说话吗' })).toMatchObject({ ok: false, code: 'not_permitted' });
  expect((await cOnB.query('session.items', { sessionId })).data.length).toBeGreaterThan(0);

  // 让不让加由设备的派发策略定：乙只接受自己派的任务时，发起人加不了人，设备主人自己可以加
  await must(b.client.command('org.setPolicy', { dispatch: 'owner' }));
  expect(await add(a, taskId, cMe)).toMatchObject({ ok: false, code: 'not_permitted', message: expect.stringContaining('主人') });
  expect(await add(b, taskId, cMe)).toEqual({ ok: true, data: {} });
  await until('主人加的也算数', async () => (await joined(a, taskId))?.join() === cMe);
  // 发起人和设备主人都能移除
  expect(await remove(a, taskId, cMe)).toEqual({ ok: true, data: {} });
  // 只允许指定成员派任务时：名单里的人才加得进来
  await must(b.client.command('org.setPolicy', { dispatch: 'members', members: [aMe] }));
  expect(await add(a, taskId, cMe)).toMatchObject({ ok: false, code: 'not_permitted' });
  await must(b.client.command('org.setPolicy', { dispatch: 'members', members: [aMe, cMe] }));
  expect(await add(a, taskId, cMe)).toEqual({ ok: true, data: {} });
  expect(await cOnB.command('session.send', { sessionId, text: '我又回来了' })).toEqual({ ok: true, data: {} });

  // 加人、移除都记进审计
  const log = (await a.client.query('org.audit', {})).data.filter((x) => x.taskId === taskId);
  expect(log.filter((x) => x.action === 'task.participantAdded').map((x) => x.memberName)).toEqual(expect.arrayContaining(['陈屿', '林夏']));
  expect(log.some((x) => x.action === 'task.participantRemoved' && x.memberName === '周衡' && x.detail.includes('退出'))).toBe(true);

  // 丙退出组织：不再是任何任务的协作成员
  await must(c.client.command('org.leave', {}));
  await until('两个任务都没有协作成员了', async () => (await joined(a, taskId))?.length === 0 && (await joined(a, second))?.length === 0);
});

test('自己的另一台设备：申请后由自己认领，算在自己名下，直接就能派', async () => {
  const a = await boot();
  const b = await boot();
  const b2 = await boot();
  const org = await found(a);
  await must(joinOrg(b, org, '林夏'));
  // 乙的另一台电脑来申请：乙是普通成员，但可以认成自己的设备。申请里填的名字不算数，用的是乙的
  await must(applyTo(b2, org, '随便填的'));
  await must(b.client.command('org.resolveRequest', { requestId: await requestFrom(b, '随便填的'), approve: true, asMine: true }));
  await inOrg(b2);
  const me = (await stateOf(b)).me!;
  expect(await stateOf(b2)).toMatchObject({ me: { name: '林夏', role: 'member', memberId: me.memberId } });
  await until('两个成员、三台设备', async () => {
    const st = await stateOf(a);
    return st.members.length === 2 && st.devices.length === 3;
  });
  // 另一台设备收紧成只有主人能派、要点接受：主人自己从另一台设备派来的不受这些限制
  await must(b2.client.command('org.setPolicy', { dispatch: 'owner', accept: 'manual' }));
  const repo = makeRepo();
  const { projectId } = await must<{ projectId: string }>(b2.client.command('project.add', { path: repo }));
  const b2Id = (await stateOf(b2)).me!.deviceId;
  await until('看到另一台设备上的项目和策略', async () => {
    const d = (await stateOf(b)).devices.find((x) => x.id === b2Id);
    return d?.projects.length === 1 && d.policy.dispatch === 'owner';
  });
  const { taskId } = await must<{ taskId: string }>(dispatch(b, b2Id, projectId, '在我的另一台电脑上做'));
  expect(await orgTask(b, taskId)).toMatchObject({ delivery: 'delivered' });
  expect((await b2.client.query('task.get', { taskId })).data).toMatchObject({ title: '在我的另一台电脑上做' });
  // 别人（哪怕是所有者）就派不了
  expect(await dispatch(a, b2Id, projectId)).toMatchObject({ ok: false, code: 'not_permitted' });
  // 派给本机就是普通的新建任务
  const local = await must<{ taskId: string }>(a.client.command('org.dispatch', { deviceId: (await stateOf(a)).me!.deviceId, title: '本机的' }));
  expect((await a.client.query('task.get', { taskId: local.taskId })).data).toMatchObject({ title: '本机的', status: 'backlog' });
});

test('退出后在本机完成，原设备重新获批后同一张组织任务单补到已完成，之后仍能同步', async () => {
  const { a, b, org, bId, projectId } = await pair();
  const before = (await stateOf(b)).me!;
  const { taskId } = await must<{ taskId: string }>(dispatch(a, bId, projectId));
  await must(b.client.command('run.start', { taskId, prompt: '先做到待审阅' }));
  const { sessionId, itemId } = (await b.waitFor('approval.requested', (e) => e.payload.taskId === taskId, SLOW)).payload;
  await must(b.client.command('approval.respond', { sessionId, itemId, decision: 'approve' }));
  await until('甲看到待审阅', async () => (await orgTask(a, taskId))?.task.status === 'in_review');

  await must(b.client.command('org.leave', {}));
  expect(await tasksOf(b)).toEqual([]);
  await must(b.client.command('run.finish', { taskId, action: 'keep' }));
  expect((await b.client.query('task.get', { taskId })).data?.status).toBe('done');
  expect((await orgTask(a, taskId))?.task.status).toBe('in_review');
  await b.restart();

  // 同名的另一台设备不能认领旧任务。原设备改名回来也是新成员，不恢复旧身份。
  const c = await boot();
  await must(joinOrg(c, org, before.name));
  await until('丙同步了任务板', async () => await orgTask(c, taskId));
  expect((await orgTask(c, taskId))?.deviceId).toBe(bId);
  await must(joinOrg(b, org, '林夏的新名字'));
  const after = (await stateOf(b)).me!;
  expect(after.deviceId).not.toBe(bId);
  expect(after.memberId).not.toBe(before.memberId);
  for (const h of [a, b, c]) {
    await until('同一张单在新设备编号下显示已完成', async () => (await orgTask(h, taskId))?.task.status === 'done');
    expect(await tasksOf(h)).toMatchObject([{ deviceId: after.deviceId, task: { id: taskId, status: 'done' }, delivery: 'delivered', workspace: { status: 'kept' }, waiting: null }]);
  }
  const remote = new RemoteClient(a.client, after.deviceId);
  expect((await remote.query('session.byTask', { taskId })).data).toMatchObject([{ id: sessionId, status: 'closed' }]);
  await must(remote.command('task.archive', { taskId }));
  await until('甲看到归档', async () => (await orgTask(a, taskId))?.task.archived);
  expect((await a.client.query('org.audit', {})).data.filter((x) => x.taskId === taskId && x.action === 'run.finish')).toHaveLength(1);

  await must(b.client.command('org.leave', {}));
  await must(b.client.command('run.deleteTask', { taskId }));
  await b.restart();
  await must(joinOrg(b, org, '林夏'));
  await until('再次离开期间已删除的任务不再留在原组织', async () => !(await orgTask(a, taskId)) && !(await orgTask(c, taskId)));
});

test('旧版本退出时已清掉关联：从本机日志找回原单和会话，补上离开期间的答复，不重复审计', async () => {
  const { a, b, org, bId, projectId } = await pair();
  const { taskId } = await must<{ taskId: string }>(dispatch(a, bId, projectId));
  await must(b.client.command('run.start', { taskId, prompt: '等审批时退出' }));
  const { sessionId, itemId } = (await b.waitFor('approval.requested', (e) => e.payload.taskId === taskId, SLOW)).payload;
  await until('甲看到审批', async () => (await orgTask(a, taskId))?.waiting === 'approval');
  await must(b.client.command('org.leave', {}));
  await must(b.client.command('approval.respond', { sessionId, itemId, decision: 'approve' }));
  await b.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review', SLOW);
  await must(b.client.command('run.finish', { taskId, action: 'keep' }));

  // 模拟旧版留下的数据，只剩事件日志和普通本机任务。
  await b.halt();
  const db = openDb(join(b.dataDir, 'amotask.db'));
  db.exec('DELETE FROM org_sessions; DELETE FROM org_local');
  db.close();
  await b.restart();
  await must(joinOrg(b, org, '林夏'));
  await until('原单已完成，待答已清空', async () => (await orgTask(a, taskId))?.task.status === 'done' && !(await a.client.query('org.pending', {})).data.length);
  const remote = new RemoteClient(a.client, (await stateOf(b)).me!.deviceId);
  expect((await remote.query('session.items', { sessionId })).data.find((x) => x.id === itemId)).toMatchObject({ state: 'approved' });
  await b.restart();
  await inOrg(b);
  await must(b.client.command('task.archive', { taskId }));
  await until('再次连接后仍能同步', async () => (await orgTask(a, taskId))?.task.archived);
  const audit = (await a.client.query('org.audit', {})).data.filter((x) => x.taskId === taskId);
  for (const action of ['approval.respond', 'run.finish']) expect(audit.filter((x) => x.action === action)).toHaveLength(1);
});

test('换组织期间原单和个人任务不能被远程操作；回原组织不接管未接受的单', async () => {
  const { a, b, org, bId, projectId } = await pair({ accept: 'manual' });
  const { taskId } = await must<{ taskId: string }>(dispatch(a, bId, projectId));
  const { taskId: pending } = await must<{ taskId: string }>(dispatch(a, bId, projectId, '不接受'));
  await must(b.client.command('org.accept', { taskId, accept: true }));
  await until('甲看见已接受', async () => (await orgTask(a, taskId))?.delivery === 'delivered');
  await must(b.client.command('org.leave', {}));
  const { taskId: personal } = await must<{ taskId: string }>(b.client.command('task.create', { title: '个人任务', agent: 'fake' }));
  const c = await boot();
  await must(joinOrg(b, await found(c), '林夏'));
  const otherId = (await stateOf(b)).me!.deviceId;
  const remote = new RemoteClient(c.client, otherId);
  await must(b.client.command('run.start', { taskId, prompt: '在本机接着做' }));
  const { sessionId, itemId } = (await b.waitFor('approval.requested', (e) => e.payload.taskId === taskId, SLOW)).payload;
  const outside = { ok: false, code: 'not_permitted', message: expect.stringContaining('不是组织派到这台设备上的') };
  expect(await remote.command('approval.respond', { sessionId, itemId, decision: 'approve' })).toMatchObject(outside);
  for (const id of [taskId, personal]) expect(await remote.command('task.update', { taskId: id, title: '不能改' })).toMatchObject(outside);
  expect(await tasksOf(c)).toEqual([]);
  await must(b.client.command('org.leave', {}));
  await must(joinOrg(b, org, '林夏'));
  await until('新会话和审批只传到原组织', async () => (await orgTask(a, taskId))?.waiting === 'approval');
  const onB = new RemoteClient(a.client, (await stateOf(b)).me!.deviceId);
  await must(onB.command('approval.respond', { sessionId, itemId, decision: 'approve' }));
  await until('重新加入后仍能远程审批', async () => (await orgTask(a, taskId))?.task.status === 'in_review');
  expect(await orgTask(a, pending)).toMatchObject({ delivery: 'pending', deviceId: bId });
  expect((await b.client.query('task.get', { taskId: pending })).data).toBeNull();
  expect(await orgTask(a, personal)).toBeUndefined();
  expect(await onB.command('task.update', { taskId: personal, title: '不能改' })).toMatchObject({ ok: false, code: 'not_permitted' });
});

test('执行设备退出组织后：发起人、所有者和管理员能把它的单子归档收起、放回，别的成员不能；设备重新加入后接回并回到任务板', async () => {
  const { a, b, org, bId, projectId } = await pair();
  const c = await boot();
  await must(joinOrg(c, org, '周衡'));
  const shelve = (h: TestHost, taskId: string, on: boolean) => h.client.command('org.shelve', { taskId, on });

  // 甲派给乙一张，丙也派给乙一张，都做到待审阅
  const mine = (await must<{ taskId: string }>(dispatch(a, bId, projectId, '甲派的'))).taskId;
  const theirs = (await must<{ taskId: string }>(dispatch(c, bId, projectId, '丙派的'))).taskId;
  for (const taskId of [mine, theirs]) {
    await must(b.client.command('run.start', { taskId, prompt: '先做到待审阅' }));
    const { sessionId, itemId } = (await b.waitFor('approval.requested', (e) => e.payload.taskId === taskId, SLOW)).payload;
    await must(b.client.command('approval.respond', { sessionId, itemId, decision: 'approve' }));
    await until('做到待审阅', async () => (await orgTask(a, taskId))?.task.status === 'in_review');
  }

  // 设备还在组织里：不走这条路，照常在任务里操作
  expect(await shelve(a, mine, true)).toMatchObject({ ok: false, code: 'device_present' });

  // 乙退出：两张单子还在任务板上，挂在已经不存在的设备上，谁也操作不了
  await must(b.client.command('org.leave', {}));
  await until('甲看到乙的设备没了', async () => !(await stateOf(a)).devices.some((d) => d.id === bId));
  expect(await orgTask(a, mine)).toMatchObject({ deviceId: bId, shelved: null, task: { archived: false, status: 'in_review' } });
  expect(await new RemoteClient(a.client, bId).command('run.finish', { taskId: mine, action: 'keep' })).toMatchObject({ ok: false });

  // 丙是普通成员：自己派的那张能归档，甲派的那张不行
  expect(await shelve(c, mine, true)).toMatchObject({ ok: false, code: 'not_permitted' });
  expect(await shelve(c, theirs, true)).toEqual({ ok: true, data: {} });
  // 甲是所有者：都能归档。归档只是从任务板上收起来，状态和对话记录都留着
  expect(await shelve(a, mine, true)).toEqual({ ok: true, data: {} });
  expect(await shelve(a, mine, true)).toEqual({ ok: true, data: {} });
  const aMe = (await stateOf(a)).me!.memberId;
  for (const h of [a, c]) await until('两边都看到归档了', async () => (await orgTask(h, mine))?.shelved?.by === aMe && (await orgTask(h, theirs))?.task.archived === true);
  expect(await orgTask(a, mine)).toMatchObject({ task: { archived: true, status: 'in_review' }, deviceId: bId });
  const sessions = (await new RemoteClient(a.client, bId).query('session.byTask', { taskId: mine })).data;
  expect(sessions).toHaveLength(1);
  expect((await new RemoteClient(a.client, bId).query('session.items', { sessionId: sessions[0]!.id })).data.length).toBeGreaterThan(0);

  // 放回任务板：发起人和管理员能放，别人不能
  expect(await shelve(c, mine, false)).toMatchObject({ ok: false, code: 'not_permitted' });
  expect(await shelve(a, theirs, false)).toEqual({ ok: true, data: {} });
  await until('丙派的那张回到任务板', async () => (await orgTask(c, theirs))?.task.archived === false && (await orgTask(c, theirs))?.shelved === null);
  const log = (await a.client.query('org.audit', {})).data;
  expect(log.filter((x) => x.action === 'task.shelved').map((x) => x.memberName).sort()).toEqual(['周衡', '陈屿']);
  expect(log.some((x) => x.action === 'task.unshelved' && x.taskId === theirs && x.memberName === '陈屿')).toBe(true);

  // 乙那台电脑重新加入：归档着的那张也接回来，回到任务板，又能操作了
  await must(joinOrg(b, org, '林夏'));
  const after = (await stateOf(b)).me!.deviceId;
  expect(after).not.toBe(bId);
  for (const taskId of [mine, theirs]) await until('接回到新的设备编号上', async () => {
    const t = await orgTask(a, taskId);
    return t?.deviceId === after && t.shelved === null && !t.task.archived;
  });
  expect(await shelve(a, mine, true)).toMatchObject({ ok: false, code: 'device_present' });
  await must(new RemoteClient(a.client, after).command('run.finish', { taskId: mine, action: 'keep' }));
  await until('甲收尾了', async () => (await orgTask(a, mine))?.task.status === 'done');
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
  // 乙只有这一台设备：设备没了，他也不再是成员（不留一个 0 台设备的成员）
  await until('成员里没有乙了', async () => (await stateOf(a)).members.map((m) => m.name).join() === '陈屿,周衡');
  // 它之前的身份再也连不上；要回来得重新申请、重新批准
  await must(joinOrg(b, org, '林夏'));
  expect((await stateOf(b)).me!.deviceId).not.toBe(bId);
  await until('移除后重新获批也接回原单', async () => (await orgTask(a, taskId))?.deviceId === (await stateOf(b)).me!.deviceId);
  // 回来之后名单里只有一个林夏
  await until('成员是三个，林夏只有一个', async () => (await stateOf(a)).members.map((m) => m.name).join() === '陈屿,周衡,林夏');

  // 丙自己退出
  await must(c.client.command('org.leave', {}));
  expect((await stateOf(c)).org).toBeNull();
  await until('甲那边没有丙的设备了', async () => !(await stateOf(a)).devices.some((d) => d.id === cState.me!.deviceId));
  await until('丙也不在成员里了', async () => (await stateOf(a)).members.map((m) => m.name).join() === '陈屿,林夏');

  // 主机退出等于解散：不明确说解散就不做
  expect(await a.client.command('org.leave', {})).toMatchObject({ ok: false, code: 'is_host' });
  expect(existsSync(join(a.dataDir, 'hub.db'))).toBe(true);
  await must(a.client.command('org.leave', { dissolve: true }));
  expect((await stateOf(a)).org).toBeNull();
  expect(existsSync(join(a.dataDir, 'hub.db'))).toBe(false);
  // 解散之后主机可以重新创建
  expect(await a.client.command('org.create', { name: '新的组织', memberName: '陈屿' })).toMatchObject({ ok: true });
});

test('连接的两头都要验明身份；申请的设备只认第一次见到的那台主机；局域网里能发现组织', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'amotask-hub-'));
  dirs.push(dataDir);
  const report: DeviceReport = { name: '主机', platform: 'darwin', version: '0', agents: [], projects: [] };
  const owner = newIdentity();
  const made = createOrg(dataDir, { orgName: '星图工作室', memberName: '陈屿', device: { publicKey: owner.publicKey, report } });
  // 旧版本留下的：一个设备都被移出、自己还挂在名单上的成员。主机启动时清掉（下面发现组织时报的成员数是 1）
  const db = openDb(hubFile(dataDir));
  db.prepare('INSERT INTO members (id, name, role, joined_at) VALUES (?, ?, ?, ?)').run('mem_stale', '焦海龙', 'admin', Date.now());
  db.prepare('INSERT INTO devices (id, member_id, public_key, report, policy, last_seen, removed) VALUES (?, ?, ?, ?, ?, ?, 1)').run('dev_stale', 'mem_stale', newIdentity().publicKey, JSON.stringify(report), '{}', Date.now());
  db.close();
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

    // 申请加入：主机亮出公钥并签名，申请的设备记下它；之后来问结果时公钥对不上就不继续
    const applicant = newIdentity();
    const request = { memberName: '林夏', device: { publicKey: applicant.publicKey, report } };
    expect(await applyHub({ address, identity: applicant, request })).toMatchObject({ state: 'pending', hubKey: made.hubKey, org: { id: made.orgId } });
    await expect(applyHub({ address, identity: applicant, request, hubKey: newIdentity().publicKey })).rejects.toMatchObject({ code: 'bad_hub' });
    // 拿别人的公钥来申请（没有对应的私钥）：过不了握手
    await expect(applyHub({ address, identity: { publicKey: owner.publicKey, privateKey: applicant.privateKey }, request })).rejects.toMatchObject({ code: 'bad_signature' });
    // 申请里写的公钥和握手时的不是同一把：不收
    await expect(applyHub({ address, identity: applicant, request: { ...request, device: { publicKey: owner.publicKey, report } } })).rejects.toMatchObject({ code: 'bad_request' });
    // 已经登记过的设备来问：直接告诉它在组织里
    expect(await applyHub({ address, identity: owner, request: { ...request, device: { publicKey: owner.publicKey, report } } })).toMatchObject({ state: 'joined', deviceId: made.deviceId, member: { name: '陈屿' } });

    const seen = await discoverHubs({ port: hub.discoveryPort!, targets: ['127.0.0.1'], lan: false, timeoutMs: 400 });
    expect(seen).toEqual([{ orgId: made.orgId, orgName: '星图工作室', ownerName: '陈屿', hostName: expect.any(String), members: 1, address }]);
    // 别的网段上的主机收不到广播，要直接往它的地址问：这里把本机当成「别的网段上的一个地址」，夹在一串没人应答的地址里
    const swept = await discoverHubs({ port: hub.discoveryPort!, targets: ['127.0.0.2', '127.0.0.3', '127.0.0.1'], lan: false, timeoutMs: 400 });
    expect(swept.map((o) => o.orgId)).toEqual([made.orgId]);
  } finally {
    await hub.close();
  }
});

test('跨网段找组织时问哪些地址：每个内网地址所在的 /16，本机所在的网段排在前面；公网和 VPN 的网卡不算', () => {
  const nic = (address: string, internal = false) => [{ address, netmask: '255.255.255.0', family: 'IPv4', internal }];
  const targets = sweepTargets({ lo0: nic('127.0.0.1', true), en0: nic('192.168.3.25'), utun4: nic('10.8.0.2'), en5: nic('203.0.113.7') });
  expect(targets).toHaveLength(256 * 254 - 1);
  // 先问本机所在的网段，再问别的网段；不问自己，也不问网段的 .0 和 .255
  expect(targets.slice(0, 2)).toEqual(['192.168.3.1', '192.168.3.2']);
  expect(targets[253]).toBe('192.168.0.1');
  expect(targets).toContain('192.168.200.17');
  expect(targets).not.toContain('192.168.3.25');
  expect(targets.some((ip) => !ip.startsWith('192.168.') || /\.(0|255)$/.test(ip))).toBe(false);
  // 两块网卡在同一个 /16 里只问一遍；172.16–31 算内网，172.32 不算
  expect(sweepTargets({ a: nic('10.20.1.5'), b: nic('10.20.9.5') })).toHaveLength(256 * 254 - 1);
  expect(sweepTargets({ a: nic('172.20.1.5') })[0]).toBe('172.20.1.1');
  expect(sweepTargets({ a: nic('172.32.1.5') })).toEqual([]);
});

test('工作台：个人、组织和派给我的任务分开，接受前后同一条记录不会重复或误入个人空间', async () => {
  const { entriesFor, visibleIn, matchesFilters, canReadConversation } = await import('@amotask/ui/workbench');
  const { a, b, bId, projectId } = await pair({ accept: 'manual' });
  const { taskId: privateId } = await must<{ taskId: string }>(b.client.command('task.create', { title: '个人备忘', agent: 'fake' }));
  const { taskId } = await must<{ taskId: string }>(dispatch(a, bId, projectId));
  await until('收件到达', async () => (await b.client.query('org.incoming', {})).data.length);
  const snapshot = async (h: TestHost) => ({
    org: await stateOf(h),
    tasks: Object.fromEntries((await h.client.query('task.list', {})).data.map((x) => [x.id, x])),
    orgTasks: Object.fromEntries((await tasksOf(h)).map((x) => [x.task.id, x])),
    incoming: (await h.client.query('org.incoming', {})).data,
    pending: [], workspaces: {},
  });
  const before = await snapshot(b);
  const list = entriesFor(before);
  expect(list.filter((x) => visibleIn(x, 'personal', 'mine')).map((x) => x.id)).toEqual([privateId]);
  expect(list.filter((x) => visibleIn(x, 'org', 'mine'))).toMatchObject([{ id: taskId, group: 'waiting', column: 'todo', incoming: { projectId } }]);
  expect(list.filter((x) => visibleIn(x, 'org', 'sent'))).toEqual([]);
  expect(entriesFor(await snapshot(a)).filter((x) => visibleIn(x, 'org', 'sent'))).toMatchObject([{ id: taskId, group: 'todo', actionable: false }]);
  await must(b.client.command('org.accept', { taskId, accept: true }));
  await until('乙看见组织任务', async () => (await orgTask(b, taskId))?.delivery === 'delivered');
  await until('甲看见乙接受任务', async () => (await orgTask(a, taskId))?.delivery === 'delivered');
  const sender = await snapshot(a);
  const sent = entriesFor(sender).find((x) => x.id === taskId)!;
  expect(sent.actionable).toBe(true);
  expect(matchesFilters(sent, { device: bId, member: before.org.me!.memberId }, sender.org)).toBe(true);
  expect(matchesFilters(sent, { device: 'local' }, sender.org)).toBe(false);
  // 设备离线或收紧审批权限后，即使上一次的待答快照还在，也不能给出快捷批准入口。
  const shared = sender.orgTasks[taskId]!;
  const pendingTask = { ...sender, pending: [{ taskId }], orgTasks: { [taskId]: { ...shared, task: { ...shared.task, status: 'needs_input' as const } } } };
  expect(entriesFor(pendingTask)[0]).toMatchObject({ group: 'waiting', actionable: true });
  const offline = { ...sender.org, connected: false };
  expect(entriesFor({ ...pendingTask, org: offline })[0]).toMatchObject({ group: 'doing', actionable: false });
  const device = sender.org.devices.find((d) => d.id === bId)!;
  const restricted = { ...sender.org, devices: [{ ...device, policy: { ...device.policy, approvals: 'owner' as const } }] };
  expect(entriesFor({ ...pendingTask, org: restricted })[0]?.group).toBe('doing');
  const other = { ...sender.org, devices: [{ ...device, online: false }] };
  expect(entriesFor({ ...pendingTask, org: other })[0]?.actionable).toBe(false);
  // 对话从组织主机读取：只有执行设备离线时仍可读，主机断开或尚未投递时不发起查询。
  expect(canReadConversation(true, other, shared)).toBe(true);
  expect(canReadConversation(true, offline, shared)).toBe(false);
  expect(canReadConversation(true, other, { ...shared, delivery: 'queued' })).toBe(false);
  expect(canReadConversation(true, null, null)).toBe(true);
  expect(canReadConversation(false, other, shared)).toBe(false);
  const after = await snapshot(b);
  for (const data of [after, { ...after, incoming: before.incoming, orgTasks: {} }]) {
    const rows = entriesFor(data).filter((x) => x.id === taskId);
    expect(rows).toMatchObject([{ group: 'todo', task: { status: 'backlog' }, local: true, sent: false }]);
    expect(visibleIn(rows[0]!, 'personal', 'mine')).toBe(false);
  }
  expect((await b.client.query('session.byTask', { taskId })).data).toEqual([]);
});
