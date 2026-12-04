import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main() {
  const dataRoot = mkdtempSync(join(tmpdir(), 'solomon-open3d-spatial-'));
  process.env.SOLOMON_DATA_DIR = dataRoot;

  const { augmentSceneWithOpen3d, open3dToolchainReport } = await import('../../server/src/spatial/open3d-spatial-runtime.js');
  const capability = open3dToolchainReport();
  // Host/env-bound prerequisite: this proof exercises a real managed Open3D runtime
  // (a native Python/Open3D toolchain). When that toolchain is absent the proof did
  // NOT run — honestly self-skip (exit 2 = SKIP, see tests/run-all-status.ts) so the
  // aggregate matrix reports DEFERRED, never a fake PASS or an inflated FAIL. When the
  // runtime IS present every assertion below still runs and must genuinely pass.
  if (capability.state !== 'AVAILABLE') {
    console.log(`SKIP open3d-spatial-augmentation: managed Open3D runtime absent (state=${capability.state}). Provision the Open3D venv to run this proof.`);
    process.exit(2);
  }
  assert.match(String(capability.version), /^0\.19\./);
  assert.equal(capability.role, 'OBSERVATION_ONLY');
  console.log(`PASS O3D-01 managed Open3D ${capability.version} runtime is executable and observation-only`);

  const points: number[][] = [];
  for (let i = 0; i < 30; i += 1) {
    points.push([i * 0.005, (i % 5) * 0.005, (i % 3) * 0.005]);
    points.push([5 + i * 0.005, 2 + (i % 5) * 0.005, 1 + (i % 3) * 0.005]);
  }
  const augmented = await augmentSceneWithOpen3d({
    environmentId: 'open3d-proof', points, voxelSize: 0.001, clusterEps: 0.08, minClusterPoints: 3,
  });
  assert.equal(augmented.graph.environmentId, 'open3d-proof');
  assert.equal(augmented.graph.objects.length, 2);
  assert.ok(augmented.graph.objects.every((object) => object.props?.source === 'open3d'));
  assert.ok(augmented.graph.objects.every((object) => object.props?.authority === 'DERIVED_OBSERVATION'));
  assert.equal(augmented.proof.physicalActionPerformed, false);
  assert.equal(augmented.proof.networkUsed, false);
  assert.match(String(augmented.proof.sourceDigest), /^[a-f0-9]{64}$/);
  console.log('PASS O3D-02 real DBSCAN augmentation derives two bounded scene objects with evidence metadata');

  await assert.rejects(
    augmentSceneWithOpen3d({ environmentId: 'outside', artifactPath: '/etc/hosts' }),
    /OPEN3D_ARTIFACT_OUTSIDE_GOVERNED_DATA_ROOT/,
  );
  console.log('PASS O3D-03 local artifact inspection cannot escape the governed data root');

  const ply = join(dataRoot, 'triangle.ply');
  writeFileSync(ply, [
    'ply', 'format ascii 1.0', 'element vertex 3',
    'property float x', 'property float y', 'property float z',
    'element face 1', 'property list uchar int vertex_indices', 'end_header',
    '0 0 0', '1 0 0', '0 1 0', '3 0 1 2', '',
  ].join('\n'));
  const inspected = await augmentSceneWithOpen3d({ environmentId: 'artifact-proof', artifactPath: ply });
  assert.equal(inspected.graph.objects.length, 1);
  assert.equal(inspected.proof.geometryKind, 'point-cloud');
  assert.equal(inspected.proof.vertexCount, 3);
  assert.equal(inspected.proof.physicalActionPerformed, false);
  console.log('PASS O3D-04 a real governed PLY artifact is read and reduced to compact Twin geometry');

  const tooMany = Array.from({ length: 50_001 }, () => [0, 0, 0]);
  await assert.rejects(
    augmentSceneWithOpen3d({ environmentId: 'bounded', points: tooMany }),
    /OPEN3D_POINT_LIMIT_EXCEEDED|OPEN3D_REQUEST_TOO_LARGE/,
  );
  console.log('PASS O3D-05 point and request bounds fail closed before unbounded processing');

  console.log('open3d spatial augmentation PASS (5/5)');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
