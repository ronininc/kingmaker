import { createHash } from 'node:crypto';
import type { SceneGraph, SceneObject } from './spatial-exploration-engine.js';
import { buildGamePhysicsInfluencePlan, type GamePhysicsInfluencePlan } from '../runtime/game-physics-influence.js';

export type GameWorldArchetype = 'parkour' | 'arena' | 'showroom';

export interface GameWorldGenerationRequest {
  environmentId: unknown;
  goal: unknown;
  archetype?: unknown;
  seed?: unknown;
  objectBudget?: unknown;
}

export interface GameWorldManifest {
  schemaVersion: 'solomon-game-world-v1';
  environmentId: string;
  title: string;
  goal: string;
  archetype: GameWorldArchetype;
  seed: number;
  spawnObjectId: string;
  goalObjectId: string;
  checkpointObjectIds: string[];
  controls: { move: string[]; look: string; inspect: string; showroomMode: string };
  generatedAt: string;
  authority: 'GENERATED_GAME_CONTENT';
  truthBoundary: string;
  renderQuality: {
    tier: 'PLAYABLE_PROTOTYPE';
    productionReady: false;
    verifiedNow: string[];
    flagshipRequirements: string[];
  };
  physicsInfluence: GamePhysicsInfluencePlan;
}

export interface GeneratedGameWorld {
  graph: SceneGraph;
  manifest: GameWorldManifest;
  capabilityUse: string[];
}

function boundedText(value: unknown, label: string, max: number): string {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) throw new Error(`${label.toUpperCase()}_REQUIRED`);
  return text.slice(0, max);
}

function boundedInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? Math.max(minimum, Math.min(maximum, parsed)) : fallback;
}

function seedFrom(value: unknown, fallback: string): number {
  const explicit = Number(value);
  if (Number.isInteger(explicit) && explicit >= 0 && explicit <= 0xffff_ffff) return explicit;
  return createHash('sha256').update(fallback).digest().readUInt32LE(0);
}

function randomSource(seed: number): () => number {
  let state = seed || 0x9e3779b9;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function gameObject(params: {
  id: string;
  kind: string;
  label: string;
  x: number;
  y: number;
  z: number;
  extent: { x: number; y: number; z: number };
  role: string;
  accent: string;
  description: string;
  emissive?: boolean;
}): SceneObject {
  return {
    id: params.id,
    kind: params.kind,
    label: params.label,
    position: { x: params.x, y: params.y, z: params.z },
    style: { material: params.role === 'hazard' ? 'energy' : 'brushed-metal', accent: params.accent, emissive: params.emissive === true, glow: params.emissive === true },
    props: {
      extent: params.extent,
      gameplayRole: params.role,
      collider: params.role !== 'pickup' && params.role !== 'evidence',
      evidenceDescription: params.description,
      authority: 'GENERATED_GAME_CONTENT',
      inspectable: true,
    },
  };
}

export function generateGameWorld(request: GameWorldGenerationRequest): GeneratedGameWorld {
  const environmentId = boundedText(request.environmentId, 'environmentId', 100).replace(/[^a-zA-Z0-9_-]+/g, '-');
  const goal = boundedText(request.goal, 'goal', 500);
  const requestedArchetype = String(request.archetype ?? 'parkour').toLowerCase();
  const archetype: GameWorldArchetype = requestedArchetype === 'arena' || requestedArchetype === 'showroom' ? requestedArchetype : 'parkour';
  const objectBudget = boundedInteger(request.objectBudget, 24, 12, 64);
  const seed = seedFrom(request.seed, `${environmentId}|${goal}|${archetype}`);
  const random = randomSource(seed);
  const physicsInfluence = buildGamePhysicsInfluencePlan(goal);
  const objects: SceneObject[] = [];

  objects.push(gameObject({ id: 'spawn', kind: 'spawn', label: 'Player arrival', x: 0, y: 0, z: -8, extent: { x: 2.6, y: 0.3, z: 2.6 }, role: 'spawn', accent: '#45d7ff', description: 'The governed start point for play mode.', emissive: true }));

  const pathCount = Math.max(6, objectBudget - 6);
  for (let index = 0; index < pathCount; index += 1) {
    const progress = index / Math.max(1, pathCount - 1);
    const angle = archetype === 'arena' ? progress * Math.PI * 2 : progress * Math.PI * 2.8;
    const radius = archetype === 'showroom' ? 8 + progress * 9 : archetype === 'arena' ? 12 : 6 + progress * 16;
    const x = archetype === 'parkour' ? Math.sin(angle) * radius : Math.cos(angle) * radius;
    const z = archetype === 'parkour' ? index * 4 - 3 : Math.sin(angle) * radius;
    const y = archetype === 'parkour' ? 0.5 + progress * 8 + random() * 1.5 : 0.4 + random() * 1.4;
    const width = 2.4 + random() * 3.5;
    const depth = 2.4 + random() * 3.5;
    const checkpoint = index > 0 && index % 5 === 0;
    objects.push(gameObject({
      id: `platform-${index + 1}`,
      kind: checkpoint ? 'checkpoint' : 'platform',
      label: checkpoint ? `Checkpoint ${Math.ceil(index / 5)}` : `Traversal platform ${index + 1}`,
      x, y, z,
      extent: { x: width, y: 0.65 + random() * 0.6, z: depth },
      role: checkpoint ? 'checkpoint' : 'platform',
      accent: checkpoint ? '#63ffbd' : ['#2987ff', '#7f62ff', '#16b7aa'][index % 3],
      description: checkpoint ? 'A recovery anchor generated from the world route.' : `A generated ${archetype} traversal surface tied to route step ${index + 1}.`,
      emissive: checkpoint,
    }));
  }

  for (let index = 0; index < 3; index += 1) {
    const source = objects[2 + index * Math.max(1, Math.floor(pathCount / 3))] ?? objects[1];
    objects.push(gameObject({ id: `evidence-${index + 1}`, kind: 'orb', label: `Evidence memory ${index + 1}`, x: source.position.x, y: source.position.y + 2.2, z: source.position.z, extent: { x: 0.8, y: 0.8, z: 0.8 }, role: 'evidence', accent: '#9af4ff', description: `Inspectable memory object ${index + 1}; selecting it exposes its truth envelope.`, emissive: true }));
  }

  const lastPlatform = objects.filter((object) => object.id.startsWith('platform-')).at(-1) ?? objects[1];
  objects.push(gameObject({ id: 'goal', kind: 'portal', label: 'Generated area goal', x: lastPlatform.position.x, y: lastPlatform.position.y + 2, z: lastPlatform.position.z + 2, extent: { x: 2.4, y: 4.2, z: 0.5 }, role: 'goal', accent: '#ffd35a', description: goal, emissive: true }));
  objects.push(gameObject({ id: 'boundary-north', kind: 'boundary', label: 'World safety boundary', x: 0, y: -1, z: 38, extent: { x: 80, y: 1, z: 2 }, role: 'boundary', accent: '#172c4a', description: 'A generated collision boundary that keeps the playable area bounded.' }));

  const checkpoints = objects.filter((object) => object.props?.gameplayRole === 'checkpoint').map((object) => object.id);
  for (const object of objects) {
    object.props = {
      ...object.props,
      physicsInfluence: {
        schemaVersion: physicsInfluence.schemaVersion,
        datasetIds: physicsInfluence.datasetIds,
        verificationComplete: physicsInfluence.externalVerification.complete,
        designSimulationPassed: physicsInfluence.designSimulationPassed,
      },
    };
  }
  return {
    graph: { environmentId, objects },
    manifest: {
      schemaVersion: 'solomon-game-world-v1', environmentId, title: goal.slice(0, 80), goal, archetype, seed,
      spawnObjectId: 'spawn', goalObjectId: 'goal', checkpointObjectIds: checkpoints,
      controls: { move: ['W', 'A', 'S', 'D', 'arrow keys'], look: 'mouse / touch drag', inspect: 'click or center reticle', showroomMode: 'toggle Explore / Play' },
      generatedAt: new Date().toISOString(), authority: 'GENERATED_GAME_CONTENT',
      truthBoundary: 'This is a real runnable generated world layout inside Solomon, not a finished commercial game, authored campaign, or proven AAA asset set.',
      renderQuality: {
        tier: 'PLAYABLE_PROTOTYPE',
        productionReady: false,
        verifiedNow: ['deterministic world generation', 'bounded scene graph', 'play-mode camera', 'collisions', 'inspection picking', 'evidence overlays', 'GLB export path'],
        flagshipRequirements: ['authored or governed generated asset set', 'PBR texture and material qualification', 'rigged character and animation system', 'physics and gameplay validation', 'cinematic lighting and post pipeline', 'platform performance budgets', 'human art-direction approval'],
      },
      physicsInfluence,
    },
    capabilityUse: ['Babylon scene graph', 'Babylon collisions', 'Babylon first-person camera', 'Babylon object picking', 'evidence stickers', 'governed spatial deltas', 'The Well game-physics prior', 'CodeGen physics handoff', 'Godot runtime physics handoff', 'Blender collision/animation handoff', 'Titan live visual handoff', 'voice evidence narration handoff', 'graph evidence lineage', 'Titan GLB/video export compatible'],
  };
}
