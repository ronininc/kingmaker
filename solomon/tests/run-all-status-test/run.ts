#!/usr/bin/env tsx
// Proof that run-all classifies exit codes correctly and never counts a SKIP as a
// pass or claims "all passed" when something was skipped.
import assert from 'node:assert/strict';
import { classifySuiteExit, tallySuiteStatuses } from '../run-all-status.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (t: string, p: boolean, d = '') => { results.push({ test: t, pass: p, detail: d }); console.log(`  ${p ? 'PASS' : 'FAIL'} ${t}${d ? ': ' + d : ''}`); };

check('RAS-01 exit 0 -> PASS', classifySuiteExit(0) === 'PASS');
check('RAS-02 exit 2 -> SKIP', classifySuiteExit(2) === 'SKIP');
check('RAS-03 exit 1 -> FAIL', classifySuiteExit(1) === 'FAIL');
check('RAS-04 spawn failure (null) -> FAIL', classifySuiteExit(null) === 'FAIL');
check('RAS-05 any other nonzero -> FAIL', classifySuiteExit(137) === 'FAIL');

const withFail = tallySuiteStatuses(['PASS', 'PASS', 'SKIP', 'FAIL']);
check('RAS-06 a FAIL is not green; a SKIP is not counted as a pass',
  withFail.passed === 2 && withFail.skipped === 1 && withFail.failed === 1 && withFail.buildOk === false && withFail.allPassed === false, JSON.stringify(withFail));

const passSkip = tallySuiteStatuses(['PASS', 'PASS', 'SKIP']);
check('RAS-07 PASS+SKIP is build-ok but NEVER "all passed" (the bug this fixes)',
  passSkip.buildOk === true && passSkip.allPassed === false && passSkip.passed === 2 && passSkip.skipped === 1, JSON.stringify(passSkip));

const allPass = tallySuiteStatuses(['PASS', 'PASS']);
check('RAS-08 only a run with zero skips and zero fails is "all passed"',
  allPass.allPassed === true && allPass.buildOk === true, JSON.stringify(allPass));

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
assert.equal(failed.length, 0, `run-all-status checks failed: ${failed.map((r) => r.test).join('; ')}`);
console.log('RUN_ALL_STATUS_PASS\n');
