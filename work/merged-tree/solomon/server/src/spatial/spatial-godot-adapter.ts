import { randomUUID } from 'node:crypto';
import { CONTRACT_SCHEMA_VERSION, isUnsafeMeshPath, validateRenderRequest, type RenderRequest, type RenderObject } from '../runtime/godot/godot-contract.js';
import type { SceneGraph, SceneObject, Vec3 } from './spatial-exploration-engine.js';

function finite(value: unknown, fallback = 0): number { const n = Number(value); return Number.isFinite(n) ? Math.max(-10_000, Math.min(10_000, n)) : fallback; }
function vector(value: Vec3): Vec3 { return { x: finite(value?.x), y: finite(value?.y), z: finite(value?.z) }; }
function safeText(value: unknown, fallback: string, max = 128): string { return String(value ?? fallback).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) || fallback; }

/**
 * A baked .glb the render cluster produced for this object, carried on
 * `props.meshGlbPath`. Returned only when it passes the contract's mesh-path
 * safety gate, so an unsafe or non-glTF value is silently dropped rather than
 * failing the whole request. When present, Godot imports it into the live world
 * (the Blender<->Godot render round-trip) instead of building a primitive.
 */
function meshGlbPathOf(object: SceneObject): string | undefined {
  const raw = object.props?.meshGlbPath;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || isUnsafeMeshPath(trimmed)) return undefined;
  return trimmed;
}

function spatialRenderObject(object: SceneObject): RenderObject {
  const id = safeText(object.id, `object-${randomUUID()}`, 128);
  const confidence = Number(object.props?.confidence);
  const meshGlbPath = meshGlbPathOf(object);
  return {
    objectId: id,
    twinType: 'simulation_entity',
    label: safeText(object.label, safeText(object.kind, 'Spatial object'), 512),
    authority: 'DERIVED_VISUALIZATION',
    provenanceRef: `spatial:${id}`,
    conflictState: 'none', dataClassification: 'INTERNAL',
    ...(Number.isFinite(confidence) ? { confidence: Math.max(0, Math.min(1, confidence)) } : {}),
    ...(meshGlbPath ? { meshGlbPath } : {}),
    fallbackRepresentation: `${safeText(object.kind, 'object')} at ${JSON.stringify(vector(object.position))}`.slice(0, 512),
  };
}

function spatialMetadataObject(object: SceneObject) {
  const style = object.style && typeof object.style === 'object' ? object.style : {};
  const accent = /^#[0-9a-fA-F]{6}$/.test(String(style.accent ?? '')) ? String(style.accent) : '#3fe6ff';
  const numericScale = finite(style.scale, 1);
  const meshGlbPath = meshGlbPathOf(object);
  return {
    objectId: safeText(object.id, 'object'), kind: safeText(object.kind, 'object', 64), label: safeText(object.label, object.kind, 160),
    position: vector(object.position),
    // The renderer reads meshGlbPath from THIS metadata object; when set, main.gd
    // imports the baked .glb into the live world instead of a primitive box/sphere.
    ...(meshGlbPath ? { meshGlbPath } : {}),
    style: { accent, emissive: style.emissive === true, material: safeText(style.material, 'default', 64), scale: Math.max(0.1, Math.min(20, numericScale || 1)) },
    observation: object.props?.source === 'dimos' ? {
      source: 'dimos', authority: 'OBSERVATION_ONLY', confidence: finite(object.props?.confidence),
      frameId: safeText(object.props?.frameId, 'unknown-frame', 128), observedAt: safeText(object.props?.observedAt, 'unknown-time', 64),
    } : null,
  };
}

export function spatialSceneToGodotRequest(graph: SceneGraph, input: { tenantId: string; operatorId?: string; source?: 'VOICE' | 'TYPED' | 'SYSTEM'; twinVersion?: number }): RenderRequest {
  const objects = graph.objects.slice(0, 200);
  const request: RenderRequest = {
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    requestId: `spatial-godot:${randomUUID()}`,
    missionId: `spatial:${safeText(graph.environmentId, 'environment')}`,
    projectTwinId: safeText(graph.environmentId, 'spatial-environment'), tenantId: input.tenantId,
    twinVersion: Math.max(0, Math.floor(Number(input.twinVersion) || 1)), requestedAt: new Date().toISOString(),
    requestedBy: { operatorId: safeText(input.operatorId, 'operator'), source: input.source ?? 'SYSTEM' },
    mode: 'HEADLESS_CAPTURE', authority: 'DERIVED_VISUALIZATION', sceneTemplate: 'evidence_workspace_v1',
    objects: objects.map(spatialRenderObject), evidenceAnchors: [], simulation: null,
    capturePlan: { resolution: { width: 1440, height: 900 }, captures: ['overview'] },
    outputPolicy: { formats: ['png', 'json'], maxBytes: 12_000_000 },
    governance: { providerTokenRequired: false, networkAccess: 'DENIED', dataClassification: 'INTERNAL' },
    metadata: { spatialScene: true, environmentId: graph.environmentId, spatialObjects: objects.map(spatialMetadataObject), renderer: 'godot-spatial-scene-v1' },
  };
  const validation = validateRenderRequest(request);
  if (!validation.ok) throw new Error(`SPATIAL_GODOT_REQUEST_INVALID: ${validation.errors.join('; ')}`);
  return request;
}
