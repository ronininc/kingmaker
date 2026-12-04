// PER-CONTACT STYLE PROFILE BUILDER — learns how the operator texts EACH person from their OWN
// outbound Messages history (is_from_me=1), deterministically: statistics first, never a model
// (8GB doctrine — and the local small model's scaffold-echo failure mode makes a phrasing pass a
// known hazard; see the echo guard in intelligence/informational-engine.ts).
//
// PRIVACY INVARIANT: a profile holds statistics + short fragments only (greeting/signoff tokens,
// n-grams each ≤32 chars, max 12). Full message bodies are read transiently and NEVER stored.
//
// Access pattern is the exact one imessage-inbound-watcher proved: sqlite3 -readonly on the
// mode=ro URI (live WAL honored), hex(attributedBody) because `text` is NULL on Ventura+, and the
// honest AUTH_DENIED state (macOS TCC) that names the operator's exact fix.

import { homedir } from 'node:os';
import { join } from 'node:path';
import { execFileRunner, type ExecRunner } from './mac-device-actuator.js';
import { probeMessagesAccess, decodeAttributedBodyHex, type MessagesAccessState } from './imessage-inbound-watcher.js';
import { getGovernanceStorage } from '../storage/db.js';
import { normalizeTenantId } from './tenant-context.js';
import { logger } from '../utils/logging.js';

const CHAT_DB = join(homedir(), 'Library', 'Messages', 'chat.db');
const DB_URI = `file:${CHAT_DB}?mode=ro`;
const FIELD_SEP = '␟'; // unit-separator stand-in — never appears in message text

const MAX_CONTACTS = 50; // top contacts by recent outbound volume
const MAX_MESSAGES_PER_CONTACT = 200; // most recent per contact
const MAX_PHRASE_LEN = 32;
const MAX_PHRASES = 12;
const FREQUENCY_FLOOR = 0.25; // greeting/signoff must open/close ≥25% of messages
const MIN_SAMPLES = 5; // below this a profile is too thin to style from

export interface StyleProfile {
  tenantId: string;
  contactHandle: string;
  sampleCount: number;
  avgLength: number;
  medianLength: number;
  emojiRate: number;
  exclamationRate: number;
  lowercaseStart: number;
  greeting: string | null;
  signoff: string | null;
  commonPhrases: string[];
  lastBuiltAt: string;
}

export interface StyleBuildResult {
  state: MessagesAccessState;
  detail: string;
  contactsProfiled: number;
  messagesRead: number;
}

// ── Deterministic extractors (pure — probe-testable on fixture corpora) ──────────────────────

/** Unicode emoji detection: pictographic characters, excluding plain digits/#/* (which carry the
 *  Extended_Pictographic-adjacent keycap base but are ordinary text). */
const EMOJI_RE = /\p{Extended_Pictographic}/u;

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'so', 'to', 'of', 'in', 'on', 'at', 'for', 'is',
  'it', 'be', 'as', 'do', 'me', 'my', 'we', 'he', 'she', 'you', 'your', 'i', 'am', 'are', 'was',
  'that', 'this', 'with', 'not', 'its', 'im', 'ill', 'ive', 'u', 'ur',
]);

function tokenize(message: string): string[] {
  return message
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .split(/\s+/)
    .map((token) => token.replace(/^'+|'+$/g, ''))
    .filter((token) => token.length > 0);
}

function median(sorted: number[]): number {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Most common entry when it clears the frequency floor (deterministic tie-break: alphabetical). */
function dominantToken(tokens: string[], total: number): string | null {
  if (total === 0) return null;
  const counts = new Map<string, number>();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
  const top = ranked[0];
  if (!top) return null;
  return top[1] / total >= FREQUENCY_FLOOR && top[1] >= 2 ? top[0] : null;
}

/** Extract one contact's style statistics from their outbound message bodies. Pure + deterministic:
 *  the same corpus always yields the same profile fields. Bodies are consumed here and discarded —
 *  only stats and ≤32-char fragments leave this function. */
export function extractStyleStats(messages: string[]): Omit<StyleProfile, 'tenantId' | 'contactHandle' | 'lastBuiltAt'> {
  const bodies = messages.map((message) => message.trim()).filter((message) => message.length > 0);
  const count = bodies.length;
  if (count === 0) {
    return { sampleCount: 0, avgLength: 0, medianLength: 0, emojiRate: 0, exclamationRate: 0, lowercaseStart: 0, greeting: null, signoff: null, commonPhrases: [] };
  }
  const lengths = bodies.map((body) => body.length);
  const avgLength = lengths.reduce((sum, length) => sum + length, 0) / count;
  const medianLength = median([...lengths].sort((left, right) => left - right));
  const emojiRate = bodies.filter((body) => EMOJI_RE.test(body)).length / count;
  const exclamationRate = bodies.filter((body) => body.includes('!')).length / count;

  // Lowercase-start: of messages that BEGIN with a letter, how many begin lowercase.
  const letterStarts = bodies.filter((body) => /^\p{L}/u.test(body));
  const lowercaseStart = letterStarts.length === 0 ? 0
    : letterStarts.filter((body) => /^\p{Ll}/u.test(body)).length / letterStarts.length;

  // Greeting = dominant opening token; signoff = dominant closing token (frequency floor ≥25%).
  const openers: string[] = [];
  const closers: string[] = [];
  for (const body of bodies) {
    const tokens = tokenize(body);
    const first = tokens[0];
    const last = tokens[tokens.length - 1];
    if (first && first.length <= 16) openers.push(first);
    if (last && last.length <= 16 && tokens.length >= 2) closers.push(last);
  }
  const greeting = dominantToken(openers, count);
  const rawSignoff = dominantToken(closers, count);
  // A signoff identical to the greeting (e.g. "ok" both opening and closing terse texts) carries
  // no closing signal — drop it rather than double-weave one token.
  const signoff = rawSignoff && rawSignoff !== greeting ? rawSignoff : null;

  // Common phrases: top bigrams/trigrams by count, stopword-filtered (an n-gram made ENTIRELY of
  // stopwords is noise), each ≤32 chars, cap 12. Deterministic order: count desc, then alpha.
  const ngramCounts = new Map<string, number>();
  for (const body of bodies) {
    const tokens = tokenize(body);
    for (let size = 2; size <= 3; size += 1) {
      for (let start = 0; start + size <= tokens.length; start += 1) {
        const gram = tokens.slice(start, start + size);
        if (gram.every((token) => STOPWORDS.has(token))) continue;
        const phrase = gram.join(' ');
        if (phrase.length > MAX_PHRASE_LEN) continue;
        ngramCounts.set(phrase, (ngramCounts.get(phrase) ?? 0) + 1);
      }
    }
  }
  const commonPhrases = [...ngramCounts.entries()]
    .filter(([, phraseCount]) => phraseCount >= 2)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, MAX_PHRASES)
    .map(([phrase]) => phrase);

  return { sampleCount: count, avgLength, medianLength, emojiRate, exclamationRate, lowercaseStart, greeting, signoff, commonPhrases };
}

// ── chat.db read + persistence ───────────────────────────────────────────────────────────────

/** Build (or rebuild) style profiles for the top contacts by recent outbound volume.
 *  Honest states: AUTH_DENIED/UNAVAILABLE return 0 profiles WITH the operator's exact fix in
 *  `detail` — never a silent empty result. Bounded: last ~10k outbound rows scanned, top 50
 *  contacts, last 200 messages each. */
export async function buildStyleProfiles(
  tenantIdValue: string,
  opts: { runner?: ExecRunner; maxContacts?: number; maxMessagesPerContact?: number } = {},
): Promise<StyleBuildResult> {
  const tenantId = normalizeTenantId(tenantIdValue);
  const runner = opts.runner ?? execFileRunner;
  const maxContacts = Math.max(1, Math.min(opts.maxContacts ?? MAX_CONTACTS, 200));
  const maxPerContact = Math.max(1, Math.min(opts.maxMessagesPerContact ?? MAX_MESSAGES_PER_CONTACT, 500));

  const access = await probeMessagesAccess(runner);
  if (access.state !== 'READABLE') {
    return { state: access.state, detail: access.detail, contactsProfiled: 0, messagesRead: 0 };
  }

  // Most recent outbound rows, newest first; newlines flattened in SQL so one row = one line.
  // h.id is NULL for group-chat sends with no single handle — those are per-GROUP voice, not
  // per-CONTACT style, so they are excluded at the source.
  const query =
    `SELECT h.id || '${FIELD_SEP}' || ` +
    `replace(replace(COALESCE(m.text, ''), char(10), ' '), char(13), ' ') || '${FIELD_SEP}' || ` +
    `COALESCE(hex(m.attributedBody), '') ` +
    `FROM message m JOIN handle h ON m.handle_id = h.ROWID ` +
    `WHERE m.is_from_me = 1 AND h.id IS NOT NULL ` +
    `ORDER BY m.ROWID DESC LIMIT 10000;`;
  const result = await runner.run('sqlite3', ['-readonly', DB_URI, query], { timeoutMs: 20_000 });
  if (result.code !== 0) {
    return { state: 'UNAVAILABLE', detail: result.stderr.trim().slice(0, 200) || `sqlite3 exit ${result.code}`, contactsProfiled: 0, messagesRead: 0 };
  }

  // Group by handle, newest-first order preserved; cap per contact; take top N by volume.
  const byHandle = new Map<string, string[]>();
  let messagesRead = 0;
  for (const line of result.stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(FIELD_SEP);
    if (parts.length < 3) continue; // a malformed/split row is skipped, never guessed at
    const handle = parts[0]!.trim();
    if (!handle) continue;
    const body = (parts[1] ?? '').trim() || decodeAttributedBodyHex(parts[2] ?? '');
    if (!body) continue;
    const bucket = byHandle.get(handle) ?? [];
    if (bucket.length >= maxPerContact) continue;
    bucket.push(body);
    byHandle.set(handle, bucket);
    messagesRead += 1;
  }
  const topContacts = [...byHandle.entries()]
    .sort((left, right) => right[1].length - left[1].length || left[0].localeCompare(right[0]))
    .slice(0, maxContacts);

  const lastBuiltAt = new Date().toISOString();
  let contactsProfiled = 0;
  getGovernanceStorage().write('styleProfiles.rebuild', (db) => {
    const upsert = db.prepare(
      `INSERT INTO comms_style_profiles (tenantId, contactHandle, sampleCount, avgLength, medianLength, emojiRate, exclamationRate, lowercaseStart, greeting, signoff, commonPhrases, lastBuiltAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(tenantId, contactHandle) DO UPDATE SET
         sampleCount=excluded.sampleCount, avgLength=excluded.avgLength, medianLength=excluded.medianLength,
         emojiRate=excluded.emojiRate, exclamationRate=excluded.exclamationRate, lowercaseStart=excluded.lowercaseStart,
         greeting=excluded.greeting, signoff=excluded.signoff, commonPhrases=excluded.commonPhrases, lastBuiltAt=excluded.lastBuiltAt`,
    );
    for (const [handle, bodies] of topContacts) {
      const stats = extractStyleStats(bodies);
      if (stats.sampleCount === 0) continue;
      upsert.run(
        tenantId, handle.slice(0, 160), stats.sampleCount, stats.avgLength, stats.medianLength,
        stats.emojiRate, stats.exclamationRate, stats.lowercaseStart, stats.greeting, stats.signoff,
        JSON.stringify(stats.commonPhrases), lastBuiltAt,
      );
      contactsProfiled += 1;
    }
  });
  logger.info('style-profiles', `built ${contactsProfiled} contact style profile(s) from ${messagesRead} outbound message(s)`);
  return { state: 'READABLE', detail: `${contactsProfiled} contact(s) profiled from ${messagesRead} outbound message(s)`, contactsProfiled, messagesRead };
}

/** Read one contact's profile; null when none exists or the sample is too thin to style from. */
export function getStyleProfile(tenantIdValue: string, contactHandle: string): StyleProfile | null {
  const tenantId = normalizeTenantId(tenantIdValue);
  const row = getGovernanceStorage().read('styleProfiles.get', (db) =>
    db.prepare('SELECT * FROM comms_style_profiles WHERE tenantId = ? AND contactHandle = ?')
      .get(tenantId, String(contactHandle).slice(0, 160)) as (Omit<StyleProfile, 'commonPhrases'> & { commonPhrases: string }) | undefined);
  if (!row || row.sampleCount < MIN_SAMPLES) return null;
  let commonPhrases: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.commonPhrases);
    if (Array.isArray(parsed)) commonPhrases = parsed.filter((phrase): phrase is string => typeof phrase === 'string').slice(0, MAX_PHRASES);
  } catch { commonPhrases = []; }
  return { ...row, commonPhrases };
}

/** All profiles for a tenant (status/report surfaces). */
export function listStyleProfiles(tenantIdValue: string, limit = 100): Array<Pick<StyleProfile, 'contactHandle' | 'sampleCount' | 'lastBuiltAt'>> {
  const tenantId = normalizeTenantId(tenantIdValue);
  return getGovernanceStorage().read('styleProfiles.list', (db) =>
    db.prepare('SELECT contactHandle, sampleCount, lastBuiltAt FROM comms_style_profiles WHERE tenantId = ? ORDER BY sampleCount DESC LIMIT ?')
      .all(tenantId, Math.max(1, Math.min(limit, 500))) as Array<Pick<StyleProfile, 'contactHandle' | 'sampleCount' | 'lastBuiltAt'>>);
}
