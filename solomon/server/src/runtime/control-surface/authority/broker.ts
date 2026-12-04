// ACTION BROKER (WP1, contract cs-v2 §C1-C4): the ONE confirmation authority.
//
// propose()  decides, in order: (1) disarmed → REFUSED; (2) PROHIBITED → REFUSED with a hand-off line;
//            (3) per-tenant rate limit (a trip DISARMS the tenant); (4) READ → AUTO (private READ needs
//            canAuthorize); (5) local_process / external_agent → PROPOSED with the "A local program is asking
//            me to: " prefix; (6) a requester that fails canAuthorize → NEEDS_OWNER; (7) an owner GREEN grammar
//            command with no untrusted inputs → AUTO direct_command (FD-2; SOLOMON_CS_DIRECT_COMMAND_APPROVAL=0
//            turns it off); (8) otherwise PROPOSED (TTL 60 s, RED 45 s + a two-word challenge; one PENDING per
//            conversation, a newer proposal SUPERSEDES the older one — but a local program's proposal never
//            supersedes one an owner/operator asked for).
// resolveReply()  resolves AT MOST ONE proposal from a spoken/typed reply (NEGATE cancels — anyone may;
//            AFFIRM/CHALLENGE needs canAuthorize, an unconsumed owner decision, and the challenge for RED).
//            Only proposals the owner could have heard are targets: requested by an owner/operator (never a
//            local program or external agent — those need the on-screen click) and, for owner voice, created
//            no later than the attested utterance was captured.
// confirmById()   the on-screen Confirm click: operator_typed only; RED also needs the typed challenge.
// On a commit: the 'confirmed' ledger row is appended FIRST (failure → AUDIT_UNAVAILABLE, nothing runs), a
// single-use 30 s approval bound to {proposalId, toolId, argsHash} is minted, the origin's continuation runs
// exactly once under a 120 s AbortSignal that a disarm also aborts, and markOutcome records the result.
//
// MONEY (SOLOMON_MONEY_POLICY=spoken-second-confirm, money-policy.ts): a money-tier verdict is proposed only
// for an owner/operator requester, only with a determinable amount and payee, and commits in two steps — the
// owner's yes (owner_voice or operator_typed), then within 60 s an owner_voice second confirmation that
// repeats the amount and payee exactly. Only that mints an approval (reason 'money_confirmed'); a wrong amount
// or payee cancels the proposal. Under the default policy none of this is reachable.

import { randomBytes, randomInt } from 'node:crypto';
import {
  ATTESTATION_MAX_AGE_MS, ENV, argsHashOf, canAuthorize, listToolProviders, matchesChallenge, normalizeUtterance, parseReply, transcriptSha256,
  type ActionBroker, type ActionProposal, type ContinuationResult, type ControlEventBus, type EffectVerdict, type Principal,
  type PrincipalVerifier, type ProposalContinuation, type ProposeDecision, type ProposeInput, type ReplyKind, type ReplyResult,
  type RiskTier, type ToolProvider,
} from '../contracts.js';
import { ArmingController } from './arming.js';
import type { AutonomyBridge } from './autonomy-bridge.js';
import type { ControlAudit } from './control-audit.js';
import {
  MONEY_PROPOSAL_TTL_MS, MONEY_SECOND_CONFIRM_TTL_MS, MONEY_SPOKEN, deriveMoneyFacts, isMoneyVerdict, looksLikeMoneyConfirmation,
  matchMoneyConfirmation, moneyAuditDetail, moneyStateFromFacts, moneyTierEnabled,
  type MoneyConfirmStep, type MoneyFactsHint, type MoneyProposalState,
} from './money-policy.js';
import type { ProposalStore, StoredApproval, StoredProposal } from './proposal-store.js';
import type { TenantRateLimiter } from './rate-limit.js';

/** propose() input with the money facts a caller read from the bound page or AX tree (see deriveMoneyFacts). */
export type MoneyProposeInput = ProposeInput & { moneyFacts?: MoneyFactsHint | null; moneyLabels?: string[] | null };

type CommitMode = { kind: 'reply'; reply: { kind: ReplyKind; challengeWords?: string[] }; utterance?: string } | { kind: 'click'; typedChallenge?: string };

// ── Policy constants ──────────────────────────────────────────────────────────────────────────────────
export const PROPOSAL_TTL_MS: Readonly<Record<'GREEN' | 'YELLOW' | 'RED', number>> = Object.freeze({ GREEN: 60_000, YELLOW: 60_000, RED: 45_000 });
export const PROPOSAL_TTL_CAP_MS = 120_000;
export const APPROVAL_TTL_MS = 30_000;
export const CONTINUATION_TIMEOUT_MS = 120_000;
/** How long a decision this broker consumed keeps authorizing the SAME turn's follow-on AUTO calls. */
export const SESSION_DECISION_MS = ATTESTATION_MAX_AGE_MS + CONTINUATION_TIMEOUT_MS;

/** 64 fixed, phonetically distinct, letters-only words. None is a negation, filler or affirmation token. */
export const CHALLENGE_WORDS: readonly string[] = Object.freeze([
  'amber', 'anchor', 'apple', 'arrow', 'autumn', 'badger', 'violin', 'banjo', 'beacon', 'bison', 'bramble', 'bronze',
  'cactus', 'candle', 'canyon', 'cedar', 'cobalt', 'comet', 'copper', 'coral', 'cricket', 'crystal', 'dolphin', 'ember',
  'falcon', 'fern', 'garnet', 'glacier', 'granite', 'harbor', 'hazel', 'heron', 'indigo', 'island', 'jasmine', 'juniper',
  'kettle', 'lantern', 'lemon', 'lotus', 'magnet', 'maple', 'rocket', 'meadow', 'nectar', 'nickel', 'oasis', 'orbit',
  'otter', 'piano', 'pepper', 'pilot', 'quartz', 'jaguar', 'river', 'saddle', 'silver', 'tiger', 'tulip', 'velvet',
  'walnut', 'zebra', 'willow', 'tundra',
]);

export const LOCAL_PROGRAM_PREFIX = 'A local program is asking me to: ';
export const SPOKEN = Object.freeze({
  confirmSuffix: ' Say "yes, go ahead" to confirm, or "cancel".',
  redSuffix: (challenge: string) => ` This is high-risk. To confirm, say "confirm ${challenge}", or say "cancel".`,
  needsOwnerPropose: "I can only do that for my owner's verified voice. Say it again, or type it.",
  needsOwnerReply: "I heard a yes, but I couldn't verify it was your voice, so I didn't do it. Say it again, or press Confirm on the screen.",
  needsOperatorClick: 'Confirming from here needs the Solomon window or your verified voice.',
  ambiguous: 'I have more than one thing waiting for your OK — pick it on the screen.',
  cancelled: 'Cancelled. Nothing was changed.',
  noPending: "There's nothing waiting for your OK right now.",
  expired: "That request timed out, so I didn't do it. Ask me again if you still want it.",
  disarmed: 'Device control is stood down, so I didn\'t do that. Say "Solomon, arm device control" or press Arm first.',
  prohibited: "That step needs you: I don't enter passwords, codes or card numbers, solve CAPTCHAs, sign up, accept terms, or move money. I stopped right before it so you can finish it yourself.",
  rateLimited: 'That was too many actions too quickly, so I stood device control down to be safe. Re-arm it when you are ready.',
  auditUnavailable: "I couldn't write the audit record, so I didn't do it.",
  noContinuation: 'Nothing is registered to carry that out, so I did not run it.',
  // Said only when a continuation is still running after the stop request: nothing is claimed stopped.
  stopRequestedStillRunning: "Device control was stood down, so I asked that to stop, but the step already running may still finish. I'll record what it actually did.",
  timedOutStillRunning: "That is taking too long, so I asked it to stop, but the step already running may still finish. I'll record what it actually did.",
});

type RunHandle = { controller: AbortController; close: () => void };
type InternalContinuation = (proposal: ActionProposal, approvalId: string, principal: Principal, ctx?: { signal: AbortSignal }) => Promise<ContinuationResult>;

export interface BrokerDeps {
  store: ProposalStore;
  audit: ControlAudit;
  events: ControlEventBus;
  rateLimiter: TenantRateLimiter;
  autonomy: AutonomyBridge;
  /** Single-use decision consumption (the PrincipalVerifier's replay store). Missing → owner voice cannot commit.
   *  decisionCapturedAt (optional) reports when an attested utterance was captured, so a spoken reply never
   *  resolves to a proposal created after it. */
  verifier: () => (Pick<PrincipalVerifier, 'consumeDecision'> & { decisionCapturedAt?: (decisionId: string) => number | null }) | undefined;
  now: () => number;
  env: () => NodeJS.ProcessEnv;
  providers?: () => ToolProvider[];
  randomIndex?: (max: number) => number;
  newId?: (prefix: string) => string;
  /** After a disarm/timeout abort, how long to wait for the continuation to honour the signal before
   *  answering that it may still finish (default ABORT_GRACE_MS). */
  abortGraceMs?: number;
}

/** How long an aborted continuation gets to stop cooperatively before the broker stops waiting on it. */
export const ABORT_GRACE_MS = 1_500;

// ── Summary sanitizer ─────────────────────────────────────────────────────────────────────────────────
const REVIEW_PREFIX = 'Here is the exact step I prepared for you to review, quoted word for word:';

/** Does any contiguous run of up to six words parse as an affirmation or a challenge? */
export function containsReplyPhrase(text: string): boolean {
  const words = normalizeUtterance(text).split(' ').filter(Boolean);
  for (let i = 0; i < words.length; i += 1) {
    for (let n = 1; n <= 6 && i + n <= words.length; n += 1) {
      const kind = parseReply(words.slice(i, i + n).join(' ')).kind;
      if (kind === 'AFFIRM' || kind === 'CHALLENGE') return true;
    }
  }
  return false;
}

/** A summary must never itself parse as a reply, nor carry a reply phrase: quote it inside a review line. */
export function sanitizeSummary(summary: string): string {
  let s = String(summary ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) s = 'run the requested step';
  if (s.length > 280) s = `${s.slice(0, 279)}…`;
  if (parseReply(s).kind !== 'NOT_A_REPLY' || containsReplyPhrase(s)) {
    s = `${REVIEW_PREFIX} “${s.replace(/[“”"]/g, "'")}”.`;
  }
  return s;
}

function typedChallengeMatches(typed: string | undefined, challenge: string | null): boolean {
  if (!challenge) return false;
  const t = normalizeUtterance(String(typed ?? '')).replace(/^confirm\s+/, '');
  return t.length > 0 && t === normalizeUtterance(challenge);
}

/** Was this proposal's prompt put to the OWNER (an owner/operator asked for it in their own turn)? A local
 *  program's or external agent's proposal is spoken only back to that caller, so a spoken reply never
 *  resolves to it: only the on-screen Confirm click (operator_typed) can. */
function replyEligible(p: Pick<ActionProposal, 'requester'>): boolean {
  return canAuthorize(p.requester);
}

function publicProposal(p: StoredProposal): ActionProposal {
  const { verdict: _v, resolvedAt: _r, resolution: _s, money, ...rest } = p;
  if (!money) return rest;
  // A money proposal shows what it will pay and what to say; never who said what (that is on the ledger).
  const shown = { stage: money.stage, amountMinor: money.amountMinor, currency: money.currency, amountSpoken: money.amountSpoken, payee: money.payee, phrase: money.phrase, secondDeadline: money.secondDeadline };
  return { ...rest, money: shown } as ActionProposal;
}

function confirmStep(principal: Principal, at: string, via: 'reply' | 'click', utterance: string | null): MoneyConfirmStep {
  return {
    at, via, principalKind: principal.kind, principalReason: principal.reason, decisionId: principal.decisionId ?? null,
    transcriptSha256: principal.transcriptSha256 ?? (utterance ? transcriptSha256(utterance) : null), utterance,
  };
}

export class DefaultActionBroker implements ActionBroker {
  private readonly continuations = new Map<string, InternalContinuation>();
  private readonly running = new Map<string, Set<RunHandle>>();
  private readonly approvalSignals = new Map<string, AbortSignal>();
  /** The principal OBJECT that spent a decision (one per turn) → until when its follow-on AUTO calls pass.
   *  Keyed by identity, never by decisionId: a second principal minted from the same token (verified before
   *  the first spent it) is a different object and gets nothing. */
  private readonly sessionPrincipals = new WeakMap<Principal, number>();
  readonly arming: ArmingController;

  constructor(private readonly deps: BrokerDeps) {
    this.arming = new ArmingController({
      store: deps.store, audit: deps.audit, events: deps.events,
      nowIso: () => new Date(deps.now()).toISOString(),
      onDisarm: (tenantId, reason, principal) => this.onDisarm(tenantId, reason, principal),
      providers: deps.providers ?? listToolProviders,
    });
  }

  // ── helpers ──
  private iso(offsetMs = 0): string { return new Date(this.deps.now() + offsetMs).toISOString(); }
  private id(prefix: string): string { return this.deps.newId ? this.deps.newId(prefix) : `${prefix}_${randomBytes(12).toString('hex')}`; }
  private pick(max: number): number { return this.deps.randomIndex ? this.deps.randomIndex(max) : randomInt(max); }
  private expired(p: Pick<ActionProposal, 'expiresAt'>): boolean { return Date.parse(p.expiresAt) <= this.deps.now(); }

  private systemPrincipal(tenantId: string, reason: 'system' = 'system'): Principal {
    return { kind: 'none', tenantId, userId: 'system', enforced: true, decisionId: null, utteranceId: null, transcriptSha256: null, similarity: null, speechMs: null, capturedDuringNarration: false, reason, verifiedAt: this.iso() };
  }

  private chooseChallenge(avoid: string): string {
    const banned = new Set(normalizeUtterance(avoid).split(' ').filter(Boolean));
    const pool = CHALLENGE_WORDS.filter((w) => !banned.has(w));
    const first = pool[this.pick(pool.length)];
    const rest = pool.filter((w) => w !== first);
    const second = rest[this.pick(rest.length)];
    return `${first} ${second}`;
  }

  private mintApproval(input: { tenantId: string; userId: string; proposalId: string | null; toolId: string; argsHash: string; actionClass: string; verdict: EffectVerdict; reason: StoredApproval['reason']; money?: StoredApproval['money'] }): string {
    const approvalId = this.id('apv');
    this.deps.store.insertApproval({
      approvalId, tenantId: input.tenantId, userId: input.userId, proposalId: input.proposalId, toolId: input.toolId,
      argsHash: input.argsHash, actionClass: input.actionClass, verdict: input.verdict, reason: input.reason,
      status: 'MINTED', createdAt: this.iso(), expiresAt: this.iso(APPROVAL_TTL_MS), consumedAt: null,
      ...(input.money ? { money: input.money, pressClaimedAt: null } : {}),
    });
    return approvalId;
  }

  /** An owner decision authorizes one commit; the SAME turn's principal (the same object) may reuse it briefly
   *  for its follow-on AUTO calls. A typed/UI operator carries no decision. An owner_voice principal WITHOUT a
   *  decision id never passes. */
  private claimDirectDecision(principal: Principal): boolean {
    if (principal.kind !== 'owner_voice') return principal.kind === 'operator_typed';
    const decisionId = principal.decisionId;
    if (!decisionId) return false;
    const verifier = this.deps.verifier();
    if (!verifier) return false;
    const now = this.deps.now();
    const until = this.sessionPrincipals.get(principal);
    if (typeof until === 'number') return until > now;
    if (verifier.consumeDecision(decisionId)) { this.sessionPrincipals.set(principal, now + SESSION_DECISION_MS); return true; }
    return false;
  }

  /** The latest creation time a spoken reply from this principal can refer to: the attested utterance's
   *  capture time (or, failing that, when it was verified). Only owner voice carries one. */
  private replyCutoff(principal: Principal): number | null {
    if (principal.kind !== 'owner_voice') return null;
    const captured = principal.decisionId ? this.deps.verifier()?.decisionCapturedAt?.(principal.decisionId) ?? null : null;
    if (typeof captured === 'number' && Number.isFinite(captured)) return captured;
    const verified = Date.parse(principal.verifiedAt);
    return Number.isFinite(verified) ? verified : null;
  }

  /** Track a running unit of work so a disarm can abort it. */
  openRun(tenantId: string, parent?: AbortSignal): RunHandle {
    const controller = new AbortController();
    const onParent = () => controller.abort(parent?.reason ?? 'parent_aborted');
    if (parent) { if (parent.aborted) controller.abort(parent.reason); else parent.addEventListener('abort', onParent, { once: true }); }
    let set = this.running.get(tenantId);
    if (!set) { set = new Set(); this.running.set(tenantId, set); }
    const handle: RunHandle = {
      controller,
      close: () => {
        parent?.removeEventListener('abort', onParent);
        const current = this.running.get(tenantId);
        current?.delete(handle);
        if (current && current.size === 0) this.running.delete(tenantId);
      },
    };
    set.add(handle);
    return handle;
  }

  /** The abort signal of the continuation an approval was minted for (the ToolGate combines it). */
  signalForApproval(approvalId: string | null): AbortSignal | undefined {
    return approvalId ? this.approvalSignals.get(approvalId) : undefined;
  }

  approvalVerdict(approvalId: string | null): EffectVerdict | null {
    if (!approvalId) return null;
    try { return this.deps.store.getApproval(approvalId)?.verdict ?? null; } catch { return null; }
  }

  runningCount(tenantId?: string): number {
    if (tenantId) return this.running.get(tenantId)?.size ?? 0;
    let n = 0; for (const s of this.running.values()) n += s.size; return n;
  }

  private onDisarm(tenantId: string, reason: string, principal: Principal): number {
    let cancelled = 0;
    for (const p of this.deps.store.listByStatus(tenantId, 'PENDING')) {
      const done = this.deps.store.transition(tenantId, p.proposalId, 'CANCELLED', { from: ['PENDING'], reason: 'disarmed' });
      if (!done) continue;
      cancelled += 1;
      this.deps.audit.record({ tenantId, userId: principal.userId, event: 'cancelled', proposalId: p.proposalId, toolId: p.toolCall.toolId, argsHash: p.argsHash, tier: p.riskTier, origin: p.origin, principal, status: 'CANCELLED', reason: `disarmed:${reason}` });
      this.deps.events.publish({ type: 'proposal.resolved', tenantId, at: this.iso(), data: { proposalId: p.proposalId, status: 'CANCELLED', reason: 'disarmed' } });
    }
    this.deps.store.voidMintedApprovals(tenantId);
    for (const handle of [...(this.running.get(tenantId) ?? [])]) handle.controller.abort('disarmed');
    return cancelled;
  }

  // ── ActionBroker ──
  registerContinuation(origin: string, fn: ProposalContinuation): void {
    const key = String(origin ?? '').trim();
    if (!key) throw new Error('FAIL_CLOSED: a continuation needs an origin.');
    this.continuations.set(key, fn as InternalContinuation);
  }

  hasContinuation(origin: string): boolean { return this.continuations.has(origin); }

  isArmed(tenantId: string): boolean { return this.arming.isArmed(tenantId); }

  setArmed(input: { tenantId: string; armed: boolean; principal: Principal; reason: string }): { ok: boolean; spoken: string } {
    return this.arming.setArmed(input);
  }

  pending(tenantId: string, userId?: string): ActionProposal[] {
    this.sweepExpired(tenantId);
    return this.deps.store.listByStatus(tenantId, 'PENDING', userId === undefined ? {} : { userId }).map(publicProposal);
  }

  /** Mark every PENDING-but-past-TTL proposal EXPIRED (ledger + event). */
  sweepExpired(tenantId?: string): number {
    const tenants = tenantId ? [tenantId] : this.deps.store.pendingTenants();
    let n = 0;
    for (const t of tenants) {
      for (const p of this.deps.store.listByStatus(t, 'PENDING')) {
        if (this.expired(p) && this.expire(p)) n += 1;
      }
    }
    return n;
  }

  private expire(p: StoredProposal): boolean {
    const done = this.deps.store.transition(p.tenantId, p.proposalId, 'EXPIRED', { from: ['PENDING'], reason: 'ttl' });
    if (!done) return false;
    this.deps.audit.record({ tenantId: p.tenantId, userId: p.userId, event: 'expired', proposalId: p.proposalId, toolId: p.toolCall.toolId, argsHash: p.argsHash, tier: p.riskTier, origin: p.origin, status: 'EXPIRED', reason: 'ttl' });
    this.deps.events.publish({ type: 'proposal.resolved', tenantId: p.tenantId, at: this.iso(), data: { proposalId: p.proposalId, status: 'EXPIRED' } });
    return true;
  }

  async propose(input: ProposeInput): Promise<ProposeDecision> {
    const tenantId = String(input.tenantId ?? '').trim();
    const tier: RiskTier = input.verdict.tier;
    const requester = input.requester;
    const toolId = input.toolCall.toolId;
    const argsHash = argsHashOf(input.toolCall);
    const actionClass = input.verdict.actionClass || input.descriptor.actionClass || toolId;
    const base = { tenantId, userId: input.userId, toolId, argsHash, tier, origin: input.origin, principal: requester, preview: input.summary };
    const refuse = (reason: string, spoken: string): ProposeDecision => {
      this.deps.audit.record({ ...base, event: 'refused', status: 'REFUSED', reason });
      return { kind: 'REFUSED', reason, spoken };
    };

    if (!tenantId) return { kind: 'REFUSED', reason: 'tenant_required', spoken: 'I need to know whose device this is before I do anything.' };
    // A principal is minted for one tenant; it never proposes into another.
    if (requester.tenantId !== tenantId) return refuse('tenant_mismatch', SPOKEN.needsOwnerPropose);
    // (1) stood down
    if (tier !== 'READ' && !this.isArmed(tenantId)) return refuse('DISARMED', SPOKEN.disarmed);
    // (2) never performed (a money verdict while the money policy is off is the same final money step)
    if (tier === 'PROHIBITED') return refuse('PROHIBITED', SPOKEN.prohibited);
    const money = isMoneyVerdict(input.verdict);
    if (money && !moneyTierEnabled(this.deps.env())) return refuse('PROHIBITED', SPOKEN.prohibited);
    // (3) rate limit — a trip stands the tenant down
    const rate = this.deps.rateLimiter.take(tenantId, tier);
    if (!rate.ok) {
      this.deps.audit.record({ ...base, event: 'rate_limited', status: 'REFUSED', reason: `RATE_LIMITED:${rate.bucket}` });
      this.setArmed({ tenantId, armed: false, principal: this.systemPrincipal(tenantId), reason: `rate_limit:${rate.bucket}` });
      return { kind: 'REFUSED', reason: 'RATE_LIMITED', spoken: SPOKEN.rateLimited };
    }
    // (4) reads
    if (tier === 'READ') {
      if (input.descriptor.touchesPrivateData && !canAuthorize(requester)) {
        this.deps.audit.record({ ...base, event: 'needs_owner', status: 'NEEDS_OWNER', reason: 'private_read' });
        return { kind: 'NEEDS_OWNER', spoken: SPOKEN.needsOwnerPropose };
      }
      // A private read by the owner's VOICE spends that utterance's decision: one attested utterance authorizes
      // one turn (the same turn's principal object may make its follow-on reads), so a re-sent token cannot
      // mint repeated screen/OCR reads inside the freshness window.
      if (input.descriptor.touchesPrivateData && requester.kind === 'owner_voice' && !this.claimDirectDecision(requester)) {
        this.deps.audit.record({ ...base, event: 'needs_owner', status: 'NEEDS_OWNER', reason: 'replayed' });
        return { kind: 'NEEDS_OWNER', spoken: SPOKEN.needsOwnerPropose };
      }
      const approvalId = this.mintApproval({ tenantId, userId: input.userId, proposalId: null, toolId, argsHash, actionClass, verdict: input.verdict, reason: 'read' });
      this.deps.audit.record({ ...base, event: 'auto_approved', approvalId, status: 'AUTO_APPROVED', reason: 'read' });
      return { kind: 'AUTO_APPROVED', approvalId, reason: 'read' };
    }
    const localRequester = requester.kind === 'local_process' || requester.kind === 'external_agent';
    // (5m) money: the owner's own request only, with a determinable amount and payee.
    if (money) return this.proposeMoney(input as MoneyProposeInput, { tenantId, tier, toolId, argsHash, actionClass, base, refuse, localRequester });
    // (6) not an owner, not a local proposer → nothing to propose on its behalf
    if (!localRequester && !canAuthorize(requester)) {
      this.deps.audit.record({ ...base, event: 'needs_owner', status: 'NEEDS_OWNER', reason: requester.reason });
      return { kind: 'NEEDS_OWNER', spoken: SPOKEN.needsOwnerPropose };
    }
    // (7) FD-2: the attested owner's grammar-bound GREEN command IS the approval.
    if (!localRequester && tier === 'GREEN' && input.plannerSource === 'grammar' && input.untrustedInputsUsed !== true
      && this.deps.env()[ENV.directCommandApproval] !== '0') {
      if (!this.claimDirectDecision(requester)) {
        this.deps.audit.record({ ...base, event: 'needs_owner', status: 'NEEDS_OWNER', reason: 'replayed' });
        return { kind: 'NEEDS_OWNER', spoken: SPOKEN.needsOwnerPropose };
      }
      const approvalId = this.mintApproval({ tenantId, userId: input.userId, proposalId: null, toolId, argsHash, actionClass, verdict: input.verdict, reason: 'direct_command' });
      this.deps.audit.record({ ...base, event: 'auto_approved', approvalId, status: 'AUTO_APPROVED', reason: 'direct_command' });
      return { kind: 'AUTO_APPROVED', approvalId, reason: 'direct_command' };
    }

    // (8) PROPOSED (and (5): a local program's proposal carries the prefix).
    const sanitized = sanitizeSummary(input.summary);
    const summary = localRequester ? `${LOCAL_PROGRAM_PREFIX}${sanitized}` : sanitized;
    const ttl = Math.min(PROPOSAL_TTL_CAP_MS, tier === 'RED' ? PROPOSAL_TTL_MS.RED : tier === 'YELLOW' ? PROPOSAL_TTL_MS.YELLOW : PROPOSAL_TTL_MS.GREEN);
    const challenge = tier === 'RED' ? this.chooseChallenge(summary) : null;
    const conversationId = input.conversationId ? String(input.conversationId) : null;

    this.supersedeOlder(tenantId, conversationId, localRequester);

    const proposal: StoredProposal = {
      proposalId: this.id('prp'),
      tenantId, userId: input.userId, conversationId, origin: input.origin, runId: input.runId ?? null,
      toolCall: { ...input.toolCall }, argsHash, riskTier: tier, actionClass, summary, evidence: input.evidence,
      challenge, requester, plannerSource: input.plannerSource, untrustedInputsUsed: input.untrustedInputsUsed === true,
      createdAt: this.iso(), expiresAt: this.iso(ttl), status: 'PENDING', verdict: input.verdict,
    };
    this.deps.store.insertProposal(proposal);
    this.deps.audit.record({ ...base, event: 'proposed', proposalId: proposal.proposalId, status: 'PENDING', reason: localRequester ? 'local_program' : input.plannerSource, preview: summary });
    const pub = publicProposal(proposal);
    this.deps.events.publish({ type: 'proposal.created', tenantId, at: this.iso(), data: { proposal: pub } });
    const spoken = `${summary}${tier === 'RED' && challenge ? SPOKEN.redSuffix(challenge) : SPOKEN.confirmSuffix}`;
    return { kind: 'PROPOSED', proposal: pub, spoken };
  }

  /** One PENDING per conversation: a newer proposal SUPERSEDES the older ones. */
  private supersedeOlder(tenantId: string, conversationId: string | null, localRequester: boolean): void {
    if (!conversationId) return;
    for (const older of this.deps.store.listByStatus(tenantId, 'PENDING', { conversationId })) {
      // A local program's proposal never displaces one the owner asked for (it could otherwise capture the
      // owner's next "yes"); it only replaces an older proposal of its own kind.
      if (localRequester && replyEligible(older)) continue;
      if (!this.deps.store.transition(tenantId, older.proposalId, 'SUPERSEDED', { from: ['PENDING'], reason: 'newer_proposal' })) continue;
      this.deps.audit.record({ tenantId, userId: older.userId, event: 'superseded', proposalId: older.proposalId, toolId: older.toolCall.toolId, argsHash: older.argsHash, tier: older.riskTier, origin: older.origin, status: 'SUPERSEDED', reason: 'newer_proposal' });
      this.deps.events.publish({ type: 'proposal.resolved', tenantId, at: this.iso(), data: { proposalId: older.proposalId, status: 'SUPERSEDED' } });
    }
  }

  /** A money-tier proposal: never for a local program or a stranger, never without a determinable amount and
   *  payee, no RED word challenge (the second spoken confirmation replaces it), TTL 60 s for the first yes. */
  private proposeMoney(input: MoneyProposeInput, c: {
    tenantId: string; tier: RiskTier; toolId: string; argsHash: string; actionClass: string; localRequester: boolean;
    base: { tenantId: string; userId: string; toolId: string; argsHash: string; tier: RiskTier; origin: string; principal: Principal; preview: string };
    refuse: (reason: string, spoken: string) => ProposeDecision;
  }): ProposeDecision {
    const { tenantId, base } = c;
    const requester = input.requester;
    if (c.localRequester) return c.refuse('money_local_program', MONEY_SPOKEN.localProgram);
    if (!canAuthorize(requester)) {
      this.deps.audit.record({ ...base, event: 'needs_owner', status: 'NEEDS_OWNER', reason: requester.reason });
      return { kind: 'NEEDS_OWNER', spoken: SPOKEN.needsOwnerPropose };
    }
    const derived = deriveMoneyFacts({ call: input.toolCall, evidence: input.evidence ?? null, hint: input.moneyFacts ?? null, labels: input.moneyLabels ?? null });
    if (!derived.ok) return c.refuse(`money_facts:${derived.reason}`, MONEY_SPOKEN.factsMissing);
    const facts = derived.facts;
    const conversationId = input.conversationId ? String(input.conversationId) : null;
    this.supersedeOlder(tenantId, conversationId, false);
    const summary = sanitizeSummary(input.summary);
    const proposal: StoredProposal = {
      proposalId: this.id('prp'),
      tenantId, userId: input.userId, conversationId, origin: input.origin, runId: input.runId ?? null,
      toolCall: { ...input.toolCall }, argsHash: c.argsHash, riskTier: c.tier, actionClass: c.actionClass, summary, evidence: input.evidence,
      challenge: null, requester, plannerSource: input.plannerSource, untrustedInputsUsed: input.untrustedInputsUsed === true,
      createdAt: this.iso(), expiresAt: this.iso(Math.min(PROPOSAL_TTL_CAP_MS, MONEY_PROPOSAL_TTL_MS)), status: 'PENDING', verdict: input.verdict,
      money: moneyStateFromFacts(facts, c.argsHash),
    };
    this.deps.store.insertProposal(proposal);
    this.deps.audit.record({ ...base, event: 'proposed', proposalId: proposal.proposalId, status: 'PENDING', reason: 'money', preview: summary, money: moneyAuditDetail(proposal.money!) });
    const pub = publicProposal(proposal);
    this.deps.events.publish({ type: 'proposal.created', tenantId, at: this.iso(), data: { proposal: pub } });
    return { kind: 'PROPOSED', proposal: pub, spoken: `${summary}${MONEY_SPOKEN.proposed(facts)}` };
  }

  /** C3 targeting, restricted to proposals whose prompt the owner could have heard: requested by an
   *  owner/operator (never a local program or external agent) and created no later than the reply itself. */
  private pickTarget(tenantId: string, userId: string, conversationId: string | null, principal: Principal):
    | { kind: 'none' } | { kind: 'ambiguous'; count: number } | { kind: 'expired'; proposal: StoredProposal } | { kind: 'target'; proposal: StoredProposal } {
    const cutoff = this.replyCutoff(principal);
    const eligible = (p: StoredProposal) => replyEligible(p) && (cutoff === null || Date.parse(p.createdAt) <= cutoff);
    if (conversationId) {
      const inConversation = this.deps.store.listByStatus(tenantId, 'PENDING', { conversationId }).filter(eligible);
      if (inConversation.length > 0) {
        const newest = inConversation[0];
        if (this.expired(newest)) { this.expire(newest); return { kind: 'expired', proposal: newest }; }
        return { kind: 'target', proposal: newest };
      }
    }
    const all = this.deps.store.listByStatus(tenantId, 'PENDING', { userId }).filter(eligible);
    const live: StoredProposal[] = [];
    const dead: StoredProposal[] = [];
    for (const p of all) (this.expired(p) ? dead : live).push(p);
    for (const p of dead) this.expire(p);
    if (live.length > 1) return { kind: 'ambiguous', count: live.length };
    if (live.length === 1) return { kind: 'target', proposal: live[0] };
    if (dead.length > 0) return { kind: 'expired', proposal: dead[0] };
    return { kind: 'none' };
  }

  async resolveReply(input: { tenantId: string; userId: string; conversationId: string | null; utterance: string; principal: Principal }): Promise<ReplyResult> {
    const reply = parseReply(input.utterance);
    // A money second confirmation ("confirm payment of 42 dollars to Acme") is not reply-shaped; under the money
    // policy it is still offered to a money proposal (and to nothing else).
    const moneyShaped = reply.kind === 'NOT_A_REPLY' && moneyTierEnabled(this.deps.env()) && looksLikeMoneyConfirmation(input.utterance);
    if (reply.kind === 'NOT_A_REPLY' && !moneyShaped) return { outcome: 'NOT_A_REPLY', spoken: '' };
    const target = this.pickTarget(input.tenantId, input.userId, input.conversationId ?? null, input.principal);
    // A money confirmation never resolves a non-money proposal (nothing pending, expired or ambiguous answer as usual).
    if (moneyShaped && target.kind === 'target' && !target.proposal.money) return { outcome: 'NOT_A_REPLY', spoken: '' };
    if (target.kind === 'none') return { outcome: 'NO_PENDING', spoken: SPOKEN.noPending };
    if (target.kind === 'ambiguous') {
      this.deps.audit.record({ tenantId: input.tenantId, userId: input.userId, event: 'reply_ambiguous', principal: input.principal, status: 'AMBIGUOUS', reason: `${target.count}_pending` });
      return { outcome: 'AMBIGUOUS', spoken: SPOKEN.ambiguous };
    }
    if (target.kind === 'expired') return { outcome: 'EXPIRED', proposal: publicProposal(target.proposal), spoken: SPOKEN.expired };
    const p = target.proposal;
    if (reply.kind === 'NEGATE') {
      const ok = await this.cancel({ tenantId: input.tenantId, proposalId: p.proposalId, principal: input.principal, reason: 'spoken_negation' });
      return ok ? { outcome: 'CANCELLED', proposal: publicProposal({ ...p, status: 'CANCELLED' }), spoken: SPOKEN.cancelled } : { outcome: 'NO_PENDING', spoken: SPOKEN.noPending };
    }
    return this.commit(p, input.principal, { kind: 'reply', reply, utterance: input.utterance });
  }

  async confirmById(input: { tenantId: string; proposalId: string; principal: Principal; typedChallenge?: string }): Promise<ReplyResult> {
    const p = this.deps.store.getProposal(input.tenantId, String(input.proposalId ?? ''));
    if (!p) return { outcome: 'NO_PENDING', spoken: SPOKEN.noPending };
    if (p.status === 'EXPIRED') return { outcome: 'EXPIRED', proposal: publicProposal(p), spoken: SPOKEN.expired };
    if (p.status !== 'PENDING') return { outcome: 'NO_PENDING', proposal: publicProposal(p), spoken: SPOKEN.noPending };
    return this.commit(p, input.principal, { kind: 'click', typedChallenge: input.typedChallenge });
  }

  private async commit(p: StoredProposal, principal: Principal, mode: CommitMode): Promise<ReplyResult> {
    if (p.money) return this.commitMoney(p, p.money, principal, mode);
    const tenantId = p.tenantId;
    const base = { tenantId, userId: principal.userId || p.userId, proposalId: p.proposalId, toolId: p.toolCall.toolId, argsHash: p.argsHash, tier: p.riskTier, origin: p.origin, principal };
    if (this.expired(p)) { this.expire(p); return { outcome: 'EXPIRED', proposal: publicProposal(p), spoken: SPOKEN.expired }; }
    if (!this.isArmed(tenantId)) return { outcome: 'DISARMED', proposal: publicProposal(p), spoken: SPOKEN.disarmed };

    const sameTenant = principal.tenantId === tenantId;
    // A spoken/typed reply may only commit a proposal whose prompt the owner heard (defence in depth: pickTarget
    // already never selects one); a local program's proposal needs the on-screen click.
    const authorized = sameTenant && (mode.kind === 'click' ? principal.kind === 'operator_typed' && canAuthorize(principal) : canAuthorize(principal) && replyEligible(p));
    if (!authorized) {
      this.deps.audit.record({ ...base, event: 'confirm_refused', status: 'NEEDS_OWNER', reason: sameTenant ? principal.reason : 'tenant_mismatch' });
      return { outcome: 'NEEDS_OWNER', proposal: publicProposal(p), spoken: mode.kind === 'click' ? SPOKEN.needsOperatorClick : SPOKEN.needsOwnerReply };
    }
    if (p.riskTier === 'RED') {
      const ok = mode.kind === 'reply' ? matchesChallenge(mode.reply, p.challenge ?? '') : typedChallengeMatches(mode.typedChallenge, p.challenge);
      if (!ok) return { outcome: 'NEEDS_CHALLENGE', proposal: publicProposal(p), spoken: `This is high-risk. To confirm, say "confirm ${p.challenge}", or say "cancel".` };
    }
    // An owner voice decision commits exactly once.
    if (principal.kind === 'owner_voice') {
      const verifier = this.deps.verifier();
      if (!principal.decisionId || !verifier || !verifier.consumeDecision(principal.decisionId)) {
        this.deps.audit.record({ ...base, event: 'confirm_refused', status: 'NEEDS_OWNER', reason: 'replayed' });
        return { outcome: 'NEEDS_OWNER', proposal: publicProposal(p), spoken: SPOKEN.needsOwnerReply };
      }
      // The confirming turn's own principal may carry its continuation's follow-on calls.
      this.sessionPrincipals.set(principal, this.deps.now() + SESSION_DECISION_MS);
    }
    // Still PENDING? (A cancel or disarm could have landed between the reads above and here.)
    const fresh = this.deps.store.getProposal(tenantId, p.proposalId);
    if (!fresh || fresh.status !== 'PENDING') return { outcome: 'NO_PENDING', spoken: SPOKEN.noPending };

    // 1. The 'confirmed' row goes on the ledger FIRST. No audit → nothing runs.
    if (!this.deps.audit.record({ ...base, event: 'confirmed', status: 'CONFIRMED', reason: mode.kind === 'click' ? 'ui_confirm' : `spoken_${mode.reply.kind.toLowerCase()}`, preview: p.summary })) {
      return { outcome: 'AUDIT_UNAVAILABLE', proposal: publicProposal(p), spoken: SPOKEN.auditUnavailable };
    }
    const confirmed = this.deps.store.transition(tenantId, p.proposalId, 'CONFIRMED', { from: ['PENDING'], reason: mode.kind === 'click' ? 'ui_confirm' : 'spoken' });
    if (!confirmed) return { outcome: 'NO_PENDING', spoken: SPOKEN.noPending };
    // 2. A single-use approval bound to exactly this call.
    const approvalId = this.mintApproval({ tenantId, userId: principal.userId || p.userId, proposalId: p.proposalId, toolId: p.toolCall.toolId, argsHash: p.argsHash, actionClass: p.actionClass, verdict: p.verdict, reason: 'confirmed' });
    this.deps.events.publish({ type: 'proposal.resolved', tenantId, at: this.iso(), data: { proposalId: p.proposalId, status: 'CONFIRMED', approvalId } });
    return this.runConfirmed(p, confirmed, approvalId, principal, base);
  }

  /** Steps 3-4 of a commit: run the origin's continuation exactly once (abortable by disarm, bounded at 120 s)
   *  and record its real outcome. */
  private async runConfirmed(p: StoredProposal, confirmed: StoredProposal, approvalId: string, principal: Principal,
    base: { tenantId: string; userId: string; proposalId: string; toolId: string; argsHash: string; tier: RiskTier; origin: string; principal: Principal }): Promise<ReplyResult> {
    const tenantId = p.tenantId;
    // 3. Run the continuation exactly once, abortable by disarm and bounded at 120 s.
    const fn = this.continuations.get(p.origin);
    const outcomeOf = (r: ContinuationResult): 'EXECUTED' | 'FAILED' => (r.status === 'EXECUTED' || r.status === 'AWAITING_CONFIRMATION' ? 'EXECUTED' : 'FAILED');
    let result: ContinuationResult;
    if (!fn) {
      result = { spoken: SPOKEN.noContinuation, status: 'FAILED', verified: false };
    } else {
      const run = this.openRun(tenantId);
      this.approvalSignals.set(approvalId, run.controller.signal);
      const timer = setTimeout(() => run.controller.abort('timeout'), CONTINUATION_TIMEOUT_MS);
      (timer as { unref?: () => void }).unref?.();
      const cleanup = () => { clearTimeout(timer); run.close(); this.approvalSignals.delete(approvalId); };
      // The continuation's own settled result (a throw is an honest failure). It is never discarded: even
      // after an abort, whatever it finally reports is what gets recorded.
      const settled: Promise<ContinuationResult> = Promise.resolve()
        .then(() => fn(publicProposal(confirmed), approvalId, principal, { signal: run.controller.signal }))
        .then((r) => r, (error: unknown) => ({ spoken: `That didn't work: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300), status: 'FAILED' as const, verified: false }));
      const abortedSignal = new Promise<void>((resolve) => {
        if (run.controller.signal.aborted) resolve(); else run.controller.signal.addEventListener('abort', () => resolve(), { once: true });
      });
      const first = await Promise.race([settled.then((r) => ({ done: true as const, r })), abortedSignal.then(() => ({ done: false as const }))]);
      let late = false;
      if (first.done) {
        result = first.r;
      } else {
        // Aborted (disarm or the 120 s bound). No further gate.execute may pass on this approval; then give the
        // continuation a short grace to honour the signal. An engine step already in flight may not be
        // interruptible, so the broker never claims it stopped: it says so, and records the REAL outcome later.
        const abortReason = run.controller.signal.reason === 'timeout' ? 'timeout' : 'disarmed';
        const approvalNow = this.deps.store.getApproval(approvalId);
        if (approvalNow?.status === 'MINTED') this.deps.store.settleApproval(approvalId, 'VOID');
        const grace = Math.max(0, this.deps.abortGraceMs ?? ABORT_GRACE_MS);
        let graceTimer: ReturnType<typeof setTimeout> | undefined;
        const graced = await Promise.race([
          settled.then((r) => ({ done: true as const, r })),
          new Promise<{ done: false }>((resolve) => { graceTimer = setTimeout(() => resolve({ done: false }), grace); }),
        ]);
        if (graceTimer) clearTimeout(graceTimer);
        if (graced.done) {
          result = graced.r;
        } else {
          late = true;
          this.deps.audit.record({ ...base, approvalId, event: 'stop_requested', status: 'CONFIRMED', reason: `${abortReason}:still_running`, preview: p.summary });
          result = {
            spoken: abortReason === 'timeout' ? SPOKEN.timedOutStillRunning : SPOKEN.stopRequestedStillRunning,
            status: 'FAILED', verified: false,
            data: { outcome: 'unknown_still_running', stopRequested: abortReason },
          };
          // Record whatever the step finally does; until then the proposal honestly stays CONFIRMED (running).
          void settled.then(async (r) => {
            cleanup();
            await this.markOutcome({ tenantId, proposalId: p.proposalId, approvalId, actionClass: p.actionClass, status: outcomeOf(r), verified: r.verified === true, detail: `After the stop request (${abortReason}): ${r.spoken}` });
          }).catch(() => undefined);
        }
      }
      if (!late) cleanup();
      if (late) {
        const current = this.deps.store.getProposal(tenantId, p.proposalId) ?? confirmed;
        return { outcome: 'CONFIRMED', proposal: publicProposal(current), spoken: result.spoken, continuation: result };
      }
    }
    // 4. Record the outcome.
    await this.markOutcome({ tenantId, proposalId: p.proposalId, approvalId, actionClass: p.actionClass, status: outcomeOf(result), verified: result.verified === true, detail: result.spoken });
    const final = this.deps.store.getProposal(tenantId, p.proposalId) ?? confirmed;
    return { outcome: 'CONFIRMED', proposal: publicProposal(final), spoken: result.spoken, continuation: result };
  }

  /** The money flow (see the header). Stage AWAITING_YES takes the owner's yes; stage AWAITING_SECOND takes
   *  only an owner_voice utterance that repeats the amount and payee exactly, within 60 s of the yes. */
  private async commitMoney(p: StoredProposal, m: MoneyProposalState, principal: Principal, mode: CommitMode): Promise<ReplyResult> {
    const tenantId = p.tenantId;
    const base = { tenantId, userId: principal.userId || p.userId, proposalId: p.proposalId, toolId: p.toolCall.toolId, argsHash: p.argsHash, tier: p.riskTier, origin: p.origin, principal };
    const utterance = mode.kind === 'reply' ? String(mode.utterance ?? '') : '';
    const cancelWith = (reason: string, spoken: string, second: MoneyConfirmStep | null): ReplyResult => {
      const done = this.deps.store.transition(tenantId, p.proposalId, 'CANCELLED', { from: ['PENDING'], reason });
      if (!done) return { outcome: 'NO_PENDING', spoken: SPOKEN.noPending };
      this.deps.audit.record({ ...base, event: 'money_refused', status: 'CANCELLED', reason, preview: p.summary, money: moneyAuditDetail(m, { second, outcome: reason }) });
      this.deps.events.publish({ type: 'proposal.resolved', tenantId, at: this.iso(), data: { proposalId: p.proposalId, status: 'CANCELLED', reason } });
      return { outcome: 'CANCELLED', proposal: publicProposal(done), spoken };
    };
    if (this.expired(p)) { this.expire(p); return { outcome: 'EXPIRED', proposal: publicProposal(p), spoken: SPOKEN.expired }; }
    if (!this.isArmed(tenantId)) return { outcome: 'DISARMED', proposal: publicProposal(p), spoken: SPOKEN.disarmed };
    // The policy can be switched off while a payment waits: then it is the PROHIBITED final step again.
    if (!moneyTierEnabled(this.deps.env())) return cancelWith('money_policy_off', MONEY_SPOKEN.policyOff, null);

    const sameTenant = principal.tenantId === tenantId;
    const authorized = sameTenant && (mode.kind === 'click' ? principal.kind === 'operator_typed' && canAuthorize(principal) : canAuthorize(principal) && replyEligible(p));
    if (!authorized) {
      this.deps.audit.record({ ...base, event: 'confirm_refused', status: 'NEEDS_OWNER', reason: sameTenant ? principal.reason : 'tenant_mismatch' });
      return { outcome: 'NEEDS_OWNER', proposal: publicProposal(p), spoken: mode.kind === 'click' ? SPOKEN.needsOperatorClick : SPOKEN.needsOwnerReply };
    }

    // ── Step 1: the owner's yes. ──
    if (m.stage === 'AWAITING_YES') {
      if (!(mode.kind === 'click' || mode.reply.kind === 'AFFIRM')) return { outcome: 'NEEDS_CHALLENGE', proposal: publicProposal(p), spoken: MONEY_SPOKEN.awaitingYes };
      if (principal.kind === 'owner_voice') {
        const verifier = this.deps.verifier();
        if (!principal.decisionId || !verifier || !verifier.consumeDecision(principal.decisionId)) {
          this.deps.audit.record({ ...base, event: 'confirm_refused', status: 'NEEDS_OWNER', reason: 'replayed' });
          return { outcome: 'NEEDS_OWNER', proposal: publicProposal(p), spoken: SPOKEN.needsOwnerReply };
        }
      }
      const deadline = this.iso(MONEY_SECOND_CONFIRM_TTL_MS);
      const next: MoneyProposalState = { ...m, stage: 'AWAITING_SECOND', first: confirmStep(principal, this.iso(), mode.kind, mode.kind === 'reply' ? utterance : null), secondDeadline: deadline };
      if (!this.deps.audit.record({ ...base, event: 'money_first_yes', status: 'AWAITING_SECOND', reason: mode.kind === 'click' ? 'ui_confirm' : 'spoken_affirm', preview: p.summary, money: moneyAuditDetail(next) })) {
        return { outcome: 'AUDIT_UNAVAILABLE', proposal: publicProposal(p), spoken: SPOKEN.auditUnavailable };
      }
      const updated = this.deps.store.updatePendingMoney(tenantId, p.proposalId, 'AWAITING_YES', next, deadline);
      if (!updated) return { outcome: 'NO_PENDING', spoken: SPOKEN.noPending };
      this.deps.events.publish({ type: 'run.updated', tenantId, at: this.iso(), data: { proposalId: p.proposalId, status: 'PENDING', stage: 'AWAITING_SECOND', secondDeadline: deadline } });
      return { outcome: 'NEEDS_CHALLENGE', proposal: publicProposal(updated), spoken: MONEY_SPOKEN.secondPrompt(m.phrase) };
    }

    // ── Step 2: the second, exact confirmation: the owner's WORD, never a click. His voice (owner_voice), or
    // typed by the owner's console (operator_typed) — Sol Ghost sends speech heard while awake that way.
    if (mode.kind === 'click' || !(principal.kind === 'owner_voice' || principal.kind === 'operator_typed')) {
      this.deps.audit.record({ ...base, event: 'confirm_refused', status: 'NEEDS_CHALLENGE', reason: 'money_second_must_be_spoken' });
      return { outcome: mode.kind === 'click' ? 'NEEDS_CHALLENGE' : 'NEEDS_OWNER', proposal: publicProposal(p), spoken: MONEY_SPOKEN.secondMustBeSpoken(m.phrase) };
    }
    if (!m.secondDeadline || Date.parse(m.secondDeadline) <= this.deps.now()) { this.expire(p); return { outcome: 'EXPIRED', proposal: publicProposal(p), spoken: SPOKEN.expired }; }
    const match = matchMoneyConfirmation(utterance, m);
    if (match.kind === 'NOT_A_CONFIRMATION') return { outcome: 'NEEDS_CHALLENGE', proposal: publicProposal(p), spoken: MONEY_SPOKEN.secondPrompt(m.phrase) };
    const second = confirmStep(principal, this.iso(), 'reply', utterance);
    if (match.kind === 'NEGATE') return cancelWith('spoken_negation', SPOKEN.cancelled, second);
    if (match.kind === 'MISMATCH') return cancelWith(`money_mismatch:${match.why}`, MONEY_SPOKEN.mismatch, second);
    // Bound to the call the owner heard: the args hash at propose time, recomputed now.
    if (argsHashOf(p.toolCall) !== p.argsHash || m.boundArgsHash !== p.argsHash) return cancelWith('money_args_drift', MONEY_SPOKEN.argsDrift, second);
    // An owner-voice utterance's own decision commits exactly once. A typed word has no decision; it commits
    // once through the CONFIRMED transition below, which only a still-PENDING payment can take.
    if (principal.kind === 'owner_voice') {
      const verifier = this.deps.verifier();
      if (!principal.decisionId || !verifier || !verifier.consumeDecision(principal.decisionId)) {
        this.deps.audit.record({ ...base, event: 'confirm_refused', status: 'NEEDS_OWNER', reason: 'replayed' });
        return { outcome: 'NEEDS_OWNER', proposal: publicProposal(p), spoken: SPOKEN.needsOwnerReply };
      }
    }
    this.sessionPrincipals.set(principal, this.deps.now() + SESSION_DECISION_MS);
    const fresh = this.deps.store.getProposal(tenantId, p.proposalId);
    if (!fresh || fresh.status !== 'PENDING' || fresh.money?.stage !== 'AWAITING_SECOND') return { outcome: 'NO_PENDING', spoken: SPOKEN.noPending };

    // 1. The 'confirmed' row (both utterances, amount, payee, principals, times) goes on the ledger FIRST.
    if (!this.deps.audit.record({ ...base, event: 'confirmed', status: 'CONFIRMED', reason: 'money_second_confirm', preview: p.summary, money: moneyAuditDetail(fresh.money, { second, outcome: 'confirmed' }) })) {
      return { outcome: 'AUDIT_UNAVAILABLE', proposal: publicProposal(p), spoken: SPOKEN.auditUnavailable };
    }
    const confirmed = this.deps.store.transition(tenantId, p.proposalId, 'CONFIRMED', { from: ['PENDING'], reason: 'money_second_confirm' });
    if (!confirmed) return { outcome: 'NO_PENDING', spoken: SPOKEN.noPending };
    // 2. A single-use approval bound to exactly this call, marked as the money approval.
    const approvalId = this.mintApproval({
      tenantId, userId: principal.userId || p.userId, proposalId: p.proposalId, toolId: p.toolCall.toolId, argsHash: p.argsHash,
      actionClass: p.actionClass, verdict: p.verdict, reason: 'money_confirmed', money: { amountMinor: m.amountMinor, currency: m.currency, payee: m.payee },
    });
    this.deps.events.publish({ type: 'proposal.resolved', tenantId, at: this.iso(), data: { proposalId: p.proposalId, status: 'CONFIRMED', approvalId } });
    return this.runConfirmed(p, confirmed, approvalId, principal, base);
  }

  /** An actuator about to press a money control (ghost-os 'pay' step) claims the ONE press a money approval
   *  allows: the approval must be a money approval, already CONSUMED by its gate/continuation, at most 60 s old,
   *  unclaimed, and the money policy must still be on. True exactly once. */
  claimMoneyPress(input: { tenantId: string; approvalId: string }): { ok: boolean; reason: string } {
    if (!moneyTierEnabled(this.deps.env())) return { ok: false, reason: 'money_policy_off' };
    const approvalId = String(input.approvalId ?? '').trim();
    let a: StoredApproval | null = null;
    try { a = approvalId ? this.deps.store.getApproval(approvalId) : null; } catch { return { ok: false, reason: 'approval_store_unavailable' }; }
    if (!a || a.tenantId !== input.tenantId) return { ok: false, reason: 'approval_unknown' };
    if (a.reason !== 'money_confirmed') return { ok: false, reason: 'not_a_money_approval' };
    if (a.status !== 'CONSUMED') return { ok: false, reason: a.status === 'VOID' ? 'approval_void' : 'approval_not_consumed' };
    if (this.deps.now() - Date.parse(a.createdAt) > MONEY_SECOND_CONFIRM_TTL_MS) return { ok: false, reason: 'money_approval_stale' };
    if (!this.isArmed(input.tenantId)) return { ok: false, reason: 'disarmed' };
    if (!this.deps.store.claimMoneyPress(approvalId, this.iso())) return { ok: false, reason: 'money_press_already_claimed' };
    this.deps.audit.record({ tenantId: a.tenantId, userId: a.userId, event: 'money_press_claimed', proposalId: a.proposalId, approvalId, toolId: a.toolId, argsHash: a.argsHash, tier: a.verdict?.tier ?? null, status: 'CLAIMED', reason: 'money_confirmed' });
    return { ok: true, reason: 'claimed' };
  }

  async cancel(input: { tenantId: string; proposalId: string; principal: Principal; reason?: string }): Promise<boolean> {
    const p = this.deps.store.getProposal(input.tenantId, String(input.proposalId ?? ''));
    if (!p || p.status !== 'PENDING') return false;
    const done = this.deps.store.transition(input.tenantId, p.proposalId, 'CANCELLED', { from: ['PENDING'], reason: input.reason ?? 'cancelled' });
    if (!done) return false;
    this.deps.audit.record({ tenantId: input.tenantId, userId: input.principal.userId || p.userId, event: 'cancelled', proposalId: p.proposalId, toolId: p.toolCall.toolId, argsHash: p.argsHash, tier: p.riskTier, origin: p.origin, principal: input.principal, status: 'CANCELLED', reason: input.reason ?? 'cancelled' });
    this.deps.events.publish({ type: 'proposal.resolved', tenantId: input.tenantId, at: this.iso(), data: { proposalId: p.proposalId, status: 'CANCELLED' } });
    return true;
  }

  /** `requireMoney`: the caller (the ToolGate) recomputed a money verdict for this call. A money call — by that
   *  flag or by the verdict the approval was minted for — passes only on a 'money_confirmed' approval. */
  consumeApproval(input: { tenantId: string; approvalId: string; toolId: string; argsHash: string; requireMoney?: boolean }): { ok: boolean; reason: string } {
    const approvalId = String(input.approvalId ?? '').trim();
    if (!approvalId) return { ok: false, reason: 'approval_missing' };
    let a: StoredApproval | null = null;
    try { a = this.deps.store.getApproval(approvalId); } catch { return { ok: false, reason: 'approval_store_unavailable' }; }
    if (!a || a.tenantId !== input.tenantId) return { ok: false, reason: 'approval_unknown' };
    if (a.status === 'CONSUMED') return { ok: false, reason: 'approval_consumed' };
    if (a.status === 'VOID') return { ok: false, reason: 'approval_void' };
    if (Date.parse(a.expiresAt) <= this.deps.now()) { this.deps.store.settleApproval(approvalId, 'VOID'); return { ok: false, reason: 'approval_expired' }; }
    if (a.toolId !== input.toolId || a.argsHash !== input.argsHash) return { ok: false, reason: 'approval_mismatch' };
    if ((input.requireMoney === true || isMoneyVerdict(a.verdict)) && a.reason !== 'money_confirmed') return { ok: false, reason: 'money_second_confirmation_required' };
    if (a.reason === 'money_confirmed' && !moneyTierEnabled(this.deps.env())) return { ok: false, reason: 'money_policy_off' };
    if (!this.isArmed(input.tenantId)) return { ok: false, reason: 'disarmed' };
    if (!this.deps.store.settleApproval(approvalId, 'CONSUMED')) return { ok: false, reason: 'approval_consumed' };
    return { ok: true, reason: 'consumed' };
  }

  async markOutcome(input: { tenantId: string; proposalId: string | null; approvalId: string; actionClass: string; status: 'EXECUTED' | 'FAILED'; verified: boolean; detail: string }): Promise<void> {
    const approval = input.approvalId ? this.deps.store.getApproval(input.approvalId) : null;
    if (approval?.status === 'MINTED') this.deps.store.settleApproval(input.approvalId, 'VOID'); // an unused approval never outlives its run
    let proposal: StoredProposal | null = null;
    if (input.proposalId) {
      proposal = this.deps.store.transition(input.tenantId, input.proposalId, input.status, { from: ['CONFIRMED'], verified: input.verified, detail: String(input.detail ?? '').slice(0, 300), reason: input.status === 'EXECUTED' ? 'executed' : 'failed' })
        ?? this.deps.store.getProposal(input.tenantId, input.proposalId);
    }
    const verdict = proposal?.verdict ?? approval?.verdict ?? null;
    if (verdict) {
      this.deps.autonomy.recordOutcome({ tenantId: input.tenantId, actionClass: input.actionClass || verdict.actionClass, verdict, status: input.status, verified: input.verified === true, summary: input.detail });
    }
    this.deps.audit.record({
      tenantId: input.tenantId, userId: proposal?.userId ?? approval?.userId ?? 'system', event: input.status === 'EXECUTED' ? 'executed' : 'failed',
      proposalId: input.proposalId, approvalId: input.approvalId, toolId: proposal?.toolCall.toolId ?? approval?.toolId ?? null,
      argsHash: proposal?.argsHash ?? approval?.argsHash ?? null, tier: proposal?.riskTier ?? verdict?.tier ?? null, origin: proposal?.origin ?? null,
      status: input.status, reason: input.verified ? 'verified' : 'unverified', verified: input.verified === true, preview: input.detail,
    });
    if (input.proposalId) {
      this.deps.events.publish({ type: 'proposal.resolved', tenantId: input.tenantId, at: this.iso(), data: { proposalId: input.proposalId, status: input.status, verified: input.verified === true } });
    } else {
      this.deps.events.publish({ type: 'run.updated', tenantId: input.tenantId, at: this.iso(), data: { approvalId: input.approvalId, status: input.status, verified: input.verified === true } });
    }
  }
}

export function createActionBroker(deps: BrokerDeps): DefaultActionBroker {
  return new DefaultActionBroker(deps);
}
