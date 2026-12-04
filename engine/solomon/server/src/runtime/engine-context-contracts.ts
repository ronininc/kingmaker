// ENGINE-CONTEXT CONTRACTS — the per-engine "how to drive it" contract an agent needs to take a generated
// asset and produce a render in a specific engine: import formats, coordinate frame, unit scale, material
// model, camera setup, and the headless render/export command. This is the agnostic, typed lift of the
// engine_adapters/*/agent_context pattern (Blender / Godot / three.js), extended to O3DE.
//
// WHY typed data, not prose: the QA gate (render-asset-qa.ts) needs the target's expected up-axis to catch
// a Blender z-up mesh dropped into y-up Godot before it lands on its side; the render-engine registry
// (render-engine-registry.ts) links each engine row to its contract via `agentContract`. One source of
// truth for the coordinate/units facts that silently break cross-engine round-trips.
//
// This is Solomon's OWN contract, seeded by the same fields the upstream framework exposes — copy-nothing,
// facts verified per engine ([[tss-clean-room-capability-replication]]). Godot/three.js are y-up; Blender
// and O3DE are z-up — that mismatch is exactly what the up_axis QA check exists to catch.

import type { RenderStage, UpAxis } from './render-engine-registry.js';
export type { UpAxis } from './render-engine-registry.js';

export interface EngineContract {
  /** Matches a RenderEngine.id in render-engine-registry.ts. */
  engineId: string;
  label: string;
  /** Asset containers this engine imports directly, best-first. */
  importFormats: string[];
  upAxis: UpAxis;
  handedness: 'right' | 'left';
  /** World units per 1 asset unit (1 = 1 metre; the house convention). */
  unitScale: number;
  materialModel: 'pbr-metal-rough' | 'pbr-spec-gloss' | 'principled-bsdf';
  /** One-line camera-rig contract for a neutral 3/4 hero render. */
  cameraSetup: string;
  /** Honest headless command TEMPLATE to produce a render/export — descriptive, not executed here. */
  renderCommand: string;
  /** Which pipeline stages this contract covers. */
  stages: RenderStage[];
  notes?: string;
}

// Add an engine = add a contract here + a row in render-engine-registry.ts with matching `agentContract`.
export const ENGINE_CONTRACTS: readonly EngineContract[] = [
  {
    engineId: 'godot',
    label: 'Godot 4',
    importFormats: ['glb', 'gltf', 'obj'],
    upAxis: 'y',
    handedness: 'right',
    unitScale: 1,
    materialModel: 'pbr-metal-rough',
    cameraSetup: 'Camera3D at 3/4 front, look_at(mesh.aabb.center); frame so aabb fills ~70% of view',
    renderCommand: 'godot --headless --path <proj> --write-movie <out>.png --quit-after 1 res://<scene>.tscn',
    stages: ['mesh_roundtrip', 'video_render', 'realtime'],
    notes: 'y-up right-handed, −Z forward. Movie Maker writes deterministic frames (Titan h264 lane).',
  },
  {
    engineId: 'blender',
    label: 'Blender',
    importFormats: ['glb', 'gltf', 'fbx', 'obj'],
    upAxis: 'z',
    handedness: 'right',
    unitScale: 1,
    materialModel: 'principled-bsdf',
    cameraSetup: 'Camera to bounds via view_selected; sun + HDRI world; 3/4 hero framing',
    renderCommand: 'blender -b <scene>.blend -E CYCLES -o <out>#### -f <frame>',
    stages: ['mesh_roundtrip', 'video_render'],
    notes: 'z-up right-handed. A glTF import from a y-up engine needs +90° X to stand upright — the up_axis mismatch the QA gate flags.',
  },
  {
    engineId: 'three-webgpu',
    label: 'three.js / WebGPU',
    importFormats: ['glb', 'gltf'],
    upAxis: 'y',
    handedness: 'right',
    unitScale: 1,
    materialModel: 'pbr-metal-rough',
    cameraSetup: 'PerspectiveCamera framed on Box3.setFromObject; OrbitControls target = center',
    renderCommand: 'headless WebGPU render to offscreen canvas -> readPixels -> PNG (ANGLE/Metal on macOS)',
    stages: ['realtime'],
    notes: 'y-up right-handed; glTF native, so a Godot-y-up asset needs no axis conversion. Sovereign shader lane.',
  },
  {
    engineId: 'o3de',
    label: 'Open 3D Engine',
    importFormats: ['fbx', 'gltf'],
    upAxis: 'z',
    handedness: 'right',
    unitScale: 1,
    materialModel: 'pbr-metal-rough',
    cameraSetup: 'Editor camera or AtomSampleViewer; 3/4 hero; Atom PBR + IBL skybox',
    renderCommand: 'Asset Processor ingests fbx/gltf -> Atom renders via editor/headless sampler (x64 linux/win host)',
    stages: ['realtime', 'video_render'],
    notes: 'z-up right-handed. OVERFLOW-ONLY here: no darwin/arm runtime — contract is for a rented x64 GPU host.',
  },
] as const;

const BY_ID = new Map(ENGINE_CONTRACTS.map((c) => [c.engineId, c] as const));

/** Resolve an engine's contract. Honest-null when the engine has no contract yet. */
export function getEngineContract(engineId: string): EngineContract | null {
  return BY_ID.get(engineId) ?? null;
}

/**
 * True when handing an asset authored for `fromEngine` to `toEngine` requires an up-axis conversion.
 * The single fact that silently lays a mesh on its side across a cross-engine round-trip.
 */
export function needsAxisConversion(fromEngine: string, toEngine: string): boolean {
  const a = getEngineContract(fromEngine);
  const b = getEngineContract(toEngine);
  if (!a || !b) return false;
  return a.upAxis !== b.upAxis;
}
