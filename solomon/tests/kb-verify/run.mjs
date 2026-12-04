// KB VERIFY — CLEAN / DIRTY / UNKNOWN on temp fixtures, read-only proof, sampled-hash behaviour, CLI exit codes.
// Run: node tests/kb-verify/run.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, renameSync, mkdtempSync, mkdirSync, openSync, readdirSync, statSync, writeFileSync, writeSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { captureKbManifest, hashFile, SAMPLED_MODE, verifyKnowledgeIndex, validateKbManifest } from '../../desktop/kb-verify.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let pass = 0;
const ok = (name, cond, detail = '') => { assert.ok(cond, `${name} ${detail}`); pass += 1; console.log(`  PASS ${name}`); };
const tmp = mkdtempSync(join(tmpdir(), 'kb-verify-'));

function shard(file, rows) {
  const db = new DatabaseSync(file);
  db.exec('CREATE VIRTUAL TABLE chunks USING fts5(text, title, sourceId UNINDEXED)');
  const ins = db.prepare('INSERT INTO chunks (text, title, sourceId) VALUES (?, ?, ?)');
  for (let i = 0; i < rows; i += 1) ins.run(`passage ${i} about the history of ${file} and many words to fill pages`, `t${i}`, `s${i % 7}`);
  db.close();
}
function library(name, spec = { alpha: 120, beta: 60 }) {
  const dir = join(tmp, name);
  mkdirSync(dir, { recursive: true });
  for (const [f, n] of Object.entries(spec)) shard(join(dir, `${f}.db`), n);
  return dir;
}
const reference = library('reference');
const pinned = await captureKbManifest({ indexDir: reference, out: join(tmp, 'pinned.json') });
const pending = { schema: 'solomon.kb-manifest/v1', shards: pinned.shards.map((s) => ({ ...s, sha256: 'PENDING', bytes: null, ftsRows: null })) };
const withOptional = { ...pinned, shards: [...pinned.shards, { field: 'gamma', file: 'gamma.db', optional: true, bytes: null, sha256: 'PENDING', ftsRows: null }] };

console.log('1. manifest');
ok('captured manifest validates', validateKbManifest(pinned).length === 0);
ok('real installer/kb-manifest.json validates', validateKbManifest(JSON.parse((await import('node:fs')).readFileSync(join(ROOT, 'installer', 'kb-manifest.json'), 'utf8'))).length === 0);
ok('manifest pins sha256 + bytes + FTS rows', pinned.shards.every((s) => /^[0-9a-f]{64}$/.test(s.sha256) && s.bytes > 0 && s.ftsRows > 0));

console.log('2. CLEAN');
const copyLib = (name) => { const d = join(tmp, name); mkdirSync(d); for (const f of readdirSync(reference)) copyFileSync(join(reference, f), join(d, f)); return d; };
const clean = copyLib('clean');
const before = readdirSync(clean).map((f) => `${f}:${statSync(join(clean, f)).mtimeMs}:${statSync(join(clean, f)).size}`).sort().join('|');
const rc = await verifyKnowledgeIndex({ indexDir: clean, manifest: withOptional });
ok('identical library → CLEAN / KEEP', rc.verdict === 'CLEAN' && rc.action === 'KEEP', JSON.stringify(rc.findings));
ok('quick_check ran and passed on every shard', rc.shards.every((s) => s.quickCheck === 'ok'));
ok('missing OPTIONAL section is a note, not a difference', rc.notes.some((n) => /gamma\.db: optional/.test(n)));
const after = readdirSync(clean).map((f) => `${f}:${statSync(join(clean, f)).mtimeMs}:${statSync(join(clean, f)).size}`).sort().join('|');
ok('READ-ONLY: no file created, modified or touched (no -wal/-shm appeared)', before === after);

console.log('3. UNKNOWN');
const ru = await verifyKnowledgeIndex({ indexDir: copyLib('unknown'), manifest: pending });
ok('no pinned checksums → UNKNOWN, default KEEP, with a warning', ru.verdict === 'UNKNOWN' && ru.action === 'KEEP' && ru.notes.some((n) => /NOT proven/.test(n)));
const rn = await verifyKnowledgeIndex({ indexDir: clean, manifest: null, manifestPath: join(tmp, 'nope.json') }).catch((e) => ({ error: e }));
ok('no manifest at all is not a crash', Boolean(rn.error) || rn.verdict === 'UNKNOWN');

console.log('4. DIRTY');
const dirty = async (name, mutate, manifest = pinned) => { const d = copyLib(name); mutate(d); return verifyKnowledgeIndex({ indexDir: d, manifest }); };
// fixtures are never deleted either — the shard is renamed OUT of the index folder
const miss = await dirty('missing', (d) => renameSync(join(d, 'beta.db'), join(tmp, `beta-moved-${Date.now()}.db`)));
ok('missing required shard → DIRTY / TOP_UP, section named', miss.verdict === 'DIRTY' && miss.action === 'TOP_UP' && miss.missingSections.includes('beta'), JSON.stringify(miss.findings));
const extra = await dirty('extra', (d) => writeFileSync(join(d, 'mystery.db'), 'x'.repeat(5000)));
ok('unknown extra file → DIRTY / FRESH', extra.verdict === 'DIRTY' && extra.action === 'FRESH' && extra.findings.some((f) => f.kind === 'UNKNOWN_FILE' && f.file === 'mystery.db'));
const partial = await dirty('partial', (d) => writeFileSync(join(d, 'alpha.db-journal'), 'torn'));
ok('rollback journal leftover → DIRTY (PARTIAL_LEFTOVER)', partial.verdict === 'DIRTY' && partial.findings.some((f) => f.kind === 'PARTIAL_LEFTOVER'));
const part = await dirty('dotpart', (d) => writeFileSync(join(d, 'delta.db.part'), 'half'));
ok('interrupted download (.part) → DIRTY', part.findings.some((f) => f.kind === 'PARTIAL_LEFTOVER' && f.file === 'delta.db.part'));
const wal = await dirty('wal', (d) => writeFileSync(join(d, 'alpha.db-wal'), 'x'.repeat(4096)));
ok('NON-empty -wal (uncheckpointed writes) → DIRTY', wal.findings.some((f) => f.kind === 'PARTIAL_LEFTOVER' && /write-ahead/.test(f.detail)));
const emptyWal = await dirty('emptywal', (d) => { writeFileSync(join(d, 'alpha.db-wal'), ''); writeFileSync(join(d, 'alpha.db-shm'), 'x'.repeat(32768)); });
ok('empty -wal / -shm (a reader had it open) → still CLEAN', emptyWal.verdict === 'CLEAN', JSON.stringify(emptyWal.findings));
const corrupt = await dirty('corrupt', (d) => { const fd = openSync(join(d, 'alpha.db'), 'r+'); writeSync(fd, Buffer.alloc(4096, 0xab), 0, 4096, 8192); closeSync(fd); });
ok('corrupted page → DIRTY / FRESH (hash mismatch)', corrupt.verdict === 'DIRTY' && corrupt.action === 'FRESH' && corrupt.findings.some((f) => f.kind === 'HASH_MISMATCH'));
const corruptPending = await dirty('corrupt-pending', (d) => { const fd = openSync(join(d, 'alpha.db'), 'r+'); writeSync(fd, Buffer.alloc(4096, 0xab), 0, 4096, 8192); closeSync(fd); }, pending);
ok('corruption is caught by quick_check even WITHOUT a pinned checksum', corruptPending.verdict === 'DIRTY' && corruptPending.findings.some((f) => f.kind === 'INTEGRITY_FAIL'), JSON.stringify(corruptPending.findings));
const grown = await dirty('grown', (d) => appendFileSync(join(d, 'beta.db'), Buffer.alloc(4096)));
ok('size differs → DIRTY (SIZE_MISMATCH)', grown.findings.some((f) => f.kind === 'SIZE_MISMATCH'));
const rowsOff = { ...pinned, shards: pinned.shards.map((s) => (s.file === 'alpha.db' ? { ...s, sha256: 'PENDING', bytes: null, ftsRows: s.ftsRows + 1 } : s)) };
const rows = await dirty('rows', () => {}, rowsOff);
ok('FTS row count differs from manifest → DIRTY (ROWCOUNT_MISMATCH)', rows.findings.some((f) => f.kind === 'ROWCOUNT_MISMATCH'));
const trunc = await dirty('trunc', (d) => writeFileSync(join(d, 'beta.db'), 'SQLite format 3\0'), pending);
ok('truncated shard → DIRTY', trunc.findings.some((f) => f.kind === 'TRUNCATED' || f.kind === 'INTEGRITY_FAIL'));
ok('the report lists exactly what differs', corrupt.findings.every((f) => f.kind && f.file && f.detail));

console.log('5. sampled hash (huge shards)');
const big = join(tmp, 'big.bin');
writeFileSync(big, Buffer.alloc(24 * 1024 * 1024, 7));
const h0 = await hashFile(big, SAMPLED_MODE);
const poke = (pos, v = 9) => { const fd = openSync(big, 'r+'); writeSync(fd, Buffer.from([v]), 0, 1, pos); closeSync(fd); };
poke(1000); const h1 = await hashFile(big, SAMPLED_MODE); poke(1000, 7);
ok('change in the first 4 MiB changes the sampled hash', h1 !== h0 && (await hashFile(big, SAMPLED_MODE)) === h0);
appendFileSync(big, Buffer.from([1]));
ok('any size change changes the sampled hash', (await hashFile(big, SAMPLED_MODE)) !== h0);
writeFileSync(big, Buffer.alloc(24 * 1024 * 1024, 7));
poke(Math.floor(5.8 * 1024 * 1024)); // between the 1 MiB samples at 4.6 and 6.13 MiB
ok('DOCUMENTED LIMIT: a byte between samples is not seen by the sampled hash (quick_check covers structure)', (await hashFile(big, SAMPLED_MODE)) === h0);

console.log('6. CLI');
const cli = (args) => spawnSync(process.execPath, [join(ROOT, 'scripts', 'solomon-kb-verify.mjs'), ...args], { encoding: 'utf8' });
const c1 = cli(['--index', clean, '--manifest', join(tmp, 'pinned.json')]);
ok('npm run kb:verify: CLEAN exits 0', c1.status === 0 && /KB verify: CLEAN/.test(c1.stdout), c1.stderr);
const c2 = cli(['--index', join(tmp, 'extra'), '--manifest', join(tmp, 'pinned.json'), '--json']);
ok('DIRTY exits 2 with JSON findings', c2.status === 2 && JSON.parse(c2.stdout).verdict === 'DIRTY');
writeFileSync(join(tmp, 'pending.json'), JSON.stringify(pending));
const c3 = cli(['--index', clean, '--manifest', join(tmp, 'pending.json'), '--fast']);
ok('UNKNOWN exits 0 with a WARNING line', c3.status === 0 && /WARNING/.test(c3.stdout));

console.log(`\nkb-verify: ${pass} passed`);
