// OUTREACH VOICE PLANS — what Solomon says and does for each outreach command (outbound slice 2, plan §4).
//
// Called from route-dispatch's planCrm BEFORE the CRM is resolved: every read and write here is Solomon's own
// outbound store (runtime/outbound/*), so nothing here waits on, or touches, the CRM. Planning is side-effect
// free; only execute() changes anything, and nothing here can transmit (approval is "approved, not sent").
//
//   show       ANSWER: "N ready, M held, batch xxxxxxxx." The board takeover opens from the answer's words.
//   send-all   READY with binding `${batchId}:${manifestHash}` — the exact batch read back. It runs only on the
//              owner's "go ahead", and that re-plan acts on the binding (ctx.confirmedBinding), never on a fresh
//              read: a drop makes a new batch id, so a go-ahead after a drop is refused and approves nothing.
//   drop       READY runOnCommand, binding `${batchId}:${itemId}`: re-freezes and speaks the new count and hash.
//   why-held   ANSWER: the screen reason in plain words.
//   stop       READY runOnCommand → STOPPED (idempotent; a TRIPPED control stays TRIPPED). The queue is kept.
//   rearm      READY with binding = the control's reason, which is spoken; the go-ahead arms only while that
//              reason is still the reason (after a trip, armOutbound also checks it as the readback).
// Bare "send all" / "drop number 3" need the board open (board-presence.ts); otherwise Solomon asks "… of what?".
// "Stop the revenue workflow" with no CRM connected still stops outbound here, on the command itself.
import { isBoardOpen } from './outbound/board-presence.js';
import { getOutboundConfig } from './outbound/config.js';
import { armOutbound, getOutboundControl, stopOutbound } from './outbound/control.js';
import { approveOutreachBatch, dropBatchItem } from './outbound/outreach-batch.js';
import { buildOutboundSnapshot, liveBatchContacts, readBatchHeader } from './outbound/snapshot.js';
import { localClock } from './outbound/local-time.js';
import { outreachNameMatches } from '../../../contracts/outbound-wire.js';
import { parseOutreachCommand, setOutreachNameLookup, type OutreachCommand } from './outreach-voice.js';
import type { RouteDispatchContext, RouteExecution, RoutePlan } from './route-dispatch.js';

type Ctx = Pick<RouteDispatchContext, 'tenantId' | 'userId' | 'confirmedBinding'>;

// The voice grammar's bare "why is X held back" is about outreach only when X is in a live batch.
setOutreachNameLookup((name) => outreachNameMatches(name, liveBatchContacts()));
type Snapshot = ReturnType<typeof buildOutboundSnapshot>;
type WireBatch = NonNullable<Snapshot['batch']>;

const answer = (spoken: string, extra: Partial<Extract<RoutePlan, { kind: 'ANSWER' }>> = {}): RoutePlan => ({ kind: 'ANSWER', spokenKind: 'engine-report', spoken, ...extra });
const short = (hash: string): string => String(hash ?? '').slice(0, 8);
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const CHANGED = 'That batch changed after I read it back. Nothing was approved. Say send all to hear it again.';

function joinList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** "robbie@ and ops@": the sending mailboxes in the order they first send. */
function mailboxesSpoken(tenantId: string, b: WireBatch): string {
  const cfg = getOutboundConfig(tenantId).config;
  const order = [...b.items].filter((it) => it.mailboxId).sort((x, y) => String(x.plannedAt ?? '').localeCompare(String(y.plannedAt ?? '')));
  const ids = [...new Set(order.map((it) => String(it.mailboxId)))];
  return joinList(ids.map((id) => {
    const address = cfg?.mailboxes.find((m) => m.mailboxId === id)?.address ?? (id.includes('@') ? id : null);
    return address ? `${address.slice(0, address.indexOf('@'))}@` : id;
  }));
}

function splitBinding(binding: string | undefined): [string, string] | null {
  const raw = String(binding ?? '');
  const at = raw.indexOf(':');
  if (at <= 0 || at === raw.length - 1) return null;
  return [raw.slice(0, at), raw.slice(at + 1)];
}

function approvalRefusal(tenantId: string, batchId: string, error: unknown): string {
  const message = errorText(error);
  const code = /\b(BATCH_MANIFEST_MISMATCH|BATCH_NOT_STAGED|BATCH_NOT_FOUND|OUTBOUND_STOPPED|STOP_CONDITION_TRIPPED|COMPLIANCE_INCOMPLETE|BATCH_EXPIRED|BATCH_EMPTY|BATCH_CONTAINS_INELIGIBLE|DRAFT_ALREADY_BATCHED|BATCH_APPROVAL_REQUIRES_A_NAMED_HUMAN)\b/.exec(message)?.[1];
  switch (code) {
    case 'BATCH_MANIFEST_MISMATCH': return CHANGED;
    case 'BATCH_NOT_STAGED': {
      const status = readBatchHeader(tenantId, batchId)?.status;
      return status === 'APPROVED' ? 'That batch was already approved earlier, so this approved nothing new. Nothing has been sent.' : CHANGED;
    }
    case 'BATCH_NOT_FOUND': return 'I cannot find the batch I read back any more. Nothing was approved.';
    case 'OUTBOUND_STOPPED': return 'Outbound is stopped, so the batch cannot be approved. Nothing was approved.';
    case 'STOP_CONDITION_TRIPPED': return 'Outbound tripped its stop, so the batch cannot be approved. Nothing was approved.';
    case 'COMPLIANCE_INCOMPLETE': return 'The batch cannot be approved because your sender identity is incomplete. Nothing was approved.';
    case 'BATCH_EXPIRED': return 'That batch expired at the end of its day. Nothing was approved.';
    case 'BATCH_EMPTY': return 'That batch has no emails left in it. Nothing was approved.';
    case 'BATCH_CONTAINS_INELIGIBLE': return 'One of those addresses can no longer be mailed (suppressed, contacted or queued since staging). Nothing was approved.';
    case 'DRAFT_ALREADY_BATCHED': return 'A reply in that batch is already in another approved batch. Nothing was approved.';
    case 'BATCH_APPROVAL_REQUIRES_A_NAMED_HUMAN': return 'I need to know who is approving. Nothing was approved.';
    default: return `I could not approve that batch (${message}). Nothing was approved.`;
  }
}

/** Approve exactly the batch that was read back. A refusal is spoken, never thrown: executed stays false. */
function approveExactly(ctx: Ctx, batchId: string, manifestHash: string): RouteExecution {
  try {
    const a = approveOutreachBatch({ tenantId: ctx.tenantId, batchId, expectedManifestHash: manifestHash, approvedBy: ctx.userId });
    return { executed: true, spoken: `Approved ${plural(a.itemCount, 'outreach email', 'outreach emails')}, batch ${short(a.manifestHash)}. Nothing has been sent yet.` };
  } catch (error) {
    return { executed: false, spoken: approvalRefusal(ctx.tenantId, batchId, error) };
  }
}

function dropExactly(ctx: Ctx, batchId: string, itemId: string, label: string): RouteExecution {
  try {
    const next = dropBatchItem(ctx.tenantId, batchId, itemId, ctx.userId);
    return { executed: true, spoken: `Dropped ${label}. The batch now has ${plural(next.items.length, 'email', 'emails')}, batch ${short(next.manifestHash)}.` };
  } catch (error) {
    const message = errorText(error);
    if (/\b(?:BATCH_NOT_STAGED|BATCH_NOT_FOUND|ITEM_NOT_FOUND|BATCH_MANIFEST_MISMATCH)\b/.test(message)) {
      return { executed: false, spoken: 'That batch changed before I could drop it. Nothing was dropped. Say show me today\'s outreach to see it again.' };
    }
    return { executed: false, spoken: `I could not drop that (${message}). Nothing was dropped.` };
  }
}

/** The plain-words reason a contact was held out of the batch. */
export function heldReasonInWords(reason: string): string {
  switch (reason) {
    case 'SUPPRESSED_UNSUBSCRIBE': return 'they unsubscribed';
    case 'SUPPRESSED_COMPLAINT': return 'they complained about an earlier email';
    case 'SUPPRESSED_BOUNCE_HARD': return 'their address bounced before';
    case 'SUPPRESSED_MANUAL': return 'you suppressed them';
    case 'SUPPRESSED_DOMAIN': return 'their whole domain is suppressed';
    case 'RECENTLY_CONTACTED': return 'they were contacted in the last 90 days, or asked us to wait';
    case 'ALREADY_QUEUED': return 'they are already in another live batch';
    case 'PATTERN_UNVERIFIED': return 'the address is a pattern guess nobody verified';
    case 'VERIFIER_NOT_DELIVERABLE': return 'the verifier did not confirm the address is deliverable';
    case 'NO_ADDRESS': case 'INVALID_SYNTAX': return 'there is no usable email address for them';
    case 'TEST_VOLUME_EXHAUSTED': return "their segment test has used up its declared volume";
    case 'CAP_REACHED': return 'every mailbox reached its daily cap';
    case 'OUTSIDE_WINDOW': return 'no mailbox had a sending slot left today';
    case 'NO_MAILBOX': return 'no mailbox is set up to send from';
    case 'DROPPED_BY_OWNER': return 'you dropped them from the batch';
    case 'NO_DRAFT': return 'I could not write a draft from what the sources say about them';
    case 'SCREEN_INCONSISTENT': return 'the screen gave inconsistent answers, so I held them to be safe';
    default: return `of ${String(reason ?? 'an unstated reason').toLowerCase().replace(/_/g, ' ')}`;
  }
}

const squash = (s: string): string => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

function planShow(ctx: Ctx): RoutePlan {
  const s = buildOutboundSnapshot(ctx.tenantId);
  const b = s.batch;
  const parts: string[] = [];
  if (!b) {
    parts.push(`There is no outreach batch for today${s.expiredYesterday ? `. Yesterday's ${plural(s.expiredYesterday, 'email', 'emails')} expired without approval` : ''}.`);
  } else {
    parts.push(`${b.items.length} ready, ${b.screenedOut.length} held, batch ${short(b.manifestHash)}.`);
    if (b.status === 'APPROVED') parts.push(`It is approved${b.approvedBy ? ` by ${b.approvedBy}` : ''}. Nothing has been sent yet.`);
    else if (b.status === 'BLOCKED_COMPLIANCE') parts.push(`It cannot be approved: ${String(b.blockedWhy ?? 'compliance is incomplete').toLowerCase()}.`);
    else if (b.items.length) parts.push('Say send all to hear it read back.');
  }
  if (s.control.state === 'TRIPPED') parts.push(`Outbound is tripped: ${s.control.reason}.`);
  else if (s.control.state === 'STOPPED') parts.push('Outbound is stopped.');
  return answer(parts.join(' '), {
    evidence: { label: 'Outreach batch', value: b ? `batch ${short(b.manifestHash)}` : 'no batch today', detail: b ? `${b.items.length} ready · ${b.screenedOut.length} held · ${b.status}` : `outbound ${s.control.state}` },
    confidence: 1,
  });
}

function planSendAll(ctx: Ctx, bare: boolean): RoutePlan {
  if (ctx.confirmedBinding !== undefined) {
    // The go-ahead: act on exactly what was read back. No fresh read decides what gets approved.
    const bound = splitBinding(ctx.confirmedBinding);
    if (!bound) return answer('I lost track of which batch I read back. Nothing was approved. Say send all to hear it again.');
    const [batchId, manifestHash] = bound;
    return { kind: 'READY', spoken: `Approving batch ${short(manifestHash)}.`, binding: ctx.confirmedBinding, execute: async () => approveExactly(ctx, batchId, manifestHash) };
  }
  if (bare && !isBoardOpen(ctx.tenantId)) return answer("Send all of what? Say show me today's outreach first.");
  const s = buildOutboundSnapshot(ctx.tenantId);
  const b = s.batch;
  if (!b) return answer('There is no outreach batch for today. Nothing was approved.');
  if (b.status === 'APPROVED') return answer(`Today's batch is already approved${b.approvedBy ? ` by ${b.approvedBy}` : ''}. Nothing has been sent yet.`);
  if (b.status === 'BLOCKED_COMPLIANCE') return answer(`The batch cannot be approved: ${String(b.blockedWhy ?? 'compliance is incomplete').toLowerCase()}. Nothing was approved.`);
  if (s.control.state === 'TRIPPED') return answer(`Outbound tripped: ${s.control.reason}. The batch cannot be approved until you re-arm it. Nothing was approved.`);
  if (s.control.state !== 'ARMED') return answer('Outbound is stopped, so the batch cannot be approved. Say re-arm outreach first. Nothing was approved.');
  if (!b.items.length) return answer('Today\'s batch has no emails in it. Nothing was approved.');
  const n = b.items.length;
  const first = b.items.map((it) => it.plannedAt).filter((x): x is string => Boolean(x)).sort()[0];
  // The first slot on the owner's business clock (the tenant's zone); no zone known → no time is spoken.
  const zone = getOutboundConfig(ctx.tenantId).timezone;
  const clock = first && zone ? localClock(first, zone) : null;
  const from = mailboxesSpoken(ctx.tenantId, b);
  const spoken = `Send exactly ${n === 1 ? 'this 1 outreach email' : `these ${n} outreach emails`}${from ? ` from ${from}` : ''}${clock ? `, the first at ${clock}` : ''}, batch ${short(b.manifestHash)}? Approval sends nothing. Say go ahead.`;
  const binding = `${b.batchId}:${b.manifestHash}`;
  return { kind: 'READY', spoken, binding, execute: async () => approveExactly(ctx, b.batchId, b.manifestHash) };
}

function planDrop(ctx: Ctx, cmd: Extract<OutreachCommand, { kind: 'outreach-drop' }>): RoutePlan {
  if (ctx.confirmedBinding !== undefined) {
    const bound = splitBinding(ctx.confirmedBinding);
    if (!bound) return answer('I lost track of which email I read back. Nothing was dropped.');
    const [batchId, itemId] = bound;
    const live = buildOutboundSnapshot(ctx.tenantId).batch;
    const item = live?.batchId === batchId ? live.items.find((it) => it.itemId === itemId) : undefined;
    return { kind: 'READY', spoken: 'Dropping it.', binding: ctx.confirmedBinding, execute: async () => dropExactly(ctx, batchId, itemId, item ? `number ${item.number}, ${item.to}` : 'that email') };
  }
  if (cmd.bare && !isBoardOpen(ctx.tenantId)) return answer(`Drop number ${cmd.index} of what? Say show me today's outreach first.`);
  const b = buildOutboundSnapshot(ctx.tenantId).batch;
  if (!b) return answer('There is no outreach batch for today. Nothing was dropped.');
  if (b.status === 'APPROVED') return answer('Today\'s batch is already approved, so nothing can be dropped from it. Nothing was dropped.');
  let item: WireBatch['items'][number] | undefined;
  if (cmd.index !== null) {
    item = b.items[cmd.index - 1];
    if (!item) return answer(`There is no number ${cmd.index}: the batch has ${plural(b.items.length, 'email', 'emails')}. Nothing was dropped.`);
  } else {
    const q = squash(cmd.name ?? '');
    const hits = q ? b.items.filter((it) => [it.subject, it.to, it.contactKey].some((f) => squash(f).includes(q))) : [];
    if (!hits.length) return answer(`Nobody in today's batch matches "${cmd.name}". Nothing was dropped.`);
    if (hits.length > 1) return answer(`Which one? ${hits.slice(0, 5).map((it) => `number ${it.number}, ${it.to}`).join('; ')}. Say drop number and the one you mean.`);
    item = hits[0]!;
  }
  const label = `number ${item.number}, ${item.to}`;
  return {
    kind: 'READY',
    runOnCommand: true,
    spoken: `Drop ${label} from the outreach batch? Say go ahead.`,
    binding: `${b.batchId}:${item.itemId}`,
    execute: async () => dropExactly(ctx, b.batchId, item!.itemId, label),
  };
}

function planWhyHeld(ctx: Ctx, name: string): RoutePlan {
  const b = buildOutboundSnapshot(ctx.tenantId).batch;
  if (!b) return answer('There is no outreach batch for today, so nobody was held out of one.');
  const q = squash(name);
  const inBatch = b.items.find((it) => squash(it.contactKey).includes(q) || squash(it.to).includes(q));
  const hits = b.screenedOut.filter((h) => squash(h.contactKey).includes(q) || squash(h.address ?? '').includes(q));
  const who = (h: { contactKey: string; address: string | null }): string => h.address ?? h.contactKey;
  if (!hits.length) {
    return answer(inBatch
      ? `${name} is not held out: ${inBatch.to} is number ${inBatch.number} in today's batch.`
      : `I don't see ${name} among the ${plural(b.screenedOut.length, 'contact', 'contacts')} held out of today's batch.`);
  }
  if (hits.length === 1) return answer(`${who(hits[0]!)} was held out because ${heldReasonInWords(hits[0]!.reason)}.`);
  return answer(`${hits.length} held-out contacts match ${name}: ${hits.slice(0, 3).map((h) => `${who(h)}, because ${heldReasonInWords(h.reason)}`).join('; ')}.`);
}

function planStop(ctx: Ctx): RoutePlan {
  return {
    kind: 'READY',
    runOnCommand: true,
    spoken: 'Stop outbound now? Your queue is kept. Say go ahead.',
    execute: async () => {
      const after = stopOutbound(ctx.tenantId, ctx.userId, 'voice');
      if (after.state === 'TRIPPED') return { executed: true, spoken: `Outbound is already stopped: it tripped because ${after.reason}. Your queue is kept. Say re-arm outreach when you want it back.` };
      return { executed: true, spoken: "Outbound is stopped. Your queue is kept. Say stop the revenue workflow to pause the CRM's campaigns too." };
    },
  };
}

const notSetUp = (missing: string[], tail: string): string => `I can't arm outbound until it is set up. Still missing: ${missing.join(', ')}. ${tail}`;

/** Arm only while the reason read back is still the reason (after a trip, armOutbound checks it as the readback too). */
function rearmExactly(ctx: Ctx, readback: string): RouteExecution {
  const now = getOutboundControl(ctx.tenantId);
  if (now.state === 'ARMED') return { executed: false, spoken: 'Outbound is already armed. Nothing changed.' };
  const changed = { executed: false, spoken: 'The reason outbound stopped has changed since I read it to you. Nothing was re-armed. Say re-arm outreach to hear it again.' };
  if (now.reason.trim() !== readback.trim()) return changed;
  const missing = getOutboundConfig(ctx.tenantId).missing;
  if (missing.length) return { executed: false, spoken: notSetUp(missing, 'Nothing was re-armed.') };
  try {
    armOutbound(ctx.tenantId, ctx.userId, readback);
  } catch (error) {
    if (/\bARM_READBACK_MISMATCH\b/.test(errorText(error))) return changed;
    return { executed: false, spoken: `I could not re-arm outbound (${errorText(error)}). Nothing was re-armed.` };
  }
  return { executed: true, spoken: 'Outbound is armed. The morning batch will wait for your approval; nothing is sent without it.' };
}

function planRearm(ctx: Ctx): RoutePlan {
  if (ctx.confirmedBinding !== undefined) {
    const readback = ctx.confirmedBinding;
    return { kind: 'READY', spoken: 'Re-arming outbound.', binding: readback, execute: async () => rearmExactly(ctx, readback) };
  }
  const control = getOutboundControl(ctx.tenantId);
  if (control.state === 'ARMED') return answer('Outbound is already armed.');
  const missing = getOutboundConfig(ctx.tenantId).missing;
  if (missing.length) return answer(notSetUp(missing, 'Nothing was changed.'));
  const spoken = control.state === 'TRIPPED'
    ? `Outbound tripped: ${control.reason}. Re-arm it anyway? Say go ahead.`
    : `Outbound is stopped: ${control.reason}. Re-arm it? Say go ahead.`;
  return { kind: 'READY', spoken, binding: control.reason, execute: async () => rearmExactly(ctx, control.reason) };
}

/**
 * "Stop the revenue workflow" when no CRM is connected: there are no CRM campaigns to pause, but Solomon's own
 * outbound still stops, on the command itself (safety-increasing). With a CRM, route-dispatch's governed CRM
 * write stops local outbound first and then the CRM's workflow.
 */
export function planRevenueStopWithoutCrm(ctx: Ctx): RoutePlan {
  return {
    kind: 'READY',
    runOnCommand: true,
    spoken: "Stop outbound now? The CRM isn't connected, so there are no CRM campaigns to pause. Say go ahead.",
    execute: async () => {
      const before = getOutboundControl(ctx.tenantId);
      if (before.state === 'TRIPPED') return { executed: true, spoken: `Outbound is already stopped: it tripped because ${before.reason}. The CRM isn't connected, so there were no CRM campaigns to pause. Your queue is kept.` };
      if (before.state === 'ARMED') stopOutbound(ctx.tenantId, ctx.userId, 'voice (stop the revenue workflow)');
      return { executed: true, spoken: "Outbound is stopped; the CRM isn't connected, so there were no CRM campaigns to pause. Your queue is kept." };
    },
  };
}

/**
 * A stop said in the same breath as a "no" to a pending proposal ("never mind, stop outbound", "don't send
 * anything, stop outreach now"): the "no" cancels the proposal, and the stop still runs (stopping is always safe).
 * Returns what to say, or null when the words carry no outreach stop.
 */
export function stopOutboundIfSaid(ctx: Pick<Ctx, 'tenantId' | 'userId'>, transcript: string): string | null {
  if (parseOutreachCommand(transcript)?.kind !== 'outreach-stop') return null;
  const after = stopOutbound(ctx.tenantId, ctx.userId, 'voice');
  return after.state === 'TRIPPED'
    ? `Outbound is already stopped: it tripped because ${after.reason}. Your queue is kept.`
    : 'Outbound is stopped. Your queue is kept.';
}

/** The plan for one outreach command. Local only: no CRM, no network. */
export function planOutreach(ctx: Ctx, cmd: OutreachCommand): RoutePlan {
  switch (cmd.kind) {
    case 'outreach-show': return planShow(ctx);
    case 'outreach-send-all': return planSendAll(ctx, cmd.bare);
    case 'outreach-drop': return planDrop(ctx, cmd);
    case 'outreach-why-held': return planWhyHeld(ctx, cmd.name);
    case 'outreach-stop': return planStop(ctx);
    case 'outreach-rearm': return planRearm(ctx);
    default: return answer("I didn't catch an outreach command in that.");
  }
}
