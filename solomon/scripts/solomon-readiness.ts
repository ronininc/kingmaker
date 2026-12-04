#!/usr/bin/env tsx
// SOLOMON STANDALONE READINESS — one command that evaluates BOTH keystones against REAL state, so
// the moment the operator (A) pulls a competent coder + passes the repo's tests and (B) records
// enough clean live voice turns, this reports "standalone ready" on its own. Honest + fail-closed.
//
//   Keystone A: SOLOMON_LOCAL_CODING_MODEL (e.g. qwen2.5-coder:7b) + SOLOMON_REPO_TESTS_PASSED=1
//   Keystone B: SOLOMON_VOICE_TURNS_PATH -> the desktop voice-turns.jsonl (real completed turns)
//
// Run: npm run solomon:readiness

import { readFileSync, existsSync } from 'node:fs';
import { assessStandaloneCompletion } from '../server/src/runtime/completion-readiness.js';
import { diffRepoEditSession } from '../server/src/runtime/repo-edit-runtime.js';
import { runRepoEditSessionTests } from '../server/src/runtime/repo-test-runner.js';

function tallyVoiceTurns(path: string): { completed: number; failed: number } {
  if (!path || !existsSync(path)) return { completed: 0, failed: 0 };
  let completed = 0;
  let failed = 0;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      const r = JSON.parse(t) as { outcome?: string };
      if (r.outcome === 'completed') completed += 1;
      else if (r.outcome === 'failed') failed += 1;
    } catch { /* skip a torn line */ }
  }
  return { completed, failed };
}

// Keystone A must rest on EXECUTED evidence, never a hand-set boolean. A bare
// SOLOMON_REPO_TESTS_PASSED=1 previously made BOTH repoTestsPassed and changeProduced
// true without ever producing a change or running a test — self-extension "proven"
// from an env var. Instead, when a repo edit session is named, run the target repo's
// OWN tests on its working copy and read both signals from that session receipt:
// changeProduced := the session has a real diff; repoTestsPassed := the tests ran and
// passed. With no session named, self-extension stays UNPROVEN (fail-closed).
function measureSelfExtend(): { changeProduced: boolean; repoTestsPassed: boolean; source: string } {
  const tenantId = String(process.env.SOLOMON_REPO_EDIT_TENANT ?? '').trim();
  const sessionId = String(process.env.SOLOMON_REPO_EDIT_SESSION_ID ?? '').trim();
  if (!tenantId || !sessionId) {
    return {
      changeProduced: false,
      repoTestsPassed: false,
      source: 'no repo edit session named — set SOLOMON_REPO_EDIT_TENANT + SOLOMON_REPO_EDIT_SESSION_ID so tests run on a real working copy; self-extension is UNPROVEN without measured evidence.',
    };
  }
  const diff = diffRepoEditSession(tenantId, sessionId);
  const changeProduced = diff.ok && diff.filesChanged.length > 0;
  const tests = runRepoEditSessionTests({ tenantId, sessionId, testCommand: process.env.SOLOMON_REPO_TEST_COMMAND || undefined });
  const repoTestsPassed = tests.ran && tests.passed;
  const testState = tests.ran ? (tests.passed ? 'passed' : 'failed') : 'did-not-run';
  return {
    changeProduced,
    repoTestsPassed,
    source: `session ${sessionId}: change=${changeProduced} (${diff.ok ? `${diff.filesChanged.length} file(s)` : diff.reason}); repo tests ${testState} — ${tests.reason}`,
  };
}

const model = process.env.SOLOMON_LOCAL_CODING_MODEL ?? '';
const selfExtend = measureSelfExtend();
const voice = tallyVoiceTurns(process.env.SOLOMON_VOICE_TURNS_PATH ?? '');

const report = assessStandaloneCompletion({
  selfExtend: { modelName: model, changeProduced: selfExtend.changeProduced, repoTestsPassed: selfExtend.repoTestsPassed },
  voice: { liveCompletedTurns: voice.completed, liveFailedTurns: voice.failed },
});

console.log('\n=== SOLOMON STANDALONE READINESS ===');
console.log(`Keystone A (self-extend): model="${model || '(none set)'}" -> ${report.keystoneA.competence} | ready=${report.keystoneA.ready}`);
console.log(`  ${report.keystoneA.reason}`);
console.log(`  evidence: ${selfExtend.source}`);
console.log(`Keystone B (voice): live completed=${voice.completed} failed=${voice.failed} | mature=${report.keystoneB.mature}`);
console.log(`  ${report.keystoneB.reason}`);
console.log(`\nStandalone ready: ${report.standaloneReady}`);
console.log(`  ${report.reason}`);
console.log('===================================\n');
process.exit(report.standaloneReady ? 0 : 1);
