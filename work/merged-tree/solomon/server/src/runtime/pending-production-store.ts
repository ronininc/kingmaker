import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { getSqliteDir } from '../utils/runtime-paths.js';

/** Small durable proposal store. All compare-and-set writes are atomic across processes. */
export class PendingProductionStore<T> {
  private handle: DatabaseSync | undefined;
  private db(): DatabaseSync {
    if (!this.handle) {
      const dir = join(getSqliteDir(), 'nodes');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, 'pending-production.db');
      const db = new DatabaseSync(file);
      chmodSync(file, 0o600);
      db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
      db.exec('CREATE TABLE IF NOT EXISTS pending (key TEXT PRIMARY KEY, value TEXT NOT NULL);');
      db.exec('CREATE TABLE IF NOT EXISTS confirmation_history (sequence INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, correlation TEXT NOT NULL, value TEXT NOT NULL); CREATE INDEX IF NOT EXISTS confirmation_history_key ON confirmation_history(key, sequence);');
      this.handle = db;
    }
    return this.handle;
  }
  get(key: string): T | undefined {
    const row = this.db().prepare('SELECT value FROM pending WHERE key=?').get(key) as { value: string } | undefined;
    return row ? JSON.parse(row.value) as T : undefined;
  }
  set(key: string, value: T): void {
    this.db().prepare('INSERT OR REPLACE INTO pending (key,value) VALUES (?,?)').run(key, JSON.stringify(value));
  }
  replace(key: string, expected: T, value: T): boolean {
    return this.db().prepare('UPDATE pending SET value=? WHERE key=? AND value=?')
      .run(JSON.stringify(value), key, JSON.stringify(expected)).changes === 1;
  }
  delete(key: string): void { this.db().prepare('DELETE FROM pending WHERE key=?').run(key); }
  appendHistory(key: string, correlationId: string, value: unknown): void {
    this.db().prepare('INSERT INTO confirmation_history (key,correlation,value) VALUES (?,?,?)').run(key, correlationId, JSON.stringify(value));
  }
  history(key: string, after = 0, limit = 100): Array<{ sequence: number; value: unknown }> {
    return (this.db().prepare('SELECT sequence,value FROM confirmation_history WHERE key=? AND sequence>? ORDER BY sequence LIMIT ?')
      .all(key, after, limit) as Array<{sequence: number; value: string}>).map(row => ({sequence: row.sequence, value: JSON.parse(row.value)}));
  }
  deleteIfMatches(key: string, expected: T): boolean {
    return this.db().prepare('DELETE FROM pending WHERE key=? AND value=?').run(key, JSON.stringify(expected)).changes === 1;
  }
  clear(): void { this.db().exec('DELETE FROM pending'); }
  transaction<R>(operation: () => R): R {
    const db = this.db();
    db.exec('BEGIN IMMEDIATE');
    try { const result = operation(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  get size(): number { return Number((this.db().prepare('SELECT COUNT(*) AS count FROM pending').get() as { count: number }).count); }
  *[Symbol.iterator](): IterableIterator<[string, T]> {
    const rows = this.db().prepare('SELECT key,value FROM pending ORDER BY rowid').all() as Array<{key: string; value: string}>;
    for (const row of rows) yield [row.key, JSON.parse(row.value) as T];
  }
  *values(): IterableIterator<T> { for (const [, value] of this) yield value; }
  *keys(): IterableIterator<string> { for (const [key] of this) yield key; }
}
