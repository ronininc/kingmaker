#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { customizePathSelection, planSolomonPaths, type AvailableCapability } from '../../server/src/runtime/solomon-path-planner.js';

const capabilities: AvailableCapability[] = [
  { capabilityId: 'codegen', label: 'Universal CodeGen', engineIds: ['codegen.solomon'], available: true, local: true, quality: 'HIGH', speed: 'BALANCED', privacy: 'LOCAL', purposes: ['code application scene simulation security automation'] },
  { capabilityId: 'titan-stack', label: 'Titan Stack', engineIds: ['titan.stack'], available: true, local: true, quality: 'HIGH', speed: 'BALANCED', privacy: 'LOCAL', purposes: ['test render simulate visual interactive'] },
  { capabilityId: 'security-analysis', label: 'Security analysis', engineIds: ['titan.stack'], available: true, local: true, quality: 'STANDARD', speed: 'FAST', privacy: 'LOCAL', purposes: ['security attack threat sandbox'] },
  { capabilityId: 'interactive-runtime', label: 'Godot interactive runtime', engineIds: ['spatial.godot'], available: true, local: true, quality: 'HIGH', speed: 'BALANCED', privacy: 'LOCAL', purposes: ['interactive twin simulation voice visual'] },
  { capabilityId: 'investigative-intelligence', label: 'OpenAleph', engineIds: ['intelligence.openaleph'], available: true, local: true, quality: 'HIGH', speed: 'SLOW', privacy: 'LOCAL', purposes: ['document ingest entity graph cross reference search'] },
];
const truth = { envelopeId: 'truth', runId: 'run-path', facts: [], assumptions: [], unknowns: [], conflicts: [], sourceIds: [], contextReceiptIds: [], confidence: .9, researchPerformed: true, requiredVerification: ['security','visual'], revision: 1 };
const proposals = planSolomonPaths({ runId: 'run-path', objective: 'build an interactive visual security twin to simulate an attack', truth, capabilities });
assert.equal(proposals.length, 3);
assert.equal(proposals.filter((proposal) => proposal.recommended).length, 1);
assert.ok(proposals.every((proposal) => proposal.capabilities.some((item) => item.capabilityId === 'codegen')));
assert.ok(proposals.every((proposal) => proposal.capabilities.some((item) => item.capabilityId === 'titan-stack')));
assert.ok(proposals[0].capabilities.some((item) => item.capabilityId === 'security-analysis'));
assert.ok(proposals[0].capabilities.some((item) => item.capabilityId === 'interactive-runtime'));

let selection = customizePathSelection({ runId: 'run-path', proposal: proposals[0], parameterOverrides: { 'execution.quality': 'HIGH' }, customInstructions: ['Show the attack path in red.'] });
selection = customizePathSelection({ runId: 'run-path', proposal: proposals[0], previous: selection, selectedCapabilityIds: [...selection.selectedCapabilityIds, 'investigative-intelligence'], customInstructions: ['Use OpenAleph for entity cross-references.'] });
assert.equal(selection.revision, 2);
assert.ok(selection.selectedCapabilityIds.includes('investigative-intelligence'));
assert.deepEqual(selection.customInstructions, ['Show the attack path in red.','Use OpenAleph for entity cross-references.']);
assert.throws(() => customizePathSelection({ runId: 'run-path', proposal: proposals[0], selectedCapabilityIds: ['interactive-runtime'] }), /CANONICAL_CAPABILITY_REQUIRED/);
console.log('SOLOMON_PATH_PLANNER PASS · grounded alternatives, combination, customization, and canonical CodeGen/Titan invariants proven');
