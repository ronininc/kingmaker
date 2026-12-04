#!/usr/bin/env node
// Run a real command and put it on Solomon's evidence square as a WORKFLOW pane — the CCTV pair:
//   LOCAL  = this command's live output
//   GITHUB = the linked repo / pull request, read with the operator's own `gh` login every few seconds
//
//   node scripts/workflow-feed.mjs --title "Rebase slik#4" --github https://github.com/o/r/pull/4 -- git push origin HEAD
//   npm run workflow:feed -- --title "Run tests" -- npm test
//
// The command's exit code (or terminating signal) is passed through, so this can wrap anything in a script
// or CI-like chain. If Solomon is not running, the command still runs — the feed is a view of the work,
// never its gate.

import { spawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants as osConstants } from 'node:os';
import { StringDecoder } from 'node:string_decoder';

const argv = process.argv.slice(2);
const split = argv.indexOf('--');
const flags = split === -1 ? argv : argv.slice(0, split);
const command = split === -1 ? [] : argv.slice(split + 1);
const flag = (name) => { const i = flags.indexOf(`--${name}`); return i === -1 ? undefined : flags[i + 1]; };

if (!command.length) {
  console.error('usage: workflow-feed.mjs --title "<what>" [--github <github.com repo or PR url>] [--base http://127.0.0.1:3001] -- <command...>');
  process.exit(64);
}

/** POSIX-shell quoting, so the displayed command is unambiguous: ['a b', "it's"] → 'a b' 'it'\''s'. */
const shellQuote = (arg) => arg === '' ? "''" : /^[A-Za-z0-9_@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
const displayCommand = command.map(shellQuote).join(' ');

const base = (flag('base') ?? process.env.SOLOMON_URL ?? 'http://127.0.0.1:3001').replace(/\/+$/, '');
const githubUrl = flag('github');
const title = flag('title') ?? displayCommand.slice(0, 120);
/** gh is rate-limited and slow: a bad value (NaN, 0, negative, tiny) must never turn into a tight loop. */
const GITHUB_POLL_MS = (() => {
  const raw = process.env.WORKFLOW_FEED_GITHUB_MS;
  const n = raw == null || raw.trim() === '' ? NaN : Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.max(2000, n) : 8000;
})();
const FLUSH_MS = 300;
/** Frames are the heartbeat; a quiet command still refreshes its lease so the pane is not expired as abandoned. */
const HEARTBEAT_MS = 20_000;
/** Must match the endpoint's per-batch cap: a burst is split into several posts, never silently truncated. */
const MAX_LINES_PER_POST = 200;

async function post(path, body, timeoutMs = 4000) {
  try {
    const res = await fetch(`${base}/api/workflow-feed${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

// Every gh process is tracked so the cleanup deadline can stop a hung one — a stuck gh must never hold the
// command's outcome (or keep this process alive).
const ghProcesses = new Set();
function ghJson(args) {
  return new Promise((resolve) => {
    const gh = execFile('gh', args, { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 }, (error, stdout) => {
      ghProcesses.delete(gh);
      if (error) return resolve(null);
      try { resolve(JSON.parse(stdout)); } catch { resolve(null); }
    });
    ghProcesses.add(gh);
  });
}
function stopGh() {
  for (const gh of ghProcesses) { try { gh.kill('SIGKILL'); } catch { /* gone */ } gh.stdout?.destroy(); gh.stderr?.destroy(); }
  ghProcesses.clear();
}

async function readGithub() {
  const pull = /\/pull\/(\d+)/.exec(githubUrl ?? '');
  if (pull) {
    const pr = await ghJson(['pr', 'view', githubUrl, '--json', 'title,state,mergeable,mergeStateStatus,headRefName,baseRefName,statusCheckRollup']);
    if (!pr) return { url: githubUrl, readFailed: true, note: 'gh could not read this pull request (not signed in, or no access).', checks: [] };
    const checks = (pr.statusCheckRollup ?? []).map((c) => ({ name: c.name ?? c.context ?? 'check', state: c.conclusion || c.state || c.status || 'PENDING' }));
    return { url: githubUrl, title: pr.title, state: pr.state, mergeable: pr.mergeable, mergeState: pr.mergeStateStatus, headRef: pr.headRefName, baseRef: pr.baseRefName, checks };
  }
  const repo = /github\.com\/([^/]+\/[^/]+)/.exec(githubUrl ?? '')?.[1];
  const info = repo ? await ghJson(['repo', 'view', repo, '--json', 'nameWithOwner,defaultBranchRef,visibility']) : null;
  // A failed read is reported as one — never dressed up as a status that was "read via gh".
  if (!info) return { url: githubUrl, readFailed: true, note: 'gh could not read this repository (not signed in, or no access).', checks: [] };
  return { url: githubUrl, title: info.nameWithOwner ?? repo, state: info.visibility, baseRef: info.defaultBranchRef?.name, checks: [] };
}

// The command starts FIRST: the feed is a view of the work, never its gate. Registration runs beside it
// under one short overall deadline, and output is buffered (bounded) only until the feed answers.
/** Finite, positive, at most 30s — Infinity/1e309/garbage fall back to 3s, so registration always ends. */
const REGISTER_DEADLINE_MS = (() => {
  const raw = process.env.WORKFLOW_FEED_REGISTER_MS;
  const n = raw == null || raw.trim() === '' ? NaN : Number(raw);
  return Number.isFinite(n) && n > 0 && n <= 30_000 ? n : 3000;
})();
/** One attempt never eats the whole deadline, so a lost response still leaves time to retry. */
const REGISTER_ATTEMPT_MS = 1500;
/** Sent with every /open attempt: a retry after a lost response is the SAME registration, not a second pane. */
const registrationId = randomUUID();
/** After the command ends, the final GitHub read gets at most this long before the pane is settled anyway. */
const CLEANUP_GITHUB_MS = 3000;
/** A snapshot this fresh is reused as the final one instead of reading gh again. */
const FRESH_SNAPSHOT_MS = 2000;
const MAX_LINE_CHARS = 8192;     // an unterminated stream (minified JSON, base64) is cut into bounded lines
const MAX_PENDING_LINES = 2000;  // a slow or absent feed can never make the wrapper hold unbounded output

let feed = 'connecting';         // 'connecting' → 'live' | 'off'
let paneId = null;
let pending = [];
let dropped = 0;
let lastPostAt = Date.now();
const partial = { stdout: '', stderr: '' };
// One decoder per stream: a multi-byte character split across two chunks is joined, not turned into U+FFFD.
const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
const enqueue = (line) => {
  if (feed === 'off') return;
  pending.push(line);
  if (pending.length > MAX_PENDING_LINES) { dropped += pending.length - MAX_PENDING_LINES; pending = pending.slice(-MAX_PENDING_LINES); }
};
const ingest = (stream, text) => {
  if (feed === 'off' || !text) return;
  const parts = (partial[stream] + text).split(/\r?\n|\r/);
  let rest = parts.pop() ?? '';
  while (rest.length > MAX_LINE_CHARS) { parts.push(rest.slice(0, MAX_LINE_CHARS)); rest = rest.slice(MAX_LINE_CHARS); }
  partial[stream] = rest;
  for (const line of parts) if (line.trim()) enqueue(stream === 'stderr' ? `! ${line}` : line);
};

// Flushes are SERIALISED: each one runs after the previous post completed, so frames land in order and the
// final settle is only sent once every frame before it has been answered.
const sendPending = async () => {
  while (feed === 'live' && (pending.length || dropped)) {
    const head = dropped ? [`… ${dropped} earlier line(s) dropped while the feed caught up`] : [];
    dropped = 0;
    const lines = [...head, ...pending.splice(0, MAX_LINES_PER_POST - head.length)];
    await post(`/${paneId}/frames`, { lines });
    lastPostAt = Date.now();
  }
  if (feed === 'live' && Date.now() - lastPostAt >= HEARTBEAT_MS) { await post(`/${paneId}/heartbeat`, {}); lastPostAt = Date.now(); }
};
let flushChain = Promise.resolve();
let flushBusy = false;
const flush = () => {
  flushBusy = true;
  flushChain = flushChain.then(sendPending).catch(() => undefined).finally(() => { flushBusy = false; });
  return flushChain;
};

// One gh read at a time: a slow gh (or a short interval) skips a beat rather than stacking reads.
let githubInFlight = null;
let githubReadAt = 0;
let githubClosed = false;
const beat = () => {
  if (githubInFlight) return githubInFlight;
  githubInFlight = (async () => {
    const github = await readGithub();
    if (feed === 'live' && !githubClosed) { await post(`/${paneId}/frames`, { github }); lastPostAt = Date.now(); githubReadAt = Date.now(); }
  })().catch(() => undefined).finally(() => { githubInFlight = null; });
  return githubInFlight;
};

const child = spawn(command[0], command.slice(1), { stdio: ['inherit', 'pipe', 'pipe'], env: { ...process.env, FORCE_COLOR: '0' } });
for (const stream of ['stdout', 'stderr']) {
  const out = stream === 'stdout' ? process.stdout : process.stderr;
  child[stream].on('data', (chunk) => {
    // Backpressure: a slow reader of THIS process slows the command, instead of this process buffering it all.
    if (!out.write(chunk)) { child[stream].pause(); out.once('drain', () => child[stream].resume()); }
    if (feed === 'off') return;
    ingest(stream, decoders[stream].write(chunk));
  });
}

// A signal aimed at the wrapper reaches the command, and the wrapper stays up long enough to settle the pane.
// SIGINT from a terminal already reaches the whole process group, so it is forwarded only if the child did
// not get it (e.g. `kill -INT <wrapper>`).
const forwarded = {
  SIGTERM: () => child.kill('SIGTERM'),
  SIGHUP: () => child.kill('SIGHUP'),
  SIGINT: () => { setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT'); }, 250).unref(); },
};
for (const [signal, handler] of Object.entries(forwarded)) process.on(signal, handler);

let flushTimer = null;
let githubTimer = null;
const registration = (async () => {
  // A runtime that is still booting answers a moment later: retry until the overall deadline, then go without it.
  const deadline = Date.now() + REGISTER_DEADLINE_MS;
  let opened = null;
  while (!opened && Date.now() < deadline) {
    opened = await post('/open', { title, command: displayCommand, registrationId, ...(githubUrl ? { githubUrl } : {}) }, Math.max(250, Math.min(REGISTER_ATTEMPT_MS, deadline - Date.now())));
    if (!opened && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, Math.min(500, Math.max(0, deadline - Date.now()))));
  }
  paneId = opened?.data?.paneId ?? null;
  if (!paneId) {
    feed = 'off'; pending = []; dropped = 0; partial.stdout = ''; partial.stderr = '';
    console.error(`[workflow-feed] Solomon not reachable at ${base}; running without the evidence square.`);
    return;
  }
  feed = 'live';
  lastPostAt = Date.now();
  flushTimer = setInterval(() => { if (!flushBusy) void flush(); }, FLUSH_MS);
  if (githubUrl) {
    void beat();
    githubTimer = setInterval(() => { if (!githubInFlight) void beat(); }, GITHUB_POLL_MS);
  }
})();

const outcome = await new Promise((resolve) => {
  child.on('error', (error) => { enqueue(`! ${error.message}`); resolve({ code: 127 }); });
  child.on('close', (exitCode, signal) => resolve(signal
    ? { code: 128 + (osConstants.signals[signal] ?? 0), signal }
    : { code: exitCode ?? 1 }));
});
await registration;
for (const stream of ['stdout', 'stderr']) ingest(stream, decoders[stream].end());
for (const stream of ['stdout', 'stderr']) if (partial[stream].trim()) enqueue(stream === 'stderr' ? `! ${partial[stream]}` : partial[stream]);
enqueue(outcome.signal ? `— killed by ${outcome.signal}` : `— exit ${outcome.code}`);
if (flushTimer) clearInterval(flushTimer);
if (githubTimer) clearInterval(githubTimer);
await flush();
if (paneId && githubUrl) {
  // The final GitHub read is bounded: reuse an in-flight or just-completed snapshot, else one more read — and
  // whatever happens, give up after CLEANUP_GITHUB_MS so a hung gh cannot hold the command's outcome.
  const finalRead = githubInFlight ?? (Date.now() - githubReadAt < FRESH_SNAPSHOT_MS ? Promise.resolve() : beat());
  let timer;
  await Promise.race([finalRead, new Promise((resolve) => { timer = setTimeout(resolve, CLEANUP_GITHUB_MS); })]);
  clearTimeout(timer);
  githubClosed = true;
  stopGh();
}
if (paneId) {
  const failed = outcome.code !== 0;
  await post(`/${paneId}/settle`, { status: failed ? 'FAILED' : 'DONE', ...(failed ? { reason: outcome.signal ? `signal ${outcome.signal}` : `exit ${outcome.code}` } : {}) });
}

// Let the forwarded output drain before leaving — process.exit() would drop whatever a slow reader has not
// taken yet. Then pass the outcome through: the same signal, or the same exit code.
const drained = (stream) => new Promise((resolve) => {
  if (stream.destroyed || !stream.writable) return resolve();
  stream.once('error', resolve);
  stream.write('', () => resolve());
});
await Promise.all([drained(process.stdout), drained(process.stderr)]);
process.exitCode = outcome.code;
if (outcome.signal) {
  for (const [signal, handler] of Object.entries(forwarded)) process.off(signal, handler);
  try { process.kill(process.pid, outcome.signal); } catch { /* exitCode 128+signo stands */ }
}
