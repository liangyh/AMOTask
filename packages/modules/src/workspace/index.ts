import { execFile, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve, sep } from 'node:path';
import { CommandError, cleanOutput, killTree, migrate, outputDecoder, spawnShell, type Kernel, type Module } from '@amotask/kernel';
import type { ChangedFile, PrepStep, Workspace } from '@amotask/protocol';

// workspace 模块：任务的工作区。按建任务时选的方式，给任务建一个分支和一个 worktree，或者直接用项目目录；
// 算改动，收尾时合并、保留或丢弃，并清理。它不知道 agent，也不知道任务的状态机。
// git 一律直接调系统的 git：行为要和用户在终端里看到的完全一致。

interface Row {
  task_id: string; repo_path: string; mode: string; path: string; branch: string | null;
  base_branch: string | null; base_commit: string | null; status: string; created_at: number; pr_url: string | null;
}
const toWorkspace = (r: Row): Workspace => ({
  taskId: r.task_id, repoPath: r.repo_path, mode: r.mode as Workspace['mode'], path: r.path, branch: r.branch,
  baseBranch: r.base_branch, baseCommit: r.base_commit, status: r.status as Workspace['status'], prUrl: r.pr_url, createdAt: r.created_at,
});

// 开 PR：默认调系统的 gh。测试里换成替身。没装 gh 时抛出 code 为 ENOENT 的错误。
export type GhRunner = (args: string[], cwd: string) => Promise<string>;
const systemGh: GhRunner = (args, cwd) =>
  new Promise((resolve, reject) => {
    execFile('gh', args, { cwd, timeout: 60_000, env: { ...process.env, GH_PROMPT_DISABLED: '1' } }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(new Error((stderr || err.message).trim()), { code: (err as NodeJS.ErrnoException).code }));
      else resolve(stdout);
    });
  });

// GitHub 的远端地址换成网页上开 PR 的链接；不是 GitHub 的返回 null
export function compareUrl(remote: string, base: string, branch: string): string | null {
  const m = /github\.com[:/]([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(remote.trim());
  return m ? `https://github.com/${m[1]}/${m[2]}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branch)}?expand=1` : null;
}

class GitError extends Error {
  constructor(readonly args: string[], readonly stderr: string) {
    super(`git ${args.join(' ')} 失败：${stderr.trim().split('\n').slice(-2).join(' ')}`);
  }
}

// 不经过 shell，带超时。提交时用固定的身份，不依赖用户有没有配过 user.name。
function git(cwd: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env }, timeout: 60_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new GitError(args, stderr || err.message));
      else resolve(stdout);
    });
  });
}
const tryGit = (cwd: string, args: string[]) => git(cwd, args).then((s) => s.trim(), () => null);
// GIT_ALTERNATE_OBJECT_DIRECTORIES 里的一项：路径里有分隔符或以引号开头时，按 git 的规矩加引号
const alternate = (path: string) => (path.includes(delimiter) || path.startsWith('"') ? `"${path.replace(/[\\"]/g, '\\$&')}"` : path);

// 能取消的 git：git fetch 可能要等网络，取消时把它停掉
function gitAbortable(cwd: string, args: string[], signal: AbortSignal, timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeout, signal, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new GitError(args, stderr || err.message));
      else resolve(stdout);
    });
  });
}

// 把一串路径从标准输入交给 git（路径可能很多，放在命令行上会超长）。git check-ignore 一个都不匹配时退出码是 1，不算错
function gitStdin(cwd: string, args: string[], input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
    child.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 || code === 1 ? resolve(out) : reject(new GitError(args, err))));
    child.stdin.end(input);
  });
}

// 把项目目录里被 git 忽略、又写在复制清单里的文件或目录复制到 worktree（比如 .env）。清单的写法和 .gitignore 一样。
// 只复制真的被 git 忽略的：还没提交的新文件不算。用异步复制，大目录也不会卡住 Host。
async function copyIgnored(from: string, to: string, patterns: string, signal: AbortSignal): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), 'amotask-include-'));
  try {
    const list = join(dir, 'include');
    writeFileSync(list, `${patterns}\n`);
    // 符合清单、又没被跟踪的；整个目录都符合时只算一项（目录名带 /）
    const matched = (await git(from, ['ls-files', '-z', '--others', '--ignored', '--directory', `--exclude-from=${list}`])).split('\0').filter(Boolean);
    if (!matched.length) return [];
    const ignored = (await gitStdin(from, ['check-ignore', '-z', '--stdin'], `${matched.join('\0')}\0`)).split('\0').filter(Boolean);
    const copied: string[] = [];
    for (const rel of ignored) {
      if (signal.aborted) break;
      const name = rel.replace(/\/$/, '');
      await mkdir(dirname(join(to, name)), { recursive: true });
      await cp(join(from, name), join(to, name), { recursive: true, force: true, verbatimSymlinks: true });
      copied.push(name);
    }
    return copied;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// 在 worktree 里跑项目的 setup 脚本（比如 npm install）。超过时间就停掉；取消时连子进程一起停
const SETUP_MINUTES = 20;
const SETUP_LOG = 64 * 1024; // setup 的输出只留最后这么多
function runSetup(script: string, cwd: string, env: Record<string, string>, signal: AbortSignal, onOutput: (text: string) => void): Promise<{ code: number | null; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawnShell(script, { cwd, env });
    let timedOut = false;
    let ended = false;
    const stop = () => killTree(child);
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, SETUP_MINUTES * 60_000);
    signal.addEventListener('abort', stop, { once: true });
    const emit = (text: string) => {
      if (text) onOutput(cleanOutput(text));
    };
    // stdout、stderr 各用一个解码器，半行不会串到一起
    const out = outputDecoder();
    const err = outputDecoder();
    child.stdout?.on('data', (d: Buffer) => emit(out.write(d)));
    child.stderr?.on('data', (d: Buffer) => emit(err.write(d)));
    const end = (code: number | null, error?: string) => {
      if (ended) return;
      ended = true;
      emit(out.end() + err.end());
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (error) onOutput(`\n${error}\n`);
      resolve({ code, timedOut });
    };
    child.on('error', (e) => end(null, e.message));
    child.on('close', (code) => end(code));
  });
}

// 分支名里只留英文、数字和连字符；标题是中文时就只用任务编号。
// 太长时在单词边界截断，不截出半个词（clean-up-deprecated-feature-flags → clean-up-deprecated-feature）
export const slug = (title: string) => {
  const s = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (s.length <= 30) return s;
  const cut = s.slice(0, 31).lastIndexOf('-');
  return (cut > 10 ? s.slice(0, cut) : s.slice(0, 30)).replace(/-+$/, '');
};

// 在这台设备上打开一个目录：用文件管理器，或者开一个终端窗口停在那里。
// 起的是系统自带的程序，和 Host 脱开，不等它结束。
export type Opener = (kind: 'folder' | 'terminal', path: string) => Promise<void>;
const systemOpen: Opener = (kind, path) => {
  const win = process.platform === 'win32';
  const mac = process.platform === 'darwin';
  const [cmd, args]: [string, string[]] =
    kind === 'folder'
      ? mac ? ['open', [path]] : win ? ['explorer.exe', [path]] : ['xdg-open', [path]]
      : mac ? ['open', ['-a', 'Terminal', path]] : win ? ['cmd.exe', ['/c', 'start', 'AMOTask', '/D', path, 'cmd.exe']] : ['x-terminal-emulator', [`--working-directory=${path}`]];
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.once('error', (e) => reject(new Error(`打不开：${e.message}`)));
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
};

export function workspaceModule(opts: { worktreesDir: string; open?: Opener; gh?: GhRunner }): Module {
  // 必须是绝对路径：git worktree add 是在项目仓库里执行的，相对路径会被建到仓库里面去
  const worktreesDir = resolve(opts.worktreesDir);
  // 正在准备工作区的任务：取消时用它停掉正在跑的 git fetch 或 setup 脚本
  const preparing = new Map<string, AbortController>();
  // setup 脚本正在跑时的输出（跑完存进数据库）
  const liveLogs = new Map<string, string>();
  return {
    name: 'workspace',
    async stop() {
      for (const c of preparing.values()) c.abort();
    },
    // 上次 Host 退出时还在准备的（准备到一半重启了）：建了一半的 worktree 和分支删掉，那一步标成没做完。
    // 任务的状态由 run 模块放回待办
    async start(k: Kernel) {
      const rows = k.db.prepare('SELECT * FROM workspace_prep WHERE running = 1').all() as { task_id: string; steps: string; log: string; repo_path: string | null; path: string | null; branch: string | null }[];
      for (const r of rows) {
        // 重新打开到一半的任务还留着上次收尾过的记录，那不算准备好了
        const done = k.db.prepare("SELECT 1 FROM workspaces WHERE task_id = ? AND status = 'active'").get(r.task_id);
        if (!done && r.repo_path && r.path) {
          await tryGit(r.repo_path, ['worktree', 'remove', '--force', r.path]);
          if (r.branch) await tryGit(r.repo_path, ['branch', '-D', r.branch]);
          if (existsSync(r.path) && r.path.startsWith(worktreesDir + sep)) rmSync(r.path, { recursive: true, force: true });
          await tryGit(r.repo_path, ['worktree', 'prune']);
        }
        const steps = (JSON.parse(r.steps) as PrepStep[]).map((s) => (s.state === 'running' ? { ...s, state: 'failed' as const, detail: '准备到一半 Host 重启了，没做完。再发一次就会重新准备' } : s));
        k.db.prepare('UPDATE workspace_prep SET steps = ?, running = 0 WHERE task_id = ?').run(JSON.stringify(steps), r.task_id);
        k.events.append('workspace.progress', { taskId: r.task_id, steps });
      }
    },
    setup(k: Kernel) {
      migrate(k.db, 'workspace', [
        `CREATE TABLE workspaces (
          task_id TEXT PRIMARY KEY,
          repo_path TEXT NOT NULL,
          mode TEXT NOT NULL,
          path TEXT NOT NULL,
          branch TEXT,
          base_branch TEXT,
          base_commit TEXT,
          status TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )`,
        `CREATE TABLE workspace_problems (task_id TEXT PRIMARY KEY, reason TEXT NOT NULL)`,
        `ALTER TABLE workspaces ADD COLUMN pr_url TEXT`,
        `CREATE TABLE workspace_prep (task_id TEXT PRIMARY KEY, steps TEXT NOT NULL, log TEXT NOT NULL, running INTEGER NOT NULL)`,
        // 建好的 worktree 在哪：准备到一半 Host 重启了，下次启动时按这个把半成品删掉
        `ALTER TABLE workspace_prep ADD COLUMN repo_path TEXT`,
        `ALTER TABLE workspace_prep ADD COLUMN path TEXT`,
        `ALTER TABLE workspace_prep ADD COLUMN branch TEXT`,
        // 这一列不再用了：曾经记过任务开始时项目目录的快照，现在直接在项目目录里干活的任务只看没提交的改动（D33）
        `ALTER TABLE workspaces ADD COLUMN base_tree TEXT`,
      ]);
      const savePrep = (taskId: string, steps: PrepStep[], log: string) =>
        k.db
          .prepare('INSERT INTO workspace_prep (task_id, steps, log, running) VALUES (?, ?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET steps = excluded.steps, log = excluded.log, running = excluded.running')
          .run(taskId, JSON.stringify(steps), log, preparing.has(taskId) ? 1 : 0);
      const get = (taskId: string) => k.db.prepare('SELECT * FROM workspaces WHERE task_id = ?').get(taskId) as Row | undefined;
      const need = (taskId: string): Row => {
        const r = get(taskId);
        if (!r) throw new CommandError('not_found', `任务 ${taskId} 没有工作区`);
        return r;
      };
      const save = (w: Workspace) =>
        k.db
          .prepare(
            `INSERT INTO workspaces (task_id, repo_path, mode, path, branch, base_branch, base_commit, status, created_at, pr_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(task_id) DO UPDATE SET repo_path = excluded.repo_path, mode = excluded.mode, path = excluded.path, branch = excluded.branch,
               base_branch = excluded.base_branch, base_commit = excluded.base_commit, status = excluded.status, created_at = excluded.created_at, pr_url = excluded.pr_url`,
          )
          .run(w.taskId, w.repoPath, w.mode, w.path, w.branch, w.baseBranch, w.baseCommit, w.status, w.createdAt, w.prUrl ?? null);

      // 看改动时不往项目的 .git 里写任何东西，也不碰工作区真正的索引。
      // 索引复制一份到临时目录，没跟踪的文件只在这份索引里登记一下（git add -N，不存内容）；
      // 这一步 git 要写的对象也写进临时目录（GIT_OBJECT_DIRECTORY），项目自己的对象库只读。算完整个临时目录删掉。
      const withScratch = async <T>(path: string, fn: (env: Record<string, string>) => Promise<T>): Promise<T> => {
        const dir = mkdtempSync(join(tmpdir(), 'amotask-index-'));
        try {
          const [real, objects] = (await git(path, ['rev-parse', '--path-format=absolute', '--git-path', 'index', '--git-path', 'objects'])).split(/\r?\n/);
          const tmp = join(dir, 'index');
          if (existsSync(real!)) copyFileSync(real!, tmp);
          mkdirSync(join(dir, 'objects'));
          const env = {
            GIT_INDEX_FILE: tmp,
            GIT_OBJECT_DIRECTORY: join(dir, 'objects'),
            GIT_ALTERNATE_OBJECT_DIRECTORIES: [alternate(objects!), process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES].filter(Boolean).join(delimiter),
          };
          await git(path, ['add', '-N', '--', ':/'], env);
          return await fn(env);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      };
      // 改动对比谁。用 worktree 的任务对比开始时的提交：任务分支上的提交也是任务的成果，合并前要能看到。
      // 直接在项目目录里干活的任务只看还没提交的（对比现在的 HEAD），和在终端里 git status 看到的一致
      const baseOf = (r: Row) => (r.mode === 'in_place' ? 'HEAD' : r.base_commit!);

      k.commands.register('workspace.prepare', 'workspace', async (p, ctx) => {
        const had = get(p.taskId);
        // 重新打开（D36）：上次的工作区收尾过了，这次重新准备。没准备成时上次的记录原样留着
        const again = !!p.reopen && !!had && had.status !== 'active';
        if (had && !again) return { path: had.path };
        // 没准备成：记下原因（任务页要显示），发事件，命令失败。不会悄悄换一种方式。
        const fail = (reason: string): never => {
          k.db.prepare('INSERT INTO workspace_problems (task_id, reason) VALUES (?, ?) ON CONFLICT(task_id) DO UPDATE SET reason = excluded.reason').run(p.taskId, reason);
          ctx.emit('workspace.prepareFailed', { taskId: p.taskId, reason });
          throw new CommandError('prepare_failed', reason);
        };
        const top = await tryGit(p.repoPath, ['rev-parse', '--show-toplevel']);
        // 从哪开始：指定了基线分支就用它，没指定就用项目目录现在所在的位置
        const wanted = p.mode === 'worktree' && p.base ? p.base : null;
        if (top && wanted && (await tryGit(p.repoPath, ['rev-parse', '--verify', '-q', `refs/heads/${wanted}`])) === null) fail(`项目里没有分支 ${wanted}，建不了 worktree。`);
        const head = top ? await tryGit(p.repoPath, ['rev-parse', wanted ? `refs/heads/${wanted}` : 'HEAD']) : null;
        const baseBranch = wanted ?? (head ? await tryGit(p.repoPath, ['symbolic-ref', '--short', '-q', 'HEAD']) : null);
        // 重新打开时，上次留着分支的（只保留分支、开了 PR）接着用那个分支，前提是它还在。
        // 合并过的、分支已经不在了的，和新任务一样从基线分支现在的位置新开一个
        const kept = again && p.mode === 'worktree' && had!.mode === 'worktree' && (had!.status === 'kept' || had!.status === 'pr') ? had!.branch : null;
        const keepOn = kept && top && (await tryGit(p.repoPath, ['rev-parse', '--verify', '-q', `refs/heads/${kept}`])) !== null ? kept : null;
        // 直接在项目目录里干活：不建分支。是 git 仓库的话记下开始时的提交，之后可以对比着看改动。
        let w: Workspace = {
          taskId: p.taskId, repoPath: p.repoPath, mode: 'in_place', path: p.repoPath, branch: null, baseBranch, baseCommit: head,
          status: 'active', prUrl: null, createdAt: Date.now(),
        };
        if (p.mode === 'worktree') {
          if (!top) fail('这个项目不是 git 仓库，建不了 worktree。新建任务时改选「直接在项目目录里」，或者先在项目里 git init 并提交一次。');
          if (!head) fail('这个仓库还没有任何提交，建不了 worktree。先提交一次，或者新建任务时改选「直接在项目目录里」。');
          // 分支和目录用任务编号起名：task/12-login-retry、worktrees/项目/12。
          // 同名的分支或目录已经有了（比如换过数据目录、编号又从头数），后面加上任务 id 的前几位
          const short = p.taskId.replace(/^task_/, '').slice(0, 6);
          const name = p.number ? String(p.number) : short;
          const taken = async (b: string, dir: string) => existsSync(dir) || (await tryGit(p.repoPath, ['rev-parse', '--verify', '-q', `refs/heads/${b}`])) !== null;
          const named = (n: string) => ({ branch: ['task', [n, slug(p.title)].filter(Boolean).join('-')].join('/'), path: join(worktreesDir, basename(p.repoPath), n) });
          let { branch, path } = named(name);
          if (keepOn) {
            // 接着用上次的分支：只要找一个空着的目录
            branch = keepOn;
            for (let i = 2; existsSync(path); i++) path = named(`${name}-${short}-${i}`).path;
          } else {
            if (name !== short && (await taken(branch, path))) ({ branch, path } = named(`${name}-${short}`));
            // 重新打开过不止一次、上次的分支又还留着：接着往后编号
            for (let i = 2; again && (await taken(branch, path)); i++) ({ branch, path } = named(`${name}-${short}-${i}`));
          }
          mkdirSync(join(worktreesDir, basename(p.repoPath)), { recursive: true });

          // 准备分四步，每一步发 workspace.progress，界面上看得到进行到哪了；能随时取消（workspace.cancelPrepare）
          const ctrl = new AbortController();
          preparing.set(p.taskId, ctrl);
          const steps: PrepStep[] = (['fetch', 'worktree', 'copy', 'setup'] as const).map((step) => ({ step, state: 'pending', detail: '' }));
          let log = '';
          const mark = (step: PrepStep['step'], state: PrepStep['state'], detail = '') => {
            Object.assign(steps.find((s) => s.step === step)!, { state, detail });
            savePrep(p.taskId, steps, log);
            ctx.emit('workspace.progress', { taskId: p.taskId, steps: steps.map((s) => ({ ...s })) });
          };
          let created = false;
          // 取消：停在哪一步就把哪一步标成取消；建了一半的 worktree 和分支删掉，不留东西，下次重新来。
          // 接着用的是上次留下的分支时，分支不是这次建的，不删
          const cancelled = async (step: PrepStep['step']): Promise<never> => {
            if (created) {
              await tryGit(p.repoPath, ['worktree', 'remove', '--force', path]);
              if (!keepOn) await tryGit(p.repoPath, ['branch', '-D', branch]);
              if (existsSync(path) && path.startsWith(worktreesDir + sep)) rmSync(path, { recursive: true, force: true });
            }
            mark(step, 'cancelled');
            throw new CommandError('cancelled', again ? '准备已取消，任务还是完成的状态。' : '准备已取消，任务回到了待办。');
          };
          const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
          try {
            // 1. 拉取远端：只更新远端引用，不动本地分支（主工作区可能正检出着它）。本地落后时说清楚，任务照样从本地的开始
            const remote = await tryGit(p.repoPath, ['remote', 'get-url', 'origin']);
            if (!remote) mark('fetch', 'skipped', '项目没有远端');
            else if (p.fetch === false) mark('fetch', 'skipped', '项目设置里关掉了');
            else {
              mark('fetch', 'running');
              const fetched = await gitAbortable(p.repoPath, ['fetch', '--quiet', '--no-tags', 'origin', ...(baseBranch ? [baseBranch] : [])], ctrl.signal, 30_000).then(() => true, () => false);
              if (ctrl.signal.aborted) await cancelled('fetch');
              if (!fetched) mark('fetch', 'warn', baseBranch ? `连不上远端，任务从本地的 ${baseBranch} 开始` : '连不上远端');
              else {
                const behind = baseBranch ? Number(await tryGit(p.repoPath, ['rev-list', '--count', `${head}..refs/remotes/origin/${baseBranch}`])) || 0 : 0;
                if (behind) mark('fetch', 'warn', `本地的 ${baseBranch} 比远端落后 ${behind} 个提交。任务从本地的 ${baseBranch} 开始；想从最新的开始，先在项目目录里 git pull`);
                else mark('fetch', 'done', baseBranch ? `本地的 ${baseBranch} 已经是最新的` : '');
              }
            }

            // 2. 建分支和 worktree
            if (ctrl.signal.aborted) await cancelled('worktree');
            mark('worktree', 'running');
            try {
              await git(p.repoPath, keepOn ? ['worktree', 'add', path, branch] : ['worktree', 'add', '-b', branch, path, head!]);
              created = true;
              // 记下建到哪了，Host 这时候重启的话靠它收拾。不是这次建的分支不记，免得被当成半成品删掉
              k.db.prepare('UPDATE workspace_prep SET repo_path = ?, path = ?, branch = ? WHERE task_id = ?').run(p.repoPath, path, keepOn ? null : branch, p.taskId);
            } catch (e) {
              mark('worktree', 'failed', msg(e));
              // 上次留下的分支正被别的目录检出着（比如项目目录切到了它）：git 不让再检出一份。说清楚，不替人切分支
              if (keepOn && /already (checked out|used by)/i.test(msg(e))) fail(`上次留下的分支 ${branch} 正被别的目录检出着，建不了 worktree。先在那个目录里切到别的分支，再重新打开。（${msg(e)}）`);
              fail(`建 worktree 失败：${msg(e)}`);
            }
            mark('worktree', 'done', branch);

            // 3. 复制被 git 忽略的文件：项目里的 .worktreeinclude 加上项目设置里写的
            if (ctrl.signal.aborted) await cancelled('copy');
            const includeFile = join(top!, '.worktreeinclude');
            const patterns = [existsSync(includeFile) ? readFileSync(includeFile, 'utf8') : '', p.include ?? ''].join('\n').trim();
            if (!patterns) mark('copy', 'skipped', '没有要复制的（项目里没有 .worktreeinclude，项目设置里也没写）');
            else {
              mark('copy', 'running');
              try {
                const copied = await copyIgnored(top!, path, patterns, ctrl.signal);
                if (ctrl.signal.aborted) await cancelled('copy');
                if (copied.length) mark('copy', 'done', `复制了 ${copied.length} 项：${copied.slice(0, 5).join('、')}${copied.length > 5 ? ' 等' : ''}`);
                else mark('copy', 'skipped', '项目目录里没有符合清单的被忽略文件');
              } catch (e) {
                if (e instanceof CommandError) throw e;
                mark('copy', 'warn', `复制时出错：${msg(e)}`);
              }
            }

            // 4. setup 脚本：没跑成功标成 failed，但不挡着任务，agent 照样开始，缺什么可以让它补
            if (ctrl.signal.aborted) await cancelled('setup');
            const script = p.setup?.trim();
            if (!script) mark('setup', 'skipped', '项目设置里没写 setup 脚本');
            else {
              mark('setup', 'running');
              const env = { AMOTASK_PROJECT_PATH: top!, AMOTASK_WORKSPACE_PATH: path, AMOTASK_BRANCH: branch };
              const r = await runSetup(script, path, env, ctrl.signal, (text) => {
                log = (log + text).slice(-SETUP_LOG);
                liveLogs.set(p.taskId, log);
              });
              if (ctrl.signal.aborted) await cancelled('setup');
              if (r.code === 0) mark('setup', 'done', '跑完了');
              else mark('setup', 'failed', r.timedOut ? `超过 ${SETUP_MINUTES} 分钟没跑完，已经停掉。任务照样开始` : `没跑成功（退出码 ${r.code ?? '—'}）。任务照样开始，缺什么可以让 agent 补上`);
            }
          } finally {
            preparing.delete(p.taskId);
            liveLogs.delete(p.taskId);
            savePrep(p.taskId, steps, log);
          }
          w = { ...w, mode: 'worktree', path, branch };
          // 接着上次的分支做：改动还是对比这个分支从基线分出来的地方，上一轮做的也看得到
          if (keepOn) w.baseCommit = (await tryGit(p.repoPath, ['merge-base', branch, head!])) ?? had!.base_commit ?? head;
        }
        save(w);
        // 这次准备成了，上次失败留下的原因作废
        k.db.prepare('DELETE FROM workspace_problems WHERE task_id = ?').run(p.taskId);
        ctx.emit('workspace.ready', { workspace: w });
        return { path: w.path };
      });

      // 收尾的第一步：只决定改动的去向，不删任何东西。失败了工作区原样留着。
      k.commands.register('workspace.finish', 'workspace', async (p, ctx) => {
        const row = need(p.taskId);
        if (row.status !== 'active') throw new CommandError('already_finished', '这个任务的工作区已经收尾过了');
        const fail = (reason: string, conflicts?: string[]): never => {
          ctx.emit('workspace.finishFailed', { taskId: p.taskId, action: p.action, reason, ...(conflicts ? { conflicts } : {}) });
          throw new CommandError(conflicts ? 'conflict' : 'finish_failed', reason);
        };
        const done = (status: Workspace['status'], prUrl: string | null = null) => {
          const w = { ...toWorkspace(row), status, prUrl };
          save(w);
          ctx.emit('workspace.finished', { workspace: w, action: p.action });
          return {};
        };
        // 不隔离的工作区没有分支可合并：收尾只是把状态记下来
        if (row.mode === 'in_place') return done(p.action === 'discard' ? 'discarded' : 'kept');
        if (p.action === 'discard') return done('discarded');

        const branch = row.branch!;
        const message = p.message?.trim() || '完成任务';
        // 用户自己配过提交身份就用用户的，没配过就用固定的身份，不让提交因为这个失败
        const who: Record<string, string> = (await tryGit(row.path, ['config', 'user.email']))
          ? {}
          : { GIT_AUTHOR_NAME: 'AMOTask', GIT_AUTHOR_EMAIL: 'amotask@localhost', GIT_COMMITTER_NAME: 'AMOTask', GIT_COMMITTER_EMAIL: 'amotask@localhost' };
        try {
          // 先把工作区里没提交的改动提交到任务分支上
          if ((await git(row.path, ['status', '--porcelain'])).trim()) {
            await git(row.path, ['add', '-A']);
            await git(row.path, ['commit', '-m', message], who);
          }
          if (p.action === 'keep') return done('kept');

          // 推送并开 PR：推到 origin，再用 gh 开 PR。没装 gh 就只推送，给一个去网页上开 PR 的链接。
          if (p.action === 'pr') {
            const remote = await tryGit(row.repo_path, ['remote', 'get-url', 'origin']);
            if (!remote) fail('这个项目没有远端 origin，推不上去。选「只保留分支」，或者先给项目加上远端。');
            await git(row.path, ['push', '-u', 'origin', branch]);
            const base = row.base_branch ?? 'main';
            const [title, ...rest] = message.split('\n');
            let url: string | null = null;
            try {
              const out = await (opts.gh ?? systemGh)(['pr', 'create', '--base', base, '--head', branch, '--title', title!.trim(), '--body', rest.join('\n').trim() || title!.trim()], row.path);
              url = /https?:\/\/\S+/.exec(out)?.[0] ?? null;
            } catch (e) {
              const err = e as NodeJS.ErrnoException;
              // 没装 gh：分支已经推上去了，给开 PR 的链接
              if (err.code === 'ENOENT') url = compareUrl(remote!, base, branch);
              // 这个分支已经有 PR 了：gh 会在报错里给出它的地址
              else if (/already exists/i.test(err.message)) url = /https?:\/\/\S+/.exec(err.message)?.[0] ?? null;
              else fail(`分支已经推到远端，但开 PR 失败了：${err.message.split('\n').slice(-2).join(' ')}`);
            }
            return done('pr', url);
          }

          // 合并要在主工作区里做（基线分支在那里检出）。主工作区不干净、或不在基线分支上时不动它。
          const current = await tryGit(row.repo_path, ['symbolic-ref', '--short', '-q', 'HEAD']);
          if (row.base_branch && current !== row.base_branch) fail(`主工作区现在在分支 ${current ?? '（游离）'} 上，不在 ${row.base_branch} 上。切回去再合并，或者选「只保留分支」。`);
          if ((await git(row.repo_path, ['status', '--porcelain'])).trim()) fail('主工作区里有没提交的改动。先提交或收起来再合并，或者选「只保留分支」。');
          if (!/^[1-9]/.test((await git(row.repo_path, ['rev-list', '--count', `${row.base_commit}..${branch}`])).trim())) fail('任务分支上没有新的提交，没有东西可以合并。');

          try {
            if ((p.method ?? 'squash') === 'squash') {
              await git(row.repo_path, ['merge', '--squash', branch]);
              await git(row.repo_path, ['commit', '-m', message], who);
            } else {
              await git(row.repo_path, ['merge', '--no-ff', '-m', message, branch], who);
            }
          } catch (e) {
            // 冲突：先记下冲突的文件（交回给 agent 时要用），再把主工作区恢复成合并前的样子，任务分支和 worktree 都留着
            const conflicts = ((await tryGit(row.repo_path, ['diff', '--name-only', '--diff-filter=U'])) ?? '').split('\n').filter(Boolean);
            await tryGit(row.repo_path, ['reset', '--merge']);
            fail(`合并时有冲突，主工作区已经恢复原样。可以让 agent 先把 ${row.base_branch ?? '基线分支'} 合进任务分支、解决冲突，再来合并。`, conflicts);
          }
          return done('merged');
        } catch (e) {
          if (e instanceof CommandError) throw e;
          return fail(e instanceof Error ? e.message : String(e));
        }
      });

      k.commands.register('workspace.open', 'workspace', async (p) => {
        const row = need(p.taskId);
        // 工作区收尾之后 worktree 已经删了，这时打开项目目录
        const path = existsSync(row.path) ? row.path : row.repo_path;
        if (!existsSync(path)) throw new CommandError('not_found', `目录不在了：${path}`);
        try {
          await (opts.open ?? systemOpen)(p.in, path);
        } catch (e) {
          throw new CommandError('open_failed', e instanceof Error ? e.message : String(e));
        }
        return {};
      });

      // 收尾的第二步：删掉 worktree 和不再需要的分支。到这一步改动已经有了去向，所以可以强制删。
      // 可以重复执行；删不掉的目录（比如被别的程序占着）不算失败，告诉调用方就行。
      k.commands.register('workspace.cleanup', 'workspace', async (p) => {
        const row = need(p.taskId);
        if (row.status === 'active') throw new CommandError('not_finished', '工作区还没收尾，不能清理');
        if (row.mode === 'in_place') return { leftover: null };
        if (existsSync(row.path)) {
          const removed = await tryGit(row.repo_path, ['worktree', 'remove', '--force', row.path]);
          // git 没删掉时自己删。只删数据目录下面的东西。
          if (removed === null && row.path.startsWith(worktreesDir + sep)) {
            try {
              rmSync(row.path, { recursive: true, force: true });
            } catch {
              // 删不掉就留着，下面会报给调用方
            }
          }
        }
        await tryGit(row.repo_path, ['worktree', 'prune']);
        // 只保留分支、开了 PR 的，本地分支留着
        if (row.status !== 'kept' && row.status !== 'pr' && row.branch && !p.keepBranch) await tryGit(row.repo_path, ['branch', '-D', row.branch]);
        // 合并之后删远端分支：要联网，删不掉（没网、没权限、已经被别人删了）不算清理失败，把原因交回去
        let remoteError: string | null = null;
        if (p.deleteRemote && row.status === 'merged' && row.branch) {
          try {
            await git(row.repo_path, ['push', 'origin', '--delete', row.branch]);
          } catch (e) {
            remoteError = (e instanceof Error ? e.message : String(e)).split('\n').filter(Boolean).slice(-2).join(' ');
          }
        }
        return { leftover: existsSync(row.path) ? row.path : null, remoteError };
      });

      k.queries.register('workspace.get', (p) => {
        const r = get(p.taskId);
        return r ? toWorkspace(r) : null;
      });

      // 彻底删除任务时删掉工作区的记录。不动 git，也不动磁盘上的目录（收尾时已经清理过了）
      k.commands.register('workspace.forget', 'workspace', (p, ctx) => {
        const r = get(p.taskId);
        if (r?.status === 'active') throw new CommandError('not_finished', '工作区还在用，先收尾或放弃任务');
        if (preparing.has(p.taskId)) throw new CommandError('busy', '工作区正在准备，先取消');
        for (const table of ['workspaces', 'workspace_problems', 'workspace_prep']) k.db.prepare(`DELETE FROM ${table} WHERE task_id = ?`).run(p.taskId);
        ctx.emit('workspace.forgotten', { taskId: p.taskId });
        return {};
      });

      k.queries.register('workspace.list', () => (k.db.prepare('SELECT * FROM workspaces ORDER BY created_at').all() as unknown as Row[]).map(toWorkspace));

      k.commands.register('workspace.cancelPrepare', 'workspace', async (p) => {
        const c = preparing.get(p.taskId);
        if (!c) throw new CommandError('not_preparing', '这个任务现在没在准备工作区');
        c.abort();
        return {};
      });

      k.queries.register('workspace.preparation', (p) => {
        const r = k.db.prepare('SELECT * FROM workspace_prep WHERE task_id = ?').get(p.taskId) as { steps: string; log: string } | undefined;
        if (!r) return null;
        return { steps: JSON.parse(r.steps) as PrepStep[], log: liveLogs.get(p.taskId) ?? r.log, running: preparing.has(p.taskId) };
      });

      k.queries.register('workspace.problem', (p) => {
        const r = k.db.prepare('SELECT reason FROM workspace_problems WHERE task_id = ?').get(p.taskId) as { reason: string } | undefined;
        return { reason: r?.reason ?? null };
      });

      k.queries.register('workspace.changes', async (p) => {
        const r = get(p.taskId);
        const empty = { files: [], additions: 0, deletions: 0, uncommitted: false, commits: 0, baseAhead: 0, repoClean: null, onBase: null, remote: null, remoteBranch: false };
        if (!r || r.status !== 'active' || !r.base_commit) return empty;
        // 收尾面板要用的：任务分支上几个提交、基线又多了几个提交、项目目录干不干净、在不在基线分支上
        const count = async (cwd: string, range: string) => Number(await tryGit(cwd, ['rev-list', '--count', range])) || 0;
        const worktree = r.mode === 'worktree';
        const [commits, baseAhead, repoStatus, current, remote, remoteBranch] = await Promise.all([
          worktree ? count(r.path, `${r.base_commit}..HEAD`) : Promise.resolve(0),
          r.base_branch ? count(r.repo_path, `${r.base_commit}..refs/heads/${r.base_branch}`) : Promise.resolve(0),
          worktree ? tryGit(r.repo_path, ['status', '--porcelain']) : Promise.resolve(null),
          worktree ? tryGit(r.repo_path, ['symbolic-ref', '--short', '-q', 'HEAD']) : Promise.resolve(null),
          worktree ? tryGit(r.repo_path, ['remote', 'get-url', 'origin']) : Promise.resolve(null),
          // 远端有没有这个分支：只看本地记下的远端引用（推送、fetch 之后才有），不联网
          worktree && r.branch ? tryGit(r.repo_path, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${r.branch}`]) : Promise.resolve(null),
        ]);
        const extra = {
          commits, baseAhead,
          repoClean: worktree && repoStatus !== null ? repoStatus === '' : null,
          onBase: worktree && r.base_branch ? current === r.base_branch : null,
          remote: remote || null,
          remoteBranch: !!remoteBranch,
        };
        const base = baseOf(r);
        return withScratch(r.path, async (env) => {
          // -z：路径原样给出（中文、空格都不转义），改名的旧名和新名分开给
          const stat = (await git(r.path, ['diff', '--numstat', '-M', '-z', base], env)).split('\0');
          const names = (await git(r.path, ['diff', '--name-status', '-M', '-z', base], env)).split('\0');
          const kind = new Map<string, string>();
          for (let i = 0; i + 1 < names.length; ) {
            const status = names[i++]!;
            const first = names[i++]!;
            // 改名和复制后面跟两个路径，取新的
            kind.set(status[0] === 'R' || status[0] === 'C' ? names[i++]! : first, status[0]!);
          }
          const files: ChangedFile[] = [];
          for (let i = 0; i < stat.length; i++) {
            const m = /^([^\t]*)\t([^\t]*)\t([\s\S]*)$/.exec(stat[i]!);
            if (!m) continue;
            // 改名的这一条路径是空的，旧名和新名在后面两条里
            const path = m[3] || stat[(i += 2)]!;
            const k2 = kind.get(path);
            files.push({ path, additions: Number(m[1]) || 0, deletions: Number(m[2]) || 0, status: k2 === 'A' ? 'added' : k2 === 'D' ? 'deleted' : k2 === 'R' ? 'renamed' : 'modified' });
          }
          return {
            files,
            additions: files.reduce((n, f) => n + f.additions, 0),
            deletions: files.reduce((n, f) => n + f.deletions, 0),
            uncommitted: !!(await git(r.path, ['status', '--porcelain'])).trim(),
            ...extra,
          };
        });
      });

      k.queries.register('workspace.diff', async (p) => {
        const r = get(p.taskId);
        if (!r || r.status !== 'active' || !r.base_commit) return { diff: '' };
        return withScratch(r.path, async (env) => ({ diff: await git(r.path, ['diff', '-M', baseOf(r), '--', p.path], env) }));
      });
    },
  };
}
