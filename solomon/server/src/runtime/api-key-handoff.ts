// API-key handoff — the operator makes a key on the provider's own page, Solomon
// seals it without ever seeing it, then asks before connecting.
//
//   start   → the desktop shell is told to open the provider's key page in the
//             governed browser (screen-capture shield up). AWAITING_COPY.
//   capture → the operator says "got it" / presses "I copied it". The shell reads
//             the clipboard ONCE in the Electron main process and posts the value
//             to /api/key-handoff/seal. CAPTURING.
//   seal    → shape-checked, sealed in the credentials vault, fingerprint kept
//             (last 4 + when). The shell clears the clipboard. SEALED_AWAITING_CONFIRM.
//   confirm → only on the operator's yes: register the connector from the vault
//             and run its REAL live probe. CONNECTED or CONNECT_FAILED.
//
// HARD BOUNDARY: the key crosses exactly one function here, `sealCapturedKey`, and
// goes straight into the vault. It is never stored on a handoff record, never put
// in a directive, a turn event, a spoken line, a log line or a returned object.
// The only key-derived value anywhere is `fingerprint.last4`.

import { randomBytes } from 'node:crypto';
import { apiKeyHandoffProvider, describeApiKeyHandoffProvider, listApiKeyHandoffProviders, type ApiKeyHandoffProvider, type ApiKeyHandoffProviderId } from '../connectors/api-key-handoff-catalog.js';
import { keyFingerprintLast4 } from '../connectors/live-capability-probes.js';
import { registerVaultServicesIntoRegistry } from './vault-service-registry-bridge.js';
import { publishTurnEvent, type TurnFeedPhase } from './turn-feed.js';
import { logger } from '../utils/logging.js';

export type KeyHandoffState =
  | 'AWAITING_COPY'
  | 'CAPTURING'
  | 'SEALED_AWAITING_CONFIRM'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'CONNECT_FAILED'
  | 'DECLINED'
  | 'CANCELLED'
  | 'EXPIRED';

const TERMINAL: ReadonlySet<KeyHandoffState> = new Set(['CONNECTED', 'CONNECT_FAILED', 'DECLINED', 'CANCELLED', 'EXPIRED']);

/** How long the operator has to make and copy the key once the page opens. */
export const KEY_HANDOFF_TTL_MS = 15 * 60_000;
/** A capture request is honoured only this soon after it was made. */
export const KEY_CAPTURE_WINDOW_MS = 60_000;

export interface KeyHandoff {
  id: string;
  tenantId: string;
  conversationId: string | null;
  provider: ApiKeyHandoffProviderId;
  state: KeyHandoffState;
  createdAt: string;
  expiresAt: string;
  captureRequestedAt: string | null;
  fingerprint: { last4: string; sealedAt: string } | null;
  result: { passed: boolean; readinessState: string; reason: string | null } | null;
  /** The last thing Solomon said about this handoff. Never contains key material. */
  spoken: string;
}

/** Instructions for the desktop shell. Never carries key material. */
export type KeyHandoffDirective =
  | { op: 'open'; handoffId: string; tenantId: string; provider: ApiKeyHandoffProviderId; liveWebService: string; keyPageUrl: string }
  | { op: 'capture'; handoffId: string; tenantId: string; provider: ApiKeyHandoffProviderId }
  | { op: 'close'; handoffId: string; tenantId: string };

export type KeyHandoffProbe = (tenantId: string, capabilityId: string) => Promise<{ state: string; dimension: string | null; error: string | null }>;

const handoffs = new Map<string, KeyHandoff>();
const directiveListeners = new Set<(directive: KeyHandoffDirective) => void>();
let probeImpl: KeyHandoffProbe | null = null;

/** The readiness router registers the shared probe+record path at boot. */
export function setKeyHandoffProbe(probe: KeyHandoffProbe | null): void {
  probeImpl = probe;
}

/** The desktop shell's directive stream. Returns an unsubscribe. */
export function subscribeKeyHandoffDirectives(listener: (directive: KeyHandoffDirective) => void): () => void {
  directiveListeners.add(listener);
  return () => { directiveListeners.delete(listener); };
}

/** True only while a desktop shell is listening — the only place a key can be captured. */
export function desktopCaptureAvailable(): boolean {
  return directiveListeners.size > 0;
}

function emit(directive: KeyHandoffDirective): void {
  for (const listener of directiveListeners) {
    try { listener(directive); } catch { /* one broken listener never blocks the others */ }
  }
}

function nowIso(now: number): string { return new Date(now).toISOString(); }

function announce(handoff: KeyHandoff, phase: TurnFeedPhase, spoken: string): void {
  handoff.spoken = spoken;
  // Every state change is published — also for a handoff started from the connector card (no voice
  // conversation), under the handoff's own key — so KeyHandoffPanel subscribes instead of polling.
  // The tenant-wide fan-out carries it; meta never holds key material (last-4 only).
  publishTurnEvent(handoff.conversationId || `key-handoff:${handoff.id}`, phase, spoken, {
    engine: 'api-key-handoff',
    tenantId: handoff.tenantId,
    meta: { handoffId: handoff.id, provider: handoff.provider, state: handoff.state, last4: handoff.fingerprint?.last4 ?? null },
  });
}

function expireIfStale(handoff: KeyHandoff, now: number): KeyHandoff {
  if (!TERMINAL.has(handoff.state) && handoff.state !== 'SEALED_AWAITING_CONFIRM' && now > Date.parse(handoff.expiresAt)) {
    handoff.state = 'EXPIRED';
    handoff.spoken = `The ${providerOf(handoff).label} key page timed out. Nothing was stored.`;
    emit({ op: 'close', handoffId: handoff.id, tenantId: handoff.tenantId });
  }
  return handoff;
}

function providerOf(handoff: KeyHandoff): ApiKeyHandoffProvider {
  return apiKeyHandoffProvider(handoff.provider)!;
}

function requireHandoff(tenantId: string, handoffId: string, now: number): KeyHandoff {
  const handoff = handoffs.get(handoffId);
  // A handoff id from another tenant reads exactly like a missing one.
  if (!handoff || handoff.tenantId !== tenantId) throw new Error('KEY_HANDOFF_NOT_FOUND');
  return expireIfStale(handoff, now);
}

/** Public, key-free view of a handoff. */
export function describeKeyHandoff(handoff: KeyHandoff) {
  return { ...handoff, providerInfo: describeApiKeyHandoffProvider(providerOf(handoff)) };
}

/** The tenant's newest handoff that still needs the operator. */
export function activeKeyHandoff(tenantId: string, now = Date.now()): KeyHandoff | null {
  let newest: KeyHandoff | null = null;
  for (const handoff of handoffs.values()) {
    if (handoff.tenantId !== tenantId) continue;
    expireIfStale(handoff, now);
    if (TERMINAL.has(handoff.state)) continue;
    if (!newest || handoff.createdAt > newest.createdAt) newest = handoff;
  }
  return newest;
}

export function getKeyHandoff(tenantId: string, handoffId: string, now = Date.now()): KeyHandoff {
  return requireHandoff(tenantId, handoffId, now);
}

export function startKeyHandoff(input: { tenantId: string; provider: string; conversationId?: string | null; now?: number }):
  { ok: true; handoff: KeyHandoff } | { ok: false; reason: 'UNKNOWN_PROVIDER' | 'DESKTOP_SHELL_NOT_CONNECTED'; spoken: string } {
  const now = input.now ?? Date.now();
  const provider = apiKeyHandoffProvider(input.provider);
  if (!provider) {
    const labels = listApiKeyHandoffProviders().map((entry) => entry.label);
    return { ok: false, reason: 'UNKNOWN_PROVIDER', spoken: `I can open key pages for ${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]} so far.` };
  }
  if (!desktopCaptureAvailable()) {
    return { ok: false, reason: 'DESKTOP_SHELL_NOT_CONNECTED', spoken: `I can only take a ${provider.keyNoun} through the Solomon desktop app, and it isn't connected right now.` };
  }
  // One live handoff per tenant: a new request replaces the old one.
  const previous = activeKeyHandoff(input.tenantId, now);
  if (previous) {
    previous.state = 'CANCELLED';
    previous.spoken = 'Replaced by a new key request.';
    emit({ op: 'close', handoffId: previous.id, tenantId: previous.tenantId });
  }
  const handoff: KeyHandoff = {
    id: `keyhandoff_${randomBytes(12).toString('hex')}`,
    tenantId: input.tenantId,
    conversationId: input.conversationId?.trim() || null,
    provider: provider.id,
    state: 'AWAITING_COPY',
    createdAt: nowIso(now),
    expiresAt: nowIso(now + KEY_HANDOFF_TTL_MS),
    captureRequestedAt: null,
    fingerprint: null,
    result: null,
    spoken: '',
  };
  handoffs.set(handoff.id, handoff);
  emit({ op: 'open', handoffId: handoff.id, tenantId: handoff.tenantId, provider: provider.id, liveWebService: provider.liveWebService, keyPageUrl: provider.keyPageUrl });
  announce(handoff, 'executing', `Opening the ${provider.label} key page. ${provider.guidance} Say "got it" once it's copied. I'll read it once, lock it in the vault, and clear your clipboard.`);
  logger.audit('api-key-handoff', 'Key page opened for operator', { handoffId: handoff.id, tenantId: handoff.tenantId, provider: provider.id });
  return { ok: true, handoff };
}

/** "Got it" — ask the desktop shell for exactly one clipboard read. */
export function requestKeyCapture(input: { tenantId: string; handoffId: string; now?: number }): KeyHandoff {
  const now = input.now ?? Date.now();
  const handoff = requireHandoff(input.tenantId, input.handoffId, now);
  if (handoff.state !== 'AWAITING_COPY' && handoff.state !== 'CAPTURING') throw new Error(`KEY_HANDOFF_NOT_AWAITING_COPY: ${handoff.state}`);
  if (!desktopCaptureAvailable()) throw new Error('DESKTOP_SHELL_NOT_CONNECTED');
  handoff.state = 'CAPTURING';
  handoff.captureRequestedAt = nowIso(now);
  emit({ op: 'capture', handoffId: handoff.id, tenantId: handoff.tenantId, provider: handoff.provider });
  announce(handoff, 'executing', `Reading your clipboard once for the ${providerOf(handoff).keyNoun}.`);
  return handoff;
}

/** The shell read the clipboard but found no usable key; it sent nothing. */
export function reportCaptureMiss(input: { tenantId: string; handoffId: string; reason: 'CLIPBOARD_EMPTY' | 'CLIPBOARD_NOT_A_KEY'; now?: number }): KeyHandoff {
  const now = input.now ?? Date.now();
  const handoff = requireHandoff(input.tenantId, input.handoffId, now);
  if (handoff.state !== 'CAPTURING') throw new Error(`KEY_HANDOFF_NOT_CAPTURING: ${handoff.state}`);
  const provider = providerOf(handoff);
  handoff.state = 'AWAITING_COPY';
  handoff.captureRequestedAt = null;
  announce(handoff, 'asked', input.reason === 'CLIPBOARD_EMPTY'
    ? `Your clipboard is empty. Press copy next to the ${provider.keyNoun}, then say "got it".`
    : `What's on your clipboard isn't a ${provider.keyNoun}, so I left it alone. Press copy next to the new key, then say "got it".`);
  return handoff;
}

/**
 * The ONE function the key passes through. Called only by the /seal route, which
 * only the desktop shell can reach. Seals, fingerprints, and forgets.
 */
export function sealCapturedKey(input: { tenantId: string; handoffId: string; secret: string; now?: number }):
  { handoff: KeyHandoff; fingerprint: { last4: string; sealedAt: string } } {
  const now = input.now ?? Date.now();
  const handoff = requireHandoff(input.tenantId, input.handoffId, now);
  if (handoff.state !== 'CAPTURING' || !handoff.captureRequestedAt) throw new Error(`KEY_HANDOFF_NOT_CAPTURING: ${handoff.state}`);
  if (now - Date.parse(handoff.captureRequestedAt) > KEY_CAPTURE_WINDOW_MS) {
    handoff.state = 'AWAITING_COPY';
    handoff.captureRequestedAt = null;
    throw new Error('KEY_CAPTURE_WINDOW_ELAPSED');
  }
  const provider = providerOf(handoff);
  const shape = provider.validate(input.secret);
  if (!shape.ok) {
    // Never echo the value; the reason text is the provider's shape rule only.
    reportCaptureMiss({ tenantId: input.tenantId, handoffId: handoff.id, reason: 'CLIPBOARD_NOT_A_KEY', now });
    throw new Error('CLIPBOARD_NOT_A_KEY');
  }
  provider.seal({ tenantId: handoff.tenantId, secret: input.secret, actorId: 'api-key-handoff' });
  handoff.fingerprint = { last4: keyFingerprintLast4(input.secret), sealedAt: nowIso(now) };
  handoff.state = 'SEALED_AWAITING_CONFIRM';
  emit({ op: 'close', handoffId: handoff.id, tenantId: handoff.tenantId });
  announce(handoff, 'proposed', `Your ${provider.keyNoun} ending ${handoff.fingerprint.last4} is sealed in the vault and your clipboard is cleared. Want me to connect ${provider.label} and test it?`);
  logger.audit('api-key-handoff', 'Key sealed from clipboard', { handoffId: handoff.id, tenantId: handoff.tenantId, provider: provider.id }); // no key, no fingerprint
  return { handoff, fingerprint: handoff.fingerprint };
}

function failureReason(label: string, dimension: string | null, state: string): string {
  if (state === 'BLOCKED' && dimension === 'scope') return 'the key is missing a permission it needs';
  if (state === 'BLOCKED') return `${label} rejected the key`;
  if (state === 'DEGRADED') return `${label} is rate-limiting right now`;
  return `I couldn't reach ${label}`;
}

/** The operator's yes: build the connector from the vault and prove it live. */
export async function confirmKeyHandoffConnect(input: { tenantId: string; handoffId: string; operatorConfirmed: boolean; now?: number }): Promise<KeyHandoff> {
  const now = input.now ?? Date.now();
  if (input.operatorConfirmed !== true) throw new Error('OPERATOR_CONFIRMATION_REQUIRED');
  const handoff = requireHandoff(input.tenantId, input.handoffId, now);
  if (handoff.state !== 'SEALED_AWAITING_CONFIRM') throw new Error(`KEY_HANDOFF_NOT_AWAITING_CONFIRM: ${handoff.state}`);
  if (!probeImpl) throw new Error('KEY_HANDOFF_PROBE_UNAVAILABLE');
  const provider = providerOf(handoff);
  handoff.state = 'CONNECTING';
  announce(handoff, 'executing', `Connecting ${provider.label} and running a live test.`);
  try {
    const registered = registerVaultServicesIntoRegistry({ service: provider.vaultService });
    if (!registered.some((entry) => entry.account === handoff.tenantId)) throw new Error('VAULT_REGISTRATION_MISSING');
    const snapshot = await probeImpl(handoff.tenantId, provider.capabilityId);
    const passed = snapshot.state === 'VERIFIED_READ' || snapshot.state === 'VERIFIED_WRITE_GATED';
    handoff.result = { passed, readinessState: snapshot.state, reason: passed ? null : failureReason(provider.label, snapshot.dimension, snapshot.state) };
  } catch (error) {
    handoff.result = { passed: false, readinessState: 'ERROR', reason: error instanceof Error && error.message === 'VAULT_REGISTRATION_MISSING' ? 'the key did not register' : `I couldn't reach ${provider.label}` };
  }
  handoff.state = handoff.result.passed ? 'CONNECTED' : 'CONNECT_FAILED';
  announce(handoff, handoff.result.passed ? 'executed' : 'failed', handoff.result.passed
    ? `${provider.label} is connected. The live test passed.`
    : `${provider.label} didn't pass the live test: ${handoff.result.reason}. The key stays sealed but unused; say "${provider.startPhrase}" to replace it.`);
  logger.audit('api-key-handoff', 'Connector live test finished', { handoffId: handoff.id, tenantId: handoff.tenantId, provider: provider.id, passed: handoff.result.passed, readinessState: handoff.result.readinessState });
  return handoff;
}

export function declineKeyHandoffConnect(input: { tenantId: string; handoffId: string; now?: number }): KeyHandoff {
  const handoff = requireHandoff(input.tenantId, input.handoffId, input.now ?? Date.now());
  if (handoff.state !== 'SEALED_AWAITING_CONFIRM') throw new Error(`KEY_HANDOFF_NOT_AWAITING_CONFIRM: ${handoff.state}`);
  handoff.state = 'DECLINED';
  announce(handoff, 'answered', `Okay. The ${providerOf(handoff).keyNoun} stays sealed and the connector stays off.`);
  return handoff;
}

export function cancelKeyHandoff(input: { tenantId: string; handoffId: string; now?: number }): KeyHandoff {
  const handoff = requireHandoff(input.tenantId, input.handoffId, input.now ?? Date.now());
  if (TERMINAL.has(handoff.state)) return handoff;
  const sealed = handoff.fingerprint !== null;
  handoff.state = 'CANCELLED';
  emit({ op: 'close', handoffId: handoff.id, tenantId: handoff.tenantId });
  announce(handoff, 'answered', sealed
    ? `Cancelled. The ${providerOf(handoff).keyNoun} stays sealed and the connector stays off.`
    : 'Cancelled. Nothing was stored.');
  return handoff;
}

// --- voice ------------------------------------------------------------------

// A request verb is required: "what scope is my GitHub token" must not open a key page.
const START_RE = /\b(?:get|make|create|generate|set\s*up|setup|grab|add|need|new|connect|rotate|replace)\b[\s\S]{0,40}?\b(github|stripe)\b[\s\S]{0,20}?\b(?:api\s+)?(?:key|token)s?\b/i;
// The operator's own CRM: "connect my CRM" / "connect Ronin CRM" IS getting its token, and so is
// "get me a new CRM token". Connecting the CRM *to* something ("connect the CRM to Gmail"), "add Maria
// to the CRM", or "is my CRM connected?" are not — they stay with their own lanes.
const CRM_CONNECT_RE = /\b(?:re)?connect\s+(?:(?:to|with)\s+)?(?:(?:my|the|our)\s+)?(?:ronin(?:\s*inc)?\s+)?crm\b(?!\s+(?:to|with|for)\b)/i;
const CRM_TOKEN_RE = /\b(?:get|make|create|generate|grab|need|new|issue|rotate|replace)\b[\s\S]{0,40}?\bcrm\s+(?:(?:api|solomon|mcp)\s+)?(?:key|token)s?\b/i;

/** Which provider a turn asks to key, or null. */
function requestedKeyProvider(transcript: string): string | null {
  if (CRM_CONNECT_RE.test(transcript) || CRM_TOKEN_RE.test(transcript)) return 'ronin-crm';
  return START_RE.exec(transcript)?.[1]?.toLowerCase() ?? null;
}
const CAPTURE_RE = /^\s*(?:ok(?:ay)?[,.\s]+)?(?:i\s+)?(?:got\s+it|copied(?:\s+it)?|it'?s\s+copied|done|take\s+it|grab\s+it)\b/i;
const YES_RE = /^\s*(?:yes|yeah|yep|sure|do\s+it|go\s+ahead|connect\s+it|please\s+do|ok(?:ay)?)\b/i;
const NO_RE = /^\s*(?:no|nope|not\s+now|don'?t|leave\s+it|skip\s+it)\b/i;
const CANCEL_RE = /\b(?:cancel|never\s*mind|forget\s+it|stop)\b/i;

export interface KeyHandoffTurnPlan {
  handled: boolean;
  spoken: string | null;
  /** Present only for the connect step; runs the live probe in the background. */
  execute?: () => Promise<KeyHandoff>;
}

/**
 * Decide whether this turn belongs to the key handoff. A bare "got it"/"yes" is
 * claimed ONLY while a handoff is waiting for exactly that answer.
 */
export function planApiKeyHandoffTurn(input: { tenantId: string; conversationId: string; transcript: string; now?: number }): KeyHandoffTurnPlan {
  const now = input.now ?? Date.now();
  const transcript = String(input.transcript ?? '');
  const active = activeKeyHandoff(input.tenantId, now);

  if (active) {
    if (CANCEL_RE.test(transcript)) return { handled: true, spoken: cancelKeyHandoff({ tenantId: input.tenantId, handoffId: active.id, now }).spoken };
    if ((active.state === 'AWAITING_COPY' || active.state === 'CAPTURING') && CAPTURE_RE.test(transcript)) {
      if (!active.conversationId) active.conversationId = input.conversationId;
      try {
        return { handled: true, spoken: requestKeyCapture({ tenantId: input.tenantId, handoffId: active.id, now }).spoken };
      } catch {
        return { handled: true, spoken: 'The Solomon desktop app has to be open for me to take the key.' };
      }
    }
    if (active.state === 'SEALED_AWAITING_CONFIRM') {
      if (NO_RE.test(transcript)) return { handled: true, spoken: declineKeyHandoffConnect({ tenantId: input.tenantId, handoffId: active.id, now }).spoken };
      if (YES_RE.test(transcript)) {
        if (!active.conversationId) active.conversationId = input.conversationId;
        const label = providerOf(active).label;
        return {
          handled: true,
          spoken: `Connecting ${label} and running a live test.`,
          execute: () => confirmKeyHandoffConnect({ tenantId: input.tenantId, handoffId: active.id, operatorConfirmed: true }),
        };
      }
    }
  }

  const providerWord = requestedKeyProvider(transcript);
  if (!providerWord) return { handled: false, spoken: null };
  const started = startKeyHandoff({ tenantId: input.tenantId, provider: providerWord, conversationId: input.conversationId, now });
  return { handled: true, spoken: started.ok ? started.handoff.spoken : started.spoken };
}

/** Test-only. */
export function __resetKeyHandoffsForTests(): void {
  handoffs.clear();
  directiveListeners.clear();
  probeImpl = null;
}
