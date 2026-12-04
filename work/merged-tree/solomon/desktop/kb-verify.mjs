// KNOWLEDGE-BASE INTEGRITY SCAN — is the library on this disk true to a full fresh install?
//
// Operator (2026-09-28): "scan it for things that would make it not true to a full fresh install; if there
// are none, proceed; if there are some, then we need a full fresh; if it won't affect it, keep it and save
// the bandwidth." This module answers exactly that, READ-ONLY, against the official manifest
// (installer/kb-manifest.json):
//
//   CLEAN   — every check the manifest can support passed, and every shard has a pinned checksum → KEEP.
//   DIRTY   — something differs. Every difference is listed. `action` says what to do about it:
//               TOP_UP — only required shards are MISSING; the shards that exist are sound, so keep them
//                        and fetch just the missing sections (saves the bandwidth of a full re-download).
//               FRESH  — a shard is corrupt / truncated / wrong size / wrong hash / wrong row count, or the
//                        folder holds unknown files or partial-write leftovers → full fresh download.
//   UNKNOWN — no difference was FOUND, but the manifest has no pinned checksum ("PENDING") for some shards,
//             so byte-identity cannot be proven. Default: keep, with a warning that says so.
//
// Read-only by construction: files are opened O_RDONLY for hashing, and SQLite shards are opened
// `file:…?immutable=1` + readOnly, so SQLite never creates or touches -wal/-shm and never checkpoints.
//
// Hashing (documented; the manifest names the mode per shard):
//   sha256             — full-file SHA-256. Used for files ≤ 256 MiB.
//   sampled-sha256-v1  — for huge shards (a full hash of ~39 GB costs minutes of disk on an 8 GB Mac).
//                        SHA-256 over: the ASCII header "sampled-sha256-v1:<bytes>\n", then the first 4 MiB,
//                        then 16 blocks of 1 MiB at offsets floor(i × (size − 1 MiB) / 15) for i = 0..15, then
//                        the last 4 MiB. Size is folded in, so truncation/extension always changes it. It
//                        detects truncation, header/page corruption in the sampled regions and wholesale
//                        replacement; it does NOT prove every byte (quick_check covers page structure).
// Pass { fullHash: true } (CLI --full-hash) to force full SHA-256 on every shard.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const KB_MANIFEST_SCHEMA = 'solomon.kb-manifest/v1';
export const SAMPLED_HASH_THRESHOLD = 256 * 1024 * 1024;
export const SAMPLED_MODE = 'sampled-sha256-v1';
const MiB = 1024 * 1024;
const PENDING = 'PENDING';
// SQLite sidecars that are benign when EMPTY (a reader had the db open in WAL mode). A NON-empty -wal
// holds uncheckpointed writes — the shard on disk is not the shard that was built. -journal = a torn write.
const LEFTOVER_PATTERNS = [/-journal$/, /\.part$/, /\.partial$/, /\.tmp$/, /\.download$/, /\.crdownload$/, /\.sha-mismatch$/, /^\.~/];

export function defaultIndexDir(env = process.env) {
  if (env.SOLOMON_INDEX_DIR) return env.SOLOMON_INDEX_DIR;
  const data = env.SOLOMON_DATA_DIR ?? join(env.HOME ?? homedir(), '.solomon');
  return join(data, 'knowledge', 'index');
}
export function defaultManifestPath() {
  return [join(HERE, '..', 'installer', 'kb-manifest.json'), join(process.cwd(), 'installer', 'kb-manifest.json')].find((p) => existsSync(p)) ?? null;
}

export function validateKbManifest(m) {
  const errors = [];
  if (!m || typeof m !== 'object') return ['manifest is not an object'];
  if (m.schema !== KB_MANIFEST_SCHEMA) errors.push(`schema must be ${KB_MANIFEST_SCHEMA}`);
  if (!Array.isArray(m.shards) || !m.shards.length) errors.push('shards[] required');
  const seen = new Set();
  for (const [i, s] of (m.shards ?? []).entries()) {
    if (!s || typeof s.file !== 'string' || !/^[a-z0-9-]+\.db$/.test(s.file)) errors.push(`shards[${i}].file must be <field>.db`);
    if (seen.has(s?.file)) errors.push(`shards[${i}] duplicate ${s.file}`);
    seen.add(s?.file);
    if (!(s?.sha256 === PENDING || /^[0-9a-f]{64}$/.test(String(s?.sha256)))) errors.push(`shards[${i}].sha256 must be 64-hex or "PENDING"`);
    if (s?.hashMode && !['sha256', SAMPLED_MODE].includes(s.hashMode)) errors.push(`shards[${i}].hashMode unknown`);
    if (s?.bytes != null && !(Number.isInteger(s.bytes) && s.bytes > 0)) errors.push(`shards[${i}].bytes must be a positive integer or null`);
    if (s?.ftsRows != null && !(Number.isInteger(s.ftsRows) && s.ftsRows >= 0)) errors.push(`shards[${i}].ftsRows must be an integer or null`);
  }
  return errors;
}

export function hashModeFor(bytes, { fullHash = false } = {}) {
  return fullHash || bytes <= SAMPLED_HASH_THRESHOLD ? 'sha256' : SAMPLED_MODE;
}

function readAt(fd, pos, len) {
  const buf = Buffer.alloc(len);
  let off = 0;
  while (off < len) {
    const n = readSync(fd, buf, off, len - off, pos + off);
    if (n <= 0) break;
    off += n;
  }
  return buf.subarray(0, off);
}

/** Hash one file (read-only). Yields to the event loop between 8 MiB reads so a caller's UI never stalls. */
export async function hashFile(file, mode = 'sha256') {
  const size = statSync(file).size;
  const h = createHash('sha256');
  const fd = openSync(file, 'r');
  try {
    if (mode === SAMPLED_MODE) {
      h.update(`${SAMPLED_MODE}:${size}\n`);
      h.update(readAt(fd, 0, Math.min(4 * MiB, size)));
      const span = Math.max(0, size - MiB);
      for (let i = 0; i < 16; i += 1) h.update(readAt(fd, Math.floor((i * span) / 15), Math.min(MiB, size)));
      h.update(readAt(fd, Math.max(0, size - 4 * MiB), Math.min(4 * MiB, size)));
    } else {
      for (let pos = 0; pos < size; pos += 8 * MiB) {
        h.update(readAt(fd, pos, Math.min(8 * MiB, size - pos)));
        if (pos % (64 * MiB) === 0) await new Promise((r) => setImmediate(r));
      }
    }
  } finally { closeSync(fd); }
  return h.digest('hex');
}

/** Structural SQLite checks on an immutable read-only handle. Never writes, never creates sidecars. */
export async function sqliteCheck(file, { integrity = true, rows = true } = {}) {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } catch { return { ok: false, error: 'node:sqlite unavailable in this runtime' }; }
  let db = null;
  try {
    db = new DatabaseSync(`file:${encodeURI(file)}?immutable=1`, { readOnly: true });
    const table = db.prepare("SELECT name FROM sqlite_master WHERE name = 'chunks'").get();
    if (!table) return { ok: false, error: 'no FTS `chunks` table' };
    const out = { ok: true };
    if (integrity) {
      const rowsQc = db.prepare('PRAGMA quick_check').all().map((r) => Object.values(r)[0]);
      out.quickCheck = rowsQc.length === 1 && rowsQc[0] === 'ok' ? 'ok' : rowsQc.slice(0, 5).join('; ');
      if (out.quickCheck !== 'ok') out.ok = false;
    }
    if (rows) out.ftsRows = Number(db.prepare('SELECT count(*) AS n FROM chunks').get().n);
    return out;
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e).slice(0, 200) };
  } finally { try { db?.close(); } catch { /* gone */ } }
}

/**
 * Verify an index folder against the manifest. READ-ONLY.
 * opts: { indexDir, manifest | manifestPath, fast (skip quick_check + row counts), fullHash, onEvent }
 * → { verdict: CLEAN|DIRTY|UNKNOWN, action: KEEP|TOP_UP|FRESH, findings[], unverified[], notes[], shards[] }
 */
export async function verifyKnowledgeIndex(opts = {}) {
  const indexDir = resolve(opts.indexDir ?? defaultIndexDir(opts.env));
  const manifestPath = opts.manifestPath ?? (opts.manifest ? null : defaultManifestPath());
  const manifest = opts.manifest ?? (manifestPath ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null);
  const onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : () => {};
  const findings = [];
  const unverified = [];
  const notes = [];
  const shards = [];
  const finding = (kind, file, detail, severity = 'fresh') => findings.push({ kind, file, detail, severity });

  if (!manifest) {
    return { verdict: 'UNKNOWN', action: 'KEEP', indexDir, manifestPath, findings, unverified: ['*'], notes: ['No KB manifest available — nothing to compare against. Keeping the library; integrity is unproven.'], shards };
  }
  const schemaErrors = validateKbManifest(manifest);
  if (schemaErrors.length) {
    return { verdict: 'UNKNOWN', action: 'KEEP', indexDir, manifestPath, findings, unverified: ['*'], notes: [`KB manifest invalid: ${schemaErrors.join('; ')}`], shards };
  }
  if (!existsSync(indexDir)) {
    const required = manifest.shards.filter((s) => !s.optional).map((s) => s.file);
    for (const f of required) finding('MISSING_SHARD', f, 'no index folder on disk', 'top-up');
    return summarize({ indexDir, manifestPath, findings, unverified, notes: ['Index folder absent — nothing installed yet.'], shards });
  }

  const byFile = new Map(manifest.shards.map((s) => [s.file, s]));
  const entries = readdirSync(indexDir, { withFileTypes: true });
  const present = new Set();
  let benignSidecars = 0;
  for (const e of entries) {
    const name = e.name;
    if (name === '.DS_Store') { notes.push('.DS_Store ignored (Finder metadata)'); continue; }
    if (e.isDirectory()) { finding('UNKNOWN_FILE', name, 'unexpected directory in the index folder'); continue; }
    if (LEFTOVER_PATTERNS.some((re) => re.test(name))) { finding('PARTIAL_LEFTOVER', name, 'partial-write / interrupted-download leftover'); continue; }
    const side = /^(.*\.db)-(wal|shm)$/.exec(name);
    if (side) {
      const size = statSync(join(indexDir, name)).size;
      if (!byFile.has(side[1])) finding('UNKNOWN_FILE', name, 'sidecar of a shard the manifest does not list');
      else if (side[2] === 'wal' && size > 0) finding('PARTIAL_LEFTOVER', name, `write-ahead log holds ${size} uncheckpointed bytes — the shard on disk is not the shard that was built`);
      else benignSidecars += 1;
      continue;
    }
    if (!byFile.has(name)) { finding('UNKNOWN_FILE', name, 'not in the official manifest'); continue; }
    present.add(name);
  }

  if (benignSidecars) notes.push(`${benignSidecars} empty -wal/-shm sidecar(s): a reader had the shards open (Solomon running) — benign, nothing uncheckpointed`);
  for (const spec of manifest.shards) {
    const file = join(indexDir, spec.file);
    if (!present.has(spec.file)) {
      if (spec.optional) notes.push(`${spec.file}: optional section not installed`);
      else finding('MISSING_SHARD', spec.file, 'required section not installed', 'top-up');
      continue;
    }
    onEvent({ phase: 'shard', file: spec.file });
    const bytes = statSync(file).size;
    const row = { file: spec.file, bytes };
    if (bytes < 4096) finding('TRUNCATED', spec.file, `only ${bytes} bytes — smaller than one SQLite page`);
    if (spec.bytes != null && spec.bytes !== bytes) finding('SIZE_MISMATCH', spec.file, `size ${bytes} ≠ manifest ${spec.bytes}`);
    const mode = spec.hashMode ?? hashModeFor(bytes, opts);
    if (spec.sha256 === PENDING) {
      unverified.push(spec.file);
    } else if (spec.bytes == null || spec.bytes === bytes) {
      row.hashMode = mode;
      row.sha256 = await hashFile(file, mode);
      if (row.sha256 !== spec.sha256) finding('HASH_MISMATCH', spec.file, `${mode} ${row.sha256.slice(0, 16)}… ≠ manifest ${spec.sha256.slice(0, 16)}…`);
    }
    const sql = await sqliteCheck(file, { integrity: !opts.fast, rows: !opts.fast || spec.ftsRows != null });
    Object.assign(row, { quickCheck: sql.quickCheck ?? (opts.fast ? 'skipped (fast)' : undefined), ftsRows: sql.ftsRows });
    if (!sql.ok) finding('INTEGRITY_FAIL', spec.file, sql.error ?? `quick_check: ${sql.quickCheck}`);
    if (spec.ftsRows != null && sql.ftsRows != null && sql.ftsRows !== spec.ftsRows) finding('ROWCOUNT_MISMATCH', spec.file, `chunks ${sql.ftsRows} ≠ manifest ${spec.ftsRows}`);
    if (spec.ftsRows == null && sql.ftsRows === 0) finding('EMPTY_SHARD', spec.file, 'chunks table holds 0 rows');
    shards.push(row);
  }
  return summarize({ indexDir, manifestPath, findings, unverified, notes, shards });
}

function summarize({ indexDir, manifestPath, findings, unverified, notes, shards }) {
  let verdict = 'CLEAN';
  let action = 'KEEP';
  if (findings.length) {
    verdict = 'DIRTY';
    action = findings.every((f) => f.severity === 'top-up') ? 'TOP_UP' : 'FRESH';
  } else if (unverified.length) {
    verdict = 'UNKNOWN';
    notes.push(`No pinned checksum for ${unverified.length} shard(s) — structure checked, byte-identity to the official build NOT proven. Keeping them.`);
  }
  const missing = findings.filter((f) => f.kind === 'MISSING_SHARD').map((f) => f.file.replace(/\.db$/, ''));
  return { verdict, action, indexDir, manifestPath, findings, unverified, notes, shards, missingSections: missing };
}

export function formatReport(r) {
  const lines = [`KB verify: ${r.verdict}  (action: ${r.action})`, `index: ${r.indexDir}`, `manifest: ${r.manifestPath ?? '(inline)'}`];
  if (r.verdict === 'CLEAN') lines.push('Every shard matches the official manifest — keep it, no download needed.');
  if (r.verdict === 'UNKNOWN') lines.push('WARNING: integrity could not be fully proven (no pinned checksum). Defaulting to KEEP.');
  if (r.verdict === 'DIRTY') {
    lines.push(r.action === 'TOP_UP'
      ? 'Only required sections are missing; the existing shards are sound. Recommend: keep them and download just the missing sections.'
      : 'The library differs from a fresh install. Recommend: a full fresh download of the knowledge base.');
    for (const f of r.findings) lines.push(`  ✗ ${f.kind.padEnd(18)} ${f.file} — ${f.detail}`);
  }
  for (const s of r.shards) lines.push(`  · ${s.file.padEnd(26)} ${String(s.bytes).padStart(12)} B  qc=${s.quickCheck ?? '-'}  rows=${s.ftsRows ?? '-'}${s.sha256 ? `  ${s.hashMode}=${s.sha256.slice(0, 12)}…` : ''}`);
  if (r.unverified.length) lines.push(`  unverified (sha256 PENDING): ${r.unverified.join(', ')}`);
  for (const n of r.notes) lines.push(`  note: ${n}`);
  return lines.join('\n');
}

/**
 * Capture a reference manifest from a KNOWN-GOOD index (the release machine). Writes ONLY to `out`,
 * never into the index. This is how PENDING checksums become real ones.
 */
export async function captureKbManifest({ indexDir, out, fields = null, fullHash = false }) {
  const files = readdirSync(indexDir).filter((n) => n.endsWith('.db')).sort();
  const shards = [];
  for (const file of files) {
    const p = join(indexDir, file);
    const bytes = statSync(p).size;
    const hashMode = hashModeFor(bytes, { fullHash });
    const sql = await sqliteCheck(p, { integrity: false, rows: true });
    const field = file.replace(/\.db$/, '');
    shards.push({ field, file, optional: Boolean(fields?.find((f) => f.field === field)?.optional), bytes, hashMode, sha256: await hashFile(p, hashMode), ftsRows: sql.ftsRows ?? null });
  }
  const manifest = { schema: KB_MANIFEST_SCHEMA, capturedAt: new Date().toISOString(), capturedFrom: 'reference index (operator-designated known-good)', shards };
  if (out) writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return manifest;
}

// ── CLI: node desktop/kb-verify.mjs [--index DIR] [--manifest FILE] [--fast] [--full-hash] [--json]
//                                    [--capture-manifest OUT]  (exit: CLEAN/UNKNOWN 0, DIRTY 2, error 1)
export async function cli(argv = process.argv.slice(2)) {
  const val = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : null; };
  const indexDir = val('--index') ?? defaultIndexDir();
  const capture = val('--capture-manifest');
  if (capture) {
    const m = await captureKbManifest({ indexDir, out: capture, fullHash: argv.includes('--full-hash') });
    console.log(`captured ${m.shards.length} shard(s) → ${capture}`);
    return 0;
  }
  const r = await verifyKnowledgeIndex({ indexDir, manifestPath: val('--manifest') ?? undefined, fast: argv.includes('--fast'), fullHash: argv.includes('--full-hash') });
  console.log(argv.includes('--json') ? JSON.stringify(r, null, 2) : formatReport(r));
  return r.verdict === 'DIRTY' ? 2 : 0;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  cli().then((code) => process.exit(code), (e) => { console.error(e?.stack ?? e); process.exit(1); });
}
