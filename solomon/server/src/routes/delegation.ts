import { executeDelegationRequest } from '../runtime/delegation-execute.js';
import { membershipStatus } from '../providers/membership-brain.js';
// GOVERNED DELEGATION ROUTE — the operator-facing entry to Solomon's authority over Claude / ChatGPT.
//
// POST /api/delegation/run composes the operator's intent into a TaskPacket and runs it through the
// delegation spine (redact → egress firewall → the wired BrainRunner, which the model PLAYBOOK now
// drives → ADVISORY result → the combined verification pass) and then GROUNDS the output through
// Solomon's own evidence + answer-contract spine (confidence + one line + policed sources), records it
// for DISTILLATION, and — when business context is supplied with consent — pseudonymizes it so real
// context can reach the brain safely. Nothing is certified by the brain; nothing is auto-sent.
// GET /api/delegation reports which brains are configured (never guessed).
//
// ROOT/OPERATOR only (index.ts mounts it behind auth); the sovereign loopback owner is admitted ROOT.

import { Router, type Request, type Response } from 'express';
import { composeTaskPacket, delegateToExternalBrain, type AcceptanceVerifier, type BrainId, type EscalationRule } from '../runtime/external-brain-delegation.js';
import { loadBrainRunner, brainAvailability, basicOutputVerifier } from '../providers/brain-runner.js';
import { playbookFailureChecks } from '../runtime/ai-model-playbook.js';
import { makeStrongVerifier, type JsonSchema } from '../runtime/delegation-verification.js';
import { groundDelegatedOutput } from '../runtime/delegation-grounding.js';
import { distillDelegation } from '../runtime/delegation-distillation.js';
import { prepareBusinessContext, rehydrate } from '../runtime/delegation-egress.js';
import { composeDelegationRequest } from '../runtime/delegation-lane.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { logger } from '../utils/logging.js';

export const delegationRouter = Router();

const BRAINS: BrainId[] = ['claude', 'openai'];
const ESCALATIONS: EscalationRule[] = ['ABORT', 'ASK_OPERATOR', 'LOCAL_FALLBACK'];

function asStringArray(value: unknown, cap = 25): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => String(v)).filter((v) => v.trim()).slice(0, cap);
}

// GET /api/delegation — what brains are reachable, and how they're attached.
delegationRouter.get('/', async (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: LOCAL_PRIMARY_TENANT });
    const [openai,claude]=await Promise.all([membershipStatus('openai'),membershipStatus('claude')]);
    const availability=brainAvailability(tenantId);
    if(process.env.SOLOMON_HELPER_TRANSPORT!=='browser'){availability.openai.configured=openai.signedIn;availability.claude.configured=claude.signedIn;availability.anyConfigured=openai.signedIn||claude.signedIn;}
    return res.json({ ok: true, availability,membership:{openai,claude},paidFallback:false });
  } catch (error) { if (sendTenantAccessDenied(res, error)) return; throw error; }
});

// POST /api/delegation/run — delegate one task under governance.
delegationRouter.post('/run', async (req: Request, res: Response) => {
  let tenantId: string;
  try { tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, guestTenantId: LOCAL_PRIMARY_TENANT }); }
  catch (error) { if (sendTenantAccessDenied(res, error)) return; throw error; }
  if ((res as unknown as { headersSent: boolean }).headersSent) return;

  try {
    const body = (req.body ?? {}) as Record<string, unknown>;

    // LANE: if the operator passed a raw transcript instead of an explicit goal, the delegation lane
    // classifies it and composes the governed task (criteria + brain) for them.
    const transcript = typeof body.transcript === 'string' ? body.transcript.trim() : '';
    const lane = transcript ? composeDelegationRequest(transcript) : null;

    const goal = String(body.goal ?? lane?.plan.goal ?? '').trim();
    const acceptanceCriteria = asStringArray(body.acceptanceCriteria).length ? asStringArray(body.acceptanceCriteria) : (lane?.plan.acceptanceCriteria ?? []);
    if (!goal) return res.status(400).json({ ok: false, error: 'GOAL_REQUIRED', message: 'goal (or a delegation-worthy transcript) is required' });
    if (acceptanceCriteria.length === 0) return res.status(400).json({ ok: false, error: 'ACCEPTANCE_CRITERIA_REQUIRED', message: 'at least one acceptance criterion is required' });

    const brain: BrainId = BRAINS.includes(body.brain as BrainId) ? (body.brain as BrainId) : (lane?.brain ?? 'claude');
    const escalation: EscalationRule = ESCALATIONS.includes(body.escalation as EscalationRule) ? (body.escalation as EscalationRule) : (lane?.plan.escalation ?? 'ASK_OPERATOR');

    // EGRESS: real business context reaches the brain ONLY pseudonymized + consented; the token map
    // rehydrates the answer for the operator. Plain (non-business) context is used as-is (redacted by
    // composeTaskPacket). An unconsented business task is refused here, before any brain call.
    let context = typeof body.context === 'string' ? body.context : (lane?.plan.context ?? '');
    let rehydrationMap: Record<string, string> = {};
    if (typeof body.businessContext === 'string' && body.businessContext.trim()) {
      const prepared = prepareBusinessContext(body.businessContext, { tenantId, consentGranted: body.consentGranted === true });
      if (!prepared.egressAllowed) {
        return res.json({ ok: true, data: { status: 'EGRESS_REFUSED', advisory: true, output: null, approved: false, reason: prepared.reason } });
      }
      context = context ? `${context}\n${prepared.context}` : prepared.context;
      rehydrationMap = prepared.map;
    }

    const composed = composeTaskPacket({
      goal,
      acceptanceCriteria,
      constraints: asStringArray(body.constraints).length ? asStringArray(body.constraints) : (lane?.plan.constraints ?? []),
      context,
      toolAllowlist: asStringArray(body.toolAllowlist),
      outputContract: typeof body.outputContract === 'string' && body.outputContract.trim() ? body.outputContract : (lane?.plan.outputContract ?? 'plain text'),
      costCeilingTokens: typeof body.costCeilingTokens === 'number' ? body.costCeilingTokens : undefined,
      deadlineMs: typeof body.deadlineMs === 'number' ? body.deadlineMs : undefined,
      escalation,
    });

    const run = await executeDelegationRequest({tenantId,brain,plan:composed.packet,
      cloudPolicy:body.cloudPolicy==='never'?'never':body.cloudPolicy==='auto'?'auto':'requested',
      jsonSchema:body.jsonSchema && typeof body.jsonSchema==='object'?body.jsonSchema as JsonSchema:undefined,
      rehydrate:Object.keys(rehydrationMap).length?text=>rehydrate(text,rehydrationMap):undefined,
    });
    return res.json({ok:true,data:{...run.result,laneKind:lane?.kind,grounded:run.grounded,localWork:run.localWork,cloudDecision:run.cloudDecision,helperAttempted:run.helperAttempted,receiptId:run.receiptId}});
  } catch (error) {
    logger.warn('delegation', 'run failed', { error: error instanceof Error ? error.message : String(error) });
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});
