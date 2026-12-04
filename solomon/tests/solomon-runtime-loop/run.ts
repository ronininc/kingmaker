#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { SolomonRuntimeLoop } from '../../server/src/runtime/solomon-runtime-loop.js';
import type { TitanStackAdapter } from '../../server/src/runtime/titan-stack-coordinator.js';

async function main(): Promise<void> {
  const loop = new SolomonRuntimeLoop();
  const capabilities = [
    { capabilityId: 'codegen', label: 'Universal CodeGen', engineIds: ['codegen.solomon'], available: true, local: true, quality: 'HIGH' as const, speed: 'BALANCED' as const, privacy: 'LOCAL' as const, purposes: ['code simulation'] },
    { capabilityId: 'titan-stack', label: 'Titan Stack', engineIds: ['titan.stack'], available: true, local: true, quality: 'HIGH' as const, speed: 'BALANCED' as const, privacy: 'LOCAL' as const, purposes: ['test render interactive'] },
    { capabilityId: 'interactive-runtime', label: 'Godot', engineIds: ['spatial.godot'], available: true, local: true, quality: 'HIGH' as const, speed: 'BALANCED' as const, privacy: 'LOCAL' as const, purposes: ['interactive twin simulation'] },
  ];
  let snapshot = loop.begin({ runId: 'run-e2e', conversationId: 'conversation', tenantId: 'primary', userId: 'operator', objective: 'Build an interactive twin', inputMode: 'VOICE', observations: [{ receiptId: 'upload', sourceId: 'upload://brief', sourceKind: 'UPLOAD', claimKey: 'requirement', statement: 'The twin must be interactive', confidence: 1 }], requiredVerification: ['functional','visual'], capabilities });
  assert.equal(snapshot.phase, 'AWAITING_USER_CHOICE');
  const adapter = (member: 'TITAN' | 'GODOT'): TitanStackAdapter => ({ status: () => ({ member, available: true, capabilities: ['interactive-runtime'], reason: 'test adapter' }), execute: async () => ({ member, status: 'PRODUCED', artifacts: [{ artifactId: `${member}-scene`, kind: 'SCENE', uri: `memory://${member}` }], observations: [], suggestions: [] }) });
  snapshot = await loop.chooseAndExecute({ runId: 'run-e2e', proposalId: snapshot.proposals[0].proposalId }, {
    generateBundle: async (_run, selection) => ({ bundleId: 'bundle-e2e', runId: 'run-e2e', sourceArtifacts: [], sceneArtifacts: [{ artifactId: 'source-scene', kind: 'SCENE', uri: 'memory://source' }], engineScriptArtifacts: [], configurationArtifacts: [], testHarnessArtifacts: [], securityHarnessArtifacts: [], targetCapabilityIds: selection.selectedCapabilityIds, executionInstructions: [], truthConstraints: [] }),
    titanAdapters: [adapter('TITAN'), adapter('GODOT')],
    sandboxExecutor: async (request) => ({ status: 'PASSED', outputArtifacts: request.inputArtifacts, observations: ['bounded execution complete'], elapsedMs: 1 }),
    tests: async () => [{ testId: 'functional', kind: 'FUNCTIONAL', required: true, passed: true, evidenceIds: ['functional-proof'], detail: 'behavior executed' }, { testId: 'visual', kind: 'VISUAL', required: true, passed: true, evidenceIds: ['pixel-proof'], detail: 'pixels reflect the scene' }],
  });
  assert.equal(snapshot.phase, 'AWAITING_REVISION');
  assert.ok(snapshot.artifacts.every((artifact) => artifact.truthState === 'VERIFIED'));
  assert.ok(snapshot.events.some((event) => event.action === 'paths.proposed'));
  assert.ok(snapshot.events.some((event) => event.action === 'bundle.generated'));
  assert.ok(snapshot.events.some((event) => event.action === 'stack.planned'));
  assert.ok(snapshot.events.some((event) => event.action === 'verification.started'));
  snapshot = loop.requestRevision('run-e2e', ['Make the simulation respond to a voice-selected entity'], capabilities);
  assert.equal(snapshot.phase, 'AWAITING_USER_CHOICE');
  assert.ok(snapshot.request.requestedChanges.includes('Make the simulation respond to a voice-selected entity'));
  assert.equal(snapshot.proposals.length, 3);
  assert.ok(snapshot.events.some((event) => event.action === 'revision.replanning'));

  const revisionLoop = new SolomonRuntimeLoop();
  let revisionSnapshot = revisionLoop.begin({ runId: 'run-revise', conversationId: 'conversation-revise', tenantId: 'primary', userId: 'operator', objective: 'Build and repair a verified twin', inputMode: 'TEXT', observations: [{ receiptId: 'brief', sourceId: 'upload://repair', sourceKind: 'UPLOAD', claimKey: 'repair', statement: 'The twin must pass the functional proof', confidence: 1 }], requiredVerification: ['functional'], capabilities });
  let revisions = 0;
  let testPass = 0;
  revisionSnapshot = await revisionLoop.chooseAndExecute({ runId: 'run-revise', proposalId: revisionSnapshot.proposals[0].proposalId }, {
    generateBundle: async (_run, selection) => ({ bundleId: 'bundle-revise-0', runId: 'run-revise', sourceArtifacts: [], sceneArtifacts: [{ artifactId: 'source-scene', kind: 'SCENE', uri: 'memory://source' }], engineScriptArtifacts: [], configurationArtifacts: [], testHarnessArtifacts: [], securityHarnessArtifacts: [], targetCapabilityIds: selection.selectedCapabilityIds, executionInstructions: [], truthConstraints: [] }),
    reviseBundle: async (_run, bundle, feedback, pass) => { revisions += 1; assert.ok(feedback.length > 0); return { ...bundle, bundleId: `bundle-revise-${pass}` }; },
    maxBuildPasses: 2,
    titanAdapters: [adapter('TITAN'), adapter('GODOT')],
    sandboxExecutor: async (request) => ({ status: 'PASSED', outputArtifacts: request.inputArtifacts, observations: ['isolated'], elapsedMs: 1 }),
    tests: async () => { testPass += 1; return [{ testId: 'functional', kind: 'FUNCTIONAL', required: true, passed: testPass > 1, evidenceIds: testPass > 1 ? ['repair-proof'] : [], detail: testPass > 1 ? 'repaired' : 'first pass failed' }]; },
  });
  assert.equal(revisionSnapshot.phase, 'AWAITING_REVISION');
  assert.equal(revisions, 1);
  assert.ok(revisionSnapshot.events.some((event) => event.action === 'generation.revision'));
  console.log(`SOLOMON_RUNTIME_LOOP PASS · ${snapshot.events.length} events from grounded voice objective to verified manipulatable result`);
}
main().catch((error) => { console.error(error); process.exit(1); });
