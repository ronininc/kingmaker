// MERCHANT WRITE VOICE COMMAND — a spoken Clover menu change, parsed
// DETERMINISTICALLY into a typed, snapshot-verified write and routed through the
// governed write lane.
//
// This is the voice front of the clover-write-lane. It never invents a write: a
// spoken command becomes exactly one typed CloverWriteOperation resolved against
// the menu snapshot Solomon last read, or it refuses and says why. The parse is
// deliberately narrow (like the showcase lane) — a wrong guess here changes a
// real price on a real register.
//
// SEPARATION OF DUTIES is enforced against REAL authenticated principals, never a
// convenient literal. The initiating principal (`requestedBy`) is threaded through
// from the caller — the authenticated identity that actually spoke/initiated the
// command — and the operator's confirming "yes" is the APPROVAL (approvedBy = the
// authenticated approver). authorizeCloverWrite() compares those two identities.
//
// HONEST LIMIT (permission doc SOLOMON_HERMES_PERMISSION_ARCHITECTURE.md §4.2):
// the OLD code hardcoded `requestedBy:'solomon-voice'` so it could never equal the
// operator — SoD "passed" automatically on every voice write, which is a cosmetic
// (forgeable) control, not a real one. That literal is removed. Under a single
// loopback->ROOT identity there is exactly one principal, so requester == approver
// and the SoD check FAILS CLOSED: SoD is structurally impossible in single-operator
// mode and is NOT claimed as satisfied there. True SoD requires two distinct
// PROVISIONED principals; single-operator mode relies instead on explicit
// per-action confirmation, the device evidence-square, the hash-chained ledger,
// and the release gate on irreversible/money actions. The transport still requires
// the configured connector scope and performs a fresh provider read before
// transmitting the reversible plan.

import type { CloverReadOnlySnapshot } from '../connectors/clover-readonly-connector.js';
import { findMenuItemInSnapshot } from '../connectors/clover-menu-snapshot-diff.js';
import {
  authorizeCloverWrite,
  renderWriteDiff,
  type CloverWriteOperation,
  type CloverWriteRequest,
  type CloverWriteResult,
} from '../connectors/clover-write-lane.js';

const NUMBER_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

/** Replace leading number-words with digits so "twelve dollars" -> "12 dollars". */
function wordNumbersToDigits(text: string): string {
  return text.replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[\s-](one|two|three|four|five|six|seven|eight|nine))?\b/gi, (_m, tens: string, ones?: string) => {
    const value = NUMBER_WORDS[tens.toLowerCase()] + (ones ? NUMBER_WORDS[ones.toLowerCase()] : 0);
    return String(value);
  });
}

/**
 * Parse a spoken money amount to integer cents. Handles "$12", "12 dollars",
 * "$12.50", "12.50", "12 dollars and 50 cents", and their number-word forms.
 * Returns null when it cannot be read as money — a write must never guess a price.
 */
export function parseMoneyToCents(raw: string): number | null {
  const text = wordNumbersToDigits(String(raw ?? '').toLowerCase().trim());
  const dollarsAndCents = /(?:\$\s*)?(\d+)\s*dollars?(?:\s+(?:and\s+)?(\d{1,2})\s*cents?)?/.exec(text);
  if (dollarsAndCents) {
    const dollars = Number(dollarsAndCents[1]);
    const cents = dollarsAndCents[2] ? Number(dollarsAndCents[2]) : 0;
    if (Number.isFinite(dollars) && cents < 100) return dollars * 100 + cents;
  }
  const centsOnly = /(\d+)\s*cents?\b/.exec(text);
  if (centsOnly && !/dollar/.test(text)) {
    const cents = Number(centsOnly[1]);
    if (Number.isFinite(cents)) return cents;
  }
  const decimal = /\$?\s*(\d+)\.(\d{1,2})\b/.exec(text);
  if (decimal) return Number(decimal[1]) * 100 + Number(decimal[2].padEnd(2, '0'));
  const bare = /\$\s*(\d+)\b/.exec(text);
  if (bare) return Number(bare[1]) * 100;
  return null;
}

export type MerchantWriteParse =
  | { kind: 'price'; itemLabel: string; from: string; to: string }
  | { kind: 'name'; itemLabel: string; nextName: string }
  | { kind: 'availability'; itemLabel: string; hidden: boolean };

/** Deterministic intent parse. Returns null when the transcript is not a menu write. */
export function parseMerchantWriteIntent(transcript: string): MerchantWriteParse | null {
  const text = String(transcript ?? '').trim();
  const lower = text.toLowerCase();

  // PRICE — requires an explicit "from X to Y" so the operator states the value
  // they believe is current; the lane cannot silently overwrite an unknown price.
  if (/\b(?:price|cost)\b/.test(lower) && /\bfrom\b/.test(lower) && /\bto\b/.test(lower)) {
    const m = /(?:price|cost)\s+(?:of|for|on)\s+(?:the\s+)?(.+?)\s+from\s+(.+?)\s+to\s+(.+?)\s*$/i.exec(text)
      ?? /(?:the\s+)?(.+?)\s+(?:price|cost)\s+from\s+(.+?)\s+to\s+(.+?)\s*$/i.exec(text);
    if (m) return { kind: 'price', itemLabel: cleanLabel(m[1]), from: m[2].trim(), to: m[3].trim() };
  }

  // RENAME — narrow verbs only, so "change the price..." never reads as a rename.
  const rename = /(?:rename|change the name of)\s+(?:the\s+)?(.+?)\s+(?:to|into)\s+(.+?)\s*$/i.exec(text);
  if (rename) return { kind: 'name', itemLabel: cleanLabel(rename[1]), nextName: rename[2].trim().replace(/[.?!]+$/, '') };

  // AVAILABILITY — hide / show.
  const hide = /\b(?:hide|remove|take\s+off|disable|86|eighty[\s-]?six)\b\s+(?:the\s+)?(.+?)(?:\s+(?:from|off)\s+(?:the\s+)?menu)?\s*$/i.exec(text);
  if (hide) return { kind: 'availability', itemLabel: cleanLabel(hide[1]), hidden: true };
  const show = /\b(?:show|unhide|un-?hide|re-?enable|add\s+back|put\s+back|bring\s+back)\b\s+(?:the\s+)?(.+?)(?:\s+(?:on|to|back\s+to)\s+(?:the\s+)?menu)?\s*$/i.exec(text);
  if (show) return { kind: 'availability', itemLabel: cleanLabel(show[1]), hidden: false };

  return null;
}

function cleanLabel(label: string): string {
  return String(label ?? '').trim().replace(/^(?:the|a|an)\s+/i, '').replace(/[.?!]+$/, '').trim();
}

export type MerchantWritePlan =
  | { status: 'NOT_A_WRITE' }
  | { status: 'NEEDS'; slotId: string; question: string }
  | { status: 'REFUSED'; spoken: string }
  | { status: 'READY'; operations: CloverWriteOperation[]; diff: string; spoken: string };

/**
 * Turn a spoken menu write into a typed, snapshot-verified set of operations, or
 * a refusal/needs. Resolves the item against the snapshot Solomon last read; a
 * write to an item I cannot see is refused, never guessed.
 */
export function planCloverMenuWrite(transcript: string, snapshot: CloverReadOnlySnapshot | null | undefined): MerchantWritePlan {
  const intent = parseMerchantWriteIntent(transcript);
  if (!intent) return { status: 'NOT_A_WRITE' };
  if (!snapshot) return { status: 'NEEDS', slotId: 'clover.snapshot', question: 'I need your current Clover menu before I change it. Say "read my Clover menu" and I will pull it, then repeat the change.' };

  const match = findMenuItemInSnapshot(snapshot, intent.itemLabel);
  if (match.status === 'AMBIGUOUS') return { status: 'REFUSED', spoken: `More than one menu item matches "${intent.itemLabel}". Name the exact item and I will change that one.` };
  if (match.status === 'NOT_FOUND' || !match.candidate) return { status: 'REFUSED', spoken: `I do not see "${intent.itemLabel}" on the menu I read. Nothing was changed.` };
  const item = match.candidate;
  const itemId = item.itemId;
  if (!itemId) return { status: 'REFUSED', spoken: `"${item.label}" has no Clover item id in the snapshot, so I cannot address it safely. Nothing was changed.` };

  let operation: CloverWriteOperation;
  if (intent.kind === 'price') {
    const fromCents = parseMoneyToCents(intent.from);
    const toCents = parseMoneyToCents(intent.to);
    if (fromCents === null || toCents === null) return { status: 'REFUSED', spoken: 'I could not read one of those prices. Say it like "from twelve dollars to fourteen dollars". Nothing was changed.' };
    operation = { kind: 'SET_ITEM_PRICE', itemId, expectedLabel: item.label, expectedCurrent: fromCents, next: toCents };
  } else if (intent.kind === 'name') {
    if (!intent.nextName) return { status: 'REFUSED', spoken: 'A new name cannot be blank. Nothing was changed.' };
    operation = { kind: 'SET_ITEM_NAME', itemId, expectedLabel: item.label, expectedCurrent: item.label, next: intent.nextName };
  } else {
    operation = { kind: 'SET_ITEM_AVAILABILITY', itemId, expectedLabel: item.label, expectedCurrent: item.hidden === true, next: intent.hidden };
  }

  const diff = renderWriteDiff([operation]);
  return {
    status: 'READY',
    operations: [operation],
    diff,
    spoken: `On ${snapshot.merchantName || 'your menu'}: ${diff.trim()}. Say go ahead and I will re-check Clover, then apply it through your authenticated connector if nothing changed.`,
  };
}

export interface VoiceApprover {
  /** The authenticated operator confirming — resolved from the session, never the body. */
  approverId: string;
  authMethod: 'SESSION' | 'ROOT_LOCAL' | 'SIGNED_TOKEN';
}

export function buildVoiceMerchantWriteRequest(
  operations: CloverWriteOperation[],
  snapshot: CloverReadOnlySnapshot,
  approver: VoiceApprover,
  /**
   * The REAL authenticated initiating principal, threaded through from the caller
   * (e.g. route-dispatch passes the authenticated session/loopback owner). Never a
   * literal — a literal is exactly the cosmetic-SoD defect closed here (§4.2).
   */
  requestedBy: string,
): CloverWriteRequest {
  const initiatingPrincipal = String(requestedBy ?? '').trim();
  if (!initiatingPrincipal) {
    // Fail closed: a voice write must name its authenticated initiating principal.
    // Absence is a refusal, never a default — there is deliberately NO literal fallback.
    throw new Error('AUTHENTICATED_INITIATING_PRINCIPAL_REQUIRED');
  }
  const diffPresented = renderWriteDiff(operations);
  return {
    operations,
    snapshot,
    authorization: {
      requestedBy: initiatingPrincipal,
      approvedBy: approver.approverId,
      approverAuthMethod: approver.authMethod,
      approvedAt: new Date().toISOString(),
      diffPresented,
    },
  };
}

/**
 * Authorize a confirmed voice menu write through the governed lane. The initiating
 * principal (`requestedBy`) and the approving operator (`approver`) are BOTH real
 * authenticated identities; the lane's separation-of-duties check compares them and
 * fails closed if they are the same principal (see §4.2 — single-operator mode
 * cannot satisfy SoD and does not claim to).
 */
export function authorizeVoiceMerchantWrite(
  operations: CloverWriteOperation[],
  snapshot: CloverReadOnlySnapshot,
  approver: VoiceApprover,
  requestedBy: string,
): CloverWriteResult {
  return authorizeCloverWrite(buildVoiceMerchantWriteRequest(operations, snapshot, approver, requestedBy));
}
