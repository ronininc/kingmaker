// ── REPLY COMPOSER ──────────────────────────────────────────────────────────────
// The "format" step of the read→ask→format→confirm→send loop. Deterministic: the operator
// (or an upstream model) supplies the POINTS to make + a tone; this turns them into a
// properly-formatted reply (greeting, prose body, sign-off, Re: subject). It composes text
// only — it NEVER sends, drafts to a provider, or egresses. The composed reply then goes
// THROUGH the send-gate for the operator's explicit confirmation before anything leaves.

export type ReplyTone = 'warm' | 'neutral' | 'brief' | 'formal';

export interface ReplyIntent {
  /** The things to say, in order — the operator's dictated points. At least one required. */
  points: string[];
  tone?: ReplyTone;
  /** Sign-off name, e.g. "Yordan". Omit to leave the closing unsigned. */
  signOffName?: string;
}

export interface ReplyTarget {
  toEmail: string;
  /** Recipient display/first name for the greeting. */
  toName?: string;
  /** The original subject; the reply subject becomes "Re: <subject>". */
  subject?: string;
  /** Message id being replied to, carried through for threading. */
  inReplyTo?: string;
}

export interface ComposedReply {
  to: string;
  subject: string;
  body: string;
  inReplyTo?: string;
}

function firstName(name?: string): string {
  const n = String(name ?? '').trim().split(/\s+/)[0] ?? '';
  return /^[A-Za-z][A-Za-z'-]*$/.test(n) ? n : '';
}

/** "Re: <core>" with any stacked "Re:" prefixes collapsed to one; empty subject → "". */
export function replySubject(subject?: string): string {
  const core = String(subject ?? '').replace(/^\s*(re\s*:\s*)+/i, '').trim();
  return core ? `Re: ${core}` : '';
}

function greeting(tone: ReplyTone, name: string): string {
  if (tone === 'formal') return name ? `Dear ${name},` : 'Hello,';
  if (tone === 'brief') return name ? `Hi ${name},` : '';
  return name ? `Hi ${name},` : 'Hello,'; // warm / neutral
}

function signOff(tone: ReplyTone, name?: string): string {
  const who = String(name ?? '').trim();
  const word = tone === 'formal' ? 'Regards' : tone === 'warm' ? 'Thanks' : tone === 'brief' ? '' : 'Best';
  if (!word) return who ? `— ${who}` : '';
  return who ? `${word},\n${who}` : `${word},`;
}

/** One point → one clean sentence (trimmed, capitalized, terminally punctuated). */
function sentence(point: string): string {
  const t = String(point ?? '').trim().replace(/\s+/g, ' ');
  if (!t) return '';
  const cap = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(cap) ? cap : `${cap}.`;
}

/** Format the operator's points into a confirm-ready reply. Fail-closed: throws with nothing to say. */
export function composeReply(target: ReplyTarget, intent: ReplyIntent): ComposedReply {
  const to = String(target?.toEmail ?? '').trim();
  if (!to) throw new Error('COMMS_REPLY_NO_RECIPIENT: a recipient email is required.');
  const points = (intent?.points ?? []).map(sentence).filter((s) => s.length > 0);
  if (points.length === 0) throw new Error('COMMS_REPLY_NO_POINTS: nothing to say — dictate at least one point.');

  const tone: ReplyTone = intent.tone ?? 'neutral';
  const hi = greeting(tone, firstName(target.toName));
  const bodyProse = points.join(tone === 'brief' ? ' ' : '\n');
  const close = signOff(tone, intent.signOffName);
  const body = [hi, bodyProse, close].filter((part) => part.length > 0).join('\n\n');

  return { to, subject: replySubject(target.subject), body, inReplyTo: target.inReplyTo };
}
