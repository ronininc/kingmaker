// DETERMINISTIC VOICE-TRANSCRIPT CORRECTION — a small, curated layer that repairs high-confidence
// STT domain mishearings (e.g. "life feed" → "live feed") BEFORE the transcript is routed, so a
// single homophone no longer sends a live-evidence request to the wrong engine. It replaces the
// route-local hack (the `li(?:ve|fe)` alternation baked into osiris-live-view-intent) with one
// general seam every route shares. It is deliberately conservative:
//   • VOICE ONLY. A typed transcript is exactly what the operator wrote — never rewritten.
//   • CURATED whole-phrase rules only. Nothing is inferred, guessed, or model-generated; the same
//     input always yields the same output.
//   • HARD GUARD. If the utterance carries a name/amount/address/recipient/destructive command, NO
//     correction is applied at all — the raw transcript passes straight through so a mishearing is
//     surfaced to the operator (and the governed confirmation flow), never silently turned into a
//     different name, amount, recipient, or action.
// The raw transcript is always returned alongside the corrected one so the ledger can preserve it.

export interface TranscriptCorrection {
  /** The exact span as heard. */
  from: string;
  /** The span it was corrected to. */
  to: string;
  /** Which curated rule fired (audit + tuning). */
  rule: string;
}

export interface TranscriptCorrectionResult {
  /** The transcript exactly as received (STT output / typed text). */
  raw: string;
  /** The transcript after correction — identical to `raw` when nothing changed or a guard fired. */
  corrected: string;
  /** True only when `corrected` differs from `raw`. */
  changed: boolean;
  /** The concrete substitutions applied, in order. Empty when nothing changed. */
  corrections: TranscriptCorrection[];
  /** True when a protected entity/command suppressed correction and the raw text was passed through. */
  guarded: boolean;
  /** Which protected class triggered the guard (null when not guarded). */
  guardReason: string | null;
}

// PROTECTED CONTENT — the presence of ANY of these suppresses every correction for the whole turn.
// The doctrine (handoff §3): never silently rewrite names, amounts, addresses, recipients, or
// destructive commands. Rather than trying to protect individual tokens inside a rewrite, we bail
// on the entire correction the moment the utterance reads as side-effecting or entity-bearing.
const PROTECTED: Array<{ id: string; pattern: RegExp }> = [
  // Destructive / side-effecting / financial / communication verbs — the governed confirmation flow
  // owns these; a mishearing here must reach a human, not be auto-"fixed".
  { id: 'DESTRUCTIVE_OR_SIDE_EFFECT', pattern: /\b(?:delete|remove|erase|wipe|drop|send|email|e-?mail|text|message|dm|call|phone|pay|purchase|buy|order|transfer|wire|deposit|withdraw|refund|charge|invoice|publish|post|tweet|deploy|release|cancel|unsubscribe|approve|authorize|sign|reply|forward)\b/i },
  // Money amounts ("$50", "fifty dollars", "20 percent", "2k").
  { id: 'AMOUNT', pattern: /\$\s?\d|\b\d+(?:[.,]\d+)?\s*(?:dollars?|cents?|usd|eur|gbp|pesos?|percent|%|k|m|million|billion|bn)\b/i },
  // Street addresses (house number + street-type suffix) and US ZIP codes.
  { id: 'ADDRESS', pattern: /\b\d{1,6}\s+[a-z0-9.'-]+(?:\s+[a-z0-9.'-]+)?\s+(?:street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|drive|dr|court|ct|way|place|pl|terrace|ter|circle|cir|trail|trl|parkway|pkwy|highway|hwy|loop|cove|path|row|square|sq|crossing|xing|suite|ste|apartment|apt|unit|floor|fl)\b|\b\d{5}(?:-\d{4})?\b/i },
  // Explicit recipients — email addresses and phone numbers.
  { id: 'RECIPIENT', pattern: /[\w.+-]+@[\w.-]+\.[a-z]{2,}|\+?\d[\d ().-]{6,}\d/i },
];

// CURATED high-confidence mishearing rules. Each is a whole-word/phrase substitution with its capture
// group preserved. Add a rule ONLY when the misheard form is virtually never intended literally in
// this operator's cockpit, and keep it narrow enough that it can never alter a name.
const RULES: Array<{ id: string; pattern: RegExp; replace: string }> = [
  // Observed live (Kentucky): "show me life feeds …" → "live feeds". Extends to the close family of
  // live-video nouns; "life" immediately before any of these is a mishearing of "live" in this cockpit.
  { id: 'live-video-noun', pattern: /\blife\s+(feeds?|views?|cameras?|cams?|streams?|footage)\b/gi, replace: 'live $1' },
  // Observed live 2026-10-05/06: "the workflows in my CRMR", "my butt to my CRMR". "CRMR" is not a word
  // anywhere; it is "CRM" with the next syllable smeared on. Whole-token only ("CRMs" is untouched).
  { id: 'crm-trailing-r', pattern: /\bCRMR\b/gi, replace: 'CRM' },
  // The letters spelled out: "C R M", "C. R. M.", "c-r-m", "C.R.M". Three single letters in this
  // order are only ever the acronym. The trailing period of "M." is left for the sentence.
  { id: 'crm-spelled', pattern: /\bc(?:\.\s*|[\s-]+)r(?:\.\s*|[\s-]+)m\b/gi, replace: 'CRM' },
];

// "BOT" HEARD AS "BUTT" / "BUT" / "BOUGHT" — fixed ONLY in CRM/bot context, never globally. Every one of
// these words is ordinary English on its own ("but", "bought", and yes "butt" — the live turn this was
// written from contained both a misheard "my butt to my CRMR" and a literal one). A rewrite fires only
// when the word sits where a bot is the only reading:
//   • a determiner owns it ("my/the/our/your/those/these butt") — "my but" is not English, "the
//     bought" only when no head noun follows ("the bought leads" is literal), and every one of them
//     only when the CRM or the word bot(s) is within four words;
//   • or "butt(s)" is directly followed by "in/to/on/… my/the CRM" ("check butts in the CRM").
// A conjunction ("everywhere but in my CRM") and a verb ("what I bought on the CRM") have no
// determiner in front and are never touched.
const BOT_MISHEARD = '(butts?|buts?|bought)';
const DETERMINER = '(my|the|our|your|those|these)';
const CRM_OR_BOT = /^(?:crms?|bots?)$/i;
const CONTEXT_WINDOW_WORDS = 4;
// "bought" is also an ordinary participle ADJECTIVE in this operator's own business: "the bought leads in
// my CRM", "my bought packs". There it is followed by its head noun. It is read as "bot" only where no
// noun can follow it — the end of a clause, or a closed-class word (preposition, auxiliary, conjunction).
const BOUGHT_AS_BOT_NEXT = /^(?:in|into|inside|on|to|for|from|of|at|is|isn't|are|aren't|was|wasn't|were|weren't|has|have|had|and|or|that|which)$/i;
function boughtCanBeBot(after: string): boolean {
  if (/^\s*(?:[,.;:!?]|$)/.test(after)) return true;
  const next = /^\s+([A-Za-z']+)/.exec(after);
  return !!next && BOUGHT_AS_BOT_NEXT.test(next[1]);
}

function botForm(heard: string): string {
  const lower = heard.toLowerCase();
  const plural = lower === 'butts' || lower === 'buts';
  const bot = plural ? 'bots' : 'bot';
  return heard === heard.toUpperCase() && heard.length > 1 ? bot.toUpperCase() : bot;
}

/** Is a CRM/bot word close to [start, end) in `text` — at most CONTEXT_WINDOW_WORDS words in between, either side? */
function crmOrBotNearby(text: string, start: number, end: number): boolean {
  const before = text.slice(0, start).split(/[^A-Za-z']+/).filter(Boolean).slice(-CONTEXT_WINDOW_WORDS - 1);
  const after = text.slice(end).split(/[^A-Za-z']+/).filter(Boolean).slice(0, CONTEXT_WINDOW_WORDS + 1);
  return [...before, ...after].some((word) => CRM_OR_BOT.test(word));
}

function correctBotMishearing(text: string, corrections: TranscriptCorrection[]): string {
  // (a) determiner-owned, with CRM/bot context nearby.
  let out = text.replace(new RegExp(`\\b${DETERMINER}\\s+${BOT_MISHEARD}\\b`, 'gi'), (match: string, det: string, heard: string, offset: number, whole: string) => {
    if (!crmOrBotNearby(whole, offset, offset + match.length)) return match;
    if (heard.toLowerCase() === 'bought' && !boughtCanBeBot(whole.slice(offset + match.length))) return match;
    const to = `${det} ${botForm(heard)}`;
    corrections.push({ from: match, to, rule: 'bot-misheard-determiner' });
    return to;
  });
  // (b) bare "butt(s)" directly followed by a CRM location phrase.
  out = out.replace(/\b(butts?)(\s+(?:in|into|inside|on|to|for|from|of|at)\s+(?:my|the|our|your)\s+CRMs?\b)/gi, (match: string, heard: string, tail: string) => {
    const to = `${botForm(heard)}${tail}`;
    corrections.push({ from: match, to, rule: 'bot-misheard-before-crm' });
    return to;
  });
  // (c) "CRM butt(s)" — a noun straight after CRM. Only butt(s): "the CRM but it failed" is a
  // conjunction and "the CRM bought" a verb, so neither is touched.
  out = out.replace(/\b(CRMs?\s+)(butts?)\b/gi, (match: string, head: string, heard: string) => {
    const to = `${head}${botForm(heard)}`;
    corrections.push({ from: match, to, rule: 'bot-misheard-after-crm' });
    return to;
  });
  return out;
}

function expand(template: string, groups: string[]): string {
  return template.replace(/\$(\d)/g, (_, n) => groups[Number(n) - 1] ?? '');
}

/**
 * Correct a transcript deterministically. Voice-only; a curated whole-phrase rewrite that is fully
 * suppressed when the utterance carries a protected entity or side-effecting command. Pure: same
 * input → same output, no I/O, no model. The raw text is always preserved in the result.
 */
export function correctVoiceTranscript(raw: string, mode: 'voice' | 'text'): TranscriptCorrectionResult {
  const rawText = String(raw ?? '');
  const passthrough: TranscriptCorrectionResult = { raw: rawText, corrected: rawText, changed: false, corrections: [], guarded: false, guardReason: null };
  // A typed transcript is authoritative — never rewritten. Only STT output is corrected.
  if (mode !== 'voice' || !rawText.trim()) return passthrough;
  // HARD GUARD: a protected entity or command → pass the raw transcript through untouched.
  const guard = PROTECTED.find((entry) => entry.pattern.test(rawText));
  if (guard) return { ...passthrough, guarded: true, guardReason: guard.id };

  const corrections: TranscriptCorrection[] = [];
  let corrected = rawText;
  for (const rule of RULES) {
    corrected = corrected.replace(rule.pattern, (match, ...rest) => {
      // `rest` is [g1, g2, …, offset, fullString]; the trailing two are not capture groups.
      const groups = rest.slice(0, -2).map((value) => (typeof value === 'string' ? value : ''));
      const to = expand(rule.replace, groups);
      corrections.push({ from: match, to, rule: rule.id });
      return to;
    });
  }
  // After the CRM spellings are repaired, so "my butt to my CRMR" sees its CRM context.
  corrected = correctBotMishearing(corrected, corrections);
  return { raw: rawText, corrected, changed: corrected !== rawText, corrections, guarded: false, guardReason: null };
}
