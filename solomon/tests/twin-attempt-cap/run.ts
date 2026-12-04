#!/usr/bin/env tsx
// TWIN-ATTEMPT-CAP — the host-side attempted[] log is bounded, independent of the WASM heap
// limit. A fast console.log loop inside the guest would otherwise grow this Node-side array
// until the wall-clock deadline (OOM/DoS). We assert the returned array stays at or below
// TWIN_MAX_ATTEMPTS + 1 (the trailing overflow marker), still carries real recorded ops, and
// reports the number of suppressed attempts.
import assert from 'node:assert/strict';

let passed = 0;
function check(label: string, cond: boolean): void {
  assert.ok(cond, `FAIL ${label}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

async function main(): Promise<void> {
  const { runInTwin, TWIN_MAX_ATTEMPTS } = await import('../../server/src/runtime/twin-execution-sandbox.js');

  process.env.SOLOMON_TWIN_EXEC_ENABLED = '1';

  // Record FAR more than the cap: each console.log is one recorded attempt.
  const flood = await runInTwin('for (var i = 0; i < 200000; i++) { console.log(i); } "done"', 4000);

  // 1. The array is BOUNDED — cap plus at most one trailing overflow marker.
  check('CAP-01 attempted[] is bounded to TWIN_MAX_ATTEMPTS (+1 overflow marker)',
    flood.attempted.length <= TWIN_MAX_ATTEMPTS + 1);

  // 2. It is actually near the cap (proving the flood ran, not that it errored out empty).
  check('CAP-02 attempted[] reached the cap under a flood', flood.attempted.length >= TWIN_MAX_ATTEMPTS);

  // 3. The trailing element is the overflow marker reporting a positive suppressed count.
  const last = flood.attempted[flood.attempted.length - 1] || '';
  const m = /^\(\+(\d+) more suppressed\)$/.exec(last);
  check('CAP-03 a trailing "(+N more suppressed)" marker reports the overflow', !!m && Number(m![1]) > 0);

  // 4. Real recorded ops survive (the shape is still string[] of the observed attempts).
  check('CAP-04 real recorded console attempts are retained', flood.attempted.some((a) => a.startsWith('console:')));

  // 5. A SMALL run adds NO marker (cap only engages past the limit).
  const small = await runInTwin('console.log("a"); console.log("b"); "ok"', 2000);
  check('CAP-05 no overflow marker when under the cap',
    !small.attempted.some((a) => /more suppressed\)$/.test(a)) && small.attempted.length === 2);

  console.log(`\ntwin-attempt-cap ${passed}/5`);
  if (passed !== 5) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== TWIN-ATTEMPT-CAP: PASS ===');
}

main().catch((e) => { console.error(e); process.exit(1); });
