import { appendLedger } from '../storage/ledger.js';
import { storeCloverSnapshotFromReadOutput } from '../connectors/clover-snapshot-runtime.js';
import { resolveCloverEnvironment, isCloverEnvironmentError } from '../connectors/clover-environment.js';
import { readEnvFile } from '../providers/config-store.js';
import { sha256 } from '../utils/hashing.js';
import { sharedConnectorPermissionGrantRuntime } from './connector-permission-grants.js';
import { getOllamaLocalProviderStatus, runOllamaLocalReasoning } from './ollama-local-provider.js';
import { getServiceActionContract, type ServiceActionContract } from './service-connections.js';
import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';
import { assertTokenOnlyPaymentPayload, PaymentAccountDataBoundaryError, sanitizePaymentErrorForStorage } from './payment-account-data-boundary.js';
import { readGoogleWorkspaceAccessToken } from './google-workspace-readonly-auth.js';
import { sovereignLocalRuntimeActive } from './sovereign-local-session.js';

export type ServiceActionExecutionStatus =
  | 'COMPLETED'
  | 'ORCHESTRATION_REQUIRED'
  | 'UNAVAILABLE'
  | 'CONFIG_REQUIRED'
  | 'APPROVAL_REQUIRED'
  | 'PERMISSION_DENIED'
  | 'PROVIDER_REJECTED'
  | 'FAILED';

export interface ServiceActionExecutionResult {
  serviceId: string;
  actionId: string;
  status: ServiceActionExecutionStatus;
  performedWork: boolean;
  externalMutation: boolean;
  providerRequestMade: boolean;
  implementationOwner: 'SOLOMON_CORE';
  executionPath: ServiceActionContract['executionPath'];
  output: unknown | null;
  summary: string;
  auditEventId: string;
  auditHash: string;
}

interface FetchResult { ok: boolean; status: number; body: unknown; text: string }
type FetchAdapter = (url: string, init?: RequestInit, timeoutMs?: number) => Promise<FetchResult>;
interface ServiceActionDependencies {
  environment?: Record<string, string>;
  fetchAdapter?: FetchAdapter;
  ollamaStatus?: typeof getOllamaLocalProviderStatus;
  ollamaReasoning?: typeof runOllamaLocalReasoning;
}

interface InvocationInput {
  serviceId: string;
  actionId: string;
  tenantId: string;
  userId: string;
  input?: Record<string, unknown>;
  operatorApproved?: boolean;
  highRiskMode?: boolean;
}

interface HandlerResult {
  status: 'COMPLETED' | 'CONFIG_REQUIRED' | 'PROVIDER_REJECTED' | 'FAILED';
  performedWork: boolean;
  providerRequestMade: boolean;
  output: unknown | null;
  summary: string;
}

const MAX_RESULT_TEXT = 2_000_000;
// Google Calendar's documented account-relative calendar identifier. This is a
// provider resource ID, not a Solomon tenant ID or customer-data fallback.
const GOOGLE_PRIMARY_CALENDAR_ID = 'primary';

function mergedEnv(): Record<string, string> {
  const result: Record<string, string> = { ...readEnvFile() };
  for (const [key, value] of Object.entries(process.env)) if (typeof value === 'string') result[key] = value;
  return result;
}

function value(env: Record<string, string>, keys: string[]): string {
  for (const key of keys) {
    const candidate = env[key]?.trim();
    if (candidate) return candidate;
  }
  return '';
}

async function nativeFetchAdapter(url: string, init: RequestInit = {}, timeoutMs = 12_000): Promise<FetchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal, redirect: 'error' });
    const declared = Number(response.headers.get('content-length') ?? 0);
    if (declared > MAX_RESULT_TEXT) throw new Error('PROVIDER_RESPONSE_TOO_LARGE');
    const text = (await response.text()).slice(0, MAX_RESULT_TEXT);
    let body: unknown = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { ok: response.ok, status: response.status, body, text };
  } finally {
    clearTimeout(timer);
  }
}

function required(input: Record<string, unknown>, key: string): string {
  const result = String(input[key] ?? '').trim();
  if (!result) throw new Error(`INPUT_REQUIRED:${key}`);
  return result;
}

function boundedCount(value: unknown, fallback = 25, maximum = 100): number {
  const parsed = Number(value ?? fallback);
  return Number.isFinite(parsed) ? Math.max(1, Math.min(maximum, Math.floor(parsed))) : fallback;
}

function audit(input: InvocationInput, contract: ServiceActionContract, result: Omit<ServiceActionExecutionResult, 'auditEventId' | 'auditHash'>): ServiceActionExecutionResult {
  const record = appendLedger({
    tenantId: input.tenantId,
    userId: input.userId,
    requestPayload: {
      action: 'service_action.invoke',
      serviceId: input.serviceId,
      actionId: input.actionId,
      inputDigest: sha256(input.input ?? {}),
      executionPath: contract.executionPath,
      implementationOwner: contract.implementationOwner,
    },
    responsePayload: {
      status: result.status,
      performedWork: result.performedWork,
      externalMutation: result.externalMutation,
      providerRequestMade: result.providerRequestMade,
      outputDigest: result.output === null ? null : sha256(result.output),
      summary: result.summary,
    },
    recordType: 'ACTION',
  });
  return { ...result, auditEventId: record.id, auditHash: record.hash };
}

function baseResult(input: InvocationInput, contract: ServiceActionContract, fields: Omit<ServiceActionExecutionResult, 'serviceId' | 'actionId' | 'implementationOwner' | 'executionPath' | 'externalMutation' | 'auditEventId' | 'auditHash'>): Omit<ServiceActionExecutionResult, 'auditEventId' | 'auditHash'> {
  return {
    serviceId: input.serviceId,
    actionId: input.actionId,
    implementationOwner: 'SOLOMON_CORE',
    executionPath: contract.executionPath,
    externalMutation: false,
    ...fields,
  };
}

async function googleAccessToken(env: Record<string, string>, request: FetchAdapter, tenantId: string, serviceId: string): Promise<string> {
  const clientId = value(env, ['GOOGLE_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_ID']);
  const clientSecret = value(env, ['GOOGLE_CLIENT_SECRET', 'GOOGLE_OAUTH_CLIENT_SECRET']);
  const refreshToken = value(env, ['GOOGLE_REFRESH_TOKEN', 'GOOGLE_OAUTH_REFRESH_TOKEN']);
  if (!clientId || !clientSecret || !refreshToken) {
    return readGoogleWorkspaceAccessToken({ tenantId, serviceId, actorId: `service-action:${tenantId}:${serviceId}` });
  }
  const response = await request('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }),
  });
  const token = typeof (response.body as Record<string, unknown> | null)?.access_token === 'string'
    ? String((response.body as Record<string, unknown>).access_token)
    : '';
  if (!response.ok || !token) throw new Error(`GOOGLE_TOKEN_REFRESH_REJECTED:${response.status}`);
  return token;
}

function providerResult(response: FetchResult, successSummary: string): HandlerResult {
  return response.ok
    ? { status: 'COMPLETED', performedWork: true, providerRequestMade: true, output: response.body, summary: successSummary }
    : { status: 'PROVIDER_REJECTED', performedWork: false, providerRequestMade: true, output: { httpStatus: response.status }, summary: `Provider rejected the governed read with HTTP ${response.status}.` };
}

async function cloverRead(actionId: string, input: Record<string, unknown>, env: Record<string, string>, request: FetchAdapter): Promise<HandlerResult> {
  const merchantId = value(env, ['CLOVER_MERCHANT_ID']);
  const token = value(env, ['CLOVER_API_TOKEN', 'CLOVER_ACCESS_TOKEN']);
  if (!merchantId || !token) return { status: 'CONFIG_REQUIRED', performedWork: false, providerRequestMade: false, output: null, summary: 'Clover merchant ID and API token are required.' };
  const environment = value(env, ['CLOVER_ENVIRONMENT']).toLowerCase();
  // FAIL-CLOSED base resolution (shared resolver): no silent production default; sandbox can never reach prod.
  const cloverEnv = resolveCloverEnvironment({ environment });
  if (isCloverEnvironmentError(cloverEnv)) return { status: 'CONFIG_REQUIRED', performedWork: false, providerRequestMade: false, output: null, summary: `Clover ${cloverEnv.code}: ${cloverEnv.error}` };
  const baseUrl = cloverEnv.base;
  const endpoints: Record<string, string> = {
    readMerchantProfile: '',
    readCustomers: 'customers',
    readOrders: 'orders',
    readPayments: 'payments',
    readInventoryItems: 'items',
  };
  const suffix = endpoints[actionId];
  if (suffix === undefined) throw new Error('SERVICE_ACTION_HANDLER_MISSING');
  const url = new URL(`${baseUrl}/merchants/${encodeURIComponent(merchantId)}${suffix ? `/${suffix}` : ''}`);
  if (suffix) url.searchParams.set('limit', String(boundedCount(input.limit)));
  const response = await request(url.toString(), { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
  return providerResult(response, `Clover ${actionId} completed through Solomon's governed read adapter.`);
}

async function googleRead(serviceId: string, actionId: string, input: Record<string, unknown>, env: Record<string, string>, request: FetchAdapter, tenantId: string): Promise<HandlerResult> {
  let token: string;
  try { token = await googleAccessToken(env, request, tenantId, serviceId); }
  catch (error) {
    const message = error instanceof Error ? error.message : 'GOOGLE_CONFIGURATION_REQUIRED';
    return { status: message.includes('CONFIGURATION_REQUIRED') ? 'CONFIG_REQUIRED' : 'PROVIDER_REJECTED', performedWork: false, providerRequestMade: !message.includes('CONFIGURATION_REQUIRED'), output: null, summary: message };
  }
  const headers = { authorization: `Bearer ${token}`, accept: 'application/json' };
  let url: URL;
  let init: RequestInit = { headers };
  if (serviceId === 'gmail' && actionId === 'searchMessages') {
    url = new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages');
    url.searchParams.set('maxResults', String(boundedCount(input.limit)));
    if (input.query) url.searchParams.set('q', String(input.query));
  } else if (serviceId === 'gmail' && actionId === 'readMessage') {
    url = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(required(input, 'messageId'))}`);
    url.searchParams.set('format', String(input.format ?? 'metadata'));
  } else if (serviceId === 'google_calendar' && actionId === 'listEvents') {
    const calendarId = String(input.calendarId ?? GOOGLE_PRIMARY_CALENDAR_ID);
    url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`);
    url.searchParams.set('maxResults', String(boundedCount(input.limit)));
    url.searchParams.set('singleEvents', 'true');
    if (input.timeMin) url.searchParams.set('timeMin', String(input.timeMin));
    if (input.timeMax) url.searchParams.set('timeMax', String(input.timeMax));
  } else if (serviceId === 'google_calendar' && actionId === 'checkAvailability') {
    url = new URL('https://www.googleapis.com/calendar/v3/freeBusy');
    init = {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({
        timeMin: required(input, 'timeMin'),
        timeMax: required(input, 'timeMax'),
        items: (Array.isArray(input.calendarIds) ? input.calendarIds : [GOOGLE_PRIMARY_CALENDAR_ID]).slice(0, 50).map((id) => ({ id: String(id) })),
      }),
    };
  } else if (serviceId === 'google_contacts' && actionId === 'searchContacts') {
    url = new URL('https://people.googleapis.com/v1/people:searchContacts');
    url.searchParams.set('query', required(input, 'query'));
    url.searchParams.set('readMask', 'names,emailAddresses,phoneNumbers,organizations');
    url.searchParams.set('pageSize', String(boundedCount(input.limit, 25, 30)));
  } else if (serviceId === 'google_contacts' && actionId === 'listContacts') {
    url = new URL('https://people.googleapis.com/v1/people/me/connections');
    url.searchParams.set('personFields', 'names,emailAddresses,phoneNumbers,organizations');
    url.searchParams.set('pageSize', String(boundedCount(input.limit, 25, 100)));
    url.searchParams.set('sortOrder', 'LAST_MODIFIED_DESCENDING');
  } else if (serviceId === 'google_contacts' && actionId === 'readContact') {
    const resourceName = required(input, 'resourceName');
    if (!/^people\/[A-Za-z0-9_-]+$/.test(resourceName)) throw new Error('INVALID_CONTACT_RESOURCE_NAME');
    url = new URL(`https://people.googleapis.com/v1/${resourceName}`);
    url.searchParams.set('personFields', 'names,emailAddresses,phoneNumbers,organizations');
  } else if (serviceId === 'google_drive' && actionId === 'searchFiles') {
    url = new URL('https://www.googleapis.com/drive/v3/files');
    url.searchParams.set('pageSize', String(boundedCount(input.limit)));
    url.searchParams.set('fields', 'files(id,name,mimeType,modifiedTime,owners,webViewLink),nextPageToken');
    if (input.query) url.searchParams.set('q', String(input.query));
  } else if (serviceId === 'google_drive' && actionId === 'readFile') {
    url = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(required(input, 'fileId'))}`);
    url.searchParams.set('fields', 'id,name,mimeType,modifiedTime,size,owners,permissions,webViewLink,description');
  } else if (serviceId === 'google_drive' && actionId === 'downloadFile') {
    url = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(required(input, 'fileId'))}`);
    url.searchParams.set('alt', 'media');
  } else if (serviceId === 'google_docs' && actionId === 'readDocument') {
    url = new URL(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(required(input, 'documentId'))}`);
  } else if (serviceId === 'google_sheets' && actionId === 'readSpreadsheet') {
    url = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(required(input, 'spreadsheetId'))}`);
    url.searchParams.set('includeGridData', 'false');
  } else if (serviceId === 'google_sheets' && actionId === 'readValues') {
    url = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(required(input, 'spreadsheetId'))}/values/${encodeURIComponent(required(input, 'range'))}`);
    url.searchParams.set('majorDimension', String(input.majorDimension ?? 'ROWS'));
  } else if (serviceId === 'google_chat' && actionId === 'listSpaces') {
    url = new URL('https://chat.googleapis.com/v1/spaces');
    url.searchParams.set('pageSize', String(boundedCount(input.limit, 25, 100)));
  } else if (serviceId === 'google_chat' && actionId === 'listMessages') {
    const spaceName = required(input, 'spaceName');
    if (!/^spaces\/[A-Za-z0-9_-]+$/.test(spaceName)) throw new Error('INVALID_CHAT_SPACE_NAME');
    url = new URL(`https://chat.googleapis.com/v1/${spaceName}/messages`);
    url.searchParams.set('pageSize', String(boundedCount(input.limit, 25, 100)));
  } else {
    throw new Error('SERVICE_ACTION_HANDLER_MISSING');
  }
  const response = await request(url.toString(), init);
  return providerResult(response, `${serviceId}.${actionId} completed through Solomon's governed Google adapter.`);
}

async function smsRead(input: Record<string, unknown>, env: Record<string, string>, request: FetchAdapter): Promise<HandlerResult> {
  const provider = value(env, ['SMS_PROVIDER', 'TWILIO_PROVIDER']).toLowerCase();
  const sid = value(env, ['TWILIO_ACCOUNT_SID']);
  const token = value(env, ['TWILIO_AUTH_TOKEN']);
  if (!provider.includes('twilio') || !sid || !token) return { status: 'CONFIG_REQUIRED', performedWork: false, providerRequestMade: false, output: null, summary: 'A configured Twilio account is required for inbound-message reads.' };
  const url = new URL(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`);
  url.searchParams.set('PageSize', String(boundedCount(input.limit, 25, 100)));
  if (input.from) url.searchParams.set('From', String(input.from));
  if (input.to) url.searchParams.set('To', String(input.to));
  const auth = Buffer.from(`${sid}:${token}`).toString('base64');
  const response = await request(url.toString(), { headers: { authorization: `Basic ${auth}`, accept: 'application/json' } });
  return providerResult(response, "Twilio inbound messages were read through Solomon's governed adapter.");
}

async function optionalProviderTest(serviceId: 'openai' | 'anthropic', env: Record<string, string>, request: FetchAdapter): Promise<HandlerResult> {
  const key = serviceId === 'openai' ? value(env, ['OPENAI_API_KEY']) : value(env, ['ANTHROPIC_API_KEY']);
  if (!key) return { status: 'CONFIG_REQUIRED', performedWork: false, providerRequestMade: false, output: null, summary: `${serviceId} provider key is required.` };
  const response = serviceId === 'openai'
    ? await request('https://api.openai.com/v1/models', { headers: { authorization: `Bearer ${key}`, accept: 'application/json' } })
    : await request('https://api.anthropic.com/v1/models', { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', accept: 'application/json' } });
  return providerResult(response, `${serviceId} credential test completed through Solomon core. No reasoning request was made.`);
}

function localDraft(serviceId: string, actionId: string, input: Record<string, unknown>): HandlerResult {
  const output = serviceId === 'gmail'
    ? { kind: 'email_draft', to: String(input.to ?? ''), subject: String(input.subject ?? ''), body: required(input, 'body'), providerDraftCreated: false }
    : { kind: 'sms_draft', to: String(input.to ?? ''), body: required(input, 'body'), providerDraftCreated: false };
  return { status: 'COMPLETED', performedWork: true, providerRequestMade: false, output, summary: `${serviceId}.${actionId} assembled a local Solomon draft; nothing was sent or created at the provider.` };
}

async function executeHandler(input: InvocationInput, contract: ServiceActionContract, deps: ServiceActionDependencies): Promise<HandlerResult> {
  const payload = input.input ?? {};
  const env = deps.environment ?? (input.tenantId === LOCAL_PRIMARY_TENANT ? mergedEnv() : {});
  const request = deps.fetchAdapter ?? nativeFetchAdapter;
  if (contract.executionPath === 'SOLOMON_LOCAL_OPERATION') return localDraft(input.serviceId, input.actionId, payload);
  if (contract.executionPath === 'SOLOMON_LOCAL_MODEL') {
    if (input.actionId === 'listModels') {
      const status = await (deps.ollamaStatus ?? getOllamaLocalProviderStatus)({ timeoutMs: 3000 });
      return status.ok
        ? { status: 'COMPLETED', performedWork: true, providerRequestMade: true, output: { models: status.models, selectedModel: status.selectedModel, providerLane: status.providerLane }, summary: 'Local Ollama model inventory read through Solomon core.' }
        : { status: 'CONFIG_REQUIRED', performedWork: false, providerRequestMade: true, output: null, summary: status.error ?? 'Ollama is unavailable.' };
    }
    const result = await (deps.ollamaReasoning ?? runOllamaLocalReasoning)(required(payload, 'prompt'), { timeoutMs: 15_000 });
    return result.ok
      ? { status: 'COMPLETED', performedWork: true, providerRequestMade: true, output: { response: result.response, model: result.model }, summary: 'Local reasoning completed through Solomon core; governance remains authoritative.' }
      : { status: 'FAILED', performedWork: false, providerRequestMade: true, output: null, summary: result.error ?? 'Local reasoning failed.' };
  }
  if (input.serviceId === 'clover') {
    const result = await cloverRead(input.actionId, payload, env, request);
    // A successful menu read is also how the write lane learns the menu: persist
    // the item list as this tenant's snapshot. Best-effort — the read still
    // returns even if the store is unavailable.
    if (input.actionId === 'readInventoryItems' && result.status === 'COMPLETED' && result.output != null) {
      try { storeCloverSnapshotFromReadOutput(input.tenantId, result.output, value(env, ['CLOVER_MERCHANT_ID'])); } catch { /* snapshot cache is never allowed to fail a read */ }
    }
    return result;
  }
  if (input.serviceId === 'messages_sms') return smsRead(payload, env, request);
  if (input.serviceId === 'openai' || input.serviceId === 'anthropic') return optionalProviderTest(input.serviceId, env, request);
  return googleRead(input.serviceId, input.actionId, payload, env, request, input.tenantId);
}

export async function invokeServiceAction(input: InvocationInput, dependencies: ServiceActionDependencies = {}): Promise<ServiceActionExecutionResult> {
  const serviceId = input.serviceId.trim().toLowerCase();
  const normalized = { ...input, serviceId };
  assertTokenOnlyPaymentPayload({
    tenantId: input.tenantId,
    surface: 'service-action-input',
    payload: input.input ?? {},
    actorId: input.userId,
  });
  const contract = getServiceActionContract(serviceId, input.actionId);
  if (!contract) throw new Error(`UNKNOWN_SERVICE_ACTION:${serviceId}.${input.actionId}`);
  if (!contract.enabled) {
    return audit(normalized, contract, baseResult(normalized, contract, {
      status: 'UNAVAILABLE', performedWork: false, providerRequestMade: false, output: null, summary: contract.availabilityReason,
    }));
  }
  // External writes never execute from this direct action endpoint. They are
  // live capabilities, not unavailable actions: return a typed handoff into the
  // shared proposal loop that owns credential, scope, evidence, authorization,
  // transport, compensation and audit enforcement for every connector.
  if (contract.executionPath === 'CONNECTOR_ORCHESTRATION_REQUIRED') {
    const adapterId = serviceId === 'messages_sms'
      ? 'sms_twilio'
      : serviceId === 'google_chat'
        ? 'google_chat'
        : serviceId.startsWith('google_') || serviceId === 'gmail'
          ? 'gmail'
          : serviceId;
    const actionKind = contract.operation === 'draft' ? 'draft'
      : serviceId === 'clover' ? 'apply'
        : contract.operation === 'create' && (serviceId === 'gmail' || serviceId === 'google_chat' || serviceId === 'messages_sms') ? 'send'
          : 'apply';
    return audit(normalized, contract, baseResult(normalized, contract, {
      status: 'ORCHESTRATION_REQUIRED',
      performedWork: false,
      providerRequestMade: false,
      output: {
        handoff: {
          method: 'POST',
          route: '/api/connector-orchestration/proposals',
          adapterId,
          actionKind,
          providerServiceId: serviceId,
          providerActionId: input.actionId,
          payload: input.input ?? {},
        },
        requiredGates: ['credential', 'exact_scope', 'fresh_target_state_when_mutating', 'proposed_diff', 'authenticated_authorization', 'audit_receipt', 'rollback_or_compensation'],
      },
      summary: 'This connector action is available through the governed proposal loop. No provider request or mutation occurred from the direct endpoint.',
    }));
  }
  if (contract.requiresApproval && !input.operatorApproved) {
    return audit(normalized, contract, baseResult(normalized, contract, {
      status: 'APPROVAL_REQUIRED', performedWork: false, providerRequestMade: false, output: null, summary: 'Operator approval is required before this action can execute.',
    }));
  }
  if (contract.requiresHighRiskMode && !input.highRiskMode) {
    return audit(normalized, contract, baseResult(normalized, contract, {
      status: 'APPROVAL_REQUIRED', performedWork: false, providerRequestMade: false, output: null, summary: 'High-risk mode is required before this action can execute.',
    }));
  }
  if (contract.executionPath === 'SOLOMON_NATIVE_PROVIDER_READ') {
    const googleService = serviceId === 'gmail' || serviceId.startsWith('google_');
    const permissionConnectorId = serviceId === 'messages_sms' ? 'sms_twilio' : googleService ? 'gmail' : serviceId;
    let permission = sovereignLocalRuntimeActive()
      ? { granted: true, status: 'ACTIVE' as const }
      : sharedConnectorPermissionGrantRuntime.check({ tenantId: input.tenantId, connectorId: permissionConnectorId, requestedScope: 'connector_read', consume: true });
    // Preserve existing service-specific grants while the Settings UI migrates to
    // the single, least-privilege Google Workspace read grant.
    if (!permission.granted && googleService && serviceId !== 'gmail') {
      permission = sharedConnectorPermissionGrantRuntime.check({ tenantId: input.tenantId, connectorId: serviceId, requestedScope: 'connector_read', consume: true });
    }
    if (!permission.granted) {
      return audit(normalized, contract, baseResult(normalized, contract, {
        status: 'PERMISSION_DENIED', performedWork: false, providerRequestMade: false, output: null, summary: `Connector read permission is ${permission.status}; provider transport was not attempted. An explicit reviewed grant is required.`,
      }));
    }
  }
  let handled: Awaited<ReturnType<typeof executeHandler>>;
  try {
    handled = await executeHandler(normalized, contract, dependencies);
  } catch (error) {
    const summary = sanitizePaymentErrorForStorage({
      tenantId: input.tenantId,
      surface: 'service-action-error',
      error,
      actorId: input.userId,
    });
    return audit(normalized, contract, baseResult(normalized, contract, {
      status: 'FAILED', performedWork: false, providerRequestMade: false, output: null, summary,
    }));
  }
  try {
    assertTokenOnlyPaymentPayload({
      tenantId: input.tenantId,
      surface: 'service-action-output',
      payload: handled.output,
      actorId: input.userId,
    });
  } catch (error) {
    if (!(error instanceof PaymentAccountDataBoundaryError)) throw error;
    const summary = sanitizePaymentErrorForStorage({
      tenantId: input.tenantId,
      surface: 'service-action-error',
      error,
      actorId: input.userId,
    });
    return audit(normalized, contract, baseResult(normalized, contract, {
      status: 'FAILED', performedWork: handled.performedWork, providerRequestMade: handled.providerRequestMade,
      output: null, summary,
    }));
  }
  return audit(normalized, contract, baseResult(normalized, contract, handled));
}
