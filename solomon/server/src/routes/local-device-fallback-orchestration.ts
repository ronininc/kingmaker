import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import express from 'express';
import { requireRoles } from '../runtime/account-auth.js';
import {
  sharedLocalDeviceFallbackRuntime as runtime,
  LOCAL_DEVICE_FALLBACK_CONTRACT,
  requestedChannelIsUnsupported,
} from '../runtime/local-device-fallback-orchestration.js';

// Local-device fallback orchestration API.
//
// Mounted behind authSessionMiddleware. The mutating endpoints (proposals /
// approve / execute) additionally require ROOT — a send path must never be
// reachable without an authenticated ROOT operator. Everything fails closed;
// nothing is sent in the background.
export const localDeviceFallbackOrchestrationRouter = express.Router();
localDeviceFallbackOrchestrationRouter.use(express.json({ limit: '1mb' }));
const rootOnly = requireRoles(['ROOT']);

const truth = {
  connectorFailCloseStillTrue: true,
  fallbackIsSeparateGovernedProposalPath: true,
  userMustApproveAlternativeChannel: true,
  noBackgroundSending: true,
  allowlistedAppsOnly: true,
  noSilentRecipientSubstitution: true,
  noHiddenAppControl: true,
  auditRequired: true,
  noFakeReadiness: true,
};
const tenant = (req: express.Request) => String(req.header('x-tenant-id') ?? req.query.tenantId ?? req.body?.tenantId ?? LOCAL_PRIMARY_TENANT);

function safe<T>(res: express.Response, fn: () => T, status = 200) {
  try { res.status(status).json({ ok: true, ...truth, data: fn() }); }
  catch (error) { res.status(400).json({ ok: false, ...truth, noBackgroundSending: true, error: error instanceof Error ? error.message : 'LOCAL_DEVICE_FALLBACK_FAILED' }); }
}

localDeviceFallbackOrchestrationRouter.get('/contract', (_req, res) => res.json({ ok: true, ...truth, data: LOCAL_DEVICE_FALLBACK_CONTRACT }));

localDeviceFallbackOrchestrationRouter.get('/readiness', (req, res) => safe(res, () => runtime.readiness(tenant(req))));

localDeviceFallbackOrchestrationRouter.get('/audits', (req, res) => safe(res, () => runtime.listAudits(tenant(req))));

localDeviceFallbackOrchestrationRouter.get('/proposals', (req, res) => safe(res, () => runtime.listProposals(tenant(req))));

// Discover governed alternatives for an unsupported channel. Fails closed if the
// requested channel is actually supported (use the connector path instead).
localDeviceFallbackOrchestrationRouter.post('/discover', (req, res) => safe(res, () => {
  const requestedChannel = String(req.body?.requestedChannel ?? '');
  if (!requestedChannelIsUnsupported(requestedChannel)) {
    throw new Error('CHANNEL_IS_SUPPORTED_USE_CONNECTOR_PATH');
  }
  return runtime.discover({
    tenantId: tenant(req),
    requestedChannel,
    requestedAction: req.body?.requestedAction ? String(req.body.requestedAction) : undefined,
    requestedRecipientText: req.body?.requestedRecipientText ? String(req.body.requestedRecipientText) : undefined,
    requestedMessageText: req.body?.requestedMessageText ? String(req.body.requestedMessageText) : undefined,
  });
}));

// Create a governed proposal for a chosen app/channel (ROOT — this begins the
// send path). Requires an explicit recipient (no silent substitution).
localDeviceFallbackOrchestrationRouter.post('/proposals', rootOnly, (req, res) => safe(res, () => runtime.createProposal({
  tenantId: tenant(req),
  candidateId: String(req.body?.candidateId ?? ''),
  appId: String(req.body?.appId ?? ''),
  recipient: String(req.body?.recipient ?? ''),
  messageBody: String(req.body?.messageBody ?? ''),
}), 201));

// Approve the alternative channel (ROOT).
localDeviceFallbackOrchestrationRouter.post('/proposals/:id/approve', rootOnly, (req, res) => safe(res, () => runtime.approve({
  tenantId: tenant(req), proposalId: req.params.id, operatorApprovedChannel: req.body?.operatorApprovedChannel === true,
})));

// Execute (ROOT). Fails closed to proposal-only unless a real adapter is proven.
localDeviceFallbackOrchestrationRouter.post('/proposals/:id/execute', rootOnly, (req, res) => safe(res, () => runtime.execute({
  tenantId: tenant(req), proposalId: req.params.id, operatorConfirmed: req.body?.operatorConfirmed === true,
})));

localDeviceFallbackOrchestrationRouter.post('/test/reset', (_req, res) => {
  if (process.env.NODE_ENV !== 'test') return res.status(403).json({ ok: false, error: 'TEST_ONLY' });
  runtime.resetForTests();
  res.json({ ok: true, ...truth, data: { reset: true } });
});
