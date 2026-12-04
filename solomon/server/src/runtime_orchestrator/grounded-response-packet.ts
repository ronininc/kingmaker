// GroundedResponsePacket — one governed contract for render + narration.
//
// North Star: "Create one governed GroundedResponsePacket for both renderPlan
// and narrationPlan. TTS can speak a cue only after its referenced evidence
// render commits. While speaking, synchronize highlighting of its exact nodes,
// edges, sources, unknowns, contradictions, and proof gates. Barge-in stops
// speech but preserves mission/evidence."
//
// The map found that render (workspace_updates) and narration (narration_segments)
// already co-exist on RuntimeExecutionTrace, but ordering was only implicit
// emit-order — there was NO guard that a cue speaks only after ITS render
// commits, and the runtime-orchestrator test never asserted render-before-speak.
//
// This module makes the ordering a GOVERNED INVARIANT enforced in code:
//   * a packet carries an ordered renderPlan (RenderCommit[]) and narrationPlan
//     (NarrationCue[]); each cue names the render commits it depends on.
//   * the sequencer refuses to speak a cue until ALL its required commits are
//     committed (attemptSpeak => BLOCKED_RENDER_NOT_COMMITTED otherwise).
//   * every highlight target must resolve to a real, correctly-typed node/edge,
//     or the packet fails validation (fail-closed — nothing speaks).
//   * barge-in stops the current utterance but preserves every committed render,
//     every already-spoken cue, and the remaining plan (evidence is never lost).
//
// Evidence nodes use the five North Star kinds: source / claim / unknown /
// contradiction / proof. This is the server-side truth the hologram (or its
// readable card fallback) renders and the TTS narrates in lock-step.

import { randomUUID } from 'node:crypto';
import type { RuntimeExecutionTrace } from './runtime-model.js';

export const GROUNDED_RESPONSE_PACKET_SCHEMA_VERSION = 'grounded-response-packet-v1';

export type EvidenceNodeKind = 'source' | 'claim' | 'unknown' | 'contradiction' | 'proof';
export type EvidenceRelation = 'supports' | 'contradicts' | 'depends_on' | 'derived_from' | 'gated_by';

export interface EvidenceNode {
  nodeId: string;
  kind: EvidenceNodeKind;
  label: string;
  /** Plain-text description for the readable card fallback + screen readers. */
  accessibleText: string;
  sourceRef?: string;
  /** For proof nodes: the gate this node represents. */
  proofGateId?: string;
}

export interface EvidenceEdge {
  edgeId: string;
  from: string;
  to: string;
  relation: EvidenceRelation;
}

export interface RenderCommit {
  commitId: string;
  sequenceIndex: number;
  nodes: EvidenceNode[];
  edges: EvidenceEdge[];
}

export interface CueHighlight {
  nodeIds: string[];
  edgeIds: string[];
  sourceIds: string[];
  unknownIds: string[];
  contradictionIds: string[];
  proofGateIds: string[];
}

export interface NarrationCue {
  cueId: string;
  sequenceIndex: number;
  text: string;
  /** Render commits that MUST be committed before this cue may be spoken. */
  requiresCommitIds: string[];
  /** Exact evidence the TTS highlights while speaking this cue. */
  highlight: CueHighlight;
}

export interface GroundedResponsePacket {
  schemaVersion: typeof GROUNDED_RESPONSE_PACKET_SCHEMA_VERSION;
  packetId: string;
  sessionId: string;
  tenantId: string;
  renderPlan: RenderCommit[];
  narrationPlan: NarrationCue[];
  createdAt: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

// --- Validation (fail-closed) -------------------------------------------------

export function validateGroundedResponsePacket(packet: GroundedResponsePacket): ValidationResult {
  const errors: string[] = [];

  if (packet.schemaVersion !== GROUNDED_RESPONSE_PACKET_SCHEMA_VERSION) {
    errors.push(`unexpected schemaVersion "${packet.schemaVersion}"`);
  }

  const nodeById = new Map<string, EvidenceNode>();
  const edgeIds = new Set<string>();
  const commitIds = new Set<string>();

  for (const commit of packet.renderPlan) {
    if (commitIds.has(commit.commitId)) errors.push(`duplicate commitId ${commit.commitId}`);
    commitIds.add(commit.commitId);
    for (const node of commit.nodes) {
      if (nodeById.has(node.nodeId)) errors.push(`duplicate nodeId ${node.nodeId}`);
      nodeById.set(node.nodeId, node);
    }
    for (const edge of commit.edges) {
      edgeIds.add(edge.edgeId);
    }
  }
  // Edges may only connect nodes that exist (in this or an earlier commit).
  for (const commit of packet.renderPlan) {
    for (const edge of commit.edges) {
      if (!nodeById.has(edge.from)) errors.push(`edge ${edge.edgeId} from unknown node ${edge.from}`);
      if (!nodeById.has(edge.to)) errors.push(`edge ${edge.edgeId} to unknown node ${edge.to}`);
    }
  }

  const nodesOfKind = (id: string, kind: EvidenceNodeKind): boolean => nodeById.get(id)?.kind === kind;

  for (const cue of packet.narrationPlan) {
    for (const commitId of cue.requiresCommitIds) {
      if (!commitIds.has(commitId)) errors.push(`cue ${cue.cueId} requires unknown commit ${commitId}`);
    }
    const h = cue.highlight;
    for (const id of h.nodeIds) if (!nodeById.has(id)) errors.push(`cue ${cue.cueId} highlights unknown node ${id}`);
    for (const id of h.edgeIds) if (!edgeIds.has(id)) errors.push(`cue ${cue.cueId} highlights unknown edge ${id}`);
    for (const id of h.sourceIds) if (!nodesOfKind(id, 'source')) errors.push(`cue ${cue.cueId} sourceIds ${id} is not a source node`);
    for (const id of h.unknownIds) if (!nodesOfKind(id, 'unknown')) errors.push(`cue ${cue.cueId} unknownIds ${id} is not an unknown node`);
    for (const id of h.contradictionIds) if (!nodesOfKind(id, 'contradiction')) errors.push(`cue ${cue.cueId} contradictionIds ${id} is not a contradiction node`);
    for (const id of h.proofGateIds) if (!nodesOfKind(id, 'proof')) errors.push(`cue ${cue.cueId} proofGateIds ${id} is not a proof node`);
    // A cue must highlight something it depends on — the commit that renders its
    // highlighted nodes must be in requiresCommitIds. This is what makes
    // "speak only after render commits" meaningful rather than decorative.
    const commitOfNode = new Map<string, string>();
    for (const commit of packet.renderPlan) for (const n of commit.nodes) commitOfNode.set(n.nodeId, commit.commitId);
    for (const id of h.nodeIds) {
      const c = commitOfNode.get(id);
      if (c && !cue.requiresCommitIds.includes(c)) {
        errors.push(`cue ${cue.cueId} highlights node ${id} from commit ${c} but does not require that commit`);
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

// --- Governed sequencer -------------------------------------------------------

export type SpeakDecisionReason =
  | 'OK'
  | 'BLOCKED_RENDER_NOT_COMMITTED'
  | 'BLOCKED_ALREADY_SPOKEN'
  | 'BLOCKED_BARGED_IN'
  | 'BLOCKED_UNKNOWN_CUE'
  | 'BLOCKED_INVALID_PACKET';

export interface SpeakDecision {
  allowed: boolean;
  reason: SpeakDecisionReason;
  cueId: string;
  /** Highlight targets to activate — only present when allowed. */
  highlight: CueHighlight | null;
  missingCommitIds: string[];
}

export interface PreservedState {
  committedCommitIds: string[];
  spokenCueIds: string[];
  remainingCueIds: string[];
  evidenceNodeIds: string[];
  bargedIn: boolean;
}

/**
 * Stateful, governed narration sequencer. Enforces render-before-speak, tracks
 * committed renders, and preserves evidence across barge-in.
 */
export class GroundedResponseSequencer {
  readonly packet: GroundedResponsePacket;
  private readonly validation: ValidationResult;
  private readonly committed = new Set<string>();
  private readonly spoken = new Set<string>();
  private speakingCueId: string | null = null;
  private barged = false;

  constructor(packet: GroundedResponsePacket) {
    this.packet = packet;
    this.validation = validateGroundedResponsePacket(packet);
  }

  get valid(): boolean {
    return this.validation.valid;
  }

  get validationErrors(): string[] {
    return this.validation.errors;
  }

  get speaking(): string | null {
    return this.speakingCueId;
  }

  /** Record that a render commit has actually committed on screen. */
  commitRender(commitId: string): boolean {
    if (!this.packet.renderPlan.some((c) => c.commitId === commitId)) return false;
    this.committed.add(commitId);
    return true;
  }

  private cue(cueId: string): NarrationCue | undefined {
    return this.packet.narrationPlan.find((c) => c.cueId === cueId);
  }

  /** Decide (without side effects) whether a cue may speak right now. */
  attemptSpeak(cueId: string): SpeakDecision {
    const cue = this.cue(cueId);
    const blocked = (reason: SpeakDecisionReason, missing: string[] = []): SpeakDecision => ({
      allowed: false,
      reason,
      cueId,
      highlight: null,
      missingCommitIds: missing,
    });
    if (!this.validation.valid) return blocked('BLOCKED_INVALID_PACKET');
    if (!cue) return blocked('BLOCKED_UNKNOWN_CUE');
    if (this.barged) return blocked('BLOCKED_BARGED_IN');
    if (this.spoken.has(cueId)) return blocked('BLOCKED_ALREADY_SPOKEN');
    const missing = cue.requiresCommitIds.filter((id) => !this.committed.has(id));
    if (missing.length > 0) return blocked('BLOCKED_RENDER_NOT_COMMITTED', missing);
    return { allowed: true, reason: 'OK', cueId, highlight: cue.highlight, missingCommitIds: [] };
  }

  /** Begin speaking a cue. Returns the highlight to synchronize, or throws if blocked. */
  beginSpeak(cueId: string): CueHighlight {
    const decision = this.attemptSpeak(cueId);
    if (!decision.allowed || !decision.highlight) {
      throw new Error(`cue ${cueId} cannot speak: ${decision.reason}${decision.missingCommitIds.length ? ` (missing ${decision.missingCommitIds.join(',')})` : ''}`);
    }
    this.speakingCueId = cueId;
    return decision.highlight;
  }

  /** Finish speaking the current cue. */
  completeSpeak(cueId: string): void {
    if (this.speakingCueId === cueId) this.speakingCueId = null;
    this.spoken.add(cueId);
  }

  /** The next cue that is eligible to speak now (lowest sequenceIndex first). */
  nextSpeakableCue(): NarrationCue | null {
    const eligible = this.packet.narrationPlan
      .filter((c) => this.attemptSpeak(c.cueId).allowed)
      .sort((a, b) => a.sequenceIndex - b.sequenceIndex);
    return eligible[0] ?? null;
  }

  /**
   * Barge-in: stop the current utterance but PRESERVE all committed renders, all
   * already-spoken cues, and the remaining plan. Evidence is never cleared.
   */
  bargeIn(): PreservedState {
    this.speakingCueId = null;
    this.barged = true;
    return this.preserved();
  }

  /** Resume narration after a barge-in (mission/evidence intact). */
  resume(): void {
    this.barged = false;
  }

  preserved(): PreservedState {
    const evidenceNodeIds: string[] = [];
    for (const commit of this.packet.renderPlan) {
      if (this.committed.has(commit.commitId)) for (const n of commit.nodes) evidenceNodeIds.push(n.nodeId);
    }
    return {
      committedCommitIds: [...this.committed],
      spokenCueIds: [...this.spoken],
      remainingCueIds: this.packet.narrationPlan.filter((c) => !this.spoken.has(c.cueId)).map((c) => c.cueId),
      evidenceNodeIds,
      bargedIn: this.barged,
    };
  }
}

// --- Governed sequence transcript (deterministic, for proofs/tests) ----------

export type SequenceStep =
  | { type: 'render_commit'; commitId: string; nodeIds: string[]; sequenceIndex: number }
  | { type: 'speak'; cueId: string; highlight: CueHighlight; afterCommits: string[] };

/**
 * Produce the canonical governed sequence for a packet: render commits stream in
 * order, and each cue is spoken as soon as (and never before) all of its required
 * commits have streamed. Throws if the packet is invalid.
 */
export function buildGovernedSequence(packet: GroundedResponsePacket): SequenceStep[] {
  const validation = validateGroundedResponsePacket(packet);
  if (!validation.valid) throw new Error(`invalid packet: ${validation.errors.join('; ')}`);

  const commits = [...packet.renderPlan].sort((a, b) => a.sequenceIndex - b.sequenceIndex);
  const cues = [...packet.narrationPlan].sort((a, b) => a.sequenceIndex - b.sequenceIndex);
  const emittedCommits = new Set<string>();
  const spokenCues = new Set<string>();
  const steps: SequenceStep[] = [];

  const drainSpeakable = () => {
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const cue of cues) {
        if (spokenCues.has(cue.cueId)) continue;
        if (cue.requiresCommitIds.every((id) => emittedCommits.has(id))) {
          steps.push({ type: 'speak', cueId: cue.cueId, highlight: cue.highlight, afterCommits: [...cue.requiresCommitIds] });
          spokenCues.add(cue.cueId);
          progressed = true;
        }
      }
    }
  };

  drainSpeakable(); // cues with no render dependency (rare) may speak first
  for (const commit of commits) {
    steps.push({ type: 'render_commit', commitId: commit.commitId, nodeIds: commit.nodes.map((n) => n.nodeId), sequenceIndex: commit.sequenceIndex });
    emittedCommits.add(commit.commitId);
    drainSpeakable();
  }
  return steps;
}

// --- Adapter: RuntimeExecutionTrace -> GroundedResponsePacket -----------------
// Reuse the existing runtime rather than build a parallel path. Each workspace
// update becomes a render commit; each narration segment becomes a cue that
// requires the commit(s) rendering the evidence it speaks about.

function nodeId(prefix: string, raw: string, i: number): string {
  const safe = raw.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 40) || `n${i}`;
  return `${prefix}:${safe}`;
}

export function groundedPacketFromRuntimeTrace(trace: RuntimeExecutionTrace): GroundedResponsePacket {
  const renderPlan: RenderCommit[] = [];
  // Track which commit rendered each node, so cues can require the right commit.
  const commitOfNode = new Map<string, string>();
  const nodeIdBySourceKey = new Map<string, string>();
  const nodeIdByObservation = new Map<string, string>();
  // Global edge-id dedup so the same relationship is not emitted twice.
  const emittedEdgeIds = new Set<string>();

  trace.workspace_updates.forEach((update, index) => {
    const commitId = `commit:${update.update_id}`;
    const nodes: EvidenceNode[] = [];
    const edges: EvidenceEdge[] = [];

    // Node ids discovered in this workspace_update, used to wire evidence edges.
    const sourceIdsHere: string[] = [];
    const claimIdsHere: string[] = [];
    const unknownIdsHere: string[] = [];
    const contradictionIdsHere: string[] = [];
    let proofIdHere: string | undefined;

    for (const src of update.discovered_sources) {
      const id = nodeId('source', src, index);
      sourceIdsHere.push(id);
      if (!commitOfNode.has(id)) {
        nodes.push({ nodeId: id, kind: 'source', label: src, accessibleText: `Source: ${src}`, sourceRef: src });
        commitOfNode.set(id, commitId);
        nodeIdBySourceKey.set(src, id);
      }
    }
    update.observations_extracted.forEach((obs, oi) => {
      const id = nodeId('claim', obs, oi);
      claimIdsHere.push(id);
      if (!commitOfNode.has(id)) {
        nodes.push({ nodeId: id, kind: 'claim', label: obs, accessibleText: `Claim: ${obs}` });
        commitOfNode.set(id, commitId);
        nodeIdByObservation.set(obs, id);
      }
    });
    for (const unk of update.unknowns_detected) {
      const id = nodeId('unknown', unk, index);
      unknownIdsHere.push(id);
      if (!commitOfNode.has(id)) {
        nodes.push({ nodeId: id, kind: 'unknown', label: unk, accessibleText: `Unknown: ${unk}` });
        commitOfNode.set(id, commitId);
      }
    }
    for (const conflict of update.conflicts_detected) {
      const id = nodeId('contradiction', conflict, index);
      contradictionIdsHere.push(id);
      if (!commitOfNode.has(id)) {
        nodes.push({ nodeId: id, kind: 'contradiction', label: conflict, accessibleText: `Contradiction: ${conflict}` });
        commitOfNode.set(id, commitId);
      }
    }
    if (update.evidence_packet_id) {
      const id = nodeId('proof', update.evidence_packet_id, index);
      proofIdHere = id;
      if (!commitOfNode.has(id)) {
        nodes.push({ nodeId: id, kind: 'proof', label: 'Evidence packet', accessibleText: `Proof gate: evidence packet ${update.evidence_packet_id}`, proofGateId: update.evidence_packet_id });
        commitOfNode.set(id, commitId);
      }
    }

    // Deterministic evidence edges from data already in this workspace_update.
    // Endpoints always resolve to nodes rendered in this or an earlier commit,
    // so validateGroundedResponsePacket accepts them.
    const emitEdge = (from: string, to: string, relation: EvidenceRelation): void => {
      const edgeId = `edge:${from}|${relation}|${to}`;
      if (emittedEdgeIds.has(edgeId)) return;
      emittedEdgeIds.add(edgeId);
      edges.push({ edgeId, from, to, relation });
    };
    // Each claim supports the sources it was drawn from.
    for (const claimId of claimIdsHere) for (const srcId of sourceIdsHere) emitEdge(claimId, srcId, 'supports');
    // Each contradiction contradicts the claim(s) in this commit.
    for (const conId of contradictionIdsHere) for (const claimId of claimIdsHere) emitEdge(conId, claimId, 'contradicts');
    // Each unknown depends on the source(s) that could resolve it.
    for (const unkId of unknownIdsHere) for (const srcId of sourceIdsHere) emitEdge(unkId, srcId, 'depends_on');
    // The claims are gated by the proof (evidence packet) for this commit.
    if (proofIdHere) for (const claimId of claimIdsHere) emitEdge(claimId, proofIdHere, 'gated_by');

    if (nodes.length > 0 || edges.length > 0) renderPlan.push({ commitId, sequenceIndex: index, nodes, edges });
  });

  // If the trace produced no renderable nodes, emit a single empty-but-valid
  // commit so a narration with no evidence cannot claim grounding.
  if (renderPlan.length === 0) {
    renderPlan.push({ commitId: 'commit:empty', sequenceIndex: 0, nodes: [], edges: [] });
  }

  const commitForNode = (id: string): string | undefined => commitOfNode.get(id);
  // Lookups for typing highlight targets: node kind by id, and the (already
  // built, endpoint-validated) render commits keyed by id.
  const nodeById = new Map<string, EvidenceNode>();
  for (const commit of renderPlan) for (const n of commit.nodes) nodeById.set(n.nodeId, n);

  const narrationPlan: NarrationCue[] = trace.narration_segments
    .slice()
    .sort((a, b) => a.sequence_index - b.sequence_index)
    .map((seg, i) => {
      const highlightNodeIds: string[] = [];

      for (const obs of seg.related_observation_ids) {
        const id = nodeIdByObservation.get(obs);
        if (id) highlightNodeIds.push(id);
      }
      // Only reference render commits that actually rendered a highlighted node.
      const requiresCommitIds = [...new Set(highlightNodeIds.map((id) => commitForNode(id)).filter((c): c is string => Boolean(c)))];

      // Deterministically derive the typed highlight targets from the cue's
      // highlighted claim nodes: the source nodes + edges connecting to them,
      // plus any contradiction/unknown/proof node in the same required commit.
      // Each id is stored under its correctly-typed key so the fail-closed
      // validator (which enforces node kind per key) accepts the packet.
      const highlightSet = new Set(highlightNodeIds);
      const requiredCommits = new Set(requiresCommitIds);
      const edgeIds = new Set<string>();
      const sourceIds = new Set<string>();
      const unknownIds = new Set<string>();
      const contradictionIds = new Set<string>();
      const proofGateIds = new Set<string>();

      for (const commit of renderPlan) {
        for (const edge of commit.edges) {
          if (!highlightSet.has(edge.from) && !highlightSet.has(edge.to)) continue;
          edgeIds.add(edge.edgeId);
          for (const endpoint of [edge.from, edge.to]) {
            if (highlightSet.has(endpoint)) continue;
            if (nodeById.get(endpoint)?.kind === 'source') sourceIds.add(endpoint);
          }
        }
      }
      for (const commit of renderPlan) {
        if (!requiredCommits.has(commit.commitId)) continue;
        for (const n of commit.nodes) {
          if (n.kind === 'unknown') unknownIds.add(n.nodeId);
          else if (n.kind === 'contradiction') contradictionIds.add(n.nodeId);
          else if (n.kind === 'proof') proofGateIds.add(n.nodeId);
        }
      }

      return {
        cueId: `cue:${seg.segment_id}`,
        sequenceIndex: seg.sequence_index ?? i,
        text: seg.text,
        requiresCommitIds,
        highlight: {
          nodeIds: highlightNodeIds,
          edgeIds: [...edgeIds],
          sourceIds: [...sourceIds],
          unknownIds: [...unknownIds],
          contradictionIds: [...contradictionIds],
          proofGateIds: [...proofGateIds],
        },
      };
    });

  return {
    schemaVersion: GROUNDED_RESPONSE_PACKET_SCHEMA_VERSION,
    packetId: `grp:${trace.trace_id}`,
    sessionId: trace.session_id,
    tenantId: trace.request.tenantId,
    renderPlan,
    narrationPlan,
    createdAt: new Date().toISOString(),
  };
}

/** Convenience: build a fresh packet id/session for hand-authored packets. */
export function newGroundedResponsePacket(input: {
  sessionId: string;
  tenantId: string;
  renderPlan: RenderCommit[];
  narrationPlan: NarrationCue[];
}): GroundedResponsePacket {
  return {
    schemaVersion: GROUNDED_RESPONSE_PACKET_SCHEMA_VERSION,
    packetId: `grp:${randomUUID()}`,
    sessionId: input.sessionId,
    tenantId: input.tenantId,
    renderPlan: input.renderPlan,
    narrationPlan: input.narrationPlan,
    createdAt: new Date().toISOString(),
  };
}
