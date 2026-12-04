// Files into Google Drive by voice — the conversation (turn interceptor step (i-c)).
//
// The operator (2026-10-08): Kingmaker should DO it, and when the request leaves something open it should ASK — which
// files, which account, which folder, whether to make a new one and what to call it — before proposing.
//
// A turn, end to end (every tool call goes propose → owner's word → execute through the broker and the ToolGate):
//   1. "put the backup files on my desktop into my google drive" → drive.files_find (READ, private: the owner's words
//      only) → a QUESTION ("Which folder in your Drive, or should I make a new one — and what should I call it?"),
//      remembered for this owner (one open question, 10-minute TTL); or what is missing ("Solomon's Google Drive
//      connector isn't signed in …"); or a read-back PROPOSAL of drive.upload (YELLOW): "Upload <file> (70.8 MB) from
//      your Desktop to the Google Drive of <account>, into a new folder called Ronin Programs, through Solomon's Google
//      Drive connector? Say "yes, go ahead" to confirm, or "cancel"."
//   2. The answer ("make a new one called Ronin Programs", "the zip", "the ronininc one", "yes, create it") is merged
//      into the request it answers and planned again. "No, put it in Backups" while a read-back is pending replaces it.
//   3. "Yes, go ahead" → the broker's reply path (interceptor step (ii)) → the 'files-into-drive' continuation →
//      ToolGate → drive.upload, once. "Cancel" → nothing is uploaded.
// The question is keyed to the owner (tenant + user), not the conversation id: Kingmaker's first turn has none yet and
// the id it gets back arrives with the next turn. Any turn that is not an answer drops the question.
import { randomBytes } from 'node:crypto';
import {
  CS_KEYS, canAuthorize, getControlService, listToolProviders, maxTier, parseReply,
  type ActionBroker, type ActionProposal, type ContinuationResult, type EffectModel, type EffectVerdict, type Principal, type ProposeDecision,
  type ToolCall, type ToolGate, type ToolObservation,
} from '../../contracts.js';
import type { ControlTurnResultWithMeta } from '../../integration/control-turn-data.js';
import { appendTurnDecisionLedger } from '../../integration/turn-audit.js';
import { ownerRequiredLine } from '../../integration/unverified-policy.js';
import { logger } from '../../../../utils/logging.js';
import { DRIVE_PROVIDER_ID, DRIVE_TOOL, DRIVE_TOOL_DESCRIPTORS, DriveToolProvider } from './drive-provider.js';
import type { DrivePlanOutcome } from './plan.js';
import { mergeDriveAnswer, parseDriveRequest, parseFolder, stripLead, type DriveRequest, type DriveSlot } from './request.js';

export const FILES_INTO_DRIVE_ORIGIN = 'files-into-drive';
export const DRIVE_UNAVAILABLE_LINE = "I can't put files in your Drive right now: the confirmation step isn't available, so nothing was uploaded.";
export const DRIVE_CANCELLED_LINE = 'OK, nothing was uploaded.';
const MAX_ASKS = 5;
const SESSION_TTL_MS = 10 * 60_000;

interface Session { request: DriveRequest; slot: DriveSlot | null; candidates: string[]; asks: number; proposalId: string | null; at: number }
const sessions = new Map<string, Session>();
export function __resetDriveTurnsForTests(): void { sessions.clear(); }
export function driveSessionKey(tenantId: string, userId: string): string { return `files-into-drive:${tenantId}:${userId}`; }
/** The open question for this owner, if any (for tests and the activity panel). */
export function openDriveQuestion(tenantId: string, userId: string): DriveSlot | null { return sessions.get(driveSessionKey(tenantId, userId))?.slot ?? null; }

function driveProvider(): DriveToolProvider | null {
  const p = listToolProviders().find((x) => x.providerId === DRIVE_PROVIDER_ID);
  return p instanceof DriveToolProvider ? p : null;
}

type Turn = ControlTurnResultWithMeta;
function handled(spoken: string, status: string, extra: Partial<Turn> = {}): Turn {
  return { handled: true, kind: 'agent', spoken, executed: false, verified: false, status, proposal: null, runId: null, meta: { tier: null, plannerSource: 'grammar', plannerModel: null }, ...extra };
}

export interface DriveTurnInput { tenantId: string; userId: string; conversationId: string | null; utterance: string; mode: 'voice' | 'text'; principal: Principal }

// ── governed tool calls ────────────────────────────────────────────────────────────────────────────────
type Governed = { kind: 'unavailable' } | { kind: 'decided'; decision: ProposeDecision; observation?: ToolObservation; runId: string };

async function governedCall(input: DriveTurnInput, broker: ActionBroker, call: ToolCall, summary: string): Promise<Governed> {
  const descriptor = DRIVE_TOOL_DESCRIPTORS.find((d) => d.toolId === call.toolId);
  const effect = getControlService<EffectModel>(CS_KEYS.effect);
  const gate = getControlService<ToolGate>(CS_KEYS.gate);
  if (!descriptor || !effect || !gate) return { kind: 'unavailable' };
  const v = effect.classify(descriptor, call, {});
  const verdict: EffectVerdict = { ...v, tier: maxTier(v.tier, descriptor.riskTier) };
  const runId = `drive_${randomBytes(10).toString('hex')}`;
  ensureFilesIntoDriveContinuation(broker);
  const decision = await broker.propose({
    tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, origin: FILES_INTO_DRIVE_ORIGIN, runId,
    // The ids and digest come from the owner's own words and his own files; the provider re-checks every file before it leaves.
    toolCall: call, descriptor, verdict, summary, requester: input.principal, plannerSource: 'grammar', untrustedInputsUsed: false,
  });
  if (decision.kind !== 'AUTO_APPROVED') return { kind: 'decided', decision, runId };
  if (verdict.tier !== 'READ') {
    // Never expected (an upload is YELLOW): an automatic approval never sends the owner's files anywhere.
    try { await broker.markOutcome({ tenantId: input.tenantId, proposalId: null, approvalId: decision.approvalId, actionClass: verdict.actionClass, status: 'FAILED', verified: false, detail: 'drive_never_auto_beyond_read' }); } catch { /* refused regardless */ }
    return { kind: 'decided', decision: { kind: 'REFUSED', reason: 'never_auto', spoken: "I didn't upload anything: that step runs only after you hear it read back and say yes." }, runId };
  }
  const observation = await gate.execute({ tenantId: input.tenantId, userId: input.userId, runId, call, approvalId: decision.approvalId, principal: input.principal });
  try {
    await broker.markOutcome({ tenantId: input.tenantId, proposalId: null, approvalId: decision.approvalId, actionClass: verdict.actionClass, status: observation.status === 'OK' ? 'EXECUTED' : 'FAILED', verified: observation.verified === true, detail: `files-into-drive ${call.toolId} ${observation.status}` });
  } catch { /* outcome recording is best effort */ }
  return { kind: 'decided', decision, observation, runId };
}

function ownerRequired(input: DriveTurnInput, reason: string): Turn {
  appendTurnDecisionLedger({ tenantId: input.tenantId, userId: input.userId, event: 'owner_required', principal: input.principal, utterance: input.utterance, conversationId: input.conversationId, status: 'OWNER_REQUIRED', reason });
  return { ...handled(ownerRequiredLine(input.mode, 'action'), 'NEEDS_OWNER'), kind: 'owner_required' };
}

function decisionTurn(input: DriveTurnInput, g: Governed, onOk: (o: ToolObservation) => Turn): Turn {
  if (g.kind === 'unavailable') return handled(DRIVE_UNAVAILABLE_LINE, 'REFUSED');
  const d = g.decision;
  switch (d.kind) {
    case 'NEEDS_OWNER': return ownerRequired(input, 'files_into_drive_needs_owner');
    case 'REFUSED': return handled(d.spoken || "I didn't do that.", 'REFUSED', { runId: g.runId });
    case 'PROPOSED': return handled(d.spoken, 'AWAITING_CONFIRMATION', { proposal: d.proposal, runId: g.runId, meta: { tier: d.proposal.riskTier, plannerSource: 'grammar', plannerModel: null } });
    case 'AUTO_APPROVED': {
      const o = g.observation;
      if (!o) return handled(DRIVE_UNAVAILABLE_LINE, 'FAILED', { runId: g.runId });
      if (o.status !== 'OK') return handled(String(o.text || "That didn't work, so nothing was uploaded."), o.status === 'REFUSED' ? 'REFUSED' : 'FAILED', { runId: g.runId });
      return onOk(o);
    }
  }
}

// ── a request, planned ─────────────────────────────────────────────────────────────────────────────────
async function runRequest(input: DriveTurnInput, broker: ActionBroker, provider: DriveToolProvider, req: DriveRequest, asks: number): Promise<Turn> {
  const key = driveSessionKey(input.tenantId, input.userId);
  const queryId = provider.rememberQuery({ tenantId: input.tenantId, userId: input.userId, request: req });
  const found = await governedCall(input, broker, { toolId: DRIVE_TOOL.find, args: { queryId } }, 'look for the files you named and where they can go in your Google Drive');
  if (found.kind === 'decided' && found.decision.kind === 'AUTO_APPROVED' && found.observation?.status === 'OK') {
    const outcome = (found.observation.data as { outcome?: DrivePlanOutcome } | undefined)?.outcome;
    if (!outcome) return handled(DRIVE_UNAVAILABLE_LINE, 'FAILED', { runId: found.runId });
    return answerOutcome(input, broker, provider, req, outcome, asks, key, found.runId);
  }
  sessions.delete(key);
  return decisionTurn(input, found, (o) => handled(o.text, 'COMPLETED'));
}

async function answerOutcome(input: DriveTurnInput, broker: ActionBroker, provider: DriveToolProvider, req: DriveRequest, outcome: DrivePlanOutcome, asks: number, key: string, runId: string): Promise<Turn> {
  switch (outcome.type) {
    case 'not_found':
    case 'unavailable':
    case 'refused':
      sessions.delete(key);
      return handled(outcome.line, outcome.type === 'not_found' ? 'NOT_FOUND' : outcome.type === 'unavailable' ? 'UNAVAILABLE' : 'REFUSED', { executed: true, verified: true, runId });
    case 'question': {
      const n = asks + 1;
      if (n > MAX_ASKS) { sessions.delete(key); return handled("I'll leave it for now; nothing was uploaded. Ask me again with the file, the account and the folder.", 'CANCELLED', { runId }); }
      sessions.set(key, { request: req, slot: outcome.slot, candidates: outcome.candidates ?? [], asks: n, proposalId: null, at: Date.now() });
      return handled(outcome.line, 'NEEDS_INFO', { executed: true, verified: true, runId });
    }
    case 'propose': {
      const plan = provider.preparePlan({ tenantId: input.tenantId, userId: input.userId, plan: { items: outcome.items, via: outcome.via, account: outcome.account, folder: outcome.folder, bytes: outcome.bytes } });
      const g = await governedCall(input, broker, { toolId: DRIVE_TOOL.upload, args: plan }, outcome.summary);
      const turn = decisionTurn(input, g, (o) => handled(o.text, 'COMPLETED', { executed: true, verified: o.verified === true }));
      if (turn.status === 'AWAITING_CONFIRMATION' && turn.proposal) sessions.set(key, { request: req, slot: null, candidates: [], asks, proposalId: turn.proposal.proposalId, at: Date.now() });
      else sessions.delete(key);
      return turn;
    }
  }
}

/** Broker proposals put to the owner at or after `sinceMs`: a yes/no then belongs to that proposal, not to this lane's
 *  question. (An older one does not: the owner answers the last thing he was asked.) */
function pendingSince(broker: ActionBroker | undefined, input: DriveTurnInput, sinceMs: number): number {
  try { return broker?.pending(input.tenantId, input.userId).filter((p) => Date.parse(p.createdAt) >= sinceMs).length ?? 0; } catch { return 0; }
}

/** "no, put it in Backups instead" / "actually, use the ronininc account": a correction of a pending read-back. */
function correction(session: Session, utterance: string): DriveRequest | null {
  const t = stripLead(utterance);
  const stripped = t.replace(/^(?:no|nope|nah|wait|actually|sorry)\b[\s,.!-]*/i, '').replace(/\s+instead$/i, '').trim();
  if (stripped === t || !stripped) return null; // a correction says no/actually first; anything else is the broker's
  if (parseFolder(stripped) || /^(?:put\s+(?:it|them|those|these)\s+(?:in|into)|use|in|into|call\s+it|name\s+it)\s+\S/i.test(stripped)) {
    const m = mergeDriveAnswer(session.request, 'folder', stripped);
    if (m?.kind === 'request') return { ...m.request, createConfirmed: m.request.folder?.mode === 'new' };
  }
  if (/@/.test(stripped)) {
    const m = mergeDriveAnswer(session.request, 'account', stripped);
    if (m?.kind === 'request') return m.request;
  }
  return null;
}

/**
 * The Drive conversation's share of a turn, or null when the words are not about putting files in Google Drive (the
 * turn carries on exactly as before). Parsing is pure and cannot throw past here; once claimed, a failure is the
 * caller's honest "nothing further ran" line.
 */
export async function interceptDriveFiles(input: DriveTurnInput, broker: ActionBroker | undefined): Promise<Turn | null> {
  const provider = driveProvider();
  if (!provider) return null;
  let reply: ReturnType<typeof parseReply>;
  let fresh: DriveRequest | null;
  try {
    reply = parseReply(input.utterance);
    fresh = parseDriveRequest(input.utterance);
  } catch (error) {
    logger.warn('files-into-drive', 'parse failed; not claimed', { error: (error as Error)?.message });
    return null;
  }
  const key = driveSessionKey(input.tenantId, input.userId);
  let session = sessions.get(key) ?? null;
  if (session && Date.now() - session.at > SESSION_TTL_MS) { sessions.delete(key); session = null; }
  const owner = canAuthorize(input.principal);

  // 1. An open question.
  if (session?.slot) {
    if (fresh) {
      sessions.delete(key);
    } else {
      const affirm = reply.kind === 'AFFIRM' || reply.kind === 'CHALLENGE';
      const askedAt = session.at;
      // A yes is an answer only to "Should I create it?", and only when no broker proposal was put to him after it.
      if (affirm && (session.slot !== 'create' || reply.kind === 'CHALLENGE' || pendingSince(broker, input, askedAt) > 0)) return null;
      if (affirm && !owner) { sessions.delete(key); return ownerRequired(input, 'files_into_drive_needs_owner'); }
      const merged = mergeDriveAnswer(session.request, session.slot, input.utterance, session.candidates);
      if (merged?.kind === 'cancel') {
        sessions.delete(key);
        if (pendingSince(broker, input, askedAt) > 0) return null; // the broker's reply path cancels what is pending
        return handled(DRIVE_CANCELLED_LINE, 'CANCELLED');
      }
      if (merged?.kind === 'request') {
        if (!broker) return handled(DRIVE_UNAVAILABLE_LINE, 'REFUSED');
        return runRequest(input, broker, provider, merged.request, session.asks);
      }
      // Not an answer: the question is dropped, never glued onto an unrelated sentence.
      sessions.delete(key);
      session = null;
      if (reply.kind === 'NEGATE' && pendingSince(broker, input, askedAt) === 0) return handled(DRIVE_CANCELLED_LINE, 'CANCELLED');
      return null;
    }
  }

  // 2. A correction while a read-back is pending: "no, put it in Backups instead" replaces it.
  if (session?.proposalId && broker && owner && !fresh && reply.kind !== 'AFFIRM' && reply.kind !== 'CHALLENGE') {
    let pending: ActionProposal | undefined;
    try { pending = broker.pending(input.tenantId, input.userId).find((p) => p.proposalId === session!.proposalId); } catch { pending = undefined; }
    if (pending) {
      const corrected = correction(session, input.utterance);
      if (corrected) {
        try { await broker.cancel({ tenantId: input.tenantId, proposalId: pending.proposalId, principal: input.principal, reason: 'owner_correction' }); } catch { /* the new read-back supersedes it anyway */ }
        return runRequest(input, broker, provider, corrected, session.asks);
      }
    } else {
      sessions.delete(key);
    }
  }

  // 3. A new request.
  if (!fresh) return null;
  if (!broker) return handled(DRIVE_UNAVAILABLE_LINE, 'REFUSED');
  return runRequest(input, broker, provider, fresh, 0);
}

// ── the confirmed step (the broker runs this once, after the owner's yes or the on-screen Confirm) ──────
function continuationStatus(o: ToolObservation): ContinuationResult['status'] {
  switch (o.status) {
    case 'OK': return 'EXECUTED';
    case 'NEEDS_INFO': case 'NEEDS_DISAMBIGUATION': return 'NEEDS_INFO';
    case 'REFUSED': return 'REFUSED';
    default: return 'FAILED';
  }
}

export async function runConfirmedDriveUpload(proposal: ActionProposal, approvalId: string, principal: Principal, ctx?: { signal?: AbortSignal }): Promise<ContinuationResult> {
  const gate = getControlService<ToolGate>(CS_KEYS.gate);
  if (!gate) return { spoken: DRIVE_UNAVAILABLE_LINE, status: 'FAILED', verified: false };
  if (proposal.toolCall.toolId !== DRIVE_TOOL.upload) return { spoken: 'That confirmation is not a Drive upload, so I did not run it.', status: 'REFUSED', verified: false };
  sessions.delete(driveSessionKey(proposal.tenantId, proposal.userId));
  const o = await gate.execute({ tenantId: proposal.tenantId, userId: proposal.userId, runId: proposal.runId ?? `drive_${proposal.proposalId}`, call: proposal.toolCall, approvalId, principal, signal: ctx?.signal });
  const status = continuationStatus(o);
  return { spoken: String(o.text ?? '').trim() || (status === 'EXECUTED' ? 'Done.' : "That didn't work, so nothing was uploaded."), status, verified: status === 'EXECUTED' && o.verified === true, data: o.data };
}

const wiredBrokers = new WeakSet<object>();
/** Idempotent: the 'files-into-drive' continuation is registered once per broker (authority/register.ts also does it). */
export function ensureFilesIntoDriveContinuation(broker: ActionBroker): void {
  if (wiredBrokers.has(broker as object)) return;
  broker.registerContinuation(FILES_INTO_DRIVE_ORIGIN, runConfirmedDriveUpload as never);
  wiredBrokers.add(broker as object);
}
