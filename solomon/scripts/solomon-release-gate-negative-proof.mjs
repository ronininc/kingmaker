import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { assertInsideWorkspace, root, writeJsonProof } from './solomon-packaged-runtime-utils.mjs';

const uiProofPath = path.join(root, '.test-runtime', 'proofs', 'ui-visual-qa-report.json');
const backupPath = `${uiProofPath}.negative-proof.bak`;
const releaseName = `NEGATIVE_GATE_PROOF_${new Date().toISOString().replace(/[:.]/g, '-')}`;
const releasePath = path.resolve('C:/Users/robbi/Desktop/SOLOMON_RELEASES', releaseName);
const stagingPath = path.join(root, '.test-runtime', 'promotion-staging', releaseName);

function restoreProof() {
  if (fs.existsSync(backupPath)) {
    if (fs.existsSync(uiProofPath)) fs.rmSync(uiProofPath, { force: true });
    fs.renameSync(backupPath, uiProofPath);
  }
}

assertInsideWorkspace(uiProofPath);
assertInsideWorkspace(backupPath);
assertInsideWorkspace(stagingPath);

// Host/env-bound prerequisite: this NEGATIVE proof verifies that release promotion
// fails closed when the UI visual-QA proof is (temporarily) removed. It can only do so
// when that proof — ui-visual-qa-report.json, produced by the deferred, supervised
// Electron visual-QA run — actually exists to remove. When it is absent the negative
// test did NOT run — honestly self-skip (exit 2 = SKIP, see tests/run-all-status.ts) so
// the matrix reports DEFERRED rather than a fake PASS or an inflated FAIL. When the UI
// QA proof exists the full negative test below runs and must genuinely pass.
if (!fs.existsSync(uiProofPath)) {
  console.log(`SKIP release-gate-negative-proof: UI visual-QA proof absent (${uiProofPath}); run the supervised solomon:ui-visual-qa proof first, then re-run this negative proof.`);
  process.exit(2);
}

let renamed = false;
let result = null;
try {
  if (!fs.existsSync(uiProofPath)) {
    throw new Error(`UI visual QA proof is missing before negative test: ${uiProofPath}`);
  }
  if (fs.existsSync(backupPath)) {
    throw new Error(`Refusing to overwrite existing backup: ${backupPath}`);
  }
  fs.renameSync(uiProofPath, backupPath);
  renamed = true;

  result = spawnSync('node', [
    'scripts/solomon-promote-release.mjs',
    '--execute',
    `--release-name=${releaseName}`,
  ], {
    cwd: root,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    timeout: 180000,
  });
} finally {
  if (renamed) restoreProof();
}

const output = `${result?.stdout ?? ''}\n${result?.stderr ?? ''}`;
const blockedByMissingProof = /UI_VISUAL_QA_UNPROVEN|RELEASE_GATE_HOLD|BLOCKED: release promotion not executed/i.test(output);
const releaseCreated = fs.existsSync(releasePath);
const stagingCreated = fs.existsSync(stagingPath);
const passed = Boolean(result && result.status !== 0 && blockedByMissingProof && !releaseCreated);
const report = {
  status: passed ? 'RELEASE_GATE_NEGATIVE_PROOF_PASS' : 'RELEASE_GATE_NEGATIVE_PROOF_FAILED',
  startedAt: new Date().toISOString(),
  completedAt: new Date().toISOString(),
  simulatedMissingProof: uiProofPath,
  releaseName,
  releasePath,
  stagingPath,
  promoteExitStatus: result?.status ?? null,
  blockedByMissingProof,
  releaseCreated,
  stagingCreated,
  stdout: result?.stdout ?? '',
  stderr: result?.stderr ?? '',
  blocker: passed ? null : 'promotion did not fail closed on missing UI QA proof or created release output',
};

writeJsonProof(path.join('.test-runtime', 'proofs', 'release-gate-negative-proof.json'), report);

if (!passed) {
  console.log(`RELEASE_GATE_NEGATIVE_PROOF_FAILED: ${report.blocker}`);
  process.exitCode = 1;
} else {
  console.log(`RELEASE_GATE_NEGATIVE_PROOF_PASS: no release folder created; blocked ${releaseName}`);
}
