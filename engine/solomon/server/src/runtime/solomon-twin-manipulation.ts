import { createHash } from 'node:crypto';
import type { DigitalTwinKernel, SceneEntity, SolomonSceneManifest, TitanStackMember } from '../../../contracts/solomon-runtime-architecture.js';

export interface VoiceManipulationRequest {
  runId: string;
  utterance: string;
  entityReference: string;
  propertyId: string;
  value: unknown;
  actorId: string;
}

export interface ManipulationResult {
  manipulationId: string;
  scene: SolomonSceneManifest;
  twin: DigitalTwinKernel;
  entityId: string;
  engineOwner: TitanStackMember;
  previousValue: unknown;
  nextValue: unknown;
  requiresCodeGen: boolean;
  requiresTitanRetest: true;
  evidenceSummary: string;
}

function id(value: unknown): string { return `manipulation-${createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 20)}`; }
function normalized(value: string): string { return value.trim().toLowerCase().replace(/\s+/g, ' '); }

export function createGeneralDigitalTwin(input: {
  twinId: string;
  twinType: string;
  schemaId: string;
  entities: SceneEntity[];
  initialState?: Record<string, unknown>;
  sceneManifestId?: string;
}): DigitalTwinKernel {
  if (!input.twinId.trim() || !input.twinType.trim() || !input.schemaId.trim()) throw new Error('TWIN_ID_TYPE_SCHEMA_REQUIRED');
  return {
    twinId: input.twinId, twinType: input.twinType, schemaId: input.schemaId,
    entityIds: input.entities.map((entity) => entity.entityId), relationships: [], state: structuredClone(input.initialState ?? {}),
    behaviorArtifactIds: [], telemetryBindingIds: [], assumptionIds: [], scenarioIds: [], projectionArtifactIds: [],
    sceneManifestId: input.sceneManifestId, evidenceIds: [], revision: 1,
  };
}

export function applyVoiceManipulation(input: {
  request: VoiceManipulationRequest;
  scene: SolomonSceneManifest;
  twin: DigitalTwinKernel;
}): ManipulationResult {
  const { request } = input;
  if (input.scene.runId !== request.runId) throw new Error('MANIPULATION_SCENE_RUN_MISMATCH');
  if (input.twin.sceneManifestId && input.twin.sceneManifestId !== input.scene.sceneManifestId) throw new Error('MANIPULATION_TWIN_SCENE_MISMATCH');
  const reference = normalized(request.entityReference);
  const matches = input.scene.entities.filter((entity) => normalized(entity.entityId) === reference || normalized(entity.label) === reference || entity.voiceAliases.some((alias) => normalized(alias) === reference));
  if (matches.length === 0) throw new Error(`VOICE_ENTITY_NOT_FOUND:${request.entityReference}`);
  if (matches.length > 1) throw new Error(`VOICE_ENTITY_AMBIGUOUS:${request.entityReference}`);
  const entity = matches[0];
  const property = entity.editableProperties.find((entry) => entry.id === request.propertyId);
  if (!property) throw new Error(`VOICE_PROPERTY_NOT_EDITABLE:${request.propertyId}`);
  const previousValue = structuredClone(property.value);
  const scene = structuredClone(input.scene);
  const sceneEntity = scene.entities.find((entry) => entry.entityId === entity.entityId)!;
  sceneEntity.editableProperties.find((entry) => entry.id === property.id)!.value = structuredClone(request.value);
  scene.revision += 1;
  const manipulationId = id([request.runId, entity.entityId, property.id, request.value, scene.revision]);
  const twin = structuredClone(input.twin);
  twin.state[`entity.${entity.entityId}.${property.id}`] = structuredClone(request.value);
  twin.revision += 1;
  twin.evidenceIds = [...new Set([...twin.evidenceIds, manipulationId])];
  return {
    manipulationId, scene, twin, entityId: entity.entityId, engineOwner: property.engineOwner,
    previousValue, nextValue: structuredClone(request.value),
    requiresCodeGen: property.engineOwner === 'GODOT' || property.engineOwner === 'TITAN',
    requiresTitanRetest: true,
    evidenceSummary: `${request.actorId} changed ${entity.label}.${property.id} through voice; the change is pending Titan-stack retest.`,
  };
}
