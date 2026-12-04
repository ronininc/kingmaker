import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'solomon-titan-noir-'));

async function main() {
  const { produceTitanMediaArtifact, titanOpenSourceCapabilityReport } = await import('../../server/dist/server/src/runtime/titan-media-production.js');
  // Host/env-bound prerequisite: the Titan noir lane renders through a real local Blender
  // engine. When that lane is unavailable the proof did NOT run — honestly self-skip
  // (exit 2 = SKIP, see tests/run-all-status.ts) so the matrix reports DEFERRED rather
  // than a fake PASS or an inflated FAIL. With Blender present every assertion still runs.
  const titanBlenderState = titanOpenSourceCapabilityReport().blender.state;
  if (titanBlenderState !== 'AVAILABLE') {
    console.log(`SKIP titan-noir-qualification: local Blender qualification lane unavailable (state=${titanBlenderState}). Install/configure Blender to run this proof.`);
    process.exit(2);
  }
  const base = await produceTitanMediaArtifact({
    mediaKind: 'cinematic_still_png', tenantId: 'primary', proofId: 'noir-base', width: 960, height: 540,
    scene: { preset: 'noir_detective_rain', title: 'The Last Clue', logline: 'A detective studies the storm above a rain-polished crime scene.', revision: 'base' },
  });
  assert.equal(base.productionStatus, 'PRODUCED', base.failureReason);
  assert.ok(base.artifact && existsSync(base.artifact.artifactPath));
  assert.equal(base.artifact.networkUsed, false);
  assert.ok((base.artifact.objectCount ?? 0) >= 100);
  assert.equal(base.qualityReport.productionReady, false);
  assert.deepEqual(Array.from(readFileSync(base.artifact.artifactPath).subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const revised = await produceTitanMediaArtifact({
    mediaKind: 'cinematic_still_png', tenantId: 'primary', proofId: 'noir-revised', width: 960, height: 540,
    scene: { preset: 'noir_detective_rain', revision: 'close amber lower' },
  });
  assert.equal(revised.productionStatus, 'PRODUCED', revised.failureReason);
  assert.ok(revised.artifact);
  assert.notEqual(revised.artifact.sha256, base.artifact.sha256);
  assert.equal(revised.artifact.objectCount, base.artifact.objectCount);

  const interrupted = await produceTitanMediaArtifact({
    mediaKind: 'cinematic_still_png', tenantId: 'primary', proofId: 'noir-timeout', width: 1920, height: 1080, timeoutMs: 1000,
    scene: { preset: 'noir_detective_rain', revision: 'base' },
  });
  assert.equal(interrupted.productionStatus, 'FAILED');
  assert.equal(interrupted.artifact, null);
  assert.match(interrupted.failureReason ?? '', /timed out/i);
  console.log('Titan noir create / interrupt / revise PASS');
}

main().catch((error) => { console.error(error); process.exit(1); });
