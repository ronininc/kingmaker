#!/usr/bin/env tsx
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RuntimeUpdateManifest } from '../../contracts/types.js';
import { initDb } from '../../server/src/storage/db.js';
import {
  applyBundle,
  checkBundle,
  getUpdateStatus,
  initUpdateEngine,
  rollbackUpdate,
  stageBundle,
} from '../../server/src/runtime/update-engine.js';
import { generateRuntimeUpdateManifest, hashRuntimePayload } from '../../server/src/runtime/runtime-update-payload.js';
import { signRuntimeUpdateManifestFile } from '../../server/src/runtime/update-trust.js';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];
const MANIFEST_FILENAME = 'solomon-update-manifest.json';

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function manifestPathFor(payloadRoot: string): string {
  return join(payloadRoot, MANIFEST_FILENAME);
}

function readManifest(path: string): RuntimeUpdateManifest {
  return JSON.parse(readFileSync(path, 'utf8')) as RuntimeUpdateManifest;
}

function writeManifest(path: string, manifest: RuntimeUpdateManifest): void {
  writeFileSync(path, JSON.stringify(manifest, null, 2), 'utf8');
}

/** Unsigned manifest — the shape a bundle has before the release step signs it. */
function writeUnsignedManifest(payloadRoot: string): string {
  const path = manifestPathFor(payloadRoot);
  generateRuntimeUpdateManifest(payloadRoot, path);
  return path;
}

function writeSignedManifest(payloadRoot: string): string {
  const path = writeUnsignedManifest(payloadRoot);
  signRuntimeUpdateManifestFile(path);
  return path;
}

function submission(manifestPath: string, payloadPath: string): string {
  return JSON.stringify({ manifestPath, payloadPath });
}

function makePayload(root: string, marker: string): void {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'server'), { recursive: true });
  writeFileSync(join(root, 'runtime-manifest.json'), JSON.stringify({ buildId: marker, serverEntry: 'server/index.mjs' }, null, 2), 'utf8');
  writeFileSync(join(root, 'server', 'index.mjs'), `export const runtime = "${marker}";\n`, 'utf8');
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON UPDATE SYSTEM VALIDATION');
  console.log('============================================================\n');

  const testRoot = join(process.cwd(), '.test-runtime');
  const runtimeRoot = join(testRoot, 'update-runtime-current');
  const nextPayload = join(testRoot, 'update-runtime-next');
  const brokenPayload = join(testRoot, 'update-runtime-broken');
  const unsignedPayload = join(testRoot, 'update-runtime-unsigned');
  const tamperedPayload = join(testRoot, 'update-runtime-tampered');
  const compatPayload = join(testRoot, 'update-runtime-compat');
  const forgedPayload = join(testRoot, 'update-runtime-forged');
  const transplantPayload = join(testRoot, 'update-runtime-transplant');
  const restagePayload = join(testRoot, 'update-runtime-restage');

  makePayload(runtimeRoot, 'current');
  makePayload(nextPayload, 'next');
  makePayload(brokenPayload, 'broken');

  process.env.SOLOMON_UPDATE_PAYLOAD_ROOT = runtimeRoot;
  initDb();
  initUpdateEngine();

  const nextManifestPath = writeSignedManifest(nextPayload);
  const stagePayload = submission(nextManifestPath, nextPayload);

  const validCheck = checkBundle(stagePayload);
  check('UPD-01 valid signed runtime update payload verifies successfully', validCheck.valid === true, validCheck.reason);

  const staged = stageBundle(stagePayload);
  check('UPD-02 valid signed runtime update payload stages successfully', staged.checkResult.valid === true && staged.updateId.length > 0, `${staged.updateId} ${staged.checkResult.reason}`);

  const applied = applyBundle(staged.updateId, 'root-update-test');
  check('UPD-03 valid signed runtime update payload applies successfully', applied.success, applied.reason);
  check('UPD-04 applied payload replaced the current runtime files', readFileSync(join(runtimeRoot, 'server', 'index.mjs'), 'utf8').includes('"next"'), readFileSync(join(runtimeRoot, 'server', 'index.mjs'), 'utf8').trim());

  const rollback = rollbackUpdate(staged.updateId, 'root-update-test', 'restore');
  check('UPD-05 rollback restores the previous runtime payload', rollback.success && readFileSync(join(runtimeRoot, 'server', 'index.mjs'), 'utf8').includes('"current"'), rollback.reason);

  const brokenManifestPath = writeSignedManifest(brokenPayload);
  const brokenManifest = readManifest(brokenManifestPath);
  brokenManifest.runtimeHash = 'deadbeef';
  writeManifest(brokenManifestPath, brokenManifest);
  const brokenCheck = checkBundle(submission(brokenManifestPath, brokenPayload));
  check('UPD-06 hash mismatch blocks the runtime update', brokenCheck.valid === false, brokenCheck.reason);

  const malformedManifestPath = join(brokenPayload, 'malformed-solomon-update-manifest.json');
  writeFileSync(malformedManifestPath, JSON.stringify({ version: '1.0.0' }, null, 2), 'utf8');
  const malformedCheck = checkBundle(submission(malformedManifestPath, brokenPayload));
  check('UPD-07 invalid manifest blocks the runtime update', malformedCheck.valid === false, malformedCheck.reason);

  const status = getUpdateStatus();
  check('UPD-08 status reports runtime payload truth', typeof status.runtimePayload.currentRuntimeHash === 'string' && status.runtimePayload.currentRuntimeHash.length === 64, `verified=${status.runtimePayload.currentVerified}`);

  // A hash-consistent bundle proves only that its manifest agrees with its own payload. Without a
  // signature nothing attests to who produced it, so it must be refused at every entry point.
  makePayload(unsignedPayload, 'unsigned');
  const unsignedManifestPath = writeUnsignedManifest(unsignedPayload);
  const unsignedSubmission = submission(unsignedManifestPath, unsignedPayload);
  const unsignedCheck = checkBundle(unsignedSubmission);
  const unsignedStage = stageBundle(unsignedSubmission);
  check(
    'UPD-09 unsigned but hash-consistent bundle is refused at check and stage',
    unsignedCheck.valid === false
      && unsignedCheck.state === 'REJECTED'
      && unsignedStage.checkResult.valid === false
      && unsignedStage.checkResult.state === 'REJECTED',
    `check=${unsignedCheck.reason} | stage=${unsignedStage.checkResult.reason}`,
  );

  // Tamper with the payload AND repair runtimeHash so the self-checksum agrees again. Only the
  // signature can catch this — it is exactly the attack the checksum-only path let through.
  makePayload(tamperedPayload, 'tampered-original');
  const tamperedManifestPath = writeSignedManifest(tamperedPayload);
  writeFileSync(join(tamperedPayload, 'server', 'index.mjs'), 'export const runtime = "attacker";\n', 'utf8');
  const tamperedManifest = readManifest(tamperedManifestPath);
  tamperedManifest.runtimeHash = hashRuntimePayload(tamperedPayload);
  writeManifest(tamperedManifestPath, tamperedManifest);
  const tamperedSubmission = submission(tamperedManifestPath, tamperedPayload);
  const tamperedCheck = checkBundle(tamperedSubmission);
  const tamperedStage = stageBundle(tamperedSubmission);
  check(
    'UPD-10 tampered payload with a repaired checksum is refused (signature covers runtimeHash)',
    tamperedCheck.valid === false && tamperedStage.checkResult.valid === false,
    `check=${tamperedCheck.reason} | stage=${tamperedStage.checkResult.reason}`,
  );

  // compatibility is a NESTED object. A canonicalization that flattens only top-level keys would
  // leave these bounds outside the signed segment and silently accept this bundle.
  makePayload(compatPayload, 'compat');
  const compatManifestPath = writeSignedManifest(compatPayload);
  const compatManifest = readManifest(compatManifestPath);
  compatManifest.compatibility = { minRuntimeVersion: '0.0.0', maxRuntimeVersion: '99.0.0' };
  writeManifest(compatManifestPath, compatManifest);
  const compatCheck = checkBundle(submission(compatManifestPath, compatPayload));
  check('UPD-11 widened compatibility bounds break the signature (nested fields are signed)', compatCheck.valid === false, compatCheck.reason);

  makePayload(forgedPayload, 'forged');
  const forgedManifestPath = writeSignedManifest(forgedPayload);
  const forgedManifest = readManifest(forgedManifestPath);
  forgedManifest.signature = { algorithm: 'ed25519', keyId: forgedManifest.signature?.keyId ?? 'unknown', value: Buffer.alloc(64, 7).toString('base64url') };
  writeManifest(forgedManifestPath, forgedManifest);
  const forgedCheck = checkBundle(submission(forgedManifestPath, forgedPayload));
  check('UPD-12 forged signature value is refused', forgedCheck.valid === false, forgedCheck.reason);

  // A signature is bound to its own manifest: lifting a genuine one off another bundle must not work.
  makePayload(transplantPayload, 'transplant');
  const transplantManifestPath = writeSignedManifest(transplantPayload);
  const transplantManifest = readManifest(transplantManifestPath);
  transplantManifest.signature = readManifest(nextManifestPath).signature;
  writeManifest(transplantManifestPath, transplantManifest);
  const transplantCheck = checkBundle(submission(transplantManifestPath, transplantPayload));
  check('UPD-13 a genuine signature transplanted from another bundle is refused', transplantCheck.valid === false, transplantCheck.reason);

  // Staging writes the manifest to ordinary disk. Apply must re-verify rather than trust that the
  // staged copy is still the one that passed verification.
  makePayload(restagePayload, 'restage');
  const restageManifestPath = writeSignedManifest(restagePayload);
  const restaged = stageBundle(submission(restageManifestPath, restagePayload));
  const stagedManifestPath = join(process.env.SOLOMON_DATA_DIR ?? join(process.cwd(), 'data'), 'updates', 'staged-runtime', restaged.updateId, MANIFEST_FILENAME);
  const stagedManifest = readManifest(stagedManifestPath);
  delete stagedManifest.signature;
  writeManifest(stagedManifestPath, stagedManifest);
  const restageApply = applyBundle(restaged.updateId, 'root-update-test');
  check(
    'UPD-14 a staged manifest stripped of its signature after staging is refused at apply',
    restaged.checkResult.valid === true && restageApply.success === false && readFileSync(join(runtimeRoot, 'server', 'index.mjs'), 'utf8').includes('"current"'),
    `stage=${restaged.checkResult.reason} | apply=${restageApply.reason}`,
  );

  const trustStatus = getUpdateStatus().updateTrust;
  check(
    'UPD-15 status reports the update trust anchor without overclaiming publisher origin',
    trustStatus.mode === 'LOCAL_GOVERNANCE' && trustStatus.canSignLocally === true && trustStatus.trustKeyId !== null,
    `${trustStatus.mode}: ${trustStatus.reasonPlain}`,
  );

  // A merchant install receives updates from the publisher. With no publisher key provisioned it must
  // report CONFIG_HOLD and refuse, not fall back to trusting its own self-generated root key.
  const originalSurface = process.env.SOLOMON_RUNTIME_SURFACE;
  process.env.SOLOMON_RUNTIME_SURFACE = 'merchant';
  const merchantTrust = getUpdateStatus().updateTrust;
  const merchantCheck = checkBundle(stagePayload);
  if (originalSurface === undefined) delete process.env.SOLOMON_RUNTIME_SURFACE;
  else process.env.SOLOMON_RUNTIME_SURFACE = originalSurface;
  check(
    'UPD-16 merchant surface without a publisher key holds config and refuses a locally signed bundle',
    merchantTrust.mode === 'CONFIG_HOLD' && merchantCheck.valid === false && merchantCheck.reason.includes('CONFIG_HOLD'),
    `${merchantTrust.mode} | ${merchantCheck.reason}`,
  );

  const restoredTrust = getUpdateStatus().updateTrust;
  check('UPD-17 trust mode returns to the operator surface anchor after the merchant probe', restoredTrust.mode === 'LOCAL_GOVERNANCE', restoredTrust.mode);

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  UPDATE SYSTEM: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
