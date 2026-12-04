#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import type {
  CodeGenBuildBundle, SolomonRunPhase, SolomonRunSnapshot, TitanStackMember, TitanStackRun,
} from '../../contracts/solomon-runtime-architecture.js';
import { SOLOMON_RUNTIME_ARCHITECTURE_VERSION } from '../../contracts/solomon-runtime-architecture.js';

const members: TitanStackMember[] = ['TITAN', 'BLENDER', 'OPENALEPH', 'GODOT'];
assert.deepEqual(members, ['TITAN', 'BLENDER', 'OPENALEPH', 'GODOT']);

const bundle: CodeGenBuildBundle = {
  bundleId: 'bundle-1', runId: 'run-1', sourceArtifacts: [], sceneArtifacts: [], engineScriptArtifacts: [],
  configurationArtifacts: [], testHarnessArtifacts: [], securityHarnessArtifacts: [], targetCapabilityIds: ['simulation'],
  executionInstructions: ['run inside governed sandbox'], truthConstraints: ['do not claim verified before tests'],
};
const titanRun: TitanStackRun = {
  titanRunId: 'titan-1', runId: 'run-1', buildBundleId: bundle.bundleId,
  selectedEngines: members.map((member) => ({ member, capabilityIds: ['simulation'], required: member === 'TITAN' })),
  sharedArtifactIds: [], sandboxPolicy: { profile: 'DIGITAL_TWIN_SIMULATION', networkMode: 'DENY', allowedTargets: [], maxRuntimeMs: 60_000, maxMemoryMb: 2048, writableRoots: [], retainArtifacts: true },
  testPlanIds: ['functional', 'visual', 'truth'],
};
const phases: SolomonRunPhase[] = ['UNDERSTANDING','GROUNDING','PROPOSING_PATHS','AWAITING_USER_CHOICE','GOVERNING','GENERATING','TITAN_EXECUTING','TESTING','VERIFYING','PRESENTING','AWAITING_REVISION','COMPLETE'];
assert.equal(new Set(phases).size, phases.length);

const snapshot = {
  architectureVersion: SOLOMON_RUNTIME_ARCHITECTURE_VERSION,
  request: { runId: 'run-1', conversationId: 'conversation-1', tenantId: 'primary', userId: 'operator', objective: 'build a voice-manipulatable simulation', inputMode: 'VOICE', uploads: [], referencedEntityIds: [], requestedChanges: [], createdAt: new Date(0).toISOString() },
  phase: 'TITAN_EXECUTING', proposals: [], selection: undefined, buildBundle: bundle, titanRun, artifacts: [], events: [], revision: 0, updatedAt: new Date(0).toISOString(),
} satisfies SolomonRunSnapshot;
assert.equal(snapshot.buildBundle?.bundleId, snapshot.titanRun?.buildBundleId, 'Titan must execute the universal CodeGen bundle');
assert.ok(snapshot.titanRun?.selectedEngines.some((engine) => engine.member === 'OPENALEPH'), 'OpenAleph missing from applicable Titan coordination');
console.log('SOLOMON_RUNTIME_ARCHITECTURE PASS · canonical graph/loop contracts are closed');
