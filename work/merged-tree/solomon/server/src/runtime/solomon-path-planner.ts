import { createHash } from 'node:crypto';
import type { CapabilitySelection, SolomonPathProposal, TruthEnvelope, UserPathSelection } from '../../../contracts/solomon-runtime-architecture.js';

export interface AvailableCapability {
  capabilityId: string;
  label: string;
  toolId?: string;
  engineIds: string[];
  available: boolean;
  local: boolean;
  quality: 'STANDARD' | 'HIGH';
  speed: 'FAST' | 'BALANCED' | 'SLOW';
  privacy: 'LOCAL' | 'GOVERNED_EXTERNAL';
  purposes: string[];
}

export interface PlanSolomonPathsInput {
  runId: string;
  objective: string;
  truth: TruthEnvelope;
  capabilities: AvailableCapability[];
}

function id(prefix: string, value: unknown): string {
  return `${prefix}-${createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)}`;
}

function objectiveTerms(objective: string): Set<string> {
  return new Set(objective.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((term) => term.length > 2));
}

function relevance(capability: AvailableCapability, terms: Set<string>): number {
  const text = `${capability.capabilityId} ${capability.label} ${capability.purposes.join(' ')}`.toLowerCase();
  let score = 0;
  for (const term of terms) if (text.includes(term)) score += 1;
  if (capability.capabilityId === 'codegen') score += 2; // every executable creation is implemented through CodeGen
  if (capability.capabilityId === 'titan-stack') score += 2; // every generated result is tested through Titan
  return score;
}

function selected(capability: AvailableCapability, required: boolean): CapabilitySelection {
  return { capabilityId: capability.capabilityId, toolId: capability.toolId, engineIds: [...capability.engineIds], reason: required ? 'Required by the objective and canonical Solomon execution loop.' : 'Optional enhancement selected for this path.', required };
}

export function planSolomonPaths(input: PlanSolomonPathsInput): SolomonPathProposal[] {
  if (input.truth.runId !== input.runId) throw new Error('PATH_TRUTH_RUN_MISMATCH');
  if (input.truth.unknowns.some((unknown) => unknown.blocking)) throw new Error('BLOCKING_TRUTH_UNKNOWN_REQUIRES_USER_INPUT');
  const available = input.capabilities.filter((capability) => capability.available);
  const terms = objectiveTerms(input.objective);
  const ranked = available.map((capability) => ({ capability, score: relevance(capability, terms) }))
    .sort((left, right) => right.score - left.score || left.capability.capabilityId.localeCompare(right.capability.capabilityId));
  const coreIds = new Set(['codegen', 'titan-stack']);
  const core = ranked.filter(({ capability }) => coreIds.has(capability.capabilityId));
  if (core.length !== coreIds.size) throw new Error('CANONICAL_CODEGEN_TITAN_CAPABILITIES_UNAVAILABLE');
  const relevant = ranked.filter(({ score, capability }) => score > 0 && !coreIds.has(capability.capabilityId));
  const base = [...core.map(({ capability }) => selected(capability, true)), ...relevant.slice(0, 4).map(({ capability }) => selected(capability, true))];
  const localEnhancements = ranked.filter(({ capability }) => capability.local && !base.some((item) => item.capabilityId === capability.capabilityId)).slice(0, 2);
  const qualityEnhancements = ranked.filter(({ capability }) => capability.quality === 'HIGH' && !base.some((item) => item.capabilityId === capability.capabilityId)).slice(0, 3);

  const make = (suffix: string, label: string, summary: string, capabilities: CapabilitySelection[], recommended: boolean, tradeoffs: SolomonPathProposal['tradeoffs']): SolomonPathProposal => ({
    proposalId: id('path', [input.runId, suffix, capabilities.map((item) => item.capabilityId)]), runId: input.runId, label, summary, recommended,
    capabilities, tradeoffs,
    requiredInputIds: input.truth.unknowns.map((unknown) => unknown.id),
    requiredApprovals: capabilities.some((item) => input.capabilities.find((capability) => capability.capabilityId === item.capabilityId)?.privacy === 'GOVERNED_EXTERNAL') ? ['external-processing'] : [],
    editableParameters: [
      { id: 'execution.privacy', label: 'Execution privacy', value: recommended ? 'LOCAL_PREFERRED' : suffix === 'quality' ? 'GOVERNED_EXTERNAL_ALLOWED' : 'LOCAL_ONLY', choices: ['LOCAL_ONLY','LOCAL_PREFERRED','GOVERNED_EXTERNAL_ALLOWED'] },
      { id: 'execution.quality', label: 'Quality target', value: suffix === 'quality' ? 'HIGH' : 'STANDARD', choices: ['STANDARD','HIGH'] },
      { id: 'result.interactive', label: 'Keep result voice-manipulatable', value: true, choices: [true,false] },
    ], truthEnvelopeRevision: input.truth.revision,
  });

  return [
    make('balanced', 'Balanced interactive build', 'Implements the objective with CodeGen, executes it through Titan, and uses the most relevant available capabilities.', base, true, [{ dimension: 'balance', benefit: 'Uses the strongest directly relevant local and managed capabilities.', cost: 'May require more than one engine.' }]),
    make('local', 'Local-first build', 'Keeps execution local and uses available local enhancements.', [...base, ...localEnhancements.map(({ capability }) => selected(capability, false))], false, [{ dimension: 'privacy', benefit: 'Keeps processing local.', cost: 'May reduce visual quality or capability availability.' }]),
    make('quality', 'Highest-quality build', 'Adds available high-quality engines while preserving the same verified CodeGen-to-Titan loop.', [...base, ...qualityEnhancements.map(({ capability }) => selected(capability, false))], false, [{ dimension: 'quality', benefit: 'Uses the highest-quality available engines.', cost: 'May take longer and require governed external processing.' }]),
  ];
}

export function customizePathSelection(input: {
  runId: string;
  proposal: SolomonPathProposal;
  selectedCapabilityIds?: string[];
  rejectedCapabilityIds?: string[];
  parameterOverrides?: Record<string, unknown>;
  customInstructions?: string[];
  previous?: UserPathSelection;
}): UserPathSelection {
  if (input.proposal.runId !== input.runId) throw new Error('CUSTOMIZATION_RUN_MISMATCH');
  const selectedCapabilityIds = [...new Set(input.selectedCapabilityIds ?? input.proposal.capabilities.map((item) => item.capabilityId))];
  for (const required of ['codegen', 'titan-stack']) if (!selectedCapabilityIds.includes(required)) throw new Error(`CANONICAL_CAPABILITY_REQUIRED:${required}`);
  const rejectedCapabilityIds = [...new Set(input.rejectedCapabilityIds ?? [])].filter((id) => !selectedCapabilityIds.includes(id));
  return {
    selectionId: input.previous?.selectionId ?? id('selection', [input.runId, input.proposal.proposalId]),
    runId: input.runId, proposalId: input.proposal.proposalId, selectedCapabilityIds, rejectedCapabilityIds,
    parameterOverrides: { ...(input.previous?.parameterOverrides ?? {}), ...(input.parameterOverrides ?? {}) },
    customInstructions: [...(input.previous?.customInstructions ?? []), ...(input.customInstructions ?? [])],
    approvalState: input.proposal.requiredApprovals.length ? 'PENDING' : 'NOT_REQUIRED',
    revision: (input.previous?.revision ?? 0) + 1,
  };
}
