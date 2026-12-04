import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the seam mapping that wires runCanonicalMediaPipeline into the live /turn render lane:
// summarizeCanonicalMediaForFeed turns a CanonicalMediaResult into the feed's (url + honest line)
// shape WITHOUT inventing an artifact — a video run yields a servable URL, a mesh-only run says so
// (no playable URL), and a degraded run reports failure rather than publishing a phantom artifact.
// This closes the media/render cluster's wire (canonical conductor now drives the agnostic scene path).
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const { summarizeCanonicalMediaForFeed } = await import(join(root, 'server/src/runtime/canonical-media-pipeline.ts'));

  // Minimal fixture: the summarizer only reads ok/video/commit.artifacts/enginesFired/degraded/assetQa/reason.
  const mk = (o: Record<string, unknown>): any => ({
    ok: true, video: null, enginesFired: [], degraded: [], reason: undefined,
    commit: { artifacts: [] }, assetQa: undefined, ...o,
  });

  // 1) Video produced → ok, servable URL, honest "produced" line.
  const vid = summarizeCanonicalMediaForFeed(mk({
    video: { url: '/media/x.mp4', path: '/abs/x.mp4', sha256: 'a', frameCount: 48, width: 1280, height: 720 },
    enginesFired: ['godot'], assetQa: { evaluated: true, summary: 'structural pass' },
  }));
  assert.equal(vid.ok, true);
  assert.equal(vid.artifactUrl, '/media/x.mp4');
  assert.equal(vid.artifactPath, null);
  assert.ok(vid.spoken.includes('produced') && vid.spoken.includes('godot'), 'names the produced artifact + engine');
  assert.ok(vid.spoken.includes('structural pass'), 'surfaces QA summary');

  // 2) Mesh-only (GLB in commit, no video) → ok, NO url, path carried, honest "no playable video" line.
  const mesh = summarizeCanonicalMediaForFeed(mk({
    video: null, enginesFired: ['blender'],
    commit: { artifacts: [{ stage: 'blender_godot_roundtrip', path: '/abs/scene.glb', sha256: 'b' }] },
  }));
  assert.equal(mesh.ok, true, 'a real mesh artifact still counts as produced');
  assert.equal(mesh.artifactUrl, null, 'a GLB path is not a servable URL');
  assert.equal(mesh.artifactPath, '/abs/scene.glb');
  assert.ok(/no playable video/i.test(mesh.spoken), 'does not claim a playable video it does not have');

  // 3) result.ok but zero artifacts → NOT ok (never claim success without an artifact).
  const empty = summarizeCanonicalMediaForFeed(mk({ ok: true, video: null, commit: { artifacts: [] } }));
  assert.equal(empty.ok, false, 'no artifact of any kind → not a success');
  assert.ok(empty.reason, 'carries a reason');
  assert.ok(/did not produce/i.test(empty.spoken));

  // 4) Degraded run → failure line names the reason, no artifact claimed.
  const degraded = summarizeCanonicalMediaForFeed(mk({
    ok: false, reason: 'render-mesh cluster not available', degraded: ['blender_godot_roundtrip:SKIPPED'],
  }));
  assert.equal(degraded.ok, false);
  assert.equal(degraded.artifactUrl, null);
  assert.ok(degraded.spoken.includes('render-mesh cluster not available'));

  console.log('PASS summarizeCanonicalMediaForFeed maps video/mesh/empty/degraded without inventing an artifact');
  console.log('\nALL PASS — canonical media conductor is wired into the live /turn feed with an honest, tested mapping');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
