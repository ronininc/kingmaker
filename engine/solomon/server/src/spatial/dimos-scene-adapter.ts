import { createHash } from 'node:crypto';
import type { SceneGraph, SceneObject, Vec3 } from './spatial-exploration-engine.js';

/**
 * Narrow, source-agnostic boundary for DimOS perception output. DimOS modules may
 * emit object arrays with slightly different pose names; Solomon normalizes only
 * observation data here. Nothing in this adapter invokes a robot or device skill.
 */
export interface DimosObservation {
  environmentId?: unknown;
  frameId?: unknown;
  observedAt?: unknown;
  sensor?: unknown;
  objects?: unknown;
  entities?: unknown;
}

function finite(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(-10_000, Math.min(10_000, parsed)) : fallback;
}

function text(value: unknown, fallback: string, max = 160): string {
  const normalized = String(value ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
  return normalized || fallback;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function vector(value: unknown): Vec3 {
  if (Array.isArray(value)) return { x: finite(value[0]), y: finite(value[1]), z: finite(value[2]) };
  const direct = record(value);
  return { x: finite(direct.x ?? direct[0]), y: finite(direct.y ?? direct[1]), z: finite(direct.z ?? direct[2]) };
}

function observationPosition(raw: Record<string, unknown>): Vec3 {
  const pose = record(raw.pose);
  const transform = record(raw.transform);
  return vector(raw.position ?? raw.centroid ?? pose.position ?? pose.translation ?? transform.translation);
}

function accentFor(kind: string): string {
  const digest = createHash('sha256').update(kind).digest();
  const channel = (index: number) => 80 + (digest[index] % 160);
  return `#${channel(0).toString(16).padStart(2, '0')}${channel(1).toString(16).padStart(2, '0')}${channel(2).toString(16).padStart(2, '0')}`;
}

function sceneObject(value: unknown, index: number, source: { frameId: string; observedAt: string; sensor: string }): SceneObject {
  const raw = record(value);
  const kind = text(raw.kind ?? raw.className ?? raw.class ?? raw.category ?? raw.type, 'observed-object', 64);
  const id = text(raw.id ?? raw.objectId ?? raw.trackId, `dimos-object-${index + 1}`, 128);
  const extent = vector(raw.extent ?? raw.dimensions ?? raw.size);
  const confidence = Math.max(0, Math.min(1, finite(raw.confidence ?? raw.score, 0)));
  const largestExtent = Math.max(Math.abs(extent.x), Math.abs(extent.y), Math.abs(extent.z));
  return {
    id,
    kind,
    label: text(raw.label ?? raw.name, `${kind} ${index + 1}`),
    position: observationPosition(raw),
    style: {
      accent: /^#[0-9a-fA-F]{6}$/.test(String(raw.color ?? '')) ? String(raw.color) : accentFor(kind),
      material: 'observed-surface', emissive: false,
      scale: Math.max(0.15, Math.min(20, largestExtent || 1)),
    },
    props: {
      source: 'dimos', authority: 'OBSERVATION_ONLY', frameId: source.frameId,
      observedAt: source.observedAt, sensor: source.sensor, confidence, extent,
    },
  };
}

export function dimosObservationToSceneGraph(input: DimosObservation): SceneGraph {
  const rows = Array.isArray(input.objects) ? input.objects : Array.isArray(input.entities) ? input.entities : [];
  if (rows.length === 0) throw new Error('DIMOS_OBSERVATION_OBJECTS_REQUIRED');
  if (rows.length > 200) throw new Error('DIMOS_OBSERVATION_OBJECT_LIMIT_EXCEEDED');
  const observedAt = text(input.observedAt, new Date().toISOString(), 64);
  const source = {
    frameId: text(input.frameId, `frame-${Date.now()}`, 128),
    observedAt: Number.isNaN(Date.parse(observedAt)) ? new Date().toISOString() : observedAt,
    sensor: text(input.sensor, 'dimos-spatial-module', 128),
  };
  return {
    environmentId: text(input.environmentId, `dimos-${source.frameId}`, 128),
    objects: rows.map((value, index) => sceneObject(value, index, source)),
  };
}
