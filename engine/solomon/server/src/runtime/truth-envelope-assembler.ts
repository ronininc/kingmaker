import { createHash } from 'node:crypto';
import type { GroundedClaim, TruthEnvelope } from '../../../contracts/solomon-runtime-architecture.js';

export type ContextSourceKind = 'KNOWLEDGE_BASE' | 'UPLOAD' | 'INTERNET' | 'PRIOR_EVIDENCE' | 'TWIN_STATE' | 'RUNTIME_OBSERVATION';

export interface ContextObservation {
  receiptId: string;
  sourceId: string;
  sourceKind: ContextSourceKind;
  /** Stable semantic key: observations sharing a key are claims about the same thing. */
  claimKey: string;
  statement: string;
  confidence: number;
  observedAt?: string;
  verified?: boolean;
}

export interface AssembleTruthEnvelopeInput {
  runId: string;
  observations: ContextObservation[];
  assumptions?: Array<{ statement: string; confirmed?: boolean }>;
  unknowns?: Array<{ question: string; blocking?: boolean }>;
  requiredVerification?: string[];
  previous?: TruthEnvelope;
}

function stableId(prefix: string, value: unknown): string {
  return `${prefix}-${createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 20)}`;
}

function normalizedConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function canonicalStatement(value: string): string { return value.trim().replace(/\s+/g, ' '); }

export function assembleTruthEnvelope(input: AssembleTruthEnvelopeInput): TruthEnvelope {
  if (!input.runId.trim()) throw new Error('TRUTH_RUN_ID_REQUIRED');
  const observations = input.observations.map((observation) => ({
    ...observation,
    claimKey: observation.claimKey.trim(),
    statement: canonicalStatement(observation.statement),
    confidence: normalizedConfidence(observation.confidence),
  })).filter((observation) => observation.receiptId && observation.sourceId && observation.claimKey && observation.statement);

  const grouped = new Map<string, ContextObservation[]>();
  for (const observation of observations) grouped.set(observation.claimKey, [...(grouped.get(observation.claimKey) ?? []), observation]);

  const facts: GroundedClaim[] = [];
  const conflicts: TruthEnvelope['conflicts'] = [];
  for (const [claimKey, group] of [...grouped].sort(([left], [right]) => left.localeCompare(right))) {
    const byStatement = new Map<string, ContextObservation[]>();
    for (const observation of group) byStatement.set(observation.statement.toLowerCase(), [...(byStatement.get(observation.statement.toLowerCase()) ?? []), observation]);
    const variants = [...byStatement.values()];
    const claims = variants.map((variant) => {
      const confidence = variant.reduce((sum, observation) => sum + observation.confidence, 0) / variant.length;
      const claim: GroundedClaim = {
        claimId: stableId('claim', [claimKey, variant[0].statement]),
        statement: variant[0].statement,
        sourceIds: [...new Set(variant.map((observation) => observation.sourceId))].sort(),
        confidence: normalizedConfidence(confidence),
      };
      facts.push(claim);
      return claim;
    });
    if (claims.length > 1) {
      conflicts.push({ id: stableId('conflict', [claimKey, claims.map((claim) => claim.claimId)]), claimIds: claims.map((claim) => claim.claimId), summary: `Sources disagree about ${claimKey}; Solomon must not silently choose a variant.` });
    }
  }

  const assumptions = (input.assumptions ?? []).map((assumption) => ({
    id: stableId('assumption', assumption.statement), statement: canonicalStatement(assumption.statement), confirmed: assumption.confirmed === true,
  })).filter((assumption) => assumption.statement);
  const unknowns = (input.unknowns ?? []).map((unknown) => ({
    id: stableId('unknown', unknown.question), question: canonicalStatement(unknown.question), blocking: unknown.blocking === true,
  })).filter((unknown) => unknown.question);
  const baseConfidence = facts.length ? facts.reduce((sum, claim) => sum + claim.confidence, 0) / facts.length : 0;
  const conflictPenalty = Math.min(.5, conflicts.length * .15);
  const unknownPenalty = Math.min(.35, unknowns.filter((unknown) => unknown.blocking).length * .1);
  const confidence = normalizedConfidence(baseConfidence - conflictPenalty - unknownPenalty);
  const sourceIds = [...new Set(observations.map((observation) => observation.sourceId))].sort();
  const contextReceiptIds = [...new Set(observations.map((observation) => observation.receiptId))].sort();
  const revision = (input.previous?.revision ?? 0) + 1;
  return {
    envelopeId: stableId('truth', [input.runId, revision, facts, assumptions, unknowns, conflicts]),
    runId: input.runId, facts, assumptions, unknowns, conflicts, sourceIds, contextReceiptIds, confidence,
    researchPerformed: observations.some((observation) => observation.sourceKind === 'INTERNET'),
    requiredVerification: [...new Set(input.requiredVerification ?? input.previous?.requiredVerification ?? [])].sort(),
    revision,
  };
}

export function extendTruthEnvelopeWithVerification(
  previous: TruthEnvelope,
  observations: ContextObservation[],
  satisfiedVerificationIds: string[],
): TruthEnvelope {
  const remaining = previous.requiredVerification.filter((id) => !satisfiedVerificationIds.includes(id));
  const priorObservations: ContextObservation[] = previous.facts.flatMap((claim) => claim.sourceIds.map((sourceId, index) => ({
    receiptId: previous.contextReceiptIds[index] ?? `prior-${claim.claimId}-${index}`,
    sourceId,
    sourceKind: 'PRIOR_EVIDENCE' as const,
    claimKey: claim.claimId,
    statement: claim.statement,
    confidence: claim.confidence,
    verified: true,
  })));
  return assembleTruthEnvelope({
    runId: previous.runId,
    previous,
    observations: [...priorObservations, ...observations],
    assumptions: previous.assumptions,
    unknowns: previous.unknowns,
    requiredVerification: remaining,
  });
}
