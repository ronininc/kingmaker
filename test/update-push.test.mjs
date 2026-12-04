// W7 Gated Update Push — mechanism tests.
// The binding, gate order, digest, approval and ledger logic under test are
// the real mechanism, keyed off the REAL W6 family registry (initRegistry
// from w6-family-armor). The scanner and push runner are fixtures (see
// fixtures.mjs): no real Armor verdict and no real git push exist in a
// suite, by design — the production interfaces arrive by injection at
// assembly/install, or the paths halt/refuse.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { initRegistry } from '../../w6-family-armor/src/family-registry.mjs';
import { checkOwnerCopy } from '../src/owner-copy.mjs';
import { computeBundle } from '../src/bundle.mjs';
import { buildUpdateApproval, dropUpdateApproval, findUpdateApproval } from '../src/approval.mjs';
import { prepareUpdate, pushUpdate, updatePushStatus, verifyUpdateLedger } from '../src/update-push.mjs';
import {
  INSTALL_ID, OWNER_FINGERPRINT, OTHER_FINGERPRINT, FIXTURE_REMOTE,
  writeBinding, writeConfig, fixtureScanner, fixturePushRunner,
} from './fixtures.mjs';

function freshState() {
  return mkdtempSync(join(tmpdir(), 'w7-state-'));
}

function freshSource() {
  const dir = mkdtempSync(join(tmpdir(), 'w7-src-'));
  writeFileSync(join(dir, 'README.md'), '# kingmaker (fixture tree)\n');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'brain.mjs'), 'export const version = 1;\n');
  mkdirSync(join(dir, '.git'), { recursive: true });
  writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n'); // must be excluded from the bundle
  return dir;
}

function boundState() {
  const stateDir = freshState();
  const init = initRegistry(stateDir, { installationId: INSTALL_ID, signerFingerprint: OWNER_FINGERPRINT });
  assert.equal(init.ok, true);
  writeBinding(stateDir);
  return stateDir;
}

function cleanup(...dirs) {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}

// ---------- owner-copy binding ----------

test('binding: no registry -> NO-INSTALLATION-SIGNER', () => {
  const stateDir = freshState();
  assert.deepEqual(checkOwnerCopy(stateDir), { enabled: false, code: 'NO-INSTALLATION-SIGNER' });
  cleanup(stateDir);
});

test('binding: registry without grant import -> OWNER-COPY-NOT-BOUND', () => {
  const stateDir = freshState();
  initRegistry(stateDir, { installationId: INSTALL_ID, signerFingerprint: OWNER_FINGERPRINT });
  assert.deepEqual(checkOwnerCopy(stateDir), { enabled: false, code: 'OWNER-COPY-NOT-BOUND' });
  cleanup(stateDir);
});

test('binding: grant-bound copy is enabled, naming the pinned signer', () => {
  const stateDir = boundState();
  const check = checkOwnerCopy(stateDir);
  assert.equal(check.enabled, true);
  assert.equal(check.installationId, INSTALL_ID);
  assert.equal(check.signerFingerprint, OWNER_FINGERPRINT);
  cleanup(stateDir);
});

test('binding: another owner\u2019s grant -> OWNER-COPY-SIGNER-MISMATCH', () => {
  const stateDir = freshState();
  initRegistry(stateDir, { installationId: INSTALL_ID, signerFingerprint: OWNER_FINGERPRINT });
  writeBinding(stateDir, { signerFingerprint: OTHER_FINGERPRINT });
  assert.deepEqual(checkOwnerCopy(stateDir), { enabled: false, code: 'OWNER-COPY-SIGNER-MISMATCH' });
  cleanup(stateDir);
});

test('binding: grant for a different installation -> OWNER-COPY-INSTALLATION-MISMATCH', () => {
  const stateDir = freshState();
  initRegistry(stateDir, { installationId: INSTALL_ID, signerFingerprint: OWNER_FINGERPRINT });
  writeBinding(stateDir, { installationId: 'install-elsewhere-0002' });
  assert.deepEqual(checkOwnerCopy(stateDir), { enabled: false, code: 'OWNER-COPY-INSTALLATION-MISMATCH' });
  cleanup(stateDir);
});

test('binding: malformed or off-channel record -> OWNER-COPY-RECORD-INVALID', () => {
  const stateDir = boundState();
  writeBinding(stateDir, { boundVia: 'self-declared' });
  assert.deepEqual(checkOwnerCopy(stateDir), { enabled: false, code: 'OWNER-COPY-RECORD-INVALID' });
  cleanup(stateDir);
});

// ---------- bundle digest ----------

test('bundle: deterministic digest, .git excluded, manifest sorted', () => {
  const sourceDir = freshSource();
  const a = computeBundle(sourceDir);
  const b = computeBundle(sourceDir);
  assert.equal(a.digest, b.digest);
  assert.equal(a.manifest.fileCount, 2);
  assert.deepEqual(a.manifest.files.map((f) => f.path), ['README.md', 'src/brain.mjs']);
  cleanup(sourceDir);
});

test('bundle: digest changes when the bytes change', () => {
  const sourceDir = freshSource();
  const a = computeBundle(sourceDir);
  writeFileSync(join(sourceDir, 'src', 'brain.mjs'), 'export const version = 2;\n');
  const b = computeBundle(sourceDir);
  assert.notEqual(a.digest, b.digest);
  cleanup(sourceDir);
});

// ---------- the gated push ----------

test('push: foreign copy (no binding) is inert — refused before anything, runner untouched', async () => {
  const stateDir = freshState();
  initRegistry(stateDir, { installationId: INSTALL_ID, signerFingerprint: OWNER_FINGERPRINT });
  writeConfig(stateDir);
  const sourceDir = freshSource();
  const runner = fixturePushRunner();
  const res = await pushUpdate({ stateDir, sourceDir, scanner: fixtureScanner(), pushRunner: runner });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'OWNER-COPY-NOT-BOUND');
  assert.equal(runner.calls.length, 0);
  cleanup(stateDir, sourceDir);
});

test('push: bound copy without a configured remote -> UPDATE-REMOTE-NOT-CONFIGURED', async () => {
  const stateDir = boundState();
  const sourceDir = freshSource();
  const runner = fixturePushRunner();
  const res = await pushUpdate({ stateDir, sourceDir, scanner: fixtureScanner(), pushRunner: runner });
  assert.equal(res.code, 'UPDATE-REMOTE-NOT-CONFIGURED');
  assert.equal(runner.calls.length, 0);
  cleanup(stateDir, sourceDir);
});

test('push: no approval on file -> UPDATE-APPROVAL-MISSING', async () => {
  const stateDir = boundState();
  writeConfig(stateDir);
  const sourceDir = freshSource();
  const runner = fixturePushRunner();
  const res = await pushUpdate({ stateDir, sourceDir, scanner: fixtureScanner(), pushRunner: runner });
  assert.equal(res.code, 'UPDATE-APPROVAL-MISSING');
  assert.equal(runner.calls.length, 0);
  cleanup(stateDir, sourceDir);
});

test('push: approval for different bytes -> UPDATE-APPROVAL-DIGEST-MISMATCH', async () => {
  const stateDir = boundState();
  writeConfig(stateDir);
  const sourceDir = freshSource();
  dropUpdateApproval(stateDir, buildUpdateApproval({ digest: 'f'.repeat(64) }));
  const runner = fixturePushRunner();
  const res = await pushUpdate({ stateDir, sourceDir, scanner: fixtureScanner(), pushRunner: runner });
  assert.equal(res.code, 'UPDATE-APPROVAL-DIGEST-MISMATCH');
  assert.equal(runner.calls.length, 0);
  cleanup(stateDir, sourceDir);
});

test('push: approved but no scanner injected -> AWAITING-ARMOR-SCAN halt, approval NOT consumed', async () => {
  const stateDir = boundState();
  writeConfig(stateDir);
  const sourceDir = freshSource();
  const { digest } = prepareUpdate({ stateDir, sourceDir });
  dropUpdateApproval(stateDir, buildUpdateApproval({ digest }));
  const runner = fixturePushRunner();
  const res = await pushUpdate({ stateDir, sourceDir, pushRunner: runner });
  assert.equal(res.code, 'AWAITING-ARMOR-SCAN');
  assert.equal(res.halt, true);
  assert.equal(runner.calls.length, 0);
  assert.equal(findUpdateApproval(stateDir, digest).status, 'found');
  cleanup(stateDir, sourceDir);
});

test('push: armor scan red -> ARMOR-SCAN-NOT-GREEN, approval NOT consumed', async () => {
  const stateDir = boundState();
  writeConfig(stateDir);
  const sourceDir = freshSource();
  const { digest } = prepareUpdate({ stateDir, sourceDir });
  dropUpdateApproval(stateDir, buildUpdateApproval({ digest }));
  const runner = fixturePushRunner();
  const res = await pushUpdate({ stateDir, sourceDir, scanner: fixtureScanner('red'), pushRunner: runner });
  assert.equal(res.code, 'ARMOR-SCAN-NOT-GREEN');
  assert.equal(runner.calls.length, 0);
  assert.equal(findUpdateApproval(stateDir, digest).status, 'found');
  cleanup(stateDir, sourceDir);
});

test('push: happy path — gates pass, runner fires once on the exact digest, approval consumed, ledger verifies', async () => {
  const stateDir = boundState();
  writeConfig(stateDir);
  const sourceDir = freshSource();
  const { digest } = prepareUpdate({ stateDir, sourceDir });
  dropUpdateApproval(stateDir, buildUpdateApproval({ digest }));
  const scanner = fixtureScanner('green');
  const runner = fixturePushRunner();
  const res = await pushUpdate({ stateDir, sourceDir, scanner, pushRunner: runner });
  assert.equal(res.ok, true);
  assert.equal(res.digest, digest);
  assert.equal(runner.calls.length, 1);
  assert.equal(runner.calls[0].remote, FIXTURE_REMOTE);
  assert.equal(runner.calls[0].branch, 'main');
  assert.equal(runner.calls[0].digest, digest);
  assert.equal(scanner.calls.length, 1);
  assert.equal(scanner.calls[0].digest, digest);
  assert.equal(existsSync(res.receiptPath), true);
  assert.equal(findUpdateApproval(stateDir, digest).status, 'missing'); // consumed
  assert.equal(verifyUpdateLedger(stateDir).ok, true);
  // Single-use: a second push against the same bytes finds no approval.
  const again = await pushUpdate({ stateDir, sourceDir, scanner: fixtureScanner(), pushRunner: runner });
  assert.equal(again.code, 'UPDATE-APPROVAL-MISSING');
  assert.equal(runner.calls.length, 1);
  cleanup(stateDir, sourceDir);
});

test('push: runner failure -> PUSH-FAILED, approval NOT consumed', async () => {
  const stateDir = boundState();
  writeConfig(stateDir);
  const sourceDir = freshSource();
  const { digest } = prepareUpdate({ stateDir, sourceDir });
  dropUpdateApproval(stateDir, buildUpdateApproval({ digest }));
  const runner = fixturePushRunner({ ok: false, detail: 'fixture: remote refused' });
  const res = await pushUpdate({ stateDir, sourceDir, scanner: fixtureScanner(), pushRunner: runner });
  assert.equal(res.code, 'PUSH-FAILED');
  assert.equal(findUpdateApproval(stateDir, digest).status, 'found');
  cleanup(stateDir, sourceDir);
});

// ---------- status ----------

test('status: bound + configured copy reports the open gate; foreign copy reports its refusal code', () => {
  const stateDir = boundState();
  writeConfig(stateDir);
  const st = updatePushStatus({ stateDir });
  assert.equal(st.ok, true);
  assert.equal(st.ownerCopy.enabled, true);
  assert.equal(st.remote, FIXTURE_REMOTE);
  assert.equal(st.remoteConfigured, true);
  assert.deepEqual(st.pendingApprovals, []);

  const foreign = freshState();
  const st2 = updatePushStatus({ stateDir: foreign });
  assert.equal(st2.ownerCopy.enabled, false);
  assert.equal(st2.ownerCopy.code, 'NO-INSTALLATION-SIGNER');
  cleanup(stateDir, foreign);
});
