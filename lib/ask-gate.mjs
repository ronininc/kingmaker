// How the owner answers a gated request: a button or their voice, never a typed code. The request is read once, shown in
// plain words, and exactly what was shown is what gets signed. The runner still checks the signature and spends it once.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { oneLine } from './permission-cards.mjs';
import { approvalBytes, GATED_ACTIONS, subjectDigest } from './owner-gate.mjs';
import { gateStatus, readPrivateJson, writeOnce } from './gated-runner.mjs';

const WORDS = Object.freeze({ 'tool-acquire': 'bring in a tool', 'workflow-run': 'run a workflow', 'service-transition': 'change a running service', maintenance: 'do maintenance', 'release-handoff': 'hand off a release' });
/** More than a person can read on one card is not something they can agree to. */
export const MAX_SHOWN = 2200;

/** The owner's signing key, made once and readable only by this account. */
export function ownerKey(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir); if (!st.isDirectory() || st.uid !== process.getuid() || st.mode & 0o077) throw Error('GATE_PRIVATE_FOLDER_REQUIRED');
  const file = join(dir, 'owner-private.pem');
  if (!existsSync(file)) {
    const temp = `${file}.${process.pid}`, fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { writeFileSync(fd, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' })); fsyncSync(fd); } finally { closeSync(fd); }
    try { linkSync(temp, file); } catch (error) { if (error.code !== 'EEXIST') throw error; } finally { unlinkSync(temp); }
  }
  return file;
}
export function readOwnerKey(file) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== process.getuid() || st.mode & 0o077) throw Error('The owner key must be readable by its owner only.');
    return createPrivateKey(readFileSync(fd));
  } finally { closeSync(fd); }
}
export const ownerPublicKey = file => createPublicKey(readOwnerKey(file)).export({ type: 'spki', format: 'pem' });

const lines = (value, pad = '') => value !== null && typeof value === 'object'
  ? Object.entries(value).flatMap(([k, v]) => v !== null && typeof v === 'object' ? [`${pad}${oneLine(k)}:`, ...lines(v, `${pad}  `)] : [`${pad}${oneLine(k)}: ${oneLine(v).replace(/\n/g, ' ')}`]) : [`${pad}${oneLine(value)}`];
/** One waiting request in plain words, or why it cannot be asked. */
export function readQuestion(root, nonce) {
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(nonce ?? '')) throw Error('Name one request.');
  const { request, subject } = readPrivateJson(join(root, 'requests', `${nonce}.json`));
  if (request.nonce !== nonce || !GATED_ACTIONS.includes(request.action) || request.subjectSha256 !== subjectDigest(subject)) throw Error('The request does not match its subject.');
  const what = WORDS[request.action], name = oneLine(subject?.tool ?? subject?.service ?? subject?.name ?? subject?.id ?? '', 60).replace(/\s+/g, ' '), body = lines(subject).join('\n');
  if (body.length > MAX_SHOWN) throw Error('This request is too long to read on one card, so it cannot be approved. It has to be split.');
  return { request, title: `Kingmaker wants to ${what}`, body, spoken: `Kingmaker wants to ${what}${name ? `: ${name}` : ''}. Yes or no?` };
}
export function recordAnswer({ root, question, keyFile, word, by, now = Date.now }) {
  const { request } = question, name = `${request.nonce}.json`;
  if (word !== 'yes') { writeOnce(join(root, 'declined', name), { nonce: request.nonce, at: now(), by }); return 'declined'; }
  if (request.expiresAt <= now()) throw Error('OWNER_APPROVAL_EXPIRED');
  writeOnce(join(root, 'approvals', name), { ...request, signature: sign(null, approvalBytes(request), readOwnerKey(keyFile)).toString('base64url') });
  return 'approved';
}

/** Inside the running Kingmaker: each waiting request is said aloud and put on a card, one at a time. */
export function createGatePrompter({ root, keyFile, desk, say, log = () => {}, now = Date.now, everyMs = 3000 }) {
  const asked = new Set(); let timer = null, busy = false;
  async function look() {
    if (busy || desk.pending()) return null; busy = true;
    try {
      const row = gateStatus({ root, now }).find(r => r.state === 'waiting-for-owner' && !asked.has(r.nonce)); if (!row) return null;
      asked.add(row.nonce); let question;
      try { question = readQuestion(root, row.nonce); } catch (error) { await say(`A request is waiting that I can't put to you. ${error.message}`); return null; }
      const answer = word => async () => {
        try { const done = recordAnswer({ root, question, keyFile, word, by: 'owner', now }); log('gate_answer', { answer: done }); if (done === 'approved') await say('Approved, once.'); }
        catch (error) { await say(error.message === 'OWNER_APPROVAL_EXPIRED' ? 'That request ran out of time. Nothing was approved.' : `Not approved: ${error.message}`); }
      };
      desk.holdForOwner('owner-gate', answer('yes'), { title: question.title, line: question.body, ttlMs: question.request.expiresAt - now(), no: answer('no') });
      await say(question.spoken); return row.nonce;
    } finally { busy = false; }
  }
  return { look, start() { timer = setInterval(() => { void look().catch(error => log('gate_prompt_failed', { message: String(error?.message).slice(0, 160) })); }, everyMs); timer.unref?.(); }, stop() { clearInterval(timer); } };
}
