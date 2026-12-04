// THE BRIEFING — "what do we got going on" → a spoken status brief (operator build order, 2026-10-03).
//
// The owner asks in plain language; Solomon answers OUT LOUD in under ~30 seconds — revenue across the
// engines since the last brief, new leads, one content highlight — and closes with a welcome-home sign-off.
// While it speaks, the Machine board shows each figure at the moment it is said (BriefingMachine).
//
// THE RULES THIS MODULE ENFORCES (non-negotiable):
//   · REAL NUMBERS ONLY. Every figure comes from a live read made for THIS brief. A read that answered
//     "nothing" is said plainly ("no new leads since 7 AM"); a read that FAILED drops its line — it is
//     never estimated, rounded into existence, or filled from a fixture.
//   · EVIDENCE BEFORE SPEECH. Every spoken segment carries the card that shows its evidence (label, figure,
//     source, read time). A segment without a card cannot be built — the type makes it impossible.
//   · READ-AND-ASK. The brief proposes nothing, sends nothing and moves no money. It only reads.
//   · The NAME it signs with is the assistant identity (host config), never a hardcoded one; the owner's
//     name comes from the host (SOLOMON_OWNER_NAME) and is simply left out when not set.
//
// Pure functions only — intent, window, composition. The live reads + audit live in status-brief-reader.ts.

import { resolveAssistantIdentity } from './assistant-identity.js';

/** "Good evening" … "since 7 AM this morning" — the window the brief covers, stated out loud. */
export interface BriefWindow {
  startMs: number;
  endMs: number;
  /** Where the start came from: the previous brief's audit record, or the start of the local day. */
  basis: 'last-brief' | 'start-of-day';
  /** Spoken: "since 7 AM this morning" / "so far today". */
  spokenLabel: string;
  /** Shown: "Since 7:00 AM today (America/Phoenix)". */
  displayLabel: string;
  tz: string;
}

export type BriefEngineState = 'running' | 'stopped' | 'not_connected' | 'error';

export interface BriefEngineRead {
  id: string;
  label: string;
  state: BriefEngineState;
  /** Cents received in the window. NULL = no data (not connected / not reported) — never treated as 0. */
  revenueSinceCents: number | null;
  ordersSince: number | null;
  source: string;
  note?: string;
}

/** The CRM's cumulative "revenue received" (situation_report) — used only when no per-engine read exists. */
export interface BriefCumulativeRevenue {
  nowCents: number;
  payments: number;
  /** The total recorded by the previous brief (its audit record), or null on a first brief. */
  baselineCents: number | null;
  baselineAt: string | null;
}

export interface BriefRevenueRead {
  /** Per-engine reads (owner_brief). Empty when the CRM does not expose per-engine revenue yet. */
  engines: BriefEngineRead[];
  cumulative: BriefCumulativeRevenue | null;
  source: string;
  asOf: string;
}

export interface BriefLeadsRead {
  count: number;
  /** TRUE when the read hit its page cap, so the count is a floor ("at least 100"). */
  atLeast: boolean;
  bySource: Array<{ source: string; n: number }>;
  newest: Array<{ name: string; source: string | null; createdAt: string }>;
  source: string;
  asOf: string;
}

export interface BriefContentPost {
  platform: string;
  kind: string;
  caption: string;
  url: string | null;
  postedAt: string | null;
  views: number | null;
  engagement: number | null;
  avgViews: number | null;
  avgEngagement: number | null;
  sampleSize: number | null;
}

export interface BriefContentRead {
  connected: boolean;
  /** Why there is nothing to show: no account is connected, or the CRM does not report content at all. */
  unavailable?: 'no-account' | 'not-supported';
  latest: BriefContentPost | null;
  note?: string;
  source: string;
  asOf: string;
}

/** A live read: the value, or WHY it could not load (that line is then dropped, never faked). */
export type BriefRead<T> = { ok: true; value: T } | { ok: false; reason: string; source: string };

export interface StatusBriefInputs {
  /** The window the opening states. */
  window: BriefWindow;
  /** A figure measured over a different window — its last good read was older than the opening's — speaks its
   *  own ("since yesterday at 9:15 PM") so the line never claims the opening's window. Absent = the opening's. */
  figureWindows?: Partial<Record<'revenue' | 'leads', BriefWindow>>;
  /** False when the owner's CRM is not connected at all — said once, plainly, with how to connect. */
  crmConnected: boolean;
  connectHint?: string;
  revenue: BriefRead<BriefRevenueRead>;
  leads: BriefRead<BriefLeadsRead>;
  content: BriefRead<BriefContentRead>;
  /** New inbound DMs by channel (the local comms ledger; crm-dm-bridge.ts). Absent = no DM segment. */
  dms?: { line: string; total: number; rows: BriefCardRow[] };
  ownerName: string | null;
  assistantName: string;
  nowMs: number;
  tz: string;
  briefId: string;
}

export interface BriefCardRow { label: string; value: string }

/** What the board shows while a segment is spoken. Every spoken figure appears in `figure` or `rows`. */
export interface BriefCard {
  label: string;
  figure: string | null;
  detail: string;
  rows: BriefCardRow[];
  source: string;
  asOf: string;
  tone: 'neutral' | 'ok' | 'alert';
}

export type BriefSegmentKey = 'opening' | 'revenue' | 'leads' | 'content' | 'dms' | 'not-connected' | 'nothing-loaded' | 'signoff';

export interface BriefSegment {
  key: BriefSegmentKey;
  /** Exactly what is spoken for this segment — one cue on the desktop voice, one narration line in the app. */
  spoken: string;
  card: BriefCard;
}

export interface StatusBrief {
  kind: 'status-brief';
  id: string;
  window: { startAt: string; endAt: string; basis: BriefWindow['basis']; spoken: string; display: string; tz: string };
  segments: BriefSegment[];
  /** The whole brief as one string (the segments joined) — the displayed/audited answer text. */
  spoken: string;
  /** Lines that were NOT spoken because their read failed — shown dimmed on the board, never voiced. */
  dropped: Array<{ key: BriefSegmentKey; reason: string; source: string }>;
  ownerName: string | null;
  assistantName: string;
  composedAt: string;
  /** Rough speaking time at ~150 words/minute — the build order caps the brief near 30 s. */
  estimatedSeconds: number;
  /** Set by the reader once the brief's audit record is written. */
  audit?: { eventId: string; hash: string; at: string } | null;
}

// ── Intent ────────────────────────────────────────────────────────────────────────────────────────

// Address prefixes ("yo solomon,", "hey mia") never defeat the anchors. The name is whatever the host
// configured: after a greeting word any one name is the address; without one, a leading word is stripped
// only when a comma marks it as an address or it is the assistant's own configured name.
const GREETING_ADDRESS = /^(?:yo|hey|ok|okay|hi|hello)\s+[a-z][a-z'-]{1,20}\s*,?\s*/;
const COMMA_ADDRESS = /^[a-z][a-z'-]{1,20}\s*,\s*/;
const COURTESY = /^(?:please\s+|can you\s+|could you\s+|would you\s+)?/;

function stripAddress(c: string): string {
  if (GREETING_ADDRESS.test(c)) return c.replace(GREETING_ADDRESS, '');
  if (COMMA_ADDRESS.test(c)) return c.replace(COMMA_ADDRESS, '');
  const names = new Set(['solomon', ...resolveAssistantIdentity().aliases.map((a) => a.toLowerCase())]);
  const [first, ...rest] = c.split(' ');
  return first && names.has(first) && rest.length ? rest.join(' ') : c;
}

const BRIEF_PATTERNS: RegExp[] = [
  // what do we got going on · what've we got going on · whats going on · what do we have going on today
  /^(?:so\s+)?what(?:'?s|\s+is|\s+do|\s+did|'?ve|\s+have)?(?:\s+(?:we|you|ya))?(?:\s+(?:got|have|has|had))?\s+going\s+on(?:\s+(?:today|tonight|right now|now|here|lately))?$/,
  // brief me · give me the brief · give me a briefing · status brief · morning/evening brief
  /^(?:brief me|debrief me)(?:\s+(?:up|in|on everything))?$/,
  /^(?:give|read)\s+me\s+(?:the|a|my|your)?\s*(?:status\s+)?(?:brief|briefing|rundown|run down|sitrep)$/,
  /^(?:(?:the|a|my)\s+)?(?:status|evening|morning|daily)\s+(?:brief|briefing|rundown)(?:\s+please)?$/,
  // while I was away · what happened while i was out · what did i miss (while i was gone)
  /^(?:what(?:'?s|\s+has)?\s+happened\s+)?while\s+i\s+(?:was|were)\s+(?:away|out|gone)$/,
  /^what\s+did\s+i\s+miss(?:\s+while\s+i\s+(?:was|were)\s+(?:away|out|gone))?$/,
  /^anything\s+(?:new|happen)\s+while\s+i\s+(?:was|were)\s+(?:away|out|gone)$/,
  /^fill\s+me\s+in(?:\s+on\s+(?:everything|the business|today))?$/,
  // what came in · what's come in · what messages came in · what dms came in today
  /^what(?:'?s|\s+has)?\s+(?:new\s+)?(?:(?:messages|dms|texts)\s+)?(?:came|come)\s+in(?:\s+(?:today|tonight|lately|while i was (?:away|out|gone)))?$/,
];

function normalizeUtterance(raw: string): string {
  const c = String(raw ?? '')
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/[.!?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return stripAddress(c)
    .replace(COURTESY, '')
    .replace(/[,]+/g, '')
    .replace(/\s+please$/, '')
    .trim();
}

/**
 * True when the WHOLE utterance asks for the status brief. Anchored, so "what's going on with Valley
 * Titans", "what's going on in the news" and "brief me on the Clover contract" stay with their own lanes.
 */
export function isStatusBriefQuestion(raw: string): boolean {
  const c = normalizeUtterance(raw);
  if (!c || c.length > 80) return false;
  return BRIEF_PATTERNS.some((pattern) => pattern.test(c));
}

// ── Window ────────────────────────────────────────────────────────────────────────────────────────

interface LocalParts { year: number; month: number; day: number; hour: number; minute: number; weekday: string }

function localParts(ms: number, tz: string): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'long', hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { year: Number(get('year')), month: Number(get('month')), day: Number(get('day')), hour: Number(get('hour')) % 24, minute: Number(get('minute')), weekday: get('weekday') };
}

/** Days since the Unix epoch of a LOCAL calendar date — compares calendar days, not 24h spans. */
function localDayNumber(p: LocalParts): number { return Math.floor(Date.UTC(p.year, p.month - 1, p.day) / 86_400_000); }

/** Epoch ms of the local midnight that starts `ms`'s day in `tz`. */
export function startOfLocalDay(ms: number, tz: string): number {
  const p = localParts(ms, tz);
  const localAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  const offset = localAsUtc - Math.floor(ms / 60_000) * 60_000;
  return Date.UTC(p.year, p.month - 1, p.day) - offset;
}

function clock(p: LocalParts): string {
  const h12 = p.hour % 12 === 0 ? 12 : p.hour % 12;
  const ampm = p.hour < 12 ? 'AM' : 'PM';
  return p.minute === 0 ? `${h12} ${ampm}` : `${h12}:${String(p.minute).padStart(2, '0')} ${ampm}`;
}

function partOfDay(hour: number): 'morning' | 'afternoon' | 'evening' | 'night' {
  if (hour < 5) return 'night';
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  return 'evening';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** The longest window a brief will ever cover; an older last brief is clamped to this. */
export const MAX_BRIEF_WINDOW_MS = 7 * 86_400_000;

/**
 * The window "while you were away": from the previous brief (its audit record) to now; with no previous
 * brief, from the start of today. Spoken the way a person says it — "since 7 AM this morning",
 * "since yesterday at 9:15 PM", "since Tuesday at 6 PM".
 */
export function resolveBriefWindow(input: { nowMs: number; tz: string; lastBriefAtMs: number | null }): BriefWindow {
  const { nowMs, tz } = input;
  const dayStart = startOfLocalDay(nowMs, tz);
  // A previous brief recorded in this same millisecond — or "after" now, when the clock stepped back — is still
  // the previous brief: the window is empty, never reset to the whole day while its baseline is still in use.
  const last = input.lastBriefAtMs != null && Number.isFinite(input.lastBriefAtMs) ? Math.min(input.lastBriefAtMs, nowMs) : null;
  if (last == null) {
    return { startMs: dayStart, endMs: nowMs, basis: 'start-of-day', spokenLabel: 'so far today', displayLabel: `Today since midnight (${tz})`, tz };
  }
  const startMs = Math.max(last, nowMs - MAX_BRIEF_WINDOW_MS);
  const s = localParts(startMs, tz);
  const n = localParts(nowMs, tz);
  const daysAgo = localDayNumber(n) - localDayNumber(s);
  const at = clock(s);
  let spokenLabel: string;
  let displayLabel: string;
  if (nowMs - startMs < 60 * 60_000) {
    const minutes = Math.max(1, Math.round((nowMs - startMs) / 60_000));
    spokenLabel = `in the last ${minutes} minute${minutes === 1 ? '' : 's'}`;
    displayLabel = `Since ${at} today (${tz})`;
  } else if (daysAgo === 0) {
    const pod = partOfDay(s.hour);
    spokenLabel = pod === 'night' ? `since ${at} last night` : `since ${at} this ${pod}`;
    displayLabel = `Since ${at} today (${tz})`;
  } else if (daysAgo === 1) {
    spokenLabel = `since yesterday at ${at}`;
    displayLabel = `Since yesterday ${at} (${tz})`;
  } else if (daysAgo < 7) {
    spokenLabel = `since ${s.weekday} at ${at}`;
    displayLabel = `Since ${s.weekday} ${at} (${tz})`;
  } else {
    spokenLabel = `since ${MONTHS[s.month - 1]} ${s.day}`;
    displayLabel = `Since ${MONTHS[s.month - 1]} ${s.day}, ${at} (${tz})`;
  }
  return { startMs, endMs: nowMs, basis: 'last-brief', spokenLabel, displayLabel, tz };
}

// ── Formatting (exact — a figure is never rounded into existence) ──────────────────────────────

/** $11,847 / $11,847.50 / -$40 — exact cents, whole dollars only when there are no cents. */
export function formatUsd(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100).toLocaleString('en-US');
  const rem = abs % 100;
  return `${sign}$${dollars}${rem ? `.${String(rem).padStart(2, '0')}` : ''}`;
}

function formatCount(n: number): string { return Math.round(n).toLocaleString('en-US'); }

function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

function iso(ms: number): string { return new Date(ms).toISOString(); }

function readTime(asOf: string, tz: string): string {
  const ms = Date.parse(asOf);
  if (!Number.isFinite(ms)) return asOf;
  return `read ${clock(localParts(ms, tz))}`;
}

// ── Composition ───────────────────────────────────────────────────────────────────────────────

/** `window` is the one this figure was measured over; `scope` names it when it is not the opening's. */
function revenueSegment(read: BriefRevenueRead, window: BriefWindow, scope: string): BriefSegment | null {
  const asOf = readTime(read.asOf, window.tz);
  const reporting = read.engines.filter((e) => e.revenueSinceCents != null && (e.state === 'running' || e.state === 'stopped'));
  const silent = read.engines.filter((e) => e.revenueSinceCents == null || e.state === 'not_connected' || e.state === 'error');
  const stopped = read.engines.filter((e) => e.state === 'stopped');
  if (reporting.length) {
    const total = reporting.reduce((sum, e) => sum + (e.revenueSinceCents ?? 0), 0);
    const earners = [...reporting].filter((e) => (e.revenueSinceCents ?? 0) > 0).sort((a, b) => (b.revenueSinceCents ?? 0) - (a.revenueSinceCents ?? 0));
    let spoken: string;
    if (total > 0) {
      const named = earners.slice(0, 2).map((e) => `${formatUsd(e.revenueSinceCents ?? 0)} from ${e.label}`);
      const rest = earners.slice(2).reduce((sum, e) => sum + (e.revenueSinceCents ?? 0), 0);
      const parts = rest > 0 ? [...named, `${formatUsd(rest)} from the rest`] : named;
      spoken = earners.length === 1
        ? `The engines brought in ${formatUsd(total)}${scope}, all of it from ${earners[0]!.label}.`
        : `The engines brought in ${formatUsd(total)}${scope}: ${listNames(parts)}.`;
    } else {
      spoken = `No revenue movement on ${reporting.length === 1 ? reporting[0]!.label : `the ${reporting.length} engines reporting`} ${window.spokenLabel}.`;
    }
    if (stopped.length) spoken += ` ${listNames(stopped.slice(0, 2).map((e) => e.label))} ${stopped.length === 1 ? 'is' : 'are'} not running.`;
    if (silent.length) {
      spoken += silent.length <= 2
        ? ` ${listNames(silent.map((e) => e.label))} ${silent.length === 1 ? "isn't" : "aren't"} reporting, so ${silent.length === 1 ? "it's" : "they're"} not counted.`
        : ` ${silent.length} engines aren't reporting, so they're not counted.`;
    }
    const rows: BriefCardRow[] = read.engines.map((e) => ({
      label: e.label,
      value: e.revenueSinceCents == null
        ? (e.state === 'not_connected' ? 'not connected' : e.state === 'error' ? 'read failed' : 'no data')
        : `${formatUsd(e.revenueSinceCents)}${e.ordersSince != null ? ` · ${formatCount(e.ordersSince)} order${e.ordersSince === 1 ? '' : 's'}` : ''}${e.state === 'stopped' ? ' · stopped' : ''}`,
    }));
    return {
      key: 'revenue',
      spoken,
      card: {
        label: 'Revenue · all engines',
        figure: formatUsd(total),
        detail: `${window.displayLabel} · ${reporting.length} of ${read.engines.length} engines reporting`,
        rows,
        source: read.source,
        asOf,
        tone: stopped.length ? 'alert' : total > 0 ? 'ok' : 'neutral',
      },
    };
  }
  const cumulative = read.cumulative;
  if (!cumulative) return null;
  const now = formatUsd(cumulative.nowCents);
  const rows: BriefCardRow[] = [
    { label: 'Received to date', value: now },
    { label: 'Payments to date', value: formatCount(cumulative.payments) },
  ];
  let spoken: string;
  let figure: string;
  let tone: BriefCard['tone'] = 'neutral';
  if (cumulative.baselineCents == null) {
    spoken = `Revenue received to date stands at ${now}. I have no earlier total to compare, so I'll report the change from here.`;
    figure = now;
  } else {
    const delta = cumulative.nowCents - cumulative.baselineCents;
    rows.unshift({ label: 'At your last brief', value: formatUsd(cumulative.baselineCents) });
    if (delta > 0) {
      spoken = `We brought in ${formatUsd(delta)} ${window.spokenLabel}, for ${now} received to date.`;
      figure = `+${formatUsd(delta)}`;
      tone = 'ok';
    } else if (delta === 0) {
      spoken = `No new revenue received ${window.spokenLabel}. The total holds at ${now}.`;
      figure = formatUsd(0);
    } else {
      spoken = `Revenue received moved from ${formatUsd(cumulative.baselineCents)} to ${now} ${window.spokenLabel}. That's down ${formatUsd(-delta)}.`;
      figure = `-${formatUsd(-delta)}`;
      tone = 'alert';
    }
  }
  return {
    key: 'revenue',
    spoken,
    card: {
      label: 'Revenue received · CRM total',
      figure,
      detail: `${window.displayLabel} · per-engine revenue is not reported by the CRM yet`,
      rows,
      source: read.source,
      asOf: readTime(read.asOf, window.tz),
      tone,
    },
  };
}

function leadsSegment(read: BriefLeadsRead, window: BriefWindow, scope: string): BriefSegment {
  const rows: BriefCardRow[] = [
    ...read.bySource.slice(0, 4).map((s) => ({ label: s.source, value: formatCount(s.n) })),
    ...read.newest.slice(0, 3).map((l) => ({ label: 'Newest', value: `${l.name}${l.source ? ` · ${l.source}` : ''}` })),
  ];
  const card = (figure: string, tone: BriefCard['tone']): BriefCard => ({
    label: 'New leads · pipeline',
    figure,
    detail: window.displayLabel,
    rows,
    source: read.source,
    asOf: readTime(read.asOf, window.tz),
    tone,
  });
  if (read.count === 0) return { key: 'leads', spoken: `No new leads ${window.spokenLabel}.`, card: card('0', 'neutral') };
  const countWords = `${read.atLeast ? 'at least ' : ''}${formatCount(read.count)} new lead${read.count === 1 ? '' : 's'}`;
  const attributed = read.bySource.filter((s) => s.source !== 'unattributed').slice(0, 2);
  const sources = attributed.length
    ? ` — ${listNames(attributed.map((s) => `${formatCount(s.n)} from ${s.source}`))}`
    : '';
  return {
    key: 'leads',
    spoken: `We added ${countWords} to the pipeline${scope}${sources}.`,
    card: card(`${read.atLeast ? '≥' : ''}${formatCount(read.count)}`, 'ok'),
  };
}

function contentSegment(read: BriefContentRead, window: BriefWindow): BriefSegment {
  const asOf = readTime(read.asOf, window.tz);
  if (!read.connected || !read.latest) {
    return {
      key: 'content',
      spoken: read.connected
        ? 'No new posts to report on content.'
        : read.unavailable === 'no-account'
          ? "I can't see content performance yet — no account is connected."
          : "I can't see content performance from here yet.",
      card: { label: 'Content · latest post', figure: null, detail: read.note ?? (read.connected ? 'No post found' : 'No content account connected'), rows: [], source: read.source, asOf, tone: 'neutral' },
    };
  }
  const p = read.latest;
  const noun = p.kind && p.kind !== 'post' ? p.kind : 'post';
  const rows: BriefCardRow[] = [];
  if (p.views != null) rows.push({ label: 'Views', value: formatCount(p.views) });
  if (p.avgViews != null) rows.push({ label: `Average views${p.sampleSize ? ` (last ${p.sampleSize})` : ''}`, value: formatCount(p.avgViews) });
  if (p.engagement != null) rows.push({ label: 'Engagement', value: formatCount(p.engagement) });
  if (p.avgEngagement != null) rows.push({ label: 'Average engagement', value: formatCount(p.avgEngagement) });
  let spoken: string;
  let figure: string | null = null;
  let tone: BriefCard['tone'] = 'neutral';
  const comparable = p.views != null && p.avgViews != null && p.avgViews > 0 && (p.sampleSize ?? 0) >= 3;
  if (p.views == null) {
    spoken = `Your latest ${p.platform} ${noun} is up, but views aren't reported yet.`;
  } else if (comparable) {
    const ratio = p.views / (p.avgViews as number);
    const multiple = ratio >= 10 ? Math.round(ratio).toString() : ratio.toFixed(1).replace(/\.0$/, '');
    figure = formatCount(p.views);
    if (ratio >= 1.5) { spoken = `Your latest ${p.platform} ${noun} is at ${formatCount(p.views)} views — ${multiple} times your average.`; tone = 'ok'; }
    else if (ratio >= 0.8) spoken = `Your latest ${p.platform} ${noun} is at ${formatCount(p.views)} views, right around your average of ${formatCount(p.avgViews as number)}.`;
    else { spoken = `Your latest ${p.platform} ${noun} is at ${formatCount(p.views)} views, under your average of ${formatCount(p.avgViews as number)}.`; tone = 'alert'; }
  } else {
    figure = formatCount(p.views);
    spoken = `Your latest ${p.platform} ${noun} is at ${formatCount(p.views)} views.`;
  }
  return {
    key: 'content',
    spoken,
    card: { label: `Content · latest ${p.platform} ${noun}`, figure, detail: p.caption ? p.caption.slice(0, 140) : (p.url ?? ''), rows, source: read.source, asOf, tone },
  };
}

function greetingFor(hour: number): string {
  const pod = partOfDay(hour);
  return pod === 'morning' ? 'Good morning' : pod === 'afternoon' ? 'Good afternoon' : 'Good evening';
}

/** Words per minute the duration estimate assumes (Kokoro at the default rate). */
const WORDS_PER_MINUTE = 150;

/** Compose the brief from live reads. Pure: same inputs → same brief. */
export function composeStatusBrief(input: StatusBriefInputs): StatusBrief {
  const { window, tz } = input;
  const revenueWindow = input.figureWindows?.revenue ?? window;
  const leadsWindow = input.figureWindows?.leads ?? window;
  const scope = (w: BriefWindow): string => (w.spokenLabel === window.spokenLabel ? '' : ` ${w.spokenLabel}`);
  const now = localParts(input.nowMs, tz);
  const name = input.ownerName?.trim() || null;
  const nowLabel = readTime(iso(input.nowMs), tz);
  const segments: BriefSegment[] = [];
  const dropped: StatusBrief['dropped'] = [];

  segments.push({
    key: 'opening',
    spoken: `${greetingFor(now.hour)}${name ? `, ${name}` : ''}. Here's where things stand ${window.spokenLabel}.`,
    card: {
      label: 'Status brief',
      figure: null,
      detail: window.displayLabel,
      rows: [{ label: 'Window', value: window.basis === 'last-brief' ? 'Since your last brief' : 'Since the start of today' }],
      source: `${input.assistantName} · local agent belt`,
      asOf: nowLabel,
      tone: 'neutral',
    },
  });

  if (!input.crmConnected) {
    segments.push({
      key: 'not-connected',
      spoken: "I'm not connected to your CRM, so I can't see revenue, leads or content yet.",
      card: { label: 'CRM not connected', figure: null, detail: input.connectHint ?? 'Connect the CRM to enable the brief.', rows: [], source: 'Connector state', asOf: nowLabel, tone: 'alert' },
    });
  } else {
    const data: BriefSegment[] = [];
    if (input.revenue.ok) {
      const seg = revenueSegment(input.revenue.value, revenueWindow, scope(revenueWindow));
      if (seg) data.push(seg);
      else dropped.push({ key: 'revenue', reason: 'The CRM returned no revenue fields', source: input.revenue.value.source });
    } else dropped.push({ key: 'revenue', reason: input.revenue.reason, source: input.revenue.source });
    if (input.leads.ok) data.push(leadsSegment(input.leads.value, leadsWindow, scope(leadsWindow)));
    else dropped.push({ key: 'leads', reason: input.leads.reason, source: input.leads.source });
    if (input.content.ok) data.push(contentSegment(input.content.value, window));
    else dropped.push({ key: 'content', reason: input.content.reason, source: input.content.source });
    if (data.length) segments.push(...data);
    else {
      segments.push({
        key: 'nothing-loaded',
        spoken: "I couldn't reach the engines or the CRM just now, so I have nothing I can stand behind yet.",
        card: { label: 'Nothing loaded', figure: null, detail: dropped.map((d) => `${d.key}: ${d.reason}`).join(' · ').slice(0, 240), rows: [], source: 'Live reads', asOf: nowLabel, tone: 'alert' },
      });
    }
  }

  if (input.dms) {
    segments.push({
      key: 'dms',
      spoken: input.dms.line,
      card: { label: 'Messages · new DMs', figure: String(input.dms.total), detail: 'iMessage, WhatsApp and Instagram · replies stay drafts', rows: input.dms.rows, source: 'Comms ledger', asOf: nowLabel, tone: 'neutral' },
    });
  }

  const home = now.hour >= 17 || now.hour < 4;
  segments.push({
    key: 'signoff',
    spoken: `${home ? 'Welcome home' : 'Welcome back'}${name ? `, ${name}` : ''}.`,
    card: { label: input.assistantName, figure: null, detail: 'Read-only brief · nothing was sent or changed', rows: [], source: 'Governed pipeline · audit trail', asOf: nowLabel, tone: 'neutral' },
  });

  const spoken = segments.map((s) => s.spoken).join(' ');
  const words = spoken.split(/\s+/).filter(Boolean).length;
  return {
    kind: 'status-brief',
    id: input.briefId,
    window: { startAt: iso(window.startMs), endAt: iso(window.endMs), basis: window.basis, spoken: window.spokenLabel, display: window.displayLabel, tz },
    segments,
    spoken,
    dropped,
    ownerName: name,
    assistantName: input.assistantName,
    composedAt: iso(input.nowMs),
    estimatedSeconds: Math.round((words / WORDS_PER_MINUTE) * 60),
  };
}

/** The line spoken to a voice the owner gate did not recognise — no read is made, nothing private is said. */
export function statusBriefWithheldLine(): string {
  return "I keep the business brief for your voice, and I didn't recognise it just now. Say it again, or type it, and I'll brief you.";
}

/** The line for an ask that does not come from the owner's account (a guest, a customer, a program with no owner session) —
 *  no read is made, nothing private is said. */
export function statusBriefOwnerOnlyLine(): string {
  return "The business brief is only for the owner's account. Sign in as the owner and ask again.";
}
