// MORNING BRIEFING — turns a ranked inbox (from comms-triage) into ONE plain spoken line
// I read to the operator first thing: what needs them, named plainly, in words a
// five-year-old could follow. It is SPEAK-ONLY — it never sends, drafts, or mutates
// anything. Two hard rules keep it safe to say out loud:
//   1) NEVER read an email address or an id aloud — use the sender's name, or a plain
//      "someone". (See stripUnspeakable + describeSender.)
//   2) NEVER invent a sender or a subject — everything spoken comes from the real item.
// Style matches plain-system-status.ts: short, no jargon, honest when there is nothing.

import { normalizeSpokenText } from './voice-text-normalize.js';
import type { PrioritizedInbox, TriagedItem } from './comms-triage.js';
import { describeSender } from './comms-triage.js';

export interface BriefingOptions {
  /** How many messages to name out loud before saying "and N more". Default 3. */
  maxNamed?: number;
  /** A short greeting to lead with. Default "Good morning." Pass "" to skip. */
  greeting?: string;
}

const DEFAULT_MAX_NAMED = 3;

/** "a" | "a and b" | "a, b, and c" — the same plain joiner style as plain-system-status. */
function joinPlain(items: string[]): string {
  const list = items.filter((s) => s && s.trim().length > 0);
  if (list.length === 0) return '';
  if (list.length === 1) return list[0];
  if (list.length === 2) return `${list[0]} and ${list[1]}`;
  return `${list.slice(0, -1).join(', ')}, and ${list[list.length - 1]}`;
}

/** Belt-and-braces: strip anything that reads like an email address or a long id token so
 *  it can never be spoken, even if it slipped into a subject or a display name. */
function stripUnspeakable(value: string): string {
  return value
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '') // email addresses
    .replace(/\b[0-9a-f]{12,}\b/gi, '')           // long hex/id blobs
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** A short, speakable subject clause, or '' when there is nothing safe/real to say. */
function speakableSubject(item: TriagedItem): string {
  const cleaned = stripUnspeakable(normalizeSpokenText(item.subject));
  if (!cleaned) return '';
  const words = cleaned.split(/\s+/).slice(0, 8).join(' ');
  return words;
}

/** How we name one message out loud: "<name>" or "<name> about <short subject>". */
function nameItem(item: TriagedItem): string {
  const who = stripUnspeakable(describeSender(item)) || 'someone';
  const subject = speakableSubject(item);
  return subject ? `${who} about ${subject}` : who;
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

/**
 * Compose the spoken morning briefing. Pure and deterministic. Leads with the count that
 * needs the operator first, names the top few (capped), and is honestly quiet when nothing
 * needs them.
 */
export function composeMorningBriefing(prioritized: PrioritizedInbox, opts: BriefingOptions = {}): string {
  const greeting = opts.greeting === undefined ? 'Good morning.' : opts.greeting.trim();
  const maxNamed = Number.isFinite(opts.maxNamed) && (opts.maxNamed as number) > 0
    ? Math.floor(opts.maxNamed as number)
    : DEFAULT_MAX_NAMED;

  const items = Array.isArray(prioritized?.items) ? prioritized.items : [];
  const counts = prioritized?.counts ?? { high: 0, medium: 0, low: 0, total: items.length, unread: 0 };
  const high = items.filter((i) => i.priority === 'high');
  const medium = items.filter((i) => i.priority === 'medium');
  const needsYou = high.length + medium.length;

  const lead = greeting ? `${greeting} ` : '';

  // Honest empty / nothing-needs-you.
  if (counts.total === 0) {
    return finish(`${lead}Your inbox is quiet — nothing needs you right now.`);
  }
  if (needsYou === 0) {
    const total = counts.total;
    return finish(`${lead}Nothing needs you right now — just ${total} ${plural(total, 'message', 'messages')} that can wait.`);
  }

  const parts: string[] = [];

  // Lead with what needs them first.
  if (high.length > 0) {
    parts.push(`${lead}${high.length} ${plural(high.length, 'message needs', 'messages need')} you first.`);
    parts.push(nameList(high, maxNamed, 'It is', 'They are'));
    if (medium.length > 0) {
      parts.push(`Then ${medium.length} more ${plural(medium.length, 'is', 'are')} worth a look.`);
    }
  } else {
    // No high, but some medium.
    parts.push(`${lead}${medium.length} ${plural(medium.length, 'message is', 'messages are')} worth a look.`);
    parts.push(nameList(medium, maxNamed, 'It is', 'They are'));
  }

  // Close with the quiet remainder, if any.
  if (counts.low > 0) {
    parts.push(`The other ${counts.low} can wait.`);
  }

  return finish(parts.join(' '));
}

/** Name up to `cap` items, then "and N more". `singular`/`plural` open the clause. */
function nameList(items: TriagedItem[], cap: number, singular: string, pluralOpen: string): string {
  if (items.length === 0) return '';
  const named = items.slice(0, cap).map(nameItem);
  const remaining = items.length - named.length;
  const opener = items.length === 1 ? singular : pluralOpen;
  if (remaining > 0) {
    return `${opener} from ${joinPlain(named)}, and ${remaining} more.`;
  }
  return `${opener} from ${joinPlain(named)}.`;
}

function finish(line: string): string {
  return normalizeSpokenText(line);
}
