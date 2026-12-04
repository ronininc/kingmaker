#!/usr/bin/env node
// PROVISION VOICE/SPEECH MODEL FILES — downloads the wake / STT / VAD / TTS / speaker model files that
// solomon-build-voice-runtime.mjs stages, into the EXACT locations it reads them from (contract C2).
// Run before the voice build on a fresh machine (the orchestrator's voice bundle calls this first).
//   npm run solomon:provision-voice-models
//
// Source of truth: docs/provisioning/voice-models.json (URL, destination, sha256/size or sha1, file magic).
// HONEST + REPAIRABLE:
//   • downloads are ATOMIC — streamed to "<dest>.download" and renamed only after the byte count and the
//     pinned hash / magic check pass; a failed or interrupted download leaves nothing at <dest>;
//   • an existing file is RE-VERIFIED every run (size + hash / magic); a truncated or corrupt file is
//     re-downloaded, never reported "(already present)"; an extracted ARCHIVE model is re-checked against
//     the size + sha256 of each required file recorded at extraction (.solomon-extracted.json); an extraction
//     from an older provisioner (no record) is re-downloaded to verify it — when that fails (offline) and every
//     required file is still there, it is kept and reported "present but UNVERIFIED", neither verified nor missing;
//   • exit code 1 while any REQUIRED model is missing, so `npm run provision` reports the gap.
// Each URL is env-overridable (see overrideEnv in the manifest). It never fabricates a model.

import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, readSync, closeSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { resolveSolomonDevAssetRoot } from './lib/solomon-dev-assets.mjs';

// fileURLToPath (not URL.pathname): pathname keeps %20 for spaces and yields "/C:/…" on Windows.
const REPO = fileURLToPath(new URL('..', import.meta.url));
// The same discovery solomon-build-voice-runtime.mjs uses (M20), so models land where the build reads them:
// SOLOMON_UPSTREAM_ROOT / SOLOMON_MODEL_ROOT, else an existing root in the primary checkout or a parent dir,
// else <repo>/.solomon-upstreams and <repo>/.solomon-models (contract C2).
const UP = resolveSolomonDevAssetRoot(REPO, '.solomon-upstreams', 'SOLOMON_UPSTREAM_ROOT');
const MODELS = resolveSolomonDevAssetRoot(REPO, '.solomon-models', 'SOLOMON_MODEL_ROOT');
const MANIFEST = join(REPO, 'docs', 'provisioning', 'voice-models.json');
const DRY_RUN = process.env.SOLOMON_PROVISION_DRY_RUN === '1';

const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
const steps = [];
const ok = (m, detail) => { steps.push({ m, ok: true }); console.log(`  ✓ ${m.label}${detail ? ` (${detail})` : ''}`); };
const miss = (m, detail) => { steps.push({ m, ok: false, detail }); console.warn(`  • ${m.label} — ${detail}`); };
// Present but NOT verified: an extraction from an older provisioner (no extraction record) whose required files
// all exist and are non-empty, when the re-download that would verify it failed. It is kept and staged, but is
// never reported "verified" — the report names it and says how to verify it.
const unverified = (m, detail) => { steps.push({ m, ok: true, unverified: true, detail }); console.warn(`  ! ${m.label} — present but UNVERIFIED (${detail})`); };

function destPath(m) { return join(m.root === 'upstream' ? UP : MODELS, ...m.dest.split('/')); }

async function hashFile(path, algo) {
  const h = createHash(algo);
  await pipeline(createReadStream(path), h);
  return h.digest('hex');
}
function magicOk(path, hex) {
  const want = Buffer.from(hex, 'hex');
  const got = Buffer.alloc(want.length);
  const fd = openSync(path, 'r');
  try { readSync(fd, got, 0, want.length, 0); } finally { closeSync(fd); }
  return got.equals(want);
}
/** Verify a downloaded FILE against the manifest: size, sha256 / sha1, magic. Returns null when OK, else why not. */
async function verifyFile(path, m, { pinned = true } = {}) {
  let st;
  try { st = statSync(path); } catch { return 'missing'; }
  if (!st.isFile() || st.size === 0) return 'empty';
  if (!pinned) return m.magic && !m.archive && !magicOk(path, m.magic) ? 'bad file magic' : null;
  if (m.size && st.size !== m.size) return `size ${st.size} ≠ expected ${m.size} (truncated or wrong file)`;
  if (m.magic && !m.archive && !magicOk(path, m.magic)) return 'not a ggml model file (bad magic — e.g. an HTML error page)';
  if (m.sha256) { const got = await hashFile(path, 'sha256'); if (got !== m.sha256) return `sha256 ${got.slice(0, 12)}… ≠ pinned ${m.sha256.slice(0, 12)}…`; }
  else if (m.sha1) { const got = await hashFile(path, 'sha1'); if (got !== m.sha1) return `sha1 ${got.slice(0, 12)}… ≠ pinned ${m.sha1.slice(0, 12)}…`; }
  return null;
}
/** Freshly extracted: every required file exists and is non-empty (the archive itself was hash-verified). */
function verifyExtracted(dir, m) {
  for (const f of m.requiredFiles ?? []) {
    try { if (!(statSync(join(dir, f)).size > 0)) return `${f} is empty`; } catch { return `${f} missing`; }
  }
  return null;
}
// After a verified extraction the size + sha256 of every required file is recorded next to them; every later
// run re-checks the files against it, so a truncated or corrupted extracted file is re-provisioned instead of
// being reported present. No marker (an extraction from an older provisioner) or a marker for another archive
// counts as unverified.
const EXTRACT_MARKER = '.solomon-extracted.json';
async function writeExtractMarker(dir, m) {
  const files = {};
  for (const f of m.requiredFiles ?? []) files[f] = { size: statSync(join(dir, f)).size, sha256: await hashFile(join(dir, f), 'sha256') };
  writeFileSync(join(dir, EXTRACT_MARKER), `${JSON.stringify({ archiveSha256: m.sha256 ?? null, archiveSha1: m.sha1 ?? null, files }, null, 2)}\n`);
}
async function verifyExtractedAgainstMarker(dir, m) {
  const basic = verifyExtracted(dir, m);
  if (basic) return basic;
  let marker;
  try { marker = JSON.parse(readFileSync(join(dir, EXTRACT_MARKER), 'utf8')); } catch { return 'no extraction record (cannot verify the extracted files)'; }
  if ((marker.archiveSha256 ?? null) !== (m.sha256 ?? null) || (marker.archiveSha1 ?? null) !== (m.sha1 ?? null)) return 'extracted from a different archive than the one pinned';
  for (const f of m.requiredFiles ?? []) {
    const want = marker.files?.[f];
    if (!want) return `${f} is not in the extraction record`;
    const size = statSync(join(dir, f)).size;
    if (size !== want.size) return `${f} is ${size} bytes, extracted as ${want.size} (truncated or replaced)`;
    if (await hashFile(join(dir, f), 'sha256') !== want.sha256) return `${f} sha256 differs from the extracted file (corrupted)`;
  }
  return null;
}

async function download(url, tmp) {
  mkdirSync(dirname(tmp), { recursive: true });
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const declared = Number(res.headers.get('content-length') ?? NaN);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp));
  const got = statSync(tmp).size;
  if (Number.isFinite(declared) && declared > 0 && got !== declared) throw new Error(`truncated: ${got} of ${declared} bytes`);
}

// A model with "provenance": true gets "<dest>.source.json" recording which asset (and digest) produced the
// file. With "overrideUnpinned": true an override URL may supply other bytes than the pinned asset: they are
// recorded (asset "override", pinnedSha256 null) and reported as NOT the pinned asset, never as verified.
const provenancePath = (dest) => `${dest}.source.json`;
function readProvenance(dest) { try { return JSON.parse(readFileSync(provenancePath(dest), 'utf8')); } catch { return null; } }
async function writeProvenance(dest, m, url, fromOverride) {
  const sha256 = await hashFile(dest, 'sha256');
  writeFileSync(provenancePath(dest), `${JSON.stringify({ asset: fromOverride ? 'override' : m.url.split('/').pop(), url, sha256, pinnedSha256: fromOverride ? null : (m.sha256 ?? null), fetchedAt: new Date().toISOString() }, null, 2)}\n`);
  return sha256;
}

async function provision(m) {
  const dest = destPath(m);
  const override = (m.overrideEnv && process.env[m.overrideEnv]) || '';
  const url = override || m.url;
  const unpinnedOverride = Boolean(override && m.overrideUnpinned);
  const how = `Get it from ${m.source}, or set ${m.overrideEnv}=<url>.`;
  // 1) Already present AND verified?
  let legacyExtraction = false; // intact-looking extraction with no record: kept (unverified) if it cannot be re-fetched
  if (m.archive) {
    if (existsSync(dest)) {
      legacyExtraction = verifyExtracted(dest, m) === null && !existsSync(join(dest, EXTRACT_MARKER));
      const why = await verifyExtractedAgainstMarker(dest, m);
      if (why === null) return ok(m, 'present, verified');
      console.warn(`  ! ${m.label}: extracted model failed verification (${why}) — re-downloading`);
    }
  } else if (existsSync(dest)) {
    const prov = m.provenance ? readProvenance(dest) : null;
    if (prov?.asset === 'override' && m.overrideUnpinned && await verifyFile(dest, m, { pinned: false }) === null) {
      return ok(m, `present; override source, sha256 ${String(prov.sha256 ?? '').slice(0, 12)}… — NOT the pinned asset`);
    }
    const why = await verifyFile(dest, m);
    if (why === null) {
      if (m.provenance && !prov && !DRY_RUN) await writeProvenance(dest, m, m.url, false); // right bytes: record their source (never in a dry run)
      return ok(m, 'present, verified');
    }
    console.warn(`  ! ${m.label}: existing file failed verification (${why}) — re-downloading${m.replaceNote ? ` (${m.replaceNote})` : ''}`);
  }
  if (DRY_RUN) return miss(m, `would download ${url} → ${dest}`);
  // 2) Atomic download + verify.
  const tmp = `${dest}${m.archive ? `.${m.archive}` : ''}.download`;
  try {
    rmSync(tmp, { force: true });
    await download(url, tmp);
    const why = await verifyFile(tmp, m, { pinned: !unpinnedOverride });
    if (why !== null) throw new Error(`downloaded file failed verification: ${why}`);
    if (m.archive) {
      // Extract into a staging dir, check it, then swap it into place.
      const stage = `${dest}.extract`;
      rmSync(stage, { recursive: true, force: true });
      mkdirSync(stage, { recursive: true });
      const r = spawnSync('tar', ['xjf', tmp, '-C', stage], { stdio: 'inherit' });
      if (r.status !== 0) throw new Error(`tar extract failed${r.error ? ` (${r.error.code || r.error.message})` : ''}`);
      const inner = join(stage, dest.split(/[\\/]/).pop());
      const extracted = existsSync(inner) ? inner : stage;
      const bad = verifyExtracted(extracted, m);
      if (bad) throw new Error(`archive did not contain the expected model (${bad})`);
      await writeExtractMarker(extracted, m);
      rmSync(dest, { recursive: true, force: true });
      renameSync(extracted, dest);
      rmSync(stage, { recursive: true, force: true });
      rmSync(tmp, { force: true });
    } else {
      rmSync(dest, { force: true });
      rmSync(provenancePath(dest), { force: true });
      renameSync(tmp, dest);
      if (m.provenance) {
        const sha = await writeProvenance(dest, m, url, unpinnedOverride);
        if (unpinnedOverride) return ok(m, `override URL; sha256 ${sha.slice(0, 12)}… recorded, NOT the pinned asset`);
      }
    }
    ok(m, m.sha256 ? 'downloaded, sha256 verified' : m.sha1 ? 'downloaded, sha1 verified' : 'downloaded, size + format checked');
  } catch (e) {
    rmSync(tmp, { force: true });
    if (m.archive) rmSync(`${dest}.extract`, { recursive: true, force: true });
    if (legacyExtraction && existsSync(dest)) return unverified(m, `extracted by an older provisioner, no extraction record; the re-download that would verify it failed: ${e.message}. Re-run with network access to verify it`);
    miss(m, `download failed (${e.message}). ${how}`);
  }
}

console.log(`\nProvisioning voice/speech models (manifest: docs/provisioning/voice-models.json)${DRY_RUN ? ' — DRY RUN' : ''}`);
console.log(`  upstream root: ${UP}\n  model root:    ${MODELS}\n`);
for (const m of manifest.models) await provision(m);

console.log('\n───── VOICE MODELS REPORT ─────');
for (const s of steps) console.log(`  ${s.unverified ? '!' : s.ok ? '✓' : '•'} ${s.m.label}${s.m.required ? '' : ' (optional)'}${s.unverified ? ` — present but UNVERIFIED (${s.detail})` : s.ok ? '' : ` — ${s.detail}`}`);
const unverifiedSteps = steps.filter((s) => s.unverified);
const missingRequired = steps.filter((s) => !s.ok && s.m.required);
const missingOptional = steps.filter((s) => !s.ok && !s.m.required);
if (missingRequired.length) {
  console.log(`\n${missingRequired.length} REQUIRED model(s) not provisioned — the voice build HOLDs until they are present (sources above). Re-run: npm run solomon:provision-voice-models`);
} else {
  console.log(`\nAll required voice models present${unverifiedSteps.length ? ` — ${unverifiedSteps.length} NOT verified (${unverifiedSteps.map((s) => s.m.label).join(', ')}: no extraction record, re-run online to verify)` : ' and verified'}${missingOptional.length ? ` (${missingOptional.length} optional missing)` : ''} — build-voice-runtime can stage the voice runtime.`);
}
console.log('');
process.exit(missingRequired.length && !DRY_RUN ? 1 : 0);
