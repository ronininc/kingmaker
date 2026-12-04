// SHORT MESSAGE DRAFTS — "draft a text to Jared Cook letting him know the site update is ready" is
// written HERE, locally, and shown to the operator. Nothing is sent.
//
// Measured 2026-09-23 (sbench comms run): that request matched the delegation lane's draft-comms
// pattern, which proposes handing ANY drafting to Claude — a one-line text the same as "draft my
// twelve email replies" — with confidence 0 and no draft. Declining ("do it yourself") had nowhere to
// go: localRouteForDelegatedProduction maps only build/generate-code, and no local component drafted
// prose from an intent at all.
//
// Scope is deliberately narrow: ONE message to ONE named person with a short stated purpose. Bulk or
// long writing ("draft my emails", "reply to all my messages", a proposal) still goes to the delegation
// lane. The draft is local-only (no cloud escalation — it is personal content) and falls back to a
// deterministic phrasing if the local model is unavailable or returns something unusable. Sending
// stays where it was: a separate, confirmed step on the governed send lanes.

import { runReasoningWithFallback, type ReasoningResult } from './inference/reasoning-router.js';
import { getInstalledOllamaModels } from './ollama-local-provider.js';

/** Drafting reads as the operator's own voice, so it gets a stronger local model than the 0.6b voice
 *  classifier when one is installed (measured: 0.6b wrote "I just let you know the site is updated"). */
export function pickDraftModel(installed: string[], env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.SOLOMON_DRAFT_MODEL?.trim()) return env.SOLOMON_DRAFT_MODEL.trim();
  return ['qwen3:1.7b', 'qwen3.5:2b', 'qwen3:4b'].find((m) => installed.includes(m));
}

export type DraftChannel = 'text' | 'email' | 'message' | 'dm';

export interface ShortDraftRequest {
  channel: DraftChannel;
  recipient: string;
  /** What the message must say, as the operator phrased it — "letting him know the site is ready". */
  intent: string;
}

const PURPOSE_CUE = /\b(?:letting|telling|asking|reminding|saying|thanking|inviting|confirming|checking|to\s+(?:let|tell|ask|remind|say|thank|invite|confirm|check)|that|about|and\s+(?:let|tell|ask|say))\b/i;
const HEAD = /^\s*(?:solomon,?\s+)?(?:(?:please|can\s+you|could\s+you)\s+)?(?:draft|write|compose|type\s+up|put\s+together)\s+(?:me\s+)?(?:a|an)?\s*(?:quick\s+|short\s+|brief\s+)?(texts?|sms|e-?mails?|messages?|dms?|notes?)\s+(?:to|for)\s+(.+)$/i;
const MAX_INTENT_WORDS = 60;

/** One message to one named person with a stated purpose, or null (bulk/long writing is not this). */
export function parseShortDraftRequest(text: string): ShortDraftRequest | null {
  const t = String(text || '').trim().replace(/[.!?]+$/, '');
  const m = HEAD.exec(t);
  if (!m) return null;
  const rest = m[2]!;
  const cue = PURPOSE_CUE.exec(rest);
  if (!cue || cue.index === 0) return null;
  const recipient = rest.slice(0, cue.index).replace(/[,—–-]+\s*$/, '').trim();
  const intent = rest.slice(cue.index).trim();
  // One person: a name of 1-4 words, not "my clients" / "everyone" / "all of them".
  if (!recipient || recipient.split(/\s+/).length > 4 || /\b(?:all|every(?:one|body)?|my\s+\w+s|clients|customers|leads|them|team)\b/i.test(recipient)) return null;
  if (!intent || intent.split(/\s+/).length > MAX_INTENT_WORDS) return null;
  const raw = m[1]!.toLowerCase();
  const channel: DraftChannel = /mail/.test(raw) ? 'email' : /^(?:text|sms)/.test(raw) ? 'text' : /^dm/.test(raw) ? 'dm' : 'message';
  return { channel, recipient: titleCase(recipient), intent };
}

export function isShortDraftRequest(text: string): boolean { return parseShortDraftRequest(text) !== null; }

function titleCase(s: string): string { return s.replace(/\b([a-z])/g, (c) => c.toUpperCase()); }
const firstName = (name: string) => name.split(/\s+/)[0]!;

const GERUND: Record<string, string> = { let: 'letting', tell: 'telling', ask: 'asking', remind: 'reminding', say: 'saying', thank: 'thanking', invite: 'inviting', confirm: 'confirming', check: 'checking' };

/** "letting him know the update is ready for him to review" → "just letting you know the update is ready for you to review". */
export function toSecondPerson(intent: string): string {
  return intent
    .replace(/^to\s+(let|tell|ask|remind|say|thank|invite|confirm|check)\b/i, (_m, v: string) => GERUND[v.toLowerCase()] ?? v)
    .replace(/\b(?:he|she|they)\s+(?:is|are)\b/gi, 'you are')
    .replace(/\b(?:he|she|they)\s+(?:was|were)\b/gi, 'you were')
    .replace(/\b(?:he|she|they)\s+has\b/gi, 'you have')
    .replace(/\b(?:him|her|them)\b/gi, 'you')
    .replace(/\b(?:his|their)\b/gi, 'your')
    .replace(/\b(?:he|she|they)\b/gi, 'you')
    .replace(/\b(?:himself|herself|themselves)\b/gi, 'yourself');
}

/** The deterministic draft — always available, never invents facts beyond the stated intent. */
export function templateDraft(req: ShortDraftRequest): string {
  let body = toSecondPerson(req.intent).replace(/^that\s+/i, '').replace(/^about\s+/i, 'about ');
  if (/^letting\s+you\s+know\b/i.test(body)) body = `just ${body}`;
  const greeting = req.channel === 'email' ? `Hi ${firstName(req.recipient)},\n\n` : `Hi ${firstName(req.recipient)} — `;
  const sentence = body.charAt(0).toLowerCase() + body.slice(1);
  const close = req.channel === 'email' ? '.\n\nThanks,\nRobbie' : '. Thanks!';
  return `${greeting}${sentence.replace(/[.!]+$/, '')}${close}`;
}

/** Content words the draft must keep (names, and the substantive nouns of the purpose). */
function keyTerms(intent: string): string[] {
  const proper = intent.match(/\b[A-Z][\w'’-]+(?:\s+[A-Z][\w'’-]+)*/g) ?? [];
  if (proper.length) return proper.map((p) => p.toLowerCase());
  return (intent.toLowerCase().match(/\b[a-z]{5,}\b/g) ?? []).filter((w) => !/^(?:letting|telling|asking|reminding|saying|about|their|there|which|would|could|should)$/.test(w)).slice(0, 3);
}

const DRAFT_STOP = new Set(['letting', 'know', 'telling', 'asking', 'reminding', 'saying', 'that', 'about', 'with', 'from', 'this', 'them', 'they', 'their', 'your', 'have', 'will', 'just', 'what', 'when', 'there', 'here']);

/** Strip model noise and reject a draft that lost the point, invented a placeholder, or rambled. */
export function cleanModelDraft(raw: string, req: ShortDraftRequest): string | null {
  let d = String(raw || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^\s*(?:here(?:'s| is)[^:\n]*:|draft:|text:|message:)\s*/i, '')
    .trim()
    .replace(/^["“](.*)["”]$/s, '$1')
    .trim();
  if (d.length < 12 || d.length > (req.channel === 'email' ? 1200 : 480)) return null;
  if (/\[[^\]]*\]|\{[^}]*\}|<[^>]+>|your name|recipient/i.test(d)) return null; // placeholders
  const terms = keyTerms(req.intent);
  if (terms.length && !terms.some((t) => d.toLowerCase().includes(t))) return null;
  // It must still SAY the purpose: most of the purpose's content words survive (stem match), or the
  // model paraphrased the point away ("ready for him to review" → "updated").
  const content = (req.intent.toLowerCase().match(/\b[a-z]{4,}\b/g) ?? []).filter((w) => !DRAFT_STOP.has(w));
  if (content.length >= 3) {
    const kept = content.filter((w) => d.toLowerCase().includes(w.slice(0, Math.max(4, w.length - 2)))).length;
    if (kept / content.length < 0.75) return null;
  }
  if (!new RegExp(`\\b${firstName(req.recipient)}\\b`, 'i').test(d) && req.channel !== 'dm') d = `Hi ${firstName(req.recipient)} — ${d}`;
  return d;
}

export interface ShortDraft { request: ShortDraftRequest; draft: string; source: 'local-model' | 'template'; model?: string }

export async function draftShortMessage(
  req: ShortDraftRequest,
  deps: { reason?: typeof runReasoningWithFallback; installed?: () => string[] } = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<ShortDraft> {
  const reason = deps.reason ?? runReasoningWithFallback;
  const prompt = [
    `Write one short ${req.channel === 'email' ? 'email (no subject line)' : req.channel} from Robbie to ${req.recipient}.`,
    `Its purpose: ${req.intent}.`,
    `Speak directly to ${firstName(req.recipient)} in second person. ${req.channel === 'email' ? 'Two to four sentences, sign off as Robbie.' : 'One or two sentences, friendly and direct.'}`,
    'Say only what the purpose states — do not invent dates, prices, links or details. No placeholders, no quotes, no preamble. Output the message text only.',
  ].join('\n');
  let result: ReasoningResult | null = null;
  try {
    result = await reason(prompt, { purpose: 'message-draft', allowEscalation: false, model: pickDraftModel((deps.installed ?? getInstalledOllamaModels)(), env), timeoutMs: 45_000, minAcceptableChars: 12 });
  } catch { result = null; }
  const cleaned = result?.ok ? cleanModelDraft(result.response, req) : null;
  return cleaned
    ? { request: req, draft: cleaned, source: 'local-model', model: result?.model }
    : { request: req, draft: templateDraft(req), source: 'template' };
}

export function formatDraftAnswer(d: ShortDraft): string {
  const what = d.request.channel === 'email' ? 'email' : d.request.channel === 'dm' ? 'DM' : d.request.channel;
  return `Draft ${what} to ${d.request.recipient}:\n\n${d.draft}\n\nNot sent. Tell me what to change, or send it yourself — sending is always a separate step you confirm.`;
}
