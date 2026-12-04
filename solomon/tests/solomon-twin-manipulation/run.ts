#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { applyVoiceManipulation, createGeneralDigitalTwin } from '../../server/src/runtime/solomon-twin-manipulation.js';

const entity = { entityId: 'wall-north', label: 'North Wall', voiceAliases: ['the north wall','that wall'], transform: { position: [0,0,0], rotation: [0,0,0], scale: [1,1,1] }, editableProperties: [{ id: 'material.color', value: 'white', engineOwner: 'GODOT' as const }, { id: 'geometry.depth', value: 1, engineOwner: 'BLENDER' as const }], supportedActions: ['move','resize','recolor'] };
const scene = { sceneManifestId: 'scene-1', runId: 'run-twin', entities: [entity], artifactIds: ['scene-artifact'], activeEngineMembers: ['TITAN','BLENDER','GODOT'] as const, revision: 1 };
const twin = createGeneralDigitalTwin({ twinId: 'twin-1', twinType: 'SECURITY_ENVIRONMENT', schemaId: 'general-twin-v1', entities: [entity], sceneManifestId: 'scene-1' });
assert.equal(twin.twinType, 'SECURITY_ENVIRONMENT', 'general twin must not default to PROJECT');
const changed = applyVoiceManipulation({ request: { runId: 'run-twin', utterance: 'make that wall blue', entityReference: 'that wall', propertyId: 'material.color', value: 'blue', actorId: 'operator' }, scene, twin });
assert.equal(changed.previousValue, 'white');
assert.equal(changed.nextValue, 'blue');
assert.equal(changed.scene.entities[0].editableProperties[0].value, 'blue');
assert.equal(changed.twin.state['entity.wall-north.material.color'], 'blue');
assert.equal(changed.requiresCodeGen, true);
assert.equal(changed.requiresTitanRetest, true);
assert.equal(scene.entities[0].editableProperties[0].value, 'white', 'revision must not mutate the previously verified scene');
assert.throws(() => applyVoiceManipulation({ request: { runId: 'run-twin', utterance: 'delete it', entityReference: 'that wall', propertyId: 'destructive.delete', value: true, actorId: 'operator' }, scene, twin }), /NOT_EDITABLE/);
console.log('SOLOMON_TWIN_MANIPULATION PASS · general twin, voice alias, immutable revision, and mandatory Titan retest proven');
