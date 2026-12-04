import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// GLB mesh QA: parse real .glb bytes to geometry stats and gate them structurally — the mesh half of the
// conductor's asset-QA (video was already wired). Proves the conductor's evaluateArtifactQa mesh path with
// crafted GLB bytes, so no minutes-long live Blender⇄Godot round-trip is needed.
async function main() {
  const glb = await import('../../server/src/runtime/glb-mesh-stats.js');
  const qa = await import('../../server/src/runtime/render-asset-qa.js');
  const pipe = await import('../../server/src/runtime/canonical-media-pipeline.js');
  const { parseGlbBuffer, readGlbMeshStats } = glb;
  const { gateAssetForCommit } = qa;
  const { evaluateArtifactQa } = pipe;

  // Build a minimal valid GLB (JSON chunk only — BIN is optional per spec; stats come from accessor metadata).
  function buildGlb(gltf: object): Buffer {
    const json = Buffer.from(JSON.stringify(gltf), 'utf8');
    const pad = (4 - (json.length % 4)) % 4;
    const jsonChunk = Buffer.concat([json, Buffer.alloc(pad, 0x20)]);
    const header = Buffer.alloc(12);
    header.writeUInt32LE(0x46546c67, 0); // 'glTF'
    header.writeUInt32LE(2, 4);          // version
    header.writeUInt32LE(12 + 8 + jsonChunk.length, 8);
    const chunkHeader = Buffer.alloc(8);
    chunkHeader.writeUInt32LE(jsonChunk.length, 0);
    chunkHeader.writeUInt32LE(0x4e4f534a, 4); // 'JSON'
    return Buffer.concat([header, chunkHeader, jsonChunk]);
  }

  // A one-triangle textured mesh with normals + one material, bbox from POSITION min/max.
  const TRI_GLTF = {
    asset: { version: '2.0' },
    materials: [{ name: 'm0' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    accessors: [
      { componentType: 5126, count: 3, type: 'VEC3', min: [-0.5, 0, -0.5], max: [0.5, 1.8, 0.5] }, // POSITION
      { componentType: 5126, count: 3, type: 'VEC3' }, // NORMAL
      { componentType: 5126, count: 3, type: 'VEC2' }, // TEXCOORD_0
      { componentType: 5125, count: 3, type: 'SCALAR' }, // indices → 3/3 = 1 triangle
    ],
  };
  const EMPTY_GLTF = { asset: { version: '2.0' }, meshes: [] }; // degenerate: no geometry

  // ── Parse: real stats from metadata ──────────────────────────────────────────────────────────────
  const parsed = parseGlbBuffer(buildGlb(TRI_GLTF));
  assert.ok(parsed.ok, 'valid GLB parses');
  if (!parsed.ok) throw new Error('unreachable');
  assert.equal(parsed.asset.triangles, 1, '3 indices → 1 triangle');
  assert.equal(parsed.asset.vertices, 3);
  assert.equal(parsed.asset.hasNormals, true);
  assert.equal(parsed.asset.hasUVs, true);
  assert.equal(parsed.asset.materials, 1);
  assert.equal(parsed.asset.upAxis, 'y', 'glTF is Y-up by spec');
  assert.deepEqual(parsed.asset.bbox, { min: [-0.5, 0, -0.5], max: [0.5, 1.8, 0.5] });

  // ── Gate the parsed mesh (scene budget: ground-contact off) — structural pass, semantic still needed ──
  const g = gateAssetForCommit(parsed.asset, { expectGrounded: false });
  assert.equal(g.verdict.structuralPassed, true, 'a real triangle mesh passes structural QA');
  assert.equal(g.allowed, true);
  assert.ok(g.verdict.checks.every((c: any) => c.name !== 'ground_contact'), 'ground_contact skipped for a scene mesh');
  assert.equal(g.verdict.semanticReviewNeeded, true);

  // ── Degenerate GLB (no meshes) → structural fail → blocked ────────────────────────────────────────
  const empty = parseGlbBuffer(buildGlb(EMPTY_GLTF));
  assert.ok(empty.ok && empty.asset.triangles === 0);
  if (empty.ok) {
    const gb = gateAssetForCommit(empty.asset, { expectGrounded: false });
    assert.equal(gb.verdict.structuralPassed, false, 'a 0-triangle glb fails structural QA');
    assert.equal(gb.allowed, false);
  }

  // ── Malformed buffer → honest ok:false, never a fabricated pass ───────────────────────────────────
  const bad = parseGlbBuffer(Buffer.from('not a glb at all'));
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.error, /bad magic|too small/);

  // ── readGlbMeshStats from a real file on disk ─────────────────────────────────────────────────────
  const dir = mkdtempSync(join(tmpdir(), 'glbqa-'));
  const goodPath = join(dir, 'scene.glb');
  const badPath = join(dir, 'scene-degenerate.glb');
  const junkPath = join(dir, 'junk.glb');
  writeFileSync(goodPath, buildGlb(TRI_GLTF));
  writeFileSync(badPath, buildGlb(EMPTY_GLTF));
  writeFileSync(junkPath, Buffer.from('garbage'));
  const fromFile = readGlbMeshStats(goodPath);
  assert.ok(fromFile.ok && fromFile.asset.triangles === 1, 'reads stats from a .glb file');

  // ── Conductor decision (evaluateArtifactQa): the actual mesh-QA wiring, no live render ────────────
  // mesh: valid glb → evaluated mesh QA, structural pass
  const meshQa = evaluateArtifactQa({ video: null, roundTripGlbPath: goodPath });
  assert.equal(meshQa.evaluated, true);
  assert.equal(meshQa.kind, 'mesh');
  assert.equal(meshQa.structuralPassed, true);
  assert.equal(meshQa.allowed, true);

  // mesh: degenerate glb → blocked
  const meshBlocked = evaluateArtifactQa({ video: null, roundTripGlbPath: badPath });
  assert.equal(meshBlocked.kind, 'mesh');
  assert.equal(meshBlocked.structuralPassed, false);
  assert.equal(meshBlocked.allowed, false);

  // mesh: malformed glb → honest, not faked
  const meshUnreadable = evaluateArtifactQa({ video: null, roundTripGlbPath: junkPath });
  assert.equal(meshUnreadable.evaluated, false);
  assert.match(meshUnreadable.summary, /could not read/);

  // video takes precedence when present
  const videoQa = evaluateArtifactQa({ video: { path: '/x.mp4', url: 'x', sha256: 'a'.repeat(64), frameCount: 24, width: 640, height: 360 }, roundTripGlbPath: goodPath });
  assert.equal(videoQa.kind, 'video');
  assert.equal(videoQa.structuralPassed, true);

  // nothing produced → honest no-artifact
  const none = evaluateArtifactQa({ video: null });
  assert.equal(none.evaluated, false);
  assert.match(none.summary, /no produced artifact/);

  console.log('glb-mesh-qa: GLB parse (tris/verts/bbox/normals/uvs/materials/y-up), scene gate, degenerate block, malformed honest, file read, conductor mesh-QA decision — all passed');
}

main().catch((error) => { console.error(error); process.exit(1); });
