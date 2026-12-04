#!/usr/bin/env tsx
// CANONICAL MEDIA PLAN — proof of the construction-first conductor's deterministic PLAN half, with NO real
// render. Exercises the broadened constructible scene vocabulary, the deterministic backdrop massing, the
// per-engine heavy-slot arbitration (Tier-2 hold vs Tier-1 run), and the two-stage honest neural-finish
// HOLD (no weights → CONFIG_HOLD; weights but no RAM → CONFIG_HOLD; weights + RAM → READY).
//
// fails-before/passes-after: canonical-media-plan.ts (planCanonicalMediaPipeline, classifyScene,
// buildConstructionMassing, SCENE_VOCABULARY) did not exist before this change, so this proof could not
// import, let alone pass; after it, every check below is satisfied. Pure + hermetic: no DB, no network, no
// Blender/Godot/ffmpeg — the plan is computed on any host exactly as the runner would compute it.

import { createResultsHarness } from '../meta-governance/setup.js';
import {
  planCanonicalMediaPipeline,
  classifyScene,
  buildConstructionMassing,
  SCENE_VOCABULARY,
  CANONICAL_ORDER,
  CANONICAL_MEDIA_PLAN_VERSION,
  type CanonicalMediaPlanInputs,
  type SceneSetting,
} from '../../server/src/runtime/canonical-media-plan.js';
import { parseMediaIntent } from '../../server/src/runtime/media-intent.js';
import type { SovereignVideoAdapterId, VideoComputeNode } from '../../server/src/runtime/sovereign-video-engine.js';

const h = createResultsHarness('CANONICAL MEDIA PLAN (deterministic conductor plan/sequence, no render)');
h.start();

// A calibrated reserve so heavy-slot arbitration in the proof is independent of the host's env.
const RESERVE = { reserveMb: 1536 };

function node(materialized: SovereignVideoAdapterId[] = []): VideoComputeNode {
  return {
    nodeId: 'test-node',
    platform: 'darwin',
    memoryGb: 8,
    gpuKind: 'MPS',
    gpuMemoryGb: 8,
    installedAdapters: ['LTX_VIDEO'],
    materializedAdapters: materialized,
  };
}

function inputs(over: Partial<CanonicalMediaPlanInputs> & { transcript: string }): CanonicalMediaPlanInputs {
  return {
    tenantId: 'proof',
    attemptRoundTrip: true,
    attemptVideo: true,
    hasGeoEvidence: false,
    node: node(),
    freeMb: 8000,
    idleModelFootprintMb: 0,
    thresholds: RESERVE,
    ...over,
  };
}

function main(): void {
  // ── PLAN-01: the broadened constructible vocabulary classifies distinct settings ───────────────────
  const cases: Array<[string, SceneSetting]> = [
    ['a drone shot of a downtown city skyline at night', 'urban_city'],
    ['a person doing parkour across a rooftop', 'rooftop_parkour'],
    ['a boxing match inside a packed arena', 'arena_stadium'],
    ['a walkthrough of a factory floor with heavy machinery', 'industrial_yard'],
    ['a mountain switchback trail climbing to the peak', 'mountain_terrain'],
    ['a sailboat on the ocean near the harbor', 'water_coast'],
    ['a quiet forest with tall trees and a grove', 'forest_nature'],
    ['a lone figure crossing an open desert of sand dunes', 'desert_open'],
    ['an interior kitchen of a modern apartment', 'interior_room'],
    ['a race car on a highway circuit', 'road_transit'],
    ['a product turntable on a pedestal in a showroom', 'showroom_product'],
    ['abcxyz nonsense with no scene words', 'abstract_void'],
  ];
  const classified = cases.map(([t]) => classifyScene(parseMediaIntent(t)).setting);
  const distinct = new Set(classified);
  const eachMatches = cases.every(([, want], i) => classified[i] === want);
  h.check('PLAN-01 broadened vocabulary: each prompt maps to its expected setting',
    eachMatches, cases.map(([t, want], i) => `${classified[i] === want ? 'ok' : `WANT ${want} GOT ${classified[i]} <${t.slice(0, 24)}>`}`).join(' | '));
  h.check('PLAN-01b vocabulary is genuinely broad (>= 10 distinct settings, well past the original 3 archetypes)',
    distinct.size >= 10, `${distinct.size} distinct settings from ${cases.length} prompts`);
  h.check('PLAN-01c every vocabulary entry rides one of the three playable archetypes',
    SCENE_VOCABULARY.every((e) => ['parkour', 'arena', 'showroom'].includes(e.archetype)),
    `${SCENE_VOCABULARY.length} vocabulary entries`);

  // ── PLAN-02: massing is deterministic, bounded, setting-shaped, and Blender-worker valid ───────────
  const cityA = buildConstructionMassing('urban_city', 'a downtown skyline');
  const cityB = buildConstructionMassing('urban_city', 'a downtown skyline');
  const arena = buildConstructionMassing('arena_stadium', 'a boxing match');
  const sameSeedIdentical = JSON.stringify(cityA) === JSON.stringify(cityB);
  const differsBySetting = JSON.stringify(cityA) !== JSON.stringify(arena);
  const bounded = cityA.length > 0 && cityA.length <= 28 && arena.length > 0 && arena.length <= 28;
  const validShape = [...cityA, ...arena].every((o) =>
    ['cube', 'sphere', 'cylinder', 'cone'].includes(o.kind) &&
    Array.isArray(o.position) && o.position.length === 3 && o.position.every((n) => Number.isFinite(n)) &&
    Array.isArray(o.scale) && o.scale.length === 3 &&
    Array.isArray(o.color) && o.color.length === 3);
  h.check('PLAN-02 massing is deterministic (same setting+subject → identical geometry)', sameSeedIdentical, `city=${cityA.length} objects`);
  h.check('PLAN-02b massing differs by setting (a city is not an arena)', differsBySetting, '');
  h.check('PLAN-02c massing is bounded and setting-shaped', bounded, `city=${cityA.length} arena=${arena.length}`);
  h.check('PLAN-02d every massing object is a valid Blender-worker object', validShape, '');
  h.check('PLAN-02e a city constructs towers, an arena constructs seating',
    cityA.some((o) => o.name.startsWith('tower-')) && arena.some((o) => o.name.startsWith('seat-')), '');

  // ── PLAN-03: the plan runs the canonical order in full, each stage tagged with its engine ──────────
  const plan = planCanonicalMediaPipeline(inputs({ transcript: 'a cinematic drone shot of a downtown city skyline' }));
  h.check('PLAN-03 plan runs every canonical stage in the pinned order',
    JSON.stringify(plan.order) === JSON.stringify([...CANONICAL_ORDER]) && plan.order.length === 7, plan.order.join(' → '));
  h.check('PLAN-03b every stage carries a real engine label', plan.stages.every((s) => s.engine.length > 0), '');
  h.check('PLAN-03c scene stage reports the constructed count matching the massing',
    plan.scene.plannedMassingCount === plan.scene.massing.length && plan.scene.plannedMassingCount > 0,
    `setting=${plan.scene.setting} massing=${plan.scene.plannedMassingCount}`);
  h.check('PLAN-03d plan version is stamped', plan.planVersion === CANONICAL_MEDIA_PLAN_VERSION, plan.planVersion);
  // Regression guard (the vocabulary→summary typo rendered "(undefined)" in stage details + the scene descriptor):
  h.check('PLAN-03e no stage detail leaks "undefined" (scene summary populated, not the vocabulary typo)',
    plan.stages.every((s) => !String((s as { detail?: unknown }).detail ?? '').includes('undefined')),
    plan.stages.map((s) => (s as { detail?: unknown }).detail).filter(Boolean).join(' | '));
  h.check('PLAN-03f scene descriptor carries a real summary string, not undefined',
    typeof plan.scene.vocabulary === 'string' && plan.scene.vocabulary.length > 0 && !plan.scene.vocabulary.includes('undefined'),
    String(plan.scene.vocabulary));

  // ── PLAN-04: engine arbitration is driven by the shared heavy slot ─────────────────────────────────
  const tight = planCanonicalMediaPipeline(inputs({ transcript: 'a city skyline', freeMb: 200 }));
  const roomy = planCanonicalMediaPipeline(inputs({ transcript: 'a city skyline', freeMb: 64000 }));
  const heavyStages = new Set(['blender_godot_roundtrip', 'video_render', 'neural_finish']);
  const tightAllTier2 = tight.stages.filter((s) => heavyStages.has(s.stage)).every((s) => s.arbitration?.tier === 'tier2');
  const roomyAllTier1 = roomy.stages.filter((s) => heavyStages.has(s.stage)).every((s) => s.arbitration?.tier === 'tier1');
  h.check('PLAN-04 constrained box → every heavy engine must HOLD the shared slot (Tier-2)', tightAllTier2,
    tight.stages.filter((s) => heavyStages.has(s.stage)).map((s) => `${s.stage}:${s.arbitration?.tier}`).join(' '));
  h.check('PLAN-04b roomy box → every heavy engine runs Tier-1 without touching the slot', roomyAllTier1,
    roomy.stages.filter((s) => heavyStages.has(s.stage)).map((s) => `${s.stage}:${s.arbitration?.tier}`).join(' '));
  h.check('PLAN-04c light stages never claim an arbitration decision',
    plan.stages.filter((s) => !heavyStages.has(s.stage)).every((s) => s.arbitration === null), '');

  // ── PLAN-05: honest neural-finish HOLD is two-stage (weights, then capacity) ───────────────────────
  const noWeights = planCanonicalMediaPipeline(inputs({ transcript: 'a city skyline', node: node([]), freeMb: 64000 }));
  const weightsRoomy = planCanonicalMediaPipeline(inputs({ transcript: 'a city skyline', node: node(['LTX_VIDEO']), freeMb: 64000 }));
  const weightsTight = planCanonicalMediaPipeline(inputs({ transcript: 'a city skyline', node: node(['LTX_VIDEO']), freeMb: 200, idleModelFootprintMb: 0 }));

  h.check('PLAN-05 no materialized weights → CONFIG_HOLD with weightHold set (never a fabricated READY)',
    noWeights.neuralFinish.state === 'CONFIG_HOLD' && noWeights.neuralFinish.weightHold === true && noWeights.neuralFinish.capacityHold === false,
    noWeights.neuralFinish.note.slice(0, 70));
  h.check('PLAN-05b weights materialized AND RAM available → READY (small LTX lane genuinely usable)',
    weightsRoomy.neuralFinish.state === 'READY' && weightsRoomy.neuralFinish.weightHold === false && weightsRoomy.neuralFinish.capacityHold === false,
    `${weightsRoomy.neuralFinish.state} adapter=${weightsRoomy.neuralFinish.adapter}`);
  h.check('PLAN-05c weights materialized but RAM could never fit → CONFIG_HOLD via capacityHold (no silent downgrade)',
    weightsTight.neuralFinish.state === 'CONFIG_HOLD' && weightsTight.neuralFinish.weightHold === false && weightsTight.neuralFinish.capacityHold === true,
    weightsTight.neuralFinish.note.slice(0, 70));
  h.check('PLAN-05d the neural_finish stage decision matches the plan honesty (run only when READY)',
    weightsRoomy.stages.find((s) => s.stage === 'neural_finish')?.decision === 'run' &&
    noWeights.stages.find((s) => s.stage === 'neural_finish')?.decision === 'hold', '');

  // ── PLAN-06: skipped engines are honestly recorded as holds, not runs ──────────────────────────────
  const skips = planCanonicalMediaPipeline(inputs({ transcript: 'a city skyline', attemptRoundTrip: false, attemptVideo: false }));
  const rt = skips.stages.find((s) => s.stage === 'blender_godot_roundtrip');
  const vid = skips.stages.find((s) => s.stage === 'video_render');
  h.check('PLAN-06 attemptRoundTrip/attemptVideo=false → those stages decision=skip, arbitration=null',
    rt?.decision === 'skip' && rt?.arbitration === null && vid?.decision === 'skip' && vid?.arbitration === null, '');
  h.check('PLAN-06b holds list surfaces every non-run stage up front',
    skips.holds.includes('blender_godot_roundtrip:skip') && skips.holds.includes('video_render:skip'), skips.holds.join(' '));

  // ── PLAN-07: the plan is pure and deterministic (no Date.now, no host randomness) ──────────────────
  const p1 = planCanonicalMediaPipeline(inputs({ transcript: 'a person doing parkour across a rooftop in New York' }));
  const p2 = planCanonicalMediaPipeline(inputs({ transcript: 'a person doing parkour across a rooftop in New York' }));
  h.check('PLAN-07 identical inputs → byte-identical plan (deterministic, render-free)',
    JSON.stringify(p1) === JSON.stringify(p2), '');

  h.finish();
}

main();
