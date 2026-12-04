#!/usr/bin/env tsx
// COMPLETION-READINESS — the two keystones are HONEST, fail-closed gates.
//
// Keystone A (self-extend): ready only with a COMPETENT model AND a change that passes the repo's own
// tests. Keystone B (voice): mature only with enough real completed turns at a low failure rate.
// Neither ever reports "done" without the real proof, and standalone-complete requires both.

import assert from 'node:assert/strict';
import {
  classifyCodingModelCompetence,
  assessSelfExtendReadiness,
  assessVoiceMaturity,
  assessStandaloneCompletion,
} from '../../server/src/runtime/completion-readiness.js';

let passed = 0;
function check(label: string, cond: boolean): void { assert.ok(cond, `FAIL ${label}`); console.log(`PASS ${label}`); passed += 1; }

function main(): void {
  // ── Model competence classification (conservative, never over-claims). ──
  check('CR-01 no model -> NONE', classifyCodingModelCompetence('') === 'NONE' && classifyCodingModelCompetence(null) === 'NONE');
  check('CR-02 a 3B coder is STRUCTURE_ONLY', classifyCodingModelCompetence('qwen2.5-coder:3b') === 'STRUCTURE_ONLY');
  check('CR-03 a 7B code model is COMPETENT', classifyCodingModelCompetence('qwen2.5-coder:7b') === 'COMPETENT' && classifyCodingModelCompetence('granite-code:8b') === 'COMPETENT');
  check('CR-04 a 13B general model is COMPETENT; an 8B GENERAL model is not', classifyCodingModelCompetence('codellama:13b') === 'COMPETENT' && classifyCodingModelCompetence('llama3:8b') === 'STRUCTURE_ONLY');

  // ── Keystone A: fail-closed until competent model + passing repo tests. ──
  check('CR-05 a 3B model is NOT self-extend ready', assessSelfExtendReadiness({ modelName: 'qwen2.5-coder:3b', changeProduced: true, repoTestsPassed: true }).ready === false);
  check('CR-06 competent model but repo tests fail -> NOT ready', assessSelfExtendReadiness({ modelName: 'qwen2.5-coder:7b', changeProduced: true, repoTestsPassed: false }).ready === false);
  check('CR-07 competent model but no change -> NOT ready', assessSelfExtendReadiness({ modelName: 'qwen2.5-coder:7b', changeProduced: false, repoTestsPassed: true }).ready === false);
  check('CR-08 competent model + change + repo tests pass -> READY', assessSelfExtendReadiness({ modelName: 'qwen2.5-coder:7b', changeProduced: true, repoTestsPassed: true }).ready === true);

  // ── Keystone B: fail-closed until real live turns. ──
  check('CR-09 zero live turns -> NOT mature', assessVoiceMaturity({ liveCompletedTurns: 0, liveFailedTurns: 0 }).mature === false);
  check('CR-10 too few live turns -> NOT mature', assessVoiceMaturity({ liveCompletedTurns: 5, liveFailedTurns: 0 }).mature === false);
  check('CR-11 enough completed but high failure rate -> NOT mature', assessVoiceMaturity({ liveCompletedTurns: 30, liveFailedTurns: 20 }).mature === false);
  check('CR-12 enough completed at low failure rate -> MATURE', assessVoiceMaturity({ liveCompletedTurns: 30, liveFailedTurns: 1 }).mature === true);

  // ── Standalone-complete requires BOTH keystones. ──
  const notDone = assessStandaloneCompletion({ selfExtend: { modelName: 'qwen2.5-coder:3b', changeProduced: true, repoTestsPassed: true }, voice: { liveCompletedTurns: 0, liveFailedTurns: 0 } });
  check('CR-13 with neither keystone proven, standalone is NOT ready and names both gaps', notDone.standaloneReady === false && /self-extend/.test(notDone.reason) && /voice/.test(notDone.reason));
  const done = assessStandaloneCompletion({ selfExtend: { modelName: 'qwen2.5-coder:7b', changeProduced: true, repoTestsPassed: true }, voice: { liveCompletedTurns: 30, liveFailedTurns: 1 } });
  check('CR-14 with BOTH keystones proven, standalone IS ready and clears the Kingmaker gate', done.standaloneReady === true && /Kingmaker/.test(done.reason));

  console.log(`\ncompletion-readiness ${passed}/14`);
  if (passed !== 14) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== COMPLETION-READINESS: PASS ===');
}

main();
