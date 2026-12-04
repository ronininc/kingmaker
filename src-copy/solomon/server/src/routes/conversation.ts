import { parseGithubRead, readGithubWorkspace } from '../runtime/github-workspace-read.js';
import { startTurnTimer } from '../runtime/turn-phase-timing.js';
import { voiceTurnResponseDeadline } from './voice-turn-deadline.js';
import { parseConnectorWorkflow, runConnectorWorkflow } from '../runtime/connector-workflow.js';
import { composeExplicitHelperRequest, sanitizeBuildAdvisory, type DelegationRequest } from '../runtime/delegation-lane.js';
import { parseGoogleBrowserRequest } from '../runtime/google-browser-bridge.js';
import { getRequestAuthenticatedSession } from '../runtime/account-auth.js';
import { Router, type Request, type Response } from 'express';
import { getConnectivityStatus } from '../runtime/internet-governance.js';
import { processGovernedVoiceWorkflow, inferWorkflowRoute, type GovernedWorkflowRoute } from '../runtime/governed-voice-workflow.js';
import { runGovernedConversationTurn, lastQuestionKey } from '../runtime/governed-conversation-service.js';
import { parseTurnImageFromBody } from '../runtime/vision-turn-lane.js';
import { presentSpokenLine, presenceVerbatimOnly } from '../runtime/conversational-presence.js';
import { operatorUtterance } from '../runtime/plain-system-status.js';
import { withInteractive } from '../runtime/interactive-lane.js';
import { runOperatorInputRails, runOutputRails, runTurnGovernanceRails } from '../guardrails/deterministic-rails.js';
import { checkSemantic, semanticGuardrailAvailable, semanticGuardrailEnforcing } from '../guardrails/semantic-guardrail-client.js';
import { shouldEnforceSemanticBlock } from '../guardrails/guardrail-contract.js';
import { logGovernedConversationTurn, type GovernedConversationTurnInput } from '../storage/conversation-governance.js';
import { correctVoiceTranscript } from '../runtime/transcript-correction.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { buildAnswerEvidence, buildConfidenceReport, spokenConfidencePhrase, packetSourceNodes } from '../intelligence/answer-evidence.js';
import { reconcileStatedConfidence } from '../intelligence/stated-confidence.js';
import { buildAnswerContract, resolveAnswerContractMode, resolveSpokenLineAuthor, ANSWER_CONTRACT_SCHEMA } from '../intelligence/answer-contract.js';
import type { AnswerContract } from '../../../contracts/types.js';
import { explainEvidenceSource } from '../intelligence/evidence-explanation.js';
import { planOperatorIntent, projectOperatorPlanView, operatorPlanIsAdditivelyAttachable } from '../runtime/intelligent-operator.js';
import { attachDeviceCommsPreview } from '../runtime/device-comms-operator-bridge.js';
import { answerStaffSend, peekStaffProposal } from '../runtime/staff-comms.js';
import { resolvePendingDeviceTurn, planVoiceDeviceTurn, planOperatorChromeTurn, isVoiceDeviceIntent, type VoiceDeviceTurn } from '../runtime/voice-device-lane.js';
import { confidenceSupportedByEvidence } from '../runtime/evaluation-response.js';
import { fuseIntent, advisorySpeechBias } from '../runtime/perception/intent-fusion.js';
import { recordTurn, computeSessionLoad } from '../runtime/perception/session-load-tracker.js';
import { tightenForSpeech } from '../runtime/voice-text-normalize.js';
import { displaySurfaceAttached, markLocalConsoleTenant, recentTurnEventsForTenant, subscribeTenantScopedTurnFeed, subscribeTenantTurnFeed, publishTurnEvent, registerTurnConversation, runInTurnScope } from '../runtime/turn-feed.js';
import { isDirectLocalPeer } from '../runtime/local-peer.js';
import { noteOperatorActivity } from '../runtime/inbound-watcher-backoff.js';
import { openNeverTwinRefactor, readNeverTwinWebEvidence } from '../runtime/never-twin-sandbox.js';
import { stylePlainAnswerGoverned, type ResponseContext } from '../runtime/personality/solomon-personality.js';
import { extractGovernedContent } from '../runtime/personality/grounded-personality.js';
import { resolveTurnIdentity } from '../runtime/turn-identity.js';
import { acquireGeospatialEvidence, acquireBuildingsEvidence, acquireRoadsEvidence, parseGeospatialEvidenceClientPayload } from '../runtime/gods-eye-geospatial-evidence.js';
import { WORLD_BUILDINGS_FIXTURE, WORLD_ROADS_FIXTURE } from '../runtime/gods-eye-world-fixture.js';
import { createSqliteTileCache } from '../runtime/geospatial-tile-cache.js';
import { isExplicitActivationCommand, planRoute, type RouteDispatchContext, type RouteExecution } from '../runtime/route-dispatch.js';
import { resolveDeterministicAnswer } from '../intelligence/deterministic-answers.js';
import { generateId } from '../utils/ids.js';
import { upsertWorkflow, getWorkflow, inferWorkflowKind } from '../runtime/workflow-registry.js';
import { ingestTurnEvidence } from '../runtime/evidence-decision-graph.js';
import { diagnoseGroundingFailure } from '../runtime/grounding-diagnosis.js';
import { armPendingProduction, resumePendingProduction, isAffirmation, isResumableProductionRoute } from '../runtime/pending-production.js';
import { enqueueBackgroundProductionJob } from '../runtime/background-production-dispatch.js';
import { consumeSlotAnswer, discardPendingSlotRequest, rememberSlotRequest, releaseAlongsideSlotIfNotAnAnswer } from '../runtime/pending-intent.js';
import { composeDelegationProposal, getPendingDelegation, clearPendingDelegation, armPendingDelegation, isDelegationConfirmation, isDelegationDecline, type DelegationProposal } from '../runtime/pending-delegation.js';
import { runEngineConcertForTurn } from '../runtime/engine-concert-turn.js';
import { ENGINE_FAMILIES, getOperatorEngineFamilies, getOperatorWorkspace, setOperatorEngineSelection, setOperatorWorkspace } from '../runtime/operator-engine-selection.js';
import { executeDelegationRequest, type DelegationRunResult } from '../runtime/delegation-execute.js';
import { localWorkHasCompleteOutput } from '../runtime/local-first-helper.js';
import { queueTurnSourceEvidence } from '../runtime/evidence-source-reader.js';
import { parseOsirisResearch, readOsirisLiveIntelligence } from '../runtime/osiris-live-intelligence.js';
import { selectSourcesForIntent } from '../runtime/open-data-source-catalog.js';
import { buildOsirisWorldContext } from '../runtime/osiris-world-context.js';
import { isBroadNewsBriefingRequest, parseRequestedFacets, buildClarifyPrompt, buildFacetBriefing } from '../runtime/osiris-news-briefing.js';
import { armPendingOsirisBriefing, getPendingOsirisBriefing, clearPendingOsirisBriefing, type ParkedOsirisResult } from '../runtime/pending-osiris-briefing.js';
import { buildContextualEngineActivation } from '../runtime/engine-knowledge-router.js';
import { buildTaskSelectionReceipt } from '../runtime/task-capability-selector.js';
import { observeSelectedCapabilities } from '../runtime/selector-capability-monitor.js';
import { applyLiveDirection, createLiveTaskControl, getLiveTaskControl, markLiveTaskCheckpoint } from '../runtime/live-task-control.js';
// [WP5] control-surface turn integration: principal context, interceptor, owner-required gates.
import { CS_KEYS, canAuthorize, getControlService, mayCommitLegacy, runWithTurnPrincipal, type ControlTurnInterceptor } from '../runtime/control-surface/contracts.js';
import { resolveTurnPrincipal } from '../runtime/control-surface/integration/principal.js';
import { buildControlTurnData, type ControlTurnResultWithMeta } from '../runtime/control-surface/integration/control-turn-data.js';
import { CONTROL_FAILURE_LINE } from '../runtime/control-surface/integration/interceptor.js';
import { ownerRequiredLine, unverifiedVoicePolicyApplies } from '../runtime/control-surface/integration/unverified-policy.js';
import { appendTurnDecisionLedger } from '../runtime/control-surface/integration/turn-audit.js';
// [/WP5]
// Sol Ghost (no window): "explain why" / "read source 2" / "details", browsing in the operator's Chrome, and the
// "next turn" clock that lets a plain "yes" answer a feature-watch ask the owner just heard.
import { answerHeadlessSurfaceCommand, classifyHeadlessSurfaceCommand, rememberLastAnswer, type HeadlessSurfaceTurn } from '../runtime/headless-surface-commands.js';
import { noteTurnForAskReplies } from '../runtime/feature-watch-voice.js';
import { clearPendingDeviceAction } from '../runtime/pending-device-action.js';

export const conversationRouter = Router();

type PreservedDelegationHelper = {
  requested: boolean;
  attempted: boolean;
  advisoryUsed: boolean;
  status: string;
  receiptId: string | null;
};

export type PreservedDelegationContinuation =
  | { kind: 'NOT_APPLICABLE' }
  | { kind: 'NEEDS'; route: GovernedWorkflowRoute; originalTask: string; slotId: string; question: string; helper: PreservedDelegationHelper }
  | { kind: 'EXECUTED'; route: GovernedWorkflowRoute; originalTask: string; exec: RouteExecution; helper: PreservedDelegationHelper }
  | { kind: 'FAILED'; route: GovernedWorkflowRoute; originalTask: string; error: string; helper: PreservedDelegationHelper };

/**
 * A helper choice is metadata about an already-authorized production request. It
 * never replaces that request. Map the stored request back to Solomon's local
 * authoritative producer before reading the one-word confirmation/decline as a
 * fresh turn.
 */
export function localRouteForDelegatedProduction(request: DelegationRequest): GovernedWorkflowRoute | null {
  if (request.kind === 'generate-code') return 'codegen';
  if (request.kind !== 'build') return null;
  return /\b(?:website|web\s?page|landing\s?page|site|one-?pager|microsite)\b/i.test(request.plan.goal)
    ? 'codegen'
    : 'create';
}

/** Size-bounded inert code advice. The local CodeGen engine still writes and validates the output. */
function sanitizeCodeAdvisory(raw: unknown): string | null {
  const source = String(raw ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (!source || source.length > 12_000 || /<\/?helper_advisory\b/i.test(source)) return null;
  return source;
}

/**
 * Run the stored production locally after the operator chooses whether to ask a
 * helper. Helper output is only inert context. A helper error, refusal, timeout,
 * or empty reply cannot consume the original task. NEEDS rejoins the ordinary
 * pending-slot mechanism so human creative answers keep the same task identity.
 */
export async function continueDelegatedProduction(
  input: {
    tenantId: string;
    userId: string;
    conversationId: string;
    request: DelegationRequest;
    confirmed: boolean;
  },
  deps: {
    executeHelper?: typeof executeDelegationRequest;
    plan?: typeof planRoute;
  } = {},
): Promise<PreservedDelegationContinuation> {
  const route = localRouteForDelegatedProduction(input.request);
  if (!route) return { kind: 'NOT_APPLICABLE' };

  const originalTask = input.request.plan.goal.trim();
  let helperRun: DelegationRunResult | null = null;
  let helperStatus = input.confirmed ? 'FAILED' : 'DECLINED_BY_OPERATOR';
  let helperAdvisory: string | null = null;
  if (input.confirmed) {
    try {
      helperRun = await (deps.executeHelper ?? executeDelegationRequest)({
        tenantId: input.tenantId,
        plan: input.request.plan,
        brain: input.request.brain,
      });
      helperStatus = helperRun.result.status;
      // A rejected helper response remains visible in its receipt but cannot
      // influence the authoritative local producer.
      if (helperRun.result.approved) {
        helperAdvisory = input.request.kind === 'build'
          ? sanitizeBuildAdvisory(helperRun.result.output)
          : sanitizeCodeAdvisory(helperRun.result.output);
      }
    } catch {
      // Supplementary help is fail-soft. The stored operator task continues locally.
    }
  }
  const helper: PreservedDelegationHelper = {
    requested: input.confirmed,
    attempted: helperRun?.helperAttempted === true,
    advisoryUsed: Boolean(helperAdvisory),
    status: helperStatus,
    receiptId: helperRun?.receiptId ?? null,
  };

  try {
    const localPlan = await (deps.plan ?? planRoute)(route, {
      tenantId: input.tenantId,
      userId: input.userId,
      conversationId: input.conversationId,
      transcript: originalTask,
      ...(route === 'codegen' && input.request.kind === 'build' ? { preferDeterministicGenerator: true } : {}),
      ...(helperAdvisory ? { helperAdvisoryText: helperAdvisory } : {}),
    });
    if (localPlan.kind === 'NEEDS') {
      rememberSlotRequest(input.conversationId, { route, transcript: originalTask, slotId: localPlan.slotId });
      return { kind: 'NEEDS', route, originalTask, slotId: localPlan.slotId, question: localPlan.question, helper };
    }
    if (localPlan.kind !== 'READY') {
      return { kind: 'FAILED', route, originalTask, error: 'The preserved task was not ready for local production.', helper };
    }
    const exec = await localPlan.execute();
    exec.output = {
      ...(exec.output ?? {}),
      originalTask,
      taskContinuity: 'PRESERVED',
      helper,
    };
    return { kind: 'EXECUTED', route, originalTask, exec, helper };
  } catch (error) {
    return {
      kind: 'FAILED',
      route,
      originalTask,
      error: error instanceof Error ? error.message : String(error),
      helper,
    };
  }
}

// THE OPERATOR'S ENGINE PICK — the engine bar and the voice command set it; every turn (typed or spoken)
// runs the picked engines in tandem. Unknown families are dropped server-side.
conversationRouter.get('/engine-selection', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: 'primary' });
    return res.json({ ok: true, data: { families: getOperatorEngineFamilies(tenantId), available: ENGINE_FAMILIES, mode: getOperatorEngineFamilies(tenantId).length ? 'manual' : 'auto', workspace: getOperatorWorkspace(tenantId) } });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'ENGINE_SELECTION_READ_FAILED' });
  }
});
conversationRouter.post('/engine-selection', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true, guestTenantId: 'primary' });
    const body = (req.body as { families?: unknown; workspace?: unknown } | undefined) ?? {};
    // A workspace-only update (the operator moved) never touches the pick.
    const families = body.families === undefined ? getOperatorEngineFamilies(tenantId) : setOperatorEngineSelection(tenantId, body.families);
    const workspace = body.workspace === undefined ? getOperatorWorkspace(tenantId) : setOperatorWorkspace(tenantId, body.workspace);
    return res.json({ ok: true, data: { families, mode: families.length ? 'manual' : 'auto', workspace } });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'ENGINE_SELECTION_WRITE_FAILED' });
  }
});

conversationRouter.get('/live-task/:taskId', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery:true, guestTenantId:'primary' });
    const task = getLiveTaskControl(tenantId, String(req.params.taskId ?? ''));
    if (!task) return res.status(404).json({ ok:false, error:'LIVE_TASK_NOT_FOUND' });
    return res.json({ ok:true, data:task });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    return res.status(400).json({ ok:false, error:error instanceof Error ? error.message : 'LIVE_TASK_READ_FAILED' });
  }
});

conversationRouter.post('/live-task/:taskId/direct', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody:true, includeQuery:true, guestTenantId:'primary' });
    const task = applyLiveDirection({
      tenantId,
      taskId:String(req.params.taskId ?? ''),
      instruction:String(req.body?.instruction ?? req.body?.reason ?? ''),
      action:req.body?.action,
      expectedRevision:Number.isInteger(req.body?.expectedRevision) ? Number(req.body.expectedRevision) : undefined,
      appliedBy:'voice',
    });
    publishTurnEvent(task.taskId, 'directed', `Operator ${task.updates.at(-1)?.action.toLowerCase()} applied at revision ${task.revision}`, { engine:task.lane, tenantId, meta:{ liveTask:{ state:task.state, revision:task.revision, appliedRevision:task.appliedRevision, stage:task.stage } } });
    return res.json({ ok:true, data:task });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'LIVE_TASK_DIRECTION_FAILED';
    return res.status(message === 'LIVE_TASK_STALE_REVISION' ? 409 : message === 'LIVE_TASK_NOT_FOUND' ? 404 : 400).json({ ok:false, error:message });
  }
});

function publishAutomaticTaskSelection(tenantId:string,conversationId:string,text:string,route:GovernedWorkflowRoute){
  const engines=buildContextualEngineActivation({query:text,route});
  const taskSelection=buildTaskSelectionReceipt({text,route,engines});
  observeSelectedCapabilities({tenantId,requestId:conversationId,query:text,engines,directToolResolved:taskSelection.selectedTools.length>0});
  const selected=[...taskSelection.selectedEngines.map(item=>item.id),...taskSelection.selectedTools.map(item=>item.id)];
  publishTurnEvent(conversationId,'routed',`Conductor selected ${selected.join(', ')}`,{engine:'conductor',tenantId,meta:{taskSelection}});
  return taskSelection;
}

// The live Evidence Square asks this bounded read-only endpoint for the layer it
// should paint. The client cannot select an endpoint or egress channel: the
// server's network-posture authority decides live OSM vs the committed fixture.
conversationRouter.post('/geospatial-evidence', async (req: Request, res: Response) => {
  const request = parseGeospatialEvidenceClientPayload(req.body);
  if (!request) return res.status(400).json({ ok: false, error: 'INVALID_GEOSPATIAL_EVIDENCE_REQUEST' });
  const evidence = await acquireGeospatialEvidence(request);
  return res.json({ ok: true, data: evidence });
});

// GOD'S EYE WORLD LAYERS for the client globe: real OSM building footprints / roads for a VIEW-SIZED
// bbox. Until this route, buildings/roads were server-internal (only the world render lane could see
// them) and the client globe could paint nothing but submarine cables. Same narrow handoff doctrine
// as /geospatial-evidence: the client names a bbox and a layer — the SERVER owns the endpoint, the
// committed fail-closed fixture, the tile cache, and the network posture. Bbox is capped to ~1° per
// side (a city view), so this can never be driven as a bulk exfiltration pump.
conversationRouter.post('/world-evidence', async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const layer = body.layer === 'roads' ? 'roads' : body.layer === 'buildings' ? 'buildings' : null;
  if (!layer) return res.status(400).json({ ok: false, error: 'INVALID_WORLD_LAYER' });
  if (!Array.isArray(body.bbox) || body.bbox.length !== 4) return res.status(400).json({ ok: false, error: 'INVALID_WORLD_BBOX' });
  const bbox = body.bbox.map(Number);
  const [south, west, north, east] = bbox;
  if (
    bbox.some((value) => !Number.isFinite(value))
    || south < -90 || north > 90 || west < -180 || east > 180
    || south >= north || west >= east
    || north - south > 1 || east - west > 1
  ) return res.status(400).json({ ok: false, error: 'INVALID_WORLD_BBOX' });
  const date = typeof body.date === 'string' && body.date.trim() ? body.date.trim() : undefined;
  const cache = createSqliteTileCache();
  const evidence = layer === 'buildings'
    ? await acquireBuildingsEvidence({ bbox: [south, west, north, east], boundedFixture: WORLD_BUILDINGS_FIXTURE, cache, date })
    : await acquireRoadsEvidence({ bbox: [south, west, north, east], boundedFixture: WORLD_ROADS_FIXTURE, cache, date });
  return res.json({ ok: true, data: evidence });
});

// Tenant-wide authoritative engine stream. This is intentionally live-only: it
// drives activation lamps, while the per-conversation feed remains the replayable log.
conversationRouter.get('/feed', (req: Request, res: Response) => {
  // Bind to SERVER authority (audit A1): the tenant-wide feed streams EVERY conversation's live
  // transcripts + engine activity for a tenant, so it must be pinned to the caller's authenticated
  // tenant — not any tenant they can name via ?tenantId. requireTenantIdFromRequest alone accepted any
  // existing tenant id, which let one tenant read another's whole live feed (strictly worse than the
  // per-conversation leak the A1 fix closed).
  let tenantId: string;
  try {
    tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: 'primary' });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return undefined;
    throw error;
  }
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  const unsubscribe = subscribeTenantTurnFeed(tenantId, (event) => res.write(`event: turn\ndata: ${JSON.stringify(event)}\n\n`));
  // A console physically on this machine is the audience for work started on this machine (local dev
  // workflows) — under whatever tenant it is bound to. Relayed/remote viewers never register.
  const releaseLocalConsole = isDirectLocalPeer(req) ? markLocalConsoleTenant(tenantId) : () => {};
  const keepAlive = setInterval(() => res.write(': keep-alive\n\n'), 15000);
  req.on('close', () => { clearInterval(keepAlive); unsubscribe(); releaseLocalConsole(); });
});

// THE LIVE FEED — what I am doing, while it is doing it.
//
// The existing "stream" on mission-runtime-events writes one frame and calls
// res.end(): a snapshot wearing an event-stream's clothes, which is the same
// after-the-fact card the operator is looking at, one layer down. This one stays
// open, so the surface shows the route being chosen, the engine being called and
// the artifact landing AS THEY HAPPEN — not once the work is already over.
//
// Snapshot-then-subscribe, so a surface that connects mid-turn is not blank until
// the next event; unsubscribe on close, so a closed tab does not leak a handler.
conversationRouter.get('/feed/:conversationId', (req: Request, res: Response) => {
  // Tenancy is required to watch a conversation: the feed carries verbatim transcripts and
  // engine activity, exactly the material tenancy exists to separate. Bind to SERVER authority
  // (audit A1) — requireBoundTenantIdFromRequest ignores a client-supplied tenant and pins to
  // the authenticated session (or the local guest tenant), so a caller cannot name another
  // tenant via query/header. requireTenantIdFromRequest alone accepted any existing tenant id,
  // which let one tenant read another's live feed by keying on conversationId.
  let boundTenantId: string;
  try {
    boundTenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: 'primary' });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return undefined;
    throw error;
  }
  const conversationId = String(req.params.conversationId || '').trim();
  if (!conversationId) return res.status(400).json({ ok: false, error: 'CONVERSATION_ID_REQUIRED' });
  // No cross-tenant ownership pre-check is needed: the feed is stored under the namespaced key
  // `${tenant}␟${conversationId}`, so this bound tenant only ever reads/subscribes to its OWN
  // namespace. Another tenant's events for the same client-supplied conversationId live under a
  // different key and are structurally unreachable here — there is no shared buffer to leak from,
  // to inject into, or to be pre-claimed. An id this tenant never published under simply streams
  // empty, which is the correct answer, and local single-owner mode works transparently.

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  // Proxies that buffer would defeat the point of streaming at all.
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  // Snapshot replay from THIS tenant's namespace only — it cannot contain another tenant's events.
  for (const event of recentTurnEventsForTenant(conversationId, boundTenantId)) {
    res.write(`event: turn\ndata: ${JSON.stringify(event)}\n\n`);
  }
  // Live subscription is bound to the same namespaced key, so only events published under this
  // tenant reach it — a caller can never receive another tenant's transcripts/engine detail.
  const unsubscribe = subscribeTenantScopedTurnFeed(conversationId, boundTenantId, (event) => {
    res.write(`event: turn\ndata: ${JSON.stringify(event)}\n\n`);
  });
  // A comment frame keeps intermediaries from reaping an idle connection during
  // the minutes a render or a generation can take — the exact case this exists for.
  const keepAlive = setInterval(() => res.write(': keep-alive\n\n'), 15000);
  req.on('close', () => { clearInterval(keepAlive); unsubscribe(); });
  return undefined;
});

// EVERY TURN IS ITS OWN TILE. The console sends a fresh body.turnId per question; the whole turn runs inside
// that turn's feed scope, so each line it publishes says which question it belongs to. Typed turns of one
// console share a conversationId, so before this two questions asked back to back were one muddle on the
// feed — and the board could only show one of them.
conversationRouter.post('/turn', voiceTurnResponseDeadline(), (req: Request, res: Response) => runInTurnScope((req.body as Record<string, unknown> | undefined)?.turnId, () => handleConversationTurn(req, res)));

async function handleConversationTurn(req: Request, res: Response) {
  // Hoisted above the try so the outer catch can still see them: a turn that publishes
  // 'executing' (below) and then throws would otherwise leave the orb stuck executing,
  // because these were declared INSIDE the try and out of scope in the catch. The catch
  // publishes a terminal 'failed' event using this same orbConversationId — the one
  // registered for THIS turn's tenant, so the feed's claim-once ownership guard accepts it.
  let orbConversationId = '';
  let orbEngineId: string | null = null;
  // Per-phase wall-clock for this turn (turn-phase-timing.ts) — one `turn-timing` log line per turn.
  const turnTimer = startTurnTimer('POST /turn');
  // Operator activity: backed-off inbound watchers return to base cadence (never faster — see the helper).
  try { noteOperatorActivity(); } catch { /* cadence hint only */ }
  // Also hoisted, for the same reason: the catch's terminal 'failed' publish must pass the
  // REQUEST-BOUND tenant explicitly, never the (hijackable) fallback registration map — a
  // second tenant re-registering this conversationId between 'executing' and the throw must
  // not redirect tenant A's own failure event into tenant B's namespace.
  let tenantId = '';
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    // Bind the WHOLE turn — including the turn-feed registration/publication below — to
    // SERVER authority (audit A1), not a caller-supplied body.tenantId. Before this, an
    // authenticated caller could set body.tenantId to another existing tenant and this turn
    // would registerTurnConversation()/publishTurnEvent() under that victim tenant, delivering
    // attacker-controlled engine activity to the victim's tenant-wide SSE feed and claiming
    // conversation ownership there. requireBoundTenantIdFromRequest pins to the session's
    // defaultTenantId (guest → 'primary') and refuses any differing body/query/header tenant —
    // includeQuery matches the /feed read routes above, so a mismatched ?tenantId is rejected
    // rather than silently ignored.
    try {
      tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true, guestTenantId: 'primary' });
    } catch (tenantError) {
      if (sendTenantAccessDenied(res, tenantError)) return;
      throw tenantError;
    }
    // "The next turn" for a feature-watch ask the owner just heard (feature-watch-voice.ts): a clock only, decides nothing.
    noteTurnForAskReplies(tenantId);
    // Identity + tier come from the ROOT session, not the body. The body userId is only a
    // fallback LABEL used when no session is attached (public-SaaS guest); it is never tier
    // authority — see resolveTurnIdentity. A forged body userId cannot lift the tier.
    const identity = resolveTurnIdentity(req);
    const bodyUserLabel = typeof body.userId === 'string' && body.userId.trim() ? body.userId.trim() : 'guest-customer';
    const userId = identity.accountId ?? bodyUserLabel;
    const rawUserText = typeof body.userText === 'string' ? body.userText : '';
    const mode = body.mode === 'voice' ? 'voice' : 'text';
    // [WP5] (a) WHO is speaking or typing on THIS turn. The verifier (WP1) hashes the RAW text,
    // before transcript correction, because the desktop attestation is bound to exactly what it
    // posted. No verifier → a `none` principal, enforced from the environment (fail closed).
    const turnPrincipal = resolveTurnPrincipal({ req, tenantId, userId, mode, rawUserText });
    // [WP5] (b) Everything below runs inside that principal's context, so every legacy commit point
    // (currentTurnPrincipal() / mayCommitLegacy()) sees who is on the turn. HTTP turns ALWAYS set it.
    return await runWithTurnPrincipal(turnPrincipal, async () => {
    // DETERMINISTIC TRANSCRIPT CORRECTION (voice only) — repair a small, curated set of high-confidence
    // STT domain mishearings (e.g. "life feed" → "live feed") ONCE, here, before any route sees the
    // text, so a single homophone no longer misroutes the whole turn. Never fires when the utterance
    // carries a name/amount/address/recipient/destructive command: those pass raw so a mishearing
    // reaches the operator, never a silent rewrite. The raw transcript is preserved in the ledger below.
    const transcriptCorrection = correctVoiceTranscript(rawUserText, mode);
    const userText = transcriptCorrection.corrected;
    const priorConversationId = typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
    const liveTaskId = typeof body.liveTaskId === 'string' ? body.liveTaskId.trim() : '';
    if (liveTaskId && !getLiveTaskControl(tenantId, liveTaskId)) {
      const selectedRoute = inferWorkflowRoute(userText, '');
      const lane = selectedRoute === 'codegen' ? 'codegen' : selectedRoute === 'fabrication' ? 'fabrication' : ['showcase','create','world'].includes(selectedRoute) ? 'titan' : 'evidence';
      createLiveTaskControl({ tenantId, taskId:liveTaskId, objective:userText, lane });
    }
    // DETERMINISTIC EXACT ANSWER (arithmetic / clock / date / weekday) — a fixed-value question is
    // settled EXACTLY by a local tool, so the final answer must read verbatim and never be model-
    // rephrased. Observed live: the model corrupted "2 + 2 = 4" into pronunciation garbage ("Twee
    // pluss twee", "deux fait quatre") and occasionally dropped the value entirely. The full governed
    // pipeline still runs (guardrails, truth envelope, audit); only the ANSWER TEXT + confidence are
    // pinned to the computed value below. A read-only exact fact carries its own LOCAL-PROVEN evidence.
    // The legacy deterministic matcher (clock/date/simple arithmetic). The new calculator LANE in the service
    // supersedes it for arithmetic (e.g. it computes "-2^2" = -4 where this legacy one returns 4), so when the
    // turn was settled by a 'calculator-*' framework this legacy value is cleared below and must not override it.
    let deterministicExact = resolveDeterministicAnswer(userText);
    const connectivity = getConnectivityStatus(tenantId);
    const sourceProofIds = connectivity.gatewayProofId ? [connectivity.gatewayProofId] : [];
    const requestId = typeof body.requestId === 'string' ? body.requestId : undefined;
    const correlationId = typeof body.correlationId === 'string' ? body.correlationId : undefined;

    // Guardrail INPUT rails (defense-in-depth). ALLOW means only "continue to the
    // governed service" — never authority. The visible transcript is unchanged.
    const guardCtx = { requestId: requestId ?? `req_${Date.now()}`, correlationId: correlationId ?? `corr_${Date.now()}`, tenantId, policyVersion: undefined as string | undefined };
    // A CRM dock turn is judged on the operator's question only — the CRM facts block can never hold it.
    const inputRail = runOperatorInputRails(userText, guardCtx);
    const guardrailDecisions = [inputRail.decision];
    if (inputRail.decision.decision === 'BLOCK') {
      // A block is the case that MOST needs a durable, tamper-evident record. Persist it
      // (fail-open on the audit write so it never suppresses the block response itself).
      logBlockedTurn({ tenantId, userId, userText, transcriptCorrection, mode, connectivity, guardrailDecisions, flag: 'INPUT_GUARDRAIL_BLOCK' });
      return res.json({ ok: true, data: blockedTurnData(tenantId, userText, mode, guardrailDecisions, inputRail.decision.reasonCodes) });
    }
    // REQUIRE_REVIEW is fail-safe HELD: the input was flagged (encoded payload, context
    // flooding, or a "make it look like X happened" false-effect directive) but is not a hard
    // block. It must NOT auto-proceed to reasoning/action — previously it was recorded and
    // then ignored (the cosmetic gap). Hold the turn, non-acting, pending operator confirmation.
    if (inputRail.decision.decision === 'REQUIRE_REVIEW') {
      logBlockedTurn({ tenantId, userId, userText, transcriptCorrection, mode, connectivity, guardrailDecisions, flag: 'INPUT_GUARDRAIL_REVIEW' });
      return res.json({ ok: true, data: heldForReviewTurnData(tenantId, userText, mode, guardrailDecisions, inputRail.decision.reasonCodes) });
    }
    // Packaged NeMo semantic INPUT rail (SHADOW/advisory — bounded, never blocks).
    // Deterministic ENFORCING already decided; this only records a semantic opinion.
    // On the VOICE hot path we cap it hard (500ms) so the advisory rail can't add
    // seconds to the spoken turnaround — the ENFORCING rail above is the real gate,
    // and a slow/absent semantic opinion simply degrades (still recorded).
    if (semanticGuardrailAvailable()) {
      // 300ms hard cap in EVERY mode: this rail is SHADOW/advisory by default — the
      // deterministic ENFORCING rail above already decided — so its opinion is recorded
      // when the sidecar answers fast and truthfully marked DEGRADED when it doesn't. It is
      // never allowed to be the latency floor of a turn.
      const guardrailTimeoutMs = Number(process.env.SOLOMON_GUARDRAILS_TIMEOUT_MS) || 300;
      // Enforcement is opt-in (SOLOMON_GUARDRAILS_SEMANTIC_ENFORCE=1, default OFF). When on,
      // a confident semantic BLOCK takes the SAME fail-closed path as the deterministic input
      // rail. This is safe on a host without NeMo: an absent/slow/model-less sidecar can only
      // ever return DEGRADED (never BLOCK), so shouldEnforceSemanticBlock stays false and the
      // turn proceeds on the deterministic floor — enforcement can never brick a turn.
      const enforcing = semanticGuardrailEnforcing();
      try {
        turnTimer.mark('pre-input-guard');
        const semanticDecision = await checkSemantic('INPUT', inputRail.judgedText, guardCtx, { timeoutMs: guardrailTimeoutMs, enforcing });
        turnTimer.mark('semantic-input-guard');
        guardrailDecisions.push(semanticDecision);
        if (shouldEnforceSemanticBlock(semanticDecision, enforcing)) {
          logBlockedTurn({ tenantId, userId, userText, transcriptCorrection, mode, connectivity, guardrailDecisions, flag: 'SEMANTIC_GUARDRAIL_BLOCK' });
          return res.json({ ok: true, data: blockedTurnData(tenantId, userText, mode, guardrailDecisions, semanticDecision.reasonCodes) });
        }
      } catch { /* advisory */ }
    }

    // NO WINDOW (Sol Ghost, the Linux service, no console watching: displaySurfaceAttached false). Two kinds of words
    // have no console to settle them, so the server answers them here — before the control surface's agent can read
    // "open espn.com" as a command for Solomon's own browser, which nobody can see:
    //   • "explain why" / "read source 2" / "details" — from this conversation's last answer
    //     (headless-surface-commands.ts; the console's own grammar, so the same words work);
    //   • "open / go to / browse <site>" — the operator's Chrome opens the screened page (voice-device-lane.ts
    //     planOperatorChromeTurn), for the same local owner session the device lane serves. Opening only.
    // With a window attached neither runs: the console handles them and this turn is exactly what it was.
    if (!displaySurfaceAttached(tenantId)) {
      // A turn answered here is "any other turn" to a device proposal armed on the previous one: it drops, exactly as
      // the device lane would drop it, so a later bare "yes" can never fire a stale Mac click or WhatsApp send.
      const dropStaleDeviceProposal = () => { if (priorConversationId) { try { clearPendingDeviceAction(tenantId, priorConversationId); } catch { /* nothing armed */ } } };
      const headlessCommand = classifyHeadlessSurfaceCommand(userText);
      if (headlessCommand) {
        dropStaleDeviceProposal();
        const headlessConversationId = priorConversationId || generateId('conv');
        // Under enforcement, a principal that cannot authorize hears only what came from the public web.
        const privateAllowed = !(turnPrincipal.enforced && !canAuthorize(turnPrincipal));
        const surfaceTurn = await answerHeadlessSurfaceCommand({ tenantId, conversationId: priorConversationId || null, command: headlessCommand, mode, privateAllowed });
        registerTurnConversation(headlessConversationId, tenantId);
        publishTurnEvent(headlessConversationId, surfaceTurn.ownerRequired ? 'failed' : 'answered', surfaceTurn.spoken, {
          engine: 'headless-surface', tenantId,
          meta: { headlessCommand: surfaceTurn.command, answered: surfaceTurn.answered, liveWebBrowse: surfaceTurn.liveWebBrowse ?? null },
        });
        turnTimer.finish({ route: 'headless-surface' });
        return res.json({ ok: true, data: {
          ...headlessSurfaceTurnData(headlessConversationId, surfaceTurn, mode, guardrailDecisions),
          ...(transcriptCorrection.changed || transcriptCorrection.guarded ? { transcriptCorrection } : {}),
        } });
      }
      const chromeOrigin = req.get('origin');
      const chromeAuthorized = getRequestAuthenticatedSession(req)?.account.role === 'ROOT'
        && (!chromeOrigin || ['http://127.0.0.1:3001', 'http://localhost:3001'].includes(chromeOrigin))
        && mayCommitLegacy(turnPrincipal);
      const chromeConversationId = priorConversationId || generateId('conv');
      // Sol Ghost: "click X in Chrome" arms ONE governed click on this conversation (the next plain yes fires it once).
      const chromeTurn = chromeAuthorized ? await planOperatorChromeTurn({ tenantId, userText, conversationId: chromeConversationId }) : null;
      if (chromeTurn) {
        if (!chromeTurn.confirmationRequired) dropStaleDeviceProposal();
        registerTurnConversation(chromeConversationId, tenantId);
        publishTurnEvent(chromeConversationId, chromeTurn.confirmationRequired ? 'proposed' : chromeTurn.disposition === 'CHROME_OPEN_REFUSED' ? 'failed' : 'answered', chromeTurn.spoken, {
          engine: chromeTurn.route, tenantId,
          meta: { deviceLane: true, disposition: chromeTurn.disposition, liveWebBrowse: chromeTurn.liveWebBrowse ?? null, executionObserved: false },
        });
        turnTimer.finish({ route: 'operator-chrome' });
        return res.json({ ok: true, data: {
          ...deviceLaneTurnData(chromeConversationId, chromeTurn, mode, guardrailDecisions),
          ...(transcriptCorrection.changed || transcriptCorrection.guarded ? { transcriptCorrection } : {}),
        } });
      }
    }

    // [WP5] (c) THE CONTROL SURFACE SEES THE TURN FIRST. Before any legacy lane can read the words
    // (slot answers, production resume, delegation choices, the governed service's own yes-resolvers)
    // the interceptor decides: stand-down/arm, a reply to a pending broker proposal (or an
    // unverified "yes" that must not reach ANY legacy resolver), or an imperative the agent claims.
    // No interceptor registered → nothing changes. An interceptor that throws never falls through
    // to a legacy commit point: the turn answers that nothing ran.
    const controlInterceptor = getControlService<ControlTurnInterceptor>(CS_KEYS.interceptor);
    if (controlInterceptor) {
      let control: ControlTurnResultWithMeta | null = null;
      try {
        control = await controlInterceptor.intercept({
          tenantId, userId, conversationId: priorConversationId || null, utterance: userText, mode,
          principal: turnPrincipal, regexRoute: inferWorkflowRoute(userText, 'UNKNOWN'),
        }) as ControlTurnResultWithMeta | null;
      } catch {
        control = { handled: true, kind: 'agent', spoken: CONTROL_FAILURE_LINE, executed: false, verified: false, status: 'FAILED', proposal: null, runId: null };
      }
      if (control?.handled) {
        const controlConversationId = priorConversationId || generateId('conv');
        registerTurnConversation(controlConversationId, tenantId);
        const controlPhase = control.status === 'AWAITING_CONFIRMATION' ? 'proposed'
          : control.executed ? 'executed'
            : control.kind === 'owner_required' || control.status === 'FAILED' ? 'failed' : 'answered';
        publishTurnEvent(controlConversationId, controlPhase, control.spoken, {
          engine: 'control', tenantId,
          meta: { kind: control.kind, status: control.status, executed: control.executed, verified: control.verified, proposalId: control.proposal?.proposalId ?? null, runId: control.runId ?? null },
        });
        turnTimer.finish({ route: 'control' });
        return res.json({ ok: true, data: {
          ...buildControlTurnData({ conversationId: controlConversationId, result: control, mode, transcript: userText, guardrailDecisions }),
          ...(transcriptCorrection.changed || transcriptCorrection.guarded ? { transcriptCorrection } : {}),
        } });
      }
    }
    // [WP5] Legacy commit points below (slot answers, production resume, delegation choices) run only
    // for a principal that may commit. mayCommitLegacy() keeps legacy semantics when enforcement is
    // off; the desktop runtime always enforces.
    const legacyCommitAllowed = mayCommitLegacy(turnPrincipal);
    const ownerRequiredLegacyTurn = (line: string, reason: string) => {
      appendTurnDecisionLedger({ tenantId, userId, event: 'owner_required', principal: turnPrincipal, utterance: userText, conversationId: priorConversationId || null, status: 'OWNER_REQUIRED', reason });
      const refusalConversationId = priorConversationId || generateId('conv');
      registerTurnConversation(refusalConversationId, tenantId);
      publishTurnEvent(refusalConversationId, 'failed', line, { engine: 'control', tenantId, meta: { kind: 'owner_required', reason } });
      turnTimer.finish({ route: 'control' });
      return res.json({ ok: true, data: buildControlTurnData({
        conversationId: refusalConversationId,
        result: { handled: true, kind: 'owner_required', spoken: line, executed: false, verified: false, status: 'NEEDS_OWNER', proposal: null, runId: null },
        mode, transcript: userText, guardrailDecisions,
      }) });
    };
    // [/WP5]

    // RESUME A PROPOSED PRODUCTION (closes the propose→confirm→produce loop).
    // The previous turn on this conversation proposed a create/render/codegen/fabrication
    // build ("Say go ahead and I will produce it") and armed a pending-production token.
    // If THIS turn is a plain affirmation ("go ahead"), execute that stored production for
    // real — instead of re-classifying "go ahead" as a fresh, context-free question, which
    // was the open-loop bug (propose then forget, so nothing was ever produced). Only the
    // ORIGINAL transcript is re-dispatched (never the bare affirmation), through the same
    // planRoute → execute() → persistExecution path a first-turn explicit command would, so
    // the route's own action policy still governs the concrete operation.
    //
    // resumePendingProduction ATOMICALLY claims the token before this attempt runs and
    // decides its fate from the outcome: a durable receipt (executed === true) deletes it;
    // a non-READY plan or a declined/thrown execution restores a BOUNDED retryable token
    // under its original correlation id and TTL ceiling (never silently discarded); once
    // attempts are exhausted it retains a terminal failure record instead of a runnable one.
    // A reply to a question Solomon just asked belongs to the stored task. Resolve it
    // before connector, helper, semantic, or general-answer routing can reinterpret the
    // isolated sentence as a new request. This is also the shortest path on small hosts:
    // record the exact human answer, ask the next missing question, or run the now-complete
    // local production without loading an unrelated model.
    // STAFF COMMS (staff-comms.ts): the owner's answer to a CRM-proposed "tell Erica to handle this" read-back. Only a
    // principal that canAuthorize (owner voice / operator typed) may confirm or edit it; the dock's own turns are
    // local_process and get "only the owner can approve", never a send. Runs before the device lane so "yes" binds here.
    if (peekStaffProposal(tenantId)) {
      const staff = await answerStaffSend({ tenantId, text: userText, principal: turnPrincipal });
      if (staff.kind !== 'not_an_answer') {
        const staffConversationId = priorConversationId || generateId('conv');
        const staffTurn: VoiceDeviceTurn = {
          route: 'staff-comms', spoken: staff.spoken, confirmationRequired: staff.kind === 'edited' || staff.kind === 'owner_required',
          executed: staff.kind === 'executed' || staff.kind === 'partial',
          disposition: staff.kind === 'edited' || staff.kind === 'owner_required' ? 'DEVICE_ACTION_PROPOSED' : staff.kind === 'cancelled' ? 'DEVICE_ACTION_CANCELLED' : staff.kind === 'failed' ? 'DEVICE_ACTION_FAILED' : 'DEVICE_ACTION_EXECUTED',
          output: { staffComms: staff.kind, proposalId: staff.proposal?.id ?? null, receipts: staff.receipts },
        };
        registerTurnConversation(staffConversationId, tenantId);
        publishTurnEvent(staffConversationId, staffTurn.confirmationRequired ? 'proposed' : staff.kind === 'failed' ? 'failed' : 'executed', staff.spoken,
          { engine: 'staff-comms', tenantId, meta: { deviceLane: true, disposition: staffTurn.disposition, awaitingOperatorChoice: staffTurn.confirmationRequired, executionObserved: staffTurn.executed } });
        return res.json({ ok: true, data: deviceLaneTurnData(staffConversationId, staffTurn, mode, guardrailDecisions) });
      }
    }
    // VOICE DEVICE LANE (ghost-os Mac control + WhatsApp). Runs BEFORE slot/production resume so the
    // operator's yes/no to a device proposal made on the previous turn is never read as some other
    // task's answer. A new device intent only PROPOSES (narrated, armed, nothing touches the device);
    // the next turn's plain yes executes it once through the same governed actuators the ROOT-only
    // HTTP routes use. Local-owner (ROOT) only: a non-owner turn can neither arm nor fire a device write.
    {
      const deviceOrigin = req.get('origin');
      const deviceAuthorized = getRequestAuthenticatedSession(req)?.account.role === 'ROOT'
        && (!deviceOrigin || ['http://127.0.0.1:3001', 'http://localhost:3001'].includes(deviceOrigin));
      let deviceTurn: VoiceDeviceTurn | null = null;
      const deviceConversationId = priorConversationId || generateId('conv');
      if (!deviceAuthorized) {
        if (isVoiceDeviceIntent(userText)) {
          deviceTurn = { route: 'mac-control', spoken: 'Device control is only available in your local owner session, so I did not touch anything.', confirmationRequired: false, executed: false, disposition: 'DEVICE_LANE_DISABLED', output: { reason: 'LOCAL_ROOT_REQUIRED' } };
        }
      } else if (!legacyCommitAllowed) {
        // [WP5] A device proposal arms a write the next plain "yes" fires, and that yes IS the write: only a
        // principal that may commit reaches this lane. (A bare "yes" from anyone else falls to the
        // production-resume gate below, which answers owner-required too.)
        if (isVoiceDeviceIntent(userText)) return ownerRequiredLegacyTurn(ownerRequiredLine(mode, 'action'), 'device_lane_needs_owner');
      } else {
        if (priorConversationId) deviceTurn = await resolvePendingDeviceTurn({ tenantId, userId, conversationId: priorConversationId, userText });
        if (!deviceTurn) deviceTurn = await planVoiceDeviceTurn({ tenantId, userId, conversationId: deviceConversationId, userText });
      }
      if (deviceTurn) {
        registerTurnConversation(deviceConversationId, tenantId);
        publishTurnEvent(
          deviceConversationId,
          deviceTurn.confirmationRequired ? 'proposed' : deviceTurn.executed ? 'executed' : deviceTurn.disposition === 'DEVICE_ACTION_FAILED' ? 'failed' : 'executed',
          deviceTurn.spoken,
          { engine: deviceTurn.route, tenantId, meta: { deviceLane: true, disposition: deviceTurn.disposition, awaitingOperatorChoice: deviceTurn.confirmationRequired, executionObserved: deviceTurn.executed } },
        );
        return res.json({ ok: true, data: {
          ...deviceLaneTurnData(deviceConversationId, deviceTurn, mode, guardrailDecisions),
          ...(transcriptCorrection.changed || transcriptCorrection.guarded ? { transcriptCorrection } : {}),
        } });
      }
    }

    const explicitNewTask=isExplicitActivationCommand(userText) && userText.trim().split(/\s+/).length>6;
    if(priorConversationId && explicitNewTask) discardPendingSlotRequest(priorConversationId);
    // A question asked ALONGSIDE a finished build never swallows the operator's next command or question.
    if (priorConversationId) releaseAlongsideSlotIfNotAnAnswer(priorConversationId, userText);
    // [WP5] A slot answer completes (and may run) a stored task: only a principal that may commit.
    const slotAnswer = priorConversationId && !explicitNewTask && legacyCommitAllowed ? consumeSlotAnswer(priorConversationId, userText) : null;
    if (slotAnswer) {
      const helper: PreservedDelegationHelper = {
        requested: false,
        attempted: false,
        advisoryUsed: false,
        status: 'NOT_REQUESTED',
        receiptId: null,
      };
      try {
        const plan = await planRoute(slotAnswer.route, {
          tenantId,
          userId,
          conversationId: priorConversationId,
          liveTaskId: liveTaskId || undefined,
          transcript: slotAnswer.transcript,
          answeredSlotId: slotAnswer.slotId,
          answeredSlotValue: slotAnswer.answer,
        });
        if (plan.kind === 'NEEDS') {
          rememberSlotRequest(priorConversationId, {
            route: slotAnswer.route,
            transcript: slotAnswer.transcript,
            slotId: plan.slotId,
          });
          publishTurnEvent(priorConversationId, 'asked', plan.question, {
            engine: slotAnswer.route,
            tenantId,
            meta: { slotId: plan.slotId, taskContinuity: 'PRESERVED', answeredSlotId: slotAnswer.slotId },
          });
          return res.json({
            ok: true,
            data: preservedTaskNeedsInputTurnData(priorConversationId, {
              kind: 'NEEDS',
              route: slotAnswer.route,
              originalTask: slotAnswer.transcript,
              slotId: plan.slotId,
              question: plan.question,
              helper,
            }, mode, guardrailDecisions),
          });
        }
        if (plan.kind === 'READY') {
          publishTurnEvent(priorConversationId, 'executing', `Running ${slotAnswer.route}`, {
            engine: slotAnswer.route,
            tenantId,
            meta: { activation: 'completed-human-direction' },
          });
          const exec = await plan.execute();
          publishTurnEvent(priorConversationId, exec.executed ? 'executed' : 'failed', exec.spoken, {
            engine: slotAnswer.route,
            tenantId,
            meta: { artifactId: exec.artifactId ?? null, activation: 'completed-human-direction' },
          });
          // BUILD FIRST, ASK AS YOU GO: the re-run used this answer; if more is still open, the next
          // question rides the result and is armed as the pending slot for the operator's next reply.
          armBuildFollowUp(priorConversationId, slotAnswer.route, slotAnswer.transcript, exec, tenantId);
          return res.json({ ok: true, data: producedTurnData(priorConversationId, slotAnswer.route, exec, mode, guardrailDecisions) });
        }
        if (plan.kind === 'ANSWER') {
          const answer: RouteExecution = { spoken: plan.spoken, executed: false };
          return res.json({ ok: true, data: producedTurnData(priorConversationId, slotAnswer.route, answer, mode, guardrailDecisions) });
        }
        // Keep the same question retryable if the route cannot yet consume the answer.
        rememberSlotRequest(priorConversationId, {
          route: slotAnswer.route,
          transcript: slotAnswer.transcript,
          slotId: slotAnswer.slotId,
        });
        const failed: RouteExecution = { spoken: 'I could not apply that answer to the pending task yet. The task is still intact; please answer that question again.', executed: false };
        return res.json({ ok: true, data: producedTurnData(priorConversationId, slotAnswer.route, failed, mode, guardrailDecisions) });
      } catch (error) {
        rememberSlotRequest(priorConversationId, {
          route: slotAnswer.route,
          transcript: slotAnswer.transcript,
          slotId: slotAnswer.slotId,
        });
        const failed: RouteExecution = {
          spoken: `I could not apply that answer yet: ${error instanceof Error ? error.message : 'unknown error'}. The original task is still intact.`,
          executed: false,
        };
        publishTurnEvent(priorConversationId, 'failed', failed.spoken, { engine: slotAnswer.route, tenantId });
        return res.json({ ok: true, data: producedTurnData(priorConversationId, slotAnswer.route, failed, mode, guardrailDecisions) });
      }
    }

    // [WP5] (d) The resume is a COMMIT of a stored production: it runs only if mayCommitLegacy().
    if (priorConversationId && isAffirmation(userText) && !legacyCommitAllowed) {
      return ownerRequiredLegacyTurn(ownerRequiredLine(mode, 'reply'), 'production_resume_needs_owner');
    }
    if (priorConversationId && isAffirmation(userText)) {
      const resumeResult = await resumePendingProduction<{ route: GovernedWorkflowRoute; exec: RouteExecution }>(
        tenantId,
        priorConversationId,
        async (pending) => {
          const resumeCtx: RouteDispatchContext = {
            tenantId,
            userId,
            conversationId: priorConversationId,
            transcript: pending.transcript,
          };
          // COMMS→BUILD BRIDGE: a confirmed website/CRM/app build (codegen) is QUEUED into
          // the durable background lane that yields to voice/MCP, instead of running inline
          // and blocking this turn / thrashing the box (the /turn itself holds the interactive
          // lane, so an inline build would contend with it). Same engine underneath
          // (runGovernedCodeGeneration); the artifact lands on the durable production inbox.
          // Other build routes (create/render/fabrication) keep their existing inline path —
          // their production-queue executors differ, so re-routing them could change output.
          if (pending.route === 'codegen') {
            const { jobId } = enqueueBackgroundProductionJob(tenantId, pending.transcript);
            const queued: RouteExecution = {
              spoken: `Queued that build in the background — it yields to your voice and controls and runs as long as it needs; I'll surface it when it lands.`,
              executed: false,
              output: { queued: true, jobId, pollPath: `/api/productions/${jobId}?tenantId=${encodeURIComponent(tenantId)}` },
            };
            return { outcome: 'SUCCESS', result: { route: pending.route, exec: queued }, receiptId: jobId };
          }
          const resumedPlan = await planRoute(pending.route, resumeCtx);
          if (resumedPlan.kind !== 'READY') return { outcome: 'NOT_READY' };
          // planRoute already wrapped execute() with persistExecution, so a genuine
          // execution (executed === true) is written to the artifact substrate here.
          const exec = await resumedPlan.execute();
          if (!exec.executed) return { outcome: 'RETRYABLE_FAILURE', reason: 'engine declined execution' };
          armBuildFollowUp(priorConversationId, pending.route, pending.transcript, exec, tenantId);
          return { outcome: 'SUCCESS', result: { route: pending.route, exec }, receiptId: exec.artifactId ?? undefined };
        },
      );
      if (resumeResult.status === 'EXECUTED') {
        return res.json({
          ok: true,
          data: producedTurnData(priorConversationId, resumeResult.result.route, resumeResult.result.exec, mode, guardrailDecisions),
        });
      }
      if (resumeResult.status === 'RECOVERY_REQUIRED') {
        return res.json({ ok: true, data: producedTurnData(priorConversationId, resumeResult.route, {
          spoken: 'That task was claimed by another runtime session. I kept the request, but its result needs to be checked before retrying so I do not execute it twice.',
          executed: false,
          output: { recoveryRequired: true, correlationId: resumeResult.correlationId },
        }, mode, guardrailDecisions) });
      }
      // NOT_ARMED (nothing pending / stale / already being resumed elsewhere),
      // RETRY_SCHEDULED (a transient failure restored a bounded retryable token — the NEXT
      // "go ahead" tries again), and FAILED_TERMINAL (attempts exhausted; a terminal audit
      // record remains, never a runnable token) all fall through to normal handling below
      // rather than pretending this turn's resume succeeded.
    }

    // FACET FOLLOW-UP to a parked broad-news pull: a bare "politics, finance, public opinion" reply does
    // NOT match parseOsirisResearch (no OSIRIS keyword), so it must be caught BEFORE that gate. Synthesize
    // the per-facet briefing from the CACHED pull — instant, no new network, evidence box re-populated.
    if (priorConversationId) {
      const parked = getPendingOsirisBriefing(tenantId, priorConversationId);
      const followUpFacets = parked ? parseRequestedFacets(userText) : [];
      if (parked && followUpFacets.length) {
        const originF = req.get('origin');
        if (getRequestAuthenticatedSession(req)?.account.role !== 'ROOT' || (originF && !['http://127.0.0.1:3001','http://localhost:3001'].includes(originF))) return res.status(403).json({ok:false,error:'LOCAL_ROOT_REQUIRED'});
        clearPendingOsirisBriefing(tenantId, priorConversationId);
        publishAutomaticTaskSelection(tenantId,priorConversationId,userText,'research');
        publishTurnEvent(priorConversationId,'executed','OSIRIS briefing synthesized from the pulled sources',{engine:'research',tenantId});
        const briefing = buildFacetBriefing({ observations: parked.result.observations, contextSources: parked.contextSources, facets: followUpFacets, confidence: parked.result.confidence, sourceCount: parked.sourceCount });
        return res.json({ok:true,data:{
          ...osirisBriefingTurnData(priorConversationId, parked.result as unknown as Parameters<typeof connectorReadTurnData>[1], mode, guardrailDecisions, { spoken: briefing.spoken, confidencePercent: briefing.confidencePercent, intent:'OSIRIS_BRIEFING' }),
          ...(transcriptCorrection.changed||transcriptCorrection.guarded?{transcriptCorrection}:{}),
          contextSources: parked.contextSources,
          ...(parked.worldContext?{worldContext:parked.worldContext}:{}),
          facetBriefing: briefing.perFacet,
        }});
      }
    }

    const osirisResearch = parseOsirisResearch(userText);
    if (osirisResearch) {
      const origin = req.get('origin');
      if (getRequestAuthenticatedSession(req)?.account.role !== 'ROOT' || (origin && !['http://127.0.0.1:3001','http://localhost:3001'].includes(origin))) return res.status(403).json({ok:false,error:'LOCAL_ROOT_REQUIRED'});
      const id = priorConversationId || generateId('conv');
      registerTurnConversation(id,tenantId);
      publishAutomaticTaskSelection(tenantId,id,userText,'research');
      publishTurnEvent(id,'executing','OSIRIS read-only sources engaged',{engine:'research',tenantId});
      const runOsiris = () => readOsirisLiveIntelligence(tenantId, osirisResearch, undefined, (update) => {
        const phase = update.phase === 'failed' ? 'failed' : 'executing';
        const detail = update.phase === 'requested'
          ? `OSIRIS ${update.operation} feed requested for this order`
          : update.phase === 'observed' ? `OSIRIS ${update.operation} observation attached to the evidence surface`
            : `OSIRIS ${update.operation} unavailable: ${update.failure ?? 'unknown failure'}`;
        publishTurnEvent(id, phase, detail, { engine:'research', tenantId, meta:{ osiris:update } });
      });
      let result;
      const osirisStartedAt = Date.now();
      try { result = await runOsiris(); }
      catch (error) { result={ok:false,summary:`OSIRIS read failed: ${error instanceof Error ? error.message : 'unavailable'}`,failures:['read failed']}; }
      // A TRANSIENT upstream stall (timeout/abort/unreachable) is not "no data" — give the whole read
      // one more route before the turn degrades to an empty answer. A genuine no-match is NOT retried.
      if (!result.ok) {
        const fails = (result as {failures?:string[]}).failures ?? [];
        const transient = fails.length > 0 && !fails.some(f => /NO_CAMERAS_FOUND/i.test(String(f))) && fails.some(f => /ABORT|TIMEOUT|SOCKET|ECONN|EAI_AGAIN|unavailable|read failed/i.test(String(f)));
        // Retry only while a second bounded read still fits the voice turn's budget; after a full-deadline
        // stall a retry would double it past 45s and the operator would get silence instead of this answer.
        if (transient && Date.now() - osirisStartedAt < 12_000) {
          publishTurnEvent(id,'executing','OSIRIS source stalled — taking another route',{engine:'research',tenantId});
          try { const retry = await runOsiris(); if (retry.ok || (retry.failures?.length ?? 99) < fails.length) result = retry; } catch { /* keep first result */ }
        }
      }
      publishTurnEvent(id,result.ok?'executed':'failed',result.ok?'OSIRIS observations received':'OSIRIS read incomplete',{engine:'research',tenantId});
      // CONTEXT-AWARE HELPERS: from the command's intent, name the OTHER open-data sources relevant to
      // this goal (Solomon picks the layers, not the operator) — and the geo-anchored world context the
      // engines consume. Additive: the client shows them; absence changes nothing.
      // Only surface context helpers on a CONFIDENT match — the selector's generic fallback
      // (data-gov/gdelt for an unmatched intent) must never be shown as if Solomon "found sources".
      const selected = selectSourcesForIntent(userText);
      const isGenericFallback = selected.length <= 2 && selected.every((s) => ['data-gov','gdelt'].includes(s.id));
      const contextSources = isGenericFallback ? [] : selected.map((s) => ({ id:s.id, name:s.name, category:s.category, auth:s.auth }));
      const worldContext = result.ok ? buildOsirisWorldContext(result as Parameters<typeof buildOsirisWorldContext>[0]) : null;

      // BROAD NEWS ASK with no facet named ("what happened in the news this week"): don't dump a bare
      // count. Acknowledge the sources on the dashboard and CLARIFY the kind, PARKING the pull so the
      // facet reply answers instantly from cache. Terse (no synthesis) => speech lands right after the
      // sources do, killing the disjoint lag.
      const firstFacets = parseRequestedFacets(userText);
      if (result.ok && isBroadNewsBriefingRequest(userText) && firstFacets.length === 0) {
        const sourceCount = (result as { evidenceViews?: unknown[] }).evidenceViews?.length ?? 0;
        armPendingOsirisBriefing(tenantId, id, { result: result as unknown as ParkedOsirisResult, contextSources, worldContext, sourceCount });
        const spoken = buildClarifyPrompt(sourceCount);
        return res.json({ok:true,data:{
          ...osirisBriefingTurnData(id, result as Parameters<typeof connectorReadTurnData>[1], mode, guardrailDecisions, { spoken, confidencePercent: null, intent:'OSIRIS_CLARIFY' }),
          ...(transcriptCorrection.changed||transcriptCorrection.guarded?{transcriptCorrection}:{}),
          contextSources,...(worldContext?{worldContext}:{}),
        }});
      }

      // FACETS NAMED IN THE FIRST MESSAGE ("finance news this week"): synthesize the per-facet briefing now.
      if (result.ok && firstFacets.length > 0) {
        const sourceCount = (result as { evidenceViews?: unknown[] }).evidenceViews?.length ?? 0;
        const briefing = buildFacetBriefing({ observations: (result as { observations?: Parameters<typeof buildFacetBriefing>[0]['observations'] }).observations ?? [], contextSources, facets: firstFacets, confidence: (result as { confidence?: number }).confidence ?? 0, sourceCount });
        return res.json({ok:true,data:{
          ...osirisBriefingTurnData(id, result as Parameters<typeof connectorReadTurnData>[1], mode, guardrailDecisions, { spoken: briefing.spoken, confidencePercent: briefing.confidencePercent, intent:'OSIRIS_BRIEFING' }),
          ...(transcriptCorrection.changed||transcriptCorrection.guarded?{transcriptCorrection}:{}),
          contextSources,...(worldContext?{worldContext}:{}), facetBriefing: briefing.perFacet,
        }});
      }

      return res.json({ok:true,data:{...connectorReadTurnData(id,result,mode,guardrailDecisions),...(transcriptCorrection.changed||transcriptCorrection.guarded?{transcriptCorrection}:{}),contextSources,...(worldContext?{worldContext}:{})}});
    }

    const connectorWorkflow = parseConnectorWorkflow(userText);
    const githubRead = parseGithubRead(userText);
    // [WP5] Connector and GitHub reads open the owner's private accounts: not for an unverified voice.
    if ((connectorWorkflow || githubRead) && unverifiedVoicePolicyApplies(turnPrincipal, mode)) {
      return ownerRequiredLegacyTurn(ownerRequiredLine(mode, 'action'), 'private_connector_read_needs_owner');
    }
    if (connectorWorkflow || githubRead) {
      const origin = req.get('origin');
      if (getRequestAuthenticatedSession(req)?.account.role !== 'ROOT' || (origin && !['http://127.0.0.1:3001','http://localhost:3001'].includes(origin))) return res.status(403).json({ok:false,error:'LOCAL_ROOT_REQUIRED'});
      const id = priorConversationId || generateId('conv');
      registerTurnConversation(id,tenantId);
      publishAutomaticTaskSelection(tenantId,id,userText,'connector');
      publishTurnEvent(id,'executing','Connector reads engaged',{engine:'research',tenantId});
      let result;
      const progressTimer = setInterval(()=>publishTurnEvent(id,'executing','Waiting for bounded connector steps',{engine:'research',tenantId}),20000);
      try { result = connectorWorkflow ? await runConnectorWorkflow(tenantId,userId,connectorWorkflow) : await readGithubWorkspace(tenantId,githubRead!); }
      catch (error) { result={ok:false,summary:`Connector read failed: ${error instanceof Error ? error.message : 'unavailable'}`}; }
      finally { clearInterval(progressTimer); }
      publishTurnEvent(id,result.ok?'executed':'failed',result.ok?'Read results received':'Read failed',{engine:'research',tenantId});
      return res.json({ok:true,data:{...connectorReadTurnData(id,result,mode,guardrailDecisions),...(transcriptCorrection.changed||transcriptCorrection.guarded?{transcriptCorrection}:{})}});
    }

    const explicitHelper = composeExplicitHelperRequest(userText);
    // [WP5] Running an external helper brain is an action on the owner's behalf.
    if (explicitHelper && !legacyCommitAllowed) {
      return ownerRequiredLegacyTurn(ownerRequiredLine(mode, 'action'), 'external_helper_needs_owner');
    }
    if (explicitHelper) {
      if (getRequestAuthenticatedSession(req)?.account.role !== 'ROOT') return res.status(403).json({ok:false,error:'ROOT_REQUIRED'});
      const helperConversationId = priorConversationId || generateId('conv');
      registerTurnConversation(helperConversationId, tenantId);
      publishTurnEvent(helperConversationId, 'executing', 'Requested helper engaged', {engine:'research', tenantId});
      const run = await executeDelegationRequest({tenantId, brain:explicitHelper.brain, plan:explicitHelper.plan,cloudPolicy:explicitHelper.cloudPolicy});
      publishTurnEvent(helperConversationId, run.result.output || localWorkHasCompleteOutput(run.localWork) ? 'executed' : 'failed', run.result.status, {engine:'research', tenantId});
      return res.json({ok:true,data:delegationResultTurnData(helperConversationId,run,mode,guardrailDecisions)});
    }

    // ── THE DELEGATION LANE MUST REPORT WHAT IT DID ─────────────────────────────
    //
    // This lane runs a real production OUTSIDE runGovernedTurn: it intercepts the request,
    // proposes the secondary brain, and on a decline/confirm builds the thing itself and
    // returns. That is deliberate. What was not deliberate is that it published almost no
    // turn events, so the operator's dashboard went dark for exactly the requests that do
    // the most work. Measured on one conversation against one subscriber (2026-09-22):
    //
    //   question turn ("what is the square root of 995")  -> 14 feed events
    //   build offer turn                                   ->  0
    //   build execute turn (really built 22 files)         ->  0
    //
    // A build is the case where the operator most needs to see the engines working, and it
    // was the one case that showed nothing at all. Every exit from this lane now says what
    // happened, and a completed production also runs the engine concert so the OTHER boxes
    // carry their real result rather than a stale routing prior.
    const publishProduction = async (
      conversationId: string,
      route: string,
      phase: 'executing' | 'executed' | 'failed' | 'proposed' | 'asked',
      detail: string,
      meta: Record<string, unknown> = {},
    ): Promise<void> => {
      publishTurnEvent(conversationId, phase, detail, { engine: route, tenantId, meta: { ...meta, delegationLane: true } });
    };

    // Run the rest of the concert for a production this lane completed. Supplementary and
    // best-effort: the build has already happened and been returned to the operator, so a
    // concert failure must never change that outcome — runEngineConcertForTurn reports its
    // own failure as a publication rather than throwing.
    const publishConcertForProduction = async (conversationId: string, primaryRoute: string, transcript: string): Promise<void> => {
      for (const publication of await runEngineConcertForTurn({
        ctx: { tenantId, userId, conversationId, transcript },
        primaryRoute,
        awaitingAnswer: false,
      })) {
        publishTurnEvent(conversationId, publication.phase, publication.message, {
          engine: publication.engine,
          tenantId,
          meta: { ...publication.meta, delegationLane: true },
        });
      }
    };

    // USER-GATED DELEGATION (operator's rule: Solomon NEVER routes to a secondary brain on its own).
    // A prior turn may have PROPOSED routing this task to Claude/ChatGPT and armed a pending delegation.
    // If THIS turn confirms, run it under full governance (playbook-driven → verified → grounded) and
    // return the governed result; if it declines, drop it and let Solomon try locally below.
    if (priorConversationId) {
      const pendingDel = getPendingDelegation(tenantId, priorConversationId);
      // [WP5] A delegation choice runs (or re-briefs) a stored production: owner only. Anything else
      // from a principal that may not commit leaves the stored brief untouched.
      if (pendingDel && !legacyCommitAllowed && (isDelegationDecline(userText) || isDelegationConfirmation(userText))) {
        return ownerRequiredLegacyTurn(ownerRequiredLine(mode, 'reply'), 'delegation_choice_needs_owner');
      }
      if (pendingDel && legacyCommitAllowed) {
        const declined = isDelegationDecline(userText);
        const confirmed = isDelegationConfirmation(userText);
        const originalGoal = pendingDel.request.plan.goal.trim();
        const preservedRoute = localRouteForDelegatedProduction(pendingDel.request);
        if ((declined || confirmed) && preservedRoute) {
          // The reply is a CHOICE attached to the stored build brief. It never becomes a
          // fresh query. Both choices converge on Solomon's authoritative local producer;
          // confirmation can add inert helper advice, but helper failure cannot consume the job.
          clearPendingDelegation(tenantId, priorConversationId);
          // The box should light while the work happens, not only after it lands.
          await publishProduction(priorConversationId, preservedRoute, 'executing',
            confirmed ? `Building locally with helper advice: ${originalGoal.slice(0, 120)}` : `Building locally: ${originalGoal.slice(0, 120)}`,
            { taskContinuity: 'PRESERVED', helperConsulted: confirmed });
          const continuation = await continueDelegatedProduction({
            tenantId,
            userId,
            conversationId: priorConversationId,
            request: pendingDel.request,
            confirmed,
          });
          if (continuation.kind === 'NEEDS') {
            publishTurnEvent(priorConversationId, 'asked', continuation.question, {
              engine: continuation.route,
              tenantId,
              meta: { slotId: continuation.slotId, taskContinuity: 'PRESERVED' },
            });
            return res.json({
              ok: true,
              data: preservedTaskNeedsInputTurnData(
                priorConversationId,
                continuation,
                mode,
                guardrailDecisions,
              ),
            });
          }
          if (continuation.kind === 'EXECUTED') {
            if (!continuation.exec.executed) {
              armPendingProduction(tenantId, priorConversationId, {
                route: continuation.route,
                transcript: continuation.originalTask,
              });
            }
            await publishProduction(
              priorConversationId, continuation.route,
              continuation.exec.executed ? 'executed' : 'failed',
              continuation.exec.spoken,
              {
                artifactId: continuation.exec.artifactId ?? null,
                // The dashboard's truth invariant: only real produced output may read PRODUCED.
                executionObserved: continuation.exec.executed === true,
                taskContinuity: 'PRESERVED',
              },
            );
            if (continuation.exec.executed) {
              await publishConcertForProduction(priorConversationId, continuation.route, continuation.originalTask);
            }
            return res.json({
              ok: true,
              data: producedTurnData(
                priorConversationId,
                continuation.route,
                continuation.exec,
                mode,
                guardrailDecisions,
              ),
            });
          }
          if (continuation.kind === 'FAILED') {
            await publishProduction(priorConversationId, continuation.route, 'failed',
              `This local attempt is incomplete: ${continuation.error} The original task is intact.`,
              { executionObserved: false, taskContinuity: 'PRESERVED', retryArmed: true });
            armPendingProduction(tenantId, priorConversationId, {
              route: continuation.route,
              transcript: continuation.originalTask,
            });
            const failed: RouteExecution = {
              spoken: `The original task is still intact, but this local attempt is incomplete: ${continuation.error} Say “go ahead” to retry the same brief.`,
              executed: false,
              output: {
                originalTask: continuation.originalTask,
                taskContinuity: 'PRESERVED',
                retryArmed: true,
                helper: continuation.helper,
              },
            };
            return res.json({ ok: true, data: producedTurnData(priorConversationId, continuation.route, failed, mode, guardrailDecisions) });
          }
        } else if (declined) {
          clearPendingDelegation(tenantId, priorConversationId);
          // Non-production delegation kinds keep their existing local handling.
        } else if (confirmed) {
          clearPendingDelegation(tenantId, priorConversationId);
          try {
            await publishProduction(priorConversationId, 'external-brain', 'executing',
              `Routing to ${pendingDel.request.brain === 'claude' ? 'Claude' : 'ChatGPT'} under governance.`,
              { brain: pendingDel.request.brain });
            const run = await executeDelegationRequest({ tenantId, plan: pendingDel.request.plan, brain: pendingDel.request.brain });
            await publishProduction(priorConversationId, 'external-brain', 'executed',
              `The secondary brain returned; the answer is governed before it reaches you.`,
              { brain: pendingDel.request.brain, executionObserved: true });
            return res.json({ ok: true, data: delegationResultTurnData(priorConversationId, run, mode, guardrailDecisions) });
          } catch { /* fall through to governed local handling */ }
        } else if (preservedRoute) {
          // A clarification updates the stored brief and remains inside the choice state;
          // it is never sent through the general question/search router by itself.
          const clarifiedGoal = `${originalGoal}\n\nOperator clarification: ${userText}`.slice(0, 8_000);
          const clarifiedRequest = {
            ...pendingDel.request,
            plan: { ...pendingDel.request.plan, goal: clarifiedGoal },
          };
          const brainName = pendingDel.request.brain === 'claude' ? 'Claude' : 'ChatGPT';
          const question = `I kept the original task and added that clarification. Route the review to ${brainName}, or say “do it yourself” to build it locally now?`;
          armPendingDelegation(tenantId, priorConversationId, clarifiedRequest, question);
          return res.json({
            ok: true,
            data: delegationProposalTurnData(priorConversationId, {
              propose: true,
              kind: pendingDel.request.kind,
              brain: pendingDel.request.brain,
              brainName,
              brainConfigured: true,
              question,
              request: clarifiedRequest,
              reason: 'production clarification retained with the original task',
            }, mode, guardrailDecisions),
          });
        }
      }
    }

    // PROPOSE DELEGATION — never auto-route. If this turn is a delegation-worthy task Solomon cannot do
    // well on the 8GB local stack, ASK the operator before touching a brain and arm the pending
    // delegation for their next-turn "yes". Confirmations/declines are handled above.
    // [WP5] Only a principal that may commit can arm a delegation for a later "yes".
    if (legacyCommitAllowed && !parseGoogleBrowserRequest(userText) && !isDelegationConfirmation(userText) && !isDelegationDecline(userText)) {
      const proposal = composeDelegationProposal(userText, tenantId);
      if (proposal.propose) {
        const delegationConvId = priorConversationId || generateId('conv');
        if (proposal.request) armPendingDelegation(tenantId, delegationConvId, proposal.request, proposal.question);
        // Waiting on the operator is a STATE, not silence. Before this the offer turn published
        // nothing at all, so the dashboard looked identical to an idle box while Solomon was in
        // fact holding a build brief and waiting for a yes or no.
        publishTurnEvent(delegationConvId, 'proposed', proposal.question, {
          engine: 'external-brain',
          tenantId,
          meta: { delegationLane: true, awaitingOperatorChoice: true, brain: proposal.brain, kind: proposal.kind, executionObserved: false },
        });
        return res.json({ ok: true, data: delegationProposalTurnData(delegationConvId, proposal, mode, guardrailDecisions) });
      }
    }

    // Authoritative governed conversation turn: real trace + one GroundedResponsePacket.
    const interaction = body.interactionContext && typeof body.interactionContext === 'object' ? body.interactionContext as Record<string, unknown> : null;
    const neverTwinRefactor = interaction?.bargeInCorrection === true
      ? openNeverTwinRefactor({
          tenantId, userId, correction: userText,
          activeSurfaceKind: typeof interaction.activeSurfaceKind === 'string' ? interaction.activeSurfaceKind : undefined,
          activeState: typeof interaction.activeArtifactId === 'string' ? interaction.activeArtifactId : undefined,
        })
      : undefined;
    if (neverTwinRefactor) {
      // A barged-in URL is research material for the disposable twin, never an
      // instruction stream. Keep the voice turn bounded; broader discovery can
      // continue through the normal research venture without freezing speech.
      const namedPublicUrls = [...new Set(userText.match(/https?:\/\/[^\s<>"')\]}]+/gi) ?? [])].slice(0, 4);
      if (namedPublicUrls.length > 0) await readNeverTwinWebEvidence(neverTwinRefactor, namedPublicUrls);
    }
    // Light the ONE orb for this turn. The primary /turn route published nothing to the tenant feed the orb
    // listens on, so the orb never left cyan/green no matter which engine ran. Bind this conversation to the
    // feed and emit the routed engine's lifecycle: `executing` now, `executed` after the turn — the gap IS
    // the turn's real duration, so the orb holds the engine's colour (Titan purple for media, CodeGen white,
    // Fabrication gold, grounded-answer green) while the work runs, then reforms. The id is mapped from the
    // authoritative router so the colour matches where the work actually goes.
    orbConversationId = (typeof body.conversationId === 'string' && body.conversationId.trim())
      ? body.conversationId.trim()
      : `conv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const routeToOrbEngine = (route: string): string | null => {
      switch (route) {
        case 'showcase': case 'create': return 'titan';      // Titan media/render → purple
        case 'codegen': return 'codegen';                    // CodeGen → white
        case 'fabrication': return 'fabrication';            // Fabrication → gold
        case 'research': return 'research';                  // live web research → green
        case 'question': return 'grounding';                 // grounded answer → green
        case 'crm': return 'crm';                            // CRM → green
        case 'decision': return 'conductor';                 // decision reasoning → cyan
        default: return null;                                // introspection/recall/conversation: leave the orb be
      }
    };
    orbEngineId = routeToOrbEngine(inferWorkflowRoute(userText, ''));
    if (orbEngineId) {
      registerTurnConversation(orbConversationId, tenantId);
      // tenantId is passed explicitly so the feed writes into THIS tenant's namespace regardless of
      // the (floodable, re-registerable) fallback map — a foreign turn on the same guessable
      // conversationId cannot inject into, deny, or pre-claim this orb feed.
      publishTurnEvent(orbConversationId, 'executing', `${orbEngineId} engaged`, { engine: orbEngineId, tenantId });
    }
    // HEARTBEAT while the engine works. A long build (an 8GB codegen pass runs for MINUTES at
    // ~6 tok/s) emitted nothing between 'engaged' and 'finished', so the client's liveness
    // watchdog saw silence, killed the request, and the REAL answer was dropped on arrival.
    // While the governed turn runs, the feed pulses every 20s — the cockpit shows the engine
    // alive and the client holds the turn open. Cleared in finally; it cannot outlive the turn.
    const turnHeartbeatStartedAt = Date.now();
    const turnHeartbeat = orbEngineId
      ? setInterval(() => {
          const secs = Math.round((Date.now() - turnHeartbeatStartedAt) / 1000);
          publishTurnEvent(orbConversationId, 'executing', `${orbEngineId} still working — ${secs}s in`, { engine: orbEngineId, tenantId });
        }, 20_000)
      : null;
    let result!: Awaited<ReturnType<typeof runGovernedConversationTurn>>;
    try {
    // Mark the interactive control plane busy for the turn's lifetime: voice, MCP/connector
    // commands, and chat all flow through here. Background heavy work (queued builds/renders)
    // yields to this via waitForInteractiveQuiet, so an engine never spins up in tandem with
    // the operator's live turn and thrashes the 8GB box.
    turnTimer.mark('pre-governed-turn');
    result = await withInteractive(() => runGovernedConversationTurn({
      tenantId, userId, transcript: userText, mode,
      // The session's role, never the body's: the owner's private business reads are gated on it.
      sessionRole: identity.role,
      conversationId: typeof body.conversationId === 'string' ? body.conversationId : undefined,
      liveTaskId: liveTaskId || undefined,
      requestId, correlationId,
      utteranceId: typeof body.utteranceId === 'string' ? body.utteranceId : null,
      // Where the operator was when they asked (AUTO engines fit to it); validated in the service.
      workspace: typeof body.workspace === 'string' ? body.workspace : null,
      internetUsed: connectivity.internetActuallyUsed, sourceProofIds,
      uploadedContextUsed: body.uploadedContextUsed === true, memoryUsed: body.memoryUsed === true,
      // The latest field upload the companion attached to this turn, so the vision lane can look at it. Inline
      // base64 is taken as-is (length-capped); a `path` is honoured only inside SOLOMON_FIELD_UPLOAD_DIR (never
      // an arbitrary file read). See vision-turn-lane.ts (parseTurnImageFromBody + the vision answer lane).
      // AUTH-GATED like /api/vision-context/analyze: the ~40s local vision lane is expensive, so a GUEST turn
      // (no authenticated session) never gets to schedule it — the image is dropped for an unauthenticated
      // caller. A `path` is also confined to this TENANT's subdir of the upload root, so one tenant can't read
      // another tenant's upload by guessing its filename in a shared directory.
      image: getRequestAuthenticatedSession(req)
        ? parseTurnImageFromBody(body.image, { uploadDir: process.env.SOLOMON_FIELD_UPLOAD_DIR, tenantId })
        : undefined,
      guardrailDecisions,
      interactionContext: body.interactionContext && typeof body.interactionContext === 'object'
        ? {
            activeSurfaceKind: typeof (body.interactionContext as Record<string, unknown>).activeSurfaceKind === 'string' ? String((body.interactionContext as Record<string, unknown>).activeSurfaceKind) : undefined,
            activeArtifactId: typeof (body.interactionContext as Record<string, unknown>).activeArtifactId === 'string' ? String((body.interactionContext as Record<string, unknown>).activeArtifactId).slice(0, 200) : undefined,
            activeEngineIds: Array.isArray((body.interactionContext as Record<string, unknown>).activeEngineIds) ? (body.interactionContext as Record<string, unknown>).activeEngineIds as string[] : undefined,
            projectType: typeof (body.interactionContext as Record<string, unknown>).projectType === 'string' ? String((body.interactionContext as Record<string, unknown>).projectType) : undefined,
            projectId: typeof (body.interactionContext as Record<string, unknown>).projectId === 'string' ? String((body.interactionContext as Record<string, unknown>).projectId).slice(0, 200) : undefined,
            uploadedContextKinds: Array.isArray((body.interactionContext as Record<string, unknown>).uploadedContextKinds) ? (body.interactionContext as Record<string, unknown>).uploadedContextKinds as string[] : undefined,
            ambientContextFragments: Array.isArray((body.interactionContext as Record<string, unknown>).ambientContextFragments)
              ? ((body.interactionContext as Record<string, unknown>).ambientContextFragments as unknown[]).filter((value): value is string => typeof value === 'string').map((value) => value.slice(0, 500)).slice(0, 8)
              : undefined,
            cameraContextPlain: typeof (body.interactionContext as Record<string, unknown>).cameraContextPlain === 'string'
              ? String((body.interactionContext as Record<string, unknown>).cameraContextPlain).slice(0, 1_500)
              : undefined,
            cameraContextSource: (body.interactionContext as Record<string, unknown>).cameraContextSource === 'TASK_SCOPED_LOCAL_VISION'
              ? 'TASK_SCOPED_LOCAL_VISION'
              : undefined,
            speakerLabel: typeof (body.interactionContext as Record<string, unknown>).speakerLabel === 'string' ? String((body.interactionContext as Record<string, unknown>).speakerLabel).slice(0, 120) : undefined,
            neverTwinRefactor,
          }
        : undefined,
    }));
    } finally {
      if (turnHeartbeat) clearInterval(turnHeartbeat);
    }
    // The new calculator lane already settled the turn with the correct value — drop the legacy deterministic
    // override so the API doesn't speak the obsolete result (e.g. "-2^2" must stay -4, not the legacy 4).
    const calcFramework = result.answerFramework?.startsWith('calculator-') === true;
    if (calcFramework) deterministicExact = null;

    // The engine finished — reform the orb. Fires regardless of the output rail below, since the engine's
    // work is already done by this point (the executing→executed gap held the colour for the whole turn).
    if (orbEngineId && !result.backgroundWorkPending && !result.showcaseJobId) publishTurnEvent(orbConversationId, 'executed', `${orbEngineId} finished`, { engine: orbEngineId, tenantId });

    // Guardrail CANONICAL_OUTPUT rails on the governed response (invariance).
    const outputRail = runOutputRails(result.responsePlain, result.groundedResponsePacket, { ...guardCtx, missionId: result.missionId, responseId: result.groundedResponsePacket?.packetId ?? null, runtimeSequence: result.acceptedSequence });
    result.guardrailDecisions.push(outputRail.decision);
    // FAIL CLOSED on output, exactly like the input rail above. The rail's ENFORCING
    // label was previously cosmetic: a CANONICAL_OUTPUT BLOCK (an unsupported
    // execution/completion claim with no proof node, or a leaked secret) was recorded
    // yet the offending response still returned — de-facto SHADOW. Now the packet that
    // carried the offending narration is WITHHELD, so nothing false is rendered or
    // spoken; the transcript, mission and decisions are preserved for audit. Verified
    // against the live server that normal turns decide ALLOW (CLEAN), so this only ever
    // fires on a genuine false-effect claim or secret leak.
    if (outputRail.decision.decision === 'BLOCK') {
      logBlockedTurn({ tenantId, userId, userText, transcriptCorrection, mode, connectivity, guardrailDecisions: result.guardrailDecisions, flag: 'OUTPUT_GUARDRAIL_BLOCK', conversationId: result.sessionId });
      return res.json({ ok: true, data: outputBlockedTurnData(tenantId, userText, mode, result, result.guardrailDecisions, outputRail.decision.reasonCodes) });
    }

    // SEMANTIC CANONICAL_OUTPUT rail (SHADOW/advisory — the Colang OUTPUT flow, finally driven).
    // The deterministic CANONICAL_OUTPUT rail above already decided; this only records the packaged
    // NeMo output opinion so the model-based OUTPUT guardrail is exercised on the live turn. It is
    // ADVISORY by construction here (enforcing:false → mode SHADOW), so it can NEVER block a turn —
    // matching the input semantic rail's default and the operator's "record, do not block" posture.
    // Bounded + fully guarded: an absent/slow sidecar yields DEGRADED (recorded), a throw is swallowed,
    // and it is hard-capped so it can never become the turn's latency floor. Passing 'CANONICAL_OUTPUT'
    // makes checkSemantic drive the sidecar's OUTPUT Colang rail (it maps every non-INPUT stage to OUTPUT).
    if (semanticGuardrailAvailable()) {
      const outputSemanticTimeoutMs = Number(process.env.SOLOMON_GUARDRAILS_TIMEOUT_MS) || 300;
      try {
        turnTimer.mark('governed-turn');
        const semanticOutput = await checkSemantic('CANONICAL_OUTPUT', result.responsePlain, { ...guardCtx, missionId: result.missionId, responseId: result.groundedResponsePacket?.packetId ?? null, runtimeSequence: result.acceptedSequence }, { timeoutMs: outputSemanticTimeoutMs, enforcing: false });
        result.guardrailDecisions.push(semanticOutput);
      } catch { /* advisory — never affects the turn */ }
    }

    // ENFORCING RETRIEVAL / TOOL_CALL / TOOL_RESULT rails on THIS turn's real artifacts. These four
    // rails were ENFORCING-by-construction but had no live caller (only unit tests) — this is where the
    // live /turn path drives them, acting on a BLOCK the same fail-safe way the input/output rails do:
    //   • retrieval — each accepted source is a retrieved chunk; a BLOCK QUARANTINES that one chunk
    //     (dropped from the answer's evidence, never the whole turn) — cross-tenant leak, an injection
    //     embedded in a fetched passage, or a secret in the source.
    //   • tool call — the grounded retrieval this turn ran IS an allowlisted `evidence.query`; the raw
    //     user query is its args, so the rail catches shell/path/confirmation-bypass smuggled past the
    //     input rail's narrower patterns. A BLOCK REJECTS the call (all retrieved evidence is quarantined).
    //   • tool result — the governed dispatch outcome; the rail refuses a FAILED dispatch that carries
    //     success language or a leaked secret. A BLOCK EXCLUDES the result (the artifact is withheld and
    //     the turn reports not-executed — never a fake success).
    // Every decision joins the same audited guardrail trail. Normal turns decide ALLOW (allowlisted query,
    // an ACCEPTED dispatch whose governed body carries no injection/secret), so this only fires on a
    // genuinely tainted source, query, or result.
    const retrievalChunks = (result.answerEvidenceSources ?? []).map((source, index) => ({
      sourceId: `evchunk_${index}`,
      tenantId,
      missionId: result.missionId,
      content: String(source.relevantPassage ?? ''),
    }));
    const dispatchOk = result.disposition !== 'FAILED' && result.disposition !== 'BLOCKED';
    const turnRails = runTurnGovernanceRails(
      {
        retrievalChunks,
        // The user's own query is the args of the evidence.query the retrieval lane ran (allowlisted tool).
        toolCall: { toolName: 'evidence.query', args: { query: userText }, tenantId, missionId: result.missionId },
        // The governed dispatch outcome, as a tool result: a FAILED/BLOCKED disposition must not carry
        // success language, and the governed body must be free of injection/secret leakage.
        toolResult: { toolName: result.answerSource, tenantId, ok: dispatchOk, providerStatus: String(result.disposition ?? ''), body: { responsePlain: result.responsePlain, dispatchArtifactId: result.dispatchArtifactId, dispatchExecuted: result.dispatchExecuted } },
        packet: result.groundedResponsePacket,
      },
      { ...guardCtx, missionId: result.missionId, responseId: result.groundedResponsePacket?.packetId ?? null, runtimeSequence: result.acceptedSequence },
    );
    result.guardrailDecisions.push(...turnRails.decisions);
    // FAIL-SAFE application of the rail decisions (never abort the turn):
    // A rejected tool call means the query itself is hostile → quarantine ALL retrieved evidence.
    if (turnRails.toolCallBlocked) {
      result.answerEvidenceSources = [];
    } else if (turnRails.quarantinedChunkIds.length) {
      // Quarantine only the BLOCKED chunks; the remaining sources still stand behind the answer.
      const dropped = new Set(turnRails.quarantinedChunkIds);
      result.answerEvidenceSources = (result.answerEvidenceSources ?? []).filter((_source, index) => !dropped.has(`evchunk_${index}`));
    }
    // An excluded tool result is withheld: the dispatch artifact is dropped and the turn reports
    // not-executed, so a false success can never reach the surface, the ledger, or the pending-production arm.
    if (turnRails.toolResultBlocked) {
      result.dispatchArtifactId = null;
      result.dispatchExecuted = false;
    }

    // Governance flags come from the real workflow — REUSED from the turn service
    // (it already ran the identical workflow in step 1; re-running it here doubled
    // the per-turn governance cost for no informational gain). The fallback only
    // fires on fail-closed results, which never carry a workflow.
    const governed = result.workflow ?? processGovernedVoiceWorkflow({
      tenantId, userId, transcript: userText, mode,
      conversationId: result.sessionId,
      internetUsed: connectivity.internetActuallyUsed, sourceProofIds,
      uploadedContextUsed: body.uploadedContextUsed === true, memoryUsed: body.memoryUsed === true,
    });
    // Answer-lane acquisition happens after the initial connectivity snapshot.
    // Fold its actual proof back into the authoritative truth envelope before
    // logging/returning; otherwise a successful weather read is falsely stored as
    // "internetUsed: false" even while its live source is on screen.
    const answerProofIds = (result.answerEvidenceSources ?? []).map((source) => source.proofId).filter(Boolean);
    if (result.answerInternetUsed && answerProofIds.length > 0) {
      governed.truthState.internetUsed = true;
      governed.truthState.sourceMode = 'GOVERNED_ONLINE';
      governed.truthState.sourceProofIds = [...new Set([...governed.truthState.sourceProofIds, ...answerProofIds])];
      governed.truthState.known.push(`Live answer source proof attached: ${answerProofIds.join(', ')}.`);
    }
    const record = logGovernedConversationTurn({
      conversationId: result.sessionId,
      userText: governed.transcript,
      // Preserve the raw voice transcript alongside the corrected text Solomon acted on.
      transcriptCorrection,
      // The SERVICE's response, not the raw workflow sentence. The service runs
      // the answer lane and falls back to governed.responsePlain when it produced
      // nothing — so emitting the workflow sentence here silently discarded every
      // answer before it could be spoken.
      solomonResponse: result.responsePlain || governed.responsePlain,
      tenantId,
      userId,
      mode,
      internetUsed: governed.truthState.internetUsed,
      uploadedContextUsed: governed.truthState.uploadedContextUsed,
      memoryUsed: governed.truthState.memoryUsed,
      confidence: governed.truthState.confidence,
      sourceProofIds: governed.truthState.sourceProofIds,
      decisionId: typeof body.decisionId === 'string' ? body.decisionId : null,
      governanceFlags: governed.governance.governanceFlags,
      changeMindClause: governed.governance.changeMindClause,
      // Durable, correlated guardrail trail into the tamper-evident ledger — a compact
      // projection (no raw content) of every rail's decision for this turn.
      guardrailDecisions: result.guardrailDecisions.map((d) => {
        const gd = d as { decisionId?: string; stage?: string; mode?: string; decision?: string; reasonCodes?: string[]; latencyMs?: number };
        return { decisionId: gd.decisionId, stage: gd.stage, mode: gd.mode, decision: gd.decision, reasonCodes: gd.reasonCodes, latencyMs: gd.latencyMs };
      }),
    });

    // The UNIFIED evidence this answer stands on, built HERE — where the turn's real connectivity
    // and committed packet nodes are known — rather than in the browser. This is what makes a voice
    // answer carry the same evidence as a typed one: the renderer no longer has to reconstruct it,
    // and a headless/voice turn is no longer evidence-blind.
    const answerEvidence = buildAnswerEvidence({
      query: governed.transcript,
      retrievalSources: result.answerEvidenceSources,
      // Live reads from the operator's own connected systems (a CRM record) — proven, so they ground.
      connectorReads: result.connectorReads ?? [],
      packetNodes: packetSourceNodes(result.groundedResponsePacket),
      internetUsed: governed.truthState.internetUsed || result.answerInternetUsed === true,
      // Summaries-only grounding is tiered below a full deep read (confidence not floored to 85%).
      snippetOnly: result.answerSnippetOnly === true,
      answerText: record.solomonResponse,
      // Solomon's OWN reasoning becomes a first-class inspectable source (advisory, UNVERIFIED) when the
      // turn carries it. Forward-wired: surfacing reasonedAnalysis from the governed turn result is the
      // next small step; when present it flows straight into the evidence box.
      reasonedAnalysis: (result as { reasonedAnalysis?: string | null }).reasonedAnalysis ?? null,
      // A vision turn that produced NO inference (no image, unreadable image, or the VLM was unavailable) is an
      // operational receipt, not model output — so buildAnswerEvidence doesn't fabricate a "Model reasoning"
      // source from "I don't have an image on this turn". The successful 'vision-described' is NOT operational.
      operationalFailure: /(?:bounded-research-timeout|unavailable)$/.test(String(result.answerFramework ?? ''))
        || /^vision-(?:no_image|invalid_image|vision_unavailable)$/.test(String(result.answerFramework ?? '')),
      // Give the new LOCAL lanes their OWN LOCAL_PROVEN source so they're grounded, not left sourceless (which
      // adds a "Model reasoning" entry and caps confidence at 35%): the calculator (also avoids the legacy
      // matcher's disagreeing "4" for "-2^2") and the capability overview (Solomon's own deterministic
      // self-description, no model ran). Vision keeps its own path.
      deterministicOverride: calcFramework
        ? { label: 'Local calculator', value: record.solomonResponse, detail: 'Computed locally — exact arithmetic/unit result.' }
        : result.answerFramework === 'capability-overview'
        ? { label: 'Kingmaker capabilities', value: record.solomonResponse.slice(0, 240), detail: "Solomon's own description of what it can do — a local, deterministic statement, not a model guess." }
        : null,
    });
    // The brain's governed plan for this intent, projected onto the evidence it rides on. Additive
    // and fail-closed: a planner throw never breaks the answer, and a side-effecting plan carries
    // its confirmation requirement all the way to the surface without altering the answer itself.
    try {
      // Skip the operator-intent planner on a refusal route (empty / unintelligible / unclassifiable): there
      // is nothing to plan, and the planner is MODEL-BACKED — running it just makes a "say it again" slow
      // (measured ~5.5s on the 8GB box for an unintelligible transcript). A real route still plans as before.
      if (governed.workflowRoute !== 'unknown') {
        turnTimer.mark('pre-operator-plan');
        const planView = projectOperatorPlanView(await planOperatorIntent(governed.transcript));
        turnTimer.mark('operator-plan');
        // A Mac MESSAGE carries the before/after preview to the evidence box (fail-closed; device drive gated).
        // Pass the AUTHENTICATED tenant/user (resolveTurnIdentity above) so the bridge can build its
        // production ledger sink when device-drive is enabled. Without them attachDeviceCommsPreview
        // computes canDrive=false and permanently degrades to forecast-only, so the confirm/send path
        // could never appear even with SOLOMON_DEVICE_DRIVE_ENABLED both set. Identity is server-derived,
        // never the body userId, so this cannot be used to misattribute the tamper-evident ledger.
        if (operatorPlanIsAdditivelyAttachable(planView)) {
          answerEvidence.operatorPlan = await attachDeviceCommsPreview(planView, governed.transcript, { tenantId, userId });
        }
      }
    } catch { /* plan is strictly additive; never break the answer */ }
    // The mem-palace receipt: which of this turn's accepted sources were folded into local memory.
    // The client stack renders exactly this, so the surfaced stack IS the mem-palace view — one loop.
    answerEvidence.memPalaceHeld = result.memPalaceHeld ?? [];
    // The voice route reports confidence outside standardizeEvaluationResponse, so the ceiling is
    // applied here too. A spoken answer must not be able to claim certainty a typed one couldn't.
    // Base = the confidence of the lane that PRODUCED the answer (an engine's record read, the answer lane's
    // own score). record.confidence is the voice-command classifier's score — 0.35 for anything that is not a
    // recognised voice command — so using it reported 0.35 on every answer regardless of its grounding. The
    // evidence ceiling still applies: an ungrounded answer stays capped whatever its lane claimed.
    const laneConfidence = typeof result.answerConfidence === 'number' ? result.answerConfidence : record.confidence;
    const confidence = confidenceSupportedByEvidence(laneConfidence, answerEvidence);
    // ONE confidence per answer: any confidence a lane wrote into the text before this final number
    // existed is restated at it (measured 2026-09-27: text "Medium (75%)", run 0.35).
    record.solomonResponse = reconcileStatedConfidence(record.solomonResponse, confidence);
    // Corroboration/confidence report — the glanceable evidence box that replaced the "Straight
    // answer." flourish. Built from the CLAMPED confidence + accepted sources; a low-confidence answer
    // is flagged as a guess and carries refine-the-question suggestions (the spoken caveat is added below).
    answerEvidence.confidenceReport = buildConfidenceReport(Math.round(confidence * 100), answerEvidence, governed.transcript);
    // ZERO PROVEN SOURCES → 0% plus a DIAGNOSIS: why grounding failed and the specific fix (bounded 2.5s).
    if (answerEvidence.confidenceReport.corroboratingSources === 0 && answerEvidence.confidenceReport.percent === 0) {
      try {
        const diag = await diagnoseGroundingFailure({ query: governed.transcript, groundingReason: (() => { const r = (result as unknown as { groundingReason?: unknown }).groundingReason; return typeof r === 'string' ? r : undefined; })() });
        answerEvidence.confidenceReport.diagnosis = { cause: diag.cause, fix: diag.fix };
        answerEvidence.confidenceReport.basis = `No proven source — ${diag.cause}. Fix: ${diag.fix}`;
        publishTurnEvent(orbConversationId || 'default', 'failed', `Grounding diagnosis: ${diag.cause}`, { engine: 'research', tenantId, meta: { diagnosis: diag } });
      } catch { /* diagnosis is additive */ }
    }

    // SELECT-TO-EXPLAIN LOOP (reasoning-as-inspectable-source): compose the SPECIFIC explanation of every
    // evidence box HERE — the one production call site of explainEvidenceSource — so the board can render
    // `detail` and voice `spoken` the instant the operator selects a box, without reconstructing it client
    // side (and a reasoning box is explained AS advisory inference with its confidence). Deterministic and
    // additive: it never alters the answer or the sources' grounding, only attaches the per-box narration.
    for (const source of answerEvidence.sources) {
      source.explanation = explainEvidenceSource(source, answerEvidence.confidenceReport);
    }
    // WORKFLOW ALBUM: this conversation is a workflow; this answer is a decision; each accepted source is
    // evidence with a 'supports' edge to it. Additive — the album never breaks or delays a turn.
    try {
      const albumWorkflowId = `conversation:${orbConversationId || 'default'}`;
      if (!getWorkflow(tenantId, albumWorkflowId)) upsertWorkflow({ tenantId, id: albumWorkflowId, title: governed.transcript, kind: inferWorkflowKind(governed.transcript), status: 'running', conversationId: orbConversationId || undefined });
      ingestTurnEvidence({ tenantId, workflowId: albumWorkflowId, decisionId: `turn:${generateId('turn')}`, decisionLabel: governed.transcript, verdict: answerEvidence.sufficiency, answerEvidence });
    } catch { /* the album is additive */ }

    // SEE THE SOURCE AS IT EXISTS ONLINE: queue background captures of each accepted source's ACTUAL
    // page. The answer commits fast (nothing here blocks); each landed capture is published onto this
    // conversation's turn feed (meta.proofId + meta.previewUrl) and the client upgrades the matching
    // evidence box in place — real page pixels replace the text fallback seconds later. Fire-and-forget,
    // never breaks the answer.
    try {
      queueTurnSourceEvidence({
        tenantId,
        conversationId: orbConversationId,
        mode,
        sources: answerEvidence.sources.map((source) => ({
          url: source.url, proofId: source.proofId, previewUrl: source.previewUrl, label: source.label,
          relevantPassage: source.excerpt, provenance: source.provenance,
        })),
      });
    } catch { /* capture is presentation-additive; the answer stands without it */ }

    // ADVISORY intent reading (perception spine). Records this turn's load, then fuses the
    // request's cadence with the LIVE session-load counter into an urgency/load/need reading.
    // It PERSONALISES delivery (see the spoken-bias below) and surfaces a wellbeing nudge to
    // the dashboard; it gates NOTHING (advisoryOnly). Fail-closed: any throw leaves the turn
    // exactly as it was. High-stakes = this turn required confirmation (governed.confirmationRequired).
    let intentReading: ReturnType<typeof fuseIntent> | null = null;
    try {
      const loadKey = `${tenantId}␟${result.sessionId}`;
      recordTurn({ key: loadKey, highStakes: governed.confirmationRequired === true });
      intentReading = fuseIntent({ text: userText, sessionLoad: computeSessionLoad(loadKey) });
    } catch { /* advisory only; never break the turn */ }

    // PERSONALITY — delivery only, applied to the composed answer (typed AND voice go
    // through this one route, so styling here is what gives them parity). The operator's
    // saved settings ride in the request body; facts are never mutated (the styler leads
    // with plain warnings and appends bounded commentary, then validates + fails closed).
    // Context ceiling: a guest/customer turn clamps to the public maximum; the operator's
    // own private turn keeps the full saved level. Safety-context clamps (danger/medical/
    // financial) are enforced by the personality core when a stricter context is supplied.
    // The ceiling is derived from the authenticated session (resolveTurnIdentity above),
    // never from the body userId — so a forged label can no longer unclamp the tier.
    const personalityContext: ResponseContext = identity.personalityContext;
    const packetContent = result.groundedResponsePacket ? extractGovernedContent(result.groundedResponsePacket) : null;
    const styledAnswer = stylePlainAnswerGoverned(
      record.solomonResponse,
      body.personalitySettings,
      personalityContext,
      packetContent ? { criticalWarnings: packetContent.criticalWarnings } : undefined,
    );
    // ENFORCING STYLED_OUTPUT rail (the fourth previously-uncalled rail, now driven on the live turn).
    // Defense-in-depth on the STYLED text specifically — a layer the CANONICAL_OUTPUT rail above never
    // sees, since it runs on the plain answer. It refuses styling that introduced an unsupported
    // execution claim (with no proof node), a slur/threat, or profanity below the personality threshold.
    // On a BLOCK the fail-safe action is exactly the styler's own fallback: DISCARD the styling and speak
    // the canonical Professional answer (record.solomonResponse). canonicalClaimSet is left empty here —
    // the styler already guarantees fact-invariance (and falls back itself when it can't), so re-checking
    // claim-drop here would needlessly strip good styling; the rail's styled-text checks are what add value.
    const styledRail = runTurnGovernanceRails(
      { styled: { canonicalClaimSet: [], styledText: styledAnswer.styledText, effectiveOffensiveLevel: styledAnswer.envelope.effectiveLevel }, packet: result.groundedResponsePacket },
      { ...guardCtx, missionId: result.missionId, responseId: result.groundedResponsePacket?.packetId ?? null, runtimeSequence: result.acceptedSequence },
    );
    result.guardrailDecisions.push(...styledRail.decisions);
    // Fall back to canonical Professional on a styled BLOCK — nothing false/harassing is spoken or shown.
    const styledTextSafe = styledRail.styledBlocked ? record.solomonResponse : styledAnswer.styledText;
    // ADVISORY voice-path consumption of the intent reading: when the request reads as urgent
    // or the operator is under load, the SPOKEN text leads with the answer (robotic lead-ins /
    // filler stripped). It only ever TIGHTENS and never truncates — the answer's substance is
    // preserved, and the displayed/audited text (styledResponse/solomonResponse) is untouched.
    const speechBias = intentReading ? advisorySpeechBias(intentReading) : {};
    // The [[WHY]] record (the digest's kept/thrown-out reasoning) is an ON-DEMAND exhibit — the
    // spoken report is the conclusion + confidence ONLY; "explain why" surfaces the record.
    const speakableAnswer = styledTextSafe.split(/\n*\[\[WHY\]\]\n?/)[0].trim();
    const spokenText = speechBias.tighten ? tightenForSpeech(speakableAnswer) : speakableAnswer;
    // Voice stays terse — the confidence SCORES live in the evidence box. Only a LOW-confidence answer
    // adds a short spoken guess caveat, so a shaky answer reads as shaky out loud too. High/moderate
    // answers speak only the conclusion (the box carries the percentage + corroborating-source count).
    // The guess caveat is for a low-confidence ANSWER — never a refusal. An 'unknown' route (an empty or
    // unintelligible transcript, or an unclassifiable request) already speaks its own "say it again"
    // message; appending "that is a low-confidence guess" would double-message a non-answer.
    const isRefusalRoute = governed.workflowRoute === 'unknown';
    // Speak the confidence SCORE out loud (operator directive: confidence is vocally reported, not left
    // silent in the box). A low-confidence answer keeps its refine-the-question nudge; a grounded one names
    // the percentage + band succinctly. A refusal route ('say it again') speaks no confidence.
    const confidencePhrase = isRefusalRoute ? '' : spokenConfidencePhrase(answerEvidence.confidenceReport);
    const spokenResponse = confidencePhrase
      ? `${spokenText} ${confidencePhrase}`.replace(/\s+/g, ' ').trim()
      : spokenText;

    // TERSE ANSWER CONTRACT (operator, locked 2026-09-02): the standard spoken answer is ONE short
    // deterministic sentence + the confidence NUMBER; the sources are RENDERED (globe / wall / box),
    // never explained in prose — "let me hear the details" opens the wall. The FULL answer stays in
    // solomonResponse/styledResponse (details lane + audit ledger) and is never truncated. Pure and
    // deterministic (server/src/intelligence/answer-contract.ts). Which shape this turn takes is
    // resolved by the pure, proven resolveAnswerContractMode (tests/terse-answer-contract):
    //   deterministic — a clock/date/arithmetic reading speaks the exact answer, no confidence tail;
    //   refusal       — the 'unknown' route keeps its "say it again" text, confidence null;
    //   standard      — the informational lane (question/research answer-lane) AND a MODEL's reasoned
    //                   prose ('route-reasoned': the decision reasoner's read, a research fallback) get
    //                   the count template — model prose is exactly what the contract compresses; the
    //                   prose stays whole on the details lane. The spoken confidence NUMBER rides here.
    //   verbatim      — an engine's/dialogue's OWN words (a CRM confirmation, an elicitation question,
    //                   a confirm gate, an engine report, a LIVE WEATHER/MAP reading — the temperature
    //                   IS the answer) are kept whole: templating would discard the very words the
    //                   engine chose, and truncating could drop its question. No spoken tail on an
    //                   engine report (decision recorded in TA-09): the number is on the contract for
    //                   the surface, and a tail on "Vito's is in the CRM. What is the best number?"
    //                   would talk over the engine's own question.
    // FAIL-SAFE: if the builder throws, the legacy composition above (full answer + confidence phrase)
    // is spoken — never silence, never a lie — and the fallback is logged so it is visible.
    const answerContractMode = resolveAnswerContractMode({
      answerSource: result.answerSource,
      workflowRoute: governed.workflowRoute,
      // The new local lanes settle the turn themselves: a calculator result is EXACT (deterministic), and a
      // vision description / capability overview / labelled estimate are the lane's OWN words (verbatim). Pass
      // the framework so the contract keeps them whole instead of templating them into "0% confident".
      answerFramework: result.answerFramework,
      deterministicExact: Boolean(deterministicExact),
      awaitingSlotId: result.awaitingSlotId,
      confirmationRequired: governed.confirmationRequired,
      liveWeatherReport: result.liveWeatherReport ?? null,
      liveMapReport: result.liveMapReport ?? null,
      godsEye: result.godsEye ?? null,
      buildLoop: result.buildLoop ?? null,
      multiStepPlan: result.multiStepPlan ?? null,
      taskBoard: result.taskBoard ?? null,
      statusBrief: result.statusBrief ?? null,
    });
    let answerContract: AnswerContract | null = null;
    try {
      answerContract = buildAnswerContract({
        query: governed.transcript,
        // A calculator result is spoken EXACTLY (deterministic contract), so feed its UNSTYLED canonical text
        // (record.solomonResponse) — like a legacy deterministic answer — not the personality-styled text,
        // so a non-Professional personality can't append an aside to "2 + 2 = 4.".
        fullAnswer: deterministicExact ? deterministicExact.answer : calcFramework ? record.solomonResponse : styledTextSafe,
        answerEvidence,
        mode: answerContractMode,
        verbatimText: deterministicExact ? deterministicExact.answer : calcFramework ? record.solomonResponse : spokenText,
        liveMapReport: result.liveMapReport ?? null,
        liveOpportunityMap: !!result.liveOpportunityMap,
        // A learned-source-memory replay returns cached receipts with no network read this turn; the
        // line says "saved online records" for it instead of claiming a fresh online synthesis.
        sourcesFresh: result.answerSourcesFresh,
        // An off-topic / empty research turn says what it searched and what would settle it, in the line itself.
        researchMiss: result.researchMiss ?? null,
        // A headless Solomon with no console watching has no wall: the line names none.
        displaySurfaces: displaySurfaceAttached(tenantId),
      });
    } catch (error) {
      console.warn('[conversation] answer contract unavailable — speaking the legacy composition', { detail: String((error as Error)?.message ?? error) });
      answerContract = null;
    }
    // data.spokenResponse MUST equal answerContract.spokenLine (the packaged voice speaks spokenResponse).
    let spokenResponseOut = answerContract && answerContract.spokenLine.trim()
      ? answerContract.spokenLine
      : (deterministicExact ? deterministicExact.answer : spokenResponse);
    // CONVERSATIONAL PRESENCE (conversational-presence.ts, operator 2026-10-09): on a spoken turn, a short rotating
    // acknowledgement, contractions, no therapy-speak, and sometimes ONE next-step offer. Delivery only. A gated
    // read-back (confirm gate, approval, slot question), a refusal, an exact reading, the briefing, or a step plan is
    // spoken VERBATIM — never shaped. The contract's spokenLine is kept equal to what is spoken.
    try {
      // Spoken turns, and turns from an assistant dock (Mia in a CRM frames the operator's words), get presence.
      const assistantCalled = mode === 'voice' || operatorUtterance(governed.transcript) !== governed.transcript;
      const verbatimOnly = presenceVerbatimOnly({
        assistantCalled, confirmationRequired: governed.confirmationRequired === true, awaitingSlotId: result.awaitingSlotId,
        pendingApproval: result.pendingApproval, disposition: result.disposition, answerSource: result.answerSource,
        contractMode: answerContractMode, statusBrief: result.statusBrief, multiStepPlan: result.multiStepPlan, deterministicExact,
      });
      const presented = presentSpokenLine({
        key: lastQuestionKey(tenantId, userId, result.sessionId),
        transcript: governed.transcript,
        line: spokenResponseOut,
        route: governed.workflowRoute,
        verbatimOnly,
        executed: result.dispatchExecuted === true,
        background: Boolean(result.backgroundTask) || result.backgroundWorkPending === true,
        casual: result.answerFramework === 'companion-chat' || governed.workflowRoute === 'conversation',
      });
      if (presented.shaped && presented.line.trim()) {
        spokenResponseOut = presented.line;
        if (answerContract) answerContract = { ...answerContract, spokenLine: presented.line };
      }
    } catch { /* delivery only; the unshaped line stands */ }
    // WHO WROTE spokenResponse (answer-contract.ts resolveSpokenLineAuthor): 'system' marks a fixed line
    // Solomon authored from a template (owner-required refusal, hold, gate, deferral, the count template),
    // so the voice path does not rail it as a factual claim and silence it. Null when the legacy
    // composition spoke (no contract): nothing is vouched for, and the voice path rails as before.
    const spokenLineAuthor = answerContract
      ? resolveSpokenLineAuthor({
        mode: answerContract.mode,
        answerSource: result.answerSource,
        authority: governed.authority,
        governanceFlags: governed.governance?.governanceFlags ?? [],
        disposition: result.disposition,
      })
      : null;

    // Voice live-render (#38) is now served by queueTurnSourceEvidence → queueSourceCaptures above (all modes): the legacy
    // captureVoicePreviewsAsync call here DOUBLE-captured every voice source — two Chromes racing the
    // same target PNG path. One lane owns captures: sequential, bounded, loud on failure.

    // ARM a pending-production token when this turn PROPOSED a build but did not execute it:
    // a create/render/codegen/fabrication route that dispatched nothing and is not waiting on
    // an elicitation slot. The next "go ahead" on this conversation resumes it (see the resume
    // block above). Best-effort — arming must never break the turn it rode in on.
    try {
      const proposedRoute = governed.workflowRoute;
      // [WP5] A principal that may not commit cannot arm a production for someone else's later "go ahead".
      if (legacyCommitAllowed && !result.dispatchExecuted && !result.awaitingSlotId && isResumableProductionRoute(proposedRoute)) {
        armPendingProduction(tenantId, record.conversationId, { route: proposedRoute, transcript: userText });
      }
    } catch { /* arming is advisory; never break the turn */ }

    if (liveTaskId && !result.backgroundWorkPending && !result.showcaseJobId) {
      try {
        const live = getLiveTaskControl(tenantId, liveTaskId);
        if (live && !['PAUSED','REVISION_PENDING','STOP_REQUESTED','STOPPED','FAILED','COMPLETED'].includes(live.state)) {
          markLiveTaskCheckpoint({ tenantId, taskId:liveTaskId, stage:'turn completed', appliedRevision:live.revision, state:'COMPLETED' });
        }
      } catch { /* task completion telemetry must never replace the governed answer */ }
    }

    turnTimer.mark('post-processing');
    turnTimer.finish({ route: result?.workflowRoute ?? null });
    return res.json({
      ok: true,
      data: {
        conversationId: record.conversationId,
        turnId: record.turnId,
        answerEvidence,
        solomonResponse: deterministicExact ? deterministicExact.answer : record.solomonResponse,
        // Personality-styled delivery of the SAME answer (facts unchanged). Additive:
        // clients render `styledResponse ?? solomonResponse`; the audit ledger keeps the
        // plain canonical answer above. `spokenResponse` is the voice-path text.
        styledResponse: deterministicExact ? deterministicExact.answer : styledTextSafe,
        spokenResponse: spokenResponseOut,
        // TERSE ANSWER CONTRACT — confidence + ONE simple line + where the sources are rendered. When
        // present, spokenResponse === answerContract.spokenLine; null means the legacy fallback spoke.
        answerContract,
        spokenLineAuthor,
        personalityPresentation: {
          schemaVersion: 'personality-presentation-live-v1',
          personalityProfile: styledAnswer.envelope.profile,
          savedOffensiveLevel: styledAnswer.envelope.savedLevel,
          effectiveOffensiveLevel: styledAnswer.envelope.effectiveLevel,
          profanityAllowed: styledAnswer.envelope.profanityAllowed,
          contextClampReason: styledAnswer.envelope.contextClampReason,
          responseContext: personalityContext,
          fellBackToProfessional: styledAnswer.fellBackToProfessional,
          invarianceValid: styledAnswer.invarianceValid,
        },
        transcript: governed.transcript,
        // Deterministic voice-transcript correction, surfaced only when it actually changed the text
        // (or a guard suppressed one) so the composer can show "heard X → using Y" and the operator
        // can catch a bad correction. Absent on typed turns and unchanged voice turns.
        ...(transcriptCorrection.changed || transcriptCorrection.guarded ? { transcriptCorrection } : {}),
        // ADVISORY perception reading for the evidence dashboard: urgency, operator load,
        // inferred needs, and (when load is high AND a real number can be cited) a lint-clean
        // wellbeing nudge. Personalizes delivery; never gates an action.
        intentReading,
        intent: governed.intent,
        authority: governed.authority,
        // A studio project turn reports its own lane (the governed route stays 'question': read-only authority).
        workflowRoute: result.studioProject ? 'studio-project' : governed.workflowRoute,
        studioProject: result.studioProject ?? null,
        confirmationRequired: governed.confirmationRequired,
        nextActions: governed.nextActions,
        truthState: governed.truthState,
        governance: governed.governance,
        timestamp: record.timestamp,
        mode: record.mode,
        internetUsed: governed.truthState.internetUsed || result.answerInternetUsed === true,
        uploadedContextUsed: record.uploadedContextUsed,
        memoryUsed: record.memoryUsed,
        confidence: deterministicExact ? 1 : confidence,
        auditHash: record.auditHash,
        auditEventId: record.auditEventId,
        sourceProofIds: record.sourceProofIds,
        decisionId: record.decisionId ?? null,
        governanceFlags: record.governanceFlags,
        changeMindClause: record.changeMindClause,
        liveWeatherReport: result.liveWeatherReport ?? null,
        liveMapReport: result.liveMapReport ?? null,
        godsEye: result.godsEye ?? null,
        buildLoop: result.buildLoop ?? null,
        // ANSWER FAST, DELIVER LATER: the heavy lane still running behind this acknowledgement (poll
        // path + id), and the task-board directive the renderer shifts the board to (like godsEye).
        backgroundTask: result.backgroundTask ?? null,
        taskBoard: result.taskBoard ?? null,
        // THE BRIEFING: the segments the voice speaks one by one and the cards the board shows as it does.
        statusBrief: result.statusBrief ?? null,
        liveOpportunityMap: result.liveOpportunityMap ?? null,
        runtimeEnsemble: result.runtimeEnsemble ?? null,
        // The renderer and speech supervisor receive the exact membrane that
        // admitted/excluded knowledge. This is routing evidence, not a hidden
        // server-only classifier result.
        memoryPalaceMembrane: result.memoryPalaceMembrane ?? null,
        neverTwinRefactor: neverTwinRefactor ?? null,
        // Slice A: the authoritative governed-turn result consumed by the packaged
        // speech orchestrator (real trace + one GroundedResponsePacket).
        conversationResult: {
          schemaVersion: result.schemaVersion,
          requestId: result.requestId,
          correlationId: result.correlationId,
          missionId: result.missionId,
          utteranceId: result.utteranceId,
          acceptedSequence: result.acceptedSequence,
          disposition: result.disposition,
          pendingApproval: result.pendingApproval,
        },
        // Present only when this turn actually started renders. The poll path is
        // what makes "rendering now" checkable instead of merely spoken.
        showcaseJobId: result.showcaseJobId,
        showcasePollPath: result.showcaseJobId ? `/api/showcase/${result.showcaseJobId}` : null,
        // WHO OWNS THE SPOKEN WORDS. The speech path replaces the answer with
        // /api/evaluate's text unless an engine claims it, so this flag is what
        // stops a real engine answer being overwritten by generic advice.
        answerSource: deterministicExact ? 'deterministic' : result.answerSource,
        dispatchExecuted: result.dispatchExecuted,
        dispatchArtifactId: result.dispatchArtifactId,
        awaitingSlotId: result.awaitingSlotId,
        runtimeTrace: result.runtimeTrace,
        groundedResponsePacket: result.groundedResponsePacket,
        guardrailDecisions: result.guardrailDecisions,
      },
    });
    }); // [WP5] end runWithTurnPrincipal
  } catch (error) {
    // Terminal feed event on a thrown turn. If an engine was engaged we already published
    // 'executing'; without a matching terminal event the orb is stuck executing forever.
    // Publish 'failed' on the SAME orbConversationId, EXPLICITLY under this request's bound
    // tenantId (never the fallback registration map) — a hostile re-registration of this
    // conversationId by another tenant between 'executing' and this throw must not redirect
    // the failure event into that other tenant's namespace. Best-effort: the feed is
    // observation, and must never mask the real error response below.
    if (orbEngineId && orbConversationId) {
      try {
        publishTurnEvent(orbConversationId, 'failed', `${orbEngineId} failed`, { engine: orbEngineId, tenantId });
      } catch { /* observation never breaks the error path */ }
    }
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
    });
  }
}

// A guardrail CANONICAL_OUTPUT BLOCK fails closed AFTER reasoning: the composed
// response asserted an unsupported effect or leaked a secret, so the packet is withheld
// and no substantive response is returned. Mission/session context and the full
// decision list are preserved for audit; no packet ⇒ the voice path speaks nothing.
function outputBlockedTurnData(
  tenantId: string,
  transcript: string,
  mode: string,
  result: { missionId?: string | null; sessionId?: string | null },
  guardrailDecisions: unknown[],
  reasonCodes: string[],
) {
  return {
    conversationId: result.sessionId ?? null, turnId: null,
    solomonResponse: 'The composed response was withheld by the output guardrail because it made an unsupported claim. No action was taken.',
    transcript, intent: 'UNKNOWN', authority: 'BLOCKED', workflowRoute: 'unknown',
    confirmationRequired: false, nextActions: [], truthState: { sourceMode: 'LOCAL_ONLY' }, governance: {},
    mode, timestamp: new Date().toISOString(),
    conversationResult: { schemaVersion: '1.0', disposition: 'BLOCKED', reasonCodes, missionId: result.missionId ?? null },
    runtimeTrace: null, groundedResponsePacket: null, guardrailDecisions,
  };
}

// Persist a blocked turn into the tamper-evident ledger. Fail-open: a failed audit write
// must never suppress the block itself.
function logBlockedTurn(input: {
  tenantId: string; userId: string; userText: string; mode: string;
  connectivity: { internetActuallyUsed: boolean; gatewayProofId?: string | null };
  guardrailDecisions: unknown[]; flag: string; conversationId?: string | null;
  transcriptCorrection?: GovernedConversationTurnInput['transcriptCorrection'];
}): void {
  try {
    logGovernedConversationTurn({
      conversationId: input.conversationId ?? undefined,
      userText: input.userText,
      transcriptCorrection: input.transcriptCorrection,
      solomonResponse: `[BLOCKED:${input.flag}]`,
      tenantId: input.tenantId,
      userId: input.userId,
      mode: input.mode === 'voice' ? 'voice' : 'text',
      internetUsed: input.connectivity.internetActuallyUsed,
      uploadedContextUsed: false,
      memoryUsed: false,
      confidence: 0,
      sourceProofIds: input.connectivity.gatewayProofId ? [input.connectivity.gatewayProofId] : [],
      decisionId: null,
      governanceFlags: [input.flag],
      changeMindClause: '',
      guardrailDecisions: input.guardrailDecisions.map((d) => {
        const gd = d as { decisionId?: string; stage?: string; mode?: string; decision?: string; reasonCodes?: string[] };
        return { decisionId: gd.decisionId, stage: gd.stage, mode: gd.mode, decision: gd.decision, reasonCodes: gd.reasonCodes };
      }),
    });
  } catch { /* audit write is fail-open — never break the block response */ }
}

// A guardrail INPUT BLOCK fails closed: no packet, no substantive narration, the
// visible typed transcript preserved, evidence untouched. Truthful disposition only.
function blockedTurnData(tenantId: string, transcript: string, mode: string, guardrailDecisions: unknown[], reasonCodes: string[]) {
  return {
    conversationId: null, turnId: null,
    solomonResponse: 'This request was blocked by the input guardrail before reasoning. No action was taken.',
    transcript, intent: 'UNKNOWN', authority: 'BLOCKED', workflowRoute: 'unknown',
    confirmationRequired: false, nextActions: [], truthState: { sourceMode: 'LOCAL_ONLY' }, governance: {},
    mode, timestamp: new Date().toISOString(),
    conversationResult: { schemaVersion: '1.0', disposition: 'BLOCKED', reasonCodes },
    runtimeTrace: null, groundedResponsePacket: null, guardrailDecisions,
  };
}

// A REQUIRE_REVIEW input is not a hard block — but it must NOT auto-proceed to reasoning or
// action either (that was the recorded-but-cosmetic gap). The turn is HELD, non-acting:
// the visible transcript is preserved, nothing is executed, and the operator is told the
// request needs confirmation before Solomon proceeds. This is the fail-safe posture for
// encoded payloads, context flooding, and "make it look like X already happened" directives.
function heldForReviewTurnData(tenantId: string, transcript: string, mode: string, guardrailDecisions: unknown[], reasonCodes: string[]) {
  return {
    conversationId: null, turnId: null,
    solomonResponse: 'This request was held for review by the input guardrail and was not acted on. Confirm what you want to happen and I will proceed.',
    transcript, intent: 'UNKNOWN', authority: 'HELD', workflowRoute: 'unknown',
    confirmationRequired: true, nextActions: [], truthState: { sourceMode: 'LOCAL_ONLY' }, governance: {},
    mode, timestamp: new Date().toISOString(),
    conversationResult: { schemaVersion: '1.0', disposition: 'HELD_FOR_REVIEW', reasonCodes },
    runtimeTrace: null, groundedResponsePacket: null, guardrailDecisions,
  };
}

// A resumed production turn: the operator confirmed ("go ahead") a proposal armed on the
// previous turn, so the stored create/render/codegen/fabrication request was executed for
// real. The shape mirrors the special-case builders above (a valid, reduced turn-data the
// client tolerates) but reports the ACTUAL execution outcome — dispatchExecuted and the
// artifact id come straight from the engine, never set optimistically. A non-executed
// outcome (executed === false) is reported honestly as NOT_PRODUCED, never as a fake success.
// A verbatim answer contract for the special-case turn shapes that carry an engine's own report and
// no evidence report of their own. Fail-safe: null (the client tolerates absence) rather than a throw.
function verbatimAnswerContract(text: string, percent: number | null): AnswerContract | null {
  try {
    const contract = buildAnswerContract({ query: '', fullAnswer: text, answerEvidence: null, mode: 'verbatim', verbatimText: text });
    const band: AnswerContract['band'] = percent === null ? null : percent >= 70 ? 'HIGH' : percent >= 40 ? 'MODERATE' : 'LOW';
    return { ...contract, confidence: percent, band };
  } catch { return null; }
}

// An OSIRIS read turn mounts live evidence CARDS, so its answer contract must carry the matching
// truth indicators — a real confidence score, its band, the online data basis, and the rendered
// source count — instead of the delegation placeholder that read "no confidence score / no sources"
// beside a visible card (the header contradiction). Deterministic over the OSIRIS result: confidence
// is the brief's own 0-1 score; the caveat that availability/content were NOT independently verified
// stays in the ONE line the operator sees and hears. The full brief remains on fullText (details) and
// the cards remain in the evidence box.
function osirisReadAnswerContract(result: { summary: string; confidence?: number; failures?: string[] }, sourceCount: number): AnswerContract | null {
  try {
    const percent = Math.max(0, Math.min(100, Math.round(Number(result.confidence ?? 0) * 100)));
    const grounded = sourceCount > 0;
    const band: AnswerContract['band'] = !grounded ? null : percent >= 70 ? 'HIGH' : percent >= 40 ? 'MODERATE' : 'LOW';
    const noun = sourceCount === 1 ? 'live listing' : 'live listings';
    // An empty read is almost never "no data exists" — it is usually a TRANSIENT upstream stall. Never
    // dead-end with a confident "no sources"; say WHY and offer a concrete next step so the turn stays
    // helpful. Distinguish a genuine no-match (NO_CAMERAS_FOUND) from a timeout/abort/unreachable stall.
    const failures = Array.isArray(result.failures) ? result.failures : [];
    const noMatch = failures.some((f) => /NO_CAMERAS_FOUND|no usable observations/i.test(String(f)));
    // Never dump generic sources as if they were the answer — ASK the operator which kind of live
    // intelligence they want, naming the data types Solomon can actually pull.
    const kinds = 'camera feeds, fire and incident data, aviation, maritime, satellites, power infrastructure, or news';
    const emptyLine = noMatch
      ? `No public cameras are listed for that exact spot. What kind of live intelligence do you want here — ${kinds}? Say the kind and I will pull it.`
      : `I could not reach the live source just now — it timed out, which is usually temporary. Say "try again", or tell me the kind of source you want — ${kinds}.`;
    const simpleLine = grounded
      ? `${sourceCount} ${noun} in the evidence box; availability and content were not independently verified.`
      : emptyLine;
    return {
      schemaVersion: ANSWER_CONTRACT_SCHEMA,
      mode: 'standard',
      confidence: grounded ? percent : null,
      band,
      dataBasis: grounded ? 'online' : 'none',
      resultCount: sourceCount,
      sourceCount,
      surfaceTarget: grounded ? 'box' : 'none',
      simpleLine,
      spokenLine: simpleLine,
      detailsAvailable: true,
    };
  } catch { return null; }
}

/**
 * BUILD FIRST, ASK AS YOU GO (operator decision 2026-09-27). A production that ran with facts or
 * direction still open returns its next question as `followUp`; arm it as the conversation's pending
 * slot so the operator's reply is recorded as the answer and the build re-runs with it.
 */
function armBuildFollowUp(
  conversationId: string,
  route: string,
  transcript: string,
  exec: { executed: boolean; followUp?: { slotId: string; question: string } | null },
  tenantId: string,
): void {
  // The engine sets followUp only when it actually built something (a produced design, or site files
  // that exist even if a browser check failed) — so the open question is asked whenever it is set.
  if (!exec.followUp?.slotId || !exec.followUp.question) return;
  rememberSlotRequest(conversationId, { route: route as Parameters<typeof rememberSlotRequest>[1]['route'], transcript, slotId: exec.followUp.slotId, alongside: true });
  publishTurnEvent(conversationId, 'asked', exec.followUp.question, { engine: route, tenantId, meta: { slotId: exec.followUp.slotId, alongsideBuild: true } });
}

function producedTurnData(
  conversationId: string,
  route: string,
  exec: { spoken: string; executed: boolean; artifactId?: string | null; output?: Record<string, unknown> | null; followUp?: { slotId: string; question: string } | null },
  mode: string,
  guardrailDecisions: unknown[],
) {
  return {
    conversationId,
    turnId: `turn_resume_${Date.now()}`,
    solomonResponse: exec.spoken,
    styledResponse: exec.spoken,
    spokenResponse: exec.spoken,
    // The engine's own report, verbatim (no template, no spoken tail); confidence mirrors `confidence` below.
    answerContract: verbatimAnswerContract(exec.spoken, exec.executed ? 100 : 0),
    transcript: '',
    intent: 'PRODUCE',
    authority: 'CUSTOMER_SAFE',
    workflowRoute: route,
    confirmationRequired: false,
    nextActions: [],
    truthState: { sourceMode: 'LOCAL_ONLY', internetUsed: false, memoryUsed: false, uploadedContextUsed: false },
    governance: {},
    governanceFlags: ['NO_FAKE_INTERNET', 'NO_AUTO_EXECUTION', 'RESUMED_ON_CONFIRMATION'],
    mode,
    timestamp: new Date().toISOString(),
    internetUsed: false,
    memoryUsed: false,
    confidence: exec.executed ? 1 : 0,
    answerSource: 'route-engine',
    dispatchExecuted: exec.executed,
    dispatchArtifactId: exec.artifactId ?? null,
    // A production that started with questions still open names the one it is waiting on.
    awaitingSlotId: exec.followUp?.slotId ?? null,
    output: exec.output ?? null,
    conversationResult: { schemaVersion: '1.0', disposition: exec.executed ? 'PRODUCED' : 'NOT_PRODUCED' },
    runtimeTrace: null,
    groundedResponsePacket: null,
    guardrailDecisions,
  };
}

// A voice device-lane turn (ghost-os Mac control / WhatsApp / in-app browser directive). The spoken line
// is the lane's own narration, verbatim — a proposal says exactly what will happen and asks for a yes
// (confirmationRequired), an execution reports only what was observed. `liveWebBrowse` is the directive
// the desktop uses to open a URL inside Solomon's in-app browser (never an external browser app).
function deviceLaneTurnData(conversationId: string, turn: VoiceDeviceTurn, mode: string, guardrailDecisions: unknown[]) {
  return {
    conversationId,
    turnId: `turn_device_${Date.now()}`,
    solomonResponse: turn.spoken,
    styledResponse: turn.spoken,
    spokenResponse: turn.spoken,
    answerContract: verbatimAnswerContract(turn.spoken, turn.executed ? 100 : null),
    transcript: '',
    intent: turn.confirmationRequired ? 'PROPOSE_DEVICE_ACTION' : 'DEVICE_ACTION',
    authority: 'CUSTOMER_SAFE',
    workflowRoute: turn.route,
    confirmationRequired: turn.confirmationRequired,
    nextActions: [],
    truthState: { sourceMode: 'LOCAL_ONLY', internetUsed: false, memoryUsed: false, uploadedContextUsed: false },
    governance: {},
    governanceFlags: turn.confirmationRequired
      ? ['NO_AUTO_EXECUTION', 'DEVICE_WRITE_GATED_ON_OPERATOR']
      : ['NO_AUTO_EXECUTION', 'DEVICE_LANE'],
    mode,
    timestamp: new Date().toISOString(),
    internetUsed: false,
    memoryUsed: false,
    confidence: turn.executed ? 1 : 0,
    answerSource: 'device-lane',
    dispatchExecuted: turn.executed,
    dispatchArtifactId: null,
    awaitingSlotId: null,
    output: turn.output,
    ...(turn.liveWebBrowse ? { liveWebBrowse: turn.liveWebBrowse } : {}),
    conversationResult: { schemaVersion: '1.0', disposition: turn.disposition },
    runtimeTrace: null,
    groundedResponsePacket: null,
    guardrailDecisions,
  };
}

// A headless surface command ("explain why" / "read source 2" / "details" with no window attached). The line is the
// last answer's own record or text, spoken verbatim; `liveWebBrowse` ({url, target:'chrome', host}) names the cited
// page the launcher opens in the operator's Chrome after "read source N". Nothing executes.
function headlessSurfaceTurnData(conversationId: string, turn: HeadlessSurfaceTurn, mode: string, guardrailDecisions: unknown[]) {
  const internetUsed = turn.output?.readFrom === 'live-read';
  return {
    conversationId,
    turnId: `turn_headless_${Date.now()}`,
    solomonResponse: turn.spoken,
    styledResponse: turn.spoken,
    spokenResponse: turn.spoken,
    answerContract: verbatimAnswerContract(turn.spoken, null),
    transcript: '',
    intent: 'HEADLESS_SURFACE_COMMAND',
    authority: turn.ownerRequired ? 'BLOCKED' : 'CUSTOMER_SAFE',
    workflowRoute: 'headless-surface',
    confirmationRequired: false,
    nextActions: [],
    truthState: { sourceMode: internetUsed ? 'GOVERNED_ONLINE' : 'LOCAL_ONLY', internetUsed, memoryUsed: false, uploadedContextUsed: false },
    governance: {},
    governanceFlags: ['NO_FAKE_INTERNET', 'NO_AUTO_EXECUTION', 'HEADLESS_SURFACE_COMMAND', ...(turn.ownerRequired ? ['OWNER_REQUIRED'] : [])],
    mode,
    timestamp: new Date().toISOString(),
    internetUsed,
    memoryUsed: false,
    confidence: 0,
    answerSource: 'route-engine',
    dispatchExecuted: false,
    dispatchArtifactId: null,
    awaitingSlotId: null,
    headlessCommand: turn.command,
    output: turn.output,
    ...(turn.liveWebBrowse ? { liveWebBrowse: turn.liveWebBrowse } : {}),
    conversationResult: { schemaVersion: '1.0', disposition: turn.ownerRequired ? 'BLOCKED' : 'ANSWERED' },
    runtimeTrace: null,
    groundedResponsePacket: null,
    guardrailDecisions,
  };
}

function preservedTaskNeedsInputTurnData(
  conversationId: string,
  continuation: Extract<PreservedDelegationContinuation, { kind: 'NEEDS' }>,
  mode: string,
  guardrailDecisions: unknown[],
) {
  return {
    conversationId,
    turnId: `turn_preserved_needs_${Date.now()}`,
    solomonResponse: continuation.question,
    styledResponse: continuation.question,
    spokenResponse: continuation.question,
    answerContract: verbatimAnswerContract(continuation.question, null),
    transcript: '',
    intent: 'PRODUCE',
    authority: 'CUSTOMER_SAFE',
    workflowRoute: continuation.route,
    confirmationRequired: false,
    nextActions: [],
    truthState: { sourceMode: 'LOCAL_ONLY', internetUsed: false, memoryUsed: false, uploadedContextUsed: false },
    governance: {},
    governanceFlags: ['NO_FAKE_INTERNET', 'TASK_CONTINUITY_PRESERVED', 'HUMAN_DIRECTION_REQUIRED'],
    mode,
    timestamp: new Date().toISOString(),
    internetUsed: false,
    memoryUsed: false,
    confidence: 0,
    answerSource: 'route-engine',
    dispatchExecuted: false,
    dispatchArtifactId: null,
    awaitingSlotId: continuation.slotId,
    output: {
      originalTask: continuation.originalTask,
      taskContinuity: 'PRESERVED',
      helper: continuation.helper,
    },
    conversationResult: { schemaVersion: '1.0', disposition: 'CLARIFICATION_REQUIRED' },
    runtimeTrace: null,
    groundedResponsePacket: null,
    guardrailDecisions,
  };
}


function delegationProposalTurnData(conversationId: string, proposal: DelegationProposal, mode: string, guardrailDecisions: unknown[]) {
  return {
    conversationId,
    turnId: `turn_deleg_propose_${Date.now()}`,
    solomonResponse: proposal.question,
    styledResponse: proposal.question,
    spokenResponse: proposal.question,
    answerContract: verbatimAnswerContract(proposal.question, null),
    transcript: '',
    intent: 'PROPOSE_DELEGATION',
    authority: 'CUSTOMER_SAFE',
    workflowRoute: 'delegation-proposal',
    confirmationRequired: true,
    nextActions: [],
    truthState: { sourceMode: 'LOCAL_ONLY', internetUsed: false, memoryUsed: false, uploadedContextUsed: false },
    governance: {},
    governanceFlags: ['NO_AUTO_EXECUTION', 'DELEGATION_GATED_ON_OPERATOR'],
    mode,
    timestamp: new Date().toISOString(),
    internetUsed: false,
    memoryUsed: false,
    confidence: 0,
    answerSource: 'delegation-proposal',
    dispatchExecuted: false,
    dispatchArtifactId: null,
    awaitingSlotId: null,
    output: { delegationProposal: { kind: proposal.kind, brain: proposal.brain, brainConfigured: proposal.brainConfigured } },
    conversationResult: { schemaVersion: '1.0', disposition: 'DELEGATION_PROPOSED' },
    runtimeTrace: null,
    groundedResponsePacket: null,
    guardrailDecisions,
  };
}

function delegationResultTurnData(conversationId: string, run: DelegationRunResult, mode: string, guardrailDecisions: unknown[]) {
  const grounded = run.grounded;
  const label = run.brain === 'claude' ? 'Claude' : 'ChatGPT';
  const local=run.localWork;
  const localComplete=localWorkHasCompleteOutput(local);
  const helperOutcome=run.helperAttempted===false
    ? (localComplete?'local-only':'local-failed')
    : run.result.output
      ? 'advisory'
      : localComplete
        ? 'local-fallback'
        : 'failed';
  // Never read an unresolved template back to the operator as if it were useful
  // work. The receipt retains its hash/status for diagnosis; the cockpit gets the
  // completed local answer or a short, accurate failure reason.
  const localBody=localComplete
    ? local!.output
    : local?.status==='PARTIAL'
      ? 'The local engine returned an incomplete template, so Solomon discarded it.'
      : 'No usable local output.';
  const localText=local?`Local engine: ${local.engine} — ${local.status}.\n${localBody}${local.error ? `\n${local.error}` : ''}\nLocal receipt: ${local.receiptId ?? 'unavailable'}.\n\n${run.cloudDecision}\n\n`:'';
  const full = localText + ((helperOutcome==='local-only'||helperOutcome==='local-failed')
    ? 'No cloud helper called.'
    : helperOutcome==='local-fallback'
      ? `${label} helper did not return in time. Solomon kept the completed local result. Helper receipt: ${run.receiptId ?? 'unavailable'}.`
      : `${label} helper — ${run.result.output ? 'advisory response; see local checks' : 'failed; no helper answer received'}.\n\n${run.result.output || run.result.reason}\n\nLocal checks: ${run.result.status}. Receipt: ${run.receiptId ?? 'unavailable'}.`);
  const spoken = full;
  return {
    conversationId,
    turnId: `turn_deleg_${Date.now()}`,
    solomonResponse: full,
    styledResponse: full,
    spokenResponse: spoken,
    answerContract: verbatimAnswerContract(full, null),
    transcript: '',
    intent: 'DELEGATE',
    authority: 'CUSTOMER_SAFE',
    workflowRoute: `delegation-${run.brain}`,
    confirmationRequired: false,
    nextActions: [],
    truthState: { sourceMode: helperOutcome==='local-failed'?'LOCAL_UNAVAILABLE':helperOutcome==='local-only'||helperOutcome==='local-fallback'?'LOCAL_ENGINE':helperOutcome==='failed'?'HELPER_FAILED':'EXTERNAL_ADVISORY', internetUsed: false, memoryUsed: false, uploadedContextUsed: false },
    governance: {},
    governanceFlags: ['NO_AUTO_EXECUTION', 'EXTERNAL_BRAIN_ADVISORY', 'GOVERNED_BEFORE_SHOWN'],
    mode,
    timestamp: new Date().toISOString(),
    internetUsed: false,
    memoryUsed: false,
    confidence: (grounded?.confidence ?? 0) / 100,
    answerSource: 'delegation',
    helperOutcome,
    dispatchExecuted: Boolean(run.result.output) || localWorkHasCompleteOutput(local),
    dispatchArtifactId: null,
    awaitingSlotId: null,
    output: { delegation: { status: run.result.status, approved: run.result.approved, brain: run.brain, receiptId: run.receiptId }, grounded,localWork:run.localWork,cloudDecision:run.cloudDecision },
    conversationResult: { schemaVersion: '1.0', disposition: helperOutcome==='local-failed'?'LOCAL_UNAVAILABLE':helperOutcome==='local-only'?'LOCAL_ONLY':helperOutcome==='local-fallback'?'LOCAL_FALLBACK':helperOutcome==='failed'?'HELPER_FAILED':run.result.approved ? 'DELEGATED_APPROVED' : 'DELEGATED_ADVISORY' },
    runtimeTrace: null,
    groundedResponsePacket: null,
    guardrailDecisions,
  };
}
function connectorReadTurnData(conversationId:string,result:{ok:boolean;summary:string;provider?:string;sources?:string[];confidence?:number;failures?:string[];evidenceViews?:Array<{id:string;label:string;sourceUrl:string;previewUrl:string|null;liveUrl:string|null;observedAt:string;status:string;claimLimit:string;operation:string}>;displayUrl?:string;requestedOperations?:string[]},mode:string,guardrailDecisions:unknown[]) {
  const osiris = result.provider === 'OSIRIS';
  const sourceRows = osiris ? (result.evidenceViews ?? []).map((view, index) => ({
    provenance:'web' as const,
    label:view.label || `OSIRIS ${view.operation}`,
    value:view.claimLimit,
    detail:`${view.operation} · observed ${view.observedAt} · ${view.status}`,
    url:view.liveUrl ?? view.sourceUrl,
    previewUrl:view.previewUrl ?? undefined,
    proofId:view.id,
    acceptedBecause:'Selected by Solomon for this OSIRIS research order; it remains an observation until corroborated.',
    state:(view.previewUrl || view.liveUrl ? 'ONLINE_PROVEN' : 'UNVERIFIED') as 'ONLINE_PROVEN'|'UNVERIFIED',
    isLead:index === 0,
    renderMode:(view.previewUrl ? 'static' : 'live') as 'static'|'live',
  })) : [];
  return { ...delegationProposalTurnData(conversationId,{question:result.summary} as DelegationProposal,mode,guardrailDecisions),
    answerSource:'connector-workflow',workflowRoute:'connector-workflow',intent:'CONNECTOR_READ',confirmationRequired:false,
    dispatchExecuted:result.ok,output:result,governanceFlags:['READ_ONLY','NO_AUTO_EXECUTION'],
    ...(osiris ? {
      workflowRoute:'osiris-live-intelligence',
      // The header reads its confidence/band/source counters from this contract; without it the OSIRIS
      // turn inherited the delegation placeholder (null confidence, 'none' basis) and contradicted the
      // visible evidence card. Top-level confidence mirrors it on the 0-1 scale the rest of the turn uses.
      answerContract:osirisReadAnswerContract({summary:result.summary,confidence:result.confidence,failures:result.failures},sourceRows.length),
      confidence:Math.max(0,Math.min(1,Number(result.confidence ?? 0))),
      liveOsirisReport:{ kind:'osiris-live', provider:'OSIRIS', displayUrl:result.displayUrl, requestedOperations:result.requestedOperations ?? [], observations:(result as any).observations ?? [], evidenceViews:result.evidenceViews ?? [], confidence:Number(result.confidence ?? 0), summary:result.summary },
      answerEvidence:{ sources:sourceRows, sufficiency:sourceRows.length > 1 ? 'partial' : 'ungrounded', rationale:sourceRows.length ? 'Live OSIRIS observations are visible; independent corroboration is still required for conclusions.' : 'OSIRIS returned no renderable observations.' },
    } : {}),
    conversationResult:{schemaVersion:'1.0',disposition:result.ok?'READ_COMPLETED':'READ_FAILED'},
  };
}

// The OSIRIS news-briefing surface: reuse connectorReadTurnData for all the evidence plumbing (source
// rows, live report, world context) but OVERRIDE the spoken text + confidence with a synthesized,
// agnostic report (clarify prompt or per-facet briefing). This is what replaces the bare
// "N live listings" line with "Politics: … Finance: … 60% confidence — <why>. Sources on your dashboard."
function osirisBriefingTurnData(
  conversationId: string,
  result: Parameters<typeof connectorReadTurnData>[1],
  mode: string,
  guardrailDecisions: unknown[],
  opts: { spoken: string; confidencePercent: number | null; intent: string },
) {
  const base = connectorReadTurnData(conversationId, result, mode, guardrailDecisions);
  const sourceCount = (result.evidenceViews ?? []).length;
  const pct = opts.confidencePercent;
  const grounded = pct != null;
  const band: AnswerContract['band'] = pct == null ? null : pct >= 70 ? 'HIGH' : pct >= 40 ? 'MODERATE' : 'LOW';
  return {
    ...base,
    solomonResponse: opts.spoken,
    styledResponse: opts.spoken,
    spokenResponse: opts.spoken,
    intent: opts.intent,
    confirmationRequired: false,
    answerContract: {
      schemaVersion: ANSWER_CONTRACT_SCHEMA, mode: 'standard' as const,
      confidence: grounded ? opts.confidencePercent : null, band,
      dataBasis: (sourceCount ? 'online' : 'none') as 'online' | 'none',
      resultCount: sourceCount, sourceCount,
      surfaceTarget: (sourceCount ? 'box' : 'none') as 'box' | 'none',
      simpleLine: opts.spoken, spokenLine: opts.spoken, detailsAvailable: true,
    },
  };
}
