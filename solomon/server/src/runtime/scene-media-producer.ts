// AGNOSTIC SCENE → MEDIA composer. Turns a MediaIntent into a REAL local render by feeding the generated
// scene graph to the Blender lane (cinematic PBR, 3-point lighting, DOF, AgX filmic — sovereign, on-Metal),
// instead of the Godot schematic-box "derived visualization". This is what makes "build a movie scene of a
// person doing parkour in New York" produce a real scene of the SUBJECT rather than a name-card. The
// generative photoreal finish (diffusion) is a SEPARATE, optional pass via the agnostic generative-media
// router — local GPU when present, NIM only as a fallback — so nothing here depends on any cloud.

import { generateGameWorld, type GameWorldArchetype } from '../spatial/game-world-generator.js';
import { produceTitanMediaArtifact, type TitanMediaProductionResult } from './titan-media-production.js';
import type { MediaIntent } from './media-intent.js';
import type { CityScene } from './geospatial-scene-adapter.js';

/** Exported so downstream adapters (e.g. geospatial-scene-adapter.ts) target the SAME Blender
 *  worker shape rather than redefining it — one truth for what the render surface accepts. */
export type WorkerObject = { kind: 'cube' | 'sphere' | 'cylinder' | 'cone'; name: string; position: [number, number, number]; scale: [number, number, number]; color: [number, number, number] };

const PLATFORM: [number, number, number] = [0.19, 0.2, 0.25];
const SUBJECT: [number, number, number] = [0.95, 0.5, 0.12];
const CONTEXT: [number, number, number] = [0.05, 0.07, 0.11];

function vec3(p: unknown): [number, number, number] {
  if (Array.isArray(p)) return [Number(p[0]) || 0, Number(p[1]) || 0, Number(p[2]) || 0];
  if (p && typeof p === 'object') { const o = p as Record<string, unknown>; return [Number(o.x) || 0, Number(o.y) || 0, Number(o.z) || 0]; }
  return [0, 0, 1];
}

/** Map a generated scene graph → the Blender worker's object list, with backdrop massing for depth.
 *  Exported so the canonical-media-pipeline conductor composes the SAME proven scene objects rather
 *  than duplicating the mapping (one lane, one truth).
 *
 *  `opts.backdrop` (default true) appends the generic 7-box context massing. The canonical conductor
 *  passes `backdrop:false` because it supplies its OWN setting-specific massing from the constructible
 *  scene vocabulary (canonical-media-plan.ts) — a city gets towers, an arena a tiered bowl, etc. —
 *  instead of the one generic backdrop, so the additive default stays unchanged for every other caller. */
export function sceneObjectsFrom(worldObjects: Array<Record<string, unknown>>, opts: { backdrop?: boolean } = {}): WorkerObject[] {
  const objs: WorkerObject[] = [];
  for (const [i, o] of worldObjects.entries()) {
    const [x, y, z] = vec3(o.position ?? (o.transform as Record<string, unknown>)?.position ?? o.location);
    const id = String(o.id ?? o.kind ?? '');
    if (id.includes('spawn') || id.includes('goal')) objs.push({ kind: 'sphere', name: 'subject', position: [x, y, (z || 1) + 0.7], scale: [0.5, 0.5, 0.5], color: SUBJECT });
    else objs.push({ kind: 'cube', name: id || `object-${i}`, position: [x, y, z], scale: [1.9, 1.9, 0.35], color: PLATFORM });
  }
  // Backdrop massing so a scene reads with depth instead of floating on a void.
  if (opts.backdrop !== false) {
    for (let b = 0; b < 7; b++) objs.push({ kind: 'cube', name: `context-${b}`, position: [-16 + b * 5, 13 + ((b % 2) * 5), 6.5], scale: [2.3, 2.3, 7 + (b % 3) * 2.5], color: CONTEXT });
  }
  return objs;
}

const ARCHETYPES = new Set<GameWorldArchetype>(['parkour', 'arena', 'showroom']);

/** Render a MediaIntent to a real local artifact via the Blender lane. Fails closed truthfully (no faked mp4).
 *  `opts.objects`, when supplied, IS the GODS_EYE world-source case: a caller that already resolved real
 *  ground-truth geometry (e.g. geospatial-scene-adapter.ts's sceneObjectsFromGeospatial) hands its
 *  WorkerObject[] straight through instead of the synthetic generateGameWorld filling the same
 *  "what does the world look like" slot — additive override, default WORLD_GEN behavior is unchanged. */
/** Optional, off-by-default shader post-process: vetted effect ids composed over the produced still. */
export type ShaderPostOption = { effects: Array<string | { id: string; params?: Record<string, number> }>; quality?: 'preview' | 'standard' | 'realtime' | 'cinematic' };

export async function produceSceneMedia(intent: MediaIntent, opts: { tenantId?: string; width?: number; height?: number; objects?: WorkerObject[]; provenance?: string; shaderPost?: ShaderPostOption } = {}): Promise<TitanMediaProductionResult> {
  const archetype: GameWorldArchetype = intent.archetype && ARCHETYPES.has(intent.archetype as GameWorldArchetype) ? (intent.archetype as GameWorldArchetype) : 'showroom';
  const objects = opts.objects ?? sceneObjectsFrom(
    generateGameWorld({ environmentId: `scene-${Date.now().toString(36)}`, goal: intent.subject, archetype }).graph.objects as unknown as Array<Record<string, unknown>>,
  );
  // Format → producer: motion/video → animated Blender video; model3d → GLB; else a cinematic still. All
  // land on the Blender lane (real render), never the Godot schematic box lane.
  const mediaKind = intent.format === 'model3d' ? '3d_model' : (intent.format === 'motion' || intent.format === 'video') ? 'video' : 'cinematic_still_png';
  // `opts.provenance`, threaded through only when a caller supplied real objects (the GODS_EYE case),
  // carries the evidence's provenance (e.g. 'LIVE_OSM' | 'BOUNDED_FIXTURE') into the Blender request
  // itself, so the render's audit trail shows where the geometry actually came from — never left as an
  // unlabeled objects array indistinguishable from a synthetic WORLD_GEN scene.
  const scene = opts.provenance ? { objects, provenance: opts.provenance } : { objects };
  return produceTitanMediaArtifact({ mediaKind, scene: scene as never, width: opts.width ?? 1280, height: opts.height ?? 720, tenantId: opts.tenantId, shaderPost: opts.shaderPost });
}

/** Render a real place as a still through the Blender `geo_city` preset: real OSM footprints extruded
 *  to true silhouettes at faithful heights, daylight, and an aerial establishing camera framed on the
 *  whole city — the construction-first "reads as a place at a glance" path, not the schematic box list.
 *  Fails closed truthfully (no faked frame) exactly like produceSceneMedia. */
export async function produceCityMedia(
  city: CityScene,
  opts: { tenantId?: string; width?: number; height?: number; provenance?: string; tiles?: Array<{ assetPath: string; matrix?: number[] }>; shaderPost?: ShaderPostOption } = {},
): Promise<TitanMediaProductionResult> {
  const scene = {
    preset: 'geo_city',
    buildings: city.buildings,
    roads: city.roads,
    bounds: city.bounds,
    ...(opts.tiles && opts.tiles.length ? { tiles: opts.tiles } : {}),
    ...(opts.provenance ? { provenance: opts.provenance } : {}),
  };
  return produceTitanMediaArtifact({ mediaKind: 'cinematic_still_png', scene: scene as never, width: opts.width ?? 1600, height: opts.height ?? 900, tenantId: opts.tenantId, shaderPost: opts.shaderPost });
}

/** Export the constructed city as a real .glb (the Blender half of the Blender->Godot flythrough
 *  handoff): the geo_city scene built as geometry and exported via glTF, for Godot to fly through. */
export async function produceCityModel(
  city: CityScene,
  opts: { tenantId?: string; provenance?: string; tiles?: Array<{ assetPath: string; matrix?: number[] }> } = {},
): Promise<TitanMediaProductionResult> {
  const scene = {
    preset: 'geo_city',
    buildings: city.buildings,
    roads: city.roads,
    bounds: city.bounds,
    ...(opts.tiles && opts.tiles.length ? { tiles: opts.tiles } : {}),
    ...(opts.provenance ? { provenance: opts.provenance } : {}),
  };
  return produceTitanMediaArtifact({ mediaKind: '3d_model', scene: scene as never, tenantId: opts.tenantId });
}
