import { Router, type Request, type Response } from 'express';
import { requireTenantIdFromRequest, requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import { getLatestEvidencePacket, listVoiceEvents, listVoiceSessions, persistVoiceRuntimeEvent } from '../storage/evidence-runtime.js';
import { readDigitalTwinProjectRecord, recordDigitalTwinProjectActivity } from '../runtime/digital-twin-engine.js';

export const voiceRuntimeRouter = Router();

// GET read routes (diagnostics / status / sessions) are POLLED by the UI, often with NO tenantId — the
// local owner's own device asking about its own voice runtime. Binding them to the guest tenant 'primary'
// via requireBoundTenantIdFromRequest makes that poll a 200 instead of a 500 TENANT_ACCESS_DENIED that
// surfaced as "voice needs attention". A caller that DOES pass a mismatched ?tenantId is still refused
// (403) — you can never read another tenant's voice runtime. Returns null (after sending the 403) when
// denied, so the handler must stop. POST / mutation routes stay strict (requireTenantIdFromRequest).
function resolveVoiceReadTenant(req: Request, res: Response): string | null {
  try {
    return requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: LOCAL_PRIMARY_TENANT });
  } catch (error) {
    sendTenantAccessDenied(res, error);
    return null;
  }
}

const ALLOWED_GOVERNED_VOICE_ROUTES = new Set(['ChatConsole.handleSend', '/api/runtime/execute', '/api/evaluate']);

interface VoiceProofRejectionDiagnostics {
  totalRejected: number;
  rejectedByReason: Record<string, number>;
  lastRejectedAt: string | null;
  lastReason: string | null;
  routeValidationFailures: number;
  missingTranscriptHashCount: number;
  invalidProjectTwinCount: number;
  malformedRouteCount: number;
  rawAudioStored: false;
  rawTranscriptStored: false;
  providerTokenRequired: false;
  noAutoExecution: true;
  directLlmBrowsingAllowed: false;
  hiddenInternetCallsAllowed: false;
}

const voiceProofRejectionDiagnostics = new Map<string, VoiceProofRejectionDiagnostics>();

function emptyVoiceProofRejectionDiagnostics(): VoiceProofRejectionDiagnostics {
  return {
    totalRejected: 0,
    rejectedByReason: {},
    lastRejectedAt: null,
    lastReason: null,
    routeValidationFailures: 0,
    missingTranscriptHashCount: 0,
    invalidProjectTwinCount: 0,
    malformedRouteCount: 0,
    rawAudioStored: false,
    rawTranscriptStored: false,
    providerTokenRequired: false,
    noAutoExecution: true,
    directLlmBrowsingAllowed: false,
    hiddenInternetCallsAllowed: false,
  };
}

function recordVoiceProofRejection(tenantId: string, reason: string): VoiceProofRejectionDiagnostics {
  const current = voiceProofRejectionDiagnostics.get(tenantId) ?? emptyVoiceProofRejectionDiagnostics();
  const next: VoiceProofRejectionDiagnostics = {
    ...current,
    totalRejected: current.totalRejected + 1,
    rejectedByReason: { ...current.rejectedByReason, [reason]: (current.rejectedByReason[reason] ?? 0) + 1 },
    lastRejectedAt: new Date().toISOString(),
    lastReason: reason,
    routeValidationFailures: current.routeValidationFailures + (reason === 'GOVERNED_ROUTE_INVALID' ? 1 : 0),
    missingTranscriptHashCount: current.missingTranscriptHashCount + (reason === 'VOICE_TRANSCRIPT_HASH_REQUIRED' ? 1 : 0),
    invalidProjectTwinCount: current.invalidProjectTwinCount + (reason === 'PROJECT_TWIN_NOT_FOUND' ? 1 : 0),
    malformedRouteCount: current.malformedRouteCount + (reason === 'GOVERNED_ROUTE_INVALID' ? 1 : 0),
    rawAudioStored: false,
    rawTranscriptStored: false,
    providerTokenRequired: false,
    noAutoExecution: true,
    directLlmBrowsingAllowed: false,
    hiddenInternetCallsAllowed: false,
  };
  voiceProofRejectionDiagnostics.set(tenantId, next);
  return next;
}

function voiceProofError(res: Response, tenantId: string, status: number, error: string, message: string, extra: Record<string, unknown> = {}) {
  const diagnostics = recordVoiceProofRejection(tenantId, error);
  return res.status(status).json({
    ok: false,
    error,
    message,
    data: {
      rawAudioStored: false,
      providerTokenRequired: false,
      noAutoExecution: true,
      noHiddenInternetCall: true,
      directLlmBrowsingAllowed: false,
      persisted: false,
      activityAttached: false,
      diagnostics: {
        totalRejected: diagnostics.totalRejected,
        lastReason: diagnostics.lastReason,
        lastRejectedAt: diagnostics.lastRejectedAt,
      },
      ...extra,
    },
  });
}

function normalizedProofPacket(body: Record<string, unknown>): Record<string, unknown> {
  const transcriptHash = typeof body.transcriptHash === 'string' ? body.transcriptHash : '';
  return {
    transcriptHash,
    transcriptLength: Number(body.transcriptLength ?? 0),
    transcriptSource: typeof body.transcriptSource === 'string' ? body.transcriptSource : 'MANUAL_VOICE',
    rawAudioStored: false,
    providerTokenRequired: false,
    wakeBufferProcessed: Boolean(body.wakeBufferProcessed),
    captureAdapterStatus: typeof body.captureAdapterStatus === 'string' ? body.captureAdapterStatus : 'MANUAL_READY',
    vadAdapterStatus: typeof body.vadAdapterStatus === 'string' ? body.vadAdapterStatus : 'MANUAL_PROOF_REQUIRED',
    sttAdapterStatus: typeof body.sttAdapterStatus === 'string' ? body.sttAdapterStatus : 'MANUAL_READY',
    governedRoute: typeof body.governedRoute === 'string' ? body.governedRoute : 'ChatConsole.handleSend',
    submittedAt: typeof body.submittedAt === 'string' ? body.submittedAt : new Date().toISOString(),
    governedRequestId: typeof body.governedRequestId === 'string' ? body.governedRequestId : undefined,
    projectTwinId: typeof body.projectTwinId === 'string' ? body.projectTwinId : undefined,
    truthEnvelopeId: typeof body.truthEnvelopeId === 'string' ? body.truthEnvelopeId : undefined,
    noAutoExecution: true,
    noHiddenInternetCall: true,
    directLlmBrowsingAllowed: false,
    auditAttachmentStatus: 'PERSISTED_TO_VOICE_RUNTIME_EVENT',
    projectTwinActivityStatus: typeof body.projectTwinId === 'string' ? 'ATTACHED_TO_PROJECT_TWIN_ACTIVITY' : 'NO_PROJECT_TWIN_RETURNED',
  };
}

voiceRuntimeRouter.post('/proofs', (req, res) => {
  let tenantId: string;
  try {
    tenantId = requireTenantIdFromRequest(req, { includeBody: true });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    throw error;
  }
  const body = req.body ?? {};
  const transcriptHash = typeof body.transcriptHash === 'string' ? body.transcriptHash.trim() : '';
  if (!transcriptHash) {
    return voiceProofError(res, tenantId, 400, 'VOICE_TRANSCRIPT_HASH_REQUIRED', 'Voice transcript proof requires a transcriptHash before persistence.');
  }
  if (typeof body.governedRoute !== 'string' || !ALLOWED_GOVERNED_VOICE_ROUTES.has(body.governedRoute)) {
    return voiceProofError(res, tenantId, 400, 'GOVERNED_ROUTE_INVALID', 'Voice transcript proof must use a canonical governed route.');
  }
  const userId = typeof body.userId === 'string' && body.userId.trim() ? body.userId : 'local-user';
  const requestedProjectTwinId = typeof body.projectTwinId === 'string' && body.projectTwinId.trim() ? body.projectTwinId.trim() : '';
  const projectTwinRecord = requestedProjectTwinId
    ? readDigitalTwinProjectRecord({ tenantId, userId, twinId: requestedProjectTwinId })
    : null;
  if (requestedProjectTwinId && !projectTwinRecord) {
    return voiceProofError(res, tenantId, 422, 'PROJECT_TWIN_NOT_FOUND', 'Voice transcript proof supplied a projectTwinId that is not available in this runtime.', { projectTwinActivityStatus: 'PROJECT_TWIN_NOT_FOUND', projectTwinId: requestedProjectTwinId });
  }
  const proofPacket = normalizedProofPacket(body);
  const sessionId = typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId : `voice-proof-${proofPacket.transcriptHash || 'manual'}`;
  persistVoiceRuntimeEvent({
    session_id: sessionId,
    tenant_id: tenantId,
    conversation_id: typeof body.conversationId === 'string' ? body.conversationId : null,
    turn_index: Number(body.turnIndex ?? 0),
    previous_state: 'transcript_reviewed',
    next_state: 'governance_submitted',
    event: 'VOICE_TRANSCRIPT_GOVERNED_SUBMIT',
    reason: 'Voice transcript proof is attached to governance/audit metadata. Raw audio is discarded by default.',
    timestamp: String(proofPacket.submittedAt),
    evidence_packet_id: typeof body.truthEnvelopeId === 'string' ? body.truthEnvelopeId : null,
    dashboard_id: 'voice-runtime',
    user_visible_message: 'Voice transcript proof is attached to governance/audit metadata. Raw audio is discarded by default.',
    runtime_context: { voiceTranscriptProofPacket: proofPacket, noExternalProviderTokenRequired: true, noRawAudioPersisted: true },
  });
  if (projectTwinRecord && requestedProjectTwinId) {
    recordDigitalTwinProjectActivity({
      tenantId,
      userId,
      twinId: requestedProjectTwinId,
      action: 'VOICE_TRANSCRIPT_GOVERNED_SUBMIT',
      detail: `Voice transcript ${proofPacket.transcriptHash} routed through ${proofPacket.governedRoute}; rawAudioStored=false; providerTokenRequired=false; noAutoExecution=true`,
    });
  }
  res.json({ ok: true, data: { persisted: true, proofPacket, activityEvent: 'VOICE_TRANSCRIPT_GOVERNED_SUBMIT', rawAudioStored: false, providerTokenRequired: false } });
});


voiceRuntimeRouter.get('/proofs/diagnostics', (req, res) => {
  const tenantId = resolveVoiceReadTenant(req, res);
  if (tenantId === null) return;
  const diagnostics = voiceProofRejectionDiagnostics.get(tenantId) ?? emptyVoiceProofRejectionDiagnostics();
  const acceptedProofCount = listVoiceSessions(tenantId)
    .flatMap((session) => listVoiceEvents(tenantId, session.session_id, 100))
    .filter((event) => event.event === 'VOICE_TRANSCRIPT_GOVERNED_SUBMIT').length;
  res.json({
    ok: true,
    data: {
      acceptedProofCount,
      ...diagnostics,
      storage: 'RUNTIME_AGGREGATE_ONLY',
      diagnosticsTruth: 'Rejected voice proof packets are counted for audit diagnostics only. Raw audio, raw transcript text, provider tokens, and malformed payload bodies are not stored.',
      projectTwinMutationBoundary: 'Rejected packets do not mutate Project Twin activity and do not create Project Twins.',
    },
  });
});

voiceRuntimeRouter.get('/proofs', (req, res) => {
  const tenantId = resolveVoiceReadTenant(req, res);
  if (tenantId === null) return;
  const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : null;
  const events = sessionId
    ? listVoiceEvents(tenantId, sessionId, 100)
    : listVoiceSessions(tenantId).flatMap((session) => listVoiceEvents(tenantId, session.session_id, 20));
  const proofs = events
    .filter((event) => event.event === 'VOICE_TRANSCRIPT_GOVERNED_SUBMIT')
    .map((event) => event.runtime_context?.voiceTranscriptProofPacket ?? null)
    .filter(Boolean);
  res.json({ ok: true, data: { proofs, persistence: proofs.length ? 'PERSISTED_TO_VOICE_RUNTIME_EVENT' : 'Voice transcript proof persistence is not exposed by this runtime surface.' } });
});

voiceRuntimeRouter.post('/events', (req, res) => {
  let tenantId: string;
  try {
    tenantId = requireTenantIdFromRequest(req, { includeBody: true });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    throw error;
  }
  const body = req.body ?? {};
  persistVoiceRuntimeEvent({
    session_id: String(body.session_id),
    tenant_id: tenantId,
    conversation_id: typeof body.conversation_id === 'string' ? body.conversation_id : null,
    turn_index: Number(body.turn_index ?? 0),
    previous_state: String(body.previous_state ?? 'idle'),
    next_state: String(body.next_state ?? 'idle'),
    event: String(body.event ?? 'unknown'),
    reason: String(body.reason ?? ''),
    timestamp: String(body.timestamp ?? new Date().toISOString()),
    error_code: typeof body.error_code === 'string' ? body.error_code : null,
    recovery_action: typeof body.recovery_action === 'string' ? body.recovery_action : null,
    evidence_packet_id: typeof body.evidence_packet_id === 'string' ? body.evidence_packet_id : null,
    dashboard_id: typeof body.dashboard_id === 'string' ? body.dashboard_id : null,
    user_visible_message: typeof body.user_visible_message === 'string' ? body.user_visible_message : null,
    runtime_context: typeof body.runtime_context === 'object' && body.runtime_context ? body.runtime_context : {},
  });
  res.json({ ok: true, data: { persisted: true } });
});

voiceRuntimeRouter.get('/sessions', (req, res) => {
  const tenantId = resolveVoiceReadTenant(req, res);
  if (tenantId === null) return;
  res.json({ ok: true, data: listVoiceSessions(tenantId) });
});

voiceRuntimeRouter.get('/sessions/:sessionId', (req, res) => {
  const tenantId = resolveVoiceReadTenant(req, res);
  if (tenantId === null) return;
  const events = listVoiceEvents(tenantId, req.params.sessionId, 20);
  const latest = events[0] ?? null;
  res.json({ ok: true, data: { sessionId: req.params.sessionId, latest, events, stuckStateWarning: latest ? ['listening', 'thinking', 'speaking', 'transcribing'].includes(latest.next_state) && Date.now() - Date.parse(latest.timestamp) > 120000 : false } });
});

voiceRuntimeRouter.get('/sessions/:sessionId/events', (req, res) => {
  const tenantId = resolveVoiceReadTenant(req, res);
  if (tenantId === null) return;
  res.json({ ok: true, data: listVoiceEvents(tenantId, req.params.sessionId, 100) });
});

voiceRuntimeRouter.get('/sessions/:sessionId/latest-evidence', (req, res) => {
  const tenantId = resolveVoiceReadTenant(req, res);
  if (tenantId === null) return;
  res.json({ ok: true, data: getLatestEvidencePacket(tenantId, req.params.sessionId) });
});
