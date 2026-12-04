import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-fabrication-mesh-'));
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_FABRICATION_BLENDER_WORKER = resolve('server/voice-sidecar/blender_fabrication_worker.py');

async function main(): Promise<void> {
  const { fabricationToolchainInventory, qualifyImportedStl } = await import('../../server/src/runtime/fabrication-toolchain.js');
  const { heavyJobAdmissionState } = await import('../../server/src/runtime/heavy-job-admission.js');
  const { getFabricationPreviewDir, safeTenantSegment } = await import('../../server/src/utils/runtime-paths.js');
  // Stage the fixture inside the CALLING tenant's own fabrication storage — the mesh lane now requires the
  // source to be tenant-scoped (validateTenantStlSource), not merely under the shared runtime root. The
  // tenant segment MUST be derived with the SAME collision-safe helper the validator uses.
  const inputDir = join(getFabricationPreviewDir(), safeTenantSegment('primary', 'default', 80), 'imports');
  mkdirSync(inputDir, { recursive: true });
  const source = join(inputDir, 'simple-tetrahedron.stl');
  copyFileSync(resolve('tests/fixtures/fabrication/simple-tetrahedron.stl'), source);
  const inventory = fabricationToolchainInventory();
  const blender = inventory.find((entry) => entry.id === 'blender');
  // Host/env-bound prerequisite: the mesh qualification lane runs a real Blender worker.
  // When Blender is not operational on this host the proof did NOT run — honestly
  // self-skip (exit 2 = SKIP, see tests/run-all-status.ts) so the matrix reports
  // DEFERRED rather than a fake PASS or an inflated FAIL. With Blender present every
  // assertion below still runs and must genuinely pass.
  if (blender?.state !== 'AVAILABLE') {
    console.log(`SKIP fabrication-mesh-qualification: Blender not operational (state=${blender?.state ?? 'ABSENT'}). Install/configure Blender to run this proof.`);
    process.exit(2);
  }
  const freecad = inventory.find((entry) => entry.id === 'freecad');
  if (freecad?.executable && freecad.state === 'CONFIG_HOLD') assert.ok(freecad.reason, 'an installed but inoperable FreeCAD must disclose its probe failure');

  const admittedBefore = heavyJobAdmissionState().stats.admitted;
  const result = await qualifyImportedStl({
    tenantId: 'primary', artifactId: 'tetrahedron-revision', sourcePath: source,
    transform: { scale: [1.25, 0.8, 1.1], rotateDegrees: [0, 0, 31], translate: [2, -3, 4] },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) throw new Error(result.reason);
  assert.equal(result.before.triangles, 4);
  assert.equal(result.after.triangles, 4);
  assert.equal(result.before.manifold, true);
  assert.equal(result.after.manifold, true);
  assert.equal(result.topologyConsistent, true);
  assert.equal(result.manufacturingReady, false);
  assert.equal(result.networkUsed, false);
  assert.equal(result.artifacts.length, 3);
  for (const artifact of result.artifacts) {
    assert.ok(existsSync(artifact.path));
    assert.ok(readFileSync(artifact.path).length > 0);
  }
  assert.equal(readFileSync(result.artifacts.find((entry) => entry.kind === 'MODIFIED_STL')!.path).subarray(0, 5).toString('ascii').length, 5);
  // The Blender spawn went through the unified heavy-job admission door, and its lease was released.
  const admission = heavyJobAdmissionState();
  assert.equal(admission.stats.admitted, admittedBefore + 1, 'the Blender worker must run under exactly one admitted heavy-job lease');
  assert.equal(admission.admitted.length, 0, 'the lease must be released after the worker exits');
  console.log('Fabrication mesh qualification PASS');
}

main().catch((error) => { console.error(error); process.exit(1); });
