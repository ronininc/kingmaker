// Shared, deterministic text helpers for the WP2 agent (task detection + grammar). No model, no I/O.
import { createHash } from 'node:crypto';
import { normalizeUtterance } from '../contracts.js';

/** Leading politeness / address the grammar and the detector both ignore. */
const POLITE_PREFIXES: RegExp[] = [
  /^(?:(?:hey|ok|okay|hi)[,\s]+)?solomon[,:.!\s]+/i,
  /^(?:hey|ok|okay)[,\s]+(?=\w)/i,
  /^please[,\s]+/i,
  /^(?:can|could|would|will)\s+(?:you|u)\s+(?:please\s+)?(?:kindly\s+)?/i,
  /^would\s+you\s+mind\s+/i,
  /^i\s+(?:need|want|would\s+like)\s+you\s+to\s+/i,
  /^i'?d\s+like\s+you\s+to\s+/i,
  /^let'?s\s+/i,
  /^go\s+ahead\s+and\s+/i,
  /^(?:just|quickly|now)\s+/i,
];
const POLITE_SUFFIX = /(?:[,\s]+(?:please|for me|now|thanks|thank you|right now|real quick))+$/i;

export interface Stripped { text: string; polite: boolean }

/** Strip politeness prefixes/suffixes and trailing punctuation, keeping the original casing of the rest. */
export function stripPoliteness(raw: string): Stripped {
  let text = String(raw ?? '').normalize('NFKC').replace(/[‘’ʼ]/g, "'").replace(/\s+/g, ' ').trim().replace(/[.!?…]+$/u, '').trim();
  let polite = false;
  for (let guard = 0; guard < 6; guard += 1) {
    const before = text;
    for (const re of POLITE_PREFIXES) {
      if (re.test(text)) {
        if (/^(?:can|could|would|will)\s|^would\s+you\s+mind|^i\s|^i'd|^please/i.test(text)) polite = true;
        text = text.replace(re, '').trim();
      }
    }
    if (text === before) break;
  }
  text = text.replace(POLITE_SUFFIX, '').replace(/[.!?,;:…]+$/u, '').trim();
  return { text, polite };
}

/** Lowercase word list (contract normalizer: punctuation → spaces, apostrophes kept). */
export function words(text: string): string[] {
  return normalizeUtterance(text).split(' ').filter(Boolean);
}

/**
 * Split on " and then " / " then " / " and " (and ", then"), never inside double or curly quotes.
 * Returns [text] when there is nothing to split.
 */
export function splitSteps(text: string): string[] {
  const parts: string[] = [];
  let buf = '';
  let quote: string | null = null;
  const src = String(text ?? '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]!;
    if (quote) {
      buf += ch;
      if ((quote === '"' && ch === '"') || (quote === '“' && ch === '”')) quote = null;
      continue;
    }
    if (ch === '"' || ch === '“') { quote = ch; buf += ch; continue; }
    const rest = src.slice(i);
    const m = /^(?:,\s*|\s+)(?:and\s+then|then|and)\s+/i.exec(rest);
    if (m && buf.trim()) { parts.push(buf.trim()); buf = ''; i += m[0].length - 1; continue; }
    buf += ch;
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts.length ? parts : [String(text ?? '').trim()];
}

const NUMBER_WORDS: Record<string, number> = {
  zero: 0, one: 1, once: 1, two: 2, twice: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
};
export function parseSmallNumber(token: string | undefined): number | null {
  if (!token) return null;
  const t = token.toLowerCase().trim();
  if (/^\d{1,3}$/.test(t)) return Number(t);
  return t in NUMBER_WORDS ? NUMBER_WORDS[t]! : null;
}

export function sha256(text: string): string { return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex'); }

/** A masked preview (≤ 80 chars) safe for logs and run views: emails, URLs, phone numbers and long digit runs masked. */
export function maskedPreview(text: string, max = 80): string {
  const masked = String(text ?? '')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/\bhttps?:\/\/\S+/gi, '[url]')
    .replace(/\+?\d[\d\s().-]{6,}\d/g, '[number]')
    .replace(/\s+/g, ' ')
    .trim();
  return masked.length > max ? `${masked.slice(0, max - 1)}…` : masked;
}

/** Clamp untrusted/free text for a spoken summary: one line, no quotes that could fake a reply, ≤ max chars. */
export function clampForSpeech(text: unknown, max = 60): string {
  const s = String(text ?? '').replace(/[\r\n\t]+/g, ' ').replace(/["“”]/g, "'").replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
