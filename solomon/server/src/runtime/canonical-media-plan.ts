// CANONICAL MEDIA PLAN — the deterministic PLAN half of the construction-first conductor.
//
// canonical-media-pipeline.ts RUNS the engines (real Blender/Godot/ffmpeg spawns, real .mp4/.glb). This
// module OWNS the sequence those spawns follow: it parses the intent, classifies the scene into a
// constructible SETTING, assembles the deterministic backdrop massing for that setting, arbitrates each
// heavy engine through the shared heavy slot (Tier-2 vs Tier-1 by estimated RAM spike), and states an
// honest neural-finish HOLD when the weights are absent or could never fit on this box.
//
// It is PURE and dependency-light on purpose — it imports only the pure decision functions (heavy-slot
// sizing, sovereign-video weight resolution, the intent parser) and NONE of the render stack (no Blender,
// no Godot, no God's Eye, no titan producer). That is what makes the conductor's plan/sequence unit-provable
// on any host with no real render: the same plan is computed whether or not this box can spawn an engine.
//
// SMALL-HARDWARE DOCTRINE lives here as CODE: the constructible vocabulary is the 8GB path (deterministic
// geometry, zero neural weights), and the neural finish is planned honestly — READY only when a real
// adapter runtime is materialized AND a preview-tier RAM spike could genuinely fit even after a full idle
// eviction; a truthful CONFIG_HOLD otherwise, never a silent downgrade or a fabricated READY.

import { createHash } from 'node:crypto';
import { parseMediaIntent, type MediaIntent } from './media-intent.js';
import {
  HEAVY_JOB_RAM_ESTIMATES_MB,
  availableHeavyHeadroomMb,
  isTier2HeavyJob,
  planPreviewNeuralFinishCapacity,
  resolveHeavySlotThresholds,
  type HeavySlotThresholds,
} from './heavy-slot-manager.js';
import {
  planVideoProduction,
  type SovereignVideoAdapterId,
  type SovereignVideoTask,
  type VideoComputeNode,
  type VideoProductionPlan,
} from './sovereign-video-engine.js';
import type { GameWorldArchetype } from '../spatial/game-world-generator.js';
import type { WorkerObject } from './scene-media-producer.js';

export const CANONICAL_MEDIA_PLAN_VERSION = 'solomon-canonical-media-plan-v1' as const;

// ── The canonical stage sequence — OWNED here, the runner executes it in this exact order ─────────────
// Same topology pinned by spatial-twin-pipeline.ts / media-intent.ts / goal-decomposer.ts /
// production-jobs.ts / engine-tandem-runtime.ts: intent → evidence → scene → Blender⇄Godot → video →
// neural finish → commit.
export type PipelineStageName =
  | 'intent'
  | 'evidence'
  | 'scene_graph'
  | 'blender_godot_roundtrip'
  | 'video_render'
  | 'neural_finish'
  | 'evidence_commit';

export const CANONICAL_ORDER: readonly PipelineStageName[] = [
  'intent',
  'evidence',
  'scene_graph',
  'blender_godot_roundtrip',
  'video_render',
  'neural_finish',
  'evidence_commit',
] as const;

// Which engine's defined work path each stage rides — recorded so a sealed commit names the real
// producer, never a generic "media" claim.
export const CANONICAL_STAGE_ENGINE: Record<PipelineStageName, string> = {
  intent: 'media-intent (parseMediaIntent)',
  evidence: "gods-eye (acquireGeospatialEvidence) | scene-context",
  scene_graph: 'game-world-generator (generateGameWorld) + construction-vocabulary massing',
  blender_godot_roundtrip: 'render-mesh cluster (Blender⇄Godot)',
  video_render: 'titan animation lane (Godot Movie Maker → h264)',
  neural_finish: 'sovereign-video (LTX/Wan) planner',
  evidence_commit: 'evidence-graph (hash-sealed manifest)',
};

// ── CONSTRUCTIBLE SCENE VOCABULARY ────────────────────────────────────────────────────────────────────
// The set of real-world SETTINGS the construction-first path can deterministically build backdrop geometry
// for, WITHOUT any generative weights. Each entry maps a family of subject cues to (a) one of the three
// archetypes generateGameWorld actually supports (the playable core), and (b) a distinct massing profile so
// the scene reads as that place at a glance instead of a generic void. Broadening this table is what lets a
// far wider range of prompts ("a mountain switchback", "a harbor at dusk", "a factory floor") construct a
// meaningful scene rather than every non-parkour/arena prompt collapsing to a bare showroom.

export type SceneSetting =
  | 'rooftop_parkour'
  | 'arena_stadium'
  | 'industrial_yard'
  | 'mountain_terrain'
  | 'water_coast'
  | 'forest_nature'
  | 'desert_open'
  | 'interior_room'
  | 'road_transit'
  | 'urban_city'
  | 'showroom_product'
  | 'abstract_void';

interface SceneVocabularyEntry {
  setting: SceneSetting;
  match: RegExp;
  /** The generateGameWorld archetype this setting rides (one of the three supported playable cores). */
  archetype: GameWorldArchetype;
  /** Human description of what actually gets constructed for this setting. */
  summary: string;
}

// Ordered by specificity — the first match wins, so a "city street" resolves to the transit corridor
// before the generic skyline, and an explicit "parkour"/"arena" cue beats a bare "building".
export const SCENE_VOCABULARY: readonly SceneVocabularyEntry[] = [
  { setting: 'rooftop_parkour', match: /\b(?:parkour|free[-\s]?run\w*|traceur|rooftop\w*|roof[-\s]?top\w*|vault\w*|clamber\w*|ledge\w*)\b/i, archetype: 'parkour', summary: 'staggered rooftop platforms + ledges' },
  { setting: 'arena_stadium', match: /\b(?:arena|stadium\w*|colosseum|coliseum|amphitheat\w*|\bring\b|\bdojo\b|battle\w*|\bfight\w*|combat\w*|\bduel\w*|\bmatch\b)\b/i, archetype: 'arena', summary: 'tiered bowl seating around a floor' },
  { setting: 'industrial_yard', match: /\b(?:factory\w*|warehouse\w*|industrial\w*|refiner\w*|\bplant\b|\brig\b|foundr\w*|shipyard\w*|\bdock\w*|scaffold\w*|construction\s*site)\b/i, archetype: 'arena', summary: 'blocky machinery + gantry stacks' },
  { setting: 'mountain_terrain', match: /\b(?:mountain\w*|\bhill\w*|\bcliff\w*|canyon\w*|valley\w*|\bridge\w*|\bpeak\w*|\balp\w*|plateau\w*|switchback\w*)\b/i, archetype: 'parkour', summary: 'rising terraced ridgeline' },
  { setting: 'water_coast', match: /\b(?:ocean\w*|\bsea\b|beach\w*|coast\w*|shore\w*|\blake\w*|\briver\w*|harbou?r\w*|marina\w*|\bpier\b|waterfront\w*|\bbay\b)\b/i, archetype: 'showroom', summary: 'flat water plane + low horizon massing' },
  { setting: 'forest_nature', match: /\b(?:forest\w*|\bwood\w*|\btree\w*|jungle\w*|\bgrove\w*|nature\b|\bpark\b|meadow\w*|garden\w*|orchard\w*)\b/i, archetype: 'showroom', summary: 'clustered organic pillars (tree massing)' },
  { setting: 'desert_open', match: /\b(?:desert\w*|\bdune\w*|\bsand\w*|wasteland\w*|\bmesa\b|badland\w*|\bdust\w*)\b/i, archetype: 'showroom', summary: 'sparse low dunes on open ground' },
  { setting: 'interior_room', match: /\b(?:interior\w*|indoor\w*|\broom\b|office\w*|kitchen\w*|\bhall\w*|studio\w*|lobby\w*|cabin\w*|apartment\w*|\bstore\b|\bshop\b)\b/i, archetype: 'showroom', summary: 'enclosing walls + ceiling frame' },
  { setting: 'road_transit', match: /\b(?:road\w*|highway\w*|street\w*|avenue\w*|\btrack\b|\brace\w*|circuit\w*|\blane\b|\bpath\w*|\bbridge\w*|tunnel\w*)\b/i, archetype: 'parkour', summary: 'linear corridor with side barriers' },
  { setting: 'urban_city', match: /\b(?:\bcity\b|cities|downtown\w*|skyline\w*|urban\w*|metropoli\w*|building\w*|\btower\w*|skyscraper\w*|\bblock\w*|district\w*)\b/i, archetype: 'parkour', summary: 'gridded tower massing (skyline)' },
  { setting: 'showroom_product', match: /\b(?:showroom\w*|galler\w*|display\w*|product\s*shot|pedestal\w*|turntable\w*|catalog\w*|exhibit\w*)\b/i, archetype: 'showroom', summary: 'pedestal ring + soft studio walls' },
];

const SETTING_SUMMARY: Record<SceneSetting, string> = {
  rooftop_parkour: 'staggered rooftop platforms + ledges',
  arena_stadium: 'tiered bowl seating around a floor',
  industrial_yard: 'blocky machinery + gantry stacks',
  mountain_terrain: 'rising terraced ridgeline',
  water_coast: 'flat water plane + low horizon massing',
  forest_nature: 'clustered organic pillars (tree massing)',
  desert_open: 'sparse low dunes on open ground',
  interior_room: 'enclosing walls + ceiling frame',
  road_transit: 'linear corridor with side barriers',
  urban_city: 'gridded tower massing (skyline)',
  showroom_product: 'pedestal ring + soft studio walls',
  abstract_void: 'minimal neutral backdrop',
};

/** Classify a parsed intent into a constructible SETTING + the archetype it rides. Deterministic and pure:
 *  the same subject always yields the same setting. Falls back to the intent's own archetype hint, then to
 *  a neutral void — never throws, never invents a setting it cannot construct. */
export function classifyScene(intent: MediaIntent): { setting: SceneSetting; archetype: GameWorldArchetype; summary: string } {
  // Match on the SUBJECT itself (the real thing to depict). The intent's own archetype hint is deliberately
  // NOT folded into the matched text: it is a coarse label the parser already inferred (e.g. "climbing" →
  // 'parkour'), and letting that word match the vocabulary would shadow the subject's own, more specific
  // setting cues (a "mountain switchback" would wrongly read as rooftop parkour). The hint is honored ONLY
  // as the fallback below, when the subject carried no setting keyword of its own.
  const text = intent.subject;
  for (const entry of SCENE_VOCABULARY) {
    if (entry.match.test(text)) return { setting: entry.setting, archetype: entry.archetype, summary: entry.summary };
  }
  // No setting keyword matched — honor an explicit archetype hint the intent parser already resolved.
  if (intent.archetype === 'parkour') return { setting: 'rooftop_parkour', archetype: 'parkour', summary: SETTING_SUMMARY.rooftop_parkour };
  if (intent.archetype === 'arena') return { setting: 'arena_stadium', archetype: 'arena', summary: SETTING_SUMMARY.arena_stadium };
  if (intent.archetype === 'showroom' || intent.treatment === 'promo') return { setting: 'showroom_product', archetype: 'showroom', summary: SETTING_SUMMARY.showroom_product };
  return { setting: 'abstract_void', archetype: 'showroom', summary: SETTING_SUMMARY.abstract_void };
}

// ── Deterministic backdrop massing ────────────────────────────────────────────────────────────────────
type Vec3 = [number, number, number];
const COLOR: Record<string, Vec3> = {
  tower: [0.10, 0.12, 0.18],
  seat: [0.14, 0.10, 0.08],
  metal: [0.22, 0.23, 0.25],
  terrain: [0.12, 0.16, 0.10],
  water: [0.06, 0.15, 0.22],
  foliage: [0.06, 0.14, 0.07],
  sand: [0.30, 0.26, 0.16],
  wall: [0.16, 0.16, 0.18],
  barrier: [0.18, 0.15, 0.10],
  pedestal: [0.19, 0.20, 0.25],
  context: [0.05, 0.07, 0.11],
};

function seedFromSubject(seed: string): number {
  return createHash('sha256').update(seed).digest().readUInt32LE(0);
}

/** Small deterministic PRNG (mulberry32) — same family as game-world-generator, so massing is reproducible. */
function rng(seed: number): () => number {
  let state = seed >>> 0 || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const MAX_MASSING = 28;

/**
 * Build the deterministic backdrop massing for a SETTING as Blender-worker objects. Pure and reproducible
 * (seeded off the subject), bounded to MAX_MASSING objects, and shaped so each setting reads distinctly —
 * towers for a city, a tiered bowl for an arena, terraced ridges for a mountain, and so on. This is the
 * constructible vocabulary made concrete: zero neural weights, real geometry the Blender lane can render.
 */
export function buildConstructionMassing(setting: SceneSetting, subject: string): WorkerObject[] {
  const rand = rng(seedFromSubject(`${setting}|${subject}`));
  const objs: WorkerObject[] = [];
  const push = (kind: WorkerObject['kind'], name: string, position: Vec3, scale: Vec3, color: Vec3): void => {
    if (objs.length < MAX_MASSING) objs.push({ kind, name, position, scale, color });
  };
  switch (setting) {
    case 'urban_city':
      for (let i = 0; i < 12; i++) {
        const gx = -18 + (i % 4) * 12 + rand() * 2;
        const gy = 13 + Math.floor(i / 4) * 9;
        const h = 8 + Math.floor(rand() * 14);
        push('cube', `tower-${i}`, [gx, gy, h / 2], [3.2, 3.2, h], COLOR.tower);
      }
      break;
    case 'rooftop_parkour':
      for (let i = 0; i < 9; i++) {
        const gx = -14 + i * 3.4;
        const gy = 10 + (i % 3) * 4;
        const h = 3 + (i % 4) * 2 + rand() * 1.5;
        push('cube', `rooftop-${i}`, [gx, gy, h / 2], [2.6, 2.6, h], COLOR.tower);
      }
      break;
    case 'arena_stadium':
      for (let tier = 0; tier < 4; tier++) {
        const radius = 9 + tier * 3;
        const count = 6 + tier * 2;
        for (let s = 0; s < count && objs.length < MAX_MASSING; s++) {
          const a = (s / count) * Math.PI * 2;
          push('cube', `seat-${tier}-${s}`, [Math.cos(a) * radius, 12 + Math.sin(a) * radius * 0.6, 1 + tier * 1.6], [2.1, 2.1, 1.2 + tier * 0.4], COLOR.seat);
        }
      }
      break;
    case 'industrial_yard':
      for (let i = 0; i < 10; i++) {
        const gx = -16 + (i % 5) * 8;
        const gy = 11 + Math.floor(i / 5) * 7;
        const h = 4 + Math.floor(rand() * 8);
        push(i % 3 === 0 ? 'cylinder' : 'cube', `machine-${i}`, [gx, gy, h / 2], [2.4, 2.4, h], COLOR.metal);
      }
      break;
    case 'mountain_terrain':
      for (let ring = 0; ring < 5; ring++) {
        const count = 4 + ring;
        for (let s = 0; s < count && objs.length < MAX_MASSING; s++) {
          const gx = -18 + s * (36 / Math.max(1, count - 1));
          push('cone', `ridge-${ring}-${s}`, [gx, 16 + ring * 5, ring * 2.4], [4 + ring, 4 + ring, 4 + ring * 3], COLOR.terrain);
        }
      }
      break;
    case 'water_coast':
      push('cube', 'water-plane', [0, 20, -0.3], [46, 30, 0.4], COLOR.water);
      for (let i = 0; i < 6; i++) push('cube', `horizon-${i}`, [-18 + i * 7, 34, 1.5], [3, 1.6, 2 + rand() * 2], COLOR.context);
      break;
    case 'forest_nature':
      for (let i = 0; i < 14; i++) {
        const gx = -18 + rand() * 36;
        const gy = 9 + rand() * 24;
        const h = 4 + rand() * 5;
        push('cylinder', `trunk-${i}`, [gx, gy, h / 2], [0.9, 0.9, h], COLOR.foliage);
      }
      break;
    case 'desert_open':
      for (let i = 0; i < 8; i++) push('sphere', `dune-${i}`, [-18 + i * 5, 14 + (i % 2) * 8, 0.6], [5 + rand() * 3, 4, 1.4], COLOR.sand);
      break;
    case 'interior_room':
      push('cube', 'wall-back', [0, 20, 4], [30, 0.6, 8], COLOR.wall);
      push('cube', 'wall-left', [-15, 10, 4], [0.6, 22, 8], COLOR.wall);
      push('cube', 'wall-right', [15, 10, 4], [0.6, 22, 8], COLOR.wall);
      push('cube', 'ceiling', [0, 12, 8.2], [30, 22, 0.5], COLOR.wall);
      break;
    case 'road_transit':
      push('cube', 'roadbed', [0, 14, -0.2], [8, 34, 0.3], COLOR.context);
      for (let i = 0; i < 8; i++) {
        push('cube', `barrier-l-${i}`, [-5, 2 + i * 4, 0.8], [0.6, 1.6, 1.6], COLOR.barrier);
        push('cube', `barrier-r-${i}`, [5, 2 + i * 4, 0.8], [0.6, 1.6, 1.6], COLOR.barrier);
      }
      break;
    case 'showroom_product':
      push('cylinder', 'pedestal', [0, 8, 0.5], [3, 3, 1], COLOR.pedestal);
      push('cube', 'studio-back', [0, 16, 5], [22, 0.6, 10], COLOR.wall);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        push('cube', `soft-${i}`, [Math.cos(a) * 8, 8 + Math.sin(a) * 6, 3], [1.4, 1.4, 6], COLOR.context);
      }
      break;
    case 'abstract_void':
    default:
      for (let b = 0; b < 7; b++) push('cube', `context-${b}`, [-16 + b * 5, 13 + (b % 2) * 5, 6.5], [2.3, 2.3, 7 + (b % 3) * 2.5], COLOR.context);
      break;
  }
  return objs;
}

// ── The plan ──────────────────────────────────────────────────────────────────────────────────────────
export type StageDecision = 'run' | 'skip' | 'hold' | 'degrade';

export interface StageArbitration {
  /** Tier-2 = the estimated RAM spike exceeds available headroom, so it MUST hold the shared heavy slot;
   *  Tier-1 = it fits comfortably and runs without ever touching the slot. */
  tier: 'tier1' | 'tier2';
  estimatedRamMb: number;
  headroomMb: number;
  note: string;
}

export interface PlannedStage {
  stage: PipelineStageName;
  engine: string;
  decision: StageDecision;
  /** Present only for the heavy engine stages (round-trip, video, neural finish). */
  arbitration: StageArbitration | null;
  detail: string;
}

export interface CanonicalMediaPlan {
  planVersion: typeof CANONICAL_MEDIA_PLAN_VERSION;
  intent: MediaIntent;
  scene: {
    setting: SceneSetting;
    archetype: GameWorldArchetype;
    vocabulary: string;
    plannedMassingCount: number;
    massing: WorkerObject[];
  };
  order: PipelineStageName[];
  stages: PlannedStage[];
  neuralFinish: {
    state: VideoProductionPlan['state'];
    adapter: SovereignVideoAdapterId | null;
    /** No materialized weights on the node (planVideoProduction returned CONFIG_HOLD). */
    weightHold: boolean;
    /** Weights ARE materialized, but a preview-tier RAM spike could never fit even after a full eviction. */
    capacityHold: boolean;
    note: string;
  };
  /** Every stage that will NOT run as a full DONE — the honest gaps, surfaced up front. */
  holds: string[];
}

export interface CanonicalMediaPlanInputs {
  transcript: string;
  tenantId?: string;
  attemptRoundTrip?: boolean;
  attemptVideo?: boolean;
  /** Real geo evidence is available for the evidence stage (else a truthful scene-context node). */
  hasGeoEvidence?: boolean;
  /** The compute node the neural-finish weight/adapter resolution is planned against. */
  node: VideoComputeNode;
  /** Live free RAM (MB) to size heavy-slot arbitration against. */
  freeMb: number;
  /** RAM (MB) an idle-resident model would release if evicted; 0 when none is resident. */
  idleModelFootprintMb?: number;
  thresholds?: HeavySlotThresholds;
}

/**
 * Compute the full deterministic conductor plan for a media request — the sequence, the constructible
 * scene, the per-engine heavy-slot arbitration, and the honest neural-finish state — WITHOUT running any
 * real render. This is the single source of truth the runner in canonical-media-pipeline.ts follows.
 */
export function planCanonicalMediaPipeline(inputs: CanonicalMediaPlanInputs): CanonicalMediaPlan {
  const thresholds = inputs.thresholds ?? resolveHeavySlotThresholds();
  const headroomMb = availableHeavyHeadroomMb(inputs.freeMb, thresholds);
  const intent = parseMediaIntent(inputs.transcript);
  const scene = classifyScene(intent);
  const massing = buildConstructionMassing(scene.setting, intent.subject);

  const attemptRoundTrip = inputs.attemptRoundTrip !== false;
  const attemptVideo = inputs.attemptVideo !== false;

  const arbitrationFor = (estimatedRamMb: number): StageArbitration => {
    const tier2 = isTier2HeavyJob(estimatedRamMb, inputs.freeMb, thresholds);
    return {
      tier: tier2 ? 'tier2' : 'tier1',
      estimatedRamMb,
      headroomMb,
      note: tier2
        ? `~${estimatedRamMb}MB spike exceeds ~${headroomMb}MB headroom — holds the shared heavy slot before running`
        : `~${estimatedRamMb}MB spike fits ~${headroomMb}MB headroom — runs Tier-1 without touching the slot`,
    };
  };

  // ── neural finish: weights first (planVideoProduction), then a real capacity check ────────────────────
  const task: SovereignVideoTask = {
    taskId: `plan-${seedFromSubject(`${inputs.tenantId ?? 'canonical-media'}|${intent.subject}`).toString(16)}`,
    tenantId: String(inputs.tenantId ?? 'canonical-media'),
    operatorId: 'canonical-media-plan',
    operation: 'TEXT_TO_VIDEO',
    prompt: intent.subject,
    controls: [],
    classified: false,
    allowNetwork: false,
    qualityTier: 'PREVIEW',
  };
  const videoPlan = planVideoProduction(task, inputs.node);
  const weightHold = videoPlan.state === 'CONFIG_HOLD';
  const capacity = videoPlan.state === 'READY'
    ? planPreviewNeuralFinishCapacity({
        estimatedRamMb: HEAVY_JOB_RAM_ESTIMATES_MB.ltxPreviewFinish,
        freeMb: inputs.freeMb,
        idleModelFootprintMb: inputs.idleModelFootprintMb ?? 0,
        thresholds,
      })
    : null;
  const capacityHold = Boolean(capacity && !capacity.ok);
  const finishReady = videoPlan.state === 'READY' && !capacityHold;
  const capacityNote = capacity && !capacity.ok
    ? `neural finish (preview tier) needs ~${capacity.estimatedRamMb}MB but at most ~${capacity.maxPossibleHeadroomMb}MB could ever be freed on this box right now (reserve ${capacity.reserveMb}MB) — held honestly, never silently degraded.`
    : undefined;
  const weightNote = videoPlan.state === 'CONFIG_HOLD' ? videoPlan.note : undefined;
  const finishNote = finishReady
    ? `neural finish available on ${inputs.node.nodeId} via ${(videoPlan as { modelProfile?: string }).modelProfile ?? videoPlan.adapter} (materialized: ${inputs.node.materializedAdapters?.join(',') || 'none'})`
    : capacityNote ?? weightNote ?? 'neural finish is unavailable.';

  const roundTripArb = attemptRoundTrip ? arbitrationFor(HEAVY_JOB_RAM_ESTIMATES_MB.blenderVideoOrGlb) : null;
  const videoArb = attemptVideo ? arbitrationFor(HEAVY_JOB_RAM_ESTIMATES_MB.godotRender) : null;
  const finishArb = arbitrationFor(HEAVY_JOB_RAM_ESTIMATES_MB.ltxPreviewFinish);

  const stages: PlannedStage[] = [
    { stage: 'intent', engine: CANONICAL_STAGE_ENGINE.intent, decision: 'run', arbitration: null,
      detail: `subject="${intent.subject.slice(0, 80)}" format=${intent.format} treatment=${intent.treatment}` },
    { stage: 'evidence', engine: CANONICAL_STAGE_ENGINE.evidence, decision: inputs.hasGeoEvidence ? 'run' : 'degrade', arbitration: null,
      detail: inputs.hasGeoEvidence ? "Ronin Atlas live geo evidence" : 'no geo input — truthful scene-context evidence (no fabricated geo pull)' },
    { stage: 'scene_graph', engine: CANONICAL_STAGE_ENGINE.scene_graph, decision: 'run', arbitration: null,
      detail: `setting=${scene.setting} archetype=${scene.archetype} — ${scene.summary}; ${massing.length} massing object(s)` },
    { stage: 'blender_godot_roundtrip', engine: CANONICAL_STAGE_ENGINE.blender_godot_roundtrip, decision: attemptRoundTrip ? 'run' : 'skip', arbitration: roundTripArb,
      detail: attemptRoundTrip ? `6-stage Blender⇄Godot round-trip planned (${roundTripArb?.note})` : 'attemptRoundTrip=false' },
    { stage: 'video_render', engine: CANONICAL_STAGE_ENGINE.video_render, decision: attemptVideo ? 'run' : 'skip', arbitration: videoArb,
      detail: attemptVideo ? `Godot Movie Maker → h264 planned (${videoArb?.note})` : 'attemptVideo=false' },
    { stage: 'neural_finish', engine: CANONICAL_STAGE_ENGINE.neural_finish, decision: finishReady ? 'run' : 'hold', arbitration: finishArb,
      detail: finishReady ? `LTX/Wan finish READY (${videoPlan.adapter}) — ${finishArb.note}` : `CONFIG_HOLD (honest): ${finishNote}` },
    { stage: 'evidence_commit', engine: CANONICAL_STAGE_ENGINE.evidence_commit, decision: 'run', arbitration: null,
      detail: 'hash-sealed manifest of whatever really ran' },
  ];

  const holds = stages.filter((s) => s.decision !== 'run').map((s) => `${s.stage}:${s.decision}`);

  return {
    planVersion: CANONICAL_MEDIA_PLAN_VERSION,
    intent,
    scene: {
      setting: scene.setting,
      archetype: scene.archetype,
      vocabulary: scene.summary,
      plannedMassingCount: massing.length,
      massing,
    },
    order: [...CANONICAL_ORDER],
    stages,
    neuralFinish: {
      state: finishReady ? 'READY' : 'CONFIG_HOLD',
      adapter: videoPlan.adapter,
      weightHold,
      capacityHold,
      note: finishNote,
    },
    holds,
  };
}
