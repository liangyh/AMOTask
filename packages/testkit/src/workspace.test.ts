import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { EventQueue, type AgentAdapter, type AgentEvent } from '@amotask/agent-adapters';
import { createTestHost, type TestHost } from './index';

// 工作区的整条生命周期，用真的 git 仓库测：建分支和 worktree → agent 改文件 → 看改动 → 合并、保留或丢弃 → 清理。

let t: TestHost;
let repo: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

// 在工作目录里按给定的动作改文件，然后收工的 agent
function editor(edit: (cwd: string) => void): AgentAdapter {
  return {
    id: 'editor',
    label: '改文件的 agent',
    capabilities: { needsProject: true, questions: false, resume: false, steer: false },
    probe: async () => ({ installed: true }),
    async start(opts) {
      const q = new EventQueue<AgentEvent>();
      edit(opts.cwd!);
      q.push({ type: 'turn', outcome: 'done' });
      return { events: q, send: async () => {}, respond: async () => {}, answer: async () => {}, interrupt: async () => {}, dispose: async () => q.end() };
    },
  };
}

async function setup(edit: (cwd: string) => void, workspaceMode: 'worktree' | 'in_place' = 'worktree') {
  t = await createTestHost({ adapters: [editor(edit)] });
  const p = await t.client.command('project.add', { path: repo });
  if (!p.ok) throw new Error(p.message);
  const created = await t.client.command('task.create', { need: 'Add retry to login', projectId: p.data.projectId, workspaceMode });
  if (!created.ok) throw new Error(created.message);
  const taskId = created.data.taskId;
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
  const ws = (await t.client.query('workspace.get', { taskId })).data!;
  return { taskId, ws };
}

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'amotask-repo-')));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  // Windows 上的 git 默认会把换行转成 CRLF。测试要逐字比较文件内容，所以在这个仓库里关掉转换。
  // 功能本身不管换行符，按仓库自己的设置来。
  git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'app.txt'), 'line 1\nline 2\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
});
afterEach(async () => {
  await t.stop();
  rmSync(repo, { recursive: true, force: true });
});

test('任务在自己的分支和 worktree 里干活，主工作区不受影响', async () => {
  const { ws } = await setup((cwd) => {
    appendFileSync(join(cwd, 'app.txt'), 'line 3\n');
    writeFileSync(join(cwd, 'new.txt'), 'hello\n');
  });
  expect(ws).toMatchObject({ mode: 'worktree', baseBranch: 'main', status: 'active' });
  // 分支和目录用任务编号起名
  expect(ws.branch).toBe('task/1-add-retry-to-login');
  expect(ws.path).toBe(join(t.dataDir, 'worktrees', basename(repo), '1'));
  expect(existsSync(join(ws.path, 'new.txt'))).toBe(true);
  // 主工作区还是原样，也还在 main 上
  expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('line 1\nline 2\n');
  expect(existsSync(join(repo, 'new.txt'))).toBe(false);
  expect(git(repo, 'status', '--porcelain')).toBe('');
  expect(git(repo, 'branch', '--list', ws.branch!)).toContain(ws.branch!);
});

test('看改动：没提交、没跟踪的文件也算在里面，而且不碰工作区的索引', async () => {
  const { taskId, ws } = await setup((cwd) => {
    appendFileSync(join(cwd, 'app.txt'), 'line 3\n');
    writeFileSync(join(cwd, 'new.txt'), 'hello\nworld\n');
  });
  const changes = (await t.client.query('workspace.changes', { taskId })).data;
  expect(changes).toEqual({
    files: [
      { path: 'app.txt', status: 'modified', additions: 1, deletions: 0 },
      { path: 'new.txt', status: 'added', additions: 2, deletions: 0 },
    ],
    additions: 3, deletions: 0, uncommitted: true,
    commits: 0, baseAhead: 0, repoClean: true, onBase: true, remote: null, remoteBranch: false,
  });
  const diff = (await t.client.query('workspace.diff', { taskId, path: 'app.txt' })).data.diff;
  expect(diff).toContain('+line 3');
  // 新文件在工作区里仍然是没跟踪的：看改动没有往真正的索引里加东西
  expect(git(ws.path, 'status', '--porcelain')).toContain('?? new.txt');
});

test('合并：改动进了 main，worktree 和任务分支都清掉，任务完成', async () => {
  const { taskId, ws } = await setup((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'));
  expect(await t.client.command('run.finish', { taskId, action: 'merge', message: '登录加重试' })).toEqual({ ok: true, data: { leftover: null, remoteError: null } });

  expect(readFileSync(join(repo, 'new.txt'), 'utf8')).toBe('hello\n');
  expect(git(repo, 'log', '-1', '--format=%s')).toBe('登录加重试');
  expect(git(repo, 'status', '--porcelain')).toBe('');
  expect(existsSync(ws.path)).toBe(false);
  expect(git(repo, 'branch', '--list', ws.branch!)).toBe('');
  expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
  expect((await t.client.query('task.get', { taskId })).data?.status).toBe('done');
  expect((await t.client.query('workspace.get', { taskId })).data?.status).toBe('merged');
});

test('只保留分支：改动提交在任务分支上，worktree 清掉，main 不变', async () => {
  const { taskId, ws } = await setup((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'));
  expect((await t.client.command('run.finish', { taskId, action: 'keep' })).ok).toBe(true);
  expect(existsSync(ws.path)).toBe(false);
  expect(existsSync(join(repo, 'new.txt'))).toBe(false);
  expect(git(repo, 'show', `${ws.branch}:new.txt`)).toBe('hello');
  expect((await t.client.query('task.get', { taskId })).data?.status).toBe('done');
});

test('丢弃：worktree 和分支都删掉，改动不保留，任务标成已取消', async () => {
  const { taskId, ws } = await setup((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'));
  expect((await t.client.command('run.finish', { taskId, action: 'discard' })).ok).toBe(true);
  expect(existsSync(ws.path)).toBe(false);
  expect(git(repo, 'branch', '--list', ws.branch!)).toBe('');
  expect(existsSync(join(repo, 'new.txt'))).toBe(false);
  expect((await t.client.query('task.get', { taskId })).data?.status).toBe('cancelled');
});

test('合并有冲突：主工作区恢复原样，任务回到待审阅，分支和 worktree 都留着', async () => {
  const { taskId, ws } = await setup((cwd) => writeFileSync(join(cwd, 'app.txt'), 'task version\n'));
  // 任务干活期间，main 上同一个文件也改了
  writeFileSync(join(repo, 'app.txt'), 'main version\n');
  git(repo, 'commit', '-q', '-am', 'main change');

  const r = await t.client.command('run.finish', { taskId, action: 'merge' });
  expect(r).toMatchObject({ ok: false, code: 'conflict' });
  expect(!r.ok && r.message).toContain('冲突');
  // 冲突的文件记在事件里，界面用它一键交回给 agent
  expect(t.events.find((e) => e.type === 'workspace.finishFailed')?.payload).toMatchObject({ taskId, conflicts: ['app.txt'] });
  expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('main version\n');
  expect(git(repo, 'status', '--porcelain')).toBe('');
  expect(existsSync(ws.path)).toBe(true);
  expect((await t.client.query('task.get', { taskId })).data?.status).toBe('in_review');
  expect((await t.client.query('workspace.get', { taskId })).data?.status).toBe('active');
  // agent 还在：可以接着让它去解决冲突
  const session = (await t.client.query('session.byTask', { taskId })).data[0]!;
  expect((await t.client.command('session.send', { sessionId: session.id, text: '把 main 合进来，解决冲突' })).ok).toBe(true);
});

test('主工作区有没提交的改动时不合并，也不去动它', async () => {
  const { taskId } = await setup((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'));
  writeFileSync(join(repo, 'wip.txt'), '我还没提交\n');
  const r = await t.client.command('run.finish', { taskId, action: 'merge' });
  expect(r).toMatchObject({ ok: false, code: 'finish_failed' });
  expect(readFileSync(join(repo, 'wip.txt'), 'utf8')).toBe('我还没提交\n');
  expect(existsSync(join(repo, 'new.txt'))).toBe(false);
  expect((await t.client.query('task.get', { taskId })).data?.status).toBe('in_review');
});

test('不是 git 仓库的项目，选「直接在项目目录里」：在项目目录里干活，收尾只记状态', async () => {
  rmSync(join(repo, '.git'), { recursive: true, force: true });
  const { taskId, ws } = await setup((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'), 'in_place');
  expect(ws).toMatchObject({ mode: 'in_place', path: repo, branch: null });
  expect(existsSync(join(repo, 'new.txt'))).toBe(true);
  expect((await t.client.command('run.finish', { taskId, action: 'keep' })).ok).toBe(true);
  expect((await t.client.query('task.get', { taskId })).data?.status).toBe('done');
});

// .git/objects 里现在有哪些文件：用来确认看改动没往项目的对象库里写东西
const objectFiles = (dir: string) => readdirSync(join(dir, '.git', 'objects'), { recursive: true, encoding: 'utf8' }).sort();

test('直接在项目目录里干活：改动只看还没提交的，和 git status 一致；开始前就有的未提交改动也在里面，提交了的不在', async () => {
  // 开始前项目目录里已经有改了没提交的文件，和一个没跟踪的文件
  appendFileSync(join(repo, 'app.txt'), 'line 3（开始前改的）\n');
  writeFileSync(join(repo, 'earlier.txt'), '开始前就有\n');
  const { taskId } = await setup((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'), 'in_place');

  const changes = (await t.client.query('workspace.changes', { taskId })).data;
  expect(changes.files.map((f) => f.path).sort()).toEqual(['app.txt', 'earlier.txt', 'new.txt']);
  expect((await t.client.query('workspace.diff', { taskId, path: 'app.txt' })).data.diff).toContain('+line 3（开始前改的）');

  // 提交了的就不在里面了，哪怕是任务开始之后才提交的
  git(repo, 'add', 'new.txt', 'app.txt');
  git(repo, 'commit', '-q', '-m', '提交一部分');
  const after = (await t.client.query('workspace.changes', { taskId })).data;
  expect(after.files).toEqual([{ path: 'earlier.txt', additions: 1, deletions: 0, status: 'added' }]);
  expect((await t.client.query('workspace.diff', { taskId, path: 'new.txt' })).data.diff).toBe('');
});

test.each(['worktree', 'in_place'] as const)('看改动不往项目的 .git 里写东西，也不碰索引（%s）', async (mode) => {
  mkdirSync(join(repo, 'src', 'old'), { recursive: true });
  writeFileSync(join(repo, 'src', 'old', 'keep.txt'), 'a\nb\nc\nd\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'more');
  const { taskId, ws } = await setup((cwd) => {
    appendFileSync(join(cwd, 'app.txt'), 'line 3\n');
    writeFileSync(join(cwd, '新 文件.txt'), '你好\n世界\n');
    writeFileSync(join(cwd, 'data.bin'), Buffer.from([0, 1, 2, 0, 255]));
    // 整个目录改名：路径要给完整的新路径
    mkdirSync(join(cwd, 'src', 'new'));
    renameSync(join(cwd, 'src', 'old', 'keep.txt'), join(cwd, 'src', 'new', 'keep.txt'));
  }, mode);
  const objects = objectFiles(repo);
  const status = git(ws.path, 'status', '--porcelain');

  const changes = (await t.client.query('workspace.changes', { taskId })).data;
  expect(changes.files).toEqual([
    { path: 'app.txt', additions: 1, deletions: 0, status: 'modified' },
    { path: 'data.bin', additions: 0, deletions: 0, status: 'added' },
    { path: 'src/new/keep.txt', additions: 0, deletions: 0, status: 'renamed' },
    { path: '新 文件.txt', additions: 2, deletions: 0, status: 'added' },
  ]);
  // 名字里有中文和空格的文件也点得开
  expect((await t.client.query('workspace.diff', { taskId, path: '新 文件.txt' })).data.diff).toContain('+你好\n+世界');

  expect(objectFiles(repo)).toEqual(objects);
  expect(git(ws.path, 'status', '--porcelain')).toBe(status);
});

test('数据目录给的是相对路径时，worktree 也建在数据目录下，不会建到项目仓库里', async () => {
  const { relative } = await import('node:path');
  const abs = realpathSync(mkdtempSync(join(tmpdir(), 'amotask-rel-')));
  t = await createTestHost({ adapters: [editor((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'))], dataDir: relative(process.cwd(), abs) });
  const p = await t.client.command('project.add', { path: repo });
  if (!p.ok) throw new Error(p.message);
  const created = await t.client.command('task.create', { need: 'relative data dir', projectId: p.data.projectId, workspaceMode: 'worktree' });
  if (!created.ok) throw new Error(created.message);
  await t.waitFor('task.statusChanged', (e) => e.payload.to === 'in_review');
  const ws = (await t.client.query('workspace.get', { taskId: created.data.taskId })).data!;
  expect(ws.path.startsWith(join(abs, 'worktrees'))).toBe(true);
  expect(existsSync(join(ws.path, 'new.txt'))).toBe(true);
  expect(git(repo, 'status', '--porcelain')).toBe('');
});

test('选了项目却没选在哪里干活：建不了任务', async () => {
  t = await createTestHost({ adapters: [editor(() => {})] });
  const p = await t.client.command('project.add', { path: repo });
  if (!p.ok) throw new Error(p.message);
  const r = await t.client.command('task.create', { need: '没选方式', projectId: p.data.projectId });
  expect(r).toMatchObject({ ok: false, code: 'workspace_mode_required' });
  expect(!r.ok && r.message).toContain('创建失败');
  expect((await t.client.query('task.list', {})).data).toEqual([]);
  expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
});

test('git 仓库里选「直接在项目目录里」：不建分支和 worktree，agent 直接改项目目录，改动照样能看', async () => {
  const { taskId, ws } = await setup((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'), 'in_place');
  expect(ws).toMatchObject({ mode: 'in_place', path: repo, branch: null, baseBranch: 'main' });
  expect(existsSync(join(repo, 'new.txt'))).toBe(true);
  expect(git(repo, 'branch', '--list')).toBe('* main');
  expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
  expect(existsSync(join(t.dataDir, 'worktrees'))).toBe(false);
  expect((await t.client.query('workspace.changes', { taskId })).data.files).toEqual([{ path: 'new.txt', status: 'added', additions: 1, deletions: 0 }]);
  // 收尾只是标记完成，不提交也不删东西
  expect((await t.client.command('run.finish', { taskId, action: 'keep' })).ok).toBe(true);
  expect(existsSync(join(repo, 'new.txt'))).toBe(true);
  expect(git(repo, 'log', '--oneline').split('\n')).toHaveLength(1);
});

test('不是 git 仓库却选了 worktree：任务失败并说明原因，不会悄悄改成直接在目录里干活；修好之后可以再试', async () => {
  rmSync(join(repo, '.git'), { recursive: true, force: true });
  let ran = false;
  t = await createTestHost({ adapters: [editor(() => { ran = true; })] });
  const p = await t.client.command('project.add', { path: repo });
  if (!p.ok) throw new Error(p.message);
  const created = await t.client.command('task.create', { need: '选错了方式', projectId: p.data.projectId, workspaceMode: 'worktree' });
  if (!created.ok) throw new Error(created.message);
  await t.waitFor('task.statusChanged', (e) => e.payload.to === 'failed');
  expect(ran).toBe(false);
  expect((await t.client.query('workspace.get', { taskId: created.data.taskId })).data).toBeNull();
  expect((await t.client.query('workspace.problem', { taskId: created.data.taskId })).data.reason).toContain('不是 git 仓库');
  // 把项目变成 git 仓库之后再试一次：这回建得出 worktree，任务正常开始，上次的失败原因清掉
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  const mark = t.events.at(-1)!.seq;
  expect((await t.client.command('run.start', { taskId: created.data.taskId, prompt: '再试一次' })).ok).toBe(true);
  await t.waitFor('task.statusChanged', (e) => e.seq > mark && e.payload.to === 'in_review');
  expect(ran).toBe(true);
  expect((await t.client.query('workspace.get', { taskId: created.data.taskId })).data).toMatchObject({ mode: 'worktree', status: 'active' });
  expect((await t.client.query('workspace.problem', { taskId: created.data.taskId })).data.reason).toBeNull();
});

test('放弃一个待审阅的任务：worktree 和分支删掉，改动不保留，任务已取消，会话不能再聊', async () => {
  const { taskId, ws } = await setup((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'));
  expect(await t.client.command('run.cancel', { taskId })).toEqual({ ok: true, data: { leftover: null } });
  expect(existsSync(ws.path)).toBe(false);
  expect(git(repo, 'branch', '--list', ws.branch!)).toBe('');
  expect(existsSync(join(repo, 'new.txt'))).toBe(false);
  expect(git(repo, 'status', '--porcelain')).toBe('');
  expect((await t.client.query('task.get', { taskId })).data?.status).toBe('cancelled');
  expect((await t.client.query('workspace.get', { taskId })).data?.status).toBe('discarded');
  const [s] = (await t.client.query('session.byTask', { taskId })).data;
  expect(s).toMatchObject({ status: 'closed' });
  expect(await t.client.command('session.send', { sessionId: s!.id, text: '还在吗' })).toMatchObject({ ok: false, code: 'session_closed' });
  // 已经结束的任务不能再放弃一次
  expect(await t.client.command('run.cancel', { taskId })).toMatchObject({ ok: false, code: 'already_finished' });
});

test('放弃直接在项目目录里干活的任务：已经改过的文件留着，不会被撤销', async () => {
  const { taskId } = await setup((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'), 'in_place');
  expect((await t.client.command('run.cancel', { taskId })).ok).toBe(true);
  expect(readFileSync(join(repo, 'new.txt'), 'utf8')).toBe('hello\n');
  expect((await t.client.query('task.get', { taskId })).data?.status).toBe('cancelled');
});

test('项目的 git 情况是现查的：分支、当前分支、有没有提交；不是 git 仓库也说得清', async () => {
  git(repo, 'branch', 'dev');
  t = await createTestHost({ adapters: [editor(() => {})] });
  const p = await t.client.command('project.add', { path: repo });
  if (!p.ok) throw new Error(p.message);
  expect((await t.client.query('project.git', { projectId: p.data.projectId })).data).toEqual({
    isGit: true, hasCommits: true, current: 'main', defaultBranch: 'main', branches: ['dev', 'main'], remote: null, worktreeInclude: null,
  });
  // 之后把 .git 删了，再查就是「不是 git 仓库」，不用重新添加项目
  rmSync(join(repo, '.git'), { recursive: true, force: true });
  expect((await t.client.query('project.git', { projectId: p.data.projectId })).data).toMatchObject({ isGit: false, branches: [] });
});

test('指定基线分支：worktree 从那个分支开始；项目目录不在那个分支上时不合并', async () => {
  // dev 分支上比 main 多一个文件
  git(repo, 'checkout', '-q', '-b', 'dev');
  writeFileSync(join(repo, 'dev-only.txt'), 'dev\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'dev work');
  git(repo, 'checkout', '-q', 'main');

  let seen = false;
  t = await createTestHost({ adapters: [editor((cwd) => { seen = existsSync(join(cwd, 'dev-only.txt')); writeFileSync(join(cwd, 'new.txt'), 'hello\n'); })] });
  const p = await t.client.command('project.add', { path: repo });
  if (!p.ok) throw new Error(p.message);
  const created = await t.client.command('task.create', { need: 'start from dev', projectId: p.data.projectId, workspaceMode: 'worktree', baseBranch: 'dev' });
  if (!created.ok) throw new Error(created.message);
  const taskId = created.data.taskId;
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');

  expect(seen).toBe(true);
  expect((await t.client.query('workspace.get', { taskId })).data).toMatchObject({ baseBranch: 'dev', baseCommit: git(repo, 'rev-parse', 'dev') });
  expect((await t.client.query('workspace.list', {})).data).toHaveLength(1);
  // 项目目录在 main 上，基线是 dev：不合并，也不替人切分支
  const r = await t.client.command('run.finish', { taskId, action: 'merge' });
  expect(r).toMatchObject({ ok: false, code: 'finish_failed' });
  expect(!r.ok && r.message).toContain('dev');
  expect(git(repo, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
  // 切到 dev 之后就能合并了
  git(repo, 'checkout', '-q', 'dev');
  expect((await t.client.command('run.finish', { taskId, action: 'merge' })).ok).toBe(true);
  expect(readFileSync(join(repo, 'new.txt'), 'utf8')).toBe('hello\n');
  expect(git(repo, 'log', '--format=%s', 'main')).not.toContain('start from dev');
});

test('指定的基线分支不存在：任务失败并说明原因', async () => {
  t = await createTestHost({ adapters: [editor(() => {})] });
  const p = await t.client.command('project.add', { path: repo });
  if (!p.ok) throw new Error(p.message);
  const created = await t.client.command('task.create', { need: 'no such base', projectId: p.data.projectId, workspaceMode: 'worktree', baseBranch: 'nope' });
  if (!created.ok) throw new Error(created.message);
  await t.waitFor('task.statusChanged', (e) => e.payload.to === 'failed');
  expect((await t.client.query('workspace.problem', { taskId: created.data.taskId })).data.reason).toContain('没有分支 nope');
});

test('打开任务的目录和终端：工作区还在时开 worktree，收尾之后开项目目录', async () => {
  const opened: [string, string][] = [];
  t = await createTestHost({ adapters: [editor((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'))], open: async (kind, path) => void opened.push([kind, path]) });
  const p = await t.client.command('project.add', { path: repo });
  if (!p.ok) throw new Error(p.message);
  const created = await t.client.command('task.create', { need: 'open it', projectId: p.data.projectId, workspaceMode: 'worktree' });
  if (!created.ok) throw new Error(created.message);
  const taskId = created.data.taskId;
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
  const ws = (await t.client.query('workspace.get', { taskId })).data!;

  expect((await t.client.command('workspace.open', { taskId, in: 'folder' })).ok).toBe(true);
  expect((await t.client.command('workspace.open', { taskId, in: 'terminal' })).ok).toBe(true);
  expect(opened).toEqual([['folder', ws.path], ['terminal', ws.path]]);

  await t.client.command('run.finish', { taskId, action: 'keep' });
  expect((await t.client.command('workspace.open', { taskId, in: 'folder' })).ok).toBe(true);
  expect(opened.at(-1)).toEqual(['folder', repo]);
});

test('合并后可以留着任务分支；看改动时带上提交数、项目目录状态', async () => {
  const { taskId, ws } = await setup((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'));
  // 任务分支上先提交一次
  git(ws.path, 'add', '-A');
  git(ws.path, 'commit', '-q', '-m', 'wip');
  // 基线上又多了一个提交，项目目录里还有没提交的文件
  writeFileSync(join(repo, 'other.txt'), 'x\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'main moved');
  writeFileSync(join(repo, 'dirty.txt'), 'x\n');
  expect((await t.client.query('workspace.changes', { taskId })).data).toMatchObject({ commits: 1, baseAhead: 1, repoClean: false, onBase: true, uncommitted: false });
  rmSync(join(repo, 'dirty.txt'));
  expect((await t.client.query('workspace.changes', { taskId })).data).toMatchObject({ repoClean: true });

  expect((await t.client.command('run.finish', { taskId, action: 'merge', keepBranch: true })).ok).toBe(true);
  expect(existsSync(ws.path)).toBe(false);
  expect(git(repo, 'branch', '--list', ws.branch!)).toContain(ws.branch!);
  expect(readFileSync(join(repo, 'new.txt'), 'utf8')).toBe('hello\n');
});

test('推送并开 PR：推到 origin，用 gh 开 PR，记下地址；本地分支留着，worktree 清掉', async () => {
  const origin = realpathSync(mkdtempSync(join(tmpdir(), 'amotask-origin-')));
  try {
    git(origin, 'init', '-q', '--bare', '-b', 'main');
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'push', '-q', '-u', 'origin', 'main');
    const calls: string[][] = [];
    t = await createTestHost({
      adapters: [editor((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'))],
      gh: async (args) => {
        calls.push(args);
        return 'https://github.com/acme/web/pull/58\n';
      },
    });
    const p = await t.client.command('project.add', { path: repo });
    if (!p.ok) throw new Error(p.message);
    const created = await t.client.command('task.create', { need: 'open a pr', projectId: p.data.projectId, workspaceMode: 'worktree' });
    if (!created.ok) throw new Error(created.message);
    const taskId = created.data.taskId;
    await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
    const ws = (await t.client.query('workspace.get', { taskId })).data!;
    expect((await t.client.query('workspace.changes', { taskId })).data.remote).toBe(origin);

    expect((await t.client.command('run.finish', { taskId, action: 'pr', message: '登录加重试\n\n最多重试 3 次。' })).ok).toBe(true);
    // 分支推到了 origin，里面有任务的改动
    expect(git(origin, 'show', `${ws.branch}:new.txt`)).toBe('hello');
    expect(calls).toEqual([['pr', 'create', '--base', 'main', '--head', ws.branch!, '--title', '登录加重试', '--body', '最多重试 3 次。']]);
    expect((await t.client.query('workspace.get', { taskId })).data).toMatchObject({ status: 'pr', prUrl: 'https://github.com/acme/web/pull/58' });
    expect(existsSync(ws.path)).toBe(false);
    expect(git(repo, 'branch', '--list', ws.branch!)).toContain(ws.branch!);
    // 项目目录（main）不变
    expect(existsSync(join(repo, 'new.txt'))).toBe(false);
    expect((await t.client.query('task.get', { taskId })).data?.status).toBe('done');
  } finally {
    rmSync(origin, { recursive: true, force: true });
  }
});

test('推送并开 PR：没装 gh 时只推送，GitHub 的远端给一个去开 PR 的链接；没有远端时不让推', async () => {
  const { compareUrl } = await import('@amotask/modules');
  expect(compareUrl('git@github.com:acme/web.git', 'main', 'task/1-a')).toBe('https://github.com/acme/web/compare/main...task%2F1-a?expand=1');
  expect(compareUrl('https://github.com/acme/web', 'main', 'b')).toBe('https://github.com/acme/web/compare/main...b?expand=1');
  expect(compareUrl('https://gitlab.com/acme/web.git', 'main', 'b')).toBeNull();

  const { taskId } = await setup((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'));
  const r = await t.client.command('run.finish', { taskId, action: 'pr' });
  expect(r).toMatchObject({ ok: false, code: 'finish_failed' });
  expect(!r.ok && r.message).toContain('origin');
  expect((await t.client.query('task.get', { taskId })).data?.status).toBe('in_review');
});

test('终端：在任务目录里跑命令，拿得到输出和退出码；能停掉跑不完的命令', async () => {
  const { taskId, ws } = await setup((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'));
  const win = process.platform === 'win32';
  const r = await t.client.command('terminal.run', { taskId, cwd: ws.path, command: win ? 'type new.txt && exit 3' : 'cat new.txt; exit 3' });
  if (!r.ok) throw new Error(r.message);
  await t.waitFor('terminal.exited', (e) => e.payload.runId === r.data.runId, 20000);
  const [run] = (await t.client.query('terminal.runs', { taskId })).data;
  expect(run).toMatchObject({ id: r.data.runId, cwd: ws.path, exitCode: 3, running: false });
  expect(run!.output).toContain('hello');

  // 停掉一个跑不完的命令
  const long = await t.client.command('terminal.run', { taskId, cwd: ws.path, command: win ? 'ping -n 30 127.0.0.1' : 'sleep 30' });
  if (!long.ok) throw new Error(long.message);
  expect((await t.client.query('terminal.runs', { taskId })).data.at(-1)).toMatchObject({ running: true });
  expect((await t.client.command('terminal.kill', { runId: long.data.runId })).ok).toBe(true);
  await t.waitFor('terminal.exited', (e) => e.payload.runId === long.data.runId, 20000);
  expect((await t.client.query('terminal.runs', { taskId })).data.at(-1)).toMatchObject({ running: false });

  // 目录不在了就不跑
  expect(await t.client.command('terminal.run', { taskId, cwd: join(ws.path, 'nope'), command: 'ls' })).toMatchObject({ ok: false, code: 'not_a_directory' });
}, 30000);

test('任务编号：从 1 往下数；同名的分支已经有了（比如换过数据目录），后面加上任务 id 的前几位', async () => {
  // 仓库里已经有一个 task/1-add-retry-to-login（上一份数据目录留下的）
  git(repo, 'branch', 'task/1-add-retry-to-login');
  const { taskId, ws } = await setup((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'));
  expect((await t.client.query('task.get', { taskId })).data?.number).toBe(1);
  const short = taskId.replace(/^task_/, '').slice(0, 6);
  expect(ws.branch).toBe(`task/1-${short}-add-retry-to-login`);
  expect(basename(ws.path)).toBe(`1-${short}`);
  // 下一个任务是 2 号；中文标题转不成英文，分支只用编号
  const p = (await t.client.query('project.list', {})).data[0]!;
  const created = await t.client.command('task.create', { need: '登录加重试', projectId: p.id, workspaceMode: 'worktree' });
  if (!created.ok) throw new Error(created.message);
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === created.data.taskId && e.payload.to === 'in_review');
  expect((await t.client.query('task.get', { taskId: created.data.taskId })).data?.number).toBe(2);
  expect((await t.client.query('workspace.get', { taskId: created.data.taskId })).data?.branch).toBe('task/2');
  // 太长的标题在单词边界截断
  const { slug } = await import('@amotask/modules');
  expect(slug('Clean up deprecated feature flags')).toBe('clean-up-deprecated-feature');
  expect(slug('Add retry to login')).toBe('add-retry-to-login');
  expect(slug('averyveryveryverylongsingleword-and-more-words-here')).toBe('averyveryveryverylongsinglewor');
});

test('合并后删远端分支：远端有这个分支时能删；删不掉（远端连不上）不算收尾失败，原因交回来', async () => {
  const origin = realpathSync(mkdtempSync(join(tmpdir(), 'amotask-origin-')));
  try {
    git(origin, 'init', '-q', '--bare', '-b', 'main');
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'push', '-q', '-u', 'origin', 'main');
    const { taskId, ws } = await setup((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'));
    expect((await t.client.query('workspace.changes', { taskId })).data.remoteBranch).toBe(false);
    // agent（或人）把任务分支推到了远端
    git(ws.path, 'add', '-A');
    git(ws.path, 'commit', '-q', '-m', 'wip');
    git(ws.path, 'push', '-q', 'origin', ws.branch!);
    expect((await t.client.query('workspace.changes', { taskId })).data.remoteBranch).toBe(true);
    const r = await t.client.command('run.finish', { taskId, action: 'merge', message: '加重试', deleteRemote: true });
    expect(r).toMatchObject({ ok: true, data: { remoteError: null } });
    expect(git(origin, 'branch', '--list', ws.branch!)).toBe('');
    expect(readFileSync(join(repo, 'new.txt'), 'utf8')).toBe('hello\n');
  } finally {
    rmSync(origin, { recursive: true, force: true });
  }
});

test('合并后删远端分支：远端连不上时合并照样完成，只报远端没删掉', async () => {
  const origin = realpathSync(mkdtempSync(join(tmpdir(), 'amotask-origin-')));
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  const { taskId, ws } = await setup((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'));
  git(ws.path, 'add', '-A');
  git(ws.path, 'commit', '-q', '-m', 'wip');
  git(ws.path, 'push', '-q', 'origin', ws.branch!);
  // 远端没了
  rmSync(origin, { recursive: true, force: true });
  const r = await t.client.command('run.finish', { taskId, action: 'merge', message: '加重试', deleteRemote: true });
  if (!r.ok) throw new Error(r.message);
  expect(r.data.remoteError).toBeTruthy();
  expect((await t.client.query('task.get', { taskId })).data?.status).toBe('done');
});

// 建一个只起了标题的任务，用 run.start 开始（不等它，方便中途看进度、取消）
async function startTask(projectId: string, need = 'Add retry to login') {
  const created = await t.client.command('task.create', { title: need, projectId, workspaceMode: 'worktree' });
  if (!created.ok) throw new Error(created.message);
  return { taskId: created.data.taskId, started: t.client.command('run.start', { taskId: created.data.taskId, prompt: need }) };
}
const win = process.platform === 'win32';

test('项目配置：开始前 git fetch（本地落后时说清楚），复制被忽略的文件，跑 setup 脚本；每一步都有进度', async () => {
  const origin = realpathSync(mkdtempSync(join(tmpdir(), 'amotask-origin-')));
  const other = realpathSync(mkdtempSync(join(tmpdir(), 'amotask-other-')));
  try {
    // 被忽略的文件：.env 写在项目的 .worktreeinclude 里，node_modules 写在项目设置里；secret.txt 被忽略但没写，不复制
    writeFileSync(join(repo, '.gitignore'), '.env\nnode_modules/\nsecret.txt\n');
    writeFileSync(join(repo, '.worktreeinclude'), '.env\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'ignore');
    git(origin, 'init', '-q', '--bare', '-b', 'main');
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'push', '-q', '-u', 'origin', 'main');
    // 别人往远端推了一个提交，本地的 main 落后一个
    git(other, 'clone', '-q', origin, '.');
    git(other, 'config', 'user.email', 'o@example.com');
    git(other, 'config', 'user.name', 'O');
    writeFileSync(join(other, 'remote.txt'), 'x\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-q', '-m', 'remote change');
    git(other, 'push', '-q', 'origin', 'main');
    writeFileSync(join(repo, '.env'), 'TOKEN=dev\n');
    writeFileSync(join(repo, 'secret.txt'), 'no\n');
    mkdirSync(join(repo, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(repo, 'node_modules', 'pkg', 'index.js'), 'ok\n');
    // 没被忽略、也没提交的新文件：就算写进清单也不复制
    writeFileSync(join(repo, 'draft.txt'), 'draft\n');

    t = await createTestHost({ adapters: [editor((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'))] });
    const p = await t.client.command('project.add', { path: repo });
    if (!p.ok) throw new Error(p.message);
    const setup = win ? 'echo hello-setup && if exist .env (exit 0) else (exit 1)' : 'echo hello-setup from "$(basename "$AMOTASK_PROJECT_PATH")" && test -f .env';
    expect((await t.client.command('project.configure', { projectId: p.data.projectId, setupScript: setup, include: 'node_modules/\ndraft.txt\n' })).ok).toBe(true);
    expect((await t.client.query('project.get', { projectId: p.data.projectId })).data).toMatchObject({ setupScript: setup, include: 'node_modules/\ndraft.txt\n', fetch: true });
    expect((await t.client.query('project.git', { projectId: p.data.projectId })).data?.worktreeInclude).toBe('.env\n');

    const { taskId, started } = await startTask(p.data.projectId);
    expect((await started).ok).toBe(true);
    await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
    const ws = (await t.client.query('workspace.get', { taskId })).data!;
    const prep = (await t.client.query('workspace.preparation', { taskId })).data!;
    expect(prep.running).toBe(false);
    expect(prep.steps.map((s) => [s.step, s.state])).toEqual([['fetch', 'warn'], ['worktree', 'done'], ['copy', 'done'], ['setup', 'done']]);
    expect(prep.steps[0]!.detail).toContain('落后 1 个提交');
    expect(prep.steps[2]!.detail).toContain('2 项');
    expect(prep.log).toContain('hello-setup');
    if (!win) expect(prep.log).toContain(`from ${basename(repo)}`);
    expect(readFileSync(join(ws.path, '.env'), 'utf8')).toBe('TOKEN=dev\n');
    expect(existsSync(join(ws.path, 'node_modules', 'pkg', 'index.js'))).toBe(true);
    expect(existsSync(join(ws.path, 'secret.txt'))).toBe(false);
    expect(existsSync(join(ws.path, 'draft.txt'))).toBe(false);
    // 本地分支没被动过：任务从本地的 main 开始
    expect(git(ws.path, 'log', '-1', '--format=%s', 'HEAD')).toBe('ignore');
    // 进度一步步发了出来
    expect(t.events.filter((e) => e.type === 'workspace.progress' && (e.payload as { taskId: string }).taskId === taskId).length).toBeGreaterThanOrEqual(8);
  } finally {
    rmSync(origin, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  }
});

test('项目配置：setup 脚本没跑成功不挡着任务，agent 照样开始；直接在项目目录里干活时不跑 setup', async () => {
  t = await createTestHost({ adapters: [editor((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'))] });
  const p = await t.client.command('project.add', { path: repo });
  if (!p.ok) throw new Error(p.message);
  await t.client.command('project.configure', { projectId: p.data.projectId, setupScript: 'echo broken && exit 3' });
  const { taskId, started } = await startTask(p.data.projectId);
  expect((await started).ok).toBe(true);
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
  const prep = (await t.client.query('workspace.preparation', { taskId })).data!;
  expect(prep.steps.map((s) => [s.step, s.state])).toEqual([['fetch', 'skipped'], ['worktree', 'done'], ['copy', 'skipped'], ['setup', 'failed']]);
  expect(prep.steps[3]!.detail).toContain('退出码 3');
  expect(prep.log).toContain('broken');

  const inPlace = await t.client.command('task.create', { title: 'in place', projectId: p.data.projectId, workspaceMode: 'in_place' });
  if (!inPlace.ok) throw new Error(inPlace.message);
  expect((await t.client.command('run.start', { taskId: inPlace.data.taskId, prompt: 'go' })).ok).toBe(true);
  expect((await t.client.query('workspace.preparation', { taskId: inPlace.data.taskId })).data).toBeNull();
});

test('项目配置：准备到一半可以取消，建了一半的 worktree 和分支删掉，任务回到待办；之后可以重新开始', async () => {
  t = await createTestHost({ adapters: [editor((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'))] });
  const p = await t.client.command('project.add', { path: repo });
  if (!p.ok) throw new Error(p.message);
  await t.client.command('project.configure', { projectId: p.data.projectId, setupScript: win ? 'ping -n 31 127.0.0.1 >nul' : 'sleep 30' });
  const { taskId, started } = await startTask(p.data.projectId);
  await t.waitFor('workspace.progress', (e) => e.payload.taskId === taskId && e.payload.steps.some((s) => s.step === 'setup' && s.state === 'running'), 20000);
  expect((await t.client.query('workspace.preparation', { taskId })).data?.running).toBe(true);
  expect((await t.client.command('workspace.cancelPrepare', { taskId })).ok).toBe(true);
  expect(await started).toMatchObject({ ok: false, code: 'cancelled' });
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'backlog');
  // 没留东西：worktree 目录和任务分支都没了
  expect(git(repo, 'branch', '--list', 'task/*')).toBe('');
  expect(existsSync(join(t.dataDir, 'worktrees', basename(repo), '1'))).toBe(false);
  expect((await t.client.query('workspace.get', { taskId })).data).toBeNull();
  expect((await t.client.query('workspace.preparation', { taskId })).data?.steps.find((s) => s.step === 'setup')?.state).toBe('cancelled');
  // 不在准备时取消：说清楚
  expect(await t.client.command('workspace.cancelPrepare', { taskId })).toMatchObject({ ok: false, code: 'not_preparing' });

  // 改掉 setup 再开始一次，正常走完
  await t.client.command('project.configure', { projectId: p.data.projectId, setupScript: '' });
  expect((await t.client.command('run.start', { taskId, prompt: 'again' })).ok).toBe(true);
  await t.waitFor('task.statusChanged', (e) => e.payload.taskId === taskId && e.payload.to === 'in_review');
  expect((await t.client.query('workspace.get', { taskId })).data?.branch).toBe('task/1-add-retry-to-login');
});

test('Host 重启后收拾残局：准备到一半的删掉建了一半的 worktree，任务回到待办；收尾到一半、改动还没处理的回到待审阅', async () => {
  const { taskId: reviewing } = await setup((cwd) => writeFileSync(join(cwd, 'new.txt'), 'hello\n'));
  const p = (await t.client.query('project.list', {})).data[0]!;
  const created = await t.client.command('task.create', { title: 'half prepared', projectId: p.id, workspaceMode: 'worktree' });
  if (!created.ok) throw new Error(created.message);
  const taskId = created.data.taskId;
  // 模拟上次 Host 在准备到一半时退出：worktree 建好了、setup 还在跑，任务停在准备中；另一个任务停在收尾中
  const path = join(t.dataDir, 'worktrees', basename(repo), '2');
  git(repo, 'worktree', 'add', '-q', '-b', 'task/2-half-prepared', path, 'HEAD');
  const db = t.host.kernel.db;
  db.prepare("UPDATE tasks SET status = 'preparing' WHERE id = ?").run(taskId);
  db.prepare("UPDATE tasks SET status = 'finishing' WHERE id = ?").run(reviewing);
  const steps = [
    { step: 'fetch', state: 'skipped', detail: '' },
    { step: 'worktree', state: 'done', detail: 'task/2-half-prepared' },
    { step: 'copy', state: 'skipped', detail: '' },
    { step: 'setup', state: 'running', detail: '' },
  ];
  db.prepare('INSERT INTO workspace_prep (task_id, steps, log, running, repo_path, path, branch) VALUES (?, ?, ?, 1, ?, ?, ?)').run(taskId, JSON.stringify(steps), 'npm install…', repo, path, 'task/2-half-prepared');

  await t.restart();
  expect((await t.client.query('task.get', { taskId })).data?.status).toBe('backlog');
  expect(existsSync(path)).toBe(false);
  expect(git(repo, 'branch', '--list', 'task/2-half-prepared')).toBe('');
  const prep = (await t.client.query('workspace.preparation', { taskId })).data!;
  expect(prep.running).toBe(false);
  expect(prep.steps.find((s) => s.step === 'setup')).toMatchObject({ state: 'failed' });
  expect(prep.steps.find((s) => s.step === 'setup')?.detail).toContain('Host 重启');
  expect((await t.client.query('task.get', { taskId: reviewing })).data?.status).toBe('in_review');
  // 回到待办的任务可以重新开始
  expect((await t.client.command('run.start', { taskId, prompt: 'again' })).ok).toBe(true);
});

test('Host 把构建号和谁拉起的写进 host.json：桌面应用靠它看 Host 是不是旧版本、退出时该不该停掉它', async () => {
  const { readHostFile } = await import('@amotask/protocol/node');
  t = await createTestHost({ build: 'abc123', launchedBy: 'desktop', adapters: [editor(() => {})] });
  expect(readHostFile(t.dataDir)).toMatchObject({ build: 'abc123', launchedBy: 'desktop' });
  await t.stop();
  // 在终端里起的 Host 两样都没有：桌面应用退出时不会停它
  t = await createTestHost({ adapters: [editor(() => {})] });
  const file = readHostFile(t.dataDir);
  expect(file?.build).toBeUndefined();
  expect(file?.launchedBy).toBeUndefined();
});

test('Host 的日志：写进数据目录的 logs/host.log，满了就滚动，最多留三份', async () => {
  const { logWriter } = await import('@amotask/host');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'amotask-log-')));
  try {
    const log = logWriter(dir, 200);
    log.write('INFO', ['第一行 %s', 'hello']);
    expect(readFileSync(log.file, 'utf8')).toMatch(/^\d{4}-\d\d-\d\dT.* INFO 第一行 hello\n$/);
    for (let i = 0; i < 20; i++) log.write('ERROR', [`第 ${i} 行，写长一点让它滚动`]);
    expect(existsSync(`${log.file}.1`)).toBe(true);
    expect(existsSync(`${log.file}.2`)).toBe(true);
    expect(existsSync(`${log.file}.3`)).toBe(false);
    expect(readFileSync(log.file, 'utf8')).toContain('第 19 行');
    t = await createTestHost({ adapters: [editor(() => {})] }); // afterEach 要停一个 Host
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
