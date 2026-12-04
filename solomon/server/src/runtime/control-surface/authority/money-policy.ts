// MONEY POLICY (Sol Ghost): "voice authority is for actions, except money, which requires a secondary voice
// confirmation." Selected by SOLOMON_MONEY_POLICY:
//
//   prohibited (default, and any value that is not exactly the one below)
//       The final step of moving money is PROHIBITED, as it always was. Nothing here changes behaviour.
//   spoken-second-confirm
//       A money ACTION (a movesMoney descriptor, or the money-action lexicon: pay, buy, checkout, place order,
//       transfer, wire, withdraw, donate, subscribe, …) is a MONEY tier instead of PROHIBITED. Credentials and
//       secrets stay PROHIBITED under every policy (card numbers, CVV, Luhn runs, passwords, codes, 2FA,
//       CAPTCHA, OAuth / sign in with, sign up, create account, accept terms). The flow is:
//         1. the proposal names the action, the amount and the payee (both must be determinable from the tool
//            args, the evidence or the bound page/AX labels; otherwise it is refused — never guessed);
//         2. the owner's yes (owner_voice or operator_typed only);
//         3. Solomon asks for a second, exact spoken confirmation that repeats the amount and the payee;
//         4. only a matching second confirmation (owner_voice, within 60 s of the yes, bound to the proposal's
//            argsHash, single use) mints the approval. A wrong amount or payee cancels the proposal.
//
// The money tier is carried as a RED verdict with a `money` marker (the frozen cs-v2 contract has no tier for
// it). Every consumer that does not know the marker therefore still treats the call as RED (never automatic),
// and the ToolGate and consumeApproval refuse a money call whose approval did not come from step 4.

import { parseReply, type EffectContext, type EffectVerdict, type ToolCall } from '../contracts.js';

export const MONEY_POLICY_ENV = 'SOLOMON_MONEY_POLICY';
export type MoneyPolicy = 'prohibited' | 'spoken-second-confirm';
export const MONEY_SPOKEN_SECOND_CONFIRM: MoneyPolicy = 'spoken-second-confirm';
/** The second spoken confirmation must arrive within this long after the owner's yes. */
export const MONEY_SECOND_CONFIRM_TTL_MS = 60_000;
/** How long the proposal itself waits for the first yes. */
export const MONEY_PROPOSAL_TTL_MS = 60_000;

/** Fail closed: only 'spoken-second-confirm' (case and surrounding spaces ignored) turns the money tier on. */
export function moneyPolicy(env: NodeJS.ProcessEnv | undefined = process.env): MoneyPolicy {
  const raw = String(env?.[MONEY_POLICY_ENV] ?? '').trim().toLowerCase();
  return raw === MONEY_SPOKEN_SECOND_CONFIRM ? MONEY_SPOKEN_SECOND_CONFIRM : 'prohibited';
}
export function moneyTierEnabled(env: NodeJS.ProcessEnv | undefined = process.env): boolean {
  return moneyPolicy(env) === MONEY_SPOKEN_SECOND_CONFIRM;
}

// ── The money marker on a verdict ─────────────────────────────────────────────────────────────────────
export interface MoneyVerdictInfo { policy: 'spoken-second-confirm'; reasons: string[] }
export type MoneyAwareVerdict = EffectVerdict & { money?: MoneyVerdictInfo };
export function isMoneyVerdict(v: unknown): v is EffectVerdict & { money: MoneyVerdictInfo } {
  const m = (v as { money?: { policy?: unknown } } | null | undefined)?.money;
  return !!m && typeof m === 'object' && m.policy === MONEY_SPOKEN_SECOND_CONFIRM;
}

// ── Spoken lines ──────────────────────────────────────────────────────────────────────────────────────
export const MONEY_SPOKEN = Object.freeze({
  factsMissing: "I can't see the amount and who it goes to, so I won't do it.",
  localProgram: 'A local program asked me to move money. Only you can start a payment, so I did not propose it.',
  proposed: (facts: Pick<MoneyFacts, 'amountSpoken' | 'payeeDisplay'>) => ` This moves money: ${facts.amountSpoken} to ${facts.payeeDisplay}. Say "yes" to continue, or "cancel".`,
  awaitingYes: 'This moves money. Say "yes" to continue, or "cancel".',
  secondPrompt: (phrase: string) => `To pay, say: "${phrase}". Or say "cancel".`,
  secondMustBeSpoken: (phrase: string) => `A payment needs your word, not a click. Say: "${phrase}". Or say "cancel".`,
  mismatch: "That didn't match the amount and who it goes to, so I cancelled it. Nothing was paid.",
  argsDrift: 'The payment changed after you heard it, so I cancelled it. Nothing was paid.',
  policyOff: "Moving money is switched off, so I cancelled that. Nothing was paid.",
});

// ── Amounts ───────────────────────────────────────────────────────────────────────────────────────────
export interface MoneyAmount { minor: number; currency: string | null }

const SYMBOL_CURRENCY: Readonly<Record<string, string>> = Object.freeze({ $: 'USD', '€': 'EUR', '£': 'GBP' });
const CODE_CURRENCY = new Set(['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'MXN', 'NZD', 'CHF']);
const WORD_CURRENCY: Readonly<Record<string, string>> = Object.freeze({
  dollar: 'USD', dollars: 'USD', buck: 'USD', bucks: 'USD', usd: 'USD',
  euro: 'EUR', euros: 'EUR', eur: 'EUR',
  pound: 'GBP', pounds: 'GBP', quid: 'GBP', gbp: 'GBP',
  cad: 'CAD', aud: 'AUD', mxn: 'MXN', nzd: 'NZD', chf: 'CHF',
});
const MINOR_WORDS = new Set(['cent', 'cents', 'penny', 'pence', 'centavos']);
const SMALL_NUMBERS: Readonly<Record<string, number>> = Object.freeze({
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
});
const TENS: Readonly<Record<string, number>> = Object.freeze({ twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 });
const SCALES: Readonly<Record<string, number>> = Object.freeze({ hundred: 100, thousand: 1_000, million: 1_000_000 });

/** Own-key lookup: a word such as 'constructor' is never a number or a currency. */
function has(map: Readonly<Record<string, unknown>>, key: string | undefined): boolean {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(map, key);
}
function isNumberWord(w: string | undefined): boolean { return has(SMALL_NUMBERS, w) || has(TENS, w) || has(SCALES, w); }

/** Tokens for amount and phrase parsing: currency symbols, numbers (commas dropped, a decimal point kept)
 *  and words. 'forty-two' splits into two words; '$1,234.50' is ['$', '1234.50']. */
export function moneyTokens(text: string): string[] {
  const t = String(text ?? '').normalize('NFKC').toLowerCase().replace(/[‘’ʼ]/g, "'")
    .replace(/(\d),(?=\d{3}\b)/g, '$1');
  return t.match(/[$€£]|\d+(?:\.\d+)?|[\p{L}]+(?:'[\p{L}]+)?/gu) ?? [];
}

/** Major-unit decimal text → minor units, or null when it is not a whole number of cents. */
function decimalToMinor(text: string): number | null {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) return null;
  const major = Number(m[1]);
  const cents = m[2] ? Number(m[2].padEnd(2, '0')) : 0;
  const minor = major * 100 + cents;
  return Number.isSafeInteger(minor) ? minor : null;
}

/** Parse number words starting at tokens[i]: returns the value and how many tokens it used. */
function parseNumberWords(tokens: string[], i: number): { value: number; used: number } | null {
  let total = 0;
  let current = 0;
  let used = 0;
  let any = false;
  let j = i;
  while (j < tokens.length) {
    const w = tokens[j];
    if (w === 'a' && j + 1 < tokens.length && (tokens[j + 1] === 'hundred' || tokens[j + 1] === 'thousand') && !any) { current = 1; any = true; j += 1; used = j - i; continue; }
    if (w === 'and' && any && (has(SMALL_NUMBERS, tokens[j + 1]) || has(TENS, tokens[j + 1])) && has(SCALES, tokens[j - 1])) { j += 1; continue; }
    if (has(SMALL_NUMBERS, w)) { current += SMALL_NUMBERS[w]; any = true; }
    else if (has(TENS, w)) { current += TENS[w]; any = true; }
    else if (w === 'hundred') { if (!any) break; current = (current || 1) * 100; }
    else if (w === 'thousand' || w === 'million') { if (!any) break; total += (current || 1) * SCALES[w]; current = 0; }
    else break;
    j += 1;
    used = j - i;
  }
  return any ? { value: total + current, used } : null;
}

/** Every amount spoken or written in a text: '$42', '42 dollars', '42.50', '42 dollars and 50 cents',
 *  'forty two dollars', 'USD 10', '50 cents'. A bare number is an amount with no currency. */
export function parseSpokenAmounts(text: string): MoneyAmount[] {
  const tokens = moneyTokens(text);
  const out: MoneyAmount[] = [];
  let i = 0;
  while (i < tokens.length) {
    let currency: string | null = null;
    let j = i;
    if (has(SYMBOL_CURRENCY, tokens[j])) { currency = SYMBOL_CURRENCY[tokens[j]]; j += 1; }
    else if (CODE_CURRENCY.has(String(tokens[j]).toUpperCase()) && j + 1 < tokens.length && /^\d/.test(tokens[j + 1])) { currency = tokens[j].toUpperCase(); j += 1; }
    let minor: number | null = null;
    if (j < tokens.length && /^\d/.test(tokens[j])) {
      minor = decimalToMinor(tokens[j]);
      j += 1;
      if (minor !== null && !tokens[j - 1].includes('.') && (tokens[j] === 'thousand' || tokens[j] === 'million')) { minor *= SCALES[tokens[j]]; j += 1; }
    } else if (j < tokens.length && (isNumberWord(tokens[j]) || tokens[j] === 'a')) {
      const words = parseNumberWords(tokens, j);
      if (words) { minor = words.value * 100; j += words.used; }
    }
    if (minor === null) { i = currency ? j : i + 1; continue; }
    // "50 cents" on its own.
    if (currency === null && MINOR_WORDS.has(tokens[j])) {
      out.push({ minor: minor / 100, currency: null });
      i = j + 1;
      continue;
    }
    if (has(WORD_CURRENCY, tokens[j])) {
      const named = WORD_CURRENCY[tokens[j]];
      if (currency && currency !== named) currency = `${currency}|${named}`; // contradictory: never equal to any real currency
      else currency = named;
      j += 1;
      // "... and 50 cents" / "... 50 cents"
      let k = j;
      if (tokens[k] === 'and') k += 1;
      let cents: number | null = null;
      let used = 0;
      if (k < tokens.length && /^\d+$/.test(tokens[k])) { cents = Number(tokens[k]); used = 1; }
      else if (k < tokens.length && isNumberWord(tokens[k])) { const w = parseNumberWords(tokens, k); if (w) { cents = w.value; used = w.used; } }
      if (cents !== null && cents < 100 && MINOR_WORDS.has(tokens[k + used]) && minor % 100 === 0) { minor += cents; j = k + used + 1; }
    }
    out.push({ minor, currency });
    i = j;
  }
  return out.filter((a) => Number.isSafeInteger(a.minor) && a.minor >= 0);
}

/** Amounts that carry an explicit currency marker ('$42', '42 USD', 'EUR 5'): what a control label can bind. */
export function parseLabelledAmounts(text: string): MoneyAmount[] {
  return parseSpokenAmounts(text).filter((a) => a.currency !== null && !a.currency.includes('|'));
}

function currencyName(currency: string | null, minor: number): { major: string; minorWord: string | null } {
  const one = Math.floor(minor / 100) === 1;
  switch (currency) {
    case 'USD': return { major: one ? 'dollar' : 'dollars', minorWord: 'cents' };
    case 'EUR': return { major: one ? 'euro' : 'euros', minorWord: 'cents' };
    case 'GBP': return { major: one ? 'pound' : 'pounds', minorWord: 'pence' };
    default: return { major: currency ?? '', minorWord: null };
  }
}

/** '42 dollars', '42 dollars and 50 cents', '1 dollar', '42.50 CAD', '42' (no currency known). */
export function formatAmountSpoken(amount: MoneyAmount): string {
  const major = Math.floor(amount.minor / 100);
  const cents = amount.minor % 100;
  const names = currencyName(amount.currency, amount.minor);
  if (names.minorWord) {
    if (cents === 0) return `${major} ${names.major}`;
    if (major === 0) return `${cents} ${cents === 1 && names.minorWord === 'cents' ? 'cent' : names.minorWord}`;
    return `${major} ${names.major} and ${cents} ${cents === 1 && names.minorWord === 'cents' ? 'cent' : names.minorWord}`;
  }
  const num = cents === 0 ? String(major) : `${major}.${String(cents).padStart(2, '0')}`;
  return names.major ? `${num} ${names.major}` : num;
}

// ── Payees ────────────────────────────────────────────────────────────────────────────────────────────
const PAYEE_MAX = 80;

function cleanPayee(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const s = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[.;:,]+$/, '').trim();
  if (!s || s.length > PAYEE_MAX || !/\p{L}/u.test(s)) return null;
  return s;
}

/** How the payee is said aloud: 'bob@x.com' → 'bob at x dot com', 'A&B' → 'A and B'. */
export function payeeSpoken(payee: string): string {
  return payee.replace(/@/g, ' at ').replace(/(\w)\.(?=\w)/g, '$1 dot ').replace(/&/g, ' and ').replace(/\+/g, ' plus ').replace(/\s+/g, ' ').trim();
}

function payeeTokenForms(payee: string): string[][] {
  const forms = [moneyTokens(payeeSpoken(payee)), moneyTokens(payee)].filter((f) => f.length > 0);
  const seen = new Set<string>();
  return forms.filter((f) => { const k = f.join(' '); if (seen.has(k)) return false; seen.add(k); return true; });
}

// ── Facts: the amount and the payee a money proposal is bound to ──────────────────────────────────────
export interface MoneyFactsHint { amount?: string | number | null; currency?: string | null; payee?: string | null; source?: string }
export interface MoneyFactsInput {
  call: Pick<ToolCall, 'toolId' | 'args'>;
  evidence?: { targetLabel?: string } | null;
  context?: EffectContext | null;
  /** Facts a caller read from the bound page or AX tree. They are read back to the owner, never trusted silently. */
  hint?: MoneyFactsHint | null;
  /** Labels of the bound page / AX tree ('Total: $42.00', 'Pay to: Acme'). */
  labels?: string[] | null;
}
export interface MoneyFacts {
  amountMinor: number;
  currency: string | null;
  amountSpoken: string;
  payee: string;
  payeeDisplay: string;
  phrase: string;
  sources: { amount: string[]; payee: string[] };
}
export type MoneyFactsResult = { ok: true; facts: MoneyFacts } | { ok: false; reason: 'amount_missing' | 'payee_missing' | 'amount_ambiguous' | 'payee_ambiguous' | 'amount_invalid' };

const MINOR_ARG_KEYS = ['amountCents', 'amount_cents', 'amountMinor', 'amount_minor'];
// Not 'price': a unit price is not what is charged when there is a quantity.
const MAJOR_ARG_KEYS = ['amount', 'total', 'totalAmount', 'total_amount', 'sum'];
const CURRENCY_ARG_KEYS = ['currency', 'currencyCode', 'currency_code'];
const PAYEE_ARG_KEYS = ['payee', 'payeeName', 'payee_name', 'recipient', 'recipientName', 'recipient_name', 'merchant', 'merchantName', 'merchant_name', 'vendor', 'beneficiary', 'seller', 'to'];
const CONTROL_ARG_KEYS = ['label', 'name', 'button', 'title'];
const PAYEE_LABEL_RX = /^\s*(?:pay(?:ing)?\s+to|payee|recipient|merchant|sold\s+by|seller|beneficiary|send(?:ing)?\s+to|paying)\s*[:\-–]?\s+(.+?)\s*$/i;
const AMOUNT_LABEL_RX = /^\s*(?:order\s+total|grand\s+total|total(?:\s+due|\s+amount|\s+to\s+pay)?|amount(?:\s+due|\s+to\s+pay)?|you(?:'ll)?\s+pay|charge)\s*[:\-–]?\s*(.+?)\s*$/i;
/** A control label that names both: 'Pay $42.00 to Acme', 'Send €5 to Bob'. */
const CONTROL_PAY_TO_RX = /^\s*(?:pay|send|transfer|donate|tip)\b[^]*?(?:[$€£]\s?\d|\d[\d,.]*\s?(?:usd|eur|gbp|dollars?|euros?|pounds?)\b)[^]*?\bto\s+(.+?)\s*$/i;

function normCurrency(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (has(SYMBOL_CURRENCY, v)) return SYMBOL_CURRENCY[v];
  const up = v.toUpperCase();
  if (/^[A-Z]{3}$/.test(up)) return up;
  return has(WORD_CURRENCY, v.toLowerCase()) ? WORD_CURRENCY[v.toLowerCase()] : null;
}

/** The amount and payee of a money call, from args, evidence, a caller's page facts and page labels. Every
 *  source must agree: two different amounts (or payees) are ambiguous, and ambiguity is refused, not guessed. */
export function deriveMoneyFacts(input: MoneyFactsInput): MoneyFactsResult {
  const args = (input.call?.args ?? {}) as Record<string, unknown>;
  const amounts: Array<MoneyAmount & { source: string }> = [];
  const payees: Array<{ payee: string; source: string }> = [];
  let invalid = false;
  const argCurrency = CURRENCY_ARG_KEYS.map((k) => normCurrency(args[k])).find((c) => c !== null) ?? null;

  for (const key of MINOR_ARG_KEYS) {
    const v = args[key];
    if (typeof v === 'number') { if (Number.isSafeInteger(v) && v > 0) amounts.push({ minor: v, currency: argCurrency, source: `args.${key}` }); else invalid = true; }
    else if (typeof v === 'string' && v.trim()) { const n = Number(v.trim()); if (Number.isSafeInteger(n) && n > 0) amounts.push({ minor: n, currency: argCurrency, source: `args.${key}` }); else invalid = true; }
  }
  for (const key of MAJOR_ARG_KEYS) {
    const v = args[key];
    if (typeof v === 'number') {
      const minor = Number.isFinite(v) && v > 0 ? decimalToMinor(String(v)) : null;
      if (minor !== null && minor > 0) amounts.push({ minor, currency: argCurrency, source: `args.${key}` }); else invalid = true;
    } else if (typeof v === 'string' && v.trim()) {
      const found = parseSpokenAmounts(v);
      if (found.length === 1 && found[0].minor > 0) amounts.push({ minor: found[0].minor, currency: found[0].currency ?? argCurrency, source: `args.${key}` });
      else invalid = true;
    }
  }
  const controlTexts: Array<{ text: string; source: string }> = [];
  for (const key of CONTROL_ARG_KEYS) if (typeof args[key] === 'string') controlTexts.push({ text: args[key] as string, source: `args.${key}` });
  if (Array.isArray(args.path)) controlTexts.push({ text: (args.path as unknown[]).map(String).join(' > '), source: 'args.path' });
  if (input.evidence?.targetLabel) controlTexts.push({ text: input.evidence.targetLabel, source: 'evidence.targetLabel' });
  if (input.context?.targetLabel) controlTexts.push({ text: input.context.targetLabel, source: 'context.targetLabel' });
  for (const c of controlTexts) {
    for (const a of parseLabelledAmounts(c.text)) if (a.minor > 0) amounts.push({ ...a, source: c.source });
    const to = CONTROL_PAY_TO_RX.exec(c.text);
    const p = to ? cleanPayee(to[1]) : null;
    if (p) payees.push({ payee: p, source: c.source });
  }
  for (const key of PAYEE_ARG_KEYS) {
    const p = cleanPayee(args[key]);
    if (p) payees.push({ payee: p, source: `args.${key}` });
  }
  if (input.hint) {
    const h = input.hint;
    const src = `facts.${String(h.source ?? 'page').slice(0, 30)}`;
    const hc = normCurrency(h.currency ?? null);
    if (typeof h.amount === 'number') { const m = h.amount > 0 ? decimalToMinor(String(h.amount)) : null; if (m) amounts.push({ minor: m, currency: hc, source: src }); else invalid = true; }
    else if (typeof h.amount === 'string' && h.amount.trim()) { const f = parseSpokenAmounts(h.amount); if (f.length === 1 && f[0].minor > 0) amounts.push({ minor: f[0].minor, currency: f[0].currency ?? hc, source: src }); else invalid = true; }
    const p = cleanPayee(h.payee);
    if (p) payees.push({ payee: p, source: src });
  }
  for (const label of Array.isArray(input.labels) ? input.labels : []) {
    if (typeof label !== 'string' || label.length > 200) continue;
    const pm = PAYEE_LABEL_RX.exec(label);
    if (pm) { const p = cleanPayee(pm[1]); if (p) payees.push({ payee: p, source: 'labels' }); }
    const am = AMOUNT_LABEL_RX.exec(label);
    if (am) { const found = parseLabelledAmounts(am[1]); if (found.length === 1 && found[0].minor > 0) amounts.push({ ...found[0], source: 'labels' }); }
  }

  if (invalid && amounts.length === 0) return { ok: false, reason: 'amount_invalid' };
  if (amounts.length === 0) return { ok: false, reason: 'amount_missing' };
  const minors = new Set(amounts.map((a) => a.minor));
  const currencies = new Set(amounts.map((a) => a.currency).filter((c): c is string => c !== null));
  if (minors.size !== 1 || currencies.size > 1 || [...currencies].some((c) => c.includes('|'))) return { ok: false, reason: 'amount_ambiguous' };
  if (payees.length === 0) return { ok: false, reason: 'payee_missing' };
  const payeeKeys = new Set(payees.map((p) => moneyTokens(p.payee).join(' ')));
  if (payeeKeys.size !== 1) return { ok: false, reason: 'payee_ambiguous' };

  const amount: MoneyAmount = { minor: amounts[0].minor, currency: currencies.size === 1 ? [...currencies][0] : null };
  const payee = payees[0].payee;
  const amountSpoken = formatAmountSpoken(amount);
  const payeeDisplay = payeeSpoken(payee);
  return {
    ok: true,
    facts: {
      amountMinor: amount.minor, currency: amount.currency, amountSpoken, payee, payeeDisplay,
      phrase: moneyConfirmPhrase(amountSpoken, payeeDisplay),
      sources: { amount: [...new Set(amounts.map((a) => a.source))], payee: [...new Set(payees.map((p) => p.source))] },
    },
  };
}

export function moneyConfirmPhrase(amountSpoken: string, payeeDisplay: string): string {
  return `confirm payment of ${amountSpoken} to ${payeeDisplay}`;
}

// ── Proposal state and the ledger record ──────────────────────────────────────────────────────────────
/** One confirmation step as the ledger keeps it. The utterance is stored masked and clamped by the audit. */
export interface MoneyConfirmStep {
  at: string;
  principalKind: string;
  principalReason: string;
  decisionId: string | null;
  transcriptSha256: string | null;
  utterance: string | null;
  via: 'reply' | 'click';
}
export interface MoneyProposalState {
  policy: 'spoken-second-confirm';
  stage: 'AWAITING_YES' | 'AWAITING_SECOND';
  amountMinor: number;
  currency: string | null;
  amountSpoken: string;
  payee: string;
  payeeDisplay: string;
  phrase: string;
  sources: { amount: string[]; payee: string[] };
  /** The proposal's argsHash at propose time; the second confirmation is bound to it. */
  boundArgsHash: string;
  first: MoneyConfirmStep | null;
  secondDeadline: string | null;
}
/** What a money ledger row carries (requestPayload.money). */
export interface MoneyAuditDetail {
  stage: string;
  amountMinor: number;
  currency: string | null;
  amountSpoken: string;
  payee: string;
  first?: MoneyConfirmStep | null;
  second?: MoneyConfirmStep | null;
  outcome?: string | null;
}

export function moneyStateFromFacts(facts: MoneyFacts, argsHash: string): MoneyProposalState {
  return {
    policy: MONEY_SPOKEN_SECOND_CONFIRM as 'spoken-second-confirm', stage: 'AWAITING_YES',
    amountMinor: facts.amountMinor, currency: facts.currency, amountSpoken: facts.amountSpoken,
    payee: facts.payee, payeeDisplay: facts.payeeDisplay, phrase: facts.phrase, sources: facts.sources,
    boundArgsHash: argsHash, first: null, secondDeadline: null,
  };
}

export function moneyAuditDetail(state: MoneyProposalState, extra: { second?: MoneyConfirmStep | null; outcome?: string | null } = {}): MoneyAuditDetail {
  return {
    stage: state.stage, amountMinor: state.amountMinor, currency: state.currency, amountSpoken: state.amountSpoken, payee: state.payee,
    first: state.first ?? null, ...(extra.second !== undefined ? { second: extra.second } : {}), ...(extra.outcome !== undefined ? { outcome: extra.outcome } : {}),
  };
}

// ── The second spoken confirmation ────────────────────────────────────────────────────────────────────
const LEAD_RX = /^(?:(?:hey|ok|okay)\s+)?solomon\s+/;
const TRAILERS = new Set(['please', 'now', 'thanks', 'solomon']);
const FILLERS = new Set(['payment', 'pay', 'paying', 'of', 'the', 'a', 'an', 'purchase', 'transfer', 'order', 'for', 'send', 'sending', 'money', 'and']);
const NEGATIONS = new Set(['no', 'nope', 'nah', 'not', "don't", 'dont', 'never', 'cancel', 'stop', 'abort', 'wait', 'hold', 'nevermind']);

function stripLead(tokens: string[]): string[] {
  const joined = tokens.join(' ');
  const m = LEAD_RX.exec(`${joined} `);
  if (!m) return tokens;
  return tokens.slice(m[0].trim().split(' ').length);
}

/** Is this utterance shaped like a money confirmation ("confirm payment of …")? Shape only, no facts. */
export function looksLikeMoneyConfirmation(utterance: string): boolean {
  const tokens = stripLead(moneyTokens(utterance));
  return tokens.length >= 3 && tokens[0] === 'confirm';
}

export type MoneyConfirmMatch =
  | { kind: 'MATCH' }
  | { kind: 'NEGATE' }
  | { kind: 'MISMATCH'; why: 'amount' | 'payee' | 'shape' }
  | { kind: 'NOT_A_CONFIRMATION' };

/** Does a spoken second confirmation repeat EXACTLY this amount and payee? */
export function matchMoneyConfirmation(utterance: string, facts: Pick<MoneyFacts, 'amountMinor' | 'currency' | 'payee'>): MoneyConfirmMatch {
  if (parseReply(utterance).kind === 'NEGATE') return { kind: 'NEGATE' };
  let tokens = stripLead(moneyTokens(utterance));
  if (tokens.some((t) => NEGATIONS.has(t))) return { kind: 'NEGATE' };
  if (tokens.length < 3 || tokens[0] !== 'confirm') return { kind: 'NOT_A_CONFIRMATION' };
  while (tokens.length > 1 && TRAILERS.has(tokens[tokens.length - 1])) tokens = tokens.slice(0, -1);
  // The utterance ends with "to <payee>" (in its spoken or written form).
  let cut = -1;
  for (const form of payeeTokenForms(facts.payee)) {
    const at = tokens.length - form.length - 1;
    if (at >= 1 && tokens[at] === 'to' && form.every((w, k) => tokens[at + 1 + k] === w)) { cut = at; break; }
  }
  const middleTokens = cut >= 0 ? tokens.slice(1, cut) : tokens.slice(1, tokens.lastIndexOf('to') > 0 ? tokens.lastIndexOf('to') : tokens.length);
  const amounts = parseSpokenAmounts(middleTokens.join(' '));
  const amountOk = amounts.length === 1 && amounts[0].minor === facts.amountMinor
    && (amounts[0].currency === null || amounts[0].currency === facts.currency);
  if (!amountOk) return { kind: 'MISMATCH', why: 'amount' };
  if (cut < 0) return { kind: 'MISMATCH', why: 'payee' };
  // Nothing but the amount and plain filler words may sit between "confirm" and "to <payee>".
  const allowed = (w: string) => FILLERS.has(w) || /^\d/.test(w) || has(SYMBOL_CURRENCY, w) || has(WORD_CURRENCY, w) || MINOR_WORDS.has(w) || isNumberWord(w) || CODE_CURRENCY.has(w.toUpperCase());
  if (!middleTokens.every(allowed)) return { kind: 'MISMATCH', why: 'shape' };
  return { kind: 'MATCH' };
}
