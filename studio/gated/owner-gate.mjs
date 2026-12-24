// The human authority gate. Automation may prepare a request and may act on a
// signed approval; nothing here can create one. An approval is an Ed25519
// signature by the pinned owner key over one exact action and subject. It
// expires, and the durable ledger lets it be spent once, even across restarts.
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { chmodSync, lstatSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const GATED_ACTIONS = Object.freeze(['tool-acquire', 'workflow-run', 'service-transition', 'maintenance', 'release-handoff']);
export const MAX_APPROVAL_MS = 15 * 60_000;
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const fields = ['tenant', 'action', 'subjectSha256', 'nonce', 'expiresAt'];
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{4,80}$/.test(value);
export const exactKeys = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join() === [...keys].sort().join();

/** JSON with sorted keys, so one subject always has one digest. Refuses anything JSON would silently change. */
export function canonical(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype)
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  throw Error('GATE_SUBJECT_NOT_PLAIN_JSON');
}
export const subjectDigest = subject => sha256(canonical(subject));
export const approvalBytes = a => Buffer.from(JSON.stringify(['kingmaker-owner-gate/1', ...fields.map(k => a[k])]));

/** What automation is allowed to do on its own: describe the exact thing it wants. Grants nothing. */
export function createApprovalRequest({ tenant, action, subject, ttlMs = 10 * 60_000, now = Date.now, nonce = randomBytes(18).toString('base64url') }) {
  if (!id(tenant) || !GATED_ACTIONS.includes(action) || !id(nonce) || !Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_APPROVAL_MS)
    throw Error('GATE_REQUEST_INVALID');
  return Object.freeze({ tenant, action, subjectSha256: subjectDigest(subject), nonce, expiresAt: now() + ttlMs });
}

export function createOwnerGate({ ownerPublicKey, tenant, ledgerPath, now = Date.now }) {
  const key = createPublicKey(ownerPublicKey);
  if (key.asymmetricKeyType !== 'ed25519' || !id(tenant)) throw Error('GATE_OWNER_KEY_REQUIRED');
  if (ledgerPath !== ':memory:') {
    const dir = lstatSync(dirname(ledgerPath));
    if (!dir.isDirectory() || dir.uid !== process.getuid() || dir.mode & 0o077) throw Error('GATE_PRIVATE_LEDGER_REQUIRED');
  }
  const db = new DatabaseSync(ledgerPath);
  if (ledgerPath !== ':memory:') chmodSync(ledgerPath, 0o600);
  db.exec('PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS spent (nonce TEXT PRIMARY KEY, action TEXT NOT NULL, subject TEXT NOT NULL, at INTEGER NOT NULL) STRICT');
  return Object.freeze({
    /** Spend one approval on one exact action and subject, or throw. The caller acts only after this returns. */
    require({ action, subject, approval }) {
      if (!exactKeys(approval, [...fields, 'signature']) || !GATED_ACTIONS.includes(action) ||
          approval.tenant !== tenant || approval.action !== action || !id(approval.nonce) ||
          typeof approval.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(approval.signature) ||
          !Number.isSafeInteger(approval.expiresAt)) throw Error('OWNER_APPROVAL_REQUIRED');
      if (approval.subjectSha256 !== subjectDigest(subject)) throw Error('OWNER_APPROVAL_SUBJECT_MISMATCH');
      if (!verify(null, approvalBytes(approval), key, Buffer.from(approval.signature, 'base64url'))) throw Error('OWNER_APPROVAL_REQUIRED');
      const at = now();
      if (approval.expiresAt <= at || approval.expiresAt - at > MAX_APPROVAL_MS) throw Error('OWNER_APPROVAL_EXPIRED');
      const spent = db.prepare('INSERT OR IGNORE INTO spent VALUES (?,?,?,?)').run(approval.nonce, action, approval.subjectSha256, at);
      if (Number(spent.changes) !== 1) throw Error('OWNER_APPROVAL_ALREADY_USED');
      return Object.freeze({ schema: 'kingmaker.owner-gate-receipt/1', action, subjectSha256: approval.subjectSha256, nonce: approval.nonce, spentAt: at });
    },
    spent: () => db.prepare('SELECT nonce, action, subject, at FROM spent ORDER BY at, nonce').all().map(row => ({ ...row })),
    close: () => db.close(),
  });
}
