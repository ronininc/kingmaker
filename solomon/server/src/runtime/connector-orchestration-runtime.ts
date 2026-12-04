import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { executeConnectorTransport, isSecretReferenceResolvable, isHttpReadCredentialHostBound } from './connector-transports.js';
import { sharedConnectorPermissionGrantRuntime, type PermissionGrantScope } from './connector-permission-grants.js';
import { assertTokenOnlyPaymentPayload, PaymentAccountDataBoundaryError } from './payment-account-data-boundary.js';

export type ConnectorAdapterId = 'gmail' | 'google_chat' | 'sms_twilio' | 'clover' | 'os_terminal' | 'http_read' | 'mcp_generic' | 'cloudflare';
export type ConnectorActionKind = 'read' | 'draft' | 'send' | 'apply' | 'terminal_command';

// Map a connector action to the permission-grant scope its egress requires.
const ACTION_KIND_TO_GRANT_SCOPE: Record<ConnectorActionKind, PermissionGrantScope> = {
  read: 'connector_read',
  draft: 'draft_create',
  send: 'send_message',
  apply: 'connector_write',
  terminal_command: 'terminal_command',
};
export type ConnectorProposalState = 'PROPOSED' | 'APPROVED' | 'EXECUTED' | 'BLOCKED' | 'FAILED' | 'ROLLED_BACK';
export type ConnectorExecutionState = 'CONFIG_REQUIRED' | 'AWAITING_APPROVAL' | 'READY_FOR_EXECUTION' | 'EXECUTED' | 'BLOCKED' | 'FAILED';

export interface ConnectorCredentialStatus {
  tenantId: string;
  adapterId: ConnectorAdapterId;
  connectionId: string;
  configured: boolean;
  scopes: string[];
  secretStored: boolean;
  secretReference: string | null;
  tokenRefreshReady: boolean;
  lastFailure: string | null;
}

export interface ConnectorProposal {
  proposalId: string;
  tenantId: string;
  adapterId: ConnectorAdapterId;
  connectionId: string;
  merchantAccountId: string | null;
  dataScopeId: string | null;
  actionKind: ConnectorActionKind;
  providerServiceId: string | null;
  providerActionId: string | null;
  requiredScopeGroups: string[][];
  naturalLanguageRequest: string;
  payload: Record<string, unknown>;
  state: ConnectorProposalState;
  owner: string | null;
  blockers: string[];
  resources: string[];
  capacityDecision: 'proceed' | 'defer' | 'reroute' | 'refuse';
  evidencePacketRequired: true;
  digitalTwinObjectsRequired: true;
  operatorConfirmationRequired: true;
  approvedBy: string | null;
  approvalAuthMethod: 'SESSION' | 'ROOT_LOCAL' | 'SIGNED_TOKEN' | null;
  rollbackPlan: { available: boolean; steps: string[] };
  auditIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ConnectorAuditEvent {
  auditId: string;
  tenantId: string;
  proposalId: string;
  adapterId: ConnectorAdapterId;
  connectionId: string;
  action: string;
  status: ConnectorExecutionState | ConnectorProposalState;
  summary: string;
  createdAt: string;
}

interface StoreShape { credentials: ConnectorCredentialStatus[]; proposals: ConnectorProposal[]; audits: ConnectorAuditEvent[]; }

const defaultStore = (): StoreShape => ({ credentials: [], proposals: [], audits: [] });
const now = () => new Date().toISOString();
const id = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
const connectionPattern = /^[a-z0-9][a-z0-9._-]{0,119}$/;
const connection = (value: unknown) => {
  const result = String(value ?? 'default').trim().toLowerCase() || 'default';
  if (!connectionPattern.test(result)) throw new Error('INVALID_CONNECTOR_CONNECTION_ID');
  return result;
};

export const CONNECTOR_RUNTIME_ADAPTERS: Array<{ adapterId: ConnectorAdapterId; label: string; writeCapable: boolean; requiredScopes: string[]; credentialless?: boolean }> = [
  { adapterId: 'gmail', label: 'Gmail', writeCapable: true, requiredScopes: ['gmail.readonly', 'gmail.compose', 'gmail.send'] },
  { adapterId: 'google_chat', label: 'Google Chat', writeCapable: true, requiredScopes: ['chat.messages.readonly', 'chat.messages.create'] },
  { adapterId: 'sms_twilio', label: 'SMS / Twilio', writeCapable: true, requiredScopes: ['messages.read', 'messages.create'] },
  { adapterId: 'clover', label: 'Clover', writeCapable: true, requiredScopes: ['merchant.read', 'merchant.write'] },
  { adapterId: 'os_terminal', label: 'OS terminal', writeCapable: true, requiredScopes: ['terminal.allowlisted'], credentialless: true },
  // The first REAL live-READ transport (server/src/runtime/connector-transports.ts): a governed,
  // SSRF-pinned authenticated HTTP GET. Read-only (no write path), so it never mutates a provider;
  // it requires a resolvable credential, which is exactly what flips it from demo to live.
  { adapterId: 'http_read', label: 'HTTP/REST read', writeCapable: false, requiredScopes: ['http.read'] },
  { adapterId: 'mcp_generic', label: 'Generic MCP Connector', writeCapable: true, requiredScopes: ['mcp.tools.read', 'mcp.tools.execute'] },
  { adapterId: 'cloudflare', label: 'Cloudflare (D1 / KV / R2 / Workers)', writeCapable: true, requiredScopes: ['cloudflare.read', 'cloudflare.write'] },
];

const PROVIDER_SCOPE_GROUPS: Readonly<Record<string, string[][]>> = {
  'gmail.sendMessage': [['gmail.send', 'https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/gmail.compose', 'https://mail.google.com/']],
  'gmail.bulkModifyMessages': [['gmail.modify', 'https://www.googleapis.com/auth/gmail.modify', 'https://mail.google.com/']],
  'google_calendar.createEvent': [['calendar.events', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar']],
  'google_calendar.updateEvent': [['calendar.events', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar']],
  'google_calendar.deleteEvent': [['calendar.events', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar']],
  'google_contacts.updateContact': [['contacts', 'https://www.googleapis.com/auth/contacts']],
  'google_contacts.deleteContact': [['contacts', 'https://www.googleapis.com/auth/contacts']],
  'google_drive.createFile': [['drive.file', 'https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/drive']],
  'google_drive.updateFile': [['drive.file', 'https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/drive']],
  'google_drive.deleteFile': [['drive.file', 'https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/drive']],
  'google_drive.bulkModifyFiles': [['drive', 'https://www.googleapis.com/auth/drive']],
  // documents.create accepts documents, drive or drive.file; the follow-up insertText on a doc this app created does too.
  'google_docs.createDocument': [['documents', 'https://www.googleapis.com/auth/documents', 'https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/drive']],
  'google_docs.updateDocument': [['documents', 'https://www.googleapis.com/auth/documents']],
  'google_sheets.updateValues': [['spreadsheets', 'https://www.googleapis.com/auth/spreadsheets']],
  'google_chat.sendMessage': [['chat.messages.create', 'https://www.googleapis.com/auth/chat.messages.create', 'https://www.googleapis.com/auth/chat.messages']],
  'messages_sms.sendMessage': [['messages.create']],
  'messages_sms.bulkSendMessages': [['messages.create']],
  'clover.refundPayment': [['merchant.write']],
  'clover.bulkModifyInventory': [['merchant.write']],
  'clover.applyMenuChanges': [['merchant.write']],
  'mcp.listTools': [['mcp.tools.read']],
  'mcp.callTool': [['mcp.tools.execute']],
  'cloudflare.listD1Databases': [['cloudflare.read']],
  'cloudflare.listKvNamespaces': [['cloudflare.read']],
  'cloudflare.listR2Buckets': [['cloudflare.read']],
  'cloudflare.writeKvValue': [['cloudflare.write']],
};

function providerMetadata(payload: Record<string, unknown>, adapterId: ConnectorAdapterId, actionKind: ConnectorActionKind) {
  const providerServiceId = typeof payload.providerServiceId === 'string' ? payload.providerServiceId.trim().toLowerCase() : null;
  const providerActionId = typeof payload.providerActionId === 'string' ? payload.providerActionId.trim() : null;
  const key = providerServiceId && providerActionId ? `${providerServiceId}.${providerActionId}` : '';
  if ((providerServiceId === null) !== (providerActionId === null)) throw new Error('PROVIDER_SERVICE_ACTION_PAIR_REQUIRED');
  if (key && !PROVIDER_SCOPE_GROUPS[key]) throw new Error('UNSUPPORTED_PROVIDER_OPERATION');
  const expectedAdapter = providerServiceId === 'messages_sms' ? 'sms_twilio'
    : providerServiceId === 'google_chat' ? 'google_chat'
      : providerServiceId === 'gmail' || providerServiceId?.startsWith('google_') ? 'gmail'
        : providerServiceId === 'clover' ? 'clover'
          : providerServiceId === 'mcp' ? 'mcp_generic'
            : providerServiceId === 'cloudflare' ? 'cloudflare' : null;
  if (expectedAdapter && expectedAdapter !== adapterId) throw new Error('PROVIDER_ADAPTER_MISMATCH');
  const fallback = CONNECTOR_RUNTIME_ADAPTERS.find((entry) => entry.adapterId === adapterId)?.requiredScopes ?? [];
  const requiredScopeGroups = PROVIDER_SCOPE_GROUPS[key] ?? (actionKind === 'read' ? fallback.filter((scope) => scope.includes('read')).map((scope) => [scope]) : fallback.slice(-1).map((scope) => [scope]));
  return { providerServiceId, providerActionId, requiredScopeGroups };
}

function hasRequiredScopes(credentialScopes: string[], groups: string[][]): boolean {
  const granted = new Set(credentialScopes.map((scope) => scope.trim()).filter(Boolean));
  return groups.every((alternatives) => alternatives.some((scope) => granted.has(scope)));
}

export class ConnectorOrchestrationRuntime {
  private storePath: string;
  constructor(storePath = process.env.SOLOMON_CONNECTOR_ORCHESTRATION_STORE ?? '.test-runtime/connector-orchestration-store.json') {
    this.storePath = resolve(storePath);
  }
  private read(): StoreShape {
    if (!existsSync(this.storePath)) return defaultStore();
    try {
      const stored = JSON.parse(readFileSync(this.storePath, 'utf8')) as StoreShape;
      return {
        credentials: (stored.credentials ?? []).map((item) => ({ ...item, connectionId: connection(item.connectionId) })),
        proposals: (stored.proposals ?? []).map((item) => ({ ...item, connectionId: connection(item.connectionId), merchantAccountId: item.merchantAccountId ?? null, dataScopeId: item.dataScopeId ?? null, providerServiceId: item.providerServiceId ?? null, providerActionId: item.providerActionId ?? null, requiredScopeGroups: item.requiredScopeGroups ?? [], approvedBy: item.approvedBy ?? null, approvalAuthMethod: item.approvalAuthMethod ?? null })),
        audits: (stored.audits ?? []).map((item) => ({ ...item, connectionId: connection(item.connectionId) })),
      };
    } catch { return defaultStore(); }
  }
  private write(store: StoreShape): void {
    mkdirSync(dirname(this.storePath), { recursive: true });
    writeFileSync(this.storePath, JSON.stringify(store, null, 2));
  }
  listAdapters(tenantId: string, connectionId = 'default') {
    const store = this.read();
    const selectedConnection = connection(connectionId);
    return CONNECTOR_RUNTIME_ADAPTERS.map((adapter) => {
      const credential = store.credentials.find((item) => item.tenantId === tenantId && item.adapterId === adapter.adapterId && item.connectionId === selectedConnection);
      // A registered reference is not enough — the secret must actually resolve
      // at execution time, or readiness would claim READY while execution
      // returns CONFIG_REQUIRED. `configured` therefore requires a resolvable ref.
      const secretResolvable = adapter.credentialless === true
        || (credential?.secretReference ? isSecretReferenceResolvable(credential.secretReference) : false);
      // http_read additionally requires a HOST BINDING: governedHttpRead blocks every request made with an
      // unbound bearer, so an unbound http_read credential is not invocable and must not surface as
      // configured/live even when its secret resolves.
      const httpReadUsable = adapter.adapterId !== 'http_read'
        || (credential?.secretReference ? isHttpReadCredentialHostBound(credential.secretReference) : false);
      const configured = adapter.credentialless === true || (credential?.configured === true && secretResolvable && httpReadUsable);
      // The lane an operator surface renders. A credentialed adapter is DEMO (not usable — no
      // credential to promote it) until its secret actually resolves, then LIVE. This is the
      // credentialed mirror of the reference-connector lane in connectors/connector-runtime.ts:
      // there a lane is a fixed fixture; here it flips the moment a resolvable credential exists.
      const lane: 'live' | 'demo' = configured ? 'live' : 'demo';
      return { ...adapter, tenantId, connectionId: selectedConnection, lane, configured, secretResolvable, tokenRefreshReady: credential?.tokenRefreshReady === true, status: configured ? 'CONFIGURED_PERMISSION_GATED' : 'CONFIG_REQUIRED', noFakeReadiness: true };
    });
  }
  /**
   * Partition the tenant's connector adapters into live and demo lanes. A connector is LIVE only
   * when it has a real transport AND a resolvable credential (or is credentialless, like the
   * allowlisted OS terminal); otherwise it is DEMO. This is the credentialed counterpart to the
   * reference-connector partitionByLane in routes/connectors.ts, and it is the surface that flips
   * a read connector demo→live once the operator's credential is present.
   */
  partitionByLane(tenantId: string, connectionId = 'default') {
    const adapters = this.listAdapters(tenantId, connectionId);
    return {
      adapters,
      live_adapter_ids: adapters.filter((adapter) => adapter.lane === 'live').map((adapter) => adapter.adapterId),
      demo_adapter_ids: adapters.filter((adapter) => adapter.lane === 'demo').map((adapter) => adapter.adapterId),
    };
  }
  registerCredential(input: { tenantId: string; adapterId: ConnectorAdapterId; connectionId?: string; scopes?: string[]; secretReference?: string; tokenRefreshReady?: boolean }) {
    const store = this.read();
    const adapter = CONNECTOR_RUNTIME_ADAPTERS.find((item) => item.adapterId === input.adapterId);
    if (!adapter) throw new Error('UNKNOWN_ADAPTER');
    const connectionId = connection(input.connectionId);
    const credential: ConnectorCredentialStatus = { tenantId: input.tenantId, adapterId: input.adapterId, connectionId, configured: Boolean(input.secretReference), scopes: input.scopes ?? [], secretStored: input.secretReference?.startsWith('sealed:') === true, secretReference: input.secretReference ?? null, tokenRefreshReady: input.tokenRefreshReady === true, lastFailure: input.secretReference ? null : 'SECRET_REFERENCE_REQUIRED' };
    store.credentials = store.credentials.filter((item) => !(item.tenantId === input.tenantId && item.adapterId === input.adapterId && item.connectionId === connectionId));
    store.credentials.push(credential);
    this.write(store);
    return credential;
  }
  revokeCredential(input: { tenantId: string; adapterId: ConnectorAdapterId; connectionId?: string; reason: string }) {
    const store = this.read();
    const connectionId = connection(input.connectionId);
    const credential = store.credentials.find((item) => item.tenantId === input.tenantId && item.adapterId === input.adapterId && item.connectionId === connectionId);
    if (!credential) throw new Error('CONNECTOR_CREDENTIAL_NOT_FOUND');
    credential.configured = false; credential.tokenRefreshReady = false; credential.lastFailure = `REVOKED:${input.reason.slice(0, 160)}`;
    this.write(store);
    return { tenantId: input.tenantId, adapterId: input.adapterId, connectionId, configured: false, tokenRefreshReady: false, revoked: true };
  }
  createProposal(input: { tenantId: string; adapterId: ConnectorAdapterId; connectionId?: string; merchantAccountId?: string; dataScopeId?: string; actionKind: ConnectorActionKind; naturalLanguageRequest: string; payload?: Record<string, unknown>; owner?: string; resources?: string[]; blockers?: string[] }) {
    assertTokenOnlyPaymentPayload({
      tenantId: input.tenantId,
      surface: 'connector-proposal',
      payload: { naturalLanguageRequest: input.naturalLanguageRequest, payload: input.payload ?? {} },
      actorId: 'connector-orchestration',
    });
    const store = this.read();
    const resources = input.resources ?? [];
    const blockers = input.blockers ?? [];
    // Normalize the initiating principal at WRITE time so capacity and the SoD comparison see the
    // SAME value. A blank/whitespace owner is treated as ABSENT (null) → capacity 'defer' → BLOCKED
    // below. This closes the whitespace-owner self-approval bypass (a ' ' owner was truthy for
    // capacity yet trimmed-empty for the SoD guard, skipping the check while the write approved).
    const ownerNormalized = typeof input.owner === 'string' ? input.owner.trim() : '';
    const owner = ownerNormalized.length > 0 ? ownerNormalized : null;
    const capacityDecision: ConnectorProposal['capacityDecision'] = !owner ? 'defer' : blockers.length ? 'reroute' : resources.length ? 'proceed' : 'defer';
    const merchantAccountId = input.merchantAccountId ? String(input.merchantAccountId).trim() : null;
    const dataScopeId = input.dataScopeId ? String(input.dataScopeId).trim() : null;
    if ((merchantAccountId === null) !== (dataScopeId === null)) throw new Error('MERCHANT_DATA_SCOPE_PAIR_REQUIRED');
    if (!CONNECTOR_RUNTIME_ADAPTERS.some((entry) => entry.adapterId === input.adapterId)) throw new Error('UNKNOWN_ADAPTER');
    if (!(['read', 'draft', 'send', 'apply', 'terminal_command'] as string[]).includes(input.actionKind)) throw new Error('UNKNOWN_CONNECTOR_ACTION_KIND');
    const payload = input.payload ?? {};
    const metadata = providerMetadata(payload, input.adapterId, input.actionKind);
    const rollbackSteps = Array.isArray(payload.rollbackPlan)
      ? payload.rollbackPlan.map(String).filter(Boolean).slice(0, 20)
      : typeof payload.compensatingAction === 'string' && payload.compensatingAction.trim()
        ? [payload.compensatingAction.trim()]
        : ['Record prior state or immutable send payload', 'Apply only after authenticated confirmation', 'Verify provider result', 'Use provider reversal where supported or issue an audited corrective action'];
    const proposal: ConnectorProposal = { proposalId: id('connector_proposal'), tenantId: input.tenantId, adapterId: input.adapterId, connectionId: connection(input.connectionId), merchantAccountId, dataScopeId, actionKind: input.actionKind, providerServiceId: metadata.providerServiceId, providerActionId: metadata.providerActionId, requiredScopeGroups: metadata.requiredScopeGroups, naturalLanguageRequest: input.naturalLanguageRequest, payload, state: 'PROPOSED', owner, blockers, resources, capacityDecision, evidencePacketRequired: true, digitalTwinObjectsRequired: true, operatorConfirmationRequired: true, approvedBy: null, approvalAuthMethod: null, rollbackPlan: { available: rollbackSteps.length > 0, steps: rollbackSteps }, auditIds: [], createdAt: now(), updatedAt: now() };
    store.proposals.push(proposal);
    this.audit(store, proposal, 'PROPOSED', 'Connector proposal created; no external write executed.');
    this.write(store);
    return proposal;
  }
  approveProposal(input: { tenantId: string; proposalId: string; operatorConfirmed: boolean; approvedBy: string; approvalAuthMethod: 'SESSION' | 'ROOT_LOCAL' | 'SIGNED_TOKEN' }) {
    const store = this.read();
    const proposal = store.proposals.find((item) => item.tenantId === input.tenantId && item.proposalId === input.proposalId);
    if (!proposal) throw new Error('PROPOSAL_NOT_FOUND');
    assertTokenOnlyPaymentPayload({
      tenantId: input.tenantId,
      surface: 'connector-transport',
      payload: { naturalLanguageRequest: proposal.naturalLanguageRequest, payload: proposal.payload },
      actorId: 'connector-orchestration',
    });
    if (!input.operatorConfirmed) throw new Error('OPERATOR_CONFIRMATION_REQUIRED');
    if (!input.approvedBy.trim()) throw new Error('AUTHENTICATED_APPROVER_REQUIRED');
    // SEPARATION OF DUTIES (permission doc SOLOMON_HERMES_PERMISSION_ARCHITECTURE.md §4.2),
    // operator policy = PROCEED-VIA-CONFIRMATION. Two DISTINCT authenticated principals
    // (requester != approver) => SoD satisfied. The SAME principal on both sides (self-approval —
    // the single loopback->ROOT operator) is NOT refused: SoD is structurally impossible with one
    // identity, so it PROCEEDS on the explicit operatorConfirmed gate above + the hash-chained
    // ledger + the release gate on money actions, and is RECORDED as self-approved so the ledger
    // never claims an independent second party. A blank/whitespace owner was normalized to null at
    // createProposal, so it is BLOCKED by capacity below and never reaches this comparison.
    const requesterPrincipal = (proposal.owner ?? '').trim();
    const approverPrincipal = input.approvedBy.trim();
    const selfApproved = requesterPrincipal.length > 0 && requesterPrincipal.toLowerCase() === approverPrincipal.toLowerCase();
    const separationOfDutiesSatisfied = requesterPrincipal.length > 0 && !selfApproved;
    // Approval is a one-way transition from PROPOSED. Allowing an EXECUTED (or
    // otherwise terminal) proposal to become APPROVED again would make the same
    // external action replayable through the normal execute endpoint.
    if (proposal.state !== 'PROPOSED') throw new Error('PROPOSAL_NOT_APPROVABLE');
    if (proposal.capacityDecision !== 'proceed') {
      proposal.state = 'BLOCKED';
      proposal.updatedAt = now();
      this.audit(store, proposal, 'BLOCKED', `Capacity decision ${proposal.capacityDecision} blocks connector execution.`);
      this.write(store);
      return proposal;
    }
    proposal.state = 'APPROVED';
    proposal.approvedBy = input.approvedBy.trim();
    proposal.approvalAuthMethod = input.approvalAuthMethod;
    proposal.updatedAt = now();
    const sodNote = separationOfDutiesSatisfied
      ? 'Separation of duties satisfied: distinct requester and approver.'
      : 'Self-approval under a single operator: SoD NOT satisfied — proceeded on explicit operator confirmation, the hash-chained ledger, and the release gate.';
    this.audit(store, proposal, 'APPROVED', `Operator approved connector proposal; execution still requires configured adapter. ${sodNote}`);
    this.write(store);
    return proposal;
  }
  async executeApproved(input: { tenantId: string; proposalId: string; operatorConfirmed: boolean }) {
    const store = this.read();
    const proposal = store.proposals.find((item) => item.tenantId === input.tenantId && item.proposalId === input.proposalId);
    if (!proposal) throw new Error('PROPOSAL_NOT_FOUND');
    if (!input.operatorConfirmed || proposal.state !== 'APPROVED') return this.block(store, proposal, 'AWAITING_APPROVAL', 'Execution requires an approved proposal and explicit operator confirmation.');
    const credential = store.credentials.find((item) => item.tenantId === input.tenantId && item.adapterId === proposal.adapterId && item.connectionId === proposal.connectionId);
    const adapter = CONNECTOR_RUNTIME_ADAPTERS.find((item) => item.adapterId === proposal.adapterId);
    if (adapter?.credentialless !== true && (!credential?.configured || !credential.tokenRefreshReady)) return this.block(store, proposal, 'CONFIG_REQUIRED', 'Connector credential/token refresh is not ready; no external write executed.');
    if (adapter?.credentialless !== true && !hasRequiredScopes(credential?.scopes ?? [], proposal.requiredScopeGroups)) {
      return this.block(store, proposal, 'BLOCKED', `Connector credential is missing an exact required capability scope (${proposal.requiredScopeGroups.map((group) => group.join(' OR ')).join('; ')}); no provider transport executed.`);
    }
    // PERMISSION-GRANT GATE (customer-data egress). Before any connector transport leaves
    // the machine, honor the operator's scope-level consent: an explicit denial/revocation/
    // expiry for this connector+scope FAILS CLOSED here. A never-asked scope ('none')
    // proceeds because the APPROVED proposal + operatorConfirmed above IS the consent for
    // this specific action — so this strengthens egress control without breaking the flow.
    const scope: PermissionGrantScope = ACTION_KIND_TO_GRANT_SCOPE[proposal.actionKind] ?? 'connector_write';
    const grantCheck = sharedConnectorPermissionGrantRuntime.check({ tenantId: input.tenantId, connectorId: proposal.adapterId, requestedScope: scope, consume: true });
    if (!grantCheck.granted && grantCheck.status !== 'none') {
      return this.block(store, proposal, 'BLOCKED', `Connector egress blocked: scope "${scope}" permission is ${grantCheck.status} for this connector.`);
    }
    const transport = await executeConnectorTransport({ adapterId: proposal.adapterId, proposal, credential: credential ?? null });
    try {
      assertTokenOnlyPaymentPayload({
        tenantId: input.tenantId,
        surface: 'connector-transport-output',
        payload: transport.output,
        actorId: 'connector-orchestration',
      });
    } catch (error) {
      if (!(error instanceof PaymentAccountDataBoundaryError)) throw error;
      proposal.state = 'FAILED';
      proposal.updatedAt = now();
      this.audit(store, proposal, 'FAILED', 'Provider transport returned payment account data; the response was blocked before persistence or caller return.');
      this.write(store);
      return {
        ...transport,
        state: 'FAILED' as const,
        output: null,
        summary: 'Provider transport response violated the token-only payment-data boundary and was suppressed.',
        proposal,
        noFakeReadiness: true,
      };
    }
    if (transport.state !== 'EXECUTED') {
      proposal.state = transport.state === 'FAILED' ? 'FAILED' : 'BLOCKED';
      proposal.updatedAt = now();
      this.audit(store, proposal, transport.state, transport.summary);
      this.write(store);
      return { ...transport, proposal, noFakeReadiness: true };
    }
    proposal.state = 'EXECUTED';
    proposal.updatedAt = now();
    this.audit(store, proposal, 'EXECUTED', transport.summary);
    this.write(store);
    return { ...transport, state: 'EXECUTED' as const, proposal, noFakeReadiness: true };
  }
  private block(store: StoreShape, proposal: ConnectorProposal, state: ConnectorExecutionState, summary: string) {
    proposal.state = state === 'AWAITING_APPROVAL' ? 'PROPOSED' : 'BLOCKED';
    proposal.updatedAt = now();
    this.audit(store, proposal, state, summary);
    this.write(store);
    return { state, proposal, providerTransportExecuted: false, noFakeReadiness: true, summary };
  }
  private audit(store: StoreShape, proposal: ConnectorProposal, status: ConnectorExecutionState | ConnectorProposalState, summary: string) {
    const event: ConnectorAuditEvent = { auditId: id('connector_audit'), tenantId: proposal.tenantId, proposalId: proposal.proposalId, adapterId: proposal.adapterId, connectionId: proposal.connectionId, action: proposal.actionKind, status, summary, createdAt: now() };
    store.audits.push(event);
    proposal.auditIds.push(event.auditId);
  }
  listAudits(tenantId: string) { return this.read().audits.filter((item) => item.tenantId === tenantId); }
  /** Read one proposal (tenant-scoped). Governed lanes that execute OUTSIDE executeApproved
   *  (e.g. the Clover replication browser lane) check the approve gate through this. */
  getProposal(tenantId: string, proposalId: string): ConnectorProposal | null {
    return this.read().proposals.find((item) => item.tenantId === tenantId && item.proposalId === proposalId) ?? null;
  }
  /** One-way APPROVED → EXECUTED transition for a proposal whose execution ran through a
   *  governed lane other than executeApproved (the Clover login-portal replication drive).
   *  Refuses any non-APPROVED state, so the same proposal can be executed AT MOST ONCE
   *  through EITHER path — callers flip this BEFORE driving external writes. */
  completeExternalExecution(input: { tenantId: string; proposalId: string; summary: string }): ConnectorProposal {
    const store = this.read();
    const proposal = store.proposals.find((item) => item.tenantId === input.tenantId && item.proposalId === input.proposalId);
    if (!proposal) throw new Error('PROPOSAL_NOT_FOUND');
    if (proposal.state !== 'APPROVED') throw new Error('PROPOSAL_NOT_EXECUTABLE');
    proposal.state = 'EXECUTED';
    proposal.updatedAt = now();
    this.audit(store, proposal, 'EXECUTED', input.summary.slice(0, 400));
    this.write(store);
    return proposal;
  }
  resetForTests() { this.write(defaultStore()); }
}

/** One process-wide runtime so voice and HTTP connector paths share the exact
 * same credential, proposal, approval, execution and audit store. */
export const sharedConnectorOrchestrationRuntime = new ConnectorOrchestrationRuntime();
