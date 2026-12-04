import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { canAuthorize, currentTurnPrincipal, mayCommitLegacy } from './control-surface/contracts.js';

// Connector Permission Grant Runtime — the governed record of which connectors
// I am allowed to *access*, granted by the owner's confirmation.
//
// CONFIRMATION IS PRINCIPAL-DERIVED. voiceConfirmed means "the confirming principal was the attested
// owner voice" (control-surface principal kind owner_voice); typedFallbackConfirmed means "it was
// operator_typed" (the desktop nonce or a real bearer session). The HTTP route derives both flags from
// the principal and IGNORES any body flags; a request with no owner principal is OWNER_REQUIRED. When a
// turn principal is in context, this runtime derives the flags from it too (legacy internal callers with
// no principal context keep the flags they pass — see mayCommitLegacy in the control-surface contract).
//
// Hard boundaries (never relaxed):
//   • Permission to ACCESS a connector is NOT permission to EXECUTE an action.
//     A granted permission still requires the correct scope, an explicit
//     confirmation, and an audit entry before any connector write.
//   • No raw audio is ever accepted or stored. No raw secret is ever stored.
//   • No permission is granted from an unreviewed transcript.
//   • A vague/ambiguous response ("sure", "whatever", "do it") is NOT enough for
//     persistent or write-capable access — it fails closed to
//     clarification_required.
//   • Persistent grants are always revocable.
//   • Every grant / deny / revoke produces an audit event.
//   • Fail closed on any unknown connector, scope, or duration.

export type PermissionGrantScope =
  | 'connector_read'
  | 'connector_write'
  | 'draft_create'
  | 'send_message'
  | 'calendar_read'
  | 'calendar_write'
  | 'terminal_diagnostics'
  | 'terminal_command'
  | 'clover_read'
  | 'clover_apply'
  | 'evidence_fetch'
  | 'browser_capture'
  // Frontier-oracle egress: operator consent to reach an EXTERNAL brain (Claude/GPT/Gemini/Claude
  // Code) at all. A reach-out for reasoning, not a mutation — so it is not write-capable, but it is
  // egress and therefore consent-gated (sanitized + consent-gated per the hostile-oracle doctrine).
  | 'external_llm';

export type PermissionGrantDuration = 'once' | 'session' | 'persistent_until_revoked' | 'expires_at';

export type PermissionGrantStatus =
  | 'pending_voice_confirmation'
  | 'granted'
  | 'denied'
  | 'revoked'
  | 'expired'
  | 'config_required'
  | 'blocked'
  | 'clarification_required';

export type PermissionVoiceIntent = 'grant' | 'deny' | 'revoke' | 'show' | 'ambiguous' | 'unrecognized';

// Connector readiness (config + permission combined) per the connector-readiness spec.
export type ConnectorReadinessState =
  | 'CONFIG_REQUIRED'
  | 'PERMISSION_REQUIRED'
  | 'READY_FOR_READ'
  | 'READY_FOR_DRAFT'
  | 'READY_FOR_WRITE_CONFIRMATION'
  | 'BLOCKED'
  | 'UNSUPPORTED_CHANNEL';

export interface PermissionGrantTruthBoundaries {
  voiceGrantDoesNotBypassGovernance: true;
  persistentAccessIsRevocable: true;
  connectorWritesRequireScope: true;
  noRawAudioStored: true;
  noSilentPermissionGrant: true;
  noPermissionFromUnreviewedTranscript: true;
  permissionGrantDoesNotExecuteAction: true;
}

export const PERMISSION_GRANT_TRUTH_BOUNDARIES: PermissionGrantTruthBoundaries = {
  voiceGrantDoesNotBypassGovernance: true,
  persistentAccessIsRevocable: true,
  connectorWritesRequireScope: true,
  noRawAudioStored: true,
  noSilentPermissionGrant: true,
  noPermissionFromUnreviewedTranscript: true,
  permissionGrantDoesNotExecuteAction: true,
};

export interface PermissionGrant {
  grantId: string;
  tenantId: string;
  connectorId: string;
  connectorLabel: string;
  requestedScope: PermissionGrantScope;
  duration: PermissionGrantDuration;
  status: PermissionGrantStatus;
  requestedBy: string;
  requestedAt: string;
  grantedAt?: string;
  revokedAt?: string;
  expiresAt?: string;
  // The operator-reviewed confirmation text (truncated). Raw audio is never
  // stored; only this reviewed, consented text plus its hash for audit.
  transcriptText: string;
  transcriptHash: string;
  voiceConfirmed: boolean;
  typedFallbackConfirmed: boolean;
  auditId: string;
  rawAudioStored: false;
  rawTranscriptStoredByDefault: false;
  operatorCanRevoke: true;
  // A grant NEVER executes the action. Even a granted write scope still needs an
  // explicit confirmation + audit at execution time.
  actionStillRequiresConfirmation: boolean;
  truthBoundaries: PermissionGrantTruthBoundaries;
}

export interface PermissionGrantAuditEvent {
  auditId: string;
  tenantId: string;
  grantId: string;
  connectorId: string;
  scope: PermissionGrantScope;
  action: 'requested' | 'granted' | 'denied' | 'revoked' | 'expired' | 'clarification_required' | 'blocked';
  summary: string;
  rawAudioStored: false;
  createdAt: string;
}

interface StoreShape {
  grants: PermissionGrant[];
  audits: PermissionGrantAuditEvent[];
  sessionEpoch: number;
}

export const PERMISSION_GRANT_CONNECTORS: Array<{ connectorId: string; label: string; supported: boolean; writeCapable: boolean }> = [
  { connectorId: 'gmail', label: 'Gmail', supported: true, writeCapable: true },
  { connectorId: 'google_chat', label: 'Google Chat', supported: true, writeCapable: true },
  { connectorId: 'sms_twilio', label: 'SMS / Twilio', supported: true, writeCapable: true },
  { connectorId: 'clover', label: 'Clover', supported: true, writeCapable: true },
  { connectorId: 'os_terminal', label: 'OS terminal', supported: true, writeCapable: true },
  { connectorId: 'google_calendar', label: 'Google Calendar', supported: true, writeCapable: true },
  { connectorId: 'google_contacts', label: 'Google Contacts', supported: true, writeCapable: true },
  { connectorId: 'google_drive', label: 'Google Drive', supported: true, writeCapable: true },
  { connectorId: 'openai', label: 'OpenAI optional provider', supported: true, writeCapable: false },
  { connectorId: 'anthropic', label: 'Anthropic optional provider', supported: true, writeCapable: false },
  { connectorId: 'google', label: 'Google Gemini optional provider', supported: true, writeCapable: false },
  { connectorId: 'claude-code', label: 'Claude Code agentic provider', supported: true, writeCapable: false },
  // Poe (poe.com OpenAI-compatible API) — opt-in external AI; prompts leave the machine and spend Poe points.
  { connectorId: 'poe', label: 'Poe (external AI) optional provider', supported: true, writeCapable: false },
  { connectorId: 'browser', label: 'Browser capture', supported: true, writeCapable: false },
  { connectorId: 'evidence', label: 'Evidence fetch', supported: true, writeCapable: false },
  // Any user-connected MCP server reached through the governed mcp_generic lane (runtime/mcp/*).
  { connectorId: 'mcp_generic', label: 'MCP servers (generic)', supported: true, writeCapable: true },
];

export const PERMISSION_GRANT_SCOPES: PermissionGrantScope[] = [
  'connector_read', 'connector_write', 'draft_create', 'send_message', 'calendar_read', 'calendar_write',
  'terminal_diagnostics', 'terminal_command', 'clover_read', 'clover_apply', 'evidence_fetch', 'browser_capture',
  'external_llm',
];

export const PERMISSION_GRANT_DURATIONS: PermissionGrantDuration[] = ['once', 'session', 'persistent_until_revoked', 'expires_at'];

// Write-capable scopes actually mutate an external system. An ambiguous voice
// response can never grant one of these (or any persistent grant) — it fails
// closed to clarification_required.
const WRITE_CAPABLE_SCOPES: PermissionGrantScope[] = [
  'connector_write', 'draft_create', 'send_message', 'calendar_write', 'terminal_command', 'clover_apply',
];

export function isWriteCapableScope(scope: PermissionGrantScope): boolean {
  return WRITE_CAPABLE_SCOPES.includes(scope);
}

const now = () => new Date().toISOString();
const id = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

// FNV-1a transcript hash — same scheme as the voice stack, so audit records a
// stable hash rather than persisting raw audio or bulk transcript text.
export function hashPermissionTranscript(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `perm_${(hash >>> 0).toString(16).padStart(8, '0')}_${text.length}`;
}

export interface PermissionVoiceClassification {
  intent: PermissionVoiceIntent;
  duration: PermissionGrantDuration | null;
  scopeHint: 'draft_only' | 'read_only' | null;
  explicit: boolean;
  raw: string;
}

// Authoritative voice-response classifier. The order matters: show → revoke →
// deny → grant → ambiguous, because deny/revoke phrases share substrings with
// grant phrases ("don't allow" contains "allow"; "stop using" is revoke).
export function classifyPermissionVoiceResponse(text: string): PermissionVoiceClassification {
  const raw = String(text ?? '');
  const normalized = raw.toLowerCase().replace(/[’]/g, "'").trim();

  const duration: PermissionGrantDuration | null =
    /\b(until i revoke|until i say|persistent|permanent|always|forever|from now on|indefinitely|standing|say otherwise)\b/.test(normalized) ? 'persistent_until_revoked'
      : /\b(one time|just this once|single time|this time only|only once|just once|^once\b|\bonce\b)\b/.test(normalized) ? 'once'
      : /\b(this session|for this session|for now|for today|while i'm here|session only|the session)\b/.test(normalized) ? 'session'
      : null;

  const scopeHint: PermissionVoiceClassification['scopeHint'] =
    /\b(draft|drafts only|only draft|don't send|do not send|not send|not sending|without sending)\b/.test(normalized) ? 'draft_only'
      : /\b(read.?only|only read|just read|read access|view only)\b/.test(normalized) ? 'read_only'
      : null;

  // "until I revoke it" / "until you revoke" is a persistent DURATION phrase in a
  // grant, not a revoke command — exclude it from the revoke detector.
  const durationRevokePhrase = /\buntil (i|you) (say|revoke)/.test(normalized);
  const ambiguousWords = /\b(maybe|whatever|do it|go ahead|sure|i guess|fine|ok|okay|if you want|up to you)\b/;
  const negatedAllow = /\b(don't|do not|never)\s+(allow|grant|permit|give|do)\b/.test(normalized);

  const isShow = /\b(show|list|display)\b/.test(normalized) && /\b(permission|permissions|access|grants)\b/.test(normalized)
    || /\bwhat (does solomon have|do you have|can you)\b/.test(normalized)
    || /\bwhich (permissions|access)\b/.test(normalized);
  if (isShow) return { intent: 'show', duration, scopeHint, explicit: true, raw };

  // Deny first — an explicit "no"/"deny"/negated-allow must win over any stray
  // "allow" substring ("don't allow that").
  const isDeny = /\b(no|nope|nah|deny|denied|decline|not now|never mind|nevermind|cancel)\b/.test(normalized) || negatedAllow;
  if (isDeny) return { intent: 'deny', duration, scopeHint, explicit: true, raw };

  const isRevoke = /\b(revoke|remove|forget|take away|withdraw|disable|stop using|cut off)\b/.test(normalized)
    && /\b(access|permission|permissions|gmail|sms|clover|chat|terminal|calendar|it)\b/.test(normalized)
    && !durationRevokePhrase;
  if (isRevoke) return { intent: 'revoke', duration, scopeHint, explicit: true, raw };

  const isGrant = /\b(yes|yeah|yep|yup|allow|grant|permit|approved|approve|you have permission|give solomon access|give you access|go for it)\b/.test(normalized)
    || (duration !== null && !ambiguousWords.test(normalized));
  if (isGrant) return { intent: 'grant', duration, scopeHint, explicit: true, raw };

  const isAmbiguous = ambiguousWords.test(normalized);
  if (isAmbiguous) return { intent: 'ambiguous', duration, scopeHint, explicit: false, raw };

  return { intent: 'unrecognized', duration, scopeHint, explicit: false, raw };
}

function connectorMeta(connectorId: string) {
  return PERMISSION_GRANT_CONNECTORS.find((c) => c.connectorId === connectorId) ?? null;
}

export class ConnectorPermissionGrantRuntime {
  // Default is an IN-MEMORY, session-only store: grants do NOT survive a server
  // restart, matching the honest "SESSION_ONLY" posture for the demo. A durable
  // file store is used only if SOLOMON_PERMISSION_GRANTS_STORE is set.
  private storePath: string | null;
  private memory: StoreShape;
  readonly durable: boolean;
  readonly persistenceMode: 'DURABLE_LOCAL_STORE' | 'SESSION_ONLY_IN_MEMORY';

  constructor(storePath = process.env.SOLOMON_PERMISSION_GRANTS_STORE ?? null) {
    this.durable = Boolean(storePath);
    this.storePath = storePath ? resolve(storePath) : null;
    this.persistenceMode = this.durable ? 'DURABLE_LOCAL_STORE' : 'SESSION_ONLY_IN_MEMORY';
    this.memory = { grants: [], audits: [], sessionEpoch: 1 };
  }

  private read(): StoreShape {
    if (!this.storePath) return this.memory;
    if (!existsSync(this.storePath)) return { grants: [], audits: [], sessionEpoch: 1 };
    try { return JSON.parse(readFileSync(this.storePath, 'utf8')) as StoreShape; } catch { return { grants: [], audits: [], sessionEpoch: 1 }; }
  }

  private write(store: StoreShape): void {
    if (!this.storePath) { this.memory = store; return; }
    mkdirSync(dirname(this.storePath), { recursive: true });
    writeFileSync(this.storePath, JSON.stringify(store, null, 2));
  }

  private audit(store: StoreShape, grant: PermissionGrant, action: PermissionGrantAuditEvent['action'], summary: string): string {
    const event: PermissionGrantAuditEvent = {
      auditId: id('perm_audit'), tenantId: grant.tenantId, grantId: grant.grantId, connectorId: grant.connectorId,
      scope: grant.requestedScope, action, summary, rawAudioStored: false, createdAt: now(),
    };
    store.audits.unshift(event);
    return event.auditId;
  }

  // Expire once/session grants lazily on read so status is always truthful.
  private applyExpiry(store: StoreShape): StoreShape {
    for (const grant of store.grants) {
      if (grant.status !== 'granted') continue;
      if (grant.expiresAt && !['persistent', 'session', 'once'].includes(grant.expiresAt)) {
        const expiresAt = Date.parse(grant.expiresAt);
        if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) grant.status = 'expired';
      }
    }
    return store;
  }

  // Step 1 — an operator (or the demo) asks Solomon to request access. Creates a
  // grant in pending_voice_confirmation. Fails closed on unknown inputs.
  request(input: { tenantId?: string; connectorId: string; requestedScope: PermissionGrantScope; duration?: PermissionGrantDuration; requestedBy?: string; transcriptText?: string; transcriptReviewed?: boolean }): PermissionGrant {
    const store = this.read();
    const meta = connectorMeta(input.connectorId);
    if (!meta) throw new Error('UNKNOWN_CONNECTOR');
    if (!meta.supported) throw new Error('UNSUPPORTED_CONNECTOR');
    if (!PERMISSION_GRANT_SCOPES.includes(input.requestedScope)) throw new Error('UNKNOWN_SCOPE');
    const duration = input.duration ?? 'session';
    if (!PERMISSION_GRANT_DURATIONS.includes(duration)) throw new Error('UNKNOWN_DURATION');
    const reviewedText = String(input.transcriptText ?? `Requested ${input.requestedScope} access to ${meta.label}.`).slice(0, 280);
    const grant: PermissionGrant = {
      grantId: id('grant'), tenantId: input.tenantId ?? LOCAL_PRIMARY_TENANT, connectorId: input.connectorId, connectorLabel: meta.label,
      requestedScope: input.requestedScope, duration, status: 'pending_voice_confirmation',
      requestedBy: String(input.requestedBy ?? 'operator'), requestedAt: now(),
      transcriptText: reviewedText, transcriptHash: hashPermissionTranscript(reviewedText),
      voiceConfirmed: false, typedFallbackConfirmed: false, auditId: '',
      rawAudioStored: false, rawTranscriptStoredByDefault: false, operatorCanRevoke: true,
      actionStillRequiresConfirmation: true, truthBoundaries: PERMISSION_GRANT_TRUTH_BOUNDARIES,
    };
    grant.auditId = this.audit(store, grant, 'requested', `Permission request created for ${meta.label} (${input.requestedScope}); pending reviewed voice/typed confirmation. No access granted yet.`);
    store.grants.unshift(grant);
    this.write(store);
    return grant;
  }

  // Step 2 — the operator confirms by voice (or typed fallback). The transcript
  // must be reviewed. The response is classified to an explicit grant/deny/revoke
  // intent. Ambiguous responses fail closed for persistent/write-capable grants.
  voiceConfirm(input: { grantId: string; tenantId?: string; transcriptText: string; transcriptReviewed: boolean; voiceConfirmed?: boolean; typedFallbackConfirmed?: boolean; expiresAt?: string }): PermissionGrant {
    const store = this.read();
    const grant = store.grants.find((g) => g.grantId === input.grantId && (!input.tenantId || g.tenantId === input.tenantId));
    if (!grant) throw new Error('GRANT_NOT_FOUND');
    // No permission from an unreviewed transcript.
    if (input.transcriptReviewed !== true) {
      grant.status = 'clarification_required';
      this.audit(store, grant, 'clarification_required', 'Transcript was not reviewed/confirmed; no permission granted. Review the transcript before confirming.');
      this.write(store);
      return grant;
    }
    // No raw audio is ever accepted — reject a payload that smuggles audio bytes.
    if (/data:audio|base64,|audio\/(wav|mp3|ogg|webm)/i.test(String(input.transcriptText ?? ''))) {
      grant.status = 'blocked';
      this.audit(store, grant, 'blocked', 'Rejected: raw audio is never accepted for a permission grant.');
      this.write(store);
      return grant;
    }
    const reviewedText = String(input.transcriptText ?? '').slice(0, 280);
    const classification = classifyPermissionVoiceResponse(reviewedText);
    // Principal-derived flags when a turn principal is in context (it outranks anything the caller passed).
    const turn = currentTurnPrincipal();
    if (turn && classification.intent !== 'deny' && classification.intent !== 'revoke' && !mayCommitLegacy(turn)) {
      throw new Error('OWNER_REQUIRED');
    }
    grant.transcriptText = reviewedText;
    grant.transcriptHash = hashPermissionTranscript(reviewedText);
    grant.voiceConfirmed = turn ? (turn.kind === 'owner_voice' && canAuthorize(turn)) : input.voiceConfirmed === true;
    grant.typedFallbackConfirmed = turn ? (turn.kind === 'operator_typed' && canAuthorize(turn)) : input.typedFallbackConfirmed === true;

    const persistentOrWrite = grant.duration === 'persistent_until_revoked' || isWriteCapableScope(grant.requestedScope);

    if (classification.intent === 'deny') {
      grant.status = 'denied';
      this.audit(store, grant, 'denied', `Operator denied ${grant.connectorLabel} access.`);
      this.write(store);
      return grant;
    }
    if (classification.intent === 'revoke') {
      grant.status = 'revoked';
      grant.revokedAt = now();
      this.audit(store, grant, 'revoked', `Operator revoked ${grant.connectorLabel} access during confirmation.`);
      this.write(store);
      return grant;
    }
    if (classification.intent !== 'grant') {
      // Ambiguous / unrecognized. For persistent or write-capable requests this
      // is not enough — fail closed and ask for a specific confirmation.
      if (persistentOrWrite) {
        grant.status = 'clarification_required';
        this.audit(store, grant, 'clarification_required', `Ambiguous response ("${reviewedText.slice(0, 40)}") is not enough for ${persistentOrWrite ? 'persistent/write-capable' : ''} ${grant.connectorLabel} access. Ask for an explicit yes/no with a duration.`);
        this.write(store);
        return grant;
      }
      // Non-persistent read-only: still require at least a recognizable response.
      if (classification.intent === 'unrecognized') {
        grant.status = 'clarification_required';
        this.audit(store, grant, 'clarification_required', 'Response was not a recognizable grant/deny. Ask again for an explicit yes or no.');
        this.write(store);
        return grant;
      }
    }
    // Grant. Duration governs expiry. Explicit expiries must be valid and future
    // dated before the permission state changes.
    const explicitExpiry = grant.duration === 'expires_at'
      ? (input.expiresAt ?? new Date(Date.now() + 60 * 60 * 1000).toISOString())
      : undefined;
    if (explicitExpiry) {
      const expiresAt = Date.parse(explicitExpiry);
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw new Error('INVALID_GRANT_EXPIRY');
    }
    grant.status = 'granted';
    grant.grantedAt = now();
    grant.expiresAt = grant.duration === 'once' ? 'once'
      : grant.duration === 'expires_at' ? explicitExpiry
      : grant.duration === 'session' ? 'session'
      : 'persistent';
    this.audit(store, grant, 'granted', `Operator granted ${grant.connectorLabel} ${grant.requestedScope} (${grant.duration}). Access only — the action itself still requires scope, confirmation, and audit.`);
    this.write(store);
    return grant;
  }

  // Step 3 — revoke a single grant. Always allowed for a granted/pending grant.
  revoke(input: { grantId: string; tenantId?: string; reason?: string }): PermissionGrant {
    const store = this.read();
    const grant = store.grants.find((g) => g.grantId === input.grantId && (!input.tenantId || g.tenantId === input.tenantId));
    if (!grant) throw new Error('GRANT_NOT_FOUND');
    grant.status = 'revoked';
    grant.revokedAt = now();
    this.audit(store, grant, 'revoked', input.reason ? String(input.reason).slice(0, 200) : `Operator revoked ${grant.connectorLabel} access.`);
    this.write(store);
    return grant;
  }

  // Revoke every active grant for a connector (e.g. "revoke Gmail access").
  revokeByConnector(input: { tenantId?: string; connectorId: string; reason?: string }): { connectorId: string; revoked: number } {
    const store = this.read();
    const active = store.grants.filter((g) => g.connectorId === input.connectorId && (!input.tenantId || g.tenantId === input.tenantId) && (g.status === 'granted' || g.status === 'pending_voice_confirmation' || g.status === 'clarification_required'));
    for (const grant of active) {
      grant.status = 'revoked';
      grant.revokedAt = now();
      this.audit(store, grant, 'revoked', input.reason ? String(input.reason).slice(0, 200) : `Operator revoked all ${grant.connectorLabel} access.`);
    }
    this.write(store);
    return { connectorId: input.connectorId, revoked: active.length };
  }

  // Non-executing check: does an active grant cover this connector + scope? Fails
  // closed (permissionRequired) when nothing matches. `consume` marks a matched
  // once-grant as expired so a single-use grant can't be reused.
  check(input: { tenantId?: string; connectorId: string; requestedScope: PermissionGrantScope; consume?: boolean }): { permissionRequired: boolean; granted: boolean; status: PermissionGrantStatus | 'none'; grant: PermissionGrant | null; actionStillRequiresConfirmation: boolean } {
    const store = this.applyExpiry(this.read());
    const match = store.grants.find((g) => g.connectorId === input.connectorId
      && (!input.tenantId || g.tenantId === input.tenantId)
      && g.requestedScope === input.requestedScope
      && g.status === 'granted');
    if (!match) {
      // Also report the most-recent non-granted status for this connector/scope
      // so the UI can distinguish denied/revoked/clarification from never-asked.
      const recent = store.grants.find((g) => g.connectorId === input.connectorId && (!input.tenantId || g.tenantId === input.tenantId) && g.requestedScope === input.requestedScope);
      this.write(store);
      return { permissionRequired: true, granted: false, status: recent ? recent.status : 'none', grant: recent ?? null, actionStillRequiresConfirmation: true };
    }
    if (input.consume === true && match.duration === 'once') {
      match.status = 'expired';
      this.audit(store, match, 'expired', `Single-use ${match.connectorLabel} grant consumed and expired.`);
    }
    this.write(store);
    return { permissionRequired: false, granted: true, status: 'granted', grant: match, actionStillRequiresConfirmation: true };
  }

  // Combined connector readiness (config + permission) per the connector-readiness
  // spec. Pure over its inputs so a route can pass the connector-orchestration
  // adapter config alongside the permission check.
  resolveReadinessState(input: { configured: boolean; unsupported?: boolean; requestedScope: PermissionGrantScope; tenantId?: string; connectorId: string }): { state: ConnectorReadinessState; permissionStatus: PermissionGrantStatus | 'none' } {
    if (input.unsupported) return { state: 'UNSUPPORTED_CHANNEL', permissionStatus: 'none' };
    if (!input.configured) return { state: 'CONFIG_REQUIRED', permissionStatus: 'none' };
    const check = this.check({ tenantId: input.tenantId, connectorId: input.connectorId, requestedScope: input.requestedScope });
    if (check.status === 'denied' || check.status === 'revoked' || check.status === 'blocked') return { state: 'BLOCKED', permissionStatus: check.status };
    if (!check.granted) return { state: 'PERMISSION_REQUIRED', permissionStatus: check.status };
    // Granted — map the scope to the readiness the UI should show.
    const scope = input.requestedScope;
    if (scope === 'draft_create') return { state: 'READY_FOR_DRAFT', permissionStatus: 'granted' };
    if (isWriteCapableScope(scope)) return { state: 'READY_FOR_WRITE_CONFIRMATION', permissionStatus: 'granted' };
    return { state: 'READY_FOR_READ', permissionStatus: 'granted' };
  }

  list(tenantId = LOCAL_PRIMARY_TENANT): PermissionGrant[] {
    return this.applyExpiry(this.read()).grants.filter((g) => g.tenantId === tenantId);
  }

  active(tenantId = LOCAL_PRIMARY_TENANT): PermissionGrant[] {
    return this.list(tenantId).filter((g) => g.status === 'granted');
  }

  get(grantId: string, tenantId?: string): PermissionGrant | null {
    return this.applyExpiry(this.read()).grants.find((g) => g.grantId === grantId && (!tenantId || g.tenantId === tenantId)) ?? null;
  }

  listAudits(tenantId = LOCAL_PRIMARY_TENANT): PermissionGrantAuditEvent[] {
    return this.read().audits.filter((a) => a.tenantId === tenantId);
  }

  resetForTests(): void {
    this.write({ grants: [], audits: [], sessionEpoch: 1 });
  }
}

export const CONNECTOR_PERMISSION_GRANT_CONTRACT = {
  purpose: 'Governed record of connector ACCESS grants, confirmed by an owner principal (attested owner voice or operator-typed). Access is not execution.',
  confirmationIsPrincipalDerived: true,
  permissionGrantDoesNotExecuteAction: true,
  connectorWritesRequireScope: true,
  operatorConfirmationRequired: true,
  auditRequired: true,
  noRawAudioStored: true,
  noRawSecrets: true,
  noSilentPermissionGrant: true,
  noPermissionFromUnreviewedTranscript: true,
  persistentAccessIsRevocable: true,
  voiceGrantDoesNotBypassGovernance: true,
  noFakeReadiness: true,
  failClosed: true,
} as const;

// A single shared runtime instance so the permission route and any combined
// connector-readiness surface observe the same governed grant state.
export const sharedConnectorPermissionGrantRuntime = new ConnectorPermissionGrantRuntime();
