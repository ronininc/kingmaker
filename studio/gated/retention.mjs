// Durable enrollment and workflow receipts. Append-only and hash-chained, so a
// restart keeps them and an edited or deleted row is noticed. Never stores secrets.
import { chmodSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { canonical, sha256 } from './owner-gate.mjs';

const secretish = /private|secret|password|passphrase|token|credential|cookie/i;
function refuseSecrets(value) {
  if (Array.isArray(value)) return value.forEach(refuseSecrets);
  if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { if (secretish.test(k)) throw Error(`RETENTION_REFUSES_SECRET_FIELD ${k}`); refuseSecrets(v); }
  else if (typeof value === 'string' && /-----BEGIN [A-Z ]*PRIVATE KEY/.test(value)) throw Error('RETENTION_REFUSES_SECRET_VALUE');
}
export function openRetention(path, { now = Date.now } = {}) {
  const db = new DatabaseSync(path);
  if (path !== ':memory:') chmodSync(path, 0o600);
  db.exec('PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS kept (seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL, prev TEXT NOT NULL, link TEXT NOT NULL, UNIQUE(kind,id)) STRICT');
  const link = r => sha256(JSON.stringify([r.seq, r.kind, r.id, r.body, r.at, r.prev]));
  const head = () => db.prepare('SELECT seq, link FROM kept ORDER BY seq DESC LIMIT 1').get() ?? { seq: 0, link: '0'.repeat(64) };
  return Object.freeze({
    keep(kind, id, body) {
      if (!['enrollment', 'workflow-receipt'].includes(kind) || !/^[A-Za-z0-9_.:-]{3,120}$/.test(id ?? '')) throw Error('RETENTION_RECORD_INVALID');
      refuseSecrets(body); const text = canonical(body);
      db.exec('BEGIN IMMEDIATE');
      try {
        const old = db.prepare('SELECT body, link FROM kept WHERE kind=? AND id=?').get(kind, id);
        if (old && old.body !== text) throw Error('RETENTION_RECORD_IS_IMMUTABLE');
        let kept = old?.link;
        if (!old) { const last = head(), row = { seq: last.seq + 1, kind, id, body: text, at: now(), prev: last.link }; kept = link(row);
          db.prepare('INSERT INTO kept VALUES (?,?,?,?,?,?,?)').run(row.seq, kind, id, text, row.at, row.prev, kept); }
        db.exec('COMMIT'); return kept;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    get(kind, id) { const row = db.prepare('SELECT body FROM kept WHERE kind=? AND id=?').get(kind, id); return row ? JSON.parse(row.body) : null; },
    /** Pass a head saved elsewhere to notice rows cut from the end; the chain alone cannot show that. */
    verify(expectedHead = null) {
      let prev = '0'.repeat(64), seq = 0;
      for (const row of db.prepare('SELECT * FROM kept ORDER BY seq').all()) { seq += 1; if (row.seq !== seq || row.prev !== prev || link(row) !== row.link) return { ok: false, brokenAt: row.seq }; prev = row.link; }
      return { ok: expectedHead === null || expectedHead === prev, count: seq, head: prev };
    },
    close: () => db.close(),
  });
}
