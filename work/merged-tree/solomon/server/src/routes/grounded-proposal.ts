import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
// Grounded proposal route — the real, proposal-only caller for local reasoning.
//
// GET /readiness runs an HONEST generation probe (never model-count-only).
// POST /propose generates a schema-constrained proposal from the local model and
// returns it with executed:false. Nothing here executes; a proposal must be
// handed to the existing governed action path, which keeps final authority.

import express, { Router } from 'express';
import {
  type GroundedProposalKind,
  type SimpleSchema,
  generateGroundedProposal,
  probeLocalReasoningReadiness,
  toGovernedActionRequest,
  GROUNDED_PROPOSAL_SCHEMA_VERSION,
} from '../runtime/grounded-proposal.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';

export const groundedProposalRouter = Router();

const truth = {
  llmOutputIsProposalOnly: true,
  schemaValidated: true,
  noAutonomousExecution: true,
  noSilentCloudFallback: true,
  noFakeModelReadiness: true,
  governanceRetainsAuthority: true,
};

// Allowlisted proposal shapes. The model is constrained to and validated against
// exactly one of these; free-form model output is never accepted as a proposal.
const PROPOSAL_SCHEMAS: Record<GroundedProposalKind, { schemaId: string; schema: SimpleSchema; system: string }> = {
  connector_action: {
    schemaId: 'connector-action-proposal-v1',
    schema: {
      type: 'object',
      properties: {
        connectorId: { type: 'string' },
        action: { type: 'string' },
        writes: { type: 'boolean' },
        rationale: { type: 'string' },
      },
      required: ['connectorId', 'action', 'writes', 'rationale'],
    },
    system: 'You propose a single connector action. You never execute. Output JSON only.',
  },
  evidence_query: {
    schemaId: 'evidence-query-proposal-v1',
    schema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        sources: { type: 'array', items: { type: 'string' } },
        rationale: { type: 'string' },
      },
      required: ['query', 'rationale'],
    },
    system: 'You propose an evidence query. Output JSON only.',
  },
  decision_advice: {
    schemaId: 'decision-advice-proposal-v1',
    schema: {
      type: 'object',
      properties: {
        recommendation: { type: 'string' },
        confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
        rationale: { type: 'string' },
      },
      required: ['recommendation', 'confidence', 'rationale'],
    },
    system: 'You propose decision advice. Output JSON only.',
  },
};

function safeAsync<T>(res: express.Response, fn: () => Promise<T>) {
  return fn()
    .then((data) => res.json({ ok: true, ...truth, data }))
    .catch((error) => res.status(400).json({ ok: false, ...truth, error: error instanceof Error ? error.message : 'GROUNDED_PROPOSAL_FAILED' }));
}

groundedProposalRouter.get('/contract', (_req, res) =>
  res.json({ ok: true, ...truth, data: { schemaVersion: GROUNDED_PROPOSAL_SCHEMA_VERSION, kinds: Object.keys(PROPOSAL_SCHEMAS) } }),
);

// HONEST readiness — runs a live generation probe.
groundedProposalRouter.get('/readiness', (_req, res) =>
  safeAsync(res, () => probeLocalReasoningReadiness()),
);

// Generate a schema-constrained proposal. Proposal only — executed:false.
groundedProposalRouter.post('/propose', (req, res) => {
  // #127 tenant edge: bind to the hardened resolver (guest 'primary' for the local owner) BEFORE
  // generation. A request naming a foreign/unknown tenant is denied (403) rather than silently honored
  // as the old `x-tenant-id ?? query ?? body ?? primary` string fallback was.
  let tenantId: string;
  try {
    tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true, guestTenantId: LOCAL_PRIMARY_TENANT });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    throw error;
  }
  return safeAsync(res, async () => {
    const kind = String(req.body?.kind ?? '') as GroundedProposalKind;
    const spec = PROPOSAL_SCHEMAS[kind];
    if (!spec) throw new Error(`Unknown proposal kind: ${kind}`);
    const prompt = String(req.body?.prompt ?? '');
    if (!prompt) throw new Error('prompt is required');

    const result = await generateGroundedProposal({
      tenantId,
      kind,
      prompt,
      schema: spec.schema,
      proposalSchemaId: spec.schemaId,
      system: spec.system,
    });

    if (!result.ok) {
      // Honest failure: no proposal, no execution, no fabricated readiness.
      return { proposalGenerated: false, ...result };
    }
    // A proposal is produced but never executed here — governance takes over.
    return {
      proposalGenerated: true,
      proposal: result.proposal,
      governedActionRequest: toGovernedActionRequest(result.proposal),
    };
  });
});

export const GROUNDED_PROPOSAL_ROUTE = '/api/grounded-proposal';
