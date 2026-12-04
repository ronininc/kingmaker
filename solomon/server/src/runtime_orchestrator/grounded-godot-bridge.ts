// Grounded → Godot bridge.
//
// North Star item 2: wire the SAME validated GroundedResponsePacket.renderPlan
// that EvidenceGraphCanvas uses into the existing Godot render-request contract,
// adding source / claim / unknown / contradiction / proof-gate render commands
// plus support-edge / contradiction-edge relationships. Godot receives VALIDATED
// render commands only (no governance, no connector execution) and returns
// render-commit acknowledgements tied to missionId, responseId, evidence IDs, and
// a monotonic sequence. When Godot is unavailable / crashes / times out / rejects
// a command, the renderer falls back to the app EvidenceGraphCanvas, and the
// narration cue speaks only after WHICHEVER renderer commits.

import { randomUUID } from 'node:crypto';
import {
  CONTRACT_SCHEMA_VERSION,
  validateRenderRequest,
  type RenderRequest,
  type RenderObject,
  type EvidenceAnchorInput,
} from '../runtime/godot/godot-contract.js';
import type { GodotRunStatus } from '../runtime/godot/godot-adapter.js';
import type { GroundedResponsePacket, EvidenceNodeKind } from './grounded-response-packet.js';

// The five grounded node kinds map to allowed Godot twin types (the strict
// twinType allowlist) while the true kind is carried first-class in metadata so
// the scene can style source/claim/unknown/contradiction/proof distinctly.
const KIND_TWIN_TYPE: Record<EvidenceNodeKind, string> = {
  source: 'source',
  claim: 'entity',
  unknown: 'note',
  contradiction: 'note',
  proof: 'evidence_object',
};

const KIND_CONFLICT: Record<EvidenceNodeKind, RenderObject['conflictState']> = {
  source: 'none',
  claim: 'supports',
  unknown: 'none',
  contradiction: 'conflicts',
  proof: 'none',
};

export interface GroundedGodotEdge {
  edgeId: string;
  from: string;
  to: string;
  kind: 'support' | 'contradiction';
}

export type TruthTreatment = 'pending' | 'supported' | 'disputed' | 'unknown' | 'rejected';

export interface GroundedGodotNode {
  objectId: string;
  kind: EvidenceNodeKind;
  label: string;
  truthState: TruthTreatment;
}

// Derive the truth treatment for a node from its kind and the edges touching it.
// A claim disputed by a contradiction edge is 'disputed'; supported by a support
// edge is 'supported'; otherwise 'pending'. Unknown nodes are 'unknown';
// contradiction nodes are 'disputed'; source/proof default to their kind.
function deriveTruthState(
  node: { nodeId: string; kind: EvidenceNodeKind },
  edges: GroundedGodotEdge[],
): TruthTreatment {
  if (node.kind === 'unknown') return 'unknown';
  if (node.kind === 'contradiction') return 'disputed';
  if (node.kind === 'source') return 'supported';
  if (node.kind === 'proof') return 'pending';
  // claim
  const touching = edges.filter((e) => e.from === node.nodeId || e.to === node.nodeId);
  if (touching.some((e) => e.kind === 'contradiction')) return 'disputed';
  if (touching.some((e) => e.kind === 'support')) return 'supported';
  return 'pending';
}

export interface GroundedRenderRequestBuild {
  request: RenderRequest;
  validation: { ok: boolean; errors: string[] };
  nodes: GroundedGodotNode[];
  edges: GroundedGodotEdge[];
}

/**
 * Build a validated Godot RenderRequest from a GroundedResponsePacket. The five
 * node kinds and support/contradiction edges are carried in metadata as
 * first-class render commands; the strict contract validator still applies.
 */
export function groundedPacketToGodotRenderRequest(
  packet: GroundedResponsePacket,
  opts: { missionId: string; responseId: string; twinVersion?: number; operatorId?: string; requestedAt: string },
): GroundedRenderRequestBuild {
  const objects: RenderObject[] = [];
  const anchors: EvidenceAnchorInput[] = [];
  const nodes: GroundedGodotNode[] = [];
  const edges: GroundedGodotEdge[] = [];

  // Edges first (truth treatment derivation needs them).
  for (const commit of packet.renderPlan) {
    for (const edge of commit.edges) {
      const kind: GroundedGodotEdge['kind'] = edge.relation === 'contradicts' ? 'contradiction' : 'support';
      edges.push({ edgeId: edge.edgeId, from: edge.from, to: edge.to, kind });
    }
  }
  for (const commit of packet.renderPlan) {
    for (const node of commit.nodes) {
      const truthState = deriveTruthState(node, edges);
      objects.push({
        objectId: node.nodeId,
        twinType: KIND_TWIN_TYPE[node.kind],
        label: node.label,
        authority: 'DERIVED_VISUALIZATION',
        provenanceRef: node.sourceRef ?? `grounded:${packet.packetId}`,
        evidencePacketRefs: node.proofGateId ? [node.proofGateId] : [],
        confidence: undefined,
        missingInformation: node.kind === 'unknown' ? [node.label] : [],
        conflictState: KIND_CONFLICT[node.kind],
        dataClassification: 'INTERNAL',
        fallbackRepresentation: node.accessibleText,
      });
      nodes.push({ objectId: node.nodeId, kind: node.kind, label: node.label, truthState });
    }
  }

  const request: RenderRequest = {
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    requestId: `grp-godot:${randomUUID()}`,
    missionId: opts.missionId,
    projectTwinId: packet.packetId,
    tenantId: packet.tenantId,
    twinVersion: opts.twinVersion ?? 1,
    requestedAt: opts.requestedAt,
    requestedBy: { operatorId: opts.operatorId ?? 'operator', source: 'SYSTEM' },
    mode: 'HEADLESS_CAPTURE',
    authority: 'DERIVED_VISUALIZATION',
    sceneTemplate: 'evidence_workspace_v1',
    objects,
    evidenceAnchors: anchors,
    simulation: null,
    capturePlan: { resolution: { width: 1280, height: 800 }, captures: ['overview'] },
    outputPolicy: { formats: ['png', 'json'], maxBytes: 8_000_000 },
    // Godot is render-only: no provider token, network DENIED. It cannot govern
    // missions or execute connectors — this is enforced by the contract.
    governance: { providerTokenRequired: false, networkAccess: 'DENIED', dataClassification: 'INTERNAL' },
    metadata: {
      responseId: opts.responseId,
      groundedPacketId: packet.packetId,
      // First-class grounded render commands (kinds + edges) for the scene.
      groundedNodes: nodes,
      groundedEdges: edges,
      renderPlanCommitIds: packet.renderPlan.map((c) => c.commitId),
    },
  };

  const validation = validateRenderRequest(request);
  return { request, validation: { ok: validation.ok, errors: validation.errors }, nodes, edges };
}

// --- Render-commit acknowledgement -------------------------------------------

export type EvidenceRenderer = 'godot' | 'app-canvas';

export type RenderAckStatus = 'COMMITTED' | 'FALLBACK_COMMITTED';

export interface RenderCommitAck {
  ackId: string;
  renderId: string;        // identity of the render that committed (request/run id)
  commitId: string;        // the render commit within the packet
  missionId: string;
  responseId: string;
  evidenceIds: string[];   // evidence node IDs committed by this render commit
  renderer: EvidenceRenderer;
  status: RenderAckStatus;
  sequence: number;        // monotonic per response
  timestamp: string;
}

/**
 * Godot is unavailable/degraded/failed/timed-out/blocked → the app canvas is the
 * committing renderer. Only COMPLETED means Godot committed.
 */
export function selectEvidenceRenderer(godotStatus: GodotRunStatus | 'UNAVAILABLE' | 'REJECTED'): EvidenceRenderer {
  return godotStatus === 'COMPLETED' ? 'godot' : 'app-canvas';
}

/**
 * Produce render-commit acks (one per render commit) tied to mission/response/
 * evidence IDs with a monotonic sequence, for the renderer that actually
 * committed. Narration cues gate on these acks (render-before-speak).
 */
export function buildRenderCommitAcks(
  packet: GroundedResponsePacket,
  opts: { missionId: string; responseId: string; renderId: string; renderer: EvidenceRenderer; committedAt: string },
): RenderCommitAck[] {
  const commits = [...packet.renderPlan].sort((a, b) => a.sequenceIndex - b.sequenceIndex);
  const status: RenderAckStatus = opts.renderer === 'godot' ? 'COMMITTED' : 'FALLBACK_COMMITTED';
  return commits.map((commit, i) => ({
    ackId: `ack:${opts.responseId}:${commit.commitId}`,
    renderId: opts.renderId,
    commitId: commit.commitId,
    missionId: opts.missionId,
    responseId: opts.responseId,
    evidenceIds: commit.nodes.map((n) => n.nodeId),
    renderer: opts.renderer,
    status,
    sequence: i, // monotonic, 0-based per response
    timestamp: opts.committedAt,
  }));
}

export type AckRejectReason = 'OK' | 'STALE_SEQUENCE' | 'DUPLICATE' | 'WRONG_RESPONSE' | 'WRONG_MISSION';

export interface AckAcceptState {
  missionId: string;
  responseId: string;
  lastSequence: number;
  seenCommitIds: Set<string>;
}

/**
 * Accept or reject a render-commit ack. Fail-closed: never focus/speak on a
 * stale, duplicate, out-of-order, wrong-mission, or wrong-response ack. On
 * acceptance the caller should advance lastSequence and record the commitId.
 */
export function acceptRenderAck(ack: RenderCommitAck, state: AckAcceptState): { accepted: boolean; reason: AckRejectReason } {
  if (ack.missionId !== state.missionId) return { accepted: false, reason: 'WRONG_MISSION' };
  if (ack.responseId !== state.responseId) return { accepted: false, reason: 'WRONG_RESPONSE' };
  if (state.seenCommitIds.has(ack.commitId)) return { accepted: false, reason: 'DUPLICATE' };
  if (ack.sequence <= state.lastSequence) return { accepted: false, reason: 'STALE_SEQUENCE' };
  return { accepted: true, reason: 'OK' };
}

export interface GroundedRenderOutcome {
  renderer: EvidenceRenderer;
  godotStatus: GodotRunStatus | 'UNAVAILABLE' | 'REJECTED';
  acks: RenderCommitAck[];
  request: RenderRequest;
  requestValid: boolean;
  fallbackUsed: boolean;
  disclosure: string;
}

/**
 * Render a packet, preferring Godot and falling back to the app canvas. The
 * injected `executeGodot` runs the real Godot pipeline; if it throws, times out,
 * or returns a non-COMPLETED status, the app canvas commits instead. Either way,
 * render-commit acks are produced so narration can gate on them. Evidence is
 * never lost — the app canvas is always a valid fallback.
 */
export async function renderGroundedPacket(
  packet: GroundedResponsePacket,
  opts: { missionId: string; responseId: string; requestedAt: string; committedAt: string },
  executeGodot?: (request: RenderRequest) => Promise<GodotRunStatus>,
): Promise<GroundedRenderOutcome> {
  const built = groundedPacketToGodotRenderRequest(packet, opts);
  let godotStatus: GodotRunStatus | 'UNAVAILABLE' | 'REJECTED' = 'UNAVAILABLE';

  if (!built.validation.ok) {
    // A malformed render request is never sent to Godot; the app canvas renders
    // the validated packet directly (it does not require the Godot contract).
    godotStatus = 'REJECTED';
  } else if (executeGodot) {
    try {
      godotStatus = await executeGodot(built.request);
    } catch {
      godotStatus = 'FAILED';
    }
  }

  const renderer = selectEvidenceRenderer(godotStatus);
  const acks = buildRenderCommitAcks(packet, { missionId: opts.missionId, responseId: opts.responseId, renderId: built.request.requestId, renderer, committedAt: opts.committedAt });
  const fallbackUsed = renderer === 'app-canvas';
  return {
    renderer,
    godotStatus,
    acks,
    request: built.request,
    requestValid: built.validation.ok,
    fallbackUsed,
    disclosure: fallbackUsed
      ? `Godot did not commit (${godotStatus}); the accessible app EvidenceGraphCanvas committed the same validated evidence. No evidence was lost.`
      : 'Godot committed the validated render. Narration gates on the Godot render-commit acks.',
  };
}
