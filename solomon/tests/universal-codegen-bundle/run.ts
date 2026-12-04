#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { buildUniversalCodeGenBundle } from '../../server/src/runtime/universal-codegen-bundle.js';

const input = {
  runId: 'run-codegen', tenantId: 'primary', userId: 'operator', objective: 'Build an interactive security twin', truthConstraints: ['Attack target is sandbox-only.'],
  selection: { selectionId: 'selection', runId: 'run-codegen', proposalId: 'path', selectedCapabilityIds: ['codegen','titan-stack','interactive-runtime','security-analysis'], rejectedCapabilityIds: [], parameterOverrides: {}, customInstructions: ['Make every scene entity voice-addressable.'], approvalState: 'NOT_REQUIRED' as const, revision: 1 },
};
const result = {
  project: { projectId: 'project', projectName: 'Security Twin', projectType: 'full_stack_app' as const, rootPath: '/tmp/project', filePaths: ['src/index.ts','godot/main.tscn','godot/voice.gd','tests/runtime.test.ts','security/attack-harness.ts','titan-manifest.json'], updatedAt: new Date(0).toISOString() },
  requestMode: 'CREATE' as const, outputTruth: 'TESTED' as const, inquirySourcePath: 'LOCAL_CORPUS' as never, inquiryPipeline: {} as never, internetMode: 'OFF' as never, requirements: [], validationChecks: [], blockedReasons: [], summary: 'generated', auditHash: 'hash', usedUploadedContext: false,
};
const bundle = buildUniversalCodeGenBundle(input, result);
assert.equal(bundle.runId, input.runId);
assert.ok(bundle.sourceArtifacts.some((artifact) => artifact.uri.endsWith('src/index.ts')));
assert.ok(bundle.sceneArtifacts.some((artifact) => artifact.uri.endsWith('main.tscn')));
assert.ok(bundle.engineScriptArtifacts.some((artifact) => artifact.uri.endsWith('voice.gd')));
assert.ok(bundle.testHarnessArtifacts.some((artifact) => artifact.uri.endsWith('runtime.test.ts')));
assert.ok(bundle.securityHarnessArtifacts.some((artifact) => artifact.uri.endsWith('attack-harness.ts')));
assert.ok(bundle.configurationArtifacts.some((artifact) => artifact.uri.endsWith('titan-manifest.json')));
assert.match(bundle.truthConstraints.join(' '), /not Titan-stack verification/i);
assert.match(bundle.executionInstructions.join(' '), /Titan stack/i);
assert.throws(() => buildUniversalCodeGenBundle({ ...input, selection: { ...input.selection, selectedCapabilityIds: ['codegen'] } }, result), /TITAN_SELECTION_REQUIRED/);
console.log('UNIVERSAL_CODEGEN_BUNDLE PASS · arbitrary code, scenes, engine scripts, security, tests, and Titan handoff classified');
