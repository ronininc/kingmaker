// AGGREGATE GATE COVERAGE — the meta-gate.
//
// `npm run test:all` runs only the suites hand-listed in tests/run-all.ts. The repo has far
// more `tests/<dir>/run.{ts,mjs}` runners than that list references, so a green test:all is NOT
// proof a given node is guarded, and — worse — a NEW suite added tomorrow is invisible to the
// gate until someone remembers to append it. This meta-test closes that hole: it enumerates
// every runner on disk, computes which are wired into run-all.ts, and FAILS if any runner is
// neither wired NOR in the committed known-dark allowlist. A brand-new suite therefore forces a
// deliberate choice — wire it into the gate, or record it in known-dark.txt with intent — and can
// never silently stay dark. (It does NOT try to force all 344 historically-dark suites into the
// gate in one step; it locks the CURRENT dark set as a baseline and prevents it from growing.)

import { readdirSync, existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const TESTS_DIR = fileURLToPath(new URL('../', import.meta.url)); // .../tests/
const RUN_ALL = join(TESTS_DIR, 'run-all.ts');
const KNOWN_DARK = fileURLToPath(new URL('./known-dark.txt', import.meta.url));

// 1) Every runner on disk: tests/<dir>/run.ts | run.mjs
const onDisk = readdirSync(TESTS_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .filter((name) => existsSync(join(TESTS_DIR, name, 'run.ts')) || existsSync(join(TESTS_DIR, name, 'run.mjs')))
  .sort();
const onDiskSet = new Set(onDisk);

// 2) Which are wired into run-all.ts (parse the ../tests/<dir>/run.* references).
const runAllSrc = readFileSync(RUN_ALL, 'utf8');
const wired = new Set([...runAllSrc.matchAll(/\.\.\/tests\/([^/'"`]+)\/run\.(?:ts|mjs)/g)].map((m) => m[1]));

// 3) The committed allowlist of intentionally-dark suites (the current baseline).
const knownDark = new Set(
  readFileSync(KNOWN_DARK, 'utf8').split('\n').map((line) => line.trim()).filter(Boolean),
);

// 4) Dark = on disk but not wired. New-dark = dark and not allowlisted → the failure condition.
const dark = onDisk.filter((name) => !wired.has(name));
const newDark = dark.filter((name) => !knownDark.has(name));
// Non-failing hygiene: allowlist entries that are now wired or no longer exist should be pruned.
const staleAllowlist = [...knownDark].filter((name) => wired.has(name) || !onDiskSet.has(name)).sort();

console.log('\n============================================================');
console.log('  AGGREGATE GATE COVERAGE (meta-gate)');
console.log('============================================================');
console.log(`  runners on disk : ${onDisk.length}`);
console.log(`  wired into gate : ${wired.size}`);
console.log(`  dark (unwired)  : ${dark.length}  (allowlisted baseline: ${knownDark.size})`);

let failed = false;
if (newDark.length > 0) {
  failed = true;
  console.log(`\n  FAIL: ${newDark.length} NEW dark suite(s) — neither wired into tests/run-all.ts nor in known-dark.txt:`);
  for (const name of newDark) {
    console.log(`    - ${name}   → add it to tests/run-all.ts, or to tests/aggregate-gate-coverage/known-dark.txt (with intent)`);
  }
} else {
  console.log('\n  PASS: no NEW silent dark suites — every runner on disk is gated or explicitly allowlisted.');
}

if (staleAllowlist.length > 0) {
  console.log(`\n  NOTE (non-failing): ${staleAllowlist.length} known-dark entr${staleAllowlist.length === 1 ? 'y is' : 'ies are'} now wired or removed — prune from known-dark.txt:`);
  for (const name of staleAllowlist.slice(0, 25)) console.log(`    - ${name}`);
}

console.log(`\n=== AGGREGATE GATE COVERAGE: ${failed ? 'FAIL' : 'PASS'} (${wired.size}/${onDisk.length} runners gated) ===`);
process.exit(failed ? 1 : 0);
