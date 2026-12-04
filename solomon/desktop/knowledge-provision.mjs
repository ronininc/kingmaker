// KNOWLEDGE PROVISION — the main-process engine behind the "Call of Duty pack" knowledge-base download.
//
// The ~24 GB library cannot ride inside the installer (run-electron-builder.mjs replaces extraResources
// with presence-gated bundles; a 24 GB payload would blow up signing and download). So it is the PROVISION
// lane of the three-lane binding: acquired AFTER install, once, gated by an explicit operator yes, and the
// app is fully usable without it (grounding falls back to the live-web lane).
//
// This module is deliberately Electron-free so it can be unit-tested as plain Node — main.mjs supplies the
// Electron-resolved scriptsDir / nodeBin / env and wires onProgress to a webContents.send. It owns two jobs:
//
//   knowledgeStatus(env)          → the PRESENCE GATE. ABSENT / PARTIAL / PRESENT, computed live from the
//                                   on-disk index (never from a build-time manifest), so it is always the
//                                   truth of what THIS machine holds. `language` is required for PRESENT.
//   runKnowledgeProvision(opts)   → runs the three existing scripts in order (download → extract → index),
//                                   line-buffering their stdout into a single monotonic progress signal.
//                                   Every stage self-skips finished work, so a killed run resumes, never
//                                   restarts. Cancellable via an AbortSignal.
//
// It reads the SAME env-resolved roots the scripts and server use (SOLOMON_CORPUS_DIR / SOLOMON_EXTRACTED_DIR
// / SOLOMON_INDEX_DIR, defaulting under SOLOMON_DATA_DIR/knowledge), so provisioner and reader never diverge.

import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, statfsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir, totalmem } from 'node:os';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite'; // same driver the query reader (knowledge-index.ts) opens shards with

const HERE = dirname(fileURLToPath(import.meta.url));
const REQUIRED_FIELD = 'language'; // the decryption engine — a library without it is not "complete"
// A required field is not truly PRESENT just because SOME source built its shard: a MANDATORY corpus can be
// absent (blocked/unconfirmed download) while other sources of the same field produced a nonempty shard, so
// an existence-only gate reports PRESENT despite the mandatory dictionary being missing. So the gate also
// requires a RECEIPT for each mandatory corpus (written by solomon-bootstrap-corpus.mjs ONLY when that
// corpus's confirmed sources all downloaded). Mirrors the manifest's `required: true` entries — keep in sync
// with TIER1 in scripts/solomon-bootstrap-corpus.mjs. (wordnet-en is an UNCONFIRMED enrichment, not required.)
const REQUIRED_CORPUS_RECEIPTS = { language: ['kaikki-multilingual'] };
function receiptExists(env, id) {
  return existsSync(join(knowledgeRoots(env).sources, '.receipts', `${id}.json`));
}
// The per-corpus receipt gate applies ONLY once the downloader has actually been used (its .receipts dir
// exists). Hermetic paths that build shards directly (tests, a manual index) write no receipts and keep the
// shard-existence gate, so this never spuriously downgrades a legitimately-built library.
function requiredReceiptsGateActive(env) {
  return existsSync(join(knowledgeRoots(env).sources, '.receipts'));
}
// Used only if the field contract can't be read (e.g. not staged in a packaged build). The non-optional set.
const FALLBACK_CORE = ['software', 'language', 'primary-documents', 'religion', 'classics', 'history', 'world-history', 'philosophy', 'engine-codegen', 'engine-titan', 'engine-fabrication', 'encyclopedia'];
// bzcat/gzcat (extract) + curl/git/rsync (download) must resolve; Electron's PATH is often bare.
const PATH_PREFIX = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:';

export function knowledgeRoots(env = process.env) {
  const data = env.SOLOMON_DATA_DIR ?? join(env.HOME ?? homedir(), '.solomon');
  const base = join(data, 'knowledge');
  return {
    data,
    sources: env.SOLOMON_CORPUS_DIR ?? join(base, 'sources'),
    extracted: env.SOLOMON_EXTRACTED_DIR ?? join(base, 'extracted'),
    index: env.SOLOMON_INDEX_DIR ?? join(base, 'index'),
  };
}

// The desktop profile owns private state; the installed reference library can live
// outside it. Resolve once for both the reader and provisioner, without copying data.
export function desktopKnowledgeEnv({ env = process.env, dataDir, envPath }) {
  const profile = envPath && existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
  const keys = ['SOLOMON_INDEX_DIR', 'SOLOMON_CORPUS_DIR', 'SOLOMON_EXTRACTED_DIR', 'SOLOMON_KNOWLEDGE_FIELDS'];
  const result = { SOLOMON_DATA_DIR: dataDir };
  for (const key of keys) {
    const value = env[key] ?? profile[key];
    if (value !== undefined) result[key] = value;
  }
  // An explicit root, including an intentionally empty one, must never be replaced.
  if (keys.slice(0, 3).some(key => result[key] !== undefined)) return result;
  const hasEntries = directory => {
    try { return readdirSync(directory).length > 0; } catch { return false; }
  };
  const local = join(dataDir, 'knowledge');
  // Raw downloads alone are not a queryable library. Keep them in place, but
  // reuse the installed index rather than treating partial downloads as readiness.
  if (hasEntries(join(local, 'index'))) return result;
  const shared = join(env.HOME ?? homedir(), '.solomon', 'knowledge');
  let installed = false;
  try { installed = readdirSync(join(shared, 'index'), { withFileTypes: true }).some(entry => entry.isFile() && entry.name.endsWith('.db')); } catch { /* absent */ }
  if (installed) {
    result.SOLOMON_INDEX_DIR = join(shared, 'index');
    result.SOLOMON_CORPUS_DIR = join(shared, 'sources');
    result.SOLOMON_EXTRACTED_DIR = join(shared, 'extracted');
  }
  return result;
}

function knowledgeFieldsPath(env) {
  return [
    env.SOLOMON_KNOWLEDGE_FIELDS,
    join(process.cwd(), 'contracts', 'knowledge-fields.json'),
    join(HERE, '..', 'contracts', 'knowledge-fields.json'),
  ].filter(Boolean).find((p) => existsSync(p)) ?? null;
}

/** The field ids a COMPLETE library must hold — the contract's non-optional fields (or the built-in fallback). */
export function targetFields(env = process.env) {
  const p = knowledgeFieldsPath(env);
  if (p) {
    try {
      const parsed = JSON.parse(readFileSync(p, 'utf8'));
      const fields = Array.isArray(parsed) ? parsed : parsed.fields ?? [];
      const ids = fields.filter((f) => !f.optional).map((f) => f.field ?? f.subdir).filter(Boolean);
      if (ids.length) return ids;
    } catch { /* fall through to the built-in list */ }
  }
  return FALLBACK_CORE.slice();
}

const safeStat = (p) => { try { return statSync(p); } catch { return null; } };

// A .db that merely EXISTS (and is newer than its jsonl) is not proof of a usable shard: an empty or corrupt
// file — or one whose FTS `chunks` table never got built — opens to zero hits, so an existence-only gate would
// report PRESENT while every query silently finds nothing. Cheaply verify the shard opens read-only and its
// `chunks` table exists AND holds at least one row (mirrors how the reader queries `... FROM chunks`). Any
// driver error (unopenable / missing table / corrupt) is swallowed and returns false — never a crash — so the
// caller flags the shard STALE and the gate reads PARTIAL rather than PRESENT.
function shardHasChunks(dbPath) {
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare('SELECT 1 AS present FROM chunks LIMIT 1').get();
    return Boolean(row);
  } catch {
    return false;
  } finally {
    if (db) { try { db.close(); } catch { /* already gone */ } }
  }
}

/** Every field that actually has a built index shard on disk (mirrors knowledge-index.ts availableFields). */
export function availableFields(env = process.env) {
  const { index } = knowledgeRoots(env);
  if (!existsSync(index)) return [];
  return readdirSync(index).filter((n) => n.endsWith('.db')).map((n) => n.slice(0, -3));
}

/**
 * PRESENCE GATE. Computed live from the index dir, never from a build artifact.
 *   ABSENT  — no shard indexed yet.
 *   PARTIAL — some target fields missing, or a shard is stale (its extracted.jsonl is newer than its .db),
 *             or the required `language` shard is absent.
 *   PRESENT — every target field has a fresh shard AND language is present.
 */
export function knowledgeStatus(env = process.env) {
  const roots = knowledgeRoots(env);
  const target = targetFields(env);
  const present = [];
  const missing = [];
  const stale = [];
  let installedBytes = 0;
  for (const field of target) {
    const db = join(roots.index, `${field}.db`);
    const dbStat = safeStat(db);
    if (!dbStat) { missing.push(field); continue; }
    installedBytes += dbStat.size;
    const jsonlStat = safeStat(join(roots.extracted, field, 'extracted.jsonl'));
    const jsonlNewer = jsonlStat && jsonlStat.mtimeMs > dbStat.mtimeMs; // same test as the indexer's needsReindex
    // Existence + a fresh mtime is not enough: a shard that is empty/corrupt, or whose FTS `chunks` table never
    // got built, opens to ZERO hits — so an existence-only gate would report it PRESENT while queries silently
    // find nothing. Verify the shard actually holds indexed chunks; if not, flag it STALE (exactly like a
    // jsonl-newer shard) so the gate reads PARTIAL, never PRESENT, for a shard that cannot answer.
    if (jsonlNewer || !shardHasChunks(db)) stale.push(field);
    present.push(field);
  }
  const languagePresent = present.includes(REQUIRED_FIELD);
  // Mandatory-corpus receipts: for each present field, a required corpus with no receipt is a blocked/absent
  // mandatory download that a shard built from OTHER sources would otherwise hide. Enforced only once the
  // downloader has run (its .receipts dir exists) so direct/hermetic builds are never spuriously downgraded.
  const missingRequired = [];
  if (requiredReceiptsGateActive(env)) {
    for (const field of present) {
      for (const id of REQUIRED_CORPUS_RECEIPTS[field] ?? []) {
        if (!receiptExists(env, id)) missingRequired.push(`${field}:${id}`);
      }
    }
  }
  const state = present.length === 0 ? 'ABSENT'
    : (missing.length === 0 && stale.length === 0 && languagePresent && missingRequired.length === 0) ? 'PRESENT'
      : 'PARTIAL';
  return {
    state,
    target,
    present,
    missing,
    stale,
    missingRequired,
    languagePresent,
    installedBytes,
    installedMB: Math.round(installedBytes / (1024 * 1024)),
    indexDir: roots.index,
    // Extra shards indexed beyond the target set (e.g. optional law/economics if the operator added them).
    extra: availableFields(env).filter((f) => !target.includes(f)),
  };
}

// ── disk preflight ───────────────────────────────────────────────────────────────
// The peak working set holds compressed sources + the extracted plaintext mirror + the FTS indexes at the
// same time (extraction ADDS, it does not delete the sources), which the plan puts near 40 GB for the full
// library. A run that fills the disk corrupts a shard mid-write — so provisioning refuses up front rather
// than bricking the machine. A PARTIAL top-up needs proportionally less.
//
// On an 8 GB Mac that is not the whole bill: macOS swap lives on the same volume, and the machine needs
// 20–30 GB of it free to keep working (server/src/runtime/disk-floor-guard.ts defers batch work under 20 GB).
// So on machines with ≤ 8 GB RAM the preflight also keeps a swap reserve free ON TOP of the working set
// (default 25 GB, SOLOMON_KNOWLEDGE_SWAP_RESERVE_GB; 0 turns it off). Bigger machines carry no reserve.
const FULL_WORKING_SET_BYTES = 40 * 1024 ** 3;
const DISK_FLOOR_BYTES = 4 * 1024 ** 3;
const GIB = 1024 ** 3;
export const SWAP_RESERVE_ENV = 'SOLOMON_KNOWLEDGE_SWAP_RESERVE_GB';
export const DEFAULT_SWAP_RESERVE_GB = 25;
/** Installed RAM (whole GB, the solomon-ram-tiers.mjs rounding) at or below which the swap reserve applies. */
export const SWAP_RESERVE_MAX_RAM_GB = 8;
/** The read-only report the verdict points at for what to clear. */
export const DISK_REPORT_COMMAND = 'node desktop/mac-disk-report.mjs';

export function diskFreeBytes(...paths) {
  for (const p of paths) {
    if (!p) continue;
    try { const s = statfsSync(p); return s.bavail * s.bsize; } catch { /* path missing — try the next */ }
  }
  return null;
}

/** Swap room to keep free on this machine: the reserve on ≤ 8 GB RAM, nothing above that. */
export function swapReserveBytes(env = process.env, totalMemBytes = totalmem()) {
  if (!(Number(totalMemBytes) > 0) || Math.round(Number(totalMemBytes) / GIB) > SWAP_RESERVE_MAX_RAM_GB) return 0;
  const raw = env[SWAP_RESERVE_ENV];
  const n = raw == null || String(raw).trim() === '' ? DEFAULT_SWAP_RESERVE_GB : Number(String(raw).trim());
  return Math.round((Number.isFinite(n) && n >= 0 ? n : DEFAULT_SWAP_RESERVE_GB) * GIB);
}

/**
 * Can this machine take the library without eating its swap room? `opts` injects the RAM figure and the free
 * space (tests); by default both are read live. The result's `verdict` says it plainly: how much is free, how
 * much the library needs, how much stays reserved for swap, and where to look for space to clear.
 */
export function diskPreflight(env = process.env, opts = {}) {
  const roots = knowledgeRoots(env);
  const status = knowledgeStatus(env);
  // The ~40 GB working set is dominated by DOWNLOADING + EXTRACTING sources that are not on disk yet, so the
  // estimate scales with the fields that need FULL fresh provisioning — the truly MISSING (no shard) ones.
  // A STALE shard is a field already provisioned once whose .db is merely unusable/outdated: its rebuild is a
  // top-up that re-indexes existing on-disk artifacts, not a fresh multi-GB download, and is amply covered by
  // the DISK_FLOOR below. Counting stale shards as full rebuilds inflated a one-field top-up to the whole
  // 40 GB and refused the run (INSUFFICIENT_DISK) before it could even honestly report the partial library.
  const missingFrac = status.target.length ? status.missing.length / status.target.length : 1;
  const workingSetBytes = Math.max(DISK_FLOOR_BYTES, Math.ceil(FULL_WORKING_SET_BYTES * Math.max(0.1, missingFrac)));
  const totalMemBytes = Number(opts.totalMemBytes ?? totalmem());
  const reserveBytes = swapReserveBytes(env, totalMemBytes);
  const neededBytes = workingSetBytes + reserveBytes;
  // Measure the volume that will actually hold the library; fall back to HOME / root if it doesn't exist yet.
  const freeBytes = Number(opts.freeBytes ?? diskFreeBytes(roots.data, env.HOME, homedir(), '/') ?? 0);
  const gb = (n) => Math.round(n / GIB);
  const ok = freeBytes >= neededBytes;
  const ramGB = gb(totalMemBytes);
  const shortfallBytes = Math.max(0, neededBytes - freeBytes);
  const toClear = ok ? null
    : `Free about ${Math.max(1, Math.ceil(shortfallBytes / GIB))} GB first. To see what is using the space (read-only, nothing is deleted): ${DISK_REPORT_COMMAND} — Docker's disk image, caches and build folders are listed biggest first.`;
  const need = reserveBytes > 0
    ? `it needs about ${gb(workingSetBytes)} GB while it installs plus ${gb(reserveBytes)} GB kept free for swap on this ${ramGB} GB machine — ${gb(neededBytes)} GB in all`
    : `it needs about ${gb(workingSetBytes)} GB while it installs (no swap reserve on a ${ramGB} GB machine)`;
  const verdict = ok
    ? `Enough disk for the knowledge library: ${gb(freeBytes)} GB free; ${need}.`
    : `Not enough disk for the knowledge library yet: ${gb(freeBytes)} GB free, but ${need}. ${toClear}`;
  return {
    ok, freeBytes, neededBytes, freeGB: gb(freeBytes), neededGB: gb(neededBytes),
    workingSetBytes, workingSetGB: gb(workingSetBytes),
    swapReserveBytes: reserveBytes, swapReserveGB: gb(reserveBytes),
    ramGB, shortfallBytes, shortfallGB: Math.ceil(shortfallBytes / GIB),
    toClear, verdict,
  };
}

// ── staged provisioning ─────────────────────────────────────────────────────────
/**
 * Required fields that are NOT downloaded: Solomon's own paraphrased knowledge, committed to the repo under
 * knowledge-seeds/<field>/ and installed by a seed script. Without a seed stage a fresh provisioning run could
 * never build these shards, so the presence gate stayed PARTIAL forever (agentic-engineering was required by
 * the contract but only ever installed by hand). field → seed script in scriptsDir.
 */
export const SEEDED_FIELDS = Object.freeze({
  'agentic-engineering': 'seed-agentic-engineering-corpus.mjs',
});

const STAGES = [
  { id: 'download', label: 'Downloading sources',   script: 'solomon-bootstrap-corpus.mjs', nodeArgs: [], okExit: new Set([0, 1]) }, // exit 1 = some sources blocked → PARTIAL, not fatal
  // Seeds run after the download and BEFORE extract, so extract/index treat the seeded field like any other.
  // Offline, idempotent, never deletes; a missing seed payload exits 1 and fails the stage loudly (a packaging bug).
  ...Object.entries(SEEDED_FIELDS).map(([field, script]) => (
    { id: `seed:${field}`, label: 'Installing Solomon\'s own knowledge', script, nodeArgs: [], okExit: new Set([0]), field }
  )),
  { id: 'extract',  label: 'Extracting text',        script: 'solomon-extract-knowledge.mjs', nodeArgs: [], okExit: new Set([0]) },
  { id: 'index',    label: 'Building search index',   script: 'solomon-index-knowledge.mjs',   nodeArgs: ['--experimental-sqlite'], okExit: new Set([0]) }, // node:sqlite needs the flag
];

/** Pull the field id out of a stage's per-field progress line, or null if this line isn't one. */
function parseFieldLine(line, stageId) {
  const s = line.trimEnd();
  // seed: "  + <cluster> (…)" / "  = <cluster> (…, unchanged)" — every line is progress on the one seeded field.
  if (stageId.startsWith('seed:')) return /^\s*[+=]\s/.test(s) ? stageId.slice('seed:'.length) : null;
  if (stageId === 'download') {
    // "  ▸ <id> [<field>] · <MB> MB · <licence>"  or  "  ⏭  <id> … already provisioned"
    const m = s.match(/\[([a-z0-9-]+)\]/i);
    return m ? m[1] : null;
  }
  // extract: "  ▸ <field>"   index: "  ▸ <field> … <n> rows indexed" / "… skipped (…)"
  const m = s.match(/^\s*▸\s+([a-z0-9-]+)/i);
  return m ? m[1] : null;
}

function parseDoneMarker(line) {
  const m = line.match(/^(CORPUS_BOOTSTRAP|EXTRACT_DONE|INDEX_DONE)\s+(\{.*\})?/);
  if (!m) return null;
  let json = null;
  try { json = m[2] ? JSON.parse(m[2]) : null; } catch { /* marker without parseable json still signals completion */ }
  return { marker: m[1], json };
}

function runStage({ nodeBin, scriptsDir, stage, env, signal, onLine }) {
  return new Promise((resolve) => {
    // detached:true puts the child in its own process group so a cancel can kill the WHOLE group
    // (curl/git/rsync/bzcat descendants), not just the node parent — otherwise the downloader keeps running.
    const groupKill = process.platform !== 'win32';
    const child = spawn(nodeBin, [...stage.nodeArgs, join(scriptsDir, stage.script)], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: groupKill,
    });
    const onAbort = () => {
      try {
        // Negative pid = signal the whole process group; fall back to the lone child on win32 or if pid is gone.
        if (groupKill && child.pid) process.kill(-child.pid, 'SIGTERM');
        else child.kill('SIGTERM');
      } catch { /* already gone */ }
    };
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }

    let buf = '';
    const pump = (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (line.trim()) onLine(line);
      }
    };
    child.stdout.on('data', (d) => pump(d.toString()));
    child.stderr.on('data', (d) => pump(d.toString())); // curl/git progress + our diagnostics both matter
    child.on('error', () => resolve({ code: -1, error: true }));
    child.on('close', (code) => {
      if (buf.trim()) onLine(buf);
      if (signal) signal.removeEventListener?.('abort', onAbort);
      resolve({ code: code ?? -1 });
    });
  });
}

/**
 * Run the provisioning stages (download, seed, extract, index) in order, emitting a single monotonic progress stream.
 * onProgress receives { phase, label, stageIndex, stageCount, field?, fieldsDone, fieldsTotal, percent, done? }.
 * Returns { ok, cancelled?, stage?, code?, status } — status is a fresh knowledgeStatus() at the end.
 */
export async function runKnowledgeProvision(opts = {}) {
  const env = opts.env ?? process.env;
  const roots = knowledgeRoots(env);
  const scriptsDir = opts.scriptsDir ?? join(HERE, '..', 'scripts');
  const nodeBin = opts.nodeBin ?? process.execPath;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  const signal = opts.signal;
  const fieldsTotal = Math.max(1, targetFields(env).length);
  const childEnv = { ...env, SOLOMON_DATA_DIR: roots.data, PATH: PATH_PREFIX + (env.PATH ?? '') };

  // Refuse up front if the disk can't hold the working set — a full disk corrupts a shard mid-write.
  const disk = diskPreflight(env);
  if (!disk.ok) {
    const reserve = disk.swapReserveGB > 0 ? ` (${disk.workingSetGB} GB for the library + ${disk.swapReserveGB} GB kept for swap)` : '';
    onProgress({ phase: 'error', label: `Not enough disk: need ~${disk.neededGB} GB free${reserve}, have ${disk.freeGB} GB`, percent: 0, ...disk });
    return { ok: false, reason: 'INSUFFICIENT_DISK', ...disk, status: knowledgeStatus(env) };
  }

  const stageCount = STAGES.length;
  for (let stageIndex = 0; stageIndex < stageCount; stageIndex++) {
    if (signal?.aborted) return { ok: false, cancelled: true, stage: STAGES[stageIndex].id, status: knowledgeStatus(env) };
    const stage = STAGES[stageIndex];
    const seen = new Set();
    const emit = (extra) => {
      // Overall percent: whole stages already done + this stage's field-fraction, mapped to 0..100.
      const frac = Math.min(1, seen.size / fieldsTotal);
      const percent = Math.round(((stageIndex + frac) / stageCount) * 100);
      onProgress({ phase: stage.id, label: stage.label, stageIndex, stageCount, fieldsDone: seen.size, fieldsTotal, percent, ...extra });
    };
    emit({ field: null });
    const { code, error } = await runStage({
      nodeBin, scriptsDir, stage, env: childEnv, signal,
      onLine: (line) => {
        const field = parseFieldLine(line, stage.id);
        if (field && !seen.has(field)) { seen.add(field); emit({ field }); }
        const done = parseDoneMarker(line);
        if (done) emit({ field: null, done: done.marker, summary: done.json });
      },
    });
    if (signal?.aborted) return { ok: false, cancelled: true, stage: stage.id, status: knowledgeStatus(env) };
    if (error || !stage.okExit.has(code)) return { ok: false, stage: stage.id, code, status: knowledgeStatus(env) };
  }
  // The stages exited cleanly, but "ran" is not "complete": the download stage accepts exit 1 (some sources
  // blocked → PARTIAL), and extract/index only process what arrived. Trust the live presence gate, never the
  // exit codes — a PARTIAL/ABSENT library must NOT be reported as COMPLETE/ready.
  const status = knowledgeStatus(env);
  if (status.state !== 'PRESENT') {
    onProgress({
      phase: 'incomplete',
      label: `Knowledge library incomplete (${status.state.toLowerCase()})`,
      stageIndex: stageCount, stageCount, fieldsDone: status.present.length, fieldsTotal,
      percent: Math.round((status.present.length / fieldsTotal) * 100),
      state: status.state, missing: status.missing, stale: status.stale, missingRequired: status.missingRequired,
    });
    return { ok: false, reason: 'INCOMPLETE', state: status.state, missing: status.missing, stale: status.stale, missingRequired: status.missingRequired, status };
  }
  onProgress({ phase: 'complete', label: 'Knowledge library ready', stageIndex: stageCount, stageCount, fieldsDone: status.present.length, fieldsTotal, percent: 100, done: 'COMPLETE' });
  return { ok: true, status };
}

// ── standalone CLI (testing / manual provisioning): --status | --preflight | --run | --dry ─────
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  if (args.includes('--preflight')) {
    // Read-only: the disk verdict for this machine (add --json for the figures). Exit 1 when it does not fit.
    const disk = diskPreflight(process.env);
    console.log(args.includes('--json') ? JSON.stringify(disk, null, 2) : disk.verdict);
    process.exitCode = disk.ok ? 0 : 1;
  } else if (args.includes('--status') || args.length === 0) {
    console.log(JSON.stringify(knowledgeStatus(process.env), null, 2));
  } else if (args.includes('--run') || args.includes('--dry')) {
    if (args.includes('--dry')) process.env.SOLOMON_CORPUS_DRY = '1';
    runKnowledgeProvision({ onProgress: (p) => console.log(`[${p.percent}%] ${p.phase}${p.field ? ' · ' + p.field : ''}${p.done ? ' · ' + p.done : ''}`) })
      .then((r) => { console.log('RESULT', JSON.stringify({ ok: r.ok, cancelled: r.cancelled, stage: r.stage, state: r.status?.state })); process.exit(r.ok ? 0 : 1); });
  }
}
