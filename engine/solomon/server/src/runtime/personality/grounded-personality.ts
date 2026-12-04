// Personality × GroundedResponsePacket integration.
//
// The governed personality core styles DELIVERY only. This module applies it to
// the ONE canonical GroundedResponsePacket, producing a typed presentation
// envelope. The packet itself (renderPlan / narrationPlan / sequence) is NEVER
// mutated; the envelope carries styled prose plus verbatim copies of the
// canonical claim set, evidence references, uncertainties, truth states,
// proposed actions, proof gates, render sequence, and narration authorization —
// so invariance is proven structurally (content hash before/after styling).
//
// Flow: canonical content → context clamp → personality presentation → invariance
// validation → Professional fallback on any mismatch → envelope. No second answer.

import type {
  GroundedResponsePacket,
  EvidenceNode,
} from '../../runtime_orchestrator/grounded-response-packet.js';
import { buildGovernedSequence } from '../../runtime_orchestrator/grounded-response-packet.js';
import {
  stylePersonalityResponseGoverned,
  validateStyledResponse,
  contentInvariantHash,
  normalizePersonalitySettings,
  type GovernedResponseContent,
  type ResponseContext,
  type PersonalityProfile,
} from './solomon-personality.js';

export interface PersonalityPresentationEnvelope {
  schemaVersion: 'personality-presentation-v1';
  packetId: string;
  savedOffensiveLevel: number;
  effectiveOffensiveLevel: number;
  personalityProfile: PersonalityProfile;
  profanityAllowed: boolean;
  contextClampReason: string | null;
  styledDisplaySummary: string;
  styledSpokenSummary: string;
  fellBackToProfessional: boolean;
  invarianceValid: boolean;
  // Verbatim copies of the immutable canonical facts (proof they are unchanged).
  canonicalClaimSet: string[];
  evidenceReferences: string[];
  uncertainties: string[];
  truthStates: { nodeId: string; kind: string }[];
  proposedActions: { id: string; classification: 'proposal' | 'execution'; label: string }[];
  proofGates: string[];
  renderSequence: { type: string; id: string; sequenceIndex: number }[];
  narrationAuthorization: { cueId: string; requiresCommitIds: string[] }[];
  /** Hash of the canonical content — identical across every personality level. */
  invariantHash: string;
}

function allNodes(packet: GroundedResponsePacket): EvidenceNode[] {
  return packet.renderPlan.flatMap((c) => c.nodes);
}

const NUMBER_RE = /\b\d[\d,.:%-]*\b/g;

/** Extract the immutable governed content from the one packet. */
export function extractGovernedContent(
  packet: GroundedResponsePacket,
  extra?: { proposedActions?: GovernedResponseContent['proposedActions']; criticalWarnings?: string[]; connectorStatuses?: string[] },
): GovernedResponseContent {
  const nodes = allNodes(packet);
  const claims = nodes.filter((n) => n.kind === 'claim').map((n) => n.label);
  const uncertainties = nodes.filter((n) => n.kind === 'unknown').map((n) => n.label);
  const sourceRefs = nodes.filter((n) => n.kind === 'source').map((n) => n.sourceRef ?? n.label);
  const proofGates = nodes.filter((n) => n.kind === 'proof').map((n) => n.proofGateId ?? n.nodeId);

  // Verbatim tokens that MUST survive in the styled PROSE: numeric values from
  // the claims (dropping a number would be a factual mutation). Evidence refs and
  // proof-gate IDs are NOT prose tokens — their invariance is proven structurally
  // (the presentation envelope copies them verbatim from this same packet, and
  // they are compared across every level), not by requiring them in the summary.
  const numbers = claims.flatMap((c) => c.match(NUMBER_RE) ?? []);
  const verbatimTokens = [...new Set(numbers)].filter(Boolean);
  void sourceRefs;

  return {
    claims,
    criticalWarnings: extra?.criticalWarnings ?? nodes.filter((n) => n.kind === 'contradiction').map((n) => n.label),
    verbatimTokens,
    proposedActions: extra?.proposedActions ?? [],
    uncertainties,
    connectorStatuses: extra?.connectorStatuses ?? [],
    approvals: proofGates,
  };
}

/**
 * Apply governed personality to the packet. The packet is returned UNCHANGED;
 * the styled prose + invariance proof ride in the envelope.
 */
export function applyPersonalityToPacket(
  packet: GroundedResponsePacket,
  rawSettings: unknown,
  context: ResponseContext = 'private_operator',
  extra?: { proposedActions?: GovernedResponseContent['proposedActions']; criticalWarnings?: string[]; connectorStatuses?: string[] },
): { packet: GroundedResponsePacket; presentation: PersonalityPresentationEnvelope } {
  const settings = normalizePersonalitySettings(rawSettings);
  const content = extractGovernedContent(packet, extra);
  const styled = stylePersonalityResponseGoverned(content, settings, context);
  const invariance = validateStyledResponse(styled, content);

  const nodes = allNodes(packet);
  const sequence = buildGovernedSequence(packet).map((s) =>
    s.type === 'render_commit'
      ? { type: 'render_commit', id: s.commitId, sequenceIndex: s.sequenceIndex }
      : { type: 'speak', id: s.cueId, sequenceIndex: -1 },
  );

  const presentation: PersonalityPresentationEnvelope = {
    schemaVersion: 'personality-presentation-v1',
    packetId: packet.packetId,
    savedOffensiveLevel: styled.envelope.savedLevel,
    effectiveOffensiveLevel: styled.envelope.effectiveLevel,
    personalityProfile: styled.envelope.profile,
    profanityAllowed: styled.envelope.profanityAllowed,
    contextClampReason: styled.envelope.contextClampReason,
    styledDisplaySummary: styled.styledDisplaySummary,
    styledSpokenSummary: styled.styledSpokenSummary,
    fellBackToProfessional: styled.fellBackToProfessional || !invariance.valid,
    invarianceValid: invariance.valid,
    canonicalClaimSet: content.claims,
    evidenceReferences: nodes.filter((n) => n.kind === 'source').map((n) => n.sourceRef ?? n.label),
    uncertainties: content.uncertainties,
    truthStates: nodes.map((n) => ({ nodeId: n.nodeId, kind: n.kind })),
    proposedActions: content.proposedActions,
    proofGates: content.approvals,
    renderSequence: sequence,
    narrationAuthorization: packet.narrationPlan.map((cue) => ({ cueId: cue.cueId, requiresCommitIds: cue.requiresCommitIds })),
    invariantHash: contentInvariantHash(content),
  };

  return { packet, presentation };
}
