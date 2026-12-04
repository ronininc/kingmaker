// STYLE-AWARE ACK DRAFTING — the interim ack adapted to how the operator ACTUALLY texts this
// contact, purely deterministically from the stored style profile (statistics + short fragments;
// never a model pass — small-model phrasing has a known scaffold-echo failure mode, and the 8GB
// doctrine is statistics first).
//
// HONESTY INVARIANT: every variant still identifies Solomon — a styled ack never impersonates the
// operator as having personally replied. Drafts are QUEUED, never auto-sent (autonomy gate).
// NO profile (or a too-thin one) → null, so callers fall back to the fixed interimAckDraft().

import { getStyleProfile, type StyleProfile } from './style-profile-builder.js';

const MAX_DRAFT_CHARS = 300;

export interface StyledAckDraft {
  text: string;
  styled: boolean;
  /** Human-readable provenance for the report: what the styling was grounded in. */
  basis: string;
}

type Register = 'casual' | 'terse' | 'formal' | 'neutral';

/** Deterministic register classification from the profile's statistics alone. */
export function classifyRegister(profile: StyleProfile): Register {
  if (profile.avgLength <= 25) return 'terse';
  if (profile.avgLength <= 70 && (profile.lowercaseStart >= 0.5 || profile.emojiRate >= 0.3)) return 'casual';
  if (profile.avgLength >= 100 && profile.lowercaseStart < 0.3) return 'formal';
  return 'neutral';
}

const GREETING_WORDS = new Set(['hey', 'hi', 'hello', 'yo', 'hola', 'morning', 'howdy', 'sup']);

function greetingPrefix(profile: StyleProfile): string {
  if (!profile.greeting || !GREETING_WORDS.has(profile.greeting)) return '';
  return `${profile.greeting} — `;
}

function signoffSuffix(profile: StyleProfile): string {
  if (!profile.signoff) return '';
  // Only weave a signoff that reads as a closer, not a stray content word.
  const closers = new Set(['thanks', 'thx', 'cheers', 'best', 'gracias', 'later', 'soon', 'ty']);
  return closers.has(profile.signoff) ? ` ${profile.signoff}!` : '';
}

/** Compose the interim ack in the operator's register with THIS contact. Pure given a profile —
 *  exported so probes can drive it with fixture profiles directly. */
export function composeStyledAck(profile: StyleProfile): StyledAckDraft {
  const register = classifyRegister(profile);
  const emoji = profile.emojiRate > 0.3 ? ' 👍' : '';
  const bang = profile.exclamationRate > 0.5;
  const greet = greetingPrefix(profile);
  const signoff = signoffSuffix(profile);

  let text: string;
  switch (register) {
    case 'terse':
      text = `${greet}got it — robbie's tied up, solomon here. logged, he'll get back to you${emoji}`;
      break;
    case 'casual': {
      const punct = bang ? '!' : '.';
      text = `${greet}got your message${punct} robbie's tied up right now — solomon here, it's logged and he'll get back to you soon${emoji}${signoff}`;
      break;
    }
    case 'formal':
      text = `${greet ? greet.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase()) : ''}Got your message — Robbie is tied up at the moment. This is Solomon, his assistant: your message is logged and being handled, and he will follow up with you shortly.${signoff}`;
      break;
    case 'neutral':
    default:
      text = `${greet}Got your message — Robbie's tied up right now. Solomon here: it's logged and being handled, he'll follow up shortly.${emoji}${signoff}`;
      break;
  }
  // Casual/terse registers with a strong lowercase habit keep the lowercase start; otherwise the
  // draft leads with a capital, matching the operator's own habit with this contact.
  if (profile.lowercaseStart < 0.5) text = text.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
  text = text.slice(0, MAX_DRAFT_CHARS);

  const basis =
    `styled from your history with this contact — ${profile.sampleCount} msgs, ` +
    `avg ${Math.round(profile.avgLength)} chars, ${register}` +
    ` (lowercase ${Math.round(profile.lowercaseStart * 100)}%, emoji ${Math.round(profile.emojiRate * 100)}%)`;
  return { text, styled: true, basis };
}

/** The entry point callers use: profile lookup + composition. Returns null when no usable profile
 *  exists so the caller falls back to the fixed template — never a fabricated style. */
export function styleAwareAckDraft(tenantId: string, contactHandle: string): StyledAckDraft | null {
  let profile: StyleProfile | null = null;
  try {
    profile = getStyleProfile(tenantId, contactHandle);
  } catch {
    return null; // a broken profile read must never block the ack path — fall back to the template
  }
  if (!profile) return null;
  return composeStyledAck(profile);
}
