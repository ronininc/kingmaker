import { preflightAdapterRequest, type AdapterExecutionRequest, type GovernedExecutionAdapter } from '../execution-adapter-framework.js';
import { normalizePublicHttpsUrl } from '../website-targets.js';
import { adapterResult, containsRawCardData, fetchJsonWithTimeout, safeString } from './commerce-adapter-utils.js';

interface WebsitePayload extends Record<string, unknown> {
  registeredTarget?: boolean;
  targetId?: string;
  targetUrl?: string;
  updateMethod?: 'POST' | 'PUT' | 'PATCH';
  authMode?: 'NONE' | 'BEARER_ENV' | 'HEADER_ENV';
  credentialEnvKey?: string;
  authHeaderName?: string;
  changeRequest?: string;
  features?: unknown[];
  services?: unknown[];
}

function validate(request: AdapterExecutionRequest<WebsitePayload>) {
  const blocked = preflightAdapterRequest(request);
  if (blocked) return blocked;
  if (request.payload?.registeredTarget !== true) return adapterResult(request, 'BLOCKED', 'Custom website execution requires a tenant-scoped registered target.');
  try { normalizePublicHttpsUrl(request.payload?.targetUrl); } catch (error) { return adapterResult(request, 'FAILED', error instanceof Error ? error.message : String(error)); }
  if (!safeString(request.payload?.targetId, 80)) return adapterResult(request, 'FAILED', 'Custom website execution requires targetId.');
  if (containsRawCardData(request.payload)) return adapterResult(request, 'BLOCKED', 'Raw payment-card data is forbidden in website update packages.');
  if (request.capability.method === 'UPDATE_SITE' && !safeString(request.payload?.changeRequest, 20_000)) return adapterResult(request, 'FAILED', 'UPDATE_SITE requires a bounded changeRequest.');
  if (request.capability.method === 'UPDATE_SITE' && request.mode === 'EXECUTE' && request.payload?.authMode === 'NONE') {
    return adapterResult(request, 'CONFIG_REQUIRED', 'Production website updates require a registered credential reference; unauthenticated targets may only be staged or verified.');
  }
  const envKey = safeString(request.payload?.credentialEnvKey, 128);
  if (request.payload?.authMode !== 'NONE' && (!envKey || !request.env?.[envKey])) return adapterResult(request, 'CONFIG_REQUIRED', 'The registered target credential reference is not configured in the runtime.');
  return null;
}

function headers(request: AdapterExecutionRequest<WebsitePayload>): Record<string, string> {
  const payload = request.payload ?? {};
  const result: Record<string, string> = {
    accept: 'application/json',
    'content-type': 'application/json',
    'X-Solomon-Tenant': request.tenantId,
    'X-Solomon-Target': String(payload.targetId),
    'X-Solomon-Idempotency-Key': request.idempotencyKey ?? 'read-only-verification',
  };
  const key = safeString(payload.credentialEnvKey, 128);
  const secret = key ? safeString(request.env?.[key], 8_000) : undefined;
  if (secret && payload.authMode === 'BEARER_ENV') result.authorization = `Bearer ${secret}`;
  if (secret && payload.authMode === 'HEADER_ENV' && safeString(payload.authHeaderName, 80)) result[String(payload.authHeaderName)] = secret;
  return result;
}

async function call(request: AdapterExecutionRequest<WebsitePayload>, verify: boolean) {
  const invalid = validate(request);
  if (invalid) return invalid;
  const payload = request.payload ?? {};
  const targetUrl = normalizePublicHttpsUrl(payload.targetUrl);
  try {
    const response = await fetchJsonWithTimeout({
      url: targetUrl,
      init: verify
        ? { method: 'HEAD', headers: headers(request) }
        : {
          method: payload.updateMethod ?? 'POST',
          headers: headers(request),
          body: JSON.stringify({
            schemaVersion: 1,
            targetId: payload.targetId,
            changeRequest: safeString(payload.changeRequest, 20_000),
            features: Array.isArray(payload.features) ? payload.features.slice(0, 100) : [],
            services: Array.isArray(payload.services) ? payload.services.slice(0, 100) : [],
          }),
        },
      timeoutMs: 20_000,
    });
    if (!response.ok) return adapterResult(request, 'FAILED', `Registered website target returned HTTP ${response.status}; no successful update is claimed.`, { targetId: payload.targetId, statusCode: response.status });
    return adapterResult(request, verify ? 'VERIFIED' : 'EXECUTED', verify ? 'Registered website target responded successfully to verification.' : 'Registered website target accepted the approved update package.', {
      targetId: payload.targetId,
      statusCode: response.status,
      responseBodyIncluded: false,
      credentialMaterialIncluded: false,
      observedAt: new Date().toISOString(),
    }, !verify);
  } catch (error) {
    return adapterResult(request, 'FAILED', `Registered website target call failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export const customWebsiteAdapter: GovernedExecutionAdapter<WebsitePayload> = {
  family: 'WEBSITE',
  provider: 'CUSTOM_URL',
  methods: ['UPDATE_SITE', 'VERIFY_SITE'],
  validate(request) {
    const invalid = validate({ ...request, mode: 'VALIDATE' });
    return invalid ?? adapterResult(request, 'VALID', 'Registered website target request is valid for staging.');
  },
  stage(request) {
    const invalid = validate({ ...request, mode: 'STAGE' });
    return invalid ?? adapterResult(request, 'STAGED', 'Website update package staged. No external call was performed.');
  },
  execute(request) { return call({ ...request, mode: 'EXECUTE' }, request.capability.method === 'VERIFY_SITE'); },
  rollback(request) { return Promise.resolve(adapterResult(request, 'BLOCKED', 'Custom website rollback requires a target-specific stored revision and is not inferred from a successful update receipt.')); },
  verify(request) { return call({ ...request, mode: 'VERIFY' }, true); },
};
