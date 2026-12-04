// scripts/parity-binary-identify.mjs — QA harness for the Detect It Easy absorption
// (docs/absorption-die/05-sandbox-test-report.md). Runs the remake and the real DIE 3.21
// (diec, default signature scan, JSON mode) over the same corpus and prints the parity
// table. Not part of the shipped runtime; the oracle path comes from $DIE_ORACLE.
//
//   DIE_ORACLE=~/workspace/rea-eval/die-oracle/diec-run.sh node scripts/parity-binary-identify.mjs
//
// Timing honesty: DIE's number is whole-process wall time (median of 3 after a warm-up),
// which is how diec is actually invoked. The remake's number is read+identify inside this
// process (median of 5 after a warm-up) — the tool lives in-process in its host, so there
// is no per-call process to start; both numbers are labeled for what they are.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { identifyBinary } from '../lib/binary-identify.mjs';

const H = homedir();
const ORACLE = process.env.DIE_ORACLE ?? join(H, 'workspace/rea-eval/die-oracle/diec-run.sh');
const CORPUS = [
  ['ronin-launcher', join(H, 'workspace/rea-eval/corpus/native/ronin-launcher')],
  ['thermalmonitord', join(H, 'workspace/rea-eval/throttle-probe/corpus/thermalmonitord')],
  ['dasd', join(H, 'workspace/rea-eval/throttle-probe/corpus/dasd')],
  ['perfpowermetricd', join(H, 'workspace/rea-eval/throttle-probe/corpus/perfpowermetricd')],
  ['llio_amd64.dll', join(H, 'workspace/tools/ghidra_12.2_PUBLIC/GPL/DMG/data/os/win_x86_32/llio_amd64.dll')],
  ['elf-gcc-hello', new URL('../test/fixtures/absorption-die/elf-gcc-hello', import.meta.url).pathname],
  ['elf-upx-packed', new URL('../test/fixtures/absorption-die/elf-upx-packed', import.meta.url).pathname],
  ['plain.txt', new URL('../test/fixtures/absorption-die/plain.txt', import.meta.url).pathname],
  ['truncated-elf', new URL('../test/fixtures/absorption-die/truncated-elf', import.meta.url).pathname],
  ['empty.bin', new URL('../test/fixtures/absorption-die/empty.bin', import.meta.url).pathname],
];

const median = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
function dieRun(path) {
  execFileSync(ORACLE, ['-j', path], { stdio: 'pipe' }); // warm-up
  const times = [];
  let out = '';
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    out = execFileSync(ORACLE, ['-j', path], { stdio: 'pipe' }).toString();
    times.push(performance.now() - t0);
  }
  const parsed = JSON.parse(out);
  const det = parsed.detects?.[0] ?? {};
  return {
    filetype: det.filetype ?? null,
    detections: (det.values ?? []).map((v) => ({ type: v.type.toLowerCase(), name: v.name, version: v.version || null, string: v.string })),
    ms: Math.round(median(times) * 10) / 10,
  };
}
function remakeRun(path) {
  const bytes = readFileSync(path);
  identifyBinary(bytes); // warm-up
  const times = [];
  let rec = null;
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    rec = identifyBinary(readFileSync(path));
    times.push(performance.now() - t0);
  }
  return { rec, ms: Math.round(median(times) * 100) / 100 };
}

const rows = [];
for (const [name, path] of CORPUS) {
  const die = dieRun(path);
  const { rec, ms } = remakeRun(path);
  const diePairs = new Set(die.detections.map((d) => `${d.type}:${d.name}`));
  const myPairs = new Set(rec.detections.map((d) => `${d.type}:${d.name}`));
  const shared = [...diePairs].filter((p) => myPairs.has(p));
  const versionDiffs = [];
  for (const d of die.detections) {
    const mine = rec.detections.find((m) => m.type === d.type && m.name === d.name);
    if (mine && (mine.version ?? null) !== d.version) versionDiffs.push(`${d.type}:${d.name} DIE=${d.version} remake=${mine.version ?? '—'}`);
  }
  rows.push({
    file: name, dieFiletype: die.filetype, remakeFiletype: rec.format.name,
    formatAgree: die.filetype === rec.format.name,
    dieDetections: die.detections.map((d) => d.string),
    remakeDetections: rec.detections.map((d) => `${d.type}: ${d.name}${d.version ? `(${d.version})` : ''}`),
    sharedPairs: shared, dieOnly: [...diePairs].filter((p) => !myPairs.has(p)), remakeOnly: [...myPairs].filter((p) => !diePairs.has(p)),
    versionDiffs, dieMs: die.ms, remakeMs: ms,
  });
  console.log(`${name}: format ${rows.at(-1).formatAgree ? 'AGREE' : `DIFFER (${die.filetype} vs ${rec.format.name})`} | shared ${shared.length} | DIE-only [${rows.at(-1).dieOnly}] | remake-only [${rows.at(-1).remakeOnly}] | DIE ${die.ms} ms vs remake ${ms} ms`);
}
const outPath = new URL('../docs/absorption-die/parity-results.json', import.meta.url).pathname;
writeFileSync(outPath, `${JSON.stringify(rows, null, 2)}\n`);
console.log(`\nwrote ${outPath}`);
