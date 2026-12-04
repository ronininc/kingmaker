// SOLOMON KNOWLEDGE INDEX — turns the extracted per-field chunks (knowledge/extracted/<field>/extracted.jsonl)
// into a per-field SQLite FTS5 database (knowledge/index/<field>.db) that the retrieval lane queries with
// bm25 ranking. ONE database per field is the physical form of "Solomon reaching into multiple separated
// databases based on the question" — the governance-spine keyword router (contracts/knowledge-fields.json
// `triggers`) decides WHICH field DBs to open, so a query never scans the whole 24 GB library, only the
// routed shard(s). Nothing here reaches the network.
//
// Why an index and not the in-memory scan the corpus-first lane does today: `history` alone extracts to
// ~400k chunks / 1.4 GB of text; loading every field's chunks to indexOf-scan per query cannot survive an
// 8 GB machine. FTS5 answers a MATCH against an inverted index in milliseconds and returns only top-K.
//
// Idempotent / verify-once: a field is re-indexed only when its extracted.jsonl is newer than its .db
// (mtime), so re-runs after a partial extraction are cheap. Inserts are batched in transactions — without
// that, a per-row autocommit fsync would make a million-row field take hours.

import { DatabaseSync } from 'node:sqlite';
import { createReadStream, existsSync, mkdirSync, readdirSync, statSync, rmSync, renameSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import path from 'node:path';

const HOME = process.env.HOME ?? homedir();
const DATA = process.env.SOLOMON_DATA_DIR ?? path.join(HOME, '.solomon');
const EXTRACTED = process.env.SOLOMON_EXTRACTED_DIR ?? path.join(DATA, 'knowledge', 'extracted');
const INDEX = process.env.SOLOMON_INDEX_DIR ?? path.join(DATA, 'knowledge', 'index');

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const val = (f) => { const a = args.find((x) => x.startsWith(`${f}=`)); return a ? a.split('=')[1] : null; };
const ONLY_FIELD = val('--field');
const REBUILD = has('--rebuild');          // force re-index even if the .db looks current
// Honor the provisioner's dry switch (env) and the CLI flags, so a `provision --dry` never actually
// builds/replaces shards — it only reports what it would index.
const DRY = has('--dry-run') || has('--list') || process.env.SOLOMON_CORPUS_DRY === '1';
const BATCH = Number(val('--batch') ?? 5000);

// FTS5 schema: text + title are indexed (searchable); the rest ride along UNINDEXED so a hit can be
// rendered (sourceId/chunkNo for provenance, refs for the verify-once reference-checker). unicode61 +
// remove_diacritics folds accents so "Nahuatl"/"Náhuatl" and Greek/Latin forms match despite marks.
const SCHEMA = `CREATE VIRTUAL TABLE chunks USING fts5(
  text, title,
  sourceId UNINDEXED, chunkNo UNINDEXED, refs UNINDEXED,
  tokenize = 'unicode61 remove_diacritics 2'
);`;

// A shard that merely EXISTS with a fresh mtime is not proof of a usable index: an empty/corrupt shard, or
// one whose FTS `chunks` table never got built, opens to zero hits. This mirrors knowledge-provision.mjs's
// shardHasChunks so the indexer and the presence gate agree on "usable".
function shardUsable(db) {
  let conn = null;
  try {
    conn = new DatabaseSync(db, { readOnly: true });
    const row = conn.prepare('SELECT count(*) AS n FROM chunks').get();
    return Boolean(row && Number(row.n) > 0);
  } catch {
    return false; // unopenable / missing chunks table / corrupt → not usable
  } finally {
    if (conn) { try { conn.close(); } catch { /* already gone */ } }
  }
}

function needsReindex(field, jsonl, db) {
  if (REBUILD || !existsSync(db)) return true;
  // A shard newer than its jsonl is "up to date" ONLY if it is actually usable. An empty/corrupt/chunkless
  // shard (mtime newer, but zero indexed rows — exactly what knowledgeStatus() flags STALE via shardHasChunks)
  // must be rebuilt; the old mtime-only check reported it up-to-date, so every provisioning run skipped the
  // build and returned INCOMPLETE forever even though the extracted data was valid.
  if (!shardUsable(db)) return true;
  try { return statSync(jsonl).mtimeMs > statSync(db).mtimeMs; } catch { return true; }
}

async function indexField(field) {
  const jsonl = path.join(EXTRACTED, field, 'extracted.jsonl');
  if (!existsSync(jsonl)) return { field, rows: 0, skipped: 'no extracted.jsonl' };
  const db = path.join(INDEX, `${field}.db`);
  if (!needsReindex(field, jsonl, db)) return { field, rows: 0, skipped: 'up-to-date' };

  mkdirSync(INDEX, { recursive: true });
  // CRASH-SAFE BUILD: write into a .building shard and atomically rename it in only after it completes.
  // A disk-full or a kill mid-index (this bit us once — a 40k/115k-row truncated shard that opened fine and
  // whose mtime made verify-once treat it as "done") now leaves only the .building file; the live <field>.db
  // is either the previous complete shard or absent → the field re-indexes. `.db.building` is ignored by
  // availableFields (it matches only *.db exactly), so a stray build file never masquerades as a real shard.
  const tmp = db + '.building';
  for (const suffix of ['', '-wal', '-shm']) { try { rmSync(tmp + suffix); } catch { /* absent */ } }

  const conn = new DatabaseSync(tmp);
  conn.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  conn.exec(SCHEMA);
  const insert = conn.prepare('INSERT INTO chunks(text, title, sourceId, chunkNo, refs) VALUES (?, ?, ?, ?, ?)');

  let rows = 0, inTx = false;
  const begin = () => { if (!inTx) { conn.exec('BEGIN'); inTx = true; } };
  const commit = () => { if (inTx) { conn.exec('COMMIT'); inTx = false; } };

  const rl = createInterface({ input: createReadStream(jsonl), crlfDelay: Infinity });
  let lineNo = 0;
  for await (const line of rl) {
    lineNo++;
    if (!line.trim()) continue;   // blank lines / trailing newline are fine
    let e;
    try { e = JSON.parse(line); }
    catch (err) {
      // A truncated/malformed NON-EMPTY line is a BUILD FAILURE, not an ignorable record: silently
      // skipping it and then renaming the .building shard over the live one would produce a newer db
      // with a valid chunks table that verify-once and provisioning accept as complete — even though
      // knowledge was dropped. Abort the build for this field WITHOUT the atomic swap, so the previous
      // shard is retained (or none exists) and the field stays not-fresh (jsonl mtime > db mtime),
      // i.e. reported incomplete rather than silently-complete-with-holes.
      commit();
      conn.close();
      for (const suffix of ['', '-wal', '-shm']) { try { rmSync(tmp + suffix); } catch { /* absent */ } }
      throw new Error(`index build ABORTED for field "${field}": malformed JSON at ${jsonl}:${lineNo} — ${err.message}. Previous shard retained; field left not-fresh.`);
    }
    if (!e.text || e.text.length < 40) continue;
    begin();
    insert.run(e.text, e.title ?? '', e.sourceId ?? '', e.chunk ?? 0, JSON.stringify(e.refs ?? []));
    if (++rows % BATCH === 0) { commit(); }
  }
  commit();
  // optimize merges the FTS b-tree segments so first-query latency isn't paid on a fragmented index.
  try { conn.exec("INSERT INTO chunks(chunks) VALUES('optimize')"); } catch { /* optional */ }
  // Fold the WAL back into the main file so the shard is self-contained before the rename.
  try { conn.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* optional */ }
  conn.close();

  // Atomic swap: rename the finished build OVER the live shard in a single syscall (POSIX rename atomically
  // replaces the destination), so a crash never leaves the field with NO shard — the old buggy order deleted
  // the live .db first, so a stop between the unlink and the rename left the field unavailable (and the next
  // run then deleted the completed .building before rebuilding). The main .db is never removed before the
  // rename; only the now-stale sidecars of the replaced shard are dropped, AFTER the swap, so a fresh open of
  // the new shard can't replay the previous shard's WAL onto it.
  renameSync(tmp, db);
  for (const suffix of ['-wal', '-shm']) { try { rmSync(db + suffix); } catch { /* absent */ } }
  for (const suffix of ['-wal', '-shm']) { try { rmSync(tmp + suffix); } catch { /* absent */ } }
  return { field, rows, skipped: null };
}

// ── main ──────────────────────────────────────────────────────────────────────
if (!existsSync(EXTRACTED)) { console.log(`No extracted dir at ${EXTRACTED} — run solomon:extract-knowledge first.`); process.exit(0); }
if (!DRY) mkdirSync(INDEX, { recursive: true });
const fields = ONLY_FIELD ? [ONLY_FIELD]
  : readdirSync(EXTRACTED, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name);
console.log(`INDEX ${EXTRACTED} → ${INDEX}${DRY ? '  (DRY-RUN — no shards written)' : REBUILD ? '  (rebuild)' : ''}`);
const results = [];
for (const field of fields) {
  if (DRY) { console.log(`  ▸ ${field} … would index (dry-run)`); results.push({ field, rows: 0, skipped: 'dry-run' }); continue; }
  process.stdout.write(`  ▸ ${field} … `);
  const r = await indexField(field);
  console.log(r.skipped ? `skipped (${r.skipped})` : `${r.rows} rows indexed`);
  results.push(r);
}
console.log(`\nINDEX_DONE ${JSON.stringify({ fields: results.map((r) => `${r.field}:${r.rows}`), total: results.reduce((a, r) => a + r.rows, 0) })}`);
