// PENDING DELEGATION — the USER GATE on puppeting a secondary brain. Operator's rule (2026-09-02):
// "if there's a task Solomon can't do by itself, it ASKS the user whether to route it through the
// secondary brains." So Solomon never silently hands work to Claude/ChatGPT: when a turn is a
// delegation-worthy task (the creation/research/code work the 8GB local can't do well), Solomon
// PROPOSES routing it and ARMS a pending delegation; nothing reaches a brain until the operator says
// yes. Mirrors the proven pending-production propose→confirm gate. Pure + in-process.

import { composeDelegationRequest, delegationKindLabel, type DelegationKind, type DelegationRequest } from './delegation-lane.js';
import type { BrainId } from './external-brain-delegation.js';
import { isAffirmation, unwrapQuotedReply } from './pending-production.js';
import { brainAvailability, type BrainAvailability } from '../providers/brain-runner.js';
import { normalizeTenantId } from './tenant-context.js';

export interface DelegationProposal {
  propose: boolean;
  kind: DelegationKind;
  brain: BrainId;
  brainName: string;
  brainConfigured: boolean;
  question: string;
  request: DelegationRequest | null;   // null when the chosen brain is not attached (can't run even on yes)
  reason: string;
}

function brainDisplayName(brain: BrainId): string { return brain === 'openai' ? 'ChatGPT' : brain === 'kimi' ? 'Kimi‑K2' : brain === 'poe' ? 'Poe' : 'Claude'; }

/**
 * Decide whether to PROPOSE delegating this task to a secondary brain, and compose the question to ask.
 * Fires only for delegation-worthy kinds (build/research/generate-code/draft-comms/write/summarize) —
 * the work Solomon cannot do well on the 8GB local stack. It NEVER runs anything; the operator gates it.
 */
export function composeDelegationProposal(transcript: string, tenantId?: string, availability?: BrainAvailability): DelegationProposal {
  const req = composeDelegationRequest(transcript);
  if (!req) {
    return { propose: false, kind: 'other', brain: 'claude', brainName: 'Claude', brainConfigured: false, question: '', request: null, reason: 'not a delegation-worthy task — Solomon handles it locally' };
  }
  // BUILDS START LOCALLY (operator decision 2026-09-27). A website / poster / logo / flyer / menu build
  // STARTS on the local engines (CodeGen, the create lane) and asks for what it still needs as it goes.
  // Proposing a hand-off first ("Route it to Claude?") stalled every build behind a question. Running it
  // LOCALLY touches no external brain, so the never-silently-delegate rule is kept: nothing reaches a
  // brain without the operator's yes. Every other kind keeps its proposal unchanged.
  if (req.kind === 'build') {
    return { propose: false, kind: req.kind, brain: req.brain, brainName: brainDisplayName(req.brain), brainConfigured: false, question: '', request: null, reason: 'a build starts on the local engine and asks as it goes — no brain is touched, so there is nothing to gate' };
  }
  const avail = availability ?? brainAvailability(tenantId);
  const configured = req.brain === 'openai' ? avail.openai.configured : avail.claude.configured;
  const name = brainDisplayName(req.brain);
  const label = delegationKindLabel(req.kind);
  // If the target brain is NOT attached, delegation is IMPOSSIBLE — proposing it is pure friction that
  // dead-ends the turn and blocks the LOCAL engine that can actually do the work (a poster, a small build,
  // a plan). The operator's rule forbids SILENTLY handing work to a brain; running it LOCALLY touches no
  // brain, so there is nothing to gate. Fall straight through to the local engine instead of a two-step
  // "attach a brain / do it yourself" dance. (When a brain IS attached, the user-gate below still applies.)
  if (!configured) {
    return { propose: false, kind: req.kind, brain: req.brain, brainName: name, brainConfigured: false, question: '', request: null, reason: 'delegation-worthy but no brain attached — Solomon runs it on the local engine instead of a dead-end proposal' };
  }
  const question = `This looks like ${label} — I can route it through ${name} (a secondary brain) for a stronger result, then govern the answer before it reaches you, or I can try it myself. Route it to ${name}? Say "yes" to hand it over, or "do it yourself".`;
  return {
    propose: true,
    kind: req.kind,
    brain: req.brain,
    brainName: name,
    brainConfigured: configured,
    question,
    request: configured ? req : null,   // only offer the actual run when the brain can be reached
    reason: 'delegation-worthy task — asking the operator before routing to a brain',
  };
}

interface PendingDelegation { request: DelegationRequest; question: string; armedAtMs: number }
const TTL_MS = 30 * 60_000;                 // a proposal expires after 30 min so a stale "yes" never fires
const store = new Map<string, PendingDelegation>();
function key(tenantId: string, conversationId: string): string { return `${normalizeTenantId(tenantId)}␟${conversationId}`; }

/** Arm a pending delegation — the operator's "yes" on the NEXT turn runs it. Overwrites an older one. */
export function armPendingDelegation(tenantId: string, conversationId: string, request: DelegationRequest, question: string, nowMs: number = Date.now()): void {
  store.set(key(tenantId, conversationId), { request, question, armedAtMs: nowMs });
}

export function getPendingDelegation(tenantId: string, conversationId: string, nowMs: number = Date.now()): PendingDelegation | null {
  const p = store.get(key(tenantId, conversationId));
  if (!p) return null;
  if (nowMs - p.armedAtMs > TTL_MS) { store.delete(key(tenantId, conversationId)); return null; }
  return p;
}

export function clearPendingDelegation(tenantId: string, conversationId: string): void { store.delete(key(tenantId, conversationId)); }

/** "yes" / "route it" / "use claude" — the operator confirming the hand-off. Reuses the proven affirmation. */
const EXPLICIT_ROUTE = /^\s*(?:(?:hey\s+)?solomon[,\s]+)?(?:(?:yes|yeah|yep|sure|ok(?:ay)?)[,\s]+)?(?:please\s+)?(?:route it|hand it (?:over|to \w+)|use (?:claude|chatgpt|gpt|the brain|a brain)|send it to \w+|delegate(?: it)?)\b/i;
export function isDelegationConfirmation(text: string): boolean {
  return isAffirmation(text) || EXPLICIT_ROUTE.test(unwrapQuotedReply(text));
}

/** "no" / "do it yourself" / "skip" — the operator declining; Solomon keeps it local. */
const DECLINE = /^\s*(?:(?:hey\s+)?solomon[,\s]+)?(?:no|nope|nah|don'?t|do(?:n'?t)? (?:it|that)? ?yourself|handle it yourself|try it yourself|skip|cancel|never ?mind|not now|keep it local|locally|myself)\b/i;
export function isDelegationDecline(text: string): boolean { return DECLINE.test(unwrapQuotedReply(text)); }

export function __resetPendingDelegationForTests(): void { store.clear(); }
