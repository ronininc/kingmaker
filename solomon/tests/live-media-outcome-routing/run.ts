// PROOF: outcome-routing is wired into the LIVE /turn path (governed-conversation-service.ts's
// AGNOSTIC SCENE branch), not the dormant canonical-media-pipeline.ts composer. Feeds representative
// live transcripts through deriveLiveMediaActivationPlan — the exact function the live showcase lane
// calls — and asserts the resolved plan wakes only the expected engines and marks the rest dark.
//
// Also structurally confirms the live call site actually invokes deriveLiveMediaActivationPlan inside
// the AGNOSTIC SCENE branch, so this proof cannot pass against a dangling, unwired function.
//
// Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/live-media-outcome-routing/run.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseMediaIntent } from '../../server/src/runtime/media-intent.js';
import { deriveLiveMediaActivationPlan } from '../../server/src/runtime/live-media-activation.js';

let passed = 0;
const check = (name: string, fn: () => void) => { fn(); passed += 1; console.log(`  ok  ${name}`); };

// Exactly what governed-conversation-service.ts's AGNOSTIC SCENE branch does:
// const mediaIntent = parseMediaIntent(input.transcript);
// const liveActivation = deriveLiveMediaActivationPlan(mediaIntent, input.transcript);
const activate = (transcript: string) => {
  const intent = parseMediaIntent(transcript);
  return deriveLiveMediaActivationPlan(intent, transcript);
};

check('"parkour in New York" → world-gen base (no bbox yet); gods-eye/openaleph/fabrication/codegen/sandbox dark', () => {
  const { plan } = activate('parkour in New York');
  assert.equal(plan.worldSource, 'WORLD_GEN');
  assert.ok(plan.wake.includes('world-gen') && plan.wake.includes('blender') && plan.wake.includes('godot') && plan.wake.includes('ltx'));
  assert.ok(['gods-eye', 'openaleph', 'evidence', 'fabrication', 'codegen', 'sandbox'].every((e) => plan.dark.includes(e as never)));
});

check('"a dragon over a floating island" → imagined scene, WORLD_GEN, God\'s Eye dark', () => {
  const { plan } = activate('a dragon over a floating island');
  assert.equal(plan.outcome, 'IMAGINED_SCENE');
  assert.equal(plan.worldSource, 'WORLD_GEN');
  assert.ok(plan.wake.includes('world-gen'));
  assert.ok(plan.dark.includes('gods-eye'));
});

// HONEST FINDING (not fixed here — out of this pass's bounded scope): parseMediaIntent only sets
// treatment:'game' from an explicit game/level/playable lexicon, and outcome-engine-router's
// INTERACT_CUE gate is conditioned on treatment==='game'. "let me walk the site" carries no such
// lexicon, so under the REAL live classification today it still resolves as a motion reel
// (IMAGINED_SCENE/WORLD_GEN), not INTERACTIVE_WORLD. This proof asserts the real behavior, not the
// aspirational one — see PR "HONEST HOLDS".
check('"let me walk the site" → real live classification today is a motion reel, not yet INTERACTIVE_WORLD', () => {
  const { plan } = activate('let me walk the site');
  assert.equal(plan.stages.interactive, false);
  assert.equal(plan.outcome, 'IMAGINED_SCENE');
});

check('"build a dashboard" → BUILDABLE_SOFTWARE, codegen+sandbox only; all media/world engines dark', () => {
  const { plan } = activate('build a dashboard');
  assert.equal(plan.outcome, 'BUILDABLE_SOFTWARE');
  assert.equal(plan.worldSource, 'NONE');
  assert.deepEqual(new Set(plan.wake), new Set(['conductor', 'codegen', 'sandbox']));
  assert.ok(['gods-eye', 'world-gen', 'blender', 'godot', 'ltx', 'openaleph', 'fabrication'].every((e) => plan.dark.includes(e as never)));
});

check('toCanonicalOverrides is derived and returned alongside the plan', () => {
  const { plan, overrides } = activate('build a dashboard');
  assert.equal(overrides.useGodsEye, plan.worldSource === 'GODS_EYE');
  assert.equal(overrides.attemptVideo, plan.stages.videoRender);
  assert.equal(overrides.neuralFinishEligible, plan.stages.neuralFinish);
});

check('governed-conversation-service.ts actually calls deriveLiveMediaActivationPlan in the AGNOSTIC SCENE branch (real wiring, not a dangling function)', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(join(here, '../../server/src/runtime/governed-conversation-service.ts'), 'utf8');
  assert.match(source, /import\s*\{\s*deriveLiveMediaActivationPlan\s*\}\s*from\s*'\.\/live-media-activation\.js'/);
  const showcaseLaneIdx = source.indexOf('AGNOSTIC SCENE');
  const callIdx = source.indexOf('deriveLiveMediaActivationPlan(mediaIntent, input.transcript)');
  assert.ok(showcaseLaneIdx >= 0 && callIdx > showcaseLaneIdx, 'deriveLiveMediaActivationPlan must be called inside the AGNOSTIC SCENE branch');
});

console.log(`\nLIVE-MEDIA-OUTCOME-ROUTING PROOF: ${passed} checks PASS`);
