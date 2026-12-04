import assert from 'node:assert/strict';

// Render-asset QA gate: deterministic, CPU-only structural checks that DECIDE, plus semantic checks that
// are ESCALATED never auto-passed. A structural failure hard-blocks the evidence commit; a structural pass
// commits WITH an advisory that a vision model / operator must still confirm it looks right.
async function main() {
  const mod = await import('../../server/src/runtime/render-asset-qa.js');
  const { inspectAsset, gateAssetForCommit } = mod;

  const find = (checks: any[], name: string) => checks.find((c: any) => c.name === name);

  // A clean, on-ground, y-up, textured, in-budget mesh.
  const cleanMesh: any = {
    kind: 'mesh', triangles: 5000, vertices: 3000,
    bbox: { min: [-0.5, 0, -0.5], max: [0.5, 1.8, 0.5] },
    hasNormals: true, hasUVs: true, materials: 1, upAxis: 'y',
  };

  // ── Structural PASS still demands semantic review ───────────────────────────────────────────────
  let v = inspectAsset(cleanMesh);
  assert.equal(v.structuralPassed, true, 'clean mesh passes structural QA');
  assert.equal(v.semanticReviewNeeded, true, 'geometry passing != looks right');
  assert.ok(v.semanticChecks.some((s: string) => /faces the requested direction/.test(s)));
  let gate = gateAssetForCommit(cleanMesh);
  assert.equal(gate.allowed, true, 'clean mesh may commit');
  assert.match(gate.reason, /advisory/i);

  // ── Degenerate mesh -> hard block ───────────────────────────────────────────────────────────────
  const degenerate = { ...cleanMesh, triangles: 0, vertices: 0 };
  v = inspectAsset(degenerate);
  assert.equal(find(v.checks, 'non_degenerate').ok, false);
  assert.equal(v.structuralPassed, false);
  gate = gateAssetForCommit(degenerate);
  assert.equal(gate.allowed, false, 'a 0-triangle mesh is blocked from evidence');
  assert.match(gate.reason, /Blocked/);

  // ── Absurd scale -> block ───────────────────────────────────────────────────────────────────────
  const huge = { ...cleanMesh, bbox: { min: [0, 0, 0], max: [2500, 2500, 2500] } };
  assert.equal(find(inspectAsset(huge).checks, 'plausible_scale').ok, false);
  assert.equal(inspectAsset(huge).structuralPassed, false);

  // ── Floating mesh (no ground contact) -> block by default; opt-out for a SCENE mesh ───────────────
  const floating = { ...cleanMesh, bbox: { min: [-0.5, 1.0, -0.5], max: [0.5, 2.8, 0.5] } };
  assert.equal(find(inspectAsset(floating).checks, 'ground_contact').ok, false);
  const floatingScene = inspectAsset(floating, { expectGrounded: false });
  assert.ok(floatingScene.checks.every((c: any) => c.name !== 'ground_contact'), 'ground_contact skipped when expectGrounded:false');
  assert.equal(floatingScene.structuralPassed, true, 'a floating SCENE mesh passes when grounding is not required');

  // ── Up-axis mismatch: a z-up asset going into a y-up target lands on its side ────────────────────
  const zUp = { ...cleanMesh, bbox: { min: [-0.5, -0.5, 0], max: [0.5, 0.5, 1.8] }, upAxis: 'z' };
  const zVerdict = inspectAsset(zUp, { expectUpAxis: 'y' });
  assert.equal(find(zVerdict.checks, 'up_axis').ok, false, 'z-up into y-up target flagged');
  assert.equal(find(zVerdict.checks, 'ground_contact').ok, true, 'but it IS on the ground on its own z-axis');
  assert.equal(zVerdict.structuralPassed, false);

  // ── Over budget / missing UVs / broken animation ────────────────────────────────────────────────
  assert.equal(find(inspectAsset({ ...cleanMesh, triangles: 500_000 }).checks, 'triangle_budget').ok, false);
  assert.equal(find(inspectAsset({ ...cleanMesh, hasUVs: false, materials: 2 }).checks, 'texture_ready').ok, false);
  assert.equal(find(inspectAsset({ ...cleanMesh, materials: 0, hasUVs: false }).checks, 'texture_ready').ok, true, 'untextured needs no UVs');
  assert.equal(find(inspectAsset({ ...cleanMesh, animationClips: [{ name: 'idle', frames: 0 }] }).checks, 'animation_structure').ok, false);

  // ── Image + video paths ─────────────────────────────────────────────────────────────────────────
  assert.equal(inspectAsset({ kind: 'image', width: 1024, height: 1024, hasAlpha: true }).structuralPassed, true);
  assert.equal(inspectAsset({ kind: 'image', width: 100, height: 100, hasAlpha: false }).structuralPassed, false);
  assert.equal(inspectAsset({ kind: 'video', width: 1280, height: 720, frames: 48, fps: 24 }).structuralPassed, true);
  assert.equal(find(inspectAsset({ kind: 'video', width: 1280, height: 720, frames: 3, fps: 24 }).checks, 'is_a_clip').ok, false);

  console.log('render-asset-qa: structural pass demands semantic review, degenerate/huge/floating/mis-oriented/over-budget/broken-anim all blocked, image+video paths — all passed');
}

main().catch((error) => { console.error(error); process.exit(1); });
