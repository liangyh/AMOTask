import { execFile } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { CommandError, migrate, type Kernel, type Module } from '@amotask/kernel';
import { newId, type Project, type ProjectGit } from '@amotask/protocol';

// project 模块：登记本机上的项目目录。它知道目录在哪、是不是 git 仓库、有哪些分支；不动仓库里的任何东西。

// 只读地问 git。不经过 shell，带超时；失败了返回 null。
const git = (cwd: string, args: string[]): Promise<string | null> =>
  new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: 10_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout) => resolve(err ? null : stdout.trim()));
  });

async function inspect(path: string): Promise<ProjectGit> {
  const none: ProjectGit = { isGit: false, hasCommits: false, current: null, defaultBranch: null, branches: [], remote: null };
  if (!existsSync(path) || (await git(path, ['rev-parse', '--show-toplevel'])) === null) return none;
  const [head, current, list, remote, originHead] = await Promise.all([
    git(path, ['rev-parse', '--verify', '-q', 'HEAD']),
    git(path, ['symbolic-ref', '--short', '-q', 'HEAD']),
    git(path, ['branch', '--format=%(refname:short)']),
    git(path, ['remote', 'get-url', 'origin']),
    git(path, ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD']),
  ]);
  const branches = (list ?? '').split('\n').map((b) => b.trim()).filter((b) => b && !b.startsWith('('));
  // 远端说了默认分支就用它（本地也得有这个分支）；没说就猜 main、master
  const fromRemote = originHead?.replace(/^origin\//, '');
  const defaultBranch = [fromRemote, 'main', 'master'].find((b) => b && branches.includes(b)) ?? null;
  return { isGit: true, hasCommits: !!head, current: current || null, defaultBranch, branches, remote: remote || null };
}

interface Row { id: string; name: string; path: string; is_git: number; created_at: number }
const toProject = (r: Row): Project => ({ id: r.id, name: r.name, path: r.path, isGit: r.is_git === 1, createdAt: r.created_at });

export function projectModule(): Module {
  return {
    name: 'project',
    setup(k: Kernel) {
      migrate(k.db, 'project', [
        `CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          path TEXT NOT NULL UNIQUE,
          is_git INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        )`,
      ]);

      k.commands.register('project.add', 'project', (p, ctx) => {
        const given = resolve(p.path.trim());
        if (!existsSync(given) || !statSync(given).isDirectory()) throw new CommandError('not_a_directory', `这个位置不是一个文件夹：${given}`);
        // 同一个目录经由不同的写法（符号链接、大小写）只登记一次
        const path = realpathSync(given);
        const had = k.db.prepare('SELECT * FROM projects WHERE path = ?').get(path) as Row | undefined;
        if (had) return { projectId: had.id };
        const project: Project = {
          id: newId('proj'), name: p.name?.trim() || basename(path), path, isGit: existsSync(join(path, '.git')), createdAt: Date.now(),
        };
        k.db
          .prepare('INSERT INTO projects (id, name, path, is_git, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(project.id, project.name, project.path, project.isGit ? 1 : 0, project.createdAt);
        ctx.emit('project.added', { project });
        return { projectId: project.id };
      });

      // 只是从列表里拿掉，不动磁盘上的任何东西
      k.commands.register('project.remove', 'project', (p, ctx) => {
        const r = k.db.prepare('DELETE FROM projects WHERE id = ?').run(p.projectId);
        if (!r.changes) throw new CommandError('not_found', `没有项目 ${p.projectId}`);
        ctx.emit('project.removed', { projectId: p.projectId });
        return {};
      });

      k.queries.register('project.list', () => (k.db.prepare('SELECT * FROM projects ORDER BY created_at').all() as unknown as Row[]).map(toProject));
      k.queries.register('project.git', async (p) => {
        const r = k.db.prepare('SELECT * FROM projects WHERE id = ?').get(p.projectId) as Row | undefined;
        if (!r) throw new Error(`没有项目 ${p.projectId}`);
        return inspect(r.path);
      });
      k.queries.register('project.get', (p) => {
        const r = k.db.prepare('SELECT * FROM projects WHERE id = ?').get(p.projectId) as Row | undefined;
        return r ? toProject(r) : null;
      });
    },
  };
}
