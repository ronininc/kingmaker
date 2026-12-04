import { Router, type NextFunction, type Request, type Response } from 'express';
import { getOllamaLocalProviderStatus, runOllamaLocalReasoning } from '../runtime/ollama-local-provider.js';
import { getExternalProviderReadiness } from '../runtime/external-provider-readiness.js';
import { NATIVE_INTERNET_BOUNDARY_CONTRACT, externalProviderConfigHoldDisclosure, localModelRuntimeDisclosure } from '../runtime/native-internet-policy.js';
import {
  getConnectivityStatus,
  setInternetAccessEnabled,
  assertInternetAllowed,
  performGovernedInternetAcquisition,
} from '../runtime/internet-governance.js';
import { listGhostNetworkProofEvents } from '../storage/network-proof.js';
import { requireTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { authSessionMiddleware, requireRoles } from '../runtime/account-auth.js';

export const connectivityRouter = Router();
// Status/probe reads remain available to the local UI. Every state-changing or
// acquisition POST requires an authenticated ROOT operator even though this
// router is mounted before the general authenticated route block.
connectivityRouter.use((req, res, next) => {
  if (req.method === 'GET') return next();
  return authSessionMiddleware(req, res, () => requireRoles(['ROOT'])(req, res, next));
});
const DEFAULT_PUBLIC_PROBE_URL = 'https://www.rfc-editor.org/rfc/rfc9110.txt';

async function enableWithProof(req: Request, res: Response, actor: string) {
  const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
  const proof = await performGovernedInternetAcquisition({
    url: typeof req.body?.url === 'string' ? req.body.url : DEFAULT_PUBLIC_PROBE_URL,
    tenantId,
    userId: actor,
    purpose: typeof req.body?.reason === 'string' ? req.body.reason : 'Enable governed read-only internet research.',
    operatorApproved: true,
  });
  if (!proof.ok) {
    res.status(409).json({ ok: false, action: 'ONLINE_ACQUISITION_NOT_VALIDATED', blockedReason: proof.error, proof });
    return;
  }
  res.json({ ok: true, action: 'ONLINE_ACCESS_ENABLED_WITH_SOURCE_PROOF', proof, status: getConnectivityStatus(tenantId) });
}

connectivityRouter.get('/status', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  res.json(getConnectivityStatus(tenantId));
});

connectivityRouter.post('/toggle', async (req, res) => {
  const enabled = req.body?.enabled === true;
  const actor =
    typeof req.body?.actor === 'string'
      ? req.body.actor
      : typeof req.body?.userId === 'string'
        ? req.body.userId
        : 'settings-ui';

  const reason =
    typeof req.body?.reason === 'string'
      ? req.body.reason
      : enabled
        ? 'Enabled from Solomon Settings.'
        : 'Disabled from Solomon Settings.';

  if (enabled) {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const proof = await performGovernedInternetAcquisition({
      url: typeof req.body?.url === 'string' ? req.body.url : DEFAULT_PUBLIC_PROBE_URL,
      tenantId,
      userId: actor,
      purpose: reason,
      operatorApproved: req.body?.approved === true || req.body?.operatorApproved === true,
    });
    if (!proof.ok) {
      res.status(409).json({
        ok: false,
        action: 'ONLINE_ACQUISITION_NOT_VALIDATED',
        blockedReason: proof.error || 'Governed source acquisition did not produce source proof.',
        proof,
      });
      return;
    }
    res.json({
      ok: true,
      action: 'ONLINE_ACCESS_ENABLED_WITH_SOURCE_PROOF',
      proof,
      status: getConnectivityStatus(tenantId),
      gatewayValidated: proof.status.gatewayValidated,
      gatewayProofId: proof.status.gatewayProofId,
      extractionState: proof.status.gatewayExtractionState,
    });
    return;
  }

  res.json(setInternetAccessEnabled({ enabled, actor, reason }));
});

connectivityRouter.post('/assert', (req, res) => {
  assertInternetAllowed(req.body?.url || req.body?.target || '', 'connectivity assert endpoint');
  const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
  res.json({ ok: true, status: getConnectivityStatus(tenantId) });
});


// SOLOMON_REAL_INTERNET_PROBE_V1
// Verifies actual outbound HTTPS capability after Solomon permission is ON.
// This proves internet pipe access. It does not prove AI/provider connector readiness.
connectivityRouter.get('/probe', async (req, res) => {
  const target =
    typeof req.query?.url === 'string' && req.query.url.startsWith('https://')
      ? req.query.url
      : DEFAULT_PUBLIC_PROBE_URL;

  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const result = await performGovernedInternetAcquisition({
      url: target,
      tenantId,
      userId: typeof req.query?.userId === 'string' ? req.query.userId : 'connectivity-probe',
      purpose: 'real internet probe',
      operatorApproved: req.query?.approved === 'true',
    });

    res.json({
      ok: result.ok,
      target,
      probe: result,
      status: getConnectivityStatus(tenantId),
      meaning: result.ok
        ? 'Solomon permission is ON and the runtime reached an external HTTPS target.'
        : 'Solomon permission may be ON, but external HTTPS probe failed.',
    });
  } catch (error) {
    res.status(403).json({
      ok: false,
      target,
      error: error instanceof Error ? error.message : String(error),
      status: getConnectivityStatus(),
    });
  }
});

connectivityRouter.post('/acquire', async (req, res) => {
  try {
    const body = req.body ?? {};
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const proof = await performGovernedInternetAcquisition({
      url: typeof body.url === 'string' ? body.url : DEFAULT_PUBLIC_PROBE_URL,
      tenantId,
      userId: typeof body.userId === 'string' ? body.userId : 'internet-operator',
      purpose: typeof body.purpose === 'string' ? body.purpose : 'governed internet acquisition',
      operatorApproved: body.operatorApproved === true || body.approved === true,
      timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined,
    });

    res.status(proof.ok ? 200 : 409).json({
      ok: proof.ok,
      proof,
      disclosure: proof.ok
        ? 'A real HTTP fetch succeeded and source proof was stored before internet use was claimed.'
        : 'No internet use is claimed because source proof did not pass.',
    });
  } catch (error) {
    res.status(400).json({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      status: getConnectivityStatus(),
    });
  }
});

connectivityRouter.post('/gateway-health', async (req, res) => {
  try {
    const body = req.body ?? {};
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const proof = await performGovernedInternetAcquisition({
      url: typeof body.url === 'string' ? body.url : DEFAULT_PUBLIC_PROBE_URL,
      tenantId,
      userId: typeof body.userId === 'string' ? body.userId : 'settings-ui',
      purpose: 'Ronin gateway health validation',
      // The operator must APPROVE this, exactly like /toggle does — this route previously hardcoded
      // `operatorApproved: true` while taking its target from body.url on a router mounted without
      // auth, which meant anyone able to reach the local API could make Solomon fetch an arbitrary
      // URL "with operator approval". That defeated the entire internet-governance gate through a
      // health-check endpoint. The approval now has to be presented, and the acquisition refuses
      // without it (performGovernedInternetAcquisition requires === true and records a GHOST_BLOCKED
      // proof event when it is missing).
      operatorApproved: body.operatorApproved === true || body.approved === true,
      timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : 8000,
    });

    res.status(proof.ok ? 200 : 409).json({
      ok: proof.ok,
      proof,
      status: getConnectivityStatus(tenantId),
      gateway: {
        url: proof.status.gatewayUrl,
        validated: proof.status.gatewayValidated,
        proofId: proof.status.gatewayProofId,
        extractionState: proof.status.gatewayExtractionState,
      },
      disclosure: proof.ok
        ? 'Ronin gateway validation returned SOURCE_EXTRACTED proof. I can now display ONLINE VIA RONIN GATEWAY.'
        : 'Ronin gateway validation failed. Solomon remains local-only for execution truth.',
    });
  } catch (error) {
    res.status(400).json({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      status: getConnectivityStatus(),
    });
  }
});

connectivityRouter.get('/ghost/status', (req, res) => {
  const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  res.json({
    ok: true,
    ghostProtocol: getConnectivityStatus(tenantId).ghostProtocol,
    recentEvents: listGhostNetworkProofEvents(tenantId, 20),
  });
});


// SOLOMON_PROVIDER_DIAGNOSTIC_ENDPOINT_V1
connectivityRouter.get('/providers', (_req, res) => {
  const readiness = getExternalProviderReadiness();

  res.json({
    ok: true,
    readiness,
    meaning: readiness.externalProviderUnlocked
      ? 'Provider key exists in this runtime process. External provider lane can be attempted only from explicit provider settings.'
      : externalProviderConfigHoldDisclosure(),
    safe: {
      secretsPrinted: false,
      keyValuesReturned: false,
    },
  });
});


// SOLOMON_CONNECTIVITY_FORCE_ENABLE_V1
connectivityRouter.post('/force-enable', (_req, res) => {
  void enableWithProof(_req, res, 'force-enable');
});

// SOLOMON_PROVIDER_DIAGNOSTIC_JSON_V2
connectivityRouter.get('/provider-diagnostic', (_req, res) => {
  const anthropic = typeof process.env.ANTHROPIC_API_KEY === 'string' && process.env.ANTHROPIC_API_KEY.trim().length > 10;
  const openai = typeof process.env.OPENAI_API_KEY === 'string' && process.env.OPENAI_API_KEY.trim().length > 10;

  res.json({
    ok: true,
    secretsPrinted: false,
    hasAnthropicKey: anthropic,
    hasOpenAIKey: openai,
    hasAnyExternalProviderKey: anthropic || openai,
    providerLane: anthropic || openai ? 'KEY_VISIBLE' : 'NO_PROVIDER_KEY_VISIBLE',
    meaning: anthropic || openai
      ? 'A provider key is visible to the runtime process. Provider call path can be tested only from explicit provider settings.'
      : externalProviderConfigHoldDisclosure(),
    nativeInternetBoundary: NATIVE_INTERNET_BOUNDARY_CONTRACT
  });
});


// SOLOMON_CONNECTIVITY_TOGGLE_HARD_FIX_V1
// Hard authority route is fail-closed: Settings cannot claim online execution
// unless a governed connector is validated and an actual acquisition event proves use.
function writeSolomonInternetStateHard(enabled: boolean, actor: string) {
  return setInternetAccessEnabled({
    enabled,
    actor,
    reason: enabled
      ? 'Governed read-only internet permission enabled by the local owner.'
      : 'Online permission disabled from Settings.',
  });
}

connectivityRouter.post('/enable', (req, res) => {
  const actor = String(req.body?.actor || 'settings-ui');
  void enableWithProof(req, res, actor);
});

connectivityRouter.post('/disable', (req, res) => {
  const actor = String(req.body?.actor || 'settings-ui');
  const state = writeSolomonInternetStateHard(false, actor);

  res.json({
    ok: true,
    action: 'ONLINE_ACCESS_DISABLED',
    status: state
  });
});

connectivityRouter.post('/toggle-hard', (req, res) => {
  const actor = String(req.body?.actor || 'settings-ui');
  const enabled =
    req.body?.enabled === true ||
    req.body?.internetAccessEnabled === true ||
    req.body?.online === true ||
    req.body?.value === true;

  if (enabled) {
    void enableWithProof(req, res, actor);
    return;
  }

  const state = writeSolomonInternetStateHard(false, actor);

  res.json({
    ok: true,
    action: enabled ? 'ONLINE_ACCESS_ENABLED' : 'ONLINE_ACCESS_DISABLED',
    status: state
  });
});


// SOLOMON_OLLAMA_LOCAL_PROVIDER_ROUTES_V1
connectivityRouter.get('/ollama/status', async (_req, res) => {
  const status = await getOllamaLocalProviderStatus();

  res.json({
    provider: 'ollama-local',
    ...status,
    doctrine: localModelRuntimeDisclosure()
  });
});

connectivityRouter.post('/ollama/test', async (req, res) => {
  const prompt = String(req.body?.prompt || 'Respond with SOLOMON_LOCAL_PROVIDER_OK and one sentence only.');
  const status = await getOllamaLocalProviderStatus();

  if (!status.ok) {
    res.status(503).json({
      ok: false,
      provider: 'ollama-local',
      status,
      error: 'Ollama local provider is not ready.'
    });
    return;
  }

  const requestedModel = typeof req.body?.model === 'string' && req.body.model.trim().length > 0
    ? req.body.model.trim()
    : status.selectedModel || undefined;
  const result = await runOllamaLocalReasoning(prompt, {
    model: requestedModel,
    timeoutMs: typeof req.body?.timeoutMs === 'number' ? req.body.timeoutMs : undefined,
  });

  res.status(result.ok ? 200 : 503).json({
    ok: result.ok,
    provider: 'ollama-local',
    result,
    status,
    degraded: !result.ok,
    disclosure: result.ok
      ? 'A self-hosted local model generated this response.'
      : 'Ollama is reachable, but optional local generation did not complete. No generated output is claimed.'
  });
});

connectivityRouter.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (sendTenantAccessDenied(res, error)) return;
  next(error);
});
