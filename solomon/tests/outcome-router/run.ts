// PROOF: outcome-engine-router — the 6 outcomes route correctly and the God's Eye ⊕ World-gen
// switch is a true exclusive-or (never two world sources). Deterministic; no I/O.
//
// Run: node ./server/node_modules/tsx/dist/cli.mjs tests/outcome-router/run.ts
import assert from 'node:assert/strict';
import { routeOutcome, subjectReferencesRealPlace } from '../../server/src/runtime/outcome-engine-router.js';
import type { MediaIntent } from '../../server/src/runtime/media-intent.js';

const intent = (over: Partial<MediaIntent>): MediaIntent => ({
  subject: 'a subject', format: 'motion', treatment: 'cinematic', archetype: null, merchant: null, products: [], ...over,
});

let passed = 0;
const check = (name: string, fn: () => void) => { fn(); passed += 1; console.log(`  ok  ${name}`); };

// ── XOR: exactly one world source ever ──────────────────────────────────────
const oneWorldSource = (p: ReturnType<typeof routeOutcome>) => {
  const both = p.stages.evidence && p.worldSource === 'GODS_EYE' && p.stages.sceneGraph;
  assert.equal(both, false, 'God\'s Eye and world-gen must never both be the world source');
  if (p.worldSource === 'GODS_EYE') assert.equal(p.stages.sceneGraph, false, 'GODS_EYE ⇒ world-gen dark');
  if (p.worldSource === 'WORLD_GEN') assert.equal(p.wake.includes('gods-eye'), false, 'WORLD_GEN ⇒ God\'s Eye dark');
};

check('real-world reel → GODS_EYE base, world-gen dark', () => {
  const p = routeOutcome(intent({ subject: 'parkour in New York' }), { hasGeoBbox: true });
  assert.equal(p.outcome, 'REAL_WORLD_REEL');
  assert.equal(p.worldSource, 'GODS_EYE');
  assert.equal(p.stages.sceneGraph, false);
  assert.ok(p.wake.includes('gods-eye') && p.wake.includes('godot') && p.wake.includes('ltx'));
  assert.ok(p.dark.includes('world-gen'));
  oneWorldSource(p);
});

check('imagined scene → WORLD_GEN base, God\'s Eye dark', () => {
  const p = routeOutcome(intent({ subject: 'a dragon over a floating island' }));
  assert.equal(p.outcome, 'IMAGINED_SCENE');
  assert.equal(p.worldSource, 'WORLD_GEN');
  assert.ok(p.wake.includes('world-gen'));
  assert.ok(p.dark.includes('gods-eye'));
  oneWorldSource(p);
});

check('real place, no bbox → fallback synthetic + needsGeoResolve', () => {
  const p = routeOutcome(intent({ subject: 'a reel in Tokyo' })); // no hasGeoBbox
  assert.equal(p.needsGeoResolve, true);
  assert.equal(p.worldSource, 'WORLD_GEN'); // fell back (accuracy not grounded, flagged in rationale)
  assert.ok(p.rationale.some((r) => /NOT grounded/i.test(r)));
});

check('real place, no bbox, fallback disabled → GODS_EYE + needsGeoResolve', () => {
  const p = routeOutcome(intent({ subject: 'a reel in Tokyo' }), { fallbackWorldGenIfUnresolved: false });
  assert.equal(p.worldSource, 'GODS_EYE');
  assert.equal(p.needsGeoResolve, true);
});

check('interactive world → Godot LIVE, no video render / no finish', () => {
  const p = routeOutcome(intent({ treatment: 'game', subject: 'let me walk around the arena' }), { interactiveRequested: true });
  assert.equal(p.outcome, 'INTERACTIVE_WORLD');
  assert.equal(p.stages.interactive, true);
  assert.equal(p.stages.videoRender, false);
  assert.equal(p.stages.neuralFinish, false);
  assert.ok(p.wake.includes('godot'));
  assert.ok(p.dark.includes('ltx'));
});

check('still image → image lane, Godot + round-trip dark', () => {
  const p = routeOutcome(intent({ format: 'still', subject: 'a snowy mountain' }));
  assert.equal(p.outcome, 'STILL_IMAGE');
  assert.equal(p.worldSource, 'NONE');
  assert.equal(p.stages.videoRender, false);
  assert.equal(p.stages.roundTrip, false);
  assert.ok(p.dark.includes('godot'));
});

check('3D model (single mesh) → Blender only', () => {
  const p = routeOutcome(intent({ format: 'model3d', subject: 'a mounting bracket' }));
  assert.equal(p.outcome, 'MODEL_3D');
  assert.equal(p.worldSource, 'NONE');
  assert.ok(p.wake.includes('blender'));
  assert.ok(p.dark.includes('godot') && p.dark.includes('gods-eye') && p.dark.includes('ltx'));
});

check('buildable device → Fabrication + Blender + Godot + CodeGen; no diffusion, no world source', () => {
  const p = routeOutcome(intent({ subject: 'build a flagship smartphone with iPhone-style UI and built-in Solomon that I can pick apart' }));
  assert.equal(p.outcome, 'BUILDABLE_DEVICE');
  assert.equal(p.worldSource, 'NONE');
  assert.ok(p.stages.fabrication === true && p.stages.interactive === true && p.stages.codegen === true);
  assert.equal(p.stages.videoRender, false);
  assert.equal(p.stages.neuralFinish, false);
  assert.ok(['conductor','evidence','fabrication','blender','godot','codegen','sandbox'].every((e) => p.wake.includes(e as never)));
  assert.ok(['gods-eye','world-gen','ltx','openaleph'].every((e) => p.dark.includes(e as never)));
});

check('buildable device without a screen → no CodeGen', () => {
  const p = routeOutcome(intent({ subject: 'build a drone I can take apart and inspect each component' }));
  assert.equal(p.outcome, 'BUILDABLE_DEVICE');
  assert.equal(p.stages.codegen ?? false, false);
  assert.ok(p.dark.includes('codegen') && p.dark.includes('ltx'));
});

check('buildable software (dashboard) → CodeGen + Sandbox only; no 3D, no diffusion', () => {
  const p = routeOutcome(intent({ subject: 'build a dashboard for my sales pipeline' }));
  assert.equal(p.outcome, 'BUILDABLE_SOFTWARE');
  assert.equal(p.worldSource, 'NONE');
  assert.ok(p.wake.includes('codegen') && p.wake.includes('sandbox'));
  assert.ok(['blender','godot','fabrication','gods-eye','world-gen','ltx','openaleph'].every((e) => p.dark.includes(e as never)));
});

check('investigation → OpenAleph + Evidence, all media dark', () => {
  const p = routeOutcome(intent({ subject: 'map the ownership network of this shell company' }));
  assert.equal(p.outcome, 'INVESTIGATION');
  assert.ok(p.wake.includes('openaleph') && p.wake.includes('evidence'));
  assert.ok(['world-gen', 'godot', 'blender', 'ltx', 'gods-eye'].every((e) => p.dark.includes(e as never)));
});

check('place detector: real vs invented', () => {
  assert.equal(subjectReferencesRealPlace('parkour in New York').real, true);
  assert.equal(subjectReferencesRealPlace('near me right now').real, true);
  assert.equal(subjectReferencesRealPlace('35.6762, 139.6503').real, true);
  assert.equal(subjectReferencesRealPlace('a dragon on a floating island').real, false);
});

console.log(`\nOUTCOME-ROUTER PROOF: ${passed} checks PASS`);
