import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

export function openDb(file: string): Db {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec('CREATE TABLE IF NOT EXISTS _migrations (owner TEXT NOT NULL, idx INTEGER NOT NULL, PRIMARY KEY (owner, idx))');
  return db;
}

// 每个模块管自己的表。statements 只追加不修改，已经跑过的不会再跑。
export function migrate(db: Db, owner: string, statements: readonly string[]): void {
  const done = db.prepare('SELECT COALESCE(MAX(idx), -1) AS n FROM _migrations WHERE owner = ?').get(owner) as { n: number };
  for (let i = done.n + 1; i < statements.length; i++) {
    db.exec('BEGIN');
    try {
      db.exec(statements[i]!);
      db.prepare('INSERT INTO _migrations (owner, idx) VALUES (?, ?)').run(owner, i);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}
