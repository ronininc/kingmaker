// SOLOMON KNOWLEDGE EXTRACTION — turns the downloaded per-field corpora (knowledge/sources/<field>/…)
// into normalized, chunked, provenance-tagged text under knowledge/extracted/<field>/, which the
// corpus-first retrieval lane queries. Heterogeneous formats handled: plain text / markdown / rst /
// asciidoc / html, TEI & generic XML, JSONL dictionaries (+ .gz), and STREAMING MediaWiki dumps
// (.xml.bz2 / .xml.gz — decompressed via a piped child so a 3 GB dump never loads into RAM on 8 GB).
//
// Per chunk it records provenance (field, sourceId, path, title, language?, chunkIndex) AND the
// outbound REFERENCE LINKS in that chunk — the hook for verify-once reference-checking + commented
// truth-flags (tss-reality-sweep). Verify-once: a receipt per source file (path+size+mtime); an
// unchanged source is skipped on re-run → resumable. Nothing here reaches the network or mutates the
// raw sources; it only writes the extracted mirror. Fields are auto-discovered (each source subdir).

import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, appendFileSync, rmSync, renameSync, truncateSync, openSync, readSync, closeSync } from 'node:fs';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HOME = process.env.HOME ?? homedir();
const CORPUS = process.env.SOLOMON_CORPUS_DIR ?? path.join(process.env.SOLOMON_DATA_DIR ?? path.join(HOME, '.solomon'), 'knowledge', 'sources');
// Honor SOLOMON_EXTRACTED_DIR (the provisioner + indexer read it): otherwise extraction can write beside the
// corpus while indexing looks on a separate configured volume, so a run "succeeds" yet fields stay missing.
const EXTRACTED = process.env.SOLOMON_EXTRACTED_DIR ?? path.join(path.dirname(CORPUS), 'extracted');
const RECEIPTS = path.join(EXTRACTED, '.receipts');

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const val = (f) => { const a = args.find((x) => x.startsWith(`${f}=`)); return a ? a.split('=')[1] : null; };
const DRY = has('--dry-run') || has('--list') || process.env.SOLOMON_CORPUS_DRY === '1'; // provisioner --dry sets the env
const ONLY_FIELD = val('--field');
const MAX_CHUNK = Number(val('--chunk') ?? 3500);            // chars per chunk
const MAX_CHUNKS_PER_SOURCE = Number(val('--cap') ?? 200000); // runaway guard for giant dumps
const TEXT_EXT = new Set(['.txt', '.md', '.rst', '.adoc', '.html', '.htm', '.tei', '.xml']);

// ── text normalizers (good-enough for retrieval; not a perfect parser) ──────────
const stripHtmlXml = (s) => s.replace(/<[^>]+>/g, ' ');
const stripMd = (s) => s.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ').replace(/^#+\s*/gm, '').replace(/[*_>#]/g, ' ');
const stripWiki = (s) => s
  .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/\{\{[^{}]*\}\}/g, ' ').replace(/\{\{[^{}]*\}\}/g, ' ')
  .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/'''?/g, ' ');
const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#\d+;/g, ' ');
const clean = (s) => decode(s).replace(/\s+/g, ' ').trim();
const REF_RE = /https?:\/\/[^\s<>")]+/g;
// Strip Project Gutenberg legal boilerplate (v2 plan §D.2): keep only the text between the START/END
// markers so the PG trademark header/licence never pollutes a chunk. No markers → return unchanged.
function stripGutenberg(s) {
  const start = s.search(/\*\*\*\s*START OF TH(?:E|IS) PROJECT GUTENBERG/i);
  const end = s.search(/\*\*\*\s*END OF TH(?:E|IS) PROJECT GUTENBERG/i);
  if (start === -1) return end === -1 ? s : s.slice(0, end);
  const from = s.indexOf('***', start + 3); // past the closing *** of the START line
  return s.slice(from > start ? from + 3 : start, end === -1 ? undefined : end);
}

function detectLangFromField(field) {
  return ({ classics: 'grc/lat', philosophy: 'mixed', religion: 'orig', 'world-history': 'mixed', language: 'multilingual' })[field] ?? null;
}

// ── chunk writer + reference capture ─────────────────────────────────────────────
// ONE index-ready JSONL per field (knowledge/extracted/<field>/extracted.jsonl): each line carries
// provenance + the chunk text + captured reference links — directly loadable/indexable, and a few
// files total instead of millions of tiny ones.
//
// Crash-safety / resumability: a source's chunks are streamed into a PRIVATE staging file
// (<field>/.staging/<sourceId>.part), NOT straight into the shared extracted.jsonl. Only end() — reached
// after the whole source is extracted — folds the staging file into the shared JSONL, and the caller
// writes the source's receipt right after. So the ordering is stage → commit → receipt: a kill before
// end() leaves the shared file untouched (an orphaned .part is truncated and re-extracted next run, never
// duplicated), and the receipt is written only once its chunks are durably in the shared file. Without
// this, chunks trickled into the shared JSONL as they were produced while the receipt lagged behind, so a
// mid-source kill left an orphaned prefix that the next resumable run appended a second time (and, on a
// capped giant source, could re-hit the cap on the duplicated prefix and drop the real tail for good).

// Fold a completed source's staging file into the shared field JSONL in bounded 1 MiB blocks — never
// buffering a multi-hundred-MB capped source into RAM (the same discipline the streaming dump reader keeps).
function mergeStagingIntoField(stagingPath, outPath) {
  const BLOCK = 1 << 20;
  const fd = openSync(stagingPath, 'r');
  try {
    const buf = Buffer.allocUnsafe(BLOCK);
    let n;
    while ((n = readSync(fd, buf, 0, BLOCK, null)) > 0) appendFileSync(outPath, n === BLOCK ? buf : buf.subarray(0, n));
  } finally { closeSync(fd); }
}

// Commit a fully-staged source into the shared field JSONL, then drop its staging file. Records a pre-merge
// byte offset marker FIRST so a crash mid-append is recoverable (recoverPartialMerge truncates back to it),
// exactly as the inline commit in makeSink.end() used to. Factored out so it can be called AFTER the old
// chunks of a changed source are removed — i.e. stage → drop-old → commit — instead of only from end().
// An empty staging file (source produced no chunks) is just cleaned up, mirroring the old idx>0 gate.
function commitStagedSource(field, sourceId) {
  const out = path.join(EXTRACTED, field, 'extracted.jsonl');
  const staging = path.join(EXTRACTED, field, '.staging', `${sourceId}.part`);
  if (!existsSync(staging)) return;
  try {
    if (statSync(staging).size > 0) {
      const offsetMarker = path.join(EXTRACTED, field, '.staging', `${sourceId}.offset`);
      writeFileSync(offsetMarker, String(existsSync(out) ? statSync(out).size : 0));
      mergeStagingIntoField(staging, out);
      rmSync(offsetMarker, { force: true }); // merge completed atomically-enough → no recovery needed
    }
  } finally { try { rmSync(staging, { force: true }); } catch { /* best-effort cleanup */ } }
}

// Crash-during-merge recovery. If a prior run was killed while folding a source's staging file into the
// shared field JSONL, that JSONL holds a partial appended prefix with no receipt, and an `.offset` marker
// records where the append began. Truncate the JSONL back to that offset so the partial is removed before we
// re-extract the source — otherwise the re-run would append the source's chunks again and duplicate the
// prefix. Extraction is sequential per field, so at most one merge is ever in flight; run this once at the
// start of a field, BEFORE any source is (re-)staged. Best-effort; never throws into the extraction path.
function recoverPartialMerge(field) {
  const stagingDir = path.join(EXTRACTED, field, '.staging');
  let entries;
  try { entries = readdirSync(stagingDir); } catch { return; }
  const out = path.join(EXTRACTED, field, 'extracted.jsonl');
  for (const name of entries) {
    if (!name.endsWith('.offset')) continue;
    const offsetPath = path.join(stagingDir, name);
    try {
      const offset = Number(readFileSync(offsetPath, 'utf8').trim());
      if (Number.isFinite(offset) && offset >= 0 && existsSync(out) && statSync(out).size > offset) {
        truncateSync(out, offset); // drop the partial append left by the crashed merge
        console.log(`    ⏪ recovered ${field}/${name.replace(/\.offset$/, '')}: truncated a partial merge back to ${offset} bytes`);
      }
    } catch { /* best-effort */ }
    try { rmSync(offsetPath, { force: true }); } catch { /* best-effort */ }
  }
}

function makeSink(field, sourceId, deferCommit = false) {
  const staging = path.join(EXTRACTED, field, '.staging', `${sourceId}.part`);
  if (!DRY) { mkdirSync(path.dirname(staging), { recursive: true }); writeFileSync(staging, ''); } // fresh: drop any partial a crashed run left
  let idx = 0, buf = '';
  const flush = (title) => {
    const text = buf.trim(); buf = '';
    if (text.length < 40 || idx >= MAX_CHUNKS_PER_SOURCE) return;
    const refs = [...text.matchAll(REF_RE)].map((m) => m[0]).slice(0, 20);
    if (!DRY) appendFileSync(staging, JSON.stringify({ field, sourceId, chunk: idx, title: title ?? null, language: detectLangFromField(field), refs, chars: text.length, text }) + '\n');
    idx += 1;
  };
  return {
    add: (s, title) => { buf += ' ' + s; if (buf.length >= MAX_CHUNK) flush(title); },
    end: (title) => {
      if (buf.trim()) flush(title);
      // Commit: source finished → fold its staged chunks into the shared JSONL once, then drop the staging
      // file (commitStagedSource keeps the crash-safe offset-marker discipline). A crash BEFORE this point
      // leaves the shared JSONL untouched, so a re-run resumes cleanly.
      //
      // deferCommit: the caller is REPLACING a source that changed at the same path. Its previously-valid
      // chunks are still in the shared JSONL and MUST NOT be dropped until this replacement extraction has
      // succeeded — otherwise a corrupt/failed re-extraction would delete good data and the indexer would
      // rebuild the shard with this source silently missing. So end() just returns the staged chunk count and
      // leaves the drop-old-then-commit swap to the caller (extractField), which runs it only on success.
      if (!DRY && !deferCommit) commitStagedSource(field, sourceId);
      return idx;
    },
    capped: () => idx >= MAX_CHUNKS_PER_SOURCE,
  };
}

// ── per-format extractors ───────────────────────────────────────────────────────
function extractTextFile(file, field, sourceId, ext, deferCommit = false) {
  const raw0 = readFileSync(file, 'utf8');
  const raw = ext === '.txt' ? stripGutenberg(raw0) : raw0; // PG boilerplate lives in plain-text ebooks
  const text = ext === '.md' || ext === '.rst' || ext === '.adoc' ? stripMd(raw) : (ext === '.html' || ext === '.htm' || ext === '.xml' || ext === '.tei') ? stripHtmlXml(raw) : raw;
  const sink = makeSink(field, sourceId, deferCommit);
  for (const para of clean(text).split(/(?<=[.!?])\s+(?=[A-Z0-9])/)) sink.add(para);
  return sink.end();
}

async function extractJsonl(file, field, sourceId, gz, deferCommit = false) {
  const sink = makeSink(field, sourceId, deferCommit);
  const stream = gz ? createReadStream(file).pipe(createGunzip()) : createReadStream(file);
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); }
    catch (err) {
      // A malformed/truncated non-empty record is an extraction FAILURE, not a skippable line. Silently
      // dropping it and letting sink.end() commit + write a receipt means later resumable runs skip this
      // (now size/mtime-changed) source as "unchanged", so the missing knowledge is accepted permanently
      // and the shard still reports current. Throw so extractField discards the staged output and writes NO
      // receipt (the source is retried) — the same abort policy as extractDump's CRC/truncation refusal.
      throw new Error(`malformed JSONL record in ${sourceId}: ${err instanceof Error ? err.message : String(err)}`);
    }
    const w = e.word ?? e.title ?? '';
    const senses = (e.senses ?? []).map((s) => (s.glosses ?? []).join('; ')).join(' | ');
    const ety = e.etymology_text ?? '';
    sink.add(clean(`${w}: ${senses} ${ety}`), w);
    if (sink.capped()) break;
  }
  return sink.end();
}

// Does a bare command resolve on PATH (or exist as a literal path)? Cross-platform: `where` on Windows,
// `which` elsewhere — both ship with the OS. Used to pick a bzip2 decompressor without spawning it blindly.
function commandAvailable(cmd) {
  if (!cmd) return false;
  if (cmd.includes('/') || cmd.includes('\\')) return existsSync(cmd);
  try { return spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' }).status === 0; }
  catch { return false; }
}

// Resolve a bzip2→stdout decompressor. Node has NO built-in bzip2, so a .bz2 dump needs one. Prefer a
// bundled binary (SOLOMON_BZIP2_PATH — how a packaged app ships one), then the platform's bzip2/bzcat, then
// 7-Zip (common on Windows). Returns null when none is available so the caller can fail with a clear,
// actionable, cross-platform error rather than a cryptic ENOENT from a hard-coded `bzcat`.
function resolveBzip2Decompressor() {
  const candidates = [
    ...(process.env.SOLOMON_BZIP2_PATH ? [{ cmd: process.env.SOLOMON_BZIP2_PATH, args: ['-dc'] }] : []),
    { cmd: 'bzip2', args: ['-dc'] },   // GNU bzip2 -dc: decompress to stdout (Linux, macOS, Windows builds)
    { cmd: 'bzcat', args: [] },        // BSD/macOS alias for `bzip2 -dc`
    { cmd: '7z', args: ['e', '-so'] }, // 7-Zip: extract to stdout (frequently present on Windows)
    { cmd: '7za', args: ['e', '-so'] },
  ];
  return candidates.find((c) => commandAvailable(c.cmd)) ?? null;
}

// Open a decompressed, STREAMING input for a MediaWiki dump — cross-platform.
//   .gz  → Node's built-in zlib (createGunzip): no external binary, so a packaged Windows install works.
//   .bz2 → a resolved system/bundled bzip2 decompressor (Node has none built in); throws a clear error when
//          none is available instead of blindly spawning a Unix-only `bzcat`.
// Returns { input (Readable), exit (Promise<{code,signal,err}>), kill } with the same reap semantics either
// way, so extractDump can distinguish a clean EOF from a CRC/truncation error uniformly.
function openDumpInput(file, comp) {
  if (comp === 'gz') {
    const src = createReadStream(file);
    const gunzip = createGunzip();
    const input = src.pipe(gunzip);
    const exit = new Promise((resolve) => {
      let settled = false; const done = (r) => { if (!settled) { settled = true; resolve(r); } };
      src.once('error', (err) => { try { gunzip.destroy(err); } catch { /* */ } done({ code: null, signal: null, err }); });
      gunzip.once('error', (err) => done({ code: null, signal: null, err }));
      gunzip.once('end', () => done({ code: 0, signal: null, err: null }));
      gunzip.once('close', () => done({ code: 0, signal: null, err: null }));
    });
    return { input, exit, kill: () => { try { src.destroy(); } catch { /* */ } try { gunzip.destroy(); } catch { /* */ } } };
  }
  const dec = resolveBzip2Decompressor();
  if (!dec) {
    throw new Error(
      `bzip2 decompressor not found for ${path.basename(file)}: Node has no built-in bzip2 decoder. Install ` +
      `bzip2 (macOS/Linux) or 7-Zip (Windows), or set SOLOMON_BZIP2_PATH to a bundled bzip2 binary — refusing ` +
      `to guess a Unix-only command.`,
    );
  }
  const child = spawn(dec.cmd, [...dec.args, file]);
  const exit = new Promise((resolve) => {
    child.once('error', (err) => resolve({ code: null, signal: null, err }));
    child.once('close', (code, signal) => resolve({ code, signal, err: null }));
  });
  return { input: child.stdout, exit, kill: () => { try { child.kill(); } catch { /* */ } } };
}

// Streaming MediaWiki dump: decompress → scan <page>…</page>, pull <title> + <text>. Never buffers the whole file.
async function extractDump(file, field, sourceId, comp, deferCommit = false) {
  const sink = makeSink(field, sourceId, deferCommit);
  // Cross-platform decompressed stream (built-in zlib for .gz; a resolved decompressor for .bz2). Reap its
  // exit so a CRC/truncation error can be distinguished from a clean EOF.
  const { input, exit, kill } = openDumpInput(file, comp);
  const rl = createInterface({ input, crlfDelay: Infinity });
  let inText = false, title = '', textBuf = '', ns = '0', cappedOut = false;
  for await (const line of rl) {
    if (line.includes('<page')) ns = '0';                                  // reset per page (title/ns precede <text>)
    const nm = line.match(/<ns>(-?\d+)<\/ns>/); if (nm) ns = nm[1];
    const t = line.match(/<title>([^<]*)<\/title>/); if (t) title = t[1];
    if (line.includes('<text')) { inText = true; textBuf = line.replace(/.*<text[^>]*>/, ''); if (line.includes('</text>')) { inText = false; } }
    else if (inText) { textBuf += ' ' + line; if (line.includes('</text>')) inText = false; }
    if (!inText && textBuf) {
      if (ns === '0') sink.add(clean(stripWiki(textBuf.replace(/<\/text>.*/, ''))), title); // main namespace only — drop Talk/User/Template
      textBuf = ''; title = '';
    }
    if (sink.capped()) { cappedOut = true; break; }
  }
  if (cappedOut) {
    // Deliberate, recorded truncation at the runaway cap: stop the decompressor (its kill exit is expected)
    // and commit what we captured.
    kill();
    await exit;
    return sink.end();
  }
  // Clean EOF only: a decompressor emits a partial dump then errors/exits NON-ZERO on a CRC/truncation error
  // (zlib emits 'error'; bzip2/bzcat exit non-zero). Committing that prefix and letting extractField write a
  // receipt would permanently omit the rest of the corpus while reporting success. Refuse — throw so
  // extractField logs it and no receipt is written; the source is retried.
  const { code, signal, err } = await exit;
  if (err) throw new Error(`${comp} decompression failed: ${err.message} — refusing to commit a partial dump`);
  if (code !== 0) throw new Error(`${comp} decompression failed (exit ${code}${signal ? `, ${signal}` : ''}) — refusing to commit a partial dump`);
  return sink.end();
}

// ── walk a field, dispatch per format ───────────────────────────────────────────
function receiptKey(file) { const s = statSync(file); return `${file}:${s.size}:${Math.floor(s.mtimeMs)}`; }
function sourceIdFor(field, file) { return path.relative(path.join(CORPUS, field), file).replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 120); }

// A source file changed at the same path (its receipt key no longer matches). Its PRIOR chunks are still
// in the shared field JSONL; drop them before re-extraction so the rebuild REPLACES rather than mixing
// stale + fresh. Streamed line-by-line to a temp then atomically renamed — bounded memory (the shared
// JSONL can be a whole field's corpus) and crash-safe (a kill mid-rewrite leaves the intact original, and
// the still-stale receipt makes the next run detect the change and rewrite again). Unparseable lines are
// kept (never silently dropped). Async so extractField can await it in-loop.
async function removeSourceChunks(field, sourceId) {
  const out = path.join(EXTRACTED, field, 'extracted.jsonl');
  if (!existsSync(out)) return;
  const tmp = `${out}.rewrite.tmp`;
  await new Promise((resolve, reject) => {
    const rl = createInterface({ input: createReadStream(out), crlfDelay: Infinity });
    const ws = createWriteStream(tmp);
    ws.on('error', reject);
    rl.on('error', reject);
    rl.on('line', (line) => {
      if (!line) return;
      let keep = true;
      try { keep = JSON.parse(line).sourceId !== sourceId; } catch { keep = true; } // keep anything unparseable
      if (keep && !ws.write(line + '\n')) { rl.pause(); ws.once('drain', () => rl.resume()); }
    });
    rl.on('close', () => ws.end(resolve));
  });
  renameSync(tmp, out); // atomic replace
}

// A previously-extracted source that has since been DELETED or RENAMED never reappears in the walk below, so
// its old chunks + receipt would otherwise persist forever — letting retrieval cite content whose source no
// longer exists. Reconcile: for every stored receipt of THIS field whose sourceId is no longer present on
// disk, drop its chunks from the shared JSONL (same drop path a changed source uses, minus re-extraction) and
// delete the receipt. Chunks are removed BEFORE the receipt so a failure leaves the receipt to retry next run
// (never an orphaned chunk set with no receipt to reconcile it). Best-effort; never throws into extraction.
async function reconcileVanishedSources(field, currentIds) {
  let names;
  try { names = readdirSync(RECEIPTS); } catch { return; }
  const prefix = `${field}__`;
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith('.txt')) continue;
    const sourceId = name.slice(prefix.length, -4);
    if (currentIds.has(sourceId)) continue;
    try {
      await removeSourceChunks(field, sourceId);           // purge stale chunks first
      rmSync(path.join(RECEIPTS, name), { force: true });  // then drop the receipt
      console.log(`    🗑 purged vanished source ${field}/${sourceId} (deleted/renamed): removed its chunks + receipt`);
    } catch (e) { console.log(`    ✗ reconcile ${field}/${sourceId}: ${e.message}`); }
  }
}

async function extractField(field) {
  const root = path.join(CORPUS, field);
  if (!existsSync(root)) return { field, sources: 0, chunks: 0, skipped: 0 };
  if (!DRY) recoverPartialMerge(field); // undo any partial staging→commit left by a crashed prior run, before re-staging
  let sources = 0, chunks = 0, skipped = 0;
  const stack = [root]; let depth = 0;
  const files = [];
  const walk = (dir, d) => {
    if (d > 5) return;
    let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.git') || e.name === '.extracted') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, d + 1);
      else files.push(p);
    }
  };
  walk(root, 0);
  const extractable = (f) => { const l = f.toLowerCase(); return /\.xml\.(bz2|gz)$/.test(l) || /\.jsonl(\.gz)?$/.test(l) || TEXT_EXT.has(path.extname(f).toLowerCase()); };
  // Two distinct files can slugify to the SAME sourceId (sourceIdFor collapses non-alphanumeric runs and
  // truncates to 120), so they'd share one receipt. Detect that from the CURRENT tree — not a stored receipt
  // path (which is absolute and breaks when the corpus is relocated, and lingers after a file is deleted) —
  // so a relocation or deletion is never mistaken for a collision. A deterministic winner is extracted; the
  // rest skip, keeping the stable one-file-wins behavior instead of a per-run strip/re-extract thrash.
  const idToFiles = new Map();
  for (const f of files) { if (!extractable(f)) continue; const sid = sourceIdFor(field, f); (idToFiles.get(sid) ?? idToFiles.set(sid, []).get(sid)).push(f); }
  // Reconcile stored receipts/chunks against the source IDs actually present on disk BEFORE (re)building, so a
  // deleted/renamed source's stale records are purged from extracted.jsonl (and won't survive into the shard).
  if (!DRY) await reconcileVanishedSources(field, new Set(idToFiles.keys()));
  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    const lower = file.toLowerCase();
    const isDump = /\.xml\.(bz2|gz)$/.test(lower);
    const isJsonl = /\.jsonl(\.gz)?$/.test(lower);
    if (!isDump && !isJsonl && !TEXT_EXT.has(ext)) continue;
    const sourceId = sourceIdFor(field, file);
    const clashing = idToFiles.get(sourceId);
    if (clashing && clashing.length > 1 && file !== [...clashing].sort()[0]) {
      console.log(`    ! sourceId collision — skipping ${path.relative(CORPUS, file)} (id shared, winner: ${path.relative(CORPUS, [...clashing].sort()[0])})`);
      skipped += 1; continue;
    }
    let isReplacement = false;
    const rp = path.join(RECEIPTS, `${field}__${sourceId}.txt`);
    if (existsSync(rp) && !DRY) {
      // verify-once: skip ONLY while the stored receipt key still matches the source's current
      // path:size:mtime. A source replaced/updated at the same path (new bytes/mtime) MUST be re-extracted,
      // not skipped forever — else the extracted JSONL + FTS shard go stale while status reports them current.
      let stored = null;
      try { stored = JSON.parse(readFileSync(rp, 'utf8')); } catch { /* corrupt receipt → treat as changed */ }
      if (stored && stored.key === receiptKey(file)) { skipped += 1; continue; }
      // Genuine change (or an unreadable receipt): this is a REPLACEMENT. Do NOT drop the previously-valid
      // chunks yet — extraction below stages the fresh chunks into a private .part first, and only AFTER it
      // succeeds do we drop the old chunks and commit the new ones (stage → drop-old → commit). If we dropped
      // them here and the replacement extraction then failed (corrupt/unreadable), the good data would be gone
      // and the indexer would rebuild the shard with this source silently missing.
      isReplacement = true;
    }
    sources += 1;
    if (DRY) { console.log(`    would extract: ${path.relative(CORPUS, file)} [${isDump ? 'stream-dump' : isJsonl ? 'jsonl' : ext}]`); continue; }
    try {
      const n = isDump ? await extractDump(file, field, sourceId, lower.endsWith('bz2') ? 'bz2' : 'gz', isReplacement)
        : isJsonl ? await extractJsonl(file, field, sourceId, lower.endsWith('.gz'), isReplacement)
        : extractTextFile(file, field, sourceId, ext, isReplacement);
      if (isReplacement) {
        // Extraction succeeded → its fresh chunks are staged (not yet in the shared JSONL). Only NOW is it
        // safe to drop the previously-valid chunks and fold in the new ones. removeSourceChunks renames its
        // rewrite atomically, so a failure here leaves the old chunks intact and the staged new ones unmerged;
        // the receipt stays stale → the source is retried next run. No window where the data is simply gone.
        await removeSourceChunks(field, sourceId);
        commitStagedSource(field, sourceId);
      }
      chunks += n;
      mkdirSync(RECEIPTS, { recursive: true });
      writeFileSync(rp, JSON.stringify({ key: receiptKey(file), path: file, chunks: n, at: 'extracted' }));
    } catch (e) { console.log(`    ✗ ${path.relative(CORPUS, file)}: ${e.message}`); }
  }
  return { field, sources, chunks, skipped };
}

// ── main ────────────────────────────────────────────────────────────────────────
// makeSink is exported so the crash/resume invariant can be unit-proven (tests/knowledge-extract-resumable)
// without running a full extraction; the CLI below runs only when this file is the invoked entrypoint.
export { makeSink, mergeStagingIntoField, commitStagedSource, recoverPartialMerge, removeSourceChunks, receiptKey, sourceIdFor, extractDump, openDumpInput, resolveBzip2Decompressor };

async function cli() {
  if (!existsSync(CORPUS)) { console.log(`No corpus dir at ${CORPUS} — download first (solomon:bootstrap-corpus).`); process.exit(0); }
  if (!DRY) { mkdirSync(EXTRACTED, { recursive: true }); mkdirSync(RECEIPTS, { recursive: true }); }
  const fields = (ONLY_FIELD ? [ONLY_FIELD] : readdirSync(CORPUS, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name));
  console.log(`EXTRACT ${CORPUS} → ${EXTRACTED}  (${DRY ? 'DRY-RUN' : 'writing'})`);
  const results = [];
  for (const field of fields) { console.log(`  ▸ ${field}`); results.push(await extractField(field)); }
  const tot = results.reduce((a, r) => ({ sources: a.sources + r.sources, chunks: a.chunks + r.chunks, skipped: a.skipped + r.skipped }), { sources: 0, chunks: 0, skipped: 0 });
  console.log(`\nEXTRACT_DONE ${JSON.stringify({ fields: results.map((r) => `${r.field}:${r.chunks}c`), ...tot })}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await cli();
