
// SOLOMON_EXTERNAL_PROVIDER_READINESS_PATCH_V1
function solomonExternalProviderReadinessPatch() {
  return getExternalProviderReadiness();
}

import { getExternalProviderReadiness } from '../runtime/external-provider-readiness.js';
import { Router, type Request, type Response } from 'express';
import { getConfiguredConnectors, getConnectorHealthById } from '../providers/provider-registry.js';
import { resolveExecutionMode } from '../runtime/action-authority.js';
import { resolveRuntimeSurface } from '../runtime/runtime-surface.js';
import { resolveRuntimeSystemState } from '../runtime/system-state.js';
import {
  acceptTerms,
  acknowledgeSealKeyNotice,
  completeOnboarding,
  getFirstRunState,
  getSealKeyNoticeState,
  markInstalled,
  revealSealKeyFolder,
} from '../storage/first-run.js';
import { authSessionMiddleware, requireRoles } from '../runtime/account-auth.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { appendAuditEvent } from '../storage/db.js';
import { streamSnapshots } from '../runtime/snapshot-event-stream.js';

export const onboardingRouter = Router();

export async function buildFirstRunStatusForMerchant() {
  const state = getFirstRunState();
  const runtimeState = await resolveRuntimeSystemState();

  return {
    state,
    runtimeSurface: resolveRuntimeSurface(),
    operatorAuth: runtimeState.operatorAuth,
    licenseActivation: runtimeState.licenseActivation,
    diagnosticStatus: runtimeState.diagnosticStatus,
    licenseState: runtimeState.licenseActivation.activationState,
    diagnosticMode: runtimeState.diagnosticStatus.diagnosticMode,
    diagnosticExpiresAt: runtimeState.diagnosticStatus.diagnosticExpiresAt,
    systemMode: runtimeState.systemMode,
    executionMode: resolveExecutionMode(process.env.SOLOMON_EXECUTION_MODE),
    externalConnectorReady: runtimeState.connectorSummary.externalConnectorReady,
    connectorReadiness: runtimeState.connectorSummary.readiness,
    readinessPlain: runtimeState.connectorSummary.readinessPlain,
    pendingExternalValidationReason: runtimeState.connectorSummary.pendingExternalValidationReason,
    // Where this device's sealing key lives and that it must be backed up — the same notice
    // `npm run setup` prints, shown in the first-run UI until the owner acknowledges it.
    sealKeyNotice: getSealKeyNoticeState(),
  };
}

async function validateActivatedConnector(connectorId: string): Promise<void> {
  const connectors = await getConfiguredConnectors();
  const connector = connectors.find((entry) => entry.id === connectorId);
  if (!connector) {
    throw new Error(`FAIL_CLOSED: Connector not found: ${connectorId}`);
  }
  if (!connector.enabled) {
    throw new Error(`FAIL_CLOSED: Connector is not enabled: ${connectorId}`);
  }
  if (connector.type === 'local' || connector.connectorType === 'internal_service') {
    throw new Error('FAIL_CLOSED: Local-only connectors cannot complete first service onboarding.');
  }

  const healthById = await getConnectorHealthById(connectors);
  const health = healthById.get(connectorId);
  if (!health || health.state !== 'ACTIVE') {
    throw new Error(`FAIL_CLOSED: Connector is not healthy enough to activate onboarding: ${connectorId}`);
  }
}

onboardingRouter.get(['/', '/status'], async (_req: Request, res: Response) => {
  try {
    return res.json({ ok: true, data: await buildFirstRunStatusForMerchant() });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

// FIRST-LAUNCH PLAN — read-only host facts + hardware-elastic auto-config the first-run
// UI consumes to render the detected tier, any below-standard warning, and the sequential
// pre-launch knowledge-base install list. Public like /status (harmless host facts, no
// secrets), so the sovereign local owner sees it before a ROOT session exists.
onboardingRouter.get('/launch-plan', async (_req: Request, res: Response) => {
  try {
    const { computeLiveFirstLaunchPlan } = await import('../runtime/first-launch-live.js');
    return res.json({ ok: true, data: await computeLiveFirstLaunchPlan() });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

// LOCAL BRAIN — what the "Install Solomon" step checks before it advances: Ollama reachable + the tier chat model
// installed (the sovereign Ollama readiness), the missing device-tier models, the running pull's progress, and plain
// per-platform steps to start Ollama (the server has no helper that starts it). Public like /status and /launch-plan
// (host facts, no secrets); the PULL below is owner-only.
onboardingRouter.get('/local-brain', async (_req: Request, res: Response) => {
  try {
    const { refreshLocalBrainStatus } = await import('../runtime/first-run-local-brain.js');
    return res.json({ ok: true, data: await refreshLocalBrainStatus() });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

// Same public, device-wide host facts as /local-brain. Attaching performs no pull or engine start.
onboardingRouter.get('/local-brain/events', async (_req: Request, res: Response) => {
  const { acquireLocalBrainSource, refreshLocalBrainStatus } = await import('../runtime/first-run-local-brain.js');
  if (res.destroyed) return;
  const lease = acquireLocalBrainSource();
  res.once('close', lease.release);
  res.once('finish', lease.release);
  try {
    // Every reconnect verifies current host facts even if another reader keeps the source alive.
    await refreshLocalBrainStatus();
    await lease.source.ready;
    if (res.destroyed || res.writableEnded) { lease.release(); return; }
    streamSnapshots(res, {
      event: 'local-brain.snapshot', snapshot: lease.source.snapshot,
      subscribe(changed) { return lease.source.subscribe(changed, () => res.end()); },
    });
  } catch {
    lease.release();
    if (!res.destroyed && !res.writableEnded) res.status(503).json({ ok: false, error: 'local_brain_unavailable' });
  }
});

onboardingRouter.use(authSessionMiddleware, requireRoles(['ROOT']));

// Owner-only (ROOT session): pull ONE allow-listed device-tier model (FIRST_RUN_TIER_MODELS) through the governed
// streaming Ollama pull; audited at start and end. Answers 202 at once; progress arrives on /local-brain/events.
onboardingRouter.post('/local-brain/pull', async (req: Request, res: Response) => {
  try {
    const { startFirstRunModelPull } = await import('../runtime/first-run-local-brain.js');
    const account = (res.locals as { authSession?: { account?: { id?: unknown; defaultTenantId?: unknown } } }).authSession?.account;
    if (typeof account?.id !== 'string' || !account.id || typeof account.defaultTenantId !== 'string' || !account.defaultTenantId) {
      return res.status(403).json({ ok: false, error: 'ROOT_SESSION_REQUIRED' });
    }
    const userId = account.id;
    const tenantId = account.defaultTenantId;
    const model = (req.body as { model?: unknown } | undefined)?.model;
    const started = startFirstRunModelPull(model, {
      onStart: (job) => {
        appendAuditEvent({ tenantId, userId, mutationType: 'onboarding.local_brain_pull', entityType: 'ollama_model', entityId: job.model, payload: { model: job.model, phase: 'start' } });
      },
      onEnd: (job) => {
        try {
          appendAuditEvent({ tenantId, userId, mutationType: 'onboarding.local_brain_pull', entityType: 'ollama_model', entityId: job.model, payload: { model: job.model, phase: 'end', ok: job.phase === 'done', error: job.error } });
        } catch { /* audit failure is logged by the store; the pull result stands */ }
      },
    });
    if (!started.ok) {
      return res.status(started.error === 'model_not_allowed' ? 400 : 409).json({ ok: false, error: started.error, allowed: started.allowed, pull: started.job });
    }
    return res.status(202).json({ ok: true, data: { pull: started.job } });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

onboardingRouter.post('/install', async (_req: Request, res: Response) => {
  try {
    markInstalled();
    return res.json({
      ok: true,
      data: {
        ...(await buildFirstRunStatusForMerchant()),
        message: 'I am installed on this device.',
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

onboardingRouter.post('/seal-key-notice/ack', async (_req: Request, res: Response) => {
  try {
    acknowledgeSealKeyNotice();
    return res.json({ ok: true, data: await buildFirstRunStatusForMerchant() });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

// Owner-only: open the folder holding the sealing key in Finder / Explorer so the owner can back it up. Opens the
// folder only — never reads or copies key material (the UI also offers "Copy folder path").
onboardingRouter.post('/seal-key-notice/reveal', async (_req: Request, res: Response) => {
  try {
    const result = await revealSealKeyFolder();
    return res.status(result.ok ? 200 : 501).json({ ok: result.ok, data: { folder: result.folder }, ...(result.error ? { message: result.error } : {}) });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

onboardingRouter.post('/accept-terms', async (_req: Request, res: Response) => {
  try {
    acceptTerms();
    return res.json({
      ok: true,
      data: {
        ...(await buildFirstRunStatusForMerchant()),
        message: 'Terms accepted. First service setup is ready.',
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

onboardingRouter.post('/complete', async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as {
      mode?: 'local-only' | 'connected';
      connectorId?: string;
      startupPath?: 'customer' | 'auto-config' | 'manual';
    };
    const mode = body.mode === 'connected' ? 'connected' : 'local-only';
    const startupPath = body.startupPath ?? 'manual';
    if (!['customer', 'auto-config', 'manual'].includes(startupPath)) {
      throw new Error('FAIL_CLOSED: onboarding startupPath must be customer, auto-config, or manual.');
    }

    if (mode === 'connected') {
      const connectorId = body.connectorId?.trim();
      if (!connectorId) {
        throw new Error('FAIL_CLOSED: connectorId is required when onboarding completes with a connector.');
      }
      await validateActivatedConnector(connectorId);
      completeOnboarding({ firstConnectorConfigured: true, firstConnectorId: connectorId, startupPath });
    } else {
      completeOnboarding({ firstConnectorConfigured: false, startupPath });
    }

    return res.json({
      ok: true,
      data: {
        ...(await buildFirstRunStatusForMerchant()),
        message: mode === 'connected'
          ? 'First connector activated. I am ready to use.'
          : 'Onboarding complete. I will stay in safe local mode until a service is connected.',
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

