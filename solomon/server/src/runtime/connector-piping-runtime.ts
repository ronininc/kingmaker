// CONNECTOR -> CONNECTOR PIPING — one connector's OUTPUT becomes the next
// connector's INPUT, over the same governance the orchestration runtime enforces.
//
// ── WHAT THIS FIXES ──────────────────────────────────────────────────────────
//
// route-dispatch could run ONE connector per turn and hand back an artifactId,
// but nothing wired a connector's output into a SECOND connector as its input.
// The checkout connector produced an order; a site/worker connector that should
// have consumed that order got nothing — the operator had to re-state the data by
// hand. The output evaporated between connectors exactly the way engine outputs
// used to evaporate between engines before the #1 artifact substrate.
//
// This module is the pipe. It reads connector A's output artifact from the #1
// substrate, GOVERNS the handoff into connector B through the SAME
// ConnectorOrchestrationRuntime proposal→approval path every connector action
// already passes through, and only then lets connector B consume A's payload and
// emit its own artifact — which becomes the input to the next hop. Every hop is
// recorded (the orchestration audit ledger for the hop, plus the substrate's
// hash-chained audit for each produced artifact).
//
// ── WHY IT DOES NOT CALL executeApproved() ───────────────────────────────────
//
// The pipe governs the DATA handoff between connectors, not the wire. Approving
// the hop is the governed gate; the connector's real network transport
// (executeConnectorTransport, reached only via executeApproved) is a separate
// step and is intentionally NOT driven from here. That separation is also what
// lets the pipe be proven with fully in-memory stub connectors and no network:
// the governance is real, the transport is the connector's own concern.
//
// ── FAIL CLOSED ──────────────────────────────────────────────────────────────
//
//   • Upstream artifact missing or owned by another tenant → refuse the hop.
//   • Upstream provenance does not match the declared source connector → refuse
//     (a hop must not be able to lie about where its data came from).
//   • Hop not authorized (no operator confirmation / no authenticated approver /
//     capacity-blocked) → the orchestration proposal never reaches APPROVED, so
//     connector B never runs and NO downstream artifact is produced.
//
// A pipeline stops at the first refused or non-producing hop; it never silently
// skips a stage and reports the chain as complete.

import {
  getArtifact,
  putArtifact,
  type ArtifactRecord,
  type ArtifactKind,
} from '../storage/artifact-substrate.js';
import {
  ConnectorOrchestrationRuntime,
  sharedConnectorOrchestrationRuntime,
  type ConnectorAdapterId,
  type ConnectorActionKind,
} from './connector-orchestration-runtime.js';
import { logger } from '../utils/logging.js';

/**
 * A connector as the pipe sees it: a governed producer/consumer of substrate
 * artifacts. `adapterId`/`actionKind` are its GOVERNANCE identity — the
 * orchestration proposal that authorizes the hop is created against them, so a
 * pipe hop is governed by exactly the same rail a direct connector action is.
 * `consume` is the connector's IN-MEMORY transform; it MUST NOT perform network
 * I/O (the wire is the orchestration transport's job, deliberately not run here).
 */
export interface PipeConnector {
  /** Stable id used for provenance and hop records (e.g. 'checkout', 'site_worker'). */
  connectorId: string;
  /** The orchestration adapter whose governance authorizes this connector's action. */
  adapterId: ConnectorAdapterId;
  /** The governed action this connector performs when it consumes an input. */
  actionKind: ConnectorActionKind;
  /** The artifact kind this connector emits. */
  outputKind: ArtifactKind;
  /**
   * Transform the upstream artifact into this connector's output. In-memory
   * only — no fetch, no external call. Return a payload and/or a ref.
   */
  consume(input: { tenantId: string; upstream: ArtifactRecord }): {
    payload?: unknown;
    ref?: string;
    metadata?: Record<string, unknown>;
  };
}

/** Operator authorization for a hop, carried into the orchestration approval. */
export interface PipeAuthorization {
  operatorConfirmed: boolean;
  approvedBy: string;
  approvalAuthMethod: 'SESSION' | 'ROOT_LOCAL' | 'SIGNED_TOKEN';
}

export interface PipeHopRecord {
  hopIndex: number;
  fromConnectorId: string;
  toConnectorId: string;
  upstreamArtifactId: string;
  /** The artifact connector B produced from A's output — null when the hop was refused. */
  producedArtifactId: string | null;
  authorized: boolean;
  /** The governed orchestration proposal that gated this hop. */
  proposalId: string;
  proposalState: string;
  /** Audit event ids the orchestration runtime recorded for this hop. */
  auditIds: string[];
  summary: string;
}

export interface PipeResult {
  tenantId: string;
  /** True only when every stage was authorized and produced an artifact. */
  ok: boolean;
  hops: PipeHopRecord[];
  /** The artifact id emitted by the last stage — null if the pipeline stopped early. */
  finalArtifactId: string | null;
}

export interface PipeHopInput {
  tenantId: string;
  userId: string;
  upstreamArtifactId: string;
  fromConnectorId: string;
  to: PipeConnector;
  authorization: PipeAuthorization;
  naturalLanguageRequest?: string;
  hopIndex?: number;
}

export interface PipeInput {
  tenantId: string;
  userId: string;
  /** Connector A's output artifact (already in the #1 substrate). */
  sourceArtifactId: string;
  /** The connector that produced the source artifact (must match its provenance). */
  sourceConnectorId: string;
  /** Ordered downstream connectors; each consumes the previous stage's output. */
  stages: PipeConnector[];
  authorization: PipeAuthorization;
  naturalLanguageRequest?: string;
}

export class ConnectorPipingRuntime {
  constructor(
    private readonly orchestration: ConnectorOrchestrationRuntime = sharedConnectorOrchestrationRuntime,
  ) {}

  /**
   * Pipe a single upstream artifact into one downstream connector, governed and
   * audited. Returns a hop record whether the hop ran or was refused; a refused
   * hop produces NO downstream artifact.
   */
  pipeHop(input: PipeHopInput): PipeHopRecord {
    const tenantId = input.tenantId;
    const hopIndex = input.hopIndex ?? 0;

    // 1. READ the upstream artifact from the #1 substrate. Missing id or an id
    //    owned by another tenant both come back null — fail closed either way.
    const upstream = getArtifact(input.upstreamArtifactId, tenantId);
    if (!upstream) {
      throw new Error(
        `FAIL_CLOSED: pipe upstream artifact "${input.upstreamArtifactId}" is not readable for this tenant`,
      );
    }
    // Provenance: the artifact must actually have been produced by the connector
    // this hop claims it came from. Without this, a hop could attribute arbitrary
    // data to a connector that never produced it and the audit trail would lie.
    if (String(upstream.producedBy) !== input.fromConnectorId) {
      throw new Error(
        `FAIL_CLOSED: upstream artifact was produced by "${upstream.producedBy}", not the declared source connector "${input.fromConnectorId}"`,
      );
    }

    // 2. GOVERN the hop through the orchestration runtime. Creating and approving
    //    a proposal for the TARGET connector's action is the same governance a
    //    direct connector action passes through — the pipe invents no parallel
    //    authorization path. We stop BEFORE executeApproved(): the approval is the
    //    gate; the connector's network transport is a separate, un-driven step.
    const proposal = this.orchestration.createProposal({
      tenantId,
      adapterId: input.to.adapterId,
      actionKind: input.to.actionKind,
      naturalLanguageRequest:
        input.naturalLanguageRequest ??
        `Pipe ${input.fromConnectorId} output into ${input.to.connectorId} (source ${input.upstreamArtifactId}).`,
      payload: {
        pipedFromArtifactId: input.upstreamArtifactId,
        pipedFromConnector: input.fromConnectorId,
      },
      owner: input.userId,
      resources: ['upstream artifact', 'authenticated operator', 'target connector'],
      blockers: [],
    });

    let authorized = false;
    let proposalState: string = proposal.state;
    // An unconfirmed or unauthenticated hop is never approved — no self-authorized
    // data movement between connectors.
    if (input.authorization.operatorConfirmed && input.authorization.approvedBy.trim()) {
      const approved = this.orchestration.approveProposal({
        tenantId,
        proposalId: proposal.proposalId,
        operatorConfirmed: true,
        approvedBy: input.authorization.approvedBy,
        approvalAuthMethod: input.authorization.approvalAuthMethod,
      });
      proposalState = approved.state;
      authorized = approved.state === 'APPROVED';
    }

    if (!authorized) {
      logger.audit('connector-piping', 'Hop refused (unauthorized)', {
        tenantId,
        from: input.fromConnectorId,
        to: input.to.connectorId,
        proposalState,
      });
      return {
        hopIndex,
        fromConnectorId: input.fromConnectorId,
        toConnectorId: input.to.connectorId,
        upstreamArtifactId: input.upstreamArtifactId,
        producedArtifactId: null,
        authorized: false,
        proposalId: proposal.proposalId,
        proposalState,
        auditIds: this.hopAuditIds(tenantId, proposal.proposalId),
        summary: `Hop ${input.fromConnectorId} → ${input.to.connectorId} was not authorized (${proposalState}); no data was piped and no artifact was produced.`,
      };
    }

    // 3. AUTHORIZED: connector B consumes A's output (in-memory) and emits its
    //    own artifact into the substrate, tagged with where it was piped from so
    //    the lineage is queryable.
    const produced = input.to.consume({ tenantId, upstream });
    const producedArtifactId = putArtifact({
      tenantId,
      kind: input.to.outputKind,
      producedBy: input.to.connectorId,
      payload: produced.payload,
      ref: produced.ref,
      metadata: {
        ...(produced.metadata ?? {}),
        pipedFromArtifactId: input.upstreamArtifactId,
        pipedFromConnector: input.fromConnectorId,
        hopProposalId: proposal.proposalId,
      },
      producedByUserId: input.userId,
    });

    logger.audit('connector-piping', 'Hop executed', {
      tenantId,
      from: input.fromConnectorId,
      to: input.to.connectorId,
      upstreamArtifactId: input.upstreamArtifactId,
      producedArtifactId,
      proposalId: proposal.proposalId,
    });

    return {
      hopIndex,
      fromConnectorId: input.fromConnectorId,
      toConnectorId: input.to.connectorId,
      upstreamArtifactId: input.upstreamArtifactId,
      producedArtifactId,
      authorized: true,
      proposalId: proposal.proposalId,
      proposalState,
      auditIds: this.hopAuditIds(tenantId, proposal.proposalId),
      summary: `Piped ${input.fromConnectorId} output into ${input.to.connectorId}; ${input.to.connectorId} consumed it and produced ${producedArtifactId}.`,
    };
  }

  /**
   * Pipe a source artifact through an ordered chain of connectors, each hop
   * governed and recorded. Fail closed: the chain stops at the first hop that is
   * refused or produces nothing, and reports ok=false with the hops so far.
   */
  pipe(input: PipeInput): PipeResult {
    let upstreamArtifactId = input.sourceArtifactId;
    let fromConnectorId = input.sourceConnectorId;
    const hops: PipeHopRecord[] = [];

    input.stages.forEach((stage, index) => {
      // Stop feeding stages once the chain has broken.
      if (hops.length && !hops[hops.length - 1].producedArtifactId) return;
      const hop = this.pipeHop({
        tenantId: input.tenantId,
        userId: input.userId,
        upstreamArtifactId,
        fromConnectorId,
        to: stage,
        authorization: input.authorization,
        naturalLanguageRequest: input.naturalLanguageRequest,
        hopIndex: index,
      });
      hops.push(hop);
      if (hop.producedArtifactId) {
        upstreamArtifactId = hop.producedArtifactId;
        fromConnectorId = stage.connectorId;
      }
    });

    const ok = hops.length === input.stages.length && hops.every((hop) => hop.authorized && hop.producedArtifactId);
    return {
      tenantId: input.tenantId,
      ok,
      hops,
      finalArtifactId: ok ? upstreamArtifactId : null,
    };
  }

  private hopAuditIds(tenantId: string, proposalId: string): string[] {
    return this.orchestration
      .listAudits(tenantId)
      .filter((event) => event.proposalId === proposalId)
      .map((event) => event.auditId);
  }
}

/** One process-wide piping runtime layered over the shared connector orchestration runtime. */
export const sharedConnectorPipingRuntime = new ConnectorPipingRuntime();
