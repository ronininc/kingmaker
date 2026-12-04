// Honest proof-wrapper runner — the single place a `solomon:*-flagship-functional`
// wrapper turns a suite's real outcome into its own exit code.
//
// The defect this exists to kill: a wrapper written as
//   const r = spawnSync(<npm>, ['run', 'test:x'], { stdio: 'inherit' });
//   process.exit(r.status || 0);
// reports PASS for a suite that never ran. `spawnSync` sets `status` to null when
// the child is terminated by a signal (SIGKILL under an OOM, SIGTERM from a CI
// timeout) or when the spawn itself fails — and `r.status || 0` coerces that null
// to 0. A suite killed before it could run a single assertion then exits 0, and the
// flagship gate/closure proof (which key off exit status) record it as PASS.
//
// Every non-clean outcome here exits non-zero and names which one it was. This is
// the same hardening the codegen wrapper carries inline; sharing it keeps the other
// functional wrappers from silently drifting back to the `|| 0` shape.

import { spawnNpmSync } from './npm-command.mjs';

/**
 * Run `npm run <npmScript>` as a child and inherit its result honestly.
 * Exits the current process: 0 only on a clean child exit 0, non-zero otherwise.
 *
 * @param {string} proofId  Machine-readable proof id used in PASS/FAIL lines.
 * @param {string} npmScript  The package.json script to run, e.g. 'test:voice-flagship-functional'.
 */
export function runProofSuite(proofId, npmScript) {
  // npm is npm.cmd on Windows; spawnNpmSync runs npm-cli.js with this node (no shell).
  const r = spawnNpmSync(['run', npmScript], { stdio: 'inherit' });
  if (r.error) {
    console.error(`${proofId} FAIL: could not spawn the suite: ${r.error.message}`);
    process.exit(1);
  }
  if (r.signal) {
    console.error(`${proofId} FAIL: suite terminated by signal ${r.signal}; no result was produced`);
    process.exit(1);
  }
  if (typeof r.status !== 'number') {
    console.error(`${proofId} FAIL: suite produced no exit status`);
    process.exit(1);
  }
  if (r.status !== 0) {
    console.error(`${proofId} FAIL: suite exited ${r.status}`);
    process.exit(r.status);
  }
  console.log(`${proofId} PASS`);
}
