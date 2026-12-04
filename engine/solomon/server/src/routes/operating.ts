import { Router, Request, Response } from 'express';
import {
  createFounderReviewItem,
  createOperatingObjective,
  createOperatingProject,
  createOperatingTask,
  listOperatingState,
  type OperatingSurface,
  type TaskPriority,
} from '../storage/operating-system.js';
import { transitionFounderReview, type FounderReviewDecision } from '../runtime/kingmaker-queue-join.js';
import { decideScopeBrief, kingmakerLifecycleTelemetry, listKingmakerLifecycles } from '../runtime/kingmaker-lifecycle-join.js';
import { recordBuildValidationReceipt, transitionBuildProgram, type BuildProgramStatus, type BuildValidationProof } from '../runtime/build-program-queue-runtime.js';
import { requireSessionBoundTenant, resolveApprovalIdentity, resolveApprovalTenant, type ApprovalTenantBinding } from '../runtime/approval-identity.js';
import {
  attachBuildSpec,
  enqueueKingmakerWorkerRun,
  installKingmakerBuildWorkerAutorun,
  KINGMAKER_BUILD_WORKER_ID,
  kingmakerWorkerAutorunEnabled,
  kingmakerWorkerAutorunState,
  listBuildWorkerRuns,
  listQueuedAwaitingOperator,
  resolveBuildWorkerRouteTenant,
} from '../runtime/kingmaker-build-worker.js';
import { getSharedVault } from '../runtime/capability-vault.js';
import { runOperatingPipeline } from '../runtime/operating-pipeline-runtime.js';
import { CompanionIdeationRuntime, routeProposedBuildToKingmaker } from '../runtime/companion-ideation.js';
import { getDataRoot } from '../utils/runtime-paths.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import { join } from 'node:path';
import { resolveRuntimeSystemState } from '../runtime/system-state.js';
import { resolveOperatorAuthState } from '../runtime/operator-auth.js';
import { buildDeterministicIntegrityFlags, normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { traceId } from '../utils/ids.js';

export const operatingRouter = Router();

async function routeContext() {
  const runtimeState = await resolveRuntimeSystemState().catch(() => ({
    systemMode: 'SAFE_MODE' as const,
    warningFlags: ['RUNTIME_STATE_UNAVAILABLE'],
    operatorAuth: resolveOperatorAuthState(),
  }));

  return {
    systemMode: runtimeState.systemMode,
    warningFlags: runtimeState.warningFlags,
    operatorAuth: runtimeState.operatorAuth,
  };
}

/**
 * The tenant every non-ROOT operating route acts in: the authenticated session's OWN tenant (the same session that
 * stamps the approver/actor), or the local single-operator tenant for a caller with no session. An x-tenant-id
 * header, body or query tenantId naming any OTHER tenant is refused 403 TENANT_ACCESS_DENIED — never trusted — so a
 * caller can neither read (state, lifecycle listing) nor write/transition (founder review, scope brief, build-program
 * validation and transition, project/objective/task) another tenant's data by naming it.
 */
function resolveTenant(req: Request): string {
  return requireSessionBoundTenant(req, { includeBody: true, includeQuery: true });
}

function resolveSurface(value: unknown): OperatingSurface {
  return value === 'KINGMAKER_INTERNAL' ? 'KINGMAKER_INTERNAL' : 'SOLOMON_CUSTOMER';
}

function resolvePriority(value: unknown): TaskPriority {
  if (value === 'CRITICAL' || value === 'HIGH' || value === 'MEDIUM' || value === 'LOW') return value;
  return 'MEDIUM';
}

function requireText(value: unknown, label: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new Error(`FAIL_CLOSED: ${label} is required.`);
  return text;
}

function errorResponse(error: unknown, context: Awaited<ReturnType<typeof routeContext>>, res: Response) {
  const normalized = normalizeDeterministicError(error);
  return res.status(normalized.httpStatus).json({
    ok: false,
    error: normalized.code,
    message: normalized.message,
    traceId: traceId(),
    systemMode: context.systemMode,
    integrityFlags: buildDeterministicIntegrityFlags(context.systemMode, context.warningFlags),
    operatorAuth: context.operatorAuth,
  });
}

operatingRouter.get('/state', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const state = listOperatingState(resolveTenant(req));
    return res.status(200).json({
      ok: true,
      data: {
        ...state,
        systemMode: context.systemMode,
        operatorAuth: context.operatorAuth,
      },
    });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

operatingRouter.post('/project', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const project = createOperatingProject({
      tenantId: resolveTenant(req),
      surface: resolveSurface(req.body?.surface),
      title: requireText(req.body?.title, 'Project title'),
      summary: typeof req.body?.summary === 'string' ? req.body.summary : undefined,
      healthScore: typeof req.body?.healthScore === 'number' ? req.body.healthScore : undefined,
    });
    return res.status(201).json({ ok: true, data: { project, systemMode: context.systemMode, operatorAuth: context.operatorAuth } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

operatingRouter.post('/objective', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const objective = createOperatingObjective({
      tenantId: resolveTenant(req),
      projectId: requireText(req.body?.projectId, 'Project ID'),
      title: requireText(req.body?.title, 'Objective title'),
      currentState: typeof req.body?.currentState === 'string' ? req.body.currentState : undefined,
      targetState: typeof req.body?.targetState === 'string' ? req.body.targetState : undefined,
      confidence: typeof req.body?.confidence === 'number' ? req.body.confidence : undefined,
      expansionOptions: Array.isArray(req.body?.expansionOptions) ? req.body.expansionOptions.map(String) : undefined,
    });
    return res.status(201).json({ ok: true, data: { objective, systemMode: context.systemMode, operatorAuth: context.operatorAuth } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

operatingRouter.post('/task', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const task = createOperatingTask({
      tenantId: resolveTenant(req),
      projectId: requireText(req.body?.projectId, 'Project ID'),
      objectiveId: typeof req.body?.objectiveId === 'string' && req.body.objectiveId.trim() ? req.body.objectiveId.trim() : null,
      title: requireText(req.body?.title, 'Task title'),
      summary: typeof req.body?.summary === 'string' ? req.body.summary : undefined,
      priority: resolvePriority(req.body?.priority),
      expectedImpact: typeof req.body?.expectedImpact === 'string' ? req.body.expectedImpact : undefined,
      requiresApproval: req.body?.requiresApproval === true,
    });
    return res.status(201).json({ ok: true, data: { task, systemMode: context.systemMode, operatorAuth: context.operatorAuth } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

// The requester is the authenticated session identity — never a body field. A typed-in requesterUserId would let a
// caller name someone else as the requester and then pass the join's separation-of-duties gate approving their own
// item; and an anonymous create (requester "unknown-user") would let them approve it once signed in. So creating a
// founder-review item demands an authenticated identity, and a body requesterUserId naming anyone else is refused.
operatingRouter.post('/founder-review', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const tenantId = resolveTenant(req);
    const requester = resolveApprovalIdentity(req);
    if (!requester) return res.status(401).json({ ok: false, error: 'APPROVER_NOT_AUTHENTICATED', message: 'An authenticated requester is required to open a founder review.', traceId: traceId() });
    const namedRequester = typeof req.body?.requesterUserId === 'string' ? req.body.requesterUserId.trim() : '';
    if (namedRequester && namedRequester !== requester.approverId) {
      return res.status(403).json({ ok: false, error: 'REQUESTER_MISMATCH', message: 'The requester is the authenticated session identity; another requester cannot be named.', traceId: traceId() });
    }
    const review = createFounderReviewItem({
      tenantId,
      requesterUserId: requester.approverId,
      requestClass: requireText(req.body?.requestClass, 'Request class'),
      requestPlain: requireText(req.body?.requestPlain, 'Request'),
      customerFacingPlain: requireText(req.body?.customerFacingPlain, 'Customer-facing message'),
      kingmakerFacingPlain: requireText(req.body?.kingmakerFacingPlain, 'Kingmaker-facing message'),
      status: req.body?.status,
    });
    return res.status(201).json({ ok: true, data: { review, systemMode: context.systemMode, operatorAuth: context.operatorAuth } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

function resolveDecision(value: unknown): FounderReviewDecision {
  const raw = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (raw === 'APPROVE' || raw === 'REJECT') return raw;
  throw new Error('FAIL_CLOSED: decision must be APPROVE or REJECT.');
}

// The governed approve/reject transition that joins Founder-Review-Pending to the
// build queue. The approver identity is resolved from the authenticated session —
// never from the request body — so an approver cannot be typed in, and the join's
// separation-of-duties gate refuses a self-approval.
operatingRouter.post('/founder-review/transition', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const result = transitionFounderReview({
      tenantId: resolveTenant(req),
      reviewId: requireText(req.body?.reviewId, 'Review ID'),
      decision: resolveDecision(req.body?.decision),
      approver: resolveApprovalIdentity(req),
      note: typeof req.body?.note === 'string' ? req.body.note : undefined,
    });
    if (!result.ok) {
      // A denied authority decision (self-approval, unauthenticated, already
      // decided) is a 403 — the request was well-formed but not permitted.
      return res.status(403).json({
        ok: false,
        error: result.refusalCode,
        message: result.reason,
        auditEventId: result.auditEventId,
        traceId: traceId(),
        systemMode: context.systemMode,
        integrityFlags: buildDeterministicIntegrityFlags(context.systemMode, context.warningFlags),
        operatorAuth: context.operatorAuth,
      });
    }
    return res.status(200).json({ ok: true, data: { ...result, systemMode: context.systemMode, operatorAuth: context.operatorAuth } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

// ── Kingmaker lifecycle (kingmaker-lifecycle-join.ts) ─────────────────────────
// Every actor below is resolved from the authenticated session — never a body field.

operatingRouter.get('/kingmaker/lifecycle', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const tenantId = resolveTenant(req);
    return res.status(200).json({ ok: true, data: { lifecycles: listKingmakerLifecycles(tenantId), telemetry: kingmakerLifecycleTelemetry(tenantId) } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

// YELLOW: approve/reject a research/scope/estimate brief into the build queue — distinct approver only.
operatingRouter.post('/kingmaker/scope-brief/transition', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const result = decideScopeBrief({
      tenantId: resolveTenant(req),
      briefId: requireText(req.body?.briefId, 'Brief ID'),
      decision: resolveDecision(req.body?.decision),
      approver: resolveApprovalIdentity(req),
      note: typeof req.body?.note === 'string' ? req.body.note : undefined,
    });
    if (!result.ok) return res.status(403).json({ ok: false, error: result.refusalCode, message: result.reason, auditEventId: result.auditEventId, traceId: traceId() });
    return res.status(200).json({ ok: true, data: result });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

// Record the VALIDATION stage's proof results for a build program.
operatingRouter.post('/build-program/validation', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const identity = resolveApprovalIdentity(req);
    if (!identity) return res.status(401).json({ ok: false, error: 'APPROVER_NOT_AUTHENTICATED', message: 'An authenticated validator is required.' });
    const proofs = Array.isArray(req.body?.proofs) ? (req.body.proofs as BuildValidationProof[]) : [];
    const receipt = recordBuildValidationReceipt({ tenantId: resolveTenant(req), programId: requireText(req.body?.programId, 'Program ID'), validatorId: identity.approverId, proofs });
    return res.status(200).json({ ok: true, data: { receipt } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

// Governed build-program state transition (illegal transitions and missing validation are refused, audited).
// State changes themselves require ROOT in the session's own tenant, before looking up or moving a program.
// The same verified binding stamps actorId and the claimable event's authority, so a body cannot forge either.
operatingRouter.post('/build-program/transition', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const root = requireRootInOwnTenant(req, res, 'build-program/transition');
    if (!root) return res;
    const result = transitionBuildProgram({
      tenantId: root.tenantId,
      programId: requireText(req.body?.programId, 'Program ID'),
      toStatus: requireText(req.body?.toStatus, 'Target status').toUpperCase() as BuildProgramStatus,
      actorId: root.operator,
      reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
      validationReceiptId: typeof req.body?.validationReceiptId === 'string' ? req.body.validationReceiptId : undefined,
      actorAuthority: { role: 'ROOT', homeTenantId: root.tenantId },
    });
    if (!result.ok) return res.status(result.refusalCode === 'PROGRAM_NOT_FOUND' ? 404 : 409).json({ ok: false, error: result.refusalCode, message: result.reason, auditEventId: result.auditEventId });
    return res.status(200).json({ ok: true, data: result });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

// ── Kingmaker build worker (kingmaker-build-worker.ts) ────────────────────────
// ROOT only, and only in the ROOT session's OWN tenant (requireRootInOwnTenant): the spec, run-once and runs routes
// never act on a tenant the session does not belong to because a header, body or query named it — that is refused
// 403 ROOT_IN_TENANT_REQUIRED and audited on the caller's own chain. This is the same authority the event autorun
// demands of an operator unblock. No timer or polling loop drives the worker: each POST runs exactly ONE iteration
// (claim → build-to-spec in a sandbox → receipt only on full TESTED + suite pass → COMPLETE → Vault STAGED).
// The worker identity is fixed server-side, distinct from the ROOT operator who triggers it, so the operator
// can still be the distinct human approver of the Vault entry the worker staged.

const BUILD_WORKER_ID = KINGMAKER_BUILD_WORKER_ID;

// EVENT-DRIVEN: the worker also runs, one iteration per event and serialized, whenever the build queue announces
// `build_program.claimable` (a program became QUEUED). Installed once when this router loads; the kill switch
// SOLOMON_KINGMAKER_WORKER_AUTORUN=0 is read per event. Every run promotes into the ONE shared Vault.
installKingmakerBuildWorkerAutorun({ workerId: BUILD_WORKER_ID, deps: () => ({ vault: getSharedVault() }) });

/** The ROOT session's OWN tenant (never an x-tenant-id header); the local single-operator tenant when unset. */
function sessionTenant(req: Request): string {
  return resolveApprovalTenant(req)?.tenantId?.trim() || LOCAL_PRIMARY_TENANT;
}

function requireRootOperator(req: Request, res: Response, binding: ApprovalTenantBinding | null = resolveApprovalTenant(req)): string | null {
  if (!binding) {
    res.status(401).json({ ok: false, error: 'APPROVER_NOT_AUTHENTICATED', message: 'An authenticated ROOT operator is required.', traceId: traceId() });
    return null;
  }
  if (binding.role !== 'ROOT') {
    res.status(403).json({ ok: false, error: 'ROOT_REQUIRED', message: 'This operating action is ROOT-only.', traceId: traceId() });
    return null;
  }
  return binding.identity.approverId;
}

/**
 * ROOT, acting in the ROOT session's OWN tenant. The tenant is the session's home tenant; a request that names a
 * different one is refused 403 ROOT_IN_TENANT_REQUIRED (audited on the caller's own chain), so a ROOT homed in
 * another tenant can neither attach a spec to, build, nor list the runs of this tenant's programs.
 */
function requireRootInOwnTenant(req: Request, res: Response, route: string): { operator: string; tenantId: string } | null {
  const binding = resolveApprovalTenant(req);
  const operator = requireRootOperator(req, res, binding);
  if (!operator || !binding) return null;
  const decision = resolveBuildWorkerRouteTenant({ route, operator, homeTenantId: binding.tenantId.trim() || LOCAL_PRIMARY_TENANT,
    requestedTenantIds: [req.headers['x-tenant-id'], req.body?.tenantId, req.query.tenantId] });
  if (!decision.ok) {
    res.status(403).json({ ok: false, error: decision.code, message: decision.reason, auditEventId: decision.auditEventId, traceId: traceId() });
    return null;
  }
  return { operator, tenantId: decision.tenantId };
}

// Attach (or replace) a program's BuildSpec: spec + repoRoot|scaffold + OPERATOR acceptance tests.
operatingRouter.post('/build-program/spec', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const root = requireRootInOwnTenant(req, res, 'build-program/spec');
    if (!root) return res;
    const result = attachBuildSpec({ tenantId: root.tenantId, programId: requireText(req.body?.programId, 'Program ID'), spec: req.body?.spec, attachedBy: root.operator });
    if (!result.ok) return res.status(result.code === 'PROGRAM_NOT_FOUND' ? 404 : 409).json({ ok: false, error: result.code, message: result.reason, auditEventId: result.auditEventId });
    return res.status(200).json({ ok: true, data: result });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

operatingRouter.post('/build-worker/run-once', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const root = requireRootInOwnTenant(req, res, 'build-worker/run-once');
    if (!root) return res;
    // On the SAME serialized tail as the event autorun, so a direct run never overlaps an event-driven one (one
    // worker iteration in flight per process, whichever path started it). It builds with the installed autorun
    // deps: the ONE process-wide Vault handle, so the STAGED entry is visible to /api/vault at once.
    const run = await enqueueKingmakerWorkerRun({ tenantId: root.tenantId, workerId: BUILD_WORKER_ID, triggeredBy: root.operator });
    return res.status(200).json({ ok: true, data: { run } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

operatingRouter.get('/build-worker/runs', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const root = requireRootInOwnTenant(req, res, 'build-worker/runs');
    if (!root) return res;
    // awaitingOperator: QUEUED programs no event will take (a deferral, a declined unblock, a kill-switch backlog,
    // a lost announcement) — they wait for this ROOT's run-once or a block-then-unblock, so they are shown here.
    return res.status(200).json({ ok: true, data: {
      runs: listBuildWorkerRuns(root.tenantId),
      awaitingOperator: listQueuedAwaitingOperator(root.tenantId),
      autorun: { enabled: kingmakerWorkerAutorunEnabled(), ...kingmakerWorkerAutorunState() },
    } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

// ── Operating pipeline (operating-pipeline-runtime.ts) — ROOT only ─────────────────────────────
// request → transformation plan → (only when the ROOT operator explicitly approves) materialized project,
// objective and tasks → execution packages + outcome expectations. `approved` must be the literal boolean true;
// anything else returns the plan only and materializes nothing. The tenant is the ROOT session's own tenant, and
// the ROOT operator is recorded as the materialized lifecycle's REQUESTER (not a system identity), so a YELLOW
// brief this produces must be approved by a distinct identity — the operator who asked cannot approve it.
operatingRouter.post('/pipeline', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const operator = requireRootOperator(req, res);
    if (!operator) return res;
    const result = runOperatingPipeline({
      tenantId: sessionTenant(req),
      surface: resolveSurface(req.body?.surface),
      request: requireText(req.body?.request, 'Request'),
      approved: req.body?.approved === true,
      createExecutions: req.body?.createExecutions !== false,
      createOutcomes: req.body?.createOutcomes !== false,
      actorId: operator,
    });
    return res.status(200).json({ ok: true, data: { ...result, approvedBy: req.body?.approved === true ? operator : null } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

// ── Companion ideation → Kingmaker lifecycle (companion-ideation.ts) — ROOT only ────────────────
// A companion turn is offered (captures an idea or proposes a build from a selected one); confirming a proposed
// build enters it into the Kingmaker lifecycle, risk-classed like any other request (GREEN → build queue, YELLOW →
// scope brief, RED → Founder Review Pending). Entering the lifecycle is NOT a build: the proposed build is marked
// ROUTED_TO_KINGMAKER with executed:false; the build worker (event-driven) and its receipts decide the rest.
function ideationRuntime(): CompanionIdeationRuntime {
  return new CompanionIdeationRuntime(process.env.SOLOMON_COMPANION_IDEA_STORE ?? join(getDataRoot(), 'companion-idea-store.json'));
}

operatingRouter.post('/kingmaker/ideation/turn', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const operator = requireRootOperator(req, res);
    if (!operator) return res;
    const tenantId = sessionTenant(req);
    const conversationId = requireText(req.body?.conversationId, 'Conversation ID');
    const transcript = requireText(req.body?.transcript, 'Transcript');
    const runtime = ideationRuntime();
    const selected = runtime.select(conversationId, transcript, tenantId);
    if (selected.status === 'PROPOSED') return res.status(200).json({ ok: true, data: { kind: 'build-proposed', build: selected.build, reason: selected.reason } });
    if (selected.status !== 'NO_SELECTION') return res.status(200).json({ ok: true, data: { kind: 'chat', reason: selected.reason } });
    const captured = runtime.captureFromTurn(conversationId, transcript, tenantId);
    return res.status(200).json({ ok: true, data: captured.captured ? { kind: 'idea-captured', idea: captured.idea, reason: captured.reason } : { kind: 'chat', reason: captured.reason } });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});

operatingRouter.post('/kingmaker/ideation/confirm', async (req: Request, res: Response) => {
  const context = await routeContext();
  try {
    const operator = requireRootOperator(req, res);
    if (!operator) return res;
    const result = routeProposedBuildToKingmaker({
      runtime: ideationRuntime(),
      buildId: requireText(req.body?.buildId, 'Build ID'),
      tenantId: sessionTenant(req),
      requesterUserId: operator,
      operatorConfirmed: req.body?.confirm === true,
    });
    if (result.status === 'REFUSED') {
      // A build from another tenant answers exactly like a missing one: its existence is not disclosed.
      // (The refusal's own audit row still records TENANT_MISMATCH on the caller's chain.)
      if (result.code === 'BUILD_NOT_FOUND' || result.code === 'TENANT_MISMATCH') {
        return res.status(404).json({ ok: false, error: 'BUILD_NOT_FOUND', message: 'Proposed build not found.', auditEventId: result.auditEventId });
      }
      return res.status(409).json({ ok: false, error: result.code, message: result.reason, auditEventId: result.auditEventId, data: result });
    }
    return res.status(200).json({ ok: true, data: result });
  } catch (error) {
    return errorResponse(error, context, res);
  }
});
