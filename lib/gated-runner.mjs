// Automatic tooling behind the gate. Automation files a request and stops. When
// the owner's signed approval appears, the runner checks it, runs the one bound
// handler once, and writes a receipt. No approval means no action, for ever.
// An interrupted run stays "started" for owner review; it is never retried.
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonical, createApprovalRequest, exactKeys, subjectDigest } from './owner-gate.mjs';

const folders = ['requests', 'approvals', 'declined', 'started', 'receipts'];
const requestId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{4,80}$/.test(value);
export function readPrivateJson(path, max = 64 * 1024) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== process.getuid() || st.mode & 0o077 || st.size > max) throw Error('GATE_PRIVATE_FILE_REQUIRED');
    return JSON.parse(readFileSync(fd, 'utf8'));
  } finally { closeSync(fd); }
}
export function writeOnce(path, value) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(fd, `${JSON.stringify(value, null, 1)}\n`); fsyncSync(fd); } finally { closeSync(fd); }
}
export function openGateFolder(root) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const dir of [root, ...folders.map(name => join(root, name))]) {
    if (dir !== root) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = lstatSync(dir);
    if (!st.isDirectory() || st.uid !== process.getuid() || st.mode & 0o077) throw Error('GATE_PRIVATE_FOLDER_REQUIRED');
  }
  return root;
}
export function fileRequest({ root, tenant, action, subject, ttlMs, now }) {
  openGateFolder(root);
  const request = createApprovalRequest({ tenant, action, subject, ttlMs, now });
  writeOnce(join(root, 'requests', `${request.nonce}.json`), { request, subject });
  return request;
}
export function gateStatus({ root, now = Date.now }) {
  openGateFolder(root);
  return readdirSync(join(root, 'requests')).filter(name => name.endsWith('.json')).sort().map(name => {
    const nonce = name.slice(0, -5), { request } = readPrivateJson(join(root, 'requests', name));
    const has = folder => existsSync(join(root, folder, name));
    const state = has('receipts') ? readPrivateJson(join(root, 'receipts', name)).outcome
      : has('started') ? 'interrupted-needs-owner-review' : has('declined') ? 'declined' : request.expiresAt <= now() ? 'expired'
      : has('approvals') ? 'approved-waiting' : 'waiting-for-owner';
    return { nonce, action: request.action, subjectSha256: request.subjectSha256, state };
  });
}
/** One pass. handlers: { [action]: async (subject, gateReceipt) => plain JSON result }. */
export async function runApproved({ root, gate, handlers, now = Date.now }) {
  const done = [];
  for (const item of gateStatus({ root, now }).filter(row => row.state === 'approved-waiting')) {
    const name = `${item.nonce}.json`;
    const { request, subject } = readPrivateJson(join(root, 'requests', name));
    const handler = Object.hasOwn(handlers, request.action) ? handlers[request.action] : null;
    if (typeof handler !== 'function') { done.push({ nonce: item.nonce, outcome: 'refused', reason: 'NO_HANDLER_BOUND' }); continue; }
    let gateReceipt;
    try {
      const approval = readPrivateJson(join(root, 'approvals', name));
      if (!requestId(item.nonce) || request.nonce !== item.nonce || approval.nonce !== item.nonce ||
          request.subjectSha256 !== subjectDigest(subject)) throw Error('OWNER_APPROVAL_SUBJECT_MISMATCH');
      gateReceipt = gate.require({ action: request.action, subject, approval });
    } catch (error) { done.push({ nonce: item.nonce, outcome: 'refused', reason: error.message }); continue; }
    writeOnce(join(root, 'started', name), gateReceipt);
    let receipt;
    try { receipt = { outcome: 'completed', gate: gateReceipt, result: JSON.parse(canonical(await handler(subject, gateReceipt) ?? null)) }; }
    catch (error) { receipt = { outcome: 'failed', gate: gateReceipt, reason: String(error?.message ?? error).slice(0, 300) }; }
    writeOnce(join(root, 'receipts', name), receipt);
    done.push({ nonce: item.nonce, outcome: receipt.outcome, ...(receipt.reason ? { reason: receipt.reason } : {}) });
  }
  return done;
}
export const isApprovalFile = value => exactKeys(value, ['tenant', 'action', 'subjectSha256', 'nonce', 'expiresAt', 'signature']);
