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
// HEADLESS (no window, no shell — Sol Ghost, the Linux service): the owner's console is the
// terminal. `start` makes a CONSOLE handoff instead of refusing: the console opens the key page
// in Chrome itself, says the steps, and reads the key from a hidden prompt; /console/seal (owner
// console only) takes it straight into the same vault row. A console handoff started by a turn
// ("connect my GitHub key") is announced to the owner console as a `key_handoff.console` control
// event, so the console reacts to it instead of polling.
//
// HARD BOUNDARY: the key crosses exactly one function here, `sealIntoVault` (reached from
// `sealCapturedKey` for the shell and `sealConsoleKey` for the console), and goes straight into
// the vault. It is never stored on a handoff record, never put in a directive, a control event,
// a turn event, a spoken line, a log line or a returned object. The only key-derived value
// anywhere is `fingerprint.last4`.

import { randomBytes } from 'node:crypto';
import { apiKeyHandoffProvider, describeApiKeyHandoffProvider, listApiKeyHandoffProviders, type ApiKeyHandoffProvider, type ApiKeyHandoffProviderId } from '../connectors/api-key-handoff-catalog.js';
import { keyFingerprintLast4 } from '../connectors/live-capability-probes.js';
import { registerVaultServicesIntoRegistry } from './vault-service-registry-bridge.js';
import { publishTurnEvent, type TurnFeedPhase } from './turn-feed.js';
import { CS_KEYS, getControlService } from './control-surface/contracts.js';
import type { ControlSourceEventBus } from './control-surface/authority/event-bus.js';
import { headlessRuntime } from './headless-owner-console.js';
import { logger } from '../utils/logging.js';
import { timingSafeEqual } from 'node:crypto';
import { crmDefaultNone } from './home-crm.js';
import {
  crmCandidateForAddress, crmAddressIn, detectSignedInCrms, discoverCrmEndpoints, crmFetch, mintSealTicket, openCrmKeyTerminal,
  openInOwnerChrome, pickCrmCandidate, sealTicketHash, signedInChromeHosts, storeHomeCrmCredential, validateCrmToken, crmVaultSecret,
  type CrmCandidate,
} from './crm-key-connect.js';
import { crmTargetAllowed, lockedCrmUrl } from './crm-transport-lock.js';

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

export type KeyHandoffCapture = 'desktop' | 'console' | 'terminal';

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
  /** Where the key arrives: the desktop shell's one clipboard read, or the owner console's hidden prompt. */
  capture: KeyHandoffCapture;
  createdAt: string;
  expiresAt: string;
  captureRequestedAt: string | null;
  fingerprint: { last4: string; sealedAt: string } | null;
  result: { passed: boolean; readinessState: string; reason: string | null } | null;
  /** The last thing Solomon said about this handoff. Never contains key material. */
  spoken: string;
  /** A CRM handoff (provider 'crm'): which CRM, its key page and MCP endpoint. Never key material. */
  crm?: CrmCandidate;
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

/** True only while a desktop shell is listening — the window's only place a key can be captured. */
export function desktopCaptureAvailable(): boolean {
  return directiveListeners.size > 0;
}

/** Headless (no window): the owner console takes the key at its own terminal. */
export function consoleCaptureAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  return headlessRuntime(env);
}

/** What a console needs to run the handoff at its terminal. Key-free: catalog fields only. */
export function consoleHandoffBrief(handoff: KeyHandoff) {
  const provider = providerOf(handoff);
  return { handoffId: handoff.id, provider: provider.id, label: provider.label, keyNoun: provider.keyNoun, keyPageUrl: provider.keyPageUrl, guidance: provider.guidance };
}

/**
 * Tell the owner console a console handoff is waiting (a turn started it). It rides the tenant's control event
 * stream; anyone but the operator sees only that something happened (routes/control-surface.ts viewEvent).
 */
function announceToConsole(handoff: KeyHandoff): void {
  const bus = getControlService<ControlSourceEventBus>(CS_KEYS.events);
  if (!bus) return;
  try {
    bus.publish({ type: 'key_handoff.console', tenantId: handoff.tenantId, at: new Date().toISOString(), data: consoleHandoffBrief(handoff) });
  } catch { /* the handoff never depends on a subscriber */ }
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
  const p = apiKeyHandoffProvider(handoff.provider)!;
  // A CRM handoff speaks with that CRM's name.
  return handoff.crm ? { ...p, label: handoff.crm.label, keyNoun: `${handoff.crm.label} API key`, keyPageUrl: handoff.crm.target.keyPageUrl } : p;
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

/**
 * Open a handoff. A console handoff is announced to the owner console over the control stream (a turn started
 * it); POST /start passes `announceToConsole: false`, since the console that called it already has it.
 */
export function startKeyHandoff(input: { tenantId: string; provider: string; conversationId?: string | null; now?: number; announceToConsole?: boolean }):
  { ok: true; handoff: KeyHandoff } | { ok: false; reason: 'UNKNOWN_PROVIDER' | 'DESKTOP_SHELL_NOT_CONNECTED'; spoken: string } {
  const now = input.now ?? Date.now();
  const provider = apiKeyHandoffProvider(input.provider);
  if (!provider) {
    const labels = listApiKeyHandoffProviders().map((entry) => entry.label);
    return { ok: false, reason: 'UNKNOWN_PROVIDER', spoken: `I can open key pages for ${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]} so far.` };
  }
  // The window's shell when one is listening; with no window, the owner console's terminal.
  const capture: KeyHandoffCapture | null = desktopCaptureAvailable() ? 'desktop' : consoleCaptureAvailable() ? 'console' : null;
  if (!capture) {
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
    capture,
    createdAt: nowIso(now),
    expiresAt: nowIso(now + KEY_HANDOFF_TTL_MS),
    captureRequestedAt: null,
    fingerprint: null,
    result: null,
    spoken: '',
  };
  handoffs.set(handoff.id, handoff);
  if (capture === 'console') {
    // The console opens the page in Chrome itself and reads the key from a hidden prompt: no directive.
    announce(handoff, 'executing', `I'll open the ${provider.label} key page in Chrome. ${provider.guidance} Then paste it at the console when it asks: it won't show on screen, and it goes straight into the vault.`);
    if (input.announceToConsole !== false) announceToConsole(handoff);
    logger.audit('api-key-handoff', 'Console key handoff opened for operator', { handoffId: handoff.id, tenantId: handoff.tenantId, provider: provider.id });
    return { ok: true, handoff };
  }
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

/** The ONE function the key passes through: seal into the vault row the connector reads, fingerprint, forget. */
function sealIntoVault(handoff: KeyHandoff, secret: string, now: number, actorId: string): { last4: string; sealedAt: string } {
  providerOf(handoff).seal({ tenantId: handoff.tenantId, secret, actorId });
  handoff.fingerprint = { last4: keyFingerprintLast4(secret), sealedAt: nowIso(now) };
  handoff.state = 'SEALED_AWAITING_CONFIRM';
  return handoff.fingerprint;
}

/**
 * The shell's seal. Called only by the /shell/seal route, which only the desktop
 * shell can reach. Seals, fingerprints, and forgets.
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
  const fingerprint = sealIntoVault(handoff, input.secret, now, 'api-key-handoff');
  emit({ op: 'close', handoffId: handoff.id, tenantId: handoff.tenantId });
  announce(handoff, 'proposed', `Your ${provider.keyNoun} ending ${fingerprint.last4} is sealed in the vault and your clipboard is cleared. Want me to connect ${provider.label} and test it?`);
  logger.audit('api-key-handoff', 'Key sealed from clipboard', { handoffId: handoff.id, tenantId: handoff.tenantId, provider: provider.id }); // no key, no fingerprint
  return { handoff, fingerprint };
}

/**
 * The owner console's seal: the key the owner pasted at the console's hidden prompt. Called only by
 * /console/seal, which only the headless owner console reaches. A value that is not this provider's key is
 * refused without a word about it, and the handoff keeps waiting for the real one.
 */
export function sealConsoleKey(input: { tenantId: string; handoffId: string; secret: string; now?: number }):
  { handoff: KeyHandoff; fingerprint: { last4: string; sealedAt: string } } {
  const now = input.now ?? Date.now();
  const handoff = requireHandoff(input.tenantId, input.handoffId, now);
  if (handoff.capture !== 'console') throw new Error('KEY_HANDOFF_NOT_CONSOLE');
  if (handoff.state !== 'AWAITING_COPY') throw new Error(`KEY_HANDOFF_NOT_AWAITING_COPY: ${handoff.state}`);
  const provider = providerOf(handoff);
  if (!provider.validate(input.secret).ok) {
    announce(handoff, 'asked', `That isn't a ${provider.keyNoun}, so nothing was stored. Copy the new key and paste it again.`);
    throw new Error('NOT_A_KEY');
  }
  const fingerprint = sealIntoVault(handoff, input.secret, now, 'owner-console');
  announce(handoff, 'proposed', `Your ${provider.keyNoun} ending ${fingerprint.last4} is sealed in the vault. Want me to connect ${provider.label} and test it?`);
  logger.audit('api-key-handoff', 'Key sealed from the owner console', { handoffId: handoff.id, tenantId: handoff.tenantId, provider: provider.id }); // no key, no fingerprint
  return { handoff, fingerprint };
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
const CRM_CONNECT_RE = /\b(?:(?:re)?connect|integrate|hook\s+up|link\s+up|link|set\s*up)\s+(?:(?:to|with)\s+)?(?:(?:my|the|our)\s+)?(?:ronin(?:\s*inc)?\s+)?crm\b(?!\s+(?:to|with|for)\b)/i;
const CRM_HOOK_RE = /\bhook\s+(?:my|the|our)\s+crm\s+up\b/i;
const CRM_TOKEN_RE = /\b(?:get|make|create|generate|grab|need|new|issue|rotate|replace)\b[\s\S]{0,40}?\bcrm\s+(?:(?:api|solomon|mcp)\s+)?(?:key|token)s?\b/i;

/** Which provider a turn asks to key, or null. */
function requestedKeyProvider(transcript: string): string | null {
  if (CRM_CONNECT_RE.test(transcript) || CRM_HOOK_RE.test(transcript) || CRM_TOKEN_RE.test(transcript)) return 'ronin-crm';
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
      // A console handoff has no clipboard to read: the key is pasted at the console's hidden prompt.
      if (active.capture === 'console') return { handled: true, spoken: `Paste the ${providerOf(active).keyNoun} at the console prompt. It won't show on screen.` };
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

  // "Which one?" — the answer to the several-CRMs question binds to it.
  const choices = crmChoices.get(input.tenantId);
  if (choices && !requestedKeyProvider(transcript)) {
    if (CANCEL_RE.test(transcript) || NO_RE.test(transcript)) { crmChoices.delete(input.tenantId); return { handled: true, spoken: 'Okay, no CRM connected.' }; }
    const picked = pickCrmCandidate(transcript, choices);
    if (picked) {
      crmChoices.delete(input.tenantId);
      return { handled: true, spoken: `Opening your ${picked.label} API page in Chrome.`, execute: async () => (await startCrmConnect({ tenantId: input.tenantId, conversationId: input.conversationId, candidate: picked })).handoff! };
    }
  }

  const providerWord = requestedKeyProvider(transcript);
  if (!providerWord) return { handled: false, spoken: null };
  // ANY CRM: on a no-CRM install (Kingmaker), or whenever an address is given or he asks to integrate/hook it up,
  // find the CRM he's signed into, open its key page in his Chrome and a one-shot Terminal for the key.
  if (providerWord === 'ronin-crm' && (crmDefaultNone() || crmAddressIn(transcript) || /\b(?:integrate|hook|link)\b/i.test(transcript))) {
    return {
      handled: true,
      spoken: crmAddressIn(transcript) ? 'Opening your CRM\'s API page in Chrome.' : 'Looking for the CRM you\'re signed into in Chrome.',
      execute: async () => { const r = await runCrmConnect({ tenantId: input.tenantId, conversationId: input.conversationId, transcript }); return r.handoff as KeyHandoff; },
    };
  }
  const started = startKeyHandoff({ tenantId: input.tenantId, provider: providerWord, conversationId: input.conversationId, now });
  return { handled: true, spoken: started.ok ? started.handoff.spoken : started.spoken };
}

// ── ANY CRM: find it, open its key page, open the one-shot Terminal, seal, live-check ─────────────────────
const crmChoices = new Map<string, CrmCandidate[]>();
const sealTickets = new Map<string, string>(); // handoffId → sha256(ticket); one use

export interface CrmConnectOutcome { spoken: string; kind: 'ASKED_ADDRESS' | 'ASKED_WHICH' | 'OPENED' | 'FAILED'; handoff?: KeyHandoff; choices?: CrmCandidate[] }

function say(tenantId: string, conversationId: string, phase: TurnFeedPhase, spoken: string): void {
  publishTurnEvent(conversationId, phase, spoken, { engine: 'api-key-handoff', tenantId, meta: { provider: 'crm' } });
}

/** "connect my CRM [at <address>]": which CRM (address, else the device's signed-in Chrome), then start it. */
export async function runCrmConnect(input: { tenantId: string; conversationId: string; transcript: string; env?: NodeJS.ProcessEnv }): Promise<CrmConnectOutcome> {
  const address = crmAddressIn(input.transcript);
  let out: CrmConnectOutcome;
  if (address) {
    const c = crmCandidateForAddress(address);
    out = !c
      ? { kind: 'ASKED_ADDRESS', spoken: `"${address.slice(0, 60)}" isn't a web address I can open. Say "connect my CRM at" and its address, like crm.example.com.` }
      : crmTargetAllowed(c.target.serverUrl, input.env)
        ? await startCrmConnect({ ...input, candidate: c })
        : { kind: 'FAILED', spoken: `That CRM is not allowed by this Kingmaker's tenant lock.` };
  } else {
    const found = detectSignedInCrms(await signedInChromeHosts().catch(() => []));
    if (found.length === 1) out = await startCrmConnect({ ...input, candidate: found[0]! });
    else if (found.length > 1) {
      crmChoices.set(input.tenantId, found);
      const names = found.slice(0, 5).map((c) => c.label);
      out = { kind: 'ASKED_WHICH', choices: found, spoken: `You're signed into ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} in Chrome. Which one should I connect?` };
    } else out = { kind: 'ASKED_ADDRESS', spoken: 'I couldn\'t find a CRM you\'re signed into in Chrome. What\'s its web address? Say "connect my CRM at" and the address.' };
  }
  if (out.kind !== 'OPENED') say(input.tenantId, input.conversationId, out.kind === 'FAILED' ? 'failed' : 'asked', out.spoken);
  return out;
}

/** Open the CRM's key page in his Chrome and the one-shot Terminal window; the key arrives only at /terminal/seal. */
export async function startCrmConnect(input: { tenantId: string; conversationId: string; candidate: CrmCandidate; now?: number; env?: NodeJS.ProcessEnv }): Promise<CrmConnectOutcome> {
  const now = input.now ?? Date.now();
  const env = input.env ?? process.env;
  let candidate = input.candidate;
  if (!crmTargetAllowed(candidate.target.serverUrl, env)) return { kind: 'FAILED', spoken: `That CRM is not allowed by this Kingmaker's tenant lock.` };
  if (candidate.probe) candidate = { ...candidate, target: await discoverCrmEndpoints(candidate.target, crmFetch()).catch(() => candidate.target) };
  if (!crmTargetAllowed(candidate.target.serverUrl, env)) return { kind: 'FAILED', spoken: `That CRM is not allowed by this Kingmaker's tenant lock.` };
  const previous = activeKeyHandoff(input.tenantId, now);
  if (previous) { previous.state = 'CANCELLED'; previous.spoken = 'Replaced by a new key request.'; emit({ op: 'close', handoffId: previous.id, tenantId: previous.tenantId }); sealTickets.delete(previous.id); }
  const handoff: KeyHandoff = {
    id: `keyhandoff_${randomBytes(12).toString('hex')}`, tenantId: input.tenantId, conversationId: input.conversationId || null, provider: 'crm',
    state: 'AWAITING_COPY', capture: 'terminal', createdAt: nowIso(now), expiresAt: nowIso(now + KEY_HANDOFF_TTL_MS), captureRequestedAt: null,
    fingerprint: null, result: null, spoken: '', crm: candidate,
  };
  handoffs.set(handoff.id, handoff);
  const label = candidate.label;
  const page = await openInOwnerChrome(candidate.target.keyPageUrl).catch((e) => ({ ok: false, reason: e instanceof Error ? e.message : String(e) }));
  const { ticket, hash } = mintSealTicket();
  sealTickets.set(handoff.id, hash);
  const port = Number(/^\d{2,5}$/.test(String(env.PORT ?? '')) ? env.PORT : 3001);
  try {
    await openCrmKeyTerminal({ handoffId: handoff.id, ticket, label, port });
  } catch {
    sealTickets.delete(handoff.id);
    handoff.state = 'CANCELLED';
    announce(handoff, 'failed', `I couldn't open a Terminal window for the ${label} key, so nothing was stored.`);
    return { kind: 'FAILED', spoken: handoff.spoken, handoff };
  }
  announce(handoff, 'asked', page.ok
    ? `Your ${label} API page is on screen. Copy the key, then paste it into the Terminal window I opened.`
    : `I couldn't put ${label} on screen in Chrome (${String(page.reason ?? 'unknown').slice(0, 80)}). Open ${candidate.target.keyPageUrl}, copy the key, then paste it into the Terminal window I opened.`);
  logger.audit('api-key-handoff', 'CRM key handoff opened (Chrome page + one-shot Terminal)', { handoffId: handoff.id, tenantId: handoff.tenantId, crm: candidate.entryId });
  return { kind: 'OPENED', spoken: handoff.spoken, handoff };
}

export type CrmLiveCheck = (config: { serverUrl: string; headers: Record<string, string> }) => Promise<{ ok: boolean; tools?: number; reason?: string }>;
let crmLiveCheck: CrmLiveCheck | null = null;
export function __setCrmLiveCheckForTests(fn: CrmLiveCheck | null): void { crmLiveCheck = fn; }
async function defaultCrmLiveCheck(config: { serverUrl: string; headers: Record<string, string> }): Promise<{ ok: boolean; tools?: number; reason?: string }> {
  try {
    const { policedCaller } = await import('./ronin-crm-mcp.js');
    const caller = policedCaller(config);
    if (!caller.listTools) throw new Error("NO_LIST_TOOLS");
    const tools = await caller.listTools();
    return { ok: true, tools: Array.isArray(tools) ? tools.length : undefined };
  } catch (error) {
    const m = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: /401|unauthor/i.test(m) ? 'the CRM rejected the key' : /403|forbid/i.test(m) ? 'the key is missing a permission it needs' : /404/.test(m) ? `there's no MCP endpoint at ${config.serverUrl}` : `I couldn't reach ${config.serverUrl}` };
  }
}

/**
 * The one-shot Terminal's seal (POST /terminal/seal, loopback only). The one-time ticket proves it is that window;
 * the key is validated, sealed under the CRM's own vault entry, the CRM becomes this device's home CRM, the ticket
 * is spent, and a live check runs. Throws fixed codes only; nothing about the value ever comes back.
 */
export async function sealTerminalKey(input: { handoffId: string; ticket: string; secret: string; now?: number; env?: NodeJS.ProcessEnv }): Promise<KeyHandoff> {
  const now = input.now ?? Date.now();
  const handoff = handoffs.get(String(input.handoffId ?? ''));
  const expected = handoff ? sealTickets.get(handoff.id) : undefined;
  const given = Buffer.from(sealTicketHash(String(input.ticket ?? '')), 'hex');
  if (!handoff || !expected || !timingSafeEqual(given, Buffer.from(expected, 'hex'))) throw new Error('KEY_HANDOFF_NOT_FOUND');
  expireIfStale(handoff, now);
  if (handoff.capture !== 'terminal' || !handoff.crm || handoff.state !== 'AWAITING_COPY') throw new Error('KEY_HANDOFF_NOT_AWAITING_COPY');
  sealTickets.delete(handoff.id); // one use, whatever happens next
  const label = handoff.crm.label;
  if (!crmTargetAllowed(handoff.crm.target.serverUrl, input.env)) {
    handoff.state = 'CANCELLED';
    announce(handoff, 'failed', `That CRM is not allowed by this Kingmaker's tenant lock, so nothing was stored.`);
    throw new Error('CRM_TENANT_LOCKED');
  }
  if (!validateCrmToken(input.secret).ok) {
    handoff.state = 'CANCELLED';
    announce(handoff, 'failed', `That wasn't an API key, so nothing was stored. Say "connect my CRM" to try again.`);
    throw new Error('NOT_A_KEY');
  }
  const lockedServerUrl = lockedCrmUrl('/mcp/solomon', input.env);
  if (lockedServerUrl === null) throw new Error('CRM_TENANT_LOCKED');
  const target = lockedServerUrl ? { ...handoff.crm.target, serverUrl: lockedServerUrl } : handoff.crm.target;
  storeHomeCrmCredential({ tenantId: handoff.tenantId, token: input.secret, target, actorId: 'crm-terminal' }, input.env);
  const config = JSON.parse(crmVaultSecret(target.serverUrl, input.secret)) as { serverUrl: string; headers: Record<string, string> };
  handoff.fingerprint = { last4: keyFingerprintLast4(input.secret), sealedAt: nowIso(now) };
  handoff.state = 'CONNECTING';
  announce(handoff, 'executing', `Your ${label} key ending ${handoff.fingerprint.last4} is sealed in the vault. Checking the connection now.`);
  const check = await (crmLiveCheck ?? defaultCrmLiveCheck)(config).catch(() => ({ ok: false, reason: `I couldn't reach ${config.serverUrl}` } as { ok: boolean; tools?: number; reason?: string }));
  handoff.result = { passed: check.ok, readinessState: check.ok ? 'VERIFIED_READ' : 'BLOCKED', reason: check.ok ? null : check.reason ?? 'unknown' };
  handoff.state = check.ok ? 'CONNECTED' : 'CONNECT_FAILED';
  announce(handoff, check.ok ? 'executed' : 'failed', check.ok
    ? `${label} is connected${typeof check.tools === 'number' ? ` — I can see ${check.tools} CRM tools` : ''}. "My CRM" is ${label} on this device now.`
    : `${label} didn't pass the live check: ${handoff.result.reason}. The key stays sealed; say "connect my CRM" to replace it.`);
  logger.audit('api-key-handoff', 'CRM key sealed from the one-shot Terminal', { handoffId: handoff.id, tenantId: handoff.tenantId, crm: handoff.crm.entryId, passed: check.ok });
  return handoff;
}

/** Test-only. */
export function __resetKeyHandoffsForTests(): void {
  crmChoices.clear();
  sealTickets.clear();
  handoffs.clear();
  directiveListeners.clear();
  probeImpl = null;
}
