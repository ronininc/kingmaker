#!/usr/bin/env node
// F20 proof: the declared-proof-matrix classifier must never hide a genuine failure
// behind a DEFERRED marker — and, as importantly, must never invent a failure out of an
// unrelated substring in real proof output. Exercises classifyDeclaredProofResult
// (exported from scripts/solomon-declared-proof-matrix.mjs) against the shapes of real
// proof output that previously confused the old broad-DEFERRED / narrow-FAIL regex
// pair, plus a real false positive this classifier itself produced during verification
// (see DPMC-10):
//   - a real assertion failure that happens to print an unrelated "SKIPPED" note,
//   - an exit-2 self-skip run that ALSO declares a real failure (the failure must win),
//   - an honest whole-suite prerequisite skip (the ONLY case that should ever
//     legitimately produce DEFERRED),
//   - a timeout,
//   - mixed PASS/SKIP/FAIL sub-checks reported under the exit-2 self-skip code,
//   - a clean exit-0 run that merely discloses a sub-check skip in passing,
//   - a benign "status" enum value that legitimately contains the substring "FAIL"
//     (e.g. GOVERNED_VIA_WITH_FAIL_CLOSED, READ_FAILED) and must never be mistaken for
//     a run failure.
import assert from 'node:assert/strict';
import { classifyDeclaredProofResult } from '../../scripts/solomon-declared-proof-matrix.mjs';

/** @type {{ test: string, pass: boolean, detail: string }[]} */
const results = [];
const check = (t, p, d = '') => { results.push({ test: t, pass: p, detail: d }); console.log(`  ${p ? 'PASS' : 'FAIL'} ${t}${d ? ': ' + d : ''}`); };

// DPMC-01: deferred text then a real assertion failure, exit 1 — this is F20 itself.
// A "SKIPPED (unverified ...)" note printed earlier in the run must NOT rescue a
// genuine nonzero-exit crash into DEFERRED. Any nonzero exit other than the reserved
// self-skip code 2 is FAIL by default, with no text-based reprieve.
{
  const combined = [
    'Running provider capability probe...',
    '3 SKIPPED (unverified provider tokens) — not counted as a pass',
    'AssertionError [ERR_ASSERTION]: expected 5 to strictly equal 3',
    '    at Object.<anonymous> (/repo/tests/some-suite/run.ts:42:10)',
  ].join('\n');
  const status = classifyDeclaredProofResult({ code: 1, timedOut: false, combined });
  check('DPMC-01 deferred text + assertion exit 1 -> FAIL (the F20 bug)', status === 'FAIL', status);
}

// DPMC-02: exit 2 (the reserved self-skip code) with BOTH a deferred marker AND an
// explicit "FAIL:" marker in the same run. The failure signal must win — a deferred
// sub-check must never override another failure in the same run.
{
  const combined = [
    'DEFERRED',
    'FAIL: expected checksum mismatch on artifact bundle',
  ].join('\n');
  const status = classifyDeclaredProofResult({ code: 2, timedOut: false, combined });
  check('DPMC-02 exit 2 with deferred text + "FAIL:" -> FAIL (failure signal wins)', status === 'FAIL', status);
}

// DPMC-03: a pure whole-suite prerequisite skip — exit 2, nothing ran, honestly
// disclosed. This is the ONLY shape that should ever produce DEFERRED.
{
  const combined = 'SKIP video-quality-verifier: ffmpeg not found; install ffmpeg or set SOLOMON_FFMPEG_BIN to run this proof.';
  const status = classifyDeclaredProofResult({ code: 2, timedOut: false, combined });
  check('DPMC-03 pure exit-2 whole-suite skip -> DEFERRED', status === 'DEFERRED', status);
}

// DPMC-04: a timeout is always FAIL, independent of anything printed.
{
  const combined = 'still running...\nDEFERRED\nSKIPPED (unverified)';
  const status = classifyDeclaredProofResult({ code: null, timedOut: true, combined });
  check('DPMC-04 timeout -> FAIL', status === 'FAIL', status);
}

// DPMC-05: mixed sub-check results (PASS, SKIP, and FAIL), reported under the exit-2
// self-skip code — a deferred sub-check must never override another failure in the
// same run, even when the run also carries the reserved self-skip exit code.
{
  const combined = [
    '[checkpoint] PASS server TypeScript build',
    '[checkpoint] SKIP optional media probe: host/env prerequisite absent (exit 2 = SKIP)',
    '[checkpoint] FAIL release dependency ownership: exit=1 marker=false',
  ].join('\n');
  const status = classifyDeclaredProofResult({ code: 2, timedOut: false, combined });
  check('DPMC-05 mixed PASS/SKIP/FAIL at exit 2 -> FAIL', status === 'FAIL', status);
}

// DPMC-06: exit 0 with a disclosed sub-check skip in passing (e.g. an optional media
// probe tool absent, so the suite exercised its documented fallback path and still
// genuinely passed). Only a pure whole-suite skip (exit 2) may ever produce DEFERRED
// — a clean exit 0 must never be downgraded by an incidental "SKIPPED" mention.
{
  const combined = 'media evidence ingestion: truthful no-tool fallback passed (ffprobe not installed, SKIPPED optional probe stage)';
  const status = classifyDeclaredProofResult({ code: 0, timedOut: false, combined });
  check('DPMC-06 exit 0 + disclosed sub-check skip -> PASS, not DEFERRED', status === 'PASS', status);
}

// DPMC-07: an exact structured failure status ("status":"FAIL") at exit 2 is still
// caught, even with no other textual failure marker present.
{
  const combined = JSON.stringify({ status: 'FAIL', checks: [] });
  const status = classifyDeclaredProofResult({ code: 2, timedOut: false, combined });
  check('DPMC-07 exact structured "status":"FAIL" at exit 2 -> FAIL', status === 'FAIL', status);
}

// DPMC-08: exit 2 with no skip evidence at all (e.g. an unrelated tool's own exit
// code 2, not the repo's reserved self-skip signal) must not be given a free pass.
{
  const combined = 'npm ERR! missing script: some-script';
  const status = classifyDeclaredProofResult({ code: 2, timedOut: false, combined });
  check('DPMC-08 exit 2 with no machine-readable skip evidence -> FAIL', status === 'FAIL', status);
}

// DPMC-09: a genuine whole-suite skip declared through a structured JSON status
// (the completion-sprint-checkpoint convention) rather than plain SKIP text.
{
  const combined = JSON.stringify({
    status: 'COMPLETION_SPRINT_CHECKPOINT_DEFERRED',
    checksPassed: 40,
    checksSkipped: 2,
    disclosure: 'One or more sub-checks honestly self-skipped because a host/env prerequisite was absent.',
  }, null, 2);
  const status = classifyDeclaredProofResult({ code: 2, timedOut: false, combined });
  check('DPMC-09 structured DEFERRED status at exit 2 -> DEFERRED', status === 'DEFERRED', status);
}

// DPMC-10: regression test for a real false positive this classifier produced during
// its own verification run. server/src's storage-scan and outcomes proofs report
// per-item "status" enum values that legitimately CONTAIN the substring "FAIL"
// (GOVERNED_VIA_WITH_FAIL_CLOSED describes a governed mutation correctly failing
// closed — a PASS property; READ_FAILED labels one session's read outcome, not the
// suite's verdict) without the suite itself failing. A substring match on the JSON
// "status" key — this codebase uses "status" pervasively as a generic field name, not
// only for the suite's own verdict — must never be confused with an authoritative
// failure declaration. Exit 0 must stay PASS regardless.
{
  const combined = JSON.stringify({
    status: 'GOVERNANCE_STORAGE_PASS',
    mutations: [{ line: 137, verb: 'INSERT', status: 'GOVERNED_VIA_WITH_FAIL_CLOSED' }],
    sessions: [{ provider: 'clover', status: 'READ_FAILED' }],
  });
  const status = classifyDeclaredProofResult({ code: 0, timedOut: false, combined });
  check('DPMC-10 benign nested "FAIL"-containing status enum at exit 0 -> PASS (not a false failure)', status === 'PASS', status);
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
assert.equal(failed.length, 0, `declared-proof-matrix-classifier checks failed: ${failed.map((r) => r.test).join('; ')}`);
console.log('DECLARED_PROOF_MATRIX_CLASSIFIER_PASS\n');
