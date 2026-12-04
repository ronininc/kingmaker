// Chrome starts this process. stdout is reserved for framed native messages.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
const manifest = JSON.parse(readFileSync(new URL('./extension/manifest.json', import.meta.url), 'utf8'));
const extensionId = [...createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32)].map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');
if (process.argv[2] !== `chrome-extension://${extensionId}/`) process.exit(1);
let buffer = Buffer.alloc(0), account = '', helpers = [], version = null, pending = null, polling = false;
// What the connected extension can do beyond Google previews. Only names this host also relays are kept.
const KNOWN_CAPABILITIES = ['web-read'];
let capabilities = [];
// POLL CADENCE (2026-09-28: a fixed 2 s poll was ~3,900 requests in 4 h on a swapping 8 GB Mac).
//  - A server that holds polls (reply `longPoll: true`) answers only when a job exists or ~25 s pass, so the
//    next poll goes out right away: jobs are still picked up instantly, idle costs ~2 requests a minute.
//  - An older server that answers at once: idle polls back off 2 s → 4 s → 8 s → 10 s (its connection window
//    is 15 s, so it must stay under that), reset the moment a job arrives.
//  - The server unreachable (Solomon closed or restarting): exponential 2 s → 60 s, reset on success.
//  - A read in progress: 2 s heartbeats (the server permits one job; it must see this connector alive).
const LONG_POLL_WAIT_MS = 25000;
let nextTimer = null, failures = 0, idleStreak = 0;
export function nextPollDelayMs({ failed = false, failures: f = 0, longPoll = false, gotWork = false, busy = false, idleStreak: idle = 0 } = {}) {
  if (failed) return Math.min(60000, 2000 * 2 ** Math.max(0, f - 1));
  if (busy || gotWork) return busy ? 2000 : 0;
  if (longPoll) return 250;
  return Math.min(10000, 2000 * 2 ** Math.max(0, idle - 1));
}
function schedule(ms) {
  if (nextTimer) clearTimeout(nextTimer);
  nextTimer = setTimeout(() => { nextTimer = null; void poll(); }, ms);
}
const send = value => {
  const data = Buffer.from(JSON.stringify(value));
  if (data.length > 128 * 1024) return;
  const header = Buffer.alloc(4); header.writeUInt32LE(data.length);
  process.stdout.write(Buffer.concat([header, data]));
};
// UPDATE HANDSHAKE: the app keeps the folder Chrome loaded current (desktop/chrome-extension-update.mjs) and
// records where it is in connector-install.json beside this script. This host only READS that record and the
// folder's manifest.json and tells the extension the version on disk; the extension decides whether to reload
// itself (update-handshake.js). Nothing is written, and Chrome cannot name any path or file through it.
const DISK_CHECK_MS = 30000;
let diskCheckedAt = 0, lastDisk = '';
// Same shape as extensionAccess() (desktop/chrome-extension-update.mjs) and solomonManifestAccess().
function manifestAccess(m) {
  const list = v => Array.isArray(v) ? v.filter(x => typeof x === 'string') : [];
  return [...new Set([
    ...list(m?.permissions).map(p => `permission:${p}`),
    ...list(m?.optional_permissions).map(p => `optional-permission:${p}`),
    ...list(m?.host_permissions).map(h => `host:${h}`),
    ...list(m?.optional_host_permissions).map(h => `optional-host:${h}`),
    ...(Array.isArray(m?.content_scripts) ? m.content_scripts.flatMap(s => list(s?.matches).map(x => `content:${x}`)) : []),
    ...list(m?.externally_connectable?.matches).map(x => `external:${x}`),
  ])].sort();
}
function diskVersion() {
  try {
    const record = JSON.parse(readFileSync(new URL('./connector-install.json', import.meta.url), 'utf8'));
    if (typeof record?.folder !== 'string' || !isAbsolute(record.folder)) return null;
    const disk = JSON.parse(readFileSync(join(record.folder, 'manifest.json'), 'utf8'));
    if (disk?.key !== manifest.key || typeof disk.version !== 'string' || !/^\d{1,5}(\.\d{1,5}){0,3}$/.test(disk.version)) return null;
    return { version: disk.version, access: manifestAccess(disk) };
  } catch { return null; }
}
function reportDiskVersion(force = false) {
  if (!force && Date.now() - diskCheckedAt < DISK_CHECK_MS) return;
  diskCheckedAt = Date.now();
  const disk = diskVersion();
  const signature = disk ? JSON.stringify(disk) : '';
  if (!disk || (!force && signature === lastDisk)) return;
  lastDisk = signature;
  send({ kind: 'disk-version', ...disk });
}
async function call(path, body, timeoutMs = 5000) {
  const response = await fetch(`http://127.0.0.1:3001/api/google-browser${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
  });
  if (!response.ok) throw new Error('LOCAL_SERVER_UNAVAILABLE');
  return response.json();
}
async function poll() {
  if (!account || polling) return;
  polling = true;
  const current = account;
  let delay = 2000;
  try {
    // Keep the heartbeat alive during a read; the backend permits one job.
    const busy = Boolean(pending);
    const waitMs = busy ? 0 : LONG_POLL_WAIT_MS;
    const reply = await call('/poll', { account: current, helpers, version, busy, waitMs, capabilities }, waitMs + 5000);
    const { job, brainJob, webJob } = reply;
    failures = 0;
    if (account !== current) return;
    send({ kind: 'status', connected: true });
    reportDiskVersion();
    if (pending && Date.now() - pending.started > (pending.kind === 'brain' ? 90000 : pending.kind === 'web' ? 45000 : 30000)) pending = null;
    let gotWork = false;
    if (job && !pending && job.account === current) {
      pending = { id: job.id, started: Date.now(), kind: 'google' };
      send({ kind: 'google-read', job });
      gotWork = true;
    } else if (webJob && !pending && capabilities.includes('web-read') && typeof webJob.id === 'string' && typeof webJob.url === 'string') {
      pending = { id: webJob.id, started: Date.now(), kind: 'web' };
      send({ kind: 'web-read', job: { id: webJob.id, url: webJob.url, purpose: webJob.purpose, deadlineMs: webJob.deadlineMs } });
      gotWork = true;
    } else if (brainJob && !pending && helpers.includes(brainJob.brain)) {
      pending = { id: brainJob.id, started: Date.now(), kind: 'brain' };
      send({ kind: 'brain-run', job: brainJob });
      gotWork = true;
    }
    idleStreak = gotWork || pending ? 0 : idleStreak + 1;
    delay = nextPollDelayMs({ longPoll: reply.longPoll === true, gotWork, busy: Boolean(pending), idleStreak });
  } catch {
    failures += 1;
    delay = nextPollDelayMs({ failed: true, failures });
    send({ kind: 'status', connected: false, reason: 'Open Solomon on this Mac (port 3001), then retry.' });
  }
  finally {
    polling = false;
    if (account) schedule(delay);
  }
}
function receive(message) {
  if (message?.kind === 'connect' && typeof message.account === 'string' && message.account.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(message.account)) {
    if (message.helpers !== undefined && (!Array.isArray(message.helpers) || message.helpers.length > 2 || message.helpers.some(h => !['claude', 'openai'].includes(h)))) return;
    helpers = message.helpers || [];
    capabilities = Array.isArray(message.capabilities) ? KNOWN_CAPABILITIES.filter(c => message.capabilities.includes(c)) : [];
    version = typeof message.version === 'string' && /^\d+\.\d+\.\d+$/.test(message.version) ? message.version : null;
    account = message.account.toLowerCase(); pending = null; failures = 0; idleStreak = 0;
    reportDiskVersion(true);
    if (!polling) { if (nextTimer) clearTimeout(nextTimer); nextTimer = null; void poll(); }
  } else if (message?.kind === 'result' && pending?.kind === 'google' && message.id === pending.id && Array.isArray(message.pages)) {
    const id = pending.id; pending = null; idleStreak = 0;
    if (!polling) schedule(0); // free again: pick up the next job (a multi-service read queues one per service)
    void call(`/result/${encodeURIComponent(id)}`, { pages: message.pages }).catch(() => send({ kind: 'status', connected: false, reason: 'Result was not accepted. Ask Solomon to retry the read.' }));
  } else if (message?.kind === 'web-result' && pending?.kind === 'web' && message.id === pending.id && message.page && typeof message.page === 'object') {
    const id = pending.id; pending = null; idleStreak = 0;
    if (!polling) schedule(0);
    void call(`/web-result/${encodeURIComponent(id)}`, { page: message.page }, 10000).catch(() => send({ kind: 'status', connected: false, reason: 'Web read was not accepted. Ask Solomon to retry.' }));
  } else if (message?.kind === 'brain-result' && pending?.kind === 'brain' && message.id === pending.id) {
    const id = pending.id; pending = null; idleStreak = 0;
    if (!polling) schedule(0);
    void call(`/brain-result/${encodeURIComponent(id)}`, { result: message.result }).catch(() => send({ kind: 'status', connected: false, reason: 'Helper reply was rejected or expired.' }));
  } else if (message?.kind === 'disconnect') { account = ''; pending = null; if (nextTimer) clearTimeout(nextTimer); nextTimer = null; }
  else send({ kind: 'error', reason: 'Unsupported or expired message.' });
}
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length >= 4) {
    const length = buffer.readUInt32LE(0);
    if (!length || length > 128 * 1024) process.exit(1);
    if (buffer.length < length + 4) break;
    const frame = buffer.subarray(4, length + 4); buffer = buffer.subarray(length + 4);
    try { receive(JSON.parse(frame.toString('utf8'))); } catch { process.exit(1); }
  }
});
process.stdin.on('end', () => process.exit(0));
process.stdout.on('error', () => process.exit(0));
// No fixed interval: each poll schedules the next (see nextPollDelayMs). `connect` starts the loop.
