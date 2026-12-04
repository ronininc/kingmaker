/**
 * Solomon Sovereign Control Foundation — governed HTTP surface.
 *
 * Two governance tiers, mounted separately in index.ts:
 *   - nativeControlRouter (customer-safe): honest capability status, wake
 *     governance evaluation, spoken output, read-only application awareness.
 *   - nativeControlHostRouter (ROOT-gated): privacy-governed screen capture and
 *     host-mutating focus changes, additionally fail-closed without confirmation.
 *
 * Host AX mutations (press / type / focus / scroll) — WP3 retrofit:
 *   - 409 host_mutation_disabled unless SOLOMON_NATIVE_CONTROL_HOST_ENABLED=1 (default OFF);
 *   - then body.approvalId must be a broker-minted, single-use approval for toolId `native.<op>` and
 *     argsHash = argsHashOf({toolId, args:{op, args}}) (see nativeHostArgsHash); a missing, foreign or
 *     replayed approval is 403, and no broker is 503. A client `confirmed:true` is no longer authority;
 *   - a secure field, a credential app or a privacy pane is refused (403);
 *   - every call appends a 'native_control.host' ledger row; a mutation runs only after its ATTEMPT row
 *     is written (ledger down -> 503 audit_unavailable, nothing runs), then an OUTCOME row follows.
 * recall-screen-text only reads images INSIDE the evidence dir (400 otherwise).
 *
 * Nothing here auto-executes. No external provider token is required. No raw
 * audio is retained. No direct LLM browsing or hidden internet call originates
 * from this surface.
 */

import { Router, type Request, type Response } from 'express';
import { requireBoundTenantIdFromRequest, requireTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { appendLedger } from '../storage/ledger.js';
import { logger } from '../utils/logging.js';
import { argsHashOf, CS_KEYS, getControlService, type ActionBroker } from '../runtime/control-surface/contracts.js';
import { resolveInsideEvidenceDir } from '../runtime/control-surface/providers/mac/backend.js';
import {
  getNativeControlFoundationStatus,
  speakGovernedResponse,
  readFrontmostApplication,
  listRunningApplications,
  inspectAccessibilityTree,
  captureScreenEvidence,
  activateApplication,
  focusAccessibilityElement,
  pressAccessibilityElement,
  insertDictationText,
  scrollAccessibility,
  recallScreenText,
} from '../runtime/native-control/macos-control-foundation.js';
import {
  getSovereignVoiceFoundationStatus,
  evaluateWakeGovernance,
} from '../runtime/native-control/sovereign-voice-foundation.js';

export const nativeControlRouter = Router();
export const nativeControlHostRouter = Router();

const GOVERNANCE_ENVELOPE = {
  noAutoExecution: true,
  providerTokenRequired: false,
  rawAudioStored: false,
  directLlmBrowsingAllowed: false,
  hiddenInternetCallAllowed: false,
} as const;

function resolveTenant(req: Parameters<typeof requireTenantIdFromRequest>[0], includeBody: boolean): string {
  try {
    return requireTenantIdFromRequest(req, includeBody ? { includeBody: true, includeQuery: true } : { includeQuery: true });
  } catch {
    return 'local';
  }
}

/**
 * Redact absolute filesystem paths (which leak host directory structure and
 * usernames) down to their basename before returning capability status to the
 * customer-safe tier. The UI only needs states and reasons, not full paths.
 */
function redactAbsolutePaths<T>(value: T): T {
  if (typeof value === 'string') {
    return value.replace(/(?:\/[^\s"'/]+){2,}/g, (match) => match.slice(match.lastIndexOf('/') + 1)) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => redactAbsolutePaths(entry)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = redactAbsolutePaths(entry);
    }
    return out as unknown as T;
  }
  return value;
}

// --- Customer-safe tier ----------------------------------------------------

nativeControlRouter.get('/status', (req, res) => {
  const tenantId = resolveTenant(req, false);
  res.json({
    ok: true,
    data: {
      tenantId,
      // Customer-safe: absolute host paths are redacted to basenames.
      nativeControl: redactAbsolutePaths(getNativeControlFoundationStatus()),
      voiceFoundation: redactAbsolutePaths(getSovereignVoiceFoundationStatus()),
      ...GOVERNANCE_ENVELOPE,
    },
  });
});

nativeControlRouter.post('/wake/evaluate', (req, res) => {
  const tenantId = resolveTenant(req, true);
  const transcript = typeof req.body?.transcript === 'string' ? req.body.transcript : '';
  const decision = evaluateWakeGovernance(transcript);
  res.json({ ok: true, data: { tenantId, decision, ...GOVERNANCE_ENVELOPE } });
});

nativeControlRouter.post('/speak', (req, res) => {
  const tenantId = resolveTenant(req, true);
  const text = typeof req.body?.text === 'string' ? req.body.text : '';
  const voice = typeof req.body?.voice === 'string' ? req.body.voice : undefined;
  const outcome = speakGovernedResponse(text, voice);
  res.status(outcome.ok ? 200 : 422).json({ ok: outcome.ok, data: { tenantId, ...outcome } });
});

// --- ROOT-gated host tier --------------------------------------------------
// Host-activity reads (frontmost app / running-app list) leak what the user is
// running, so they are ROOT-gated here rather than on the customer-safe tier.

nativeControlHostRouter.get('/frontmost-application', (req, res) => {
  const tenantId = resolveTenant(req, false);
  const outcome = readFrontmostApplication();
  res.status(outcome.ok ? 200 : 422).json({ ok: outcome.ok, data: { tenantId, ...outcome } });
});

nativeControlHostRouter.get('/applications', (req, res) => {
  const tenantId = resolveTenant(req, false);
  const outcome = listRunningApplications();
  res.status(outcome.ok ? 200 : 422).json({ ok: outcome.ok, data: { tenantId, ...outcome } });
});

nativeControlHostRouter.post('/accessibility/inspect', (req, res) => {
  const tenantId = resolveTenant(req, true);
  const outcome = inspectAccessibilityTree(req.body?.confirmed === true);
  res.status(outcome.ok ? 200 : 422).json({ ok: outcome.ok, data: { tenantId, ...outcome } });
});

nativeControlHostRouter.post('/capture-screen', (req, res) => {
  const tenantId = resolveTenant(req, true);
  const confirmed = req.body?.confirmed === true;
  const outcome = captureScreenEvidence(confirmed);
  res.status(outcome.ok ? 200 : 422).json({ ok: outcome.ok, data: { tenantId, ...outcome } });
});

nativeControlHostRouter.post('/activate-application', (req, res) => {
  const tenantId = resolveTenant(req, true);
  const name = typeof req.body?.name === 'string' ? req.body.name : '';
  const confirmed = req.body?.confirmed === true;
  const outcome = activateApplication(name, confirmed);
  res.status(outcome.ok ? 200 : 422).json({ ok: outcome.ok, data: { tenantId, ...outcome } });
});

// --- Host AX mutations: flag + single-use broker approval + ledger ----------

export type NativeHostOp = 'press' | 'type' | 'focus' | 'scroll';

/** The argsHash a `native.<op>` approval must be bound to. */
export function nativeHostArgsHash(op: NativeHostOp, args: Record<string, unknown>): string {
  return argsHashOf({ toolId: `native.${op}`, args: { op, args } });
}

function hostArgs(op: NativeHostOp, body: Record<string, unknown>): Record<string, unknown> {
  if (op === 'type') return { text: typeof body.text === 'string' ? body.text : '' };
  if (op === 'scroll') return { direction: body.direction === 'up' ? 'up' : body.direction === 'down' ? 'down' : String(body.direction ?? ''), amount: Number(body.amount ?? 1) };
  return { label: typeof body.label === 'string' ? body.label : '', role: typeof body.role === 'string' ? body.role : '' };
}

function appendHostRow(tenantId: string, userId: string, entry: Record<string, unknown>, outcome: Record<string, unknown>): void {
  appendLedger({ tenantId, userId, recordType: 'ACTION', requestPayload: { kind: 'native_control.host', ...entry }, responsePayload: outcome });
}

/** Best-effort row for a call that did NOT touch the host (a refusal): nothing ran, so nothing is unaudited. */
function ledgerHostCall(tenantId: string, userId: string, entry: Record<string, unknown>, outcome: Record<string, unknown>): void {
  try { appendHostRow(tenantId, userId, entry, outcome); }
  catch (error) { logger.warn('native-control', 'ledger row for a refused host call could not be written', { op: entry.op, error: String(error) }); }
}

function hostMutation(op: NativeHostOp, runPrimitive: (args: Record<string, unknown>) => { ok: boolean; error: string | null }) {
  return (req: Request, res: Response) => {
    let tenantId: string;
    try { tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true }); }
    catch (error) { if (!sendTenantAccessDenied(res, error)) res.status(403).json({ ok: false, error: 'TENANT_ACCESS_DENIED' }); return; }
    const userId = String((res.locals as { authSession?: { account?: { id?: string } } }).authSession?.account?.id ?? 'unknown');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const args = hostArgs(op, body);
    const argsHash = nativeHostArgsHash(op, args);
    const approvalId = typeof body.approvalId === 'string' ? body.approvalId : null;
    const entry = { op, toolId: `native.${op}`, argsHash, approvalId };
    if (String(process.env.SOLOMON_NATIVE_CONTROL_HOST_ENABLED ?? '').trim() !== '1') {
      ledgerHostCall(tenantId, userId, entry, { status: 'REFUSED', reason: 'host_mutation_disabled' });
      return res.status(409).json({ ok: false, error: 'host_mutation_disabled', reason: 'Host accessibility mutations are off (SOLOMON_NATIVE_CONTROL_HOST_ENABLED is not 1). Use the governed mac tools instead.' });
    }
    const broker = getControlService<ActionBroker>(CS_KEYS.broker);
    if (!broker) {
      ledgerHostCall(tenantId, userId, entry, { status: 'REFUSED', reason: 'authority_unavailable' });
      return res.status(503).json({ ok: false, error: 'authority_unavailable' });
    }
    const consumed = approvalId ? broker.consumeApproval({ tenantId, approvalId, toolId: `native.${op}`, argsHash }) : { ok: false, reason: 'approval_required' };
    if (!consumed.ok) {
      ledgerHostCall(tenantId, userId, entry, { status: 'REFUSED', reason: consumed.reason });
      return res.status(403).json({ ok: false, error: 'approval_required', reason: consumed.reason });
    }
    // An ATTEMPT row or nothing runs: a host mutation is never performed unaudited (the broker's C3 rule).
    try { appendHostRow(tenantId, userId, { ...entry, phase: 'ATTEMPT' }, { status: 'ATTEMPTING' }); }
    catch (error) {
      logger.error('native-control', 'audit ledger unavailable; host mutation refused', { op, error: String(error) });
      return res.status(503).json({ ok: false, error: 'audit_unavailable', reason: 'The audit ledger is unavailable, so nothing was done.' });
    }
    const outcome = runPrimitive(args);
    const refused = !outcome.ok && /PROHIBITED|RED_REQUIRED|AMBIGUOUS_TARGET/.test(String(outcome.error));
    try { appendHostRow(tenantId, userId, { ...entry, phase: 'OUTCOME' }, { status: outcome.ok ? 'EXECUTED' : refused ? 'REFUSED' : 'FAILED', error: outcome.error }); }
    catch (error) { logger.error('native-control', 'host mutation ran (ATTEMPT row written) but its OUTCOME row could not be written', { op, error: String(error) }); }
    return res.status(outcome.ok ? 200 : refused ? 403 : 422).json({ ok: outcome.ok, data: { tenantId, ...outcome } });
  };
}

nativeControlHostRouter.post('/accessibility/focus', hostMutation('focus', (args) => focusAccessibilityElement({
  label: String(args.label ?? ''), role: String(args.role ?? '') || undefined, confirmed: true,
})));

nativeControlHostRouter.post('/accessibility/press', hostMutation('press', (args) => pressAccessibilityElement({
  label: String(args.label ?? ''), role: String(args.role ?? '') || undefined, confirmed: true,
})));

nativeControlHostRouter.post('/accessibility/type', hostMutation('type', (args) => insertDictationText(String(args.text ?? ''), true)));

nativeControlHostRouter.post('/accessibility/scroll', hostMutation('scroll', (args) => scrollAccessibility(
  args.direction as 'up' | 'down', Number(args.amount ?? 1), true,
)));

nativeControlHostRouter.post('/recall-screen-text', (req, res) => {
  let tenantId: string;
  try { tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true }); } catch { tenantId = resolveTenant(req, true); }
  const requested = typeof req.body?.imagePath === 'string' && req.body.imagePath.trim() ? req.body.imagePath : undefined;
  // A caller-supplied image must live INSIDE the evidence dir: OCR is not a way to read arbitrary files.
  const imagePath = requested ? resolveInsideEvidenceDir(requested) : undefined;
  const userId = String((res.locals as { authSession?: { account?: { id?: string } } }).authSession?.account?.id ?? 'unknown');
  if (requested && !imagePath) {
    ledgerHostCall(tenantId, userId, { op: 'recall-screen-text', toolId: 'native.recall_screen_text' }, { status: 'REFUSED', reason: 'image_outside_evidence_dir' });
    return res.status(400).json({ ok: false, error: 'image_outside_evidence_dir', reason: 'Only screenshots in the evidence folder can be read.' });
  }
  const confirmed = req.body?.confirmed === true;
  const outcome = recallScreenText({ imagePath: imagePath ?? undefined, confirmed });
  ledgerHostCall(tenantId, userId, { op: 'recall-screen-text', toolId: 'native.recall_screen_text' }, { status: outcome.ok ? 'EXECUTED' : 'FAILED', error: outcome.error });
  return res.status(outcome.ok ? 200 : 422).json({ ok: outcome.ok, data: { tenantId, ...outcome } });
});
