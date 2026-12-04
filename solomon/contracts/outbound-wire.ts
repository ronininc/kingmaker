// Ronin / Solomon — Outbound wire contract v1 (outbound slice 2, slice2-plan.md §3.1).
//
// What GET /api/outbound/snapshot and every `event: outbound` SSE frame carry. The server builds it
// (server/src/runtime/outbound/snapshot.ts, a pure read that can never trip the stop), and the app mirrors these
// interfaces verbatim in app/src/machine/outboundBatchView.ts (the app never imports contracts/). Keep both in
// step: tests/outbound-wire-contract compares their keys.
//
// The OUTREACH GRAMMAR block at the end is the one source of truth for the outreach voice phrases: the server
// grammar runs it, and the app mirrors it verbatim to decide when the Outreach board opens and stays open.
//
// Honesty rules the shape encodes: every rate is a numerator and a denominator, never a bare percentage; an
// approval is not a send (nothing here can say "sent"); the batch shown is the frozen batch, footer included.

export interface WireRate { numerator: number; denominator: number }

export interface WireReceipt {
  leadEngineRunId: string | null;
  verifierChecks: number;
  verifierCostMicros: number;
  modelCalls: number;
  expected: { basis: string; numerator: number; denominator: number } | null;
}

export interface WireItem {
  number: number; // 1-based, batch order = voice "number N"
  itemId: string;
  kind: 'FIRST_TOUCH' | 'BOOKING_REPLY';
  segmentId: string;
  campaignId: string;
  contactKey: string;
  to: string;
  mailboxId: string | null;
  plannedAt: string | null;
  subject: string;
  body: string; // frozen body, footer included
  evidence: string[];
  receipt: WireReceipt;
}

export interface WireHeld { contactKey: string; address: string | null; reason: string }

export interface OutboundSnapshotWire {
  schema: 'outbound-v1';
  generatedAt: string;
  preparedFor: string; // today in the tenant's business zone ('' when no zone is known: arming is refused then)
  configured: boolean; // an ob_config row exists; the pill hides when false
  config: { missing: string[]; mailboxes: number; segments: number; bookingLink: boolean };
  control: { state: 'ARMED' | 'STOPPED' | 'TRIPPED'; reason: string; changedBy: string; changedAt: string; armedAt: string | null };
  batch: null | {
    batchId: string;
    preparedFor: string;
    status: 'STAGED' | 'BLOCKED_COMPLIANCE' | 'APPROVED';
    manifestHash: string;
    createdAt: string;
    expiresAt: string;
    items: WireItem[];
    screenedOut: WireHeld[];
    totals: WireReceipt & { leadEngineRuns: number };
    senderIdentity: { fromName: string; postalAddress: string; unsubscribeLine: string };
    blockedWhy: string | null; // e.g. 'POSTAL ADDRESS NOT SET'
    approvedBy: string | null;
    approvedAt: string | null;
  };
  stop: {
    tripped: boolean; // control.state === 'TRIPPED'
    reason: string | null;
    bounce: WireRate; // local window since armedAt
    complaints: number;
    window: 50;
    maxBounceRate: 0.03;
    absoluteBounces: 3;
  };
  tests: Array<{
    segmentId: string;
    campaignId: string;
    status: 'ACTIVE' | 'KILLED' | 'VOLUME_REACHED';
    verdict: 'INSUFFICIENT_SAMPLE' | 'CONTINUE' | 'KILL' | 'VOLUME_REACHED';
    sent: number;
    testVolume: number;
    rule: string | null; // 'bounceRate > 3% (min 20)'
    positiveReplies: WireRate;
  }>;
  expiredYesterday: number; // items in yesterday's never-approved batch
  timezone: string | null; // the business zone (IANA) the board's times are shown in; null when none is known
  stuck: null | {
    jobId: string;
    since: string; // when the lost daily run was leased (it never finished)
    reclaimedAt: string | null; // null while it is still stuck; else when the tick rescheduled it
  };
  // Slice 3: the CRM dispatch lane for the APPROVED batch on screen (empty counts and items otherwise). Only a CRM
  // receipt carrying the provider message id counts as sent; an UNKNOWN may have been sent (check Sent).
  dispatch: {
    enabled: boolean; // this process runs the dispatch lane (SOLOMON_OUTBOUND_DISPATCH=1); false = nothing is ever sent
    lane: 'ON' | 'OFF' | 'UNKNOWN'; // the CRM lane switch at its last readout (UNKNOWN when unread or older than 15 min)
    holdReason: string | null; // why dispatch is held right now, as a code (e.g. 'SUPPRESSION_SYNC_STALE')
    // The CRM event the ingester cannot apply: the event cursor (and so dispatch, EVENTS_STALE) holds on it until it
    // can be applied or the owner skips exactly this id (POST /api/outbound/events/skip). null = nothing held.
    heldEvent: null | { id: string; kind: string | null; why: string; seq: number | null };
    counts: { pending: number; sent: number; deferred: number; refused: number; unknown: number; notSent: number };
    nextAt: string | null; // the next item's planned slot
    lastEventsAt: string | null; // the last complete pull of the CRM's event feed
    lastSuppressionSyncAt: string | null; // the last complete pull of the CRM's suppression list
    // detail: why, in words, when the code alone does not say it (the CRM's refusal reason, the exact link required)
    items: { [itemId: string]: { state: 'PENDING' | 'REQUESTED' | 'SENT' | 'DEFERRED' | 'REFUSED' | 'FAILED' | 'UNKNOWN' | 'NOT_SENT_EXPIRED' | 'HALTED'; code: string | null; detail: string | null } };
  };
}

// ── OUTREACH GRAMMAR ─────────────────────────────────────────────────────────────────────────────────────────
// The one source of truth for what the owner says about the morning outreach batch. The server's voice grammar
// (server/src/runtime/outreach-voice.ts) runs this code, and app/src/machine/outboundBatchView.ts carries a
// verbatim copy of this whole block (from the line above to the "end OUTREACH GRAMMAR" line) to decide when the
// Outreach board opens and when an answer keeps it open. tests/outbound-wire-contract fails on any difference.
// Pure: no imports, no I/O.
//
//   stop       checked FIRST, before any negation guard (stopping is always safe): a clause that is only
//              "stop / pause / halt / kill / freeze [all] [the] outreach|outbound [sending|emails|batch|queue]",
//              "stop all sending" or "stop sending outreach", with filler before it ("never mind", "please",
//              "ok") and "now / right now / today / please" after it. "kill outbound connections on port 22" and
//              "don't stop outreach" are not stops.
//   then a negation or a how-to question anywhere, or any mention of a campaign, means "not an outreach command".
//   send-all   the batch named: "[outreach|outbound] batch / emails / drafts / queue", "today's outreach", "send
//              all outreach"; or the bare whole utterance "send all", "send them all", "send all of them". Nothing
//              may follow but "now / please / for today": "send outreach to the new leads" is not a send-all.
//   drop       the bare "drop / remove number 3" (digits or one..twenty), or "... from / out of the outreach batch".
//   why-held   "why is X held out of the outreach batch"; the bare "why is X held out / back" counts only when X
//              is someone in today's batch (nameMustBeInBatch: the caller checks with outreachNameMatches).
//   rearm      "re-arm / rearm / arm outreach|outbound".
//   show       "show / open / display / pull up [me] [the|today's] outreach|outbound [batch|emails|drafts|queue]",
//              "what's in the outreach batch". Whole utterance only.
export type OutreachPhraseKind = 'outreach-show' | 'outreach-send-all' | 'outreach-drop' | 'outreach-why-held' | 'outreach-stop' | 'outreach-rearm';

export interface OutreachPhrase {
  kind: OutreachPhraseKind;
  /** A bare whole utterance ("send all", "drop number 3"): it only means the batch while the board is open. */
  bare: boolean;
  index: number | null;
  name: string | null;
  /** The bare "why is X held back": it is about outreach only when X is someone in today's batch. */
  nameMustBeInBatch: boolean;
}

export const OUTREACH_NUMBER_WORDS: Readonly<Record<string, number>> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
};

const OG_OB = '(?:outreach|outbound)';
const OG_DET = "(?:(?:the|my|our|today's|this morning's)\\s+)";
const OG_NOUN = '(?:batch|queue|emails?|drafts?)';
const OG_NUM = `(\\d{1,3}|${Object.keys(OUTREACH_NUMBER_WORDS).join('|')})`;
const OG_LEAD = "(?:(?:please|ok|okay|alright|all right|so|yes|yeah|yep|now|just|then|and|hey|can you|could you|would you|will you|go ahead and)[\\s,]+)*";
const OG_TAIL = '(?:[\\s,]+(?:please|now|right now|immediately|today|for today|for now|for me|thanks|thank you))*';
const OG_STOP_LEAD = "(?:(?:please|ok|okay|alright|all right|so|yes|yeah|yep|no|nope|now|just|then|and|but|hey|wait|actually|never ?mind|forget it|can you|could you|would you|will you|i want you to|i need you to|go ahead and)[\\s,]+)*";

/** Every phrase pattern, as regex source (case-insensitive, matched against normalizeOutreachUtterance). */
export const OUTREACH_PHRASES = {
  stopClause: `^${OG_STOP_LEAD}(?:(?:stop|pause|halt|kill|freeze)\\s+(?:all\\s+)?${OG_DET}?${OG_OB}(?:\\s+(?:sending|emails?|batch(?:es)?|queue))?|stop\\s+all\\s+sending|stop\\s+sending\\s+(?:all\\s+)?${OG_DET}?${OG_OB}(?:\\s+emails?)?)${OG_TAIL}$`,
  clauseBreak: '\\s*[,;:]\\s*|\\s+(?:and then|then|but|and|so)\\s+',
  negation: "\\b(?:don't|dont|do not|never|not yet)\\b",
  howTo: '\\b(?:how\\s+(?:do|does|should|would|can|to)|what\\s+does\\s+it\\s+mean\\s+to|what\\s+is\\s+(?:a|an|the)\\s+way\\s+to|explain\\s+how)\\b',
  campaign: '\\bcampaigns?\\b',
  sendAllBare: `^${OG_LEAD}(?:send\\s+(?:them\\s+|'em\\s+)?all|send\\s+all\\s+of\\s+them)${OG_TAIL}$`,
  sendAllBatch: `^${OG_LEAD}(?:send|approve|sign\\s+off\\s+on)\\s+(?:all\\s+(?:of\\s+)?)?${OG_DET}?${OG_OB}\\s+${OG_NOUN}${OG_TAIL}$`,
  sendAllToday: `^${OG_LEAD}(?:send|approve|sign\\s+off\\s+on)\\s+(?:all\\s+(?:of\\s+)?)?(?:today's|this morning's)\\s+${OG_OB}${OG_TAIL}$`,
  sendAllOutreach: `^${OG_LEAD}send\\s+all\\s+(?:of\\s+)?(?:(?:the|my|our)\\s+)?${OG_OB}${OG_TAIL}$`,
  dropBare: `^${OG_LEAD}(?:drop|remove|delete|cut)\\s+(?:number\\s+|no\\.?\\s*|#\\s*)${OG_NUM}${OG_TAIL}$`,
  dropIndex: `^${OG_LEAD}(?:drop|remove|delete|cut|take)\\s+(?:number\\s+|no\\.?\\s*|#\\s*)?${OG_NUM}\\s+(?:out\\s+of|from)\\s+${OG_DET}?${OG_OB}\\s+(?:batch|queue)${OG_TAIL}$`,
  dropName: `^${OG_LEAD}(?:(?:drop|remove|delete|cut)\\s+(.+?)\\s+from|take\\s+(.+?)\\s+out\\s+of)\\s+${OG_DET}?${OG_OB}\\s+(?:batch|queue)${OG_TAIL}$`,
  whyHeldInBatch: `^why\\s+(?:is|was|were|are)\\s+(.+?)\\s+(?:being\\s+)?(?:held|kept|left)\\s+(?:out|back)\\s+(?:of|from)\\s+${OG_DET}?${OG_OB}(?:\\s+(?:batch|queue))?$`,
  whyHeldBare: '^why\\s+(?:is|was|were|are)\\s+(.+?)\\s+(?:being\\s+)?held\\s+(?:out|back)$',
  rearm: `^${OG_LEAD}(?:re-?\\s?arm|arm)\\s+(?:the\\s+)?${OG_OB}(?:\\s+again)?${OG_TAIL}$`,
  show: `^${OG_LEAD}(?:show|open|display|pull\\s+up|bring\\s+up|let\\s+me\\s+see)(?:\\s+me)?\\s+${OG_DET}?${OG_OB}(?:\\s+${OG_NOUN})?(?:\\s+(?:for\\s+today|today))?${OG_TAIL}$`,
  showWhatsIn: `^what(?:'s|\\s+is)\\s+in\\s+${OG_DET}?${OG_OB}(?:\\s+(?:batch|queue))?(?:\\s+(?:for\\s+today|today))?$`,
} as const;

const OG_RX: { [K in keyof typeof OUTREACH_PHRASES]: RegExp } = Object.fromEntries(
  Object.entries(OUTREACH_PHRASES).map(([key, source]) => [key, new RegExp(source, 'i')]),
) as { [K in keyof typeof OUTREACH_PHRASES]: RegExp };

/** Straight quotes, one space; a leading "hey Solomon," and trailing punctuation removed. Case is kept (names). */
export function normalizeOutreachUtterance(text: unknown): string {
  return String(text ?? '').replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim()
    .replace(/^(?:(?:hey|ok|okay)\s+)?solomon[,:]?\s+/i, '').replace(/[\s.!?]+$/, '').trim();
}

/** Does a spoken name match one of the batch's contacts? Letters and digits only, so "Bravo Plumbing" ~ "bravoplumbing.example". */
export function outreachNameMatches(name: string | null, candidates: ReadonlyArray<string | null | undefined>): boolean {
  const squash = (v: unknown): string => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const q = squash(name);
  return q.length >= 2 && candidates.some((c) => squash(c).includes(q));
}

function ogNumber(raw: string | undefined): number | null {
  const n = raw === undefined ? NaN : /^\d+$/.test(raw) ? Number(raw) : OUTREACH_NUMBER_WORDS[raw.toLowerCase()] ?? NaN;
  return Number.isInteger(n) && n >= 1 ? n : null;
}

function ogName(raw: string | undefined): string | null {
  const name = String(raw ?? '').replace(/^(?:the|number)\s+/i, '').replace(/'s$/i, '').trim();
  return name && name.length <= 80 ? name : null;
}

const ogPhrase = (kind: OutreachPhraseKind, o: Partial<Omit<OutreachPhrase, 'kind'>> = {}): OutreachPhrase =>
  ({ kind, bare: o.bare ?? false, index: o.index ?? null, name: o.name ?? null, nameMustBeInBatch: o.nameMustBeInBatch ?? false });

/** The outreach command this utterance is, or null. */
export function matchOutreachPhrase(text: unknown): OutreachPhrase | null {
  const t = normalizeOutreachUtterance(text);
  if (!t) return null;
  // A stop is always safe, so it is looked for first, clause by clause, before any negation guard.
  if (t.split(OG_RX.clauseBreak).some((clause) => OG_RX.stopClause.test(clause.trim()))) return ogPhrase('outreach-stop');
  if (OG_RX.negation.test(t) || OG_RX.howTo.test(t) || OG_RX.campaign.test(t)) return null;
  let m: RegExpExecArray | null;
  if (OG_RX.sendAllBare.test(t)) return ogPhrase('outreach-send-all', { bare: true });
  if ((m = OG_RX.dropBare.exec(t))) { const index = ogNumber(m[1]); if (index) return ogPhrase('outreach-drop', { bare: true, index }); }
  if ((m = OG_RX.dropIndex.exec(t))) { const index = ogNumber(m[1]); if (index) return ogPhrase('outreach-drop', { index }); }
  if ((m = OG_RX.dropName.exec(t))) {
    const raw = m[1] ?? m[2];
    const index = ogNumber(String(raw ?? '').replace(/^(?:number\s+|no\.?\s*|#\s*)/i, ''));
    if (index) return ogPhrase('outreach-drop', { index });
    const name = ogName(raw);
    if (name) return ogPhrase('outreach-drop', { name });
  }
  if ((m = OG_RX.whyHeldInBatch.exec(t))) { const name = ogName(m[1]); if (name) return ogPhrase('outreach-why-held', { name }); }
  if ((m = OG_RX.whyHeldBare.exec(t))) { const name = ogName(m[1]); if (name) return ogPhrase('outreach-why-held', { name, nameMustBeInBatch: true }); }
  if (OG_RX.rearm.test(t)) return ogPhrase('outreach-rearm');
  if (OG_RX.sendAllBatch.test(t) || OG_RX.sendAllToday.test(t) || OG_RX.sendAllOutreach.test(t)) return ogPhrase('outreach-send-all');
  if (OG_RX.show.test(t) || OG_RX.showWhatsIn.test(t)) return ogPhrase('outreach-show');
  return null;
}
// ── end OUTREACH GRAMMAR ─────────────────────────────────────────────────────────────────────────────────────
