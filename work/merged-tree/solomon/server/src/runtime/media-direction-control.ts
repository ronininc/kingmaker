import { randomUUID } from 'node:crypto';
import { canonicalJson } from '../utils/canonical-json.js';
import { sha256 } from '../utils/hashing.js';
import { getGovernanceStorage, withGovernedMutation } from '../storage/db.js';

export type MediaReferenceKind = 'text' | 'image' | 'video' | 'audio';
export interface MediaReference { id: string; kind: MediaReferenceKind; uri?: string; purpose: Array<'subject' | 'scene' | 'style' | 'composition' | 'motion' | 'camera' | 'lighting' | 'audio' | 'storyboard'>; licensed: boolean; identityAuthorized?: boolean; sha256?: string }
export interface DirectedShot { id: string; startMs: number; endMs: number; description: string; camera: { shotSize: string; angle: string; movement: string; lensMm?: number; focus?: string }; performance: string; lighting: string; continuityKeys: string[]; referenceIds: string[] }
export interface HumanCreativeDirection { source:'OPERATOR_RESPONSES'; domain?:'media'|'fabrication'; purposeAudience:string; meaningStory:string; visualTaste:string; mustHave:string; mustAvoid:string; successTest:string; complete:true; answeredAt:string }
export interface MediaDirectionManifest { schemaVersion: 'solomon-media-direction-v1'; title: string; output: { kind: 'image' | 'video' | 'audio' | 'scene3d'; width: number; height: number; fps?: number; durationMs: number; channels?: 1 | 2; format: string }; humanDirection?:HumanCreativeDirection; references: MediaReference[]; shots: DirectedShot[]; audioTracks: Array<{ id: string; kind: 'dialogue' | 'music' | 'ambience' | 'foley'; startMs: number; endMs: number; description: string; referenceIds: string[] }>; continuity: { subjects: string[]; wardrobe: string[]; props: string[]; locations: string[]; voiceLocks: string[] }; edit?: { mode: 'generate' | 'extend' | 'replace-range'; sourceReferenceId?: string; rangeMs?: [number, number] }; negativeConstraints: string[] }
export interface MediaDirectionValidation { valid: boolean; blockers: string[]; warnings: string[]; requiredRendererCapabilities: string[] }

function tenantId(value: unknown): string {
  const normalized = String(value ?? '').trim();
  if (!normalized || normalized.length > 160) throw new Error('MEDIA_DIRECTION_TENANT_INVALID');
  return normalized;
}

export function validateMediaDirection(manifest: MediaDirectionManifest): MediaDirectionValidation {
  const blockers: string[] = [];
  const warnings: string[] = [];
  if (manifest.schemaVersion !== 'solomon-media-direction-v1') blockers.push('SCHEMA_UNSUPPORTED');
  if (!manifest.title?.trim()) blockers.push('TITLE_REQUIRED');
  const human = manifest.humanDirection;
  const humanFields = human ? [human.purposeAudience, human.meaningStory, human.visualTaste, human.mustHave, human.mustAvoid, human.successTest] : [];
  if (!human || human.source !== 'OPERATOR_RESPONSES' || human.complete !== true || humanFields.some((value) => !String(value ?? '').trim())) blockers.push('HUMAN_CREATIVE_DIRECTION_REQUIRED');
  if (!['image', 'video', 'audio', 'scene3d'].includes(manifest.output?.kind)) blockers.push('OUTPUT_KIND_INVALID');
  if (!(manifest.output?.durationMs > 0 && manifest.output.durationMs <= 300_000)) blockers.push('DURATION_OUT_OF_RANGE');
  if (!(manifest.output?.width > 0 && manifest.output.width <= 7680 && manifest.output?.height > 0 && manifest.output.height <= 4320)) blockers.push('RESOLUTION_OUT_OF_RANGE');
  const references = new Set<string>();
  const counts: Record<string, number> = {};
  for (const reference of manifest.references ?? []) {
    if (!reference.id || references.has(reference.id)) blockers.push('REFERENCE_ID_INVALID_OR_DUPLICATE');
    references.add(reference.id);
    counts[reference.kind] = (counts[reference.kind] ?? 0) + 1;
    if (!reference.licensed) blockers.push(`REFERENCE_LICENSE_REQUIRED:${reference.id}`);
    if (reference.purpose.includes('subject') && reference.kind === 'image' && reference.identityAuthorized !== true) warnings.push(`SUBJECT_IDENTITY_AUTHORIZATION_UNPROVEN:${reference.id}`);
  }
  if ((counts.image ?? 0) > 9) blockers.push('REFERENCE_IMAGE_LIMIT_9');
  if ((counts.video ?? 0) > 3) blockers.push('REFERENCE_VIDEO_LIMIT_3');
  if ((counts.audio ?? 0) > 3) blockers.push('REFERENCE_AUDIO_LIMIT_3');
  let lastEnd = 0;
  const shotIds = new Set<string>();
  for (const shot of manifest.shots ?? []) {
    if (!shot.id || shotIds.has(shot.id)) blockers.push('SHOT_ID_INVALID_OR_DUPLICATE');
    shotIds.add(shot.id);
    if (shot.startMs < lastEnd || shot.endMs <= shot.startMs || shot.endMs > manifest.output.durationMs) blockers.push(`SHOT_TIMING_INVALID:${shot.id}`);
    lastEnd = shot.endMs;
    for (const id of shot.referenceIds) if (!references.has(id)) blockers.push(`SHOT_REFERENCE_MISSING:${shot.id}:${id}`);
  }
  if (manifest.output.kind === 'video' && lastEnd !== manifest.output.durationMs) warnings.push('SHOT_TIMELINE_DOES_NOT_COVER_FULL_DURATION');
  for (const track of manifest.audioTracks ?? []) {
    if (track.startMs < 0 || track.endMs <= track.startMs || track.endMs > manifest.output.durationMs) blockers.push(`AUDIO_TIMING_INVALID:${track.id}`);
    for (const id of track.referenceIds) if (!references.has(id)) blockers.push(`AUDIO_REFERENCE_MISSING:${track.id}:${id}`);
  }
  if (manifest.edit && manifest.edit.mode !== 'generate' && !manifest.edit.sourceReferenceId) blockers.push('EDIT_SOURCE_REQUIRED');
  if (manifest.edit?.sourceReferenceId && !references.has(manifest.edit.sourceReferenceId)) blockers.push('EDIT_SOURCE_REFERENCE_MISSING');
  const capabilities = ['multimodal-reference', `output:${manifest.output.kind}`, 'shot-timeline', 'camera-control', 'continuity-control', ...(manifest.audioTracks?.length ? ['audio-visual-sync'] : []), ...(manifest.edit?.mode === 'extend' ? ['video-extension'] : []), ...(manifest.edit?.mode === 'replace-range' ? ['targeted-editing'] : [])];
  return { valid: blockers.length === 0, blockers: [...new Set(blockers)], warnings: [...new Set(warnings)], requiredRendererCapabilities: [...new Set(capabilities)] };
}

export function createMediaDirectionPlan(tenantValue: string, manifest: MediaDirectionManifest) {
  const tenant = tenantId(tenantValue);
  const validation = validateMediaDirection(manifest);
  const id = randomUUID();
  const timestamp = new Date().toISOString();
  const manifestJson = canonicalJson(manifest);
  const digest = sha256(JSON.parse(manifestJson));
  withGovernedMutation({
    tenantId: tenant,
    userId: 'media-direction-runtime',
    mutationType: 'MEDIA_DIRECTION_PLAN_CREATED',
    entityType: 'media_direction_plan',
    entityId: id,
    operation: 'mediaDirection.createPlan',
    payload: { manifestDigest: digest, valid: validation.valid, blockerCount: validation.blockers.length, rawManifestIncluded: false },
  }, (db) => db.prepare(`INSERT INTO media_direction_plans
    (id,tenantId,title,revision,manifestJson,manifestDigest,status,validationJson,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
      id, tenant, manifest.title, 1, manifestJson, digest, validation.valid ? 'CONTROL_READY' : 'BLOCKED', canonicalJson(validation), timestamp, timestamp,
    ));
  return { id, tenantId: tenant, revision: 1, status: validation.valid ? 'CONTROL_READY' : 'BLOCKED', manifestDigest: digest, validation, rendererSelected: null, renderExecuted: false, artifactProduced: false };
}

export function listMediaDirectionPlans(tenantValue: string) {
  const tenant = tenantId(tenantValue);
  return getGovernanceStorage().read('mediaDirection.list', (db) => db.prepare(`SELECT id,title,revision,manifestDigest,status,validationJson,createdAt,updatedAt
    FROM media_direction_plans WHERE tenantId=? ORDER BY updatedAt DESC`).all(tenant).map((row: any) => ({ ...row, validation: JSON.parse(row.validationJson), validationJson: undefined, renderExecuted: false })));
}

export function matchMediaRenderer(manifest: MediaDirectionManifest, renderer: { id: string; capabilities: string[]; maxDurationMs: number; maxWidth: number; maxHeight: number }) {
  const validation = validateMediaDirection(manifest);
  const missing = validation.requiredRendererCapabilities.filter((capability) => !renderer.capabilities.includes(capability));
  if (manifest.output.durationMs > renderer.maxDurationMs) missing.push('renderer-duration-capacity');
  if (manifest.output.width > renderer.maxWidth || manifest.output.height > renderer.maxHeight) missing.push('renderer-resolution-capacity');
  return { rendererId: renderer.id, compatible: validation.valid && missing.length === 0, missingCapabilities: [...new Set(missing)], renderExecuted: false };
}
