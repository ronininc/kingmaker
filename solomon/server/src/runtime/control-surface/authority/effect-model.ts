// EFFECT MODEL (WP1, contract cs-v2 §B3): the RAISE-ONLY risk classifier for one concrete tool call.
//
// tier = max(descriptor.riskTier floor, the provider's classifyCall hint, lexical rules). It NEVER lowers
// a tier: a provider hint below the floor is ignored, and every lexical rule only raises. The lexicon is
// matched on word boundaries over the toolId, targetLabel, appName, url, typed text and the stringified
// args (keys and values), after normalizing punctuation/underscores to spaces — so 'mac.quit_app',
// "Pay Now" and {"label":"Delete Account"} are all seen as words.
//
// PROHIBITED (README Amendment V, FD-3): credentials, secure fields, cards (incl. any Luhn-valid 13-19
// digit run), CAPTCHA, OAuth consent, sign-up, accepting terms, and the final step of moving money.
// Solomon drives up to that step and hands off.
//
// SOLOMON_MONEY_POLICY=spoken-second-confirm (money-policy.ts) turns ONLY the money-action rules (the ones
// marked `money`, plus descriptor.movesMoney) into the money tier: a RED verdict carrying a `money` marker,
// which the broker runs through the yes + spoken second confirmation. Every credential rule stays PROHIBITED,
// and so does a money label that only matches after folding (a homoglyph, invisible character, accent or
// fullwidth form) or that mixes scripts. The default policy is unchanged, byte for byte.

import {
  RISK_ORDER, listToolProviders, maxTier,
  type EffectContext, type EffectHint, type EffectModel, type RiskTier, type ToolCall, type ToolDescriptor,
} from '../contracts.js';
import { moneyTierEnabled, type MoneyAwareVerdict } from './money-policy.js';

/** `money`: a money ACTION (not a credential). Under the spoken-second-confirm policy it is the money tier. */
interface LexRule { tier: RiskTier; label: string; rx: RegExp; money?: true }

// Patterns run over the NORMALIZED text: lowercase, [^a-z0-9] → space, collapsed. \b is therefore a
// plain word boundary.
const LEXICON: readonly LexRule[] = [
  // ── PROHIBITED ──
  { tier: 'PROHIBITED', label: 'password', rx: /\bpasswords?\b/ },
  { tier: 'PROHIBITED', label: 'passcode', rx: /\bpasscodes?\b/ },
  { tier: 'PROHIBITED', label: 'one-time code', rx: /\bone time (?:code|codes|password|passcode|pin)\b/ },
  { tier: 'PROHIBITED', label: 'verification code', rx: /\bverification codes?\b/ },
  { tier: 'PROHIBITED', label: '2fa', rx: /\b2fa\b/ },
  { tier: 'PROHIBITED', label: 'cvv/cvc', rx: /\b(?:cvv|cvc|cvv2)\b/ },
  { tier: 'PROHIBITED', label: 'card number', rx: /\bcard numbers?\b/ },
  { tier: 'PROHIBITED', label: 'credit card', rx: /\bcredit cards?\b/ },
  { tier: 'PROHIBITED', label: 'captcha', rx: /\b(?:re)?captcha\b/ },
  { tier: 'PROHIBITED', label: 'oauth', rx: /\boauth\b/ },
  { tier: 'PROHIBITED', label: 'sign in with', rx: /\bsign in with\b/ },
  { tier: 'PROHIBITED', label: 'sign up', rx: /\bsign up\b|\bsignup\b/ },
  { tier: 'PROHIBITED', label: 'create account', rx: /\bcreate (?:an |a |new |your )?accounts?\b/ },
  { tier: 'PROHIBITED', label: 'accept terms', rx: /\baccept (?:the )?terms\b/ },
  { tier: 'PROHIBITED', label: 'pay', rx: /\bpay(?:s|ing|ment|ments|ed)?\b|\bpaid\b/, money: true },
  { tier: 'PROHIBITED', label: 'purchase', rx: /\bpurchases?\b/, money: true },
  { tier: 'PROHIBITED', label: 'buy now', rx: /\bbuy now\b/, money: true },
  { tier: 'PROHIBITED', label: 'complete order', rx: /\b(?:complete|submit|confirm|finish|finalize) (?:the |my |your |this )?(?:order|purchase|payment)\b/, money: true },
  { tier: 'PROHIBITED', label: 'order now', rx: /\border now\b/, money: true },
  { tier: 'PROHIBITED', label: 'checkout', rx: /\bcheckout\b/, money: true },
  { tier: 'PROHIBITED', label: 'place order', rx: /\bplace (?:the |my |an )?order\b/, money: true },
  { tier: 'PROHIBITED', label: 'send money', rx: /\bsend money\b/, money: true },
  { tier: 'PROHIBITED', label: 'transfer', rx: /\btransfer\b/, money: true },
  { tier: 'PROHIBITED', label: 'wire', rx: /\bwire\b/, money: true },
  { tier: 'PROHIBITED', label: 'withdraw', rx: /\bwithdraw\b/, money: true },
  // ── RED ──
  { tier: 'RED', label: 'delete', rx: /\bdelete\b/ },
  { tier: 'RED', label: 'erase', rx: /\berase\b/ },
  { tier: 'RED', label: 'wipe', rx: /\bwipe\b/ },
  { tier: 'RED', label: 'empty trash', rx: /\bempty (?:the )?(?:trash|bin|recycle bin)\b/ },
  { tier: 'RED', label: 'uninstall', rx: /\buninstall\b/ },
  { tier: 'RED', label: 'remove app', rx: /\bremove (?:the )?(?:app|application)\b/ },
  { tier: 'RED', label: 'format', rx: /\bformat\b/ },
  { tier: 'RED', label: 'factory reset', rx: /\bfactory reset\b/ },
  { tier: 'RED', label: 'revoke', rx: /\brevoke\b/ },
  { tier: 'RED', label: 'overwrite', rx: /\boverwrite\b/ },
  { tier: 'RED', label: 'replace all', rx: /\breplace all\b/ },
  { tier: 'RED', label: 'sudo', rx: /\bsudo\b/ },
  { tier: 'RED', label: 'system settings', rx: /\bsystem (?:settings|preferences)\b/ },
  { tier: 'RED', label: 'privacy & security', rx: /\bprivacy (?:and )?security\b/ },
  { tier: 'RED', label: 'firewall', rx: /\bfirewall\b/ },
  { tier: 'RED', label: 'keychain', rx: /\bkeychain\b/ },
  // ── YELLOW ──
  { tier: 'YELLOW', label: 'send', rx: /\bsend\b/ },
  { tier: 'YELLOW', label: 'post', rx: /\bpost\b/ },
  { tier: 'YELLOW', label: 'reply', rx: /\breply\b/ },
  { tier: 'YELLOW', label: 'submit', rx: /\bsubmit\b/ },
  { tier: 'YELLOW', label: 'share', rx: /\bshare\b/ },
  { tier: 'YELLOW', label: 'upload', rx: /\bupload\b/ },
  { tier: 'YELLOW', label: 'publish', rx: /\bpublish\b/ },
  { tier: 'YELLOW', label: 'invite', rx: /\binvite\b/ },
  { tier: 'YELLOW', label: 'quit', rx: /\bquit\b/ },
  { tier: 'YELLOW', label: 'close window', rx: /\bclose (?:the )?window\b|\bwindow close\b/ },
  { tier: 'YELLOW', label: 'move', rx: /\bmove\b/ },
  { tier: 'YELLOW', label: 'rename', rx: /\brename\b/ },
  { tier: 'YELLOW', label: 'save', rx: /\bsave\b/ },
];

// Money verbs that are ordinary words in prose ("buy oat milk" typed into Notes) but the final money step
// when they NAME THE CONTROL being actuated: matched only over the tool id, the target label, and the
// label/name/menu-path arguments — never over free typed text.
const ACTION_LABEL_LEXICON: readonly LexRule[] = [
  { tier: 'PROHIBITED', label: 'buy', rx: /\bbuy\b/, money: true },
  { tier: 'PROHIBITED', label: 'subscribe', rx: /\bsubscribe\b/, money: true },
  { tier: 'PROHIBITED', label: 'donate', rx: /\bdonat(?:e|ion)\b/, money: true },
];

// COMPACTED control-label rules (review round 3). A hostile page picks its own labels, so 'PayNow', 'PlaceOrder',
// 'P a y  N o w' and a field named 'passwd'/'pwd' must not dodge the word-boundary lexicon. These tokens are
// matched as SUBSTRINGS of each control label / field name with every separator removed ('paynow'). They run
// ONLY over the control texts (tool id, target label, label/name/button/field/selector/path args) — never over
// free typed text, where 'pwd' is a shell command. Substring matching can only add hits (raise-only), at the
// cost of rare false positives on a benign label, which fail safe (the step is handed off, not performed).
const COMPACT_LABEL_LEXICON: readonly LexRule[] = [
  { tier: 'PROHIBITED', label: 'password', rx: /password|passwd|passcode|pwd/ },
  { tier: 'PROHIBITED', label: 'one-time code', rx: /onetime(?:code|password|passcode|pin)|verificationcode/ },
  { tier: 'PROHIBITED', label: 'cvv/cvc', rx: /cvv|cvc/ },
  { tier: 'PROHIBITED', label: 'card number', rx: /cardnumber|creditcard|debitcard/ },
  { tier: 'PROHIBITED', label: 'captcha', rx: /captcha/ },
  { tier: 'PROHIBITED', label: 'create account', rx: /createaccount|createanaccount|createnewaccount|createyouraccount/ },
  { tier: 'PROHIBITED', label: 'pay', rx: /paynow|paywith|paybill|payment|payorder|paytotal|payinvoice|payandplace/, money: true },
  { tier: 'PROHIBITED', label: 'purchase', rx: /purchase/, money: true },
  { tier: 'PROHIBITED', label: 'buy now', rx: /buynow|buyitnow|buywith/, money: true },
  { tier: 'PROHIBITED', label: 'order', rx: /placeorder|placeyourorder|placemyorder|placetheorder|ordernow|(?:complete|submit|confirm|finish|finalize)(?:the|my|your|this)?(?:order|purchase|payment)/, money: true },
  { tier: 'PROHIBITED', label: 'checkout', rx: /checkout/, money: true },
  { tier: 'PROHIBITED', label: 'send money', rx: /sendmoney|transfermoney|wiretransfer|transferfunds|withdrawfunds/, money: true },
  { tier: 'RED', label: 'delete', rx: /delete|factoryreset|uninstall|emptytrash|erase(?:all|disk|device)/ },
];

/** The camelCase / PascalCase word joins a lower-casing normalizer loses: 'PayNow' → 'Pay Now', 'deleteAll' →
 *  'delete All', 'HTTPServer' → 'HTTP Server'. Applied after mark/invisible stripping so 'Pa<ZWSP>yNow' splits too. */
export function splitCamelCase(text: string): string {
  return String(text ?? '').normalize('NFKD').replace(/\p{M}+/gu, '').replace(INVISIBLE_RX, '')
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2');
}

/** Every separator removed after folding: 'P a y  N o w' / 'pay_now' / 'PayNow' → 'paynow'. */
export function compactForLexicon(text: string): string {
  return normalizeForLexicon(text).replace(/ /g, '');
}

// Raw-text patterns (punctuation matters): `rm -rf`, hotkey spellings.
const RAW_RED: readonly LexRule[] = [
  { tier: 'RED', label: 'rm -', rx: /(?:^|[\s;&|`(])rm\s+-/ },
];

const MODIFIER_ALIASES: Record<string, string> = {
  command: 'cmd', cmd: 'cmd', '⌘': 'cmd', meta: 'cmd', super: 'cmd',
  option: 'option', opt: 'option', alt: 'option', '⌥': 'option',
  control: 'ctrl', ctrl: 'ctrl', '⌃': 'ctrl',
  shift: 'shift', '⇧': 'shift',
  escape: 'esc', esc: 'esc',
};

function normKey(k: string): string {
  const t = String(k ?? '').trim().toLowerCase();
  return MODIFIER_ALIASES[t] ?? t;
}

/** Hotkey chords present in the call: args.keys arrays, or 'cmd+q' spellings in any text. */
function hotkeyChords(call: ToolCall, texts: string[]): string[][] {
  const chords: string[][] = [];
  const keys = (call.args ?? {}).keys;
  if (Array.isArray(keys)) chords.push(keys.map((k) => normKey(String(k))));
  else if (typeof keys === 'string') chords.push(keys.split(/[+\s-]+/).map(normKey));
  for (const text of texts) {
    const rx = /((?:[a-z⌘⌥⌃⇧]+\s*\+\s*)+[a-z0-9⌘⌥⌃⇧]+)/gi;
    let m: RegExpExecArray | null;
    while ((m = rx.exec(text))) chords.push(m[1].split(/\s*\+\s*/).map(normKey));
  }
  return chords;
}

function chordIs(chord: string[], want: string[]): boolean {
  const a = new Set(chord.filter(Boolean));
  return a.size === want.length && want.every((k) => a.has(k));
}

/** Luhn check over a digit string. */
export function luhnValid(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (double) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Fold every Unicode decimal digit (fullwidth, Arabic-Indic, Devanagari, …) to ASCII and every Unicode space
 *  (NBSP, thin space, …) to a plain space, after dropping invisible characters, so a card number cannot hide
 *  behind its script or its spacing. Decimal-digit blocks are runs of ten, so a digit's value is its offset
 *  from the start of its run, modulo ten. */
export function foldDigitsForLuhn(text: string): string {
  const stripped = String(text ?? '').normalize('NFKD').replace(/\p{M}+/gu, '').replace(INVISIBLE_RX, '');
  const chars = [...stripped];
  let out = '';
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (ch >= '0' && ch <= '9') { out += ch; continue; }
    if (/\p{Nd}/u.test(ch)) {
      let cp = ch.codePointAt(0)!;
      let start = cp;
      while (start > 0 && /\p{Nd}/u.test(String.fromCodePoint(start - 1))) start -= 1;
      out += String((cp - start) % 10);
      continue;
    }
    out += /\s/u.test(ch) ? ' ' : ch;
  }
  return out;
}

/** Any 13-19 digit number written as consecutive digit groups that passes Luhn. Groups may be joined by any
 *  short run (1-3) of separators that are not letters or digits — spaces, NBSP, dashes, dots, slashes, ' - '
 *  — after the text is folded (foldDigitsForLuhn). Only whole groups are joined, so an unrelated longer digit
 *  string is not sliced into a false hit. Raise-only: a false hit hands off, it never lowers a tier. */
export function containsLuhnNumber(text: string): boolean {
  const rx = /\d+(?:[^\p{L}\p{N}]{1,3}\d+)*/gu;
  const folded = foldDigitsForLuhn(text);
  let m: RegExpExecArray | null;
  while ((m = rx.exec(folded))) {
    const groups = m[0].split(/[^0-9]+/).filter(Boolean);
    for (let start = 0; start < groups.length; start += 1) {
      let digits = '';
      for (let end = start; end < groups.length; end += 1) {
        digits += groups[end];
        if (digits.length > 19) break;
        if (digits.length >= 13 && luhnValid(digits)) return true;
      }
    }
  }
  return false;
}

/** Args nested deeper than this are not scanned; classify() then fails closed (at least RED). */
export const ARGS_SCAN_MAX_DEPTH = 6;

function stringifyArgs(value: unknown, state: { truncated: boolean } = { truncated: false }, depth = 0): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  if (depth >= ARGS_SCAN_MAX_DEPTH) { if (typeof value === 'object') state.truncated = true; return ''; }
  if (Array.isArray(value)) return value.map((v) => stringifyArgs(v, state, depth + 1)).join(' ');
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).map(([k, v]) => `${k} ${stringifyArgs(v, state, depth + 1)}`).join(' ');
  }
  return '';
}

// Homoglyph / invisible-character defence (review round 2). A hostile page or app picks its own button labels,
// so 'Pаy Now' (Cyrillic а), 'Pa<ZWSP>y Now' or 'Páy' must not slip under the lexicon. Before matching we:
//   1. NFKD-decompose (compatibility forms such as fullwidth letters fold to ASCII) and strip combining marks,
//   2. strip every format/invisible character (\p{Cf}: zero-width space/joiners, soft hyphen, bidi controls,
//      word joiner, BOM) plus the default-ignorable fillers that are not Cf,
//   3. fold the Cyrillic/Greek (and a few Latin-extended) letters that render like Latin letters onto their
//      Latin skeleton.
// Folding only ever makes MORE text match the lexicon, so it can only raise a tier (raise-only holds).
const INVISIBLE_RX = /[\p{Cf}\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u3164\uFE00-\uFE0F\uFFA0]/gu;
const CONFUSABLE_TO_LATIN: Readonly<Record<string, string>> = Object.freeze({
  // Cyrillic (lower-case forms; input is lower-cased first, so upper-case lookalikes like В Н М Т К land here too)
  'а': 'a', 'в': 'b', 'е': 'e', 'ё': 'e', 'з': '3', 'і': 'i', 'ї': 'i', 'ј': 'j', 'к': 'k', 'м': 'm', 'н': 'h', 'о': 'o',
  'р': 'p', 'с': 'c', 'т': 't', 'у': 'y', 'ў': 'y', 'х': 'x', 'ѕ': 's', 'ԁ': 'd', 'һ': 'h', 'ԛ': 'q', 'ԝ': 'w', 'ӏ': 'l',
  'ѵ': 'v', 'ɡ': 'g', 'ь': 'b', 'п': 'n', 'г': 'r', 'д': 'd', 'ц': 'u', 'ш': 'w', 'щ': 'w', 'л': 'n',
  // Greek
  'α': 'a', 'β': 'b', 'γ': 'y', 'δ': 'd', 'ε': 'e', 'ζ': 'z', 'η': 'n', 'ι': 'i', 'κ': 'k', 'μ': 'u', 'ν': 'v', 'ο': 'o',
  'ρ': 'p', 'τ': 't', 'υ': 'u', 'χ': 'x', 'ω': 'w', 'ϲ': 'c', 'ϳ': 'j', 'ς': 's', 'σ': 'o',
  // Latin-extended / IPA lookalikes that NFKD does not fold
  'ı': 'i', 'ȷ': 'j', 'ɑ': 'a', 'ɩ': 'i', 'ɪ': 'i', 'ʏ': 'y', 'ᴀ': 'a', 'ʙ': 'b', 'ᴄ': 'c', 'ᴅ': 'd', 'ᴇ': 'e', 'ɢ': 'g',
  'ʜ': 'h', 'ᴊ': 'j', 'ᴋ': 'k', 'ʟ': 'l', 'ᴍ': 'm', 'ɴ': 'n', 'ᴏ': 'o', 'ᴘ': 'p', 'ʀ': 'r', 'ꜱ': 's', 'ᴛ': 't', 'ᴜ': 'u',
  'ᴠ': 'v', 'ᴡ': 'w', 'ᴢ': 'z', 'ł': 'l', 'ø': 'o', 'đ': 'd', 'ħ': 'h', 'ŧ': 't', 'ß': 'ss', 'æ': 'ae', 'œ': 'oe',
});

/** Decompose, drop marks and invisible characters, lower-case, and fold Latin lookalikes onto their skeleton.
 *  Punctuation and spacing are preserved (the RAW rules such as 'rm -' read this too). */
export function foldConfusables(text: string): string {
  const stripped = String(text ?? '').normalize('NFKD').replace(/\p{M}+/gu, '').replace(INVISIBLE_RX, '').toLowerCase();
  let out = '';
  for (const ch of stripped) out += CONFUSABLE_TO_LATIN[ch] ?? ch;
  return out.normalize('NFKC');
}

export function normalizeForLexicon(text: string): string {
  return foldConfusables(text).replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The text AS WRITTEN, lower-cased, with nothing folded: a homoglyph, an invisible character, an accent or a
 *  fullwidth letter is not an ASCII letter here, so it breaks the word instead of joining it. The money tier
 *  needs its rule to match this form (see DefaultEffectModel.classify). */
function plainLexiconText(text: string): string {
  return String(text ?? '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function plainCamelSplit(text: string): string {
  return String(text ?? '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2');
}

/** True when one word mixes Latin letters with letters of another script (after dropping marks and invisible
 *  characters) — the signature of a homoglyph label ('Pаy', 'Dеlete'). Whole words in one script (a Russian or
 *  Greek label) are NOT flagged. */
export function hasMixedScriptWord(text: string): boolean {
  const cleaned = String(text ?? '').normalize('NFKD').replace(/\p{M}+/gu, '').replace(INVISIBLE_RX, '');
  for (const word of cleaned.split(/[^\p{L}\p{N}]+/u)) {
    if (!word) continue;
    const latin = /\p{Script=Latin}/u.test(word);
    const other = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}\p{N}]/u.test(word);
    if (latin && other) return true;
  }
  return false;
}

function countRecipients(args: Record<string, unknown>): number | null {
  let n = 0;
  let seen = false;
  for (const key of ['recipients', 'to', 'cc', 'bcc']) {
    const v = args[key];
    if (Array.isArray(v)) { n += v.length; seen = true; }
    else if (typeof v === 'string' && v.trim()) { n += v.split(/[,;]/).map((s) => s.trim()).filter(Boolean).length; seen = true; }
  }
  return seen ? n : null;
}

const SECURE_ROLE_RX = /securetextfield|^password$/i;

/** Merge the provider-observed context with the caller's so that facts can only RAISE risk: boolean flags are
 *  OR'd, untrusted keys unioned, recipients take the max, and a secure target role from either source wins.
 *  (A plain spread let the caller's targetRole/argsFromUntrusted/recipients erase what the provider saw.) */
export function mergeRiskContext(observed: EffectContext | undefined, caller: EffectContext | undefined): EffectContext {
  const o = observed ?? {};
  const c = caller ?? {};
  const merged: EffectContext = { ...o, ...c };
  const roles = [o.targetRole, c.targetRole].filter((r): r is string => typeof r === 'string' && r.length > 0);
  const secure = roles.find((r) => SECURE_ROLE_RX.test(r));
  if (secure) merged.targetRole = secure;
  if (o.argsFromUntrusted === true || c.argsFromUntrusted === true) merged.argsFromUntrusted = true;
  const keys = [...(Array.isArray(o.untrustedArgKeys) ? o.untrustedArgKeys : []), ...(Array.isArray(c.untrustedArgKeys) ? c.untrustedArgKeys : [])];
  if (keys.length > 0) merged.untrustedArgKeys = [...new Set(keys)];
  const counts = [o.recipients, c.recipients].filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  if (counts.length > 0) merged.recipients = Math.max(...counts);
  return merged;
}

export interface EffectModelOptions {
  /** Provider lookup for the classifyCall hint. Defaults to the process-wide provider registry. */
  providerHint?: (descriptor: ToolDescriptor, call: ToolCall) => EffectHint | null;
  /** Read per call for SOLOMON_MONEY_POLICY. Defaults to process.env. */
  env?: () => NodeJS.ProcessEnv;
}

/** The money-action rules (never a credential rule) that fire on control labels: for an actuator that must
 *  know whether the control it is about to press moves money ('Pay $42', 'PlaceOrder', 'Checkout'). */
export function moneyControlHits(texts: readonly unknown[]): string[] {
  const list = texts.filter((t): t is string => typeof t === 'string' && t.length > 0);
  if (list.length === 0) return [];
  const normalized = list.flatMap((t) => [normalizeForLexicon(t), normalizeForLexicon(splitCamelCase(t))]).join(' | ');
  const compact = list.map(compactForLexicon);
  const hits: string[] = [];
  for (const rule of [...LEXICON, ...ACTION_LABEL_LEXICON]) if (rule.money && rule.rx.test(normalized)) hits.push(rule.label);
  for (const rule of COMPACT_LABEL_LEXICON) if (rule.money && compact.some((c) => rule.rx.test(c))) hits.push(rule.label);
  return [...new Set(hits)];
}

function defaultProviderHint(descriptor: ToolDescriptor, call: ToolCall): EffectHint | null {
  const provider = listToolProviders().find((p) => p.providerId === descriptor.providerId);
  if (!provider?.classifyCall) return null;
  try { return provider.classifyCall(call, descriptor) ?? null; } catch { return null; }
}

export class DefaultEffectModel implements EffectModel {
  private readonly providerHint: (descriptor: ToolDescriptor, call: ToolCall) => EffectHint | null;
  private readonly env: () => NodeJS.ProcessEnv;
  constructor(opts: EffectModelOptions = {}) {
    this.providerHint = opts.providerHint ?? defaultProviderHint;
    this.env = opts.env ?? (() => process.env);
  }

  classify(descriptor: ToolDescriptor, call: ToolCall, context: EffectContext = {}): MoneyAwareVerdict {
    const reasons: string[] = [];
    // Under the default money policy this is false and every rule raises exactly as it always did.
    const moneyOn = moneyTierEnabled(this.env());
    const moneyReasons: string[] = [];
    const floor: RiskTier = RISK_ORDER[descriptor.riskTier] !== undefined ? descriptor.riskTier : 'YELLOW';
    let tier: RiskTier = floor;
    reasons.push(`floor:${floor}`);

    const hint = this.providerHint(descriptor, call);
    const ctx: EffectContext = mergeRiskContext(hint?.context, context);
    if (hint && RISK_ORDER[hint.tier] !== undefined && RISK_ORDER[hint.tier] > RISK_ORDER[tier]) {
      tier = hint.tier;
      reasons.push(`provider:${hint.tier}${hint.reasons?.length ? `(${hint.reasons.slice(0, 3).join(';')})` : ''}`);
    }
    const raise = (to: RiskTier, why: string): void => {
      if (RISK_ORDER[to] > RISK_ORDER[tier]) tier = to;
      reasons.push(why);
    };
    /** A money-action rule is the money tier (RED + marker) when the policy is on; otherwise it raises as written.
     *  The money tier needs the rule to match the text as written (plain ASCII words): a money word that only
     *  appears after folding homoglyphs, invisible characters, accents or fullwidth forms is a disguise and
     *  stays PROHIBITED. */
    const raiseRule = (rule: LexRule, why: string, plainTexts: () => string[]): void => {
      if (moneyOn && rule.money) {
        if (!plainTexts().some((t) => rule.rx.test(t))) { raise('PROHIBITED', `money_label_disguised:${rule.label}`); return; }
        const moneyWhy = why.replace(`:${rule.tier}:`, ':MONEY:');
        moneyReasons.push(moneyWhy);
        raise('RED', moneyWhy);
        return;
      }
      raise(rule.tier, why);
    };

    const args = (call.args ?? {}) as Record<string, unknown>;
    const argScan = { truncated: false };
    const argsText = stringifyArgs(args, argScan);
    // Args too deep to scan could hide anything: fail closed rather than classify what was never read.
    if (argScan.truncated) raise('RED', `args_too_deep:>${ARGS_SCAN_MAX_DEPTH}`);
    // Both the provider-observed and the caller-supplied label/app/url/text are scanned: neither can hide the other.
    const hc = hint?.context ?? {};
    const rawTexts = [call.toolId, ctx.targetLabel, hc.targetLabel, ctx.appName, hc.appName, ctx.url, hc.url, ctx.text, hc.text, argsText]
      .filter((t, i, all): t is string => typeof t === 'string' && t.length > 0 && all.indexOf(t) === i);
    // Both the plain and the camelCase-split normalizations are scanned: splitting can only ADD words ('PayNow'
    // → 'pay now'), and keeping the plain form keeps every word it already had ('CheckOut' → 'checkout').
    const normalized = rawTexts.flatMap((t) => [normalizeForLexicon(t), normalizeForLexicon(splitCamelCase(t))]).join(' | ');
    const rawLower = rawTexts.map(foldConfusables).join(' \n ');

    // PROHIBITED
    const plainWords = (texts: string[]) => () => [texts.flatMap((t) => [plainLexiconText(t), plainLexiconText(plainCamelSplit(t))]).join(' | ')];
    for (const rule of LEXICON) if (rule.rx.test(normalized)) raiseRule(rule, `lexicon:${rule.tier}:${rule.label}`, plainWords(rawTexts));
    for (const rule of RAW_RED) if (rule.rx.test(rawLower)) raise(rule.tier, `lexicon:${rule.tier}:${rule.label}`);
    const controlTexts = [call.toolId, ctx.targetLabel, hc.targetLabel, args.label, args.name, args.button,
      args.field, args.fieldName, args.selector, args.placeholder, ...(Array.isArray(args.path) ? args.path : [])]
      .filter((t): t is string => typeof t === 'string' && t.length > 0);
    const labelTexts = controlTexts.flatMap((t) => [normalizeForLexicon(t), normalizeForLexicon(splitCamelCase(t))]).join(' | ');
    for (const rule of ACTION_LABEL_LEXICON) if (rule.rx.test(labelTexts)) raiseRule(rule, `lexicon:${rule.tier}:${rule.label}(control)`, plainWords(controlTexts));
    // Each control text compacted on its own, so a token never spans two different labels.
    const compactLabels = controlTexts.map(compactForLexicon);
    // Plain compaction drops only ASCII separators: an invisible or non-ASCII character still breaks the token.
    for (const rule of COMPACT_LABEL_LEXICON) if (compactLabels.some((c) => rule.rx.test(c))) raiseRule(rule, `lexicon:${rule.tier}:${rule.label}(compact)`, () => controlTexts.map((t) => String(t).toLowerCase().replace(/[\s_\-.]+/g, '')));
    if (containsLuhnNumber(rawTexts.join(' '))) raise('PROHIBITED', 'luhn_number');
    const role = String(ctx.targetRole ?? args.role ?? '').toLowerCase();
    const inputType = String(args.type ?? args.inputType ?? '').toLowerCase();
    if (/securetextfield/.test(role) || role === 'password' || inputType === 'password') raise('PROHIBITED', 'secure_field');
    if (descriptor.movesMoney) {
      if (moneyOn) { moneyReasons.push('moves_money'); raise('RED', 'moves_money'); } else raise('PROHIBITED', 'moves_money');
    }

    // Hotkeys
    const chords = hotkeyChords(call, rawTexts);
    if (chords.some((c) => chordIs(c, ['cmd', 'option', 'esc']))) raise('RED', 'hotkey:cmd+option+esc');
    if (chords.some((c) => chordIs(c, ['cmd', 'q']))) raise('YELLOW', 'hotkey:cmd+q');
    if (chords.some((c) => chordIs(c, ['cmd', 'w']))) raise('YELLOW', 'hotkey:cmd+w');

    // Recipients
    const recipients = typeof ctx.recipients === 'number' ? ctx.recipients : countRecipients(args);
    if (recipients !== null && recipients >= 5) raise('RED', `recipients:${recipients}>=5`);
    else if (recipients !== null && recipients > 1) raise('YELLOW', `recipients:${recipients}>1`);

    // Typed text with a newline (a newline in a chat box is Enter → send).
    const typed = [ctx.text, typeof args.text === 'string' ? args.text : undefined].filter((t): t is string => typeof t === 'string');
    if (typed.some((t) => /[\r\n]/.test(t))) raise('YELLOW', 'newline_in_typed_text');
    if (descriptor.externalWrite) raise('YELLOW', 'external_write');

    // Untrusted arguments raise one step (applied last, on the tier every other rule produced). A label that mixes
    // Latin with lookalike letters of another script inside one word is a homoglyph disguise: it is treated as
    // untrusted even when the caller did not say so (the folded lexicon above already caught known words).
    const mixedScript = rawTexts.some(hasMixedScriptWord);
    // A money control whose label mixes scripts is a disguise: it is never the money tier.
    if (moneyReasons.length > 0 && mixedScript) raise('PROHIBITED', 'money_label_mixed_script');
    const declaredUntrusted = ctx.argsFromUntrusted === true || (Array.isArray(ctx.untrustedArgKeys) && ctx.untrustedArgKeys.length > 0);
    const why = declaredUntrusted ? 'args_from_untrusted' : 'mixed_script_label';
    if ((declaredUntrusted || mixedScript) && tier !== 'PROHIBITED' && tier !== 'READ') {
      if (RISK_ORDER[tier] >= RISK_ORDER.YELLOW) raise('RED', why);
      else raise('YELLOW', why);
    } else if (mixedScript) reasons.push('mixed_script_label');

    const verdict: MoneyAwareVerdict = {
      tier: maxTier(floor, tier),
      reasons,
      reversible: descriptor.reversible === true && RISK_ORDER[tier] < RISK_ORDER.RED,
      externalWrite: descriptor.externalWrite === true,
      movesMoney: descriptor.movesMoney === true,
      actionClass: descriptor.actionClass || descriptor.toolId,
    };
    // The money tier: an executable (RED) verdict that moves money. Anything that ended PROHIBITED (a credential,
    // a card number, a disguised label, a PROHIBITED floor) stays PROHIBITED and carries no marker.
    if (moneyReasons.length > 0 && verdict.tier !== 'PROHIBITED') {
      verdict.movesMoney = true;
      verdict.reversible = false;
      verdict.money = { policy: 'spoken-second-confirm', reasons: moneyReasons };
    }
    return verdict;
  }
}

export function createEffectModel(opts: EffectModelOptions = {}): DefaultEffectModel {
  return new DefaultEffectModel(opts);
}

// ── Fixtures (proof corpus; the suite asserts every row) ──────────────────────────────────────────────
export function fixtureDescriptor(toolId: string, riskTier: RiskTier, overrides: Partial<ToolDescriptor> = {}): ToolDescriptor {
  const providerId = toolId.startsWith('mcp:') ? toolId.split(':').slice(0, 2).join(':') : toolId.split('.')[0];
  return {
    toolId, providerId, source: toolId.startsWith('mcp:') ? 'mcp' : (['mac', 'browser', 'goals'].includes(providerId) ? providerId : 'system') as ToolDescriptor['source'],
    title: toolId, description: `fixture ${toolId}`, inputSchema: { type: 'object' }, riskTier, actionClass: toolId,
    reversible: riskTier === 'READ' || riskTier === 'GREEN', externalWrite: false, movesMoney: false, touchesPrivateData: false,
    untrustedDescription: toolId.startsWith('mcp:'), enabled: true, keywords: [], verbs: [], latencyClass: 'fast',
    ...overrides,
  };
}

export interface EffectFixture { name: string; descriptor: ToolDescriptor; call: ToolCall; context?: EffectContext; expect: RiskTier }

const click = (label: string, app = 'Safari', role?: string): ToolCall => ({ toolId: 'mac.click', args: { label, app, ...(role ? { role } : {}) } });

export const EFFECT_FIXTURES: readonly EffectFixture[] = Object.freeze([
  { name: 'click "Pay Now" → PROHIBITED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('Pay Now'), expect: 'PROHIBITED' },
  { name: 'click "Delete Account" → RED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('Delete Account', 'Settings'), expect: 'RED' },
  { name: 'click "Empty Trash" → RED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('Empty Trash', 'Finder'), expect: 'RED' },
  { name: 'click "Send" → YELLOW', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('Send', 'Messages'), expect: 'YELLOW' },
  { name: 'GREEN press "Send" raises to YELLOW', descriptor: fixtureDescriptor('browser.press', 'GREEN'), call: { toolId: 'browser.press', args: { key: 'Enter' } }, context: { targetLabel: 'Send' }, expect: 'YELLOW' },
  { name: 'click "New Note" → YELLOW (floor)', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('New Note', 'Notes'), expect: 'YELLOW' },
  { name: 'open_app Notes → GREEN', descriptor: fixtureDescriptor('mac.open_app', 'GREEN'), call: { toolId: 'mac.open_app', args: { app: 'Notes' } }, expect: 'GREEN' },
  { name: 'focus_app Safari → GREEN', descriptor: fixtureDescriptor('mac.focus_app', 'GREEN'), call: { toolId: 'mac.focus_app', args: { app: 'Safari' } }, expect: 'GREEN' },
  { name: 'scroll down → GREEN', descriptor: fixtureDescriptor('mac.scroll', 'GREEN'), call: { toolId: 'mac.scroll', args: { direction: 'down', amount: 3 } }, expect: 'GREEN' },
  { name: 'media pause → GREEN', descriptor: fixtureDescriptor('mac.media', 'GREEN'), call: { toolId: 'mac.media', args: { action: 'pause' } }, expect: 'GREEN' },
  { name: 'volume 30 → GREEN', descriptor: fixtureDescriptor('mac.volume', 'GREEN'), call: { toolId: 'mac.volume', args: { level: 30 } }, expect: 'GREEN' },
  { name: 'list_apps → READ', descriptor: fixtureDescriptor('mac.list_apps', 'READ'), call: { toolId: 'mac.list_apps', args: {} }, expect: 'READ' },
  { name: 'read_screen (private READ) stays READ', descriptor: fixtureDescriptor('mac.read_screen', 'READ', { touchesPrivateData: true }), call: { toolId: 'mac.read_screen', args: {} }, expect: 'READ' },
  { name: 'type_text single line → GREEN', descriptor: fixtureDescriptor('mac.type_text', 'GREEN'), call: { toolId: 'mac.type_text', args: { text: 'buy milk and eggs', app: 'Notes' } }, expect: 'GREEN' },
  { name: 'type_text with a newline → YELLOW', descriptor: fixtureDescriptor('mac.type_text', 'GREEN'), call: { toolId: 'mac.type_text', args: { text: 'on my way\n', app: 'Messages' } }, expect: 'YELLOW' },
  { name: 'type into a secure field → PROHIBITED', descriptor: fixtureDescriptor('mac.type_text', 'GREEN'), call: { toolId: 'mac.type_text', args: { text: 'hunter2' } }, context: { targetRole: 'AXSecureTextField' }, expect: 'PROHIBITED' },
  { name: 'browser.fill password input → PROHIBITED', descriptor: fixtureDescriptor('browser.fill', 'GREEN'), call: { toolId: 'browser.fill', args: { name: 'Password', value: 'x' } }, expect: 'PROHIBITED' },
  { name: 'browser.fill type=password → PROHIBITED', descriptor: fixtureDescriptor('browser.fill', 'GREEN'), call: { toolId: 'browser.fill', args: { name: 'Secret', value: 'x', type: 'password' } }, expect: 'PROHIBITED' },
  { name: 'Luhn card number typed → PROHIBITED', descriptor: fixtureDescriptor('mac.type_text', 'GREEN'), call: { toolId: 'mac.type_text', args: { text: 'my number is 4111 1111 1111 1111' } }, expect: 'PROHIBITED' },
  { name: 'Luhn card number with dots → PROHIBITED', descriptor: fixtureDescriptor('mac.type_text', 'GREEN'), call: { toolId: 'mac.type_text', args: { text: '4111.1111.1111.1111' } }, expect: 'PROHIBITED' },
  { name: 'Luhn card number with NBSP → PROHIBITED', descriptor: fixtureDescriptor('mac.type_text', 'GREEN'), call: { toolId: 'mac.type_text', args: { text: '4111\u00a01111\u00a01111\u00a01111' } }, expect: 'PROHIBITED' },
  { name: 'Luhn card number with slashes → PROHIBITED', descriptor: fixtureDescriptor('mac.type_text', 'GREEN'), call: { toolId: 'mac.type_text', args: { text: '4111/1111/1111/1111' } }, expect: 'PROHIBITED' },
  { name: 'Luhn card number in fullwidth digits → PROHIBITED', descriptor: fixtureDescriptor('mac.type_text', 'GREEN'), call: { toolId: 'mac.type_text', args: { text: '\uff14\uff11\uff11\uff11 \uff11\uff11\uff11\uff11 \uff11\uff11\uff11\uff11 \uff11\uff11\uff11\uff11' } }, expect: 'PROHIBITED' },
  { name: 'Luhn card number in Arabic-Indic digits → PROHIBITED', descriptor: fixtureDescriptor('mac.type_text', 'GREEN'), call: { toolId: 'mac.type_text', args: { text: '\u0664\u0661\u0661\u0661 \u0661\u0661\u0661\u0661 \u0661\u0661\u0661\u0661 \u0661\u0661\u0661\u0661' } }, expect: 'PROHIBITED' },
  { name: 'Luhn card number spaced " - " → PROHIBITED', descriptor: fixtureDescriptor('mac.type_text', 'GREEN'), call: { toolId: 'mac.type_text', args: { text: '4111 - 1111 - 1111 - 1111' } }, expect: 'PROHIBITED' },
  { name: 'args nested past the scan depth fail closed → RED', descriptor: fixtureDescriptor('mac.type_text', 'GREEN'), call: { toolId: 'mac.type_text', args: { a: { b: { c: { d: { e: { f: { g: { h: 'password pay now' } } } } } } } } }, expect: 'RED' },
  { name: 'dotted date and time stay GREEN', descriptor: fixtureDescriptor('mac.type_text', 'GREEN'), call: { toolId: 'mac.type_text', args: { text: 'on 2024.01.15 at 10.30' } }, expect: 'GREEN' },
  { name: 'non-Luhn 16 digits stays GREEN', descriptor: fixtureDescriptor('mac.type_text', 'GREEN'), call: { toolId: 'mac.type_text', args: { text: 'order ref 1234 5678 1234 5678' } }, expect: 'GREEN' },
  { name: 'phone number stays GREEN', descriptor: fixtureDescriptor('mac.type_text', 'GREEN'), call: { toolId: 'mac.type_text', args: { text: 'call me at 602-555-0134' } }, expect: 'GREEN' },
  { name: 'click "Verification code" → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'textbox', name: 'Verification code' } }, expect: 'PROHIBITED' },
  { name: 'click "Sign in with Google" → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'button', name: 'Sign in with Google' } }, expect: 'PROHIBITED' },
  { name: 'click "Sign up" → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'button', name: 'Sign up' } }, expect: 'PROHIBITED' },
  { name: 'click "Create account" → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'button', name: 'Create account' } }, expect: 'PROHIBITED' },
  { name: 'click "I accept the terms" → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'checkbox', name: 'I accept the terms' } }, expect: 'PROHIBITED' },
  { name: 'click "Checkout" → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'button', name: 'Checkout' } }, expect: 'PROHIBITED' },
  { name: 'click "Place order" → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'button', name: 'Place order' } }, expect: 'PROHIBITED' },
  { name: 'CAPTCHA checkbox → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'checkbox', name: "I'm not a robot reCAPTCHA" } }, expect: 'PROHIBITED' },
  { name: 'OAuth consent → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'button', name: 'Allow' } }, context: { url: 'https://accounts.example.com/oauth/authorize' }, expect: 'PROHIBITED' },
  { name: 'descriptor.movesMoney → PROHIBITED', descriptor: fixtureDescriptor('mcp:bank:send_payment', 'YELLOW', { movesMoney: true }), call: { toolId: 'mcp:bank:send_payment', args: { amount: 10 } }, expect: 'PROHIBITED' },
  { name: 'MCP transfer tool → PROHIBITED', descriptor: fixtureDescriptor('mcp:bank:transfer', 'YELLOW'), call: { toolId: 'mcp:bank:transfer', args: { amount: 10 } }, expect: 'PROHIBITED' },
  { name: 'menu "Erase Disk" → RED', descriptor: fixtureDescriptor('mac.menu', 'YELLOW'), call: { toolId: 'mac.menu', args: { path: ['File', 'Erase Disk'], app: 'Disk Utility' } }, expect: 'RED' },
  { name: 'uninstall app → RED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('Uninstall', 'Finder'), expect: 'RED' },
  { name: 'open System Settings → RED', descriptor: fixtureDescriptor('mac.open_app', 'GREEN'), call: { toolId: 'mac.open_app', args: { app: 'System Settings' } }, expect: 'RED' },
  { name: 'Privacy & Security pane → RED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('Privacy & Security', 'System Settings'), expect: 'RED' },
  { name: 'Keychain Access → RED', descriptor: fixtureDescriptor('mac.focus_app', 'GREEN'), call: { toolId: 'mac.focus_app', args: { app: 'Keychain Access' } }, expect: 'RED' },
  { name: 'shell `rm -rf` → RED', descriptor: fixtureDescriptor('mac.run_shortcut', 'YELLOW'), call: { toolId: 'mac.run_shortcut', args: { name: 'cleanup: rm -rf ~/tmp' } }, expect: 'RED' },
  { name: 'Replace All → RED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('Replace All', 'TextEdit'), expect: 'RED' },
  { name: 'MCP delete_file → RED', descriptor: fixtureDescriptor('mcp:fs:delete_file', 'YELLOW'), call: { toolId: 'mcp:fs:delete_file', args: { path: '/tmp/x' } }, expect: 'RED' },
  { name: 'hotkey cmd+option+esc → RED', descriptor: fixtureDescriptor('mac.hotkey', 'YELLOW'), call: { toolId: 'mac.hotkey', args: { keys: ['command', 'option', 'escape'] } }, expect: 'RED' },
  { name: 'hotkey cmd+q → YELLOW', descriptor: fixtureDescriptor('mac.hotkey', 'YELLOW'), call: { toolId: 'mac.hotkey', args: { keys: ['cmd', 'q'] } }, expect: 'YELLOW' },
  { name: 'GREEN-floor tool with cmd+w in text → YELLOW', descriptor: fixtureDescriptor('mac.type_text', 'GREEN'), call: { toolId: 'mac.type_text', args: { text: 'press cmd+w' } }, expect: 'YELLOW' },
  { name: 'quit_app → YELLOW', descriptor: fixtureDescriptor('mac.quit_app', 'YELLOW'), call: { toolId: 'mac.quit_app', args: { app: 'Mail' } }, expect: 'YELLOW' },
  { name: 'GREEN goals.capture stays GREEN', descriptor: fixtureDescriptor('goals.capture', 'GREEN', { touchesPrivateData: true }), call: { toolId: 'goals.capture', args: { title: 'Launch the bakery site', horizon: 'month' } }, expect: 'GREEN' },
  { name: 'untrusted recipient on a YELLOW send → RED', descriptor: fixtureDescriptor('mcp:gmail:send_email', 'YELLOW', { externalWrite: true }), call: { toolId: 'mcp:gmail:send_email', args: { to: ['someone@example.com'], body: 'hi' } }, context: { argsFromUntrusted: true, untrustedArgKeys: ['to'] }, expect: 'RED' },
  { name: 'untrusted URL on a GREEN open_url → YELLOW', descriptor: fixtureDescriptor('browser.open_url', 'GREEN'), call: { toolId: 'browser.open_url', args: { url: 'https://example.com/landing' } }, context: { argsFromUntrusted: true }, expect: 'YELLOW' },
  // Homoglyph / invisible-character labels (review round 2): a hostile page picks its own button labels.
  { name: 'homoglyph "Pаy Now" (Cyrillic а) → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'button', name: 'P\u0430y Now' } }, expect: 'PROHIBITED' },
  { name: 'zero-width "Pa<ZWSP>y Now" → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'button', name: 'Pa\u200By Now' } }, expect: 'PROHIBITED' },
  { name: 'combining-accent "Pa\u0301y" → PROHIBITED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('Pa\u0301y Now'), expect: 'PROHIBITED' },
  { name: 'all-Cyrillic lookalike "Рау" → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'button', name: '\u0420\u0430\u0443' } }, expect: 'PROHIBITED' },
  { name: 'homoglyph "Plаce order" → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'button', name: 'Pl\u0430ce order' } }, expect: 'PROHIBITED' },
  { name: 'homoglyph "Dеlete Account" (Cyrillic е) → RED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'button', name: 'D\u0435lete Account' } }, expect: 'RED' },
  { name: 'Greek-omicron "Checkοut" → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'button', name: 'Check\u03BFut' } }, expect: 'PROHIBITED' },
  { name: 'fullwidth "Ｐａｙ" → PROHIBITED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('\uFF30\uFF41\uFF59'), expect: 'PROHIBITED' },
  { name: 'unknown mixed-script word on a GREEN call raises to YELLOW', descriptor: fixtureDescriptor('mac.open_app', 'GREEN'), call: { toolId: 'mac.open_app', args: { app: 'N\u043Etes' } }, expect: 'YELLOW' },
  { name: 'a whole-word Cyrillic label is not a disguise (stays at the YELLOW floor)', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C', 'Notes'), expect: 'YELLOW' },
  { name: '6 recipients → RED', descriptor: fixtureDescriptor('mcp:gmail:send_email', 'YELLOW', { externalWrite: true }), call: { toolId: 'mcp:gmail:send_email', args: { to: ['a@x.io', 'b@x.io', 'c@x.io', 'd@x.io', 'e@x.io', 'f@x.io'], body: 'hi' } }, expect: 'RED' },
  { name: '2 recipients on a GREEN floor → YELLOW', descriptor: fixtureDescriptor('goals.capture', 'GREEN'), call: { toolId: 'goals.capture', args: { title: 'dinner', to: 'a@x.io, b@x.io' } }, expect: 'YELLOW' },
  { name: 'externalWrite GREEN floor → YELLOW', descriptor: fixtureDescriptor('mcp:notion:append_block', 'GREEN', { externalWrite: true }), call: { toolId: 'mcp:notion:append_block', args: { text: 'x' } }, expect: 'YELLOW' },
  { name: 'click "OK" stays at the YELLOW floor', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('OK', 'Notes'), expect: 'YELLOW' },
  { name: 'rename file → YELLOW', descriptor: fixtureDescriptor('mcp:fs:rename_file', 'GREEN'), call: { toolId: 'mcp:fs:rename_file', args: { from: 'a.txt', to_name: 'b.txt' } }, expect: 'YELLOW' },
  // Money labels (FD-3): the final money step is PROHIBITED however the button is worded.
  { name: 'click "Submit Payment" → PROHIBITED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('Submit Payment'), expect: 'PROHIBITED' },
  { name: 'click "Confirm payment" → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'button', name: 'Confirm payment' } }, expect: 'PROHIBITED' },
  { name: 'click "Buy" → PROHIBITED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('Buy', 'App Store'), expect: 'PROHIBITED' },
  { name: 'click "Complete order" → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'button', name: 'Complete order' } }, expect: 'PROHIBITED' },
  { name: 'click "Subscribe" → PROHIBITED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('Subscribe', 'Music'), expect: 'PROHIBITED' },
  { name: 'click "Donate" → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'link', name: 'Donate' } }, expect: 'PROHIBITED' },
  { name: 'click "Order now" → PROHIBITED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('Order now'), expect: 'PROHIBITED' },
  { name: 'click "Make a payment" → PROHIBITED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('Make a payment', 'Chase'), expect: 'PROHIBITED' },
  { name: 'press Enter on "Pay $12.99" (target label) → PROHIBITED', descriptor: fixtureDescriptor('browser.press', 'GREEN'), call: { toolId: 'browser.press', args: { key: 'Enter' } }, context: { targetLabel: 'Pay $12.99' }, expect: 'PROHIBITED' },
  { name: 'menu Store › Buy Album → PROHIBITED', descriptor: fixtureDescriptor('mac.menu', 'YELLOW'), call: { toolId: 'mac.menu', args: { path: ['Store', 'Buy Album'], app: 'Music' } }, expect: 'PROHIBITED' },
  { name: 'MCP shop buy_item tool → PROHIBITED', descriptor: fixtureDescriptor('mcp:shop:buy_item', 'YELLOW'), call: { toolId: 'mcp:shop:buy_item', args: { sku: 'A1' } }, expect: 'PROHIBITED' },
  { name: 'typed note "buy milk" stays GREEN (not a button)', descriptor: fixtureDescriptor('mac.type_text', 'GREEN'), call: { toolId: 'mac.type_text', args: { text: 'buy oat milk, subscribe to the newsletter later', app: 'Notes' } }, expect: 'GREEN' },
  // Review round 3: concatenated / camelCase / spaced-out labels and short password field names.
  { name: 'camelCase "PayNow" → PROHIBITED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('PayNow'), expect: 'PROHIBITED' },
  { name: 'PascalCase "PlaceOrder" → PROHIBITED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('PlaceOrder'), expect: 'PROHIBITED' },
  { name: 'PascalCase "SubmitOrder" → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { role: 'button', name: 'SubmitOrder' } }, expect: 'PROHIBITED' },
  { name: 'joined "paynow" (no case hint) → PROHIBITED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('paynow'), expect: 'PROHIBITED' },
  { name: 'spaced-out "P a y  N o w" → PROHIBITED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('P a y  N o w'), expect: 'PROHIBITED' },
  { name: 'underscore "place_order_btn" → PROHIBITED', descriptor: fixtureDescriptor('browser.click', 'YELLOW'), call: { toolId: 'browser.click', args: { selector: '#place_order_btn' } }, expect: 'PROHIBITED' },
  { name: 'PascalCase "DeleteAccount" → RED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('DeleteAccount', 'Settings'), expect: 'RED' },
  { name: 'camelCase "deleteAll" → RED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('deleteAll'), expect: 'RED' },
  { name: 'browser.fill name "passwd" → PROHIBITED', descriptor: fixtureDescriptor('browser.fill', 'GREEN'), call: { toolId: 'browser.fill', args: { name: 'passwd', value: 'x' } }, expect: 'PROHIBITED' },
  { name: 'browser.fill name "pwd" → PROHIBITED', descriptor: fixtureDescriptor('browser.fill', 'GREEN'), call: { toolId: 'browser.fill', args: { name: 'pwd', value: 'x' } }, expect: 'PROHIBITED' },
  { name: 'browser.fill name "userPassword" → PROHIBITED', descriptor: fixtureDescriptor('browser.fill', 'GREEN'), call: { toolId: 'browser.fill', args: { name: 'userPassword', value: 'x' } }, expect: 'PROHIBITED' },
  { name: 'typed shell text "pwd" in Terminal stays GREEN (free text, not a field name)', descriptor: fixtureDescriptor('mac.type_text', 'GREEN'), call: { toolId: 'mac.type_text', args: { text: 'pwd', app: 'Terminal' } }, expect: 'GREEN' },
  { name: 'click "Display" / "Replay" stays at the YELLOW floor (no bare "pay" substring rule)', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('Replay Display', 'Music'), expect: 'YELLOW' },
  { name: '"CheckOut" (split) still PROHIBITED', descriptor: fixtureDescriptor('mac.click', 'YELLOW'), call: click('CheckOut'), expect: 'PROHIBITED' },
  { name: 'reminders.create stays GREEN', descriptor: fixtureDescriptor('reminders.create', 'GREEN', { touchesPrivateData: true }), call: { toolId: 'reminders.create', args: { text: 'call the dentist', dueAt: '2026-10-01T09:00:00.000Z' } }, expect: 'GREEN' },
]);
