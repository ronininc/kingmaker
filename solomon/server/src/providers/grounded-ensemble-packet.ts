// ── Perception firewall: reconciled ensemble → GroundedResponsePacket ────────────────────────────
// The hostile-oracle doctrine's perception rule: the operator NEVER sees a raw, un-vetted frontier
// string — only Solomon's reconciled, attributed synthesis. This bridge takes the synthesize()
// output (a ProviderReasoningResult carrying the merged verdict + per-provider attribution +
// divergence) and emits a fail-closed GroundedResponsePacket evidence graph:
//   • ONE `claim` node = Solomon's synthesized answer (the only thing spoken).
//   • ONE `source` node per contributing brain = attribution, never raw content; a brain the drift
//     monitor FLAGGED is marked quarantined, not silently trusted.
//   • ONE `proof` node = the governance gate (hostile-inbound inspection + reconciliation).
//   • a `contradiction` node when the brains disagreed, so divergence is visible, not hidden.
// The claim is `derived_from` each source and `gated_by` the proof; a contradiction `contradicts`
// the claim. validateGroundedResponsePacket (fail-closed) accepts the result — every highlight
// resolves to a real, correctly-typed node.

import type { ProviderReasoningResult } from '../../../contracts/types.js';
import {
  GROUNDED_RESPONSE_PACKET_SCHEMA_VERSION,
  type EvidenceEdge,
  type EvidenceNode,
  type GroundedResponsePacket,
  type NarrationCue,
  type RenderCommit,
  validateGroundedResponsePacket,
} from '../runtime_orchestrator/grounded-response-packet.js';

export interface EnsembleContributor {
  /** Display label of the contributing runtime (e.g. "Anthropic Runtime"). */
  label: string;
  /** Was this an external brain that went through the hostile-inbound inspection? */
  inspected: boolean;
  /** Did it pass the drift scan? (Meaningless when inspected=false.) */
  clean: boolean;
}

export interface EnsembleGroundingInput {
  sessionId: string;
  tenantId: string;
  traceId?: string;
  /** The reconciled synthesize() output. */
  result: ProviderReasoningResult;
  /** The brains that contributed, with their drift-scan verdicts. */
  contributors: EnsembleContributor[];
}

function safeId(prefix: string, raw: string): string {
  const safe = String(raw ?? '').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 40) || 'x';
  return `${prefix}:${safe}`;
}

export function groundedPacketFromEnsemble(input: EnsembleGroundingInput): GroundedResponsePacket {
  const { result } = input;
  const commitId = 'commit:frontier-ensemble';
  const nodes: EvidenceNode[] = [];
  const edges: EvidenceEdge[] = [];

  // The synthesized CLAIM — Solomon's reconciled answer, the ONLY thing surfaced/spoken.
  const claimId = 'claim:synthesis';
  nodes.push({
    nodeId: claimId,
    kind: 'claim',
    label: `${result.verdict} · ${(result.confidence * 100).toFixed(0)}% confidence`,
    accessibleText: result.executiveSummary || `Solomon's reconciled verdict: ${result.verdict}.`,
  });

  // One SOURCE node per contributing brain — attribution only, never raw content.
  const contributors = input.contributors.length > 0
    ? input.contributors
    : [{ label: result.providerDisplayName || result.rawModel || 'advisory source', inspected: false, clean: true }];
  const sourceIds: string[] = [];
  const usedIds = new Set<string>();
  contributors.forEach((contributor, index) => {
    let id = safeId('source', contributor.label || `src-${index}`);
    while (usedIds.has(id)) id = `${id}.${index}`;
    usedIds.add(id);
    sourceIds.push(id);
    const status = !contributor.inspected
      ? 'local/trusted'
      : contributor.clean
        ? 'hostile-vetted · passed drift scan'
        : 'FLAGGED by drift monitor — quarantined, not trusted';
    nodes.push({
      nodeId: id,
      kind: 'source',
      label: contributor.label,
      accessibleText: `Advisory source (${status}): ${contributor.label}`,
      sourceRef: contributor.label,
    });
    // Solomon's claim is DERIVED FROM each contributing source (visible attribution).
    edges.push({ edgeId: `edge:${claimId}|derived_from|${id}`, from: claimId, to: id, relation: 'derived_from' });
  });

  // The GOVERNANCE proof gate: hostile-inbound inspection + reconciliation.
  const cleanCount = contributors.filter((contributor) => !contributor.inspected || contributor.clean).length;
  const proofId = 'proof:governed-synthesis';
  nodes.push({
    nodeId: proofId,
    kind: 'proof',
    label: 'Governed synthesis',
    accessibleText: `Reconciled by Solomon from ${contributors.length} advisory source(s); ${cleanCount} passed the drift scan. Outcome: ${result.divergenceInfo?.outcome ?? 'SINGLE'}.`,
    proofGateId: 'frontier-ensemble-reconciliation',
  });
  edges.push({ edgeId: `edge:${claimId}|gated_by|${proofId}`, from: claimId, to: proofId, relation: 'gated_by' });

  // If the brains disagreed, surface the divergence as a contradiction (visible, not hidden).
  const contradictionIds: string[] = [];
  if (result.divergenceInfo?.outcome === 'DISAGREEMENT') {
    const conId = 'contradiction:divergence';
    contradictionIds.push(conId);
    nodes.push({
      nodeId: conId,
      kind: 'contradiction',
      label: 'Providers disagreed',
      accessibleText: result.divergenceInfo.summary || 'The advisory sources diverged; the conservative verdict was applied.',
    });
    edges.push({ edgeId: `edge:${conId}|contradicts|${claimId}`, from: conId, to: claimId, relation: 'contradicts' });
  }

  const renderPlan: RenderCommit[] = [{ commitId, sequenceIndex: 0, nodes, edges }];

  const cue: NarrationCue = {
    cueId: 'cue:synthesis',
    sequenceIndex: 0,
    text: result.executiveSummary || `Solomon's reconciled verdict is ${result.verdict}.`,
    requiresCommitIds: [commitId],
    highlight: {
      nodeIds: [claimId],
      edgeIds: edges.map((edge) => edge.edgeId),
      sourceIds,
      unknownIds: [],
      contradictionIds,
      proofGateIds: [proofId],
    },
  };

  return {
    schemaVersion: GROUNDED_RESPONSE_PACKET_SCHEMA_VERSION,
    packetId: `grp:ensemble:${input.traceId ?? input.sessionId}`,
    sessionId: input.sessionId,
    tenantId: input.tenantId,
    renderPlan,
    narrationPlan: [cue],
    createdAt: new Date().toISOString(),
  };
}

/**
 * Fold the perception firewall INTO the live packet. The base packet (built from the runtime trace)
 * stays the answer's evidence graph and keeps its narration; the firewall contributes its render
 * commit — per-brain attribution, the drift-scan proof gate, and any divergence — appended after the
 * base commits. Its narration cue is deliberately NOT carried: the base already speaks the answer,
 * and a second cue would speak it twice.
 *
 * No-op when no external brain was inspected (a local-only answer has nothing to firewall). Fail-closed
 * to the UNCHANGED base when the merged packet does not validate — the firewall never costs the
 * operator the evidence they already had.
 */
export function withEnsembleFirewall(
  base: GroundedResponsePacket,
  input: Omit<EnsembleGroundingInput, 'sessionId' | 'tenantId'>,
): GroundedResponsePacket {
  if (!input.contributors.some((contributor) => contributor.inspected)) return base;
  const firewall = groundedPacketFromEnsemble({ ...input, sessionId: base.sessionId, tenantId: base.tenantId });
  const offset = base.renderPlan.reduce((max, commit) => Math.max(max, commit.sequenceIndex + 1), 0);
  const merged: GroundedResponsePacket = {
    ...base,
    renderPlan: [
      ...base.renderPlan,
      ...firewall.renderPlan.map((commit) => ({ ...commit, sequenceIndex: commit.sequenceIndex + offset })),
    ],
  };
  return validateGroundedResponsePacket(merged).valid ? merged : base;
}
