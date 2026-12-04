// SOLOMON CORPUS BOOTSTRAP — fetches the Tier-1 primary-source corpora from
// docs/corpus-bootstrap-plan.md into PER-FIELD knowledge nodes under the corpus dir that
// local-corpus.ts reads (SOLOMON_CORPUS_DIR ?? SOLOMON_DATA_DIR/knowledge/sources).
//
// Doctrine: licence-gated (fail-closed — no entry fetched without a recorded licence),
// verify-once (a receipt per corpus; a completed corpus is skipped on re-run → resumable),
// 8GB-aware (refuses to start a fetch that would not fit free disk unless --force), and
// per-FIELD layout (each corpus lands in <corpusDir>/<field>/<id>/ so a field is one node).
//
// URLs marked confirmed:false are carried from the plan's `likely`/`unconfirmed` items and are
// NOT fetched unless --include-unconfirmed (they "must be re-checked before ingest" per the plan).
// Nothing here is destructive: it only downloads and writes receipts.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statfsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

// ── corpus dir: mirror local-corpus.ts exactly ──────────────────────────────
// os.homedir(): the real per-user profile on Windows too (HOME is unset there — the old '/tmp' fallback
// wrote the corpus to a machine-wide C:\tmp\.solomon that local-corpus.ts would not read).
const HOME = process.env.HOME || homedir();
const CORPUS_DIR = process.env.SOLOMON_CORPUS_DIR
  ?? join(process.env.SOLOMON_DATA_DIR ?? join(HOME, '.solomon'), 'knowledge', 'sources');
const RECEIPTS = join(CORPUS_DIR, '.receipts');

// ── Tier-1 manifest (from docs/corpus-bootstrap-plan.md, 13-agent licence-gated sweep) ──
// Each field is one knowledge node. `sources[].method` ∈ curl|rsync|git. sizeMB is compressed.
// Exported so the manifest-covers-contract test can cross-check every required knowledge field has a source.
export const TIER1 = [
  { id: 'spec-standards', field: 'software', license: 'IETF-TLP-5.0 / CC-BY-4.0 / PSF-2.0 / MIT / Apache-2.0 / BSD-3 / US-PD', sizeMB: 627, confirmed: true, sources: [
    { method: 'rsync', url: 'rsync://rsync.rfc-editor.org/rfcs-text-only/', dest: 'ietf-rfcs' },
    { method: 'git', url: 'https://github.com/python/cpython', dest: 'cpython', note: 'Doc/ subtree is the docs-text target' },
    { method: 'git', url: 'https://github.com/rust-lang/rust', dest: 'rust', confirmed: false },
  ] },
  { id: 'wikisource-en', field: 'primary-documents', license: 'CC-BY-SA-4.0 / GFDL (transcriptions); sources PD', sizeMB: 3390, confirmed: true, sources: [
    { method: 'curl', url: 'https://dumps.wikimedia.org/enwikisource/latest/enwikisource-latest-pages-articles.xml.bz2', dest: 'enwikisource.xml.bz2' },
  ] },
  // LANGUAGE ENGINE — the `language` field is Solomon's DECRYPTION base: MULTIPLE dictionaries
  // cross-referenced (multilingual senses + slang/attestations + etymology/roots/descendants) so it
  // learns drift, slang, and how languages descend from one another, to attempt untranslatable/unknown
  // text as a confidence-scored HYPOTHESIS. These are REQUIRED, never optional — a missing exact URL is
  // URL-PENDING (confirm + re-run), not a dropped capability.
  // required: the CORE dictionary for the REQUIRED `language` field. Its receipt is checked by the presence
  // gate (desktop/knowledge-provision.mjs REQUIRED_CORPUS_RECEIPTS): if this confirmed corpus is blocked, the
  // library is NOT reported PRESENT — a mandatory corpus being absent no longer hides behind a shard that some
  // other language source happened to build.
  { id: 'kaikki-multilingual', field: 'language', languageEngine: true, required: true, license: 'CC-BY-SA-4.0 + GFDL (by inheritance)', sizeMB: 498, confirmed: true, sources: [
    { method: 'curl', url: 'https://kaikki.org/dictionary/English/kaikki.org-dictionary-English.jsonl.gz', dest: 'kaikki-english.jsonl.gz', note: 'senses, register, slang, attestations — multilingual extraction' },
  ] },
  { id: 'wiktionary-etymology', field: 'language', languageEngine: true, license: 'CC-BY-SA-4.0 / GFDL', sizeMB: 1200, confirmed: true, sources: [
    { method: 'curl', url: 'https://dumps.wikimedia.org/enwiktionary/latest/enwiktionary-latest-pages-articles.xml.bz2', dest: 'enwiktionary.xml.bz2', note: 'etymologies + roots + cross-language descendants (same dump pattern as wikisource)' },
  ] },
  // ENRICHMENT (not required): adds a sense/hypernym graph on top of the core kaikki + wiktionary language
  // sources. confirmed:false — its filename/URL is unverified, so a default run skips it (no receipt) and the
  // language field is still complete without it. It is NOT part of REQUIRED_CORPUS_RECEIPTS, so its absence
  // does not (and must not) hold the library back from PRESENT; enable it with --include-unconfirmed once the
  // current filename is confirmed.
  { id: 'wordnet-en', field: 'language', languageEngine: true, required: false, license: 'CC-BY-4.0', sizeMB: 11, confirmed: false, sources: [
    { method: 'curl', url: 'https://en-word.net/static/english-wordnet-2024.xml.gz', dest: 'english-wordnet.xml.gz', note: 'sense/hypernym graph — enrichment; confirm current filename (11 MB) before enabling' },
  ] },
  { id: 'stackexchange', field: 'software', license: 'CC-BY-SA (by post date)', sizeMB: 1520, confirmed: false, sources: [
    { method: 'curl', url: 'https://archive.org/download/stackexchange/english.stackexchange.com.7z', dest: 'english.se.7z' },
  ] },
  { id: 'scripture-core', field: 'religion', license: 'CC0 / CC-BY-4.0 / CC-BY-SA-3.0 / PD (mixed)', sizeMB: 1870, confirmed: true, sources: [
    { method: 'git', url: 'https://github.com/suttacentral/bilara-data', dest: 'suttacentral' },
    { method: 'git', url: 'https://github.com/STEPBible/STEPBible-Data', dest: 'stepbible' },
    { method: 'git', url: 'https://github.com/openscriptures/morphhb', dest: 'oshb' },
  ] },
  { id: 'perseus-classics', field: 'classics', license: 'CC-BY-SA-4.0', sizeMB: 1140, confirmed: true, sources: [
    { method: 'git', url: 'https://github.com/PerseusDL/canonical-greekLit', dest: 'greek' },
    { method: 'git', url: 'https://github.com/PerseusDL/canonical-latinLit', dest: 'latin' },
  ] },
  // ── DESIGN / GAME-DESIGN / REAL-TIME GRAPHICS ──────────────────────────────────────
  // Added 2026-09-23 with the three new fields. Licence-recorded like every other entry: the
  // gate is fail-closed, so an entry without a licence is never fetched. Deliberately chosen
  // from PERMISSIVE and share-alike sources rather than the canonical textbooks of these
  // disciplines — "Physically Based Rendering" and LearnOpenGL are free to READ but carry NC
  // terms, which sit on the wrong side of the commercial-output boundary for client work.
  { id: 'design-standards', field: 'design', license: 'US-gov PD (USWDS) / W3C-Document-License (WCAG)', sizeMB: 260, confirmed: true, sources: [
    { method: 'git', url: 'https://github.com/uswds/uswds', dest: 'uswds', note: 'US Web Design System — public domain; components, layout, typography, colour tokens' },
    { method: 'git', url: 'https://github.com/w3c/wcag', dest: 'wcag', note: 'WCAG 2.x/3 drafts + understanding docs — contrast, hierarchy, accessible layout' },
  ] },
  { id: 'game-systems-docs', field: 'game-design', license: 'CC-BY-4.0 (Godot docs)', sizeMB: 420, confirmed: true, sources: [
    { method: 'git', url: 'https://github.com/godotengine/godot-docs', dest: 'godot-docs', note: 'engine-side game systems: nodes, physics, state machines, level construction, input, tuning' },
  ] },
  { id: 'graphics-specs', field: 'realtime-graphics', license: 'CC-BY-4.0 / Apache-2.0 (Khronos) / BSD-3 + W3C (gpuweb) / CC-BY-SA-4.0 (Blender manual)', sizeMB: 900, confirmed: true, sources: [
    { method: 'git', url: 'https://github.com/gpuweb/gpuweb', dest: 'gpuweb', note: 'WebGPU + WGSL specifications — the shader lane Solomon actually runs on' },
    { method: 'git', url: 'https://github.com/KhronosGroup/Vulkan-Docs', dest: 'vulkan-docs', note: 'Vulkan specification — rasterisation, pipelines, memory, synchronisation' },
    { method: 'git', url: 'https://projects.blender.org/blender/blender-manual.git', dest: 'blender-manual', note: 'modelling, topology, UVs, materials, rendering — the engine in the render lane. NOT on GitHub: Blender self-hosts on projects.blender.org, and the GitHub path 404s' },
  ] },
  { id: 'govinfo-law', field: 'law', license: 'US-gov PD (17 U.S.C. §105)', sizeMB: 600, confirmed: false, sources: [
    { method: 'curl', url: 'https://www.govinfo.gov/bulkdata/CFR/2024/CFR-2024.zip', dest: 'cfr-2024.zip' },
  ] },
  { id: 'economic-truth', field: 'economics', license: 'CC-BY-4.0 / US-gov PD', sizeMB: 2170, confirmed: false, sources: [
    { method: 'curl', url: 'https://databank.worldbank.org/data/download/WDI_CSV.zip', dest: 'wdi.zip' },
  ] },
  { id: 'frus-diplomacy', field: 'history', license: 'PD + CC0-1.0', sizeMB: 3340, confirmed: true, sources: [
    { method: 'git', url: 'https://github.com/HistoryAtState/frus', dest: 'frus', note: 'volumes/ only' },
  ] },
  // ── v2 SAVANT + REASONING FIELDS ────────────────────────────────────────────────────────────────────
  // Added so ONE provisioning run covers the WHOLE required contract (contracts/knowledge-fields.json), not a
  // partial library that leaves world-history / philosophy / engine-* / encyclopedia permanently un-provisioned
  // so knowledgeStatus() can never reach PRESENT (Codex finding: knowledge-provision required fields). Every
  // source below was licence-verified against its OWN rights page in this pass (see docs/corpus-bootstrap-plan.md
  // §8). Gutenberg plain text uses the `cache/epub/<id>/pg<id>.txt` URL — the extractor keys on the `.txt`
  // extension, and the `.txt.utf-8` form would parse as extension `.utf-8` and be skipped.
  { id: 'first1kgreek', field: 'philosophy', license: 'CC-BY-SA-4.0', sizeMB: 950, confirmed: true, sources: [
    { method: 'git', url: 'https://github.com/OpenGreekAndLatin/First1KGreek', dest: 'first1kgreek', note: 'First Thousand Years of Greek — Plato/Aristotle/Plutarch/Sextus/Diogenes Laertius in original Greek (TEI XML). Western WISDOM base; English prose remains a gap (Gutenberg has no philosophy-scoped bulk artefact).' },
  ] },
  { id: 'eng-practice', field: 'engine-codegen', license: 'CC-BY-3.0 / CC-BY-SA-4.0 / MIT', sizeMB: 48, confirmed: true, sources: [
    { method: 'git', url: 'https://github.com/google/eng-practices', dest: 'google-eng-practices', note: 'CC-BY-3.0 — code-review author + reviewer guides' },
    { method: 'git', url: 'https://github.com/OWASP/CheatSheetSeries', dest: 'owasp-cheatsheets', note: 'CC-BY-SA-4.0 — how code fails when humans write it (injection/auth/crypto/deserialization)' },
    { method: 'git', url: 'https://github.com/heroku/12factor', dest: '12factor', note: 'MIT — the twelve-factor methodology' },
  ] },
  { id: 'render-craft', field: 'engine-titan', license: 'CC-BY-SA-4.0 / CC-BY-3.0 / CC-BY-4.0', sizeMB: 2100, confirmed: true, sources: [
    { method: 'git', url: 'https://projects.blender.org/blender/blender-manual', dest: 'blender-manual', note: 'CC-BY-SA-4.0 — Blender manual (reST). Moved off GitHub to the Blender Gitea (github mirror is 404).' },
    { method: 'git', url: 'https://github.com/godotengine/godot-docs', dest: 'godot-docs', note: 'CC-BY-3.0 — Godot engine docs (reST)' },
    { method: 'git', url: 'https://github.com/KhronosGroup/glTF', dest: 'gltf', note: 'CC-BY-4.0 — glTF asset-format spec (the code<->pixel bridge)' },
  ] },
  { id: 'architecture-canon', field: 'engine-fabrication', license: 'PD (US) — Project Gutenberg / archive.org', sizeMB: 2, confirmed: true, sources: [
    { method: 'curl', url: 'https://www.gutenberg.org/cache/epub/20239/pg20239.txt', dest: 'vitruvius', note: 'Vitruvius, Ten Books on Architecture (PD). NIST/NTSB/CSB failure-study bulk artefacts do not exist cleanly — a documented gap.' },
    { method: 'curl', url: 'https://archive.org/download/gri_33125011569684/gri_33125011569684_djvu.txt', dest: 'palladio', note: 'Palladio, The Four Books of Architecture (PD, pub. 1738)' },
  ] },
  { id: 'simplewiki', field: 'encyclopedia', license: 'CC-BY-SA-4.0 / GFDL', sizeMB: 338, confirmed: true, sources: [
    { method: 'curl', url: 'https://dumps.wikimedia.org/simplewiki/latest/simplewiki-latest-pages-articles.xml.bz2', dest: 'simplewiki.xml.bz2', note: 'Simple English Wikipedia dump — streamed via extractDump (same path as wikisource/wiktionary)' },
  ] },
  { id: 'world-chronicles', field: 'world-history', license: 'PD (US) — Project Gutenberg / archive.org', sizeMB: 2, confirmed: true, sources: [
    { method: 'curl', url: 'https://www.gutenberg.org/cache/epub/2707/pg2707.txt', dest: 'herodotus', note: 'Herodotus, Histories vol.1 (PD) — Persia/Egypt/Babylon/Lydia/Scythia, each people\'s account as recorded' },
    { method: 'curl', url: 'https://archive.org/download/in.ernet.dli.2015.283701/2015.283701.The-Sacred_djvu.txt', dest: 'sbe-upanishads', note: 'Sacred Books of the East I — Upanishads (PD 1879), India\'s own foundational account. NON-WESTERN ORIGINAL-language corpus (Classical Chinese Twenty-Four Histories, Persian, Nahuatl, Sanskrit originals) is UNLICENSABLE — a documented gap (plan §5.6); this seeds the field with the clean PD-translation layer.' },
  ] },
];

// ── args ────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const val = (f) => { const a = args.find((x) => x.startsWith(`${f}=`)); return a ? a.split('=')[1] : null; };
const DRY = has('--dry-run') || has('--list') || process.env.SOLOMON_CORPUS_DRY === '1'; // provisioner --dry sets the env
const INCLUDE_UNCONFIRMED = has('--include-unconfirmed');
const FORCE = has('--force');
const ONLY_FIELD = val('--field');

function freeMB(path) {
  try { const s = statfsSync(existsSync(path) ? path : HOME); return Math.floor((s.bavail * s.bsize) / (1024 * 1024)); }
  catch { return Infinity; }
}
function receiptPath(id) { return join(RECEIPTS, `${id}.json`); }
function isDone(entry) {
  if (!existsSync(receiptPath(entry.id))) return false;
  const dest = join(CORPUS_DIR, entry.field, entry.id);
  try { return existsSync(dest) && readdirSync(dest).length > 0; } catch { return false; }
}
export function run(method, url, dest) {
  mkdirSync(dest, { recursive: true });
  if (method === 'git') {
    const repoDir = join(dest, url.split('/').pop().replace(/\.git$/, ''));
    // resumable: a prior partial run may have already cloned this repo. A second `git clone`
    // into a populated dir fails forever ("already exists"), so fast-forward instead. (curl uses -C -.)
    if (existsSync(repoDir) && readdirSync(repoDir).length > 0) return spawnSync('git', ['-C', repoDir, 'pull', '--ff-only'], { stdio: 'inherit' });
    return spawnSync('git', ['clone', '--depth', '1', url, repoDir], { stdio: 'inherit' });
  }
  if (method === 'rsync') return spawnSync('rsync', ['-az', '--delete', url, dest + '/'], { stdio: 'inherit' });
  return spawnSync('curl', ['-fL', '--retry', '3', '-C', '-', '-o', join(dest, url.split('/').pop()), url], { stdio: 'inherit' }); // -C - resumes partial curl
}

// ── main ──────────────────────────────────────────────────────────────────────
// Only run the fetch loop when invoked directly (`node solomon-bootstrap-corpus.mjs`), so the
// module can be imported (e.g. by tests) without triggering downloads or process.exit.
const invokedDirectly = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (invokedDirectly) {
mkdirSync(RECEIPTS, { recursive: true });
console.log(`SOLOMON CORPUS BOOTSTRAP → ${CORPUS_DIR}`);
console.log(`  free disk: ${freeMB(CORPUS_DIR) === Infinity ? 'unknown' : `${(freeMB(CORPUS_DIR) / 1024).toFixed(1)} GB`} | mode: ${DRY ? 'DRY-RUN (no download)' : 'FETCH'}\n`);

let planned = 0, skipped = 0, fetched = 0, blocked = 0;
for (const entry of TIER1) {
  if (ONLY_FIELD && entry.field !== ONLY_FIELD) continue;
  if (!entry.license) { console.log(`  ✗ ${entry.id} — NO LICENCE recorded → refused (fail-closed)`); blocked++; continue; }
  const nodeDir = join(CORPUS_DIR, entry.field, entry.id);
  if (isDone(entry)) { console.log(`  ⏭  ${entry.id} [${entry.field}] — already provisioned (verify-once)`); skipped++; continue; }
  const confirmedSources = entry.sources.filter((s) => (s.confirmed ?? entry.confirmed) || INCLUDE_UNCONFIRMED);
  const need = entry.sizeMB + 2048; // headroom
  const fits = freeMB(CORPUS_DIR) >= need;
  console.log(`  ▸ ${entry.id} [${entry.field}] · ${entry.sizeMB} MB · ${entry.license.slice(0, 42)}`);
  console.log(`      → ${nodeDir}`);
  for (const s of entry.sources) {
    const willFetch = (s.confirmed ?? entry.confirmed) || INCLUDE_UNCONFIRMED;
    const flag = willFetch ? '·' : (entry.languageEngine ? '⚠ URL-PENDING (required — confirm & --include-unconfirmed)' : '⚠ URL-pending — confirm & --include-unconfirmed');
    console.log(`      ${flag} ${s.method} ${s.url}${s.note ? `  (${s.note})` : ''}`);
  }
  planned++;
  if (DRY) continue;
  if (!fits && !FORCE) { console.log(`      ✗ needs ~${(need / 1024).toFixed(1)} GB free — insufficient; re-run with --force to override`); blocked++; continue; }
  if (confirmedSources.length === 0) { console.log(`      ⚠ all sources unconfirmed — skipped (use --include-unconfirmed after re-checking URLs)`); blocked++; continue; }
  let ok = true;
  for (const s of confirmedSources) { const r = run(s.method, s.url, join(nodeDir, s.dest ?? '')); if (r.status !== 0) ok = false; }
  if (ok) {
    writeFileSync(receiptPath(entry.id), JSON.stringify({ id: entry.id, field: entry.field, license: entry.license, sources: confirmedSources.map((s) => s.url), completedAt: new Date().toISOString() }, null, 2));
    console.log(`      ✓ provisioned + receipt written`);
    fetched++;
  } else { console.log(`      ✗ one or more sources failed — no receipt; re-run to resume`); blocked++; }
}

console.log(`\nCORPUS_BOOTSTRAP ${JSON.stringify({ planned, skipped, fetched, blocked, tier: 1, fields: [...new Set(TIER1.map((e) => e.field))] })}`);
if (DRY) console.log('  (dry-run — nothing downloaded; drop --dry-run/--list to fetch, add --include-unconfirmed to attempt flagged URLs)');
process.exit(blocked > 0 && !DRY ? 1 : 0);
}
