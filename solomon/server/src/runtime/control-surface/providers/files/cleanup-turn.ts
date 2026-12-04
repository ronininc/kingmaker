// File cleanup by voice — the conversation (turn interceptor step (i-b)).
//
// The operator's words (2026-10-06): "make it remind the user to find the files they'd like to delete specifically,
// then put them into a folder on the desktop which then gets deleted. It should also help the user find the ones
// they are looking for by asking the obvious questions like, which version would you like to delete, and it needs
// to understand things like 'all except the latest version'."
//
// A turn, end to end (every tool call goes propose → owner's word → execute through the broker and the ToolGate):
//   1. "delete my old Blender versions"   parseCleanupRequest → files.cleanup_find (READ, private: the owner's words
//      only; anyone else hears the owner-only line and nothing is listed) → planCleanup →
//        a read-back PROPOSAL of files.stage (YELLOW): "I found Blender 4.2, 4.5 and 5.0 in Applications. Move 4.2 and
//        4.5 (1.6 GB) to the To Delete folder on your Desktop and keep 5.0? Say "yes, go ahead" to confirm, or "cancel"."
//      or a QUESTION when it is ambiguous ("Which version would you like to delete?"), remembered with the existing
//      slot machinery (pending-intent rememberSlotRequest / consumeSlotAnswer: answered once, 10-minute TTL) under a
//      key private to this tenant + user + conversation, so a legacy lane never consumes it;
//      or a REMINDER to be specific when the request is vague ("delete my files" never bulk-matches).
//   2. The answer ("all except the latest", "only 4.2", "the installers", "Downloads") is merged over the request it
//      answers and planned again. "No, only 4.2" while a read-back is pending replaces that read-back.
//   3. "Yes, go ahead" → the broker's reply path (interceptor step (ii)) → the 'file-cleanup' continuation →
//      ToolGate → files.stage: "I moved 2 items (1.6 GB) to the To Delete folder on your Desktop. Say "delete them" to
//      finish, or "put them back"."
//   4. "Delete them" → files.trash_staged (GREEN: the owner's word is the approval; staging was the safety step) →
//      only the staged items go to the Trash. "Put them back" → files.restore_staged.
// A local program or MCP client may propose (its proposal is prefixed and needs the on-screen Confirm click); it
// never confirms. An unverified voice gets the owner-only line.
import { randomBytes } from 'node:crypto';
import {
  CS_KEYS, canAuthorize, getControlService, listToolProviders, maxTier, parseReply,
  type ActionBroker, type ActionProposal, type ContinuationResult, type EffectModel, type EffectVerdict, type Principal, type ProposeDecision,
  type ToolCall, type ToolGate, type ToolObservation,
} from '../../contracts.js';
import type { ControlTurnResultWithMeta } from '../../integration/control-turn-data.js';
import { appendTurnDecisionLedger } from '../../integration/turn-audit.js';
import { ownerRequiredLine } from '../../integration/unverified-policy.js';
import { consumeSlotAnswer, discardPendingSlotRequest, hasPendingSlotRequest, rememberSlotRequest } from '../../../pending-intent.js';
import { logger } from '../../../../utils/logging.js';
import { FILE_TOOL, FILE_TOOL_DESCRIPTORS, FILES_PROVIDER_ID, FilesToolProvider } from './files-provider.js';
import { fullLabel, type PlanOutcome } from './plan.js';
import { mergeAnswer, parseCleanupRequest, parseStagedCommand, type CleanupLocation, type CleanupRequest } from './request.js';

export const FILE_CLEANUP_ORIGIN = 'file-cleanup';
export const FILE_CLEANUP_SLOT_PREFIX = 'files.cleanup.';
export const CLEANUP_UNAVAILABLE_LINE = "I can't clean up files right now: the confirmation step isn't available, so nothing was moved.";
const MAX_ASKS = 3;
const SESSION_TTL_MS = 10 * 60_000;

interface Session { request: CleanupRequest; asks: number; proposalId: string | null; at: number }
const sessions = new Map<string, Session>();
export function __resetFileCleanupTurnsForTests(): void { sessions.clear(); }

export function cleanupSlotKey(tenantId: string, userId: string, conversationId: string | null): string {
  return `files-cleanup:${tenantId}:${userId}:${conversationId ?? '-'}`;
}

function filesProvider(): FilesToolProvider | null {
  const p = listToolProviders().find((x) => x.providerId === FILES_PROVIDER_ID);
  return p instanceof FilesToolProvider ? p : null;
}

const PLACE: Record<CleanupLocation, string> = { downloads: 'Downloads', desktop: 'your Desktop', documents: 'Documents', applications: 'Applications', home: 'your home folder' };
export function vagueLine(location: CleanupLocation | null): string {
  return location
    ? `What should I delete in ${PLACE[location]}? Tell me what the files are called, like: the old Blender installers, or the duplicates. I'll tell you what I find before anything moves.`
    : "Which files? Tell me what they're called and where they are, like: delete the old Blender installers in Downloads. I'll tell you what I find before anything moves.";
}

type Turn = ControlTurnResultWithMeta;
function handled(spoken: string, status: string, extra: Partial<Turn> = {}): Turn {
  return { handled: true, kind: 'agent', spoken, executed: false, verified: false, status, proposal: null, runId: null, meta: { tier: null, plannerSource: 'grammar', plannerModel: null }, ...extra };
}

export interface CleanupTurnInput { tenantId: string; userId: string; conversationId: string | null; utterance: string; mode: 'voice' | 'text'; principal: Principal }

// ── governed tool calls ────────────────────────────────────────────────────────────────────────────────
type Governed = { kind: 'unavailable' } | { kind: 'decided'; decision: ProposeDecision; observation?: ToolObservation; runId: string };

async function governedCall(input: CleanupTurnInput, broker: ActionBroker, call: ToolCall, summary: string): Promise<Governed> {
  const descriptor = FILE_TOOL_DESCRIPTORS.find((d) => d.toolId === call.toolId);
  const effect = getControlService<EffectModel>(CS_KEYS.effect);
  const gate = getControlService<ToolGate>(CS_KEYS.gate);
  if (!descriptor || !effect || !gate) return { kind: 'unavailable' };
  const v = effect.classify(descriptor, call, {});
  const verdict: EffectVerdict = { ...v, tier: maxTier(v.tier, descriptor.riskTier) };
  const runId = `files_${randomBytes(10).toString('hex')}`;
  ensureFileCleanupContinuation(broker);
  const decision = await broker.propose({
    tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, origin: FILE_CLEANUP_ORIGIN, runId,
    // The ids and digest come from the owner's own words and his own files (picked by his words); the provider re-checks
    // every item before it moves anything.
    toolCall: call, descriptor, verdict, summary, requester: input.principal, plannerSource: 'grammar', untrustedInputsUsed: false,
  });
  if (decision.kind !== 'AUTO_APPROVED') return { kind: 'decided', decision, runId };
  if (verdict.tier !== 'READ' && verdict.tier !== 'GREEN') {
    // Never expected (a stage is YELLOW): an automatic approval never moves the owner's files.
    try { await broker.markOutcome({ tenantId: input.tenantId, proposalId: null, approvalId: decision.approvalId, actionClass: verdict.actionClass, status: 'FAILED', verified: false, detail: 'files_never_auto_beyond_green' }); } catch { /* refused regardless */ }
    return { kind: 'decided', decision: { kind: 'REFUSED', reason: 'never_auto', spoken: "I didn't move anything: that step runs only after you hear it read back and say yes." }, runId };
  }
  const observation = await gate.execute({ tenantId: input.tenantId, userId: input.userId, runId, call, approvalId: decision.approvalId, principal: input.principal });
  try {
    await broker.markOutcome({ tenantId: input.tenantId, proposalId: null, approvalId: decision.approvalId, actionClass: verdict.actionClass, status: observation.status === 'OK' ? 'EXECUTED' : 'FAILED', verified: observation.verified === true, detail: `file-cleanup ${call.toolId} ${observation.status}` });
  } catch { /* outcome recording is best effort */ }
  return { kind: 'decided', decision, observation, runId };
}

function ownerRequired(input: CleanupTurnInput, reason: string): Turn {
  appendTurnDecisionLedger({ tenantId: input.tenantId, userId: input.userId, event: 'owner_required', principal: input.principal, utterance: input.utterance, conversationId: input.conversationId, status: 'OWNER_REQUIRED', reason });
  return { ...handled(ownerRequiredLine(input.mode, 'action'), 'NEEDS_OWNER'), kind: 'owner_required' };
}

function decisionTurn(input: CleanupTurnInput, g: Governed, onOk: (o: ToolObservation) => Turn): Turn {
  if (g.kind === 'unavailable') return handled(CLEANUP_UNAVAILABLE_LINE, 'REFUSED');
  const d = g.decision;
  switch (d.kind) {
    case 'NEEDS_OWNER': return ownerRequired(input, 'file_cleanup_needs_owner');
    case 'REFUSED': return handled(d.spoken || "I didn't do that.", 'REFUSED', { runId: g.runId });
    case 'PROPOSED': return handled(d.spoken, 'AWAITING_CONFIRMATION', { proposal: d.proposal, runId: g.runId, meta: { tier: d.proposal.riskTier, plannerSource: 'grammar', plannerModel: null } });
    case 'AUTO_APPROVED': {
      const o = g.observation;
      if (!o) return handled(CLEANUP_UNAVAILABLE_LINE, 'FAILED', { runId: g.runId });
      if (o.status !== 'OK') return handled(String(o.text || "That didn't work, so nothing was moved."), o.status === 'REFUSED' ? 'REFUSED' : 'FAILED', { runId: g.runId });
      return onOk(o);
    }
  }
}

// ── a request, planned ─────────────────────────────────────────────────────────────────────────────────
async function runRequest(input: CleanupTurnInput, broker: ActionBroker, provider: FilesToolProvider, req: CleanupRequest, state: { asks: number; weak: boolean }): Promise<Turn | null> {
  const key = cleanupSlotKey(input.tenantId, input.userId, input.conversationId);
  const queryId = provider.rememberQuery({ tenantId: input.tenantId, userId: input.userId, request: req });
  const found = await governedCall(input, broker, { toolId: FILE_TOOL.find, args: { queryId } }, 'look for the files you named');
  if (found.kind === 'decided' && found.decision.kind === 'AUTO_APPROVED' && found.observation?.status === 'OK') {
    const outcome = (found.observation.data as { outcome?: PlanOutcome } | undefined)?.outcome;
    if (!outcome) return handled(CLEANUP_UNAVAILABLE_LINE, 'FAILED', { runId: found.runId });
    return answerOutcome(input, broker, provider, req, outcome, state, key, found.runId);
  }
  return decisionTurn(input, found, () => handled(CLEANUP_UNAVAILABLE_LINE, 'FAILED'));
}

async function answerOutcome(input: CleanupTurnInput, broker: ActionBroker, provider: FilesToolProvider, req: CleanupRequest, outcome: PlanOutcome, state: { asks: number; weak: boolean }, key: string, runId: string): Promise<Turn | null> {
  switch (outcome.type) {
    case 'not_found':
      sessions.delete(key);
      // A bare "delete <name>" that matches no file was probably meant for another lane.
      if (state.weak) return null;
      return handled(outcome.line, 'NOT_FOUND', { executed: true, verified: true, runId });
    case 'nothing':
    case 'too_many':
      sessions.delete(key);
      return handled(outcome.line, outcome.type === 'nothing' ? 'COMPLETED' : 'REFUSED', { executed: true, verified: true, runId });
    case 'question': {
      const asks = state.asks + 1;
      if (asks > MAX_ASKS) { sessions.delete(key); return handled("I'll leave everything where it is. Ask me again when you know which ones, and name the folder or the version.", 'CANCELLED', { runId }); }
      rememberSlotRequest(key, { route: 'unknown', transcript: req.raw.slice(0, 600), slotId: `${FILE_CLEANUP_SLOT_PREFIX}${outcome.slot}` });
      sessions.set(key, { request: req, asks, proposalId: null, at: Date.now() });
      return handled(outcome.line, 'NEEDS_INFO', { executed: true, verified: true, runId });
    }
    case 'propose': {
      const plan = provider.preparePlan({ tenantId: input.tenantId, userId: input.userId, stage: outcome.stage, label: outcome.label, labelFor: (c) => fullLabel(c) });
      const g = await governedCall(input, broker, { toolId: FILE_TOOL.stage, args: plan }, outcome.summary);
      const turn = decisionTurn(input, g, (o) => handled(o.text, 'COMPLETED', { executed: true, verified: o.verified === true }));
      if (turn.status === 'AWAITING_CONFIRMATION' && turn.proposal) sessions.set(key, { request: req, asks: state.asks, proposalId: turn.proposal.proposalId, at: Date.now() });
      else sessions.delete(key);
      return turn;
    }
  }
}

async function runStagedTool(input: CleanupTurnInput, broker: ActionBroker, action: 'trash' | 'restore'): Promise<Turn> {
  const call: ToolCall = { toolId: action === 'trash' ? FILE_TOOL.trash : FILE_TOOL.restore, args: {} };
  const summary = action === 'trash' ? 'move the items in the To Delete folder on your Desktop to the Trash.' : 'put the items in the To Delete folder back where they came from.';
  const g = await governedCall(input, broker, call, summary);
  return decisionTurn(input, g, (o) => handled(o.text, 'COMPLETED', { executed: true, verified: o.verified === true, meta: { tier: 'GREEN', plannerSource: 'grammar', plannerModel: null } }));
}

/**
 * The cleanup conversation's share of a turn, or null when the words are not about cleaning up files (the turn
 * carries on exactly as before). Parsing is pure and cannot throw past here; once claimed, a failure is the caller's
 * honest "nothing further ran" line.
 */
export async function interceptFileCleanup(input: CleanupTurnInput, broker: ActionBroker | undefined): Promise<Turn | null> {
  const provider = filesProvider();
  if (!provider) return null;
  let reply: ReturnType<typeof parseReply>;
  let staged: ReturnType<typeof parseStagedCommand>;
  let parsed: ReturnType<typeof parseCleanupRequest>;
  try {
    reply = parseReply(input.utterance);
    staged = parseStagedCommand(input.utterance);
    parsed = parseCleanupRequest(input.utterance);
  } catch (error) {
    logger.warn('file-cleanup', 'parse failed; not claimed', { error: (error as Error)?.message });
    return null;
  }
  const key = cleanupSlotKey(input.tenantId, input.userId, input.conversationId);
  let session = sessions.get(key) ?? null;
  if (session && Date.now() - session.at > SESSION_TTL_MS) { sessions.delete(key); session = null; }
  const owner = canAuthorize(input.principal);
  const freshRequest = parsed?.type === 'request' && parsed.request.subject.length > 0;

  // 1. An open cleanup question.
  if (hasPendingSlotRequest(key)) {
    if (reply.kind === 'AFFIRM' || reply.kind === 'CHALLENGE') return null; // not an answer; the question stays open
    if (freshRequest || staged) {
      discardPendingSlotRequest(key);
    } else {
      const merged = session ? mergeAnswer(session.request, input.utterance) : null;
      if (merged && consumeSlotAnswer(key, input.utterance)) {
        if (!broker) return handled(CLEANUP_UNAVAILABLE_LINE, 'REFUSED');
        return runRequest(input, broker, provider, merged, { asks: session!.asks, weak: false });
      }
      discardPendingSlotRequest(key);
      sessions.delete(key);
      if (reply.kind === 'NEGATE') {
        let pending = 0;
        try { pending = broker?.pending(input.tenantId, input.userId).length ?? 0; } catch { pending = 0; }
        if (pending > 0) return null; // the broker's reply path cancels what is pending
        return handled('OK, I left everything where it is.', 'CANCELLED');
      }
      // Not an answer: the question is dropped, never glued onto an unrelated sentence.
      session = null;
    }
  }

  // 2. A correction while a read-back is pending: "no, only 4.2" replaces it.
  if (session?.proposalId && broker && owner && !freshRequest && !staged && reply.kind !== 'AFFIRM' && reply.kind !== 'CHALLENGE') {
    let pending: ActionProposal | undefined;
    try { pending = broker.pending(input.tenantId, input.userId).find((p) => p.proposalId === session!.proposalId); } catch { pending = undefined; }
    if (pending) {
      const merged = mergeAnswer(session.request, input.utterance.replace(/^\s*(?:no|nope|nah|wait)\b[\s,.!-]*/i, ''));
      if (merged) {
        try { await broker.cancel({ tenantId: input.tenantId, proposalId: pending.proposalId, principal: input.principal, reason: 'owner_correction' }); } catch { /* the new read-back supersedes it anyway */ }
        return runRequest(input, broker, provider, merged, { asks: session.asks, weak: false });
      }
    }
  }

  // 3. "Delete them" / "put them back" once something is staged.
  if (staged) {
    if (!owner && !staged.explicit) return null; // a stranger's bare words never depend on what is staged
    if (owner && !staged.explicit && (await provider.stagedCount()) === 0) return null;
    if (!broker) return handled(CLEANUP_UNAVAILABLE_LINE, 'REFUSED');
    return runStagedTool(input, broker, staged.action);
  }

  // 4. A new request.
  if (!parsed) return null;
  if (parsed.type === 'vague') {
    // Never a bulk match: ask what and where. A later answer ("the Blender installers in Downloads") is merged in.
    const base: CleanupRequest = { raw: parsed.raw, subject: [], subjectDisplay: '', kind: null, location: parsed.location, selection: null, strength: 'strong' };
    rememberSlotRequest(key, { route: 'unknown', transcript: parsed.raw.slice(0, 600), slotId: `${FILE_CLEANUP_SLOT_PREFIX}what` });
    sessions.set(key, { request: base, asks: 1, proposalId: null, at: Date.now() });
    return handled(vagueLine(parsed.location), 'NEEDS_INFO');
  }
  const req = parsed.request;
  if (!owner && req.strength === 'weak') return null;
  if (!broker) return handled(CLEANUP_UNAVAILABLE_LINE, 'REFUSED');
  return runRequest(input, broker, provider, req, { asks: 0, weak: req.strength === 'weak' });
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

export async function runConfirmedFileCleanup(proposal: ActionProposal, approvalId: string, principal: Principal, ctx?: { signal?: AbortSignal }): Promise<ContinuationResult> {
  const gate = getControlService<ToolGate>(CS_KEYS.gate);
  if (!gate) return { spoken: CLEANUP_UNAVAILABLE_LINE, status: 'FAILED', verified: false };
  if (!proposal.toolCall.toolId.startsWith('files.')) return { spoken: 'That confirmation is not a file cleanup step, so I did not run it.', status: 'REFUSED', verified: false };
  const o = await gate.execute({ tenantId: proposal.tenantId, userId: proposal.userId, runId: proposal.runId ?? `files_${proposal.proposalId}`, call: proposal.toolCall, approvalId, principal, signal: ctx?.signal });
  const status = continuationStatus(o);
  return { spoken: String(o.text ?? '').trim() || (status === 'EXECUTED' ? 'Done.' : "That didn't work, so nothing was moved."), status, verified: status === 'EXECUTED' && o.verified === true, data: o.data };
}

const wiredBrokers = new WeakSet<object>();
/** Idempotent: the 'file-cleanup' continuation is registered once per broker (authority/register.ts also does it). */
export function ensureFileCleanupContinuation(broker: ActionBroker): void {
  if (wiredBrokers.has(broker as object)) return;
  broker.registerContinuation(FILE_CLEANUP_ORIGIN, runConfirmedFileCleanup as never);
  wiredBrokers.add(broker as object);
}
