import express from 'express';
import { CONNECTOR_RUNTIME_ADAPTERS, ConnectorOrchestrationRuntime, sharedConnectorOrchestrationRuntime, type ConnectorAdapterId, type ConnectorActionKind } from '../runtime/connector-orchestration-runtime.js';
import { ConnectorOAuthRuntime, type OAuthClientAuthentication } from '../runtime/connector-oauth-runtime.js';
import { revokeManagedSecret, rotateManagedSecret, storeManagedSecret } from '../runtime/control-plane/secrets-layer.js';
import { getAuthenticatedSession } from '../runtime/account-auth.js';
import { requireMerchantDataScope } from '../runtime/merchant-portfolio.js';
import { parseGoogleDocCreateIntent } from '../runtime/google-doc-create-intent.js';

export const connectorOrchestrationRouter = express.Router();
export const connectorOAuthCallbackRouter = express.Router();
connectorOrchestrationRouter.use(express.json({ limit: '1mb' }));
connectorOAuthCallbackRouter.use(express.json({ limit: '64kb' }));
const runtime = sharedConnectorOrchestrationRuntime;
const oauthRuntime = new ConnectorOAuthRuntime();
const truth = { readOnlyDefault: true, noAutoExecution: true, operatorConfirmationRequired: true, auditRequired: true, tenantIsolationRequired: true, noFakeReadiness: true };
export const authenticatedConnectorTenant = (req: express.Request, res: express.Response): string => {
  const boundTenant = String(getAuthenticatedSession(res).account.defaultTenantId ?? '').trim();
  if (!boundTenant) throw new Error('AUTHENTICATED_TENANT_REQUIRED');
  const supplied = [req.header('x-tenant-id'), req.query.tenantId, req.body?.tenantId]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim());
  if (supplied.some((value) => value !== boundTenant)) throw new Error('AUTHENTICATED_TENANT_MISMATCH');
  return boundTenant;
};
const connectorConnection = (value: unknown) => {
  const connectionId = String(value ?? 'default').trim().toLowerCase() || 'default';
  if (!/^[a-z0-9][a-z0-9._-]{0,119}$/.test(connectionId)) throw new Error('INVALID_CONNECTOR_CONNECTION_ID');
  return connectionId;
};
const credentialScope = (tenantId: string, adapterId: string, connectionId = 'default') => connectionId === 'default'
  ? `connector/${tenantId}/${adapterId}`
  : `connector/${tenantId}/${adapterId}/${connectionId}`;
const sealedRef = (tenantId: string, adapterId: string, connectionId = 'default') => `sealed:${credentialScope(tenantId, adapterId, connectionId)}:credential`;
const validatedAdapter = (value: unknown): ConnectorAdapterId => {
  const adapterId = String(value ?? '') as ConnectorAdapterId;
  if (!CONNECTOR_RUNTIME_ADAPTERS.some((adapter) => adapter.adapterId === adapterId)) throw new Error('UNKNOWN_ADAPTER');
  return adapterId;
};
const authenticatedConnectorActor = (res: express.Response) => {
  const account = getAuthenticatedSession(res).account;
  const approvedBy = String(account.username ?? account.email ?? account.id ?? '').trim();
  if (!approvedBy) throw new Error('AUTHENTICATED_APPROVER_REQUIRED');
  return { approvedBy, approvalAuthMethod: 'SESSION' as const };
};

export function bindOAuthCredentialToConnectorRuntime(
  tenantId: string,
  exchange: {
    tokenStored?: boolean;
    credentialReference?: string;
    grantedScopes?: string[];
    refreshMaterialStored?: boolean;
    providerTokenEndpointValidated?: boolean;
    session?: { adapterId?: string; connectionId?: string };
  },
  connectorRuntime: Pick<ConnectorOrchestrationRuntime, 'registerCredential'> = runtime,
) {
  const adapterId = String(exchange.session?.adapterId ?? '');
  const connectionId = connectorConnection(exchange.session?.connectionId);
  if (!exchange.tokenStored || !exchange.credentialReference || !exchange.providerTokenEndpointValidated) {
    return { bindingStatus: 'TOKEN_NOT_READY' as const, connectorCredential: null };
  }
  if (!CONNECTOR_RUNTIME_ADAPTERS.some((adapter) => adapter.adapterId === adapterId)) {
    return { bindingStatus: 'OPEN_ADAPTER_TOKEN_VAULTED' as const, connectorCredential: null };
  }
  if (exchange.credentialReference !== sealedRef(tenantId, adapterId, connectionId)) {
    return { bindingStatus: 'TOKEN_SCOPE_MISMATCH' as const, connectorCredential: null };
  }
  const connectorCredential = connectorRuntime.registerCredential({
    tenantId,
    adapterId: adapterId as ConnectorAdapterId,
    connectionId,
    scopes: Array.isArray(exchange.grantedScopes) ? exchange.grantedScopes : [],
    secretReference: exchange.credentialReference,
    tokenRefreshReady: exchange.refreshMaterialStored === true,
  });
  return {
    bindingStatus: connectorCredential.tokenRefreshReady ? 'BOUND_REFRESH_READY' as const : 'BOUND_ACCESS_TOKEN_ONLY' as const,
    connectorCredential: { ...connectorCredential, secretReference: 'SEALED_MANAGED_REFERENCE' },
  };
}

// Channels the UI can ask for that have NO supported connector adapter. These
// must NOT fall through to Gmail — otherwise a configured Gmail account would
// make e.g. an iMessage request look READY and later execute as an email.
const UNSUPPORTED_CHANNEL = /\bi-?message|imessage|messages app|whatsapp|signal message|telegram\b/;

type GoogleVoiceOperation = {
  serviceId: 'google_sheets' | 'google_docs' | 'google_drive' | 'google_calendar' | 'google_contacts';
  actionId: string;
  payload: Record<string, unknown>;
  missing: string[];
};

function googleVoiceOperation(normalized: string, body: any, command = normalized): GoogleVoiceOperation | null {
  const deleting = /\b(delete|remove|trash|cancel)\b/.test(normalized);
  const creating = /\b(create|make|add|new|schedule)\b/.test(normalized);
  const missing: string[] = [];
  const required = (value: unknown, name: string) => {
    if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) missing.push(name);
    return value;
  };

  if (/\b(sheet|sheets|spreadsheet)\b/.test(normalized)) {
    return {
      serviceId: 'google_sheets', actionId: 'updateValues', missing,
      payload: {
        spreadsheetId: required(body?.spreadsheetId, 'spreadsheetId'),
        range: required(body?.range, 'range'),
        values: required(body?.values, 'values'),
        proposedDiff: body?.proposedDiff,
        targetStateReceipt: body?.targetStateReceipt,
      },
    };
  }
  if (/\b(google doc|docs|document)\b/.test(normalized)) {
    // A NEW doc ("create a document in my gmail titled X with the words Y") is createDocument —
    // title/body come from the spoken command unless the caller supplied them explicitly.
    const docCreate = parseGoogleDocCreateIntent(command);
    if (docCreate) {
      return {
        serviceId: 'google_docs', actionId: 'createDocument', missing,
        payload: {
          title: required(body?.title ?? docCreate.title, 'title'),
          ...((body?.body ?? docCreate.body) ? { body: body?.body ?? docCreate.body } : {}),
        },
      };
    }
    return {
      serviceId: 'google_docs', actionId: 'updateDocument', missing,
      payload: {
        documentId: required(body?.documentId, 'documentId'),
        requests: required(body?.requests, 'requests'),
        targetStateReceipt: body?.targetStateReceipt,
      },
    };
  }
  if (/\b(drive|google drive|file)\b/.test(normalized)) {
    const actionId = deleting ? 'deleteFile' : creating ? 'createFile' : 'updateFile';
    return {
      serviceId: 'google_drive', actionId, missing,
      payload: {
        ...(creating ? {} : { fileId: required(body?.fileId, 'fileId') }),
        ...(deleting ? {} : { metadata: required(body?.metadata ?? body?.body, 'metadata') }),
        targetStateReceipt: body?.targetStateReceipt,
      },
    };
  }
  if (/\b(calendar|event|meeting|appointment)\b/.test(normalized)) {
    const actionId = deleting ? 'deleteEvent' : creating ? 'createEvent' : 'updateEvent';
    return {
      serviceId: 'google_calendar', actionId, missing,
      payload: {
        calendarId: body?.calendarId ?? 'primary',
        ...(creating ? {} : { eventId: required(body?.eventId, 'eventId') }),
        ...(deleting ? {} : { event: required(body?.event ?? body?.body, 'event') }),
        targetStateReceipt: body?.targetStateReceipt,
      },
    };
  }
  if (/\b(contact|contacts|address book)\b/.test(normalized)) {
    const actionId = deleting ? 'deleteContact' : 'updateContact';
    return {
      serviceId: 'google_contacts', actionId, missing,
      payload: {
        resourceName: required(body?.resourceName, 'resourceName'),
        ...(deleting ? {} : { person: required(body?.person ?? body?.body, 'person') }),
        updatePersonFields: body?.updatePersonFields,
        targetStateReceipt: body?.targetStateReceipt,
      },
    };
  }
  return null;
}

function planConnectorVoiceCommand(command: string, body: any) {
  const normalized = command.toLowerCase();
  const unsupported = UNSUPPORTED_CHANNEL.test(normalized);
  const googleOperation = googleVoiceOperation(normalized, body, command);
  // Gmail is only chosen on an explicit email signal — never as a catch-all —
  // so an unrecognized or unsupported request cannot silently become an email.
  const adapterId: ConnectorAdapterId | null = unsupported ? null
    : googleOperation ? 'gmail'
    : normalized.includes('clover') || normalized.includes('menu') ? 'clover'
    : normalized.includes('sms') || normalized.includes('text ') ? 'sms_twilio'
    : normalized.includes('google chat') || normalized.includes('gchat') || normalized.includes('chat') ? 'google_chat'
    : normalized.includes('terminal') || normalized.includes('shell') || normalized.includes('command') ? 'os_terminal'
    : normalized.includes('email') || normalized.includes('e-mail') || normalized.includes('gmail') || normalized.includes('mail') ? 'gmail'
    : null;
  if (!adapterId) {
    // Fail closed: no supported connector maps this request. The UI treats a
    // null adapter as CONFIG_REQUIRED/blocked, never READY.
    const owner = body?.owner ? String(body.owner) : null;
    return {
      inputMode: body?.inputMode === 'typed' ? 'typed_fallback_same_runtime' : 'native_voice_primary',
      command,
      adapterId: null,
      actionKind: null,
      unsupported: true,
      reason: unsupported ? 'NO_SUPPORTED_ADAPTER_FOR_CHANNEL' : 'NO_SUPPORTED_ADAPTER_FOR_REQUEST',
      naturalLanguageRequest: command,
      payload: {},
      nextRoute: '/api/connector-orchestration/proposals',
      capacityGate: { owner, resources: [], blockers: ['no_supported_connector'], decision: 'refuse', feasibleAlternative: 'Configure a supported connector (Gmail, Google Chat, SMS, Clover, OS terminal) or route this request to a different channel.' },
      evidencePacketRequired: true,
      digitalTwinObjectsRequired: true,
      operatorConfirmationRequired: true,
      noAutoExecution: true,
      noChatbotBypass: true,
    };
  }
  const actionKind = googleOperation ? 'apply'
    : adapterId === 'clover' ? (normalized.includes('apply') || normalized.includes('update') ? 'apply' : 'read')
    : adapterId === 'os_terminal' ? 'terminal_command'
    : normalized.includes('draft') ? 'draft' : 'send';
  const payload = googleOperation ? { ...googleOperation.payload, providerServiceId: googleOperation.serviceId, providerActionId: googleOperation.actionId }
    : adapterId === 'os_terminal' ? { commandId: normalized.includes('list') ? 'list-workspace' : normalized.includes('where') || normalized.includes('pwd') ? 'pwd' : 'node-version' }
    : adapterId === 'sms_twilio' ? { to: body?.to ?? '', body: body?.message ?? command }
    : adapterId === 'google_chat' ? { text: body?.message ?? command }
    : adapterId === 'clover' ? { endpoint: body?.endpoint ?? 'items', body: body?.body ?? {} }
    : { to: body?.to ?? '', subject: body?.subject ?? 'Solomon governed message', body: body?.message ?? command };
  const owner = body?.owner ? String(body.owner) : null;
  const connectionId = connectorConnection(body?.connectionId);
  const resources = Array.isArray(body?.resources) ? body.resources : [];
  const blockers = [...(Array.isArray(body?.blockers) ? body.blockers : []), ...(googleOperation?.missing.map((field) => `missing_${field}`) ?? [])];
  const capacityDecision = !owner ? 'defer' : blockers.length ? 'reroute' : resources.length ? 'proceed' : 'defer';
  return {
    inputMode: body?.inputMode === 'typed' ? 'typed_fallback_same_runtime' : 'native_voice_primary',
    command,
    adapterId,
    connectionId,
    actionKind,
    naturalLanguageRequest: command,
    payload,
    nextRoute: '/api/connector-orchestration/proposals',
    capacityGate: { owner, resources, blockers, decision: capacityDecision, feasibleAlternative: capacityDecision === 'proceed' ? null : 'Collect owner, resources, and missing operational details before approval.' },
    evidencePacketRequired: true,
    digitalTwinObjectsRequired: true,
    operatorConfirmationRequired: true,
    noAutoExecution: true,
    noChatbotBypass: true,
  };
}

function orchestrationError(res: express.Response, error: unknown) {
  const message = error instanceof Error ? error.message : 'CONNECTOR_ORCHESTRATION_FAILED';
  const status = message.startsWith('AUTHENTICATED_TENANT_') ? 403 : 400;
  res.status(status).json({ ok:false, ...truth, error:message });
}
function safe<T>(res: express.Response, fn: () => T) { try { res.json({ ok:true, ...truth, data: fn() }); } catch (error) { orchestrationError(res, error); } }
async function safeAsync<T>(res: express.Response, fn: () => Promise<T>) { try { res.json({ ok:true, ...truth, data: await fn() }); } catch (error) { orchestrationError(res, error); } }
const callbackWantsHtml = (req: express.Request) => req.method === 'GET'
  && String(req.header('accept') ?? '').toLowerCase().includes('text/html');

const callbackHtml = (input: { accepted: boolean; error?: string; providerDenied?: boolean }) => {
  const title = input.accepted
    ? input.providerDenied ? 'Google access was not granted' : 'Google authorization received'
    : input.error === 'OAUTH_STATE_REQUIRED' ? 'Start this connection inside Solomon' : 'Google authorization was not accepted';
  const explanation = input.accepted
    ? input.providerDenied
      ? 'No credential was created. Return to Solomon if you want to start the read-only sign-in again.'
      : 'The one-time response was validated. Return to Solomon and choose Complete connection to seal the read-only credential.'
    : input.error === 'OAUTH_STATE_REQUIRED'
      ? 'This address is a return address, not a sign-in page. Opening it directly cannot connect Google because the one-time OAuth state is missing.'
      : 'Solomon rejected this response safely. Return to Settings and start a new Google sign-in.';
  const status = input.accepted ? input.providerDenied ? 'NOT CONNECTED' : 'CALLBACK VALIDATED' : 'NOT CONNECTED';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>
  :root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#071019;color:#dcebf4;font:16px/1.55 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.card{width:min(680px,calc(100% - 32px));padding:36px;border:1px solid #1d7188;border-radius:18px;background:linear-gradient(145deg,#0b1722,#08121b);box-shadow:0 24px 80px #0008}.eyebrow{color:#53d8e8;font-size:12px;font-weight:750;letter-spacing:.18em}.status{display:inline-block;margin:10px 0 24px;padding:6px 10px;border:1px solid #2fcbb8;border-radius:999px;color:#71ead8;font-size:12px;font-weight:750;letter-spacing:.08em}h1{margin:0 0 12px;font-size:clamp(28px,5vw,42px);line-height:1.1}p{margin:0;color:#aac0cc}.steps{margin:28px 0 0;padding:22px 24px;border-radius:12px;background:#0d1d29;color:#c9dce5}.steps b{color:#fff}.fine{margin-top:20px;color:#718b99;font-size:13px}
</style></head><body><main class="card"><div class="eyebrow">SOLOMON · GOOGLE WORKSPACE</div><div class="status">${status}</div><h1>${title}</h1><p>${explanation}</p>${!input.accepted && input.error === 'OAUTH_STATE_REQUIRED' ? '<div class="steps"><b>Correct path</b><br>1. In Google Cloud, add this address as an authorized redirect URI.<br>2. Return to Solomon Settings and paste the OAuth client ID and secret.<br>3. Choose <b>Begin Google sign-in</b>. I will open the state-bound Google page for you.</div>' : ''}<div class="fine">No token exchange or Google data access occurred on this page.</div></main></body></html>`;
};

function callbackResponse(req: express.Request, res: express.Response, input: { state: string; code?: string; error?: string }) {
  try {
    const data = oauthRuntime.handleCallback(input);
    if (callbackWantsHtml(req)) {
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
      return res.status(200).type('html').send(callbackHtml({ accepted: true, providerDenied: data.session.status === 'DENIED' }));
    }
    return res.json({ ok: true, callbackAccepted: true, tokenExchangePerformed: false, operatorConfirmationRequired: true, data });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'OAUTH_CALLBACK_FAILED';
    if (callbackWantsHtml(req)) {
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
      return res.status(400).type('html').send(callbackHtml({ accepted: false, error: message }));
    }
    return res.status(400).json({ ok: false, callbackAccepted: false, tokenExchangePerformed: false, operatorConfirmationRequired: true, error: message });
  }
}

// Provider redirects cannot attach Solomon's bearer session. This narrowly scoped
// callback is authenticated by the high-entropy, single-use state value. It may
// seal a code/denial only; token exchange remains on the ROOT-protected router.
connectorOAuthCallbackRouter.get('/', (req,res) => callbackResponse(req, res, { state: String(req.query.state ?? ''), code: req.query.code === undefined ? undefined : String(req.query.code), error: req.query.error === undefined ? undefined : String(req.query.error) }));
connectorOAuthCallbackRouter.post('/', (req,res) => callbackResponse(req, res, { state: String(req.body?.state ?? ''), code: req.body?.code === undefined ? undefined : String(req.body.code), error: req.body?.error === undefined ? undefined : String(req.body.error) }));

connectorOrchestrationRouter.get('/adapters', (req,res)=>safe(res, () => runtime.listAdapters(authenticatedConnectorTenant(req, res), connectorConnection(req.query.connectionId))));
connectorOrchestrationRouter.get('/readiness', (req,res)=>safe(res, () => { const tenantId = authenticatedConnectorTenant(req, res); const connectionId = connectorConnection(req.query.connectionId); return { tenantId, connectionId, nativeVoicePrimary: true, nativeInternetTransports: true, decisionConsoleProposalRoute: '/api/connector-orchestration/proposals', adapters: runtime.listAdapters(tenantId, connectionId).map((adapter) => ({ ...adapter, morningGate: adapter.configured && adapter.tokenRefreshReady ? 'READY_FOR_OPERATOR_CONFIRMED_PROPOSALS' : 'CONFIG_REQUIRED' })), noAutoExecution: true, noFakeReadiness: true }; }));
connectorOrchestrationRouter.get('/oauth/status', (req,res)=>safe(res, () => oauthRuntime.status(authenticatedConnectorTenant(req, res))));
connectorOrchestrationRouter.post('/oauth/clients/register', (req,res)=>safe(res, () => oauthRuntime.registerClient({
  tenantId: authenticatedConnectorTenant(req, res), adapterId: String(req.body?.adapterId ?? ''), authorizationEndpoint: String(req.body?.authorizationEndpoint ?? ''),
  tokenEndpoint: String(req.body?.tokenEndpoint ?? ''), clientId: String(req.body?.clientId ?? ''),
  clientSecret: req.body?.clientSecret === undefined ? undefined : String(req.body.clientSecret), redirectUri: String(req.body?.redirectUri ?? ''),
  clientAuthentication: req.body?.clientAuthentication as OAuthClientAuthentication | undefined,
  authorizationParameters: req.body?.authorizationParameters, tokenParameters: req.body?.tokenParameters,
  operatorConfirmed: req.body?.operatorConfirmed === true,
})));
connectorOrchestrationRouter.post('/oauth/authorize', (req,res)=>safe(res, () => oauthRuntime.beginAuthorization({ tenantId: authenticatedConnectorTenant(req, res), adapterId: String(req.body?.adapterId ?? ''), connectionId: connectorConnection(req.body?.connectionId), scopes: Array.isArray(req.body?.scopes) ? req.body.scopes : [], ttlSeconds: req.body?.ttlSeconds })));
connectorOrchestrationRouter.get('/oauth/callback', (req,res)=>safe(res, () => oauthRuntime.handleCallback({ tenantId: authenticatedConnectorTenant(req, res), state: String(req.query.state ?? ''), code: req.query.code === undefined ? undefined : String(req.query.code), error: req.query.error === undefined ? undefined : String(req.query.error) })));
connectorOrchestrationRouter.post('/oauth/callback', (req,res)=>safe(res, () => oauthRuntime.handleCallback({ tenantId: authenticatedConnectorTenant(req, res), state: String(req.body?.state ?? ''), code: req.body?.code === undefined ? undefined : String(req.body.code), error: req.body?.error === undefined ? undefined : String(req.body.error) })));
connectorOrchestrationRouter.post('/oauth/sessions/:sessionId/exchange', (req,res)=>safeAsync(res, async () => {
  const tenantId = authenticatedConnectorTenant(req, res);
  const exchange = await oauthRuntime.exchangeAuthorizationCode({ tenantId, sessionId: req.params.sessionId, operatorConfirmed: req.body?.operatorConfirmed === true });
  return { ...exchange, ...bindOAuthCredentialToConnectorRuntime(tenantId, exchange) };
}));
connectorOrchestrationRouter.post('/oauth/clients/:adapterId/refresh', (req,res)=>safeAsync(res, async () => {
  const tenantId = authenticatedConnectorTenant(req, res);
  const exchange = await oauthRuntime.refresh({ tenantId, adapterId: req.params.adapterId, connectionId: connectorConnection(req.body?.connectionId), operatorConfirmed: req.body?.operatorConfirmed === true });
  return { ...exchange, ...bindOAuthCredentialToConnectorRuntime(tenantId, exchange) };
}));
connectorOrchestrationRouter.post('/voice-command/plan', (req,res)=>safe(res, () => { authenticatedConnectorTenant(req, res); return planConnectorVoiceCommand(String(req.body?.command ?? req.body?.transcript ?? ''), req.body); }));
connectorOrchestrationRouter.post('/credentials/register', (req,res)=>safe(res, () => runtime.registerCredential({ tenantId:authenticatedConnectorTenant(req, res), adapterId:String(req.body?.adapterId) as ConnectorAdapterId, connectionId:connectorConnection(req.body?.connectionId), scopes:Array.isArray(req.body?.scopes) ? req.body.scopes : [], secretReference:req.body?.secretReference ? String(req.body.secretReference) : undefined, tokenRefreshReady:req.body?.tokenRefreshReady === true })));
connectorOrchestrationRouter.post('/credentials/store', (req,res)=>safe(res, () => {
  if (req.body?.operatorConfirmed !== true) throw new Error('OPERATOR_CONFIRMATION_REQUIRED');
  const tenantId = authenticatedConnectorTenant(req, res); const adapterId = validatedAdapter(req.body?.adapterId); const connectionId = connectorConnection(req.body?.connectionId); const clearText = String(req.body?.secret ?? '');
  const stored = storeManagedSecret({ scope: credentialScope(tenantId, adapterId, connectionId), secretType: 'credential', clearText, actorId: 'connector-operator', metadata: { tenantId, adapterId, connectionId, purpose: 'connector-transport' } });
  const credential = runtime.registerCredential({ tenantId, adapterId, connectionId, scopes: Array.isArray(req.body?.scopes) ? req.body.scopes : [], secretReference: sealedRef(tenantId, adapterId, connectionId), tokenRefreshReady: req.body?.tokenRefreshReady === true });
  return { credential: { ...credential, secretReference: 'SEALED_MANAGED_REFERENCE' }, secretId: stored.record.id, clearTextReturned: false };
}));
connectorOrchestrationRouter.post('/credentials/rotate', (req,res)=>safe(res, () => {
  const tenantId = authenticatedConnectorTenant(req, res); const adapterId = validatedAdapter(req.body?.adapterId); const connectionId = connectorConnection(req.body?.connectionId);
  const rotation = rotateManagedSecret({ scope: credentialScope(tenantId, adapterId, connectionId), secretType: 'credential', nextClearText: String(req.body?.secret ?? ''), actorId: 'connector-operator', metadata: { tenantId, adapterId, connectionId, purpose: 'connector-transport' } });
  const credential = runtime.registerCredential({ tenantId, adapterId, connectionId, scopes: Array.isArray(req.body?.scopes) ? req.body.scopes : [], secretReference: sealedRef(tenantId, adapterId, connectionId), tokenRefreshReady: req.body?.tokenRefreshReady === true });
  return { credential: { ...credential, secretReference: 'SEALED_MANAGED_REFERENCE' }, rotation, clearTextReturned: false };
}));
connectorOrchestrationRouter.post('/credentials/revoke', (req,res)=>safe(res, () => {
  const tenantId = authenticatedConnectorTenant(req, res); const adapterId = validatedAdapter(req.body?.adapterId); const connectionId = connectorConnection(req.body?.connectionId); const reason = String(req.body?.reason ?? 'operator_revoked');
  const access = revokeManagedSecret({ scope: credentialScope(tenantId, adapterId, connectionId), secretType: 'credential', actorId: 'connector-operator', reason });
  return { credential: runtime.revokeCredential({ tenantId, adapterId, connectionId, reason }), access, clearTextReturned: false };
}));
connectorOrchestrationRouter.post('/proposals', (req,res)=>safe(res, () => {
  const tenantId = authenticatedConnectorTenant(req, res);
  const merchantAccountId = req.body?.merchantAccountId ? String(req.body.merchantAccountId) : undefined;
  const dataScopeId = merchantAccountId ? requireMerchantDataScope(tenantId, merchantAccountId) : undefined;
  const payload = { ...(req.body?.payload ?? {}) } as Record<string, unknown>;
  if (req.body?.providerServiceId !== undefined) payload.providerServiceId = String(req.body.providerServiceId);
  if (req.body?.providerActionId !== undefined) payload.providerActionId = String(req.body.providerActionId);
  return runtime.createProposal({ tenantId, adapterId:validatedAdapter(req.body?.adapterId), connectionId:connectorConnection(req.body?.connectionId), merchantAccountId, dataScopeId, actionKind:String(req.body?.actionKind) as ConnectorActionKind, naturalLanguageRequest:String(req.body?.naturalLanguageRequest ?? ''), payload, owner:req.body?.owner ? String(req.body.owner) : undefined, resources:Array.isArray(req.body?.resources) ? req.body.resources : [], blockers:Array.isArray(req.body?.blockers) ? req.body.blockers : [] });
}));
connectorOrchestrationRouter.post('/proposals/:proposalId/approve', (req,res)=>safe(res, () => runtime.approveProposal({ tenantId:authenticatedConnectorTenant(req, res), proposalId:req.params.proposalId, operatorConfirmed:req.body?.operatorConfirmed === true, ...authenticatedConnectorActor(res) })));
connectorOrchestrationRouter.post('/proposals/:proposalId/execute', (req,res)=>safeAsync(res, () => runtime.executeApproved({ tenantId:authenticatedConnectorTenant(req, res), proposalId:req.params.proposalId, operatorConfirmed:req.body?.operatorConfirmed === true })));
connectorOrchestrationRouter.get('/audits', (req,res)=>safe(res, () => runtime.listAudits(authenticatedConnectorTenant(req, res))));
connectorOrchestrationRouter.post('/test/reset', (_req,res)=>{ if (process.env.NODE_ENV !== 'test') return res.status(403).json({ ok:false, error:'TEST_ONLY' }); runtime.resetForTests(); oauthRuntime.resetForTests(); res.json({ ...truth, data:{ reset:true } }); });
