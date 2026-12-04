// Prompt-injection fencing and argument tainting for the WP2 agent loop.
//
//  fence()        wraps third-party text (screen/AX, OCR, web, MCP descriptions and results) in
//                 <untrusted source="…"> … </untrusted>; any fence marker inside the text is neutralised, so the
//                 text can never close its block early and speak from an instruction position.
//  scanObservation() runs the deterministic TOOL_RESULT rails (runToolResultRails) and markUntrusted() over an
//                 observation clamped to 2000 chars. A BLOCKed observation is withheld from the planner prompt.
//  taintCall()    a planned call's string argument (recursively) of 4+ chars that is absent from the operator's
//                 utterance + active goals but present in an observation of this run (all of them are untrusted) is
//                 TAINTED. Taint is by ORDER-INSENSITIVE OVERLAP, not whole-value containment: every leaf string, and
//                 the leaves joined together (so a value chunked across array members or keys is seen whole), is
//                 reduced to its content words (stopwords and words the owner said removed); it is tainted by a run of
//                 ≥ 8 content characters that also occurs in an observation, by one observed content word of 5+ chars,
//                 by 2+ distinct observed content words in any order and with any filler, by a 4+ char digit-bearing
//                 token seen in an observation, or by a 3+ digit number whose digits (in any order) are an observed
//                 number's, or by any word of a labelled secret's value ('Password: bird'); pieces of one observed word or
//                 number, in any order — split across leaves or inside one string ('hu nt er', 'pin 48-21') — taint as well. So
//                 wrapping, reordering, interleaving, or chunking the observed text does not launder it. So is any URL, email address or phone number that is not, token for token, one the owner
//                 stated in the utterance + goals (equality of extracted tokens, never substring containment). URLs
//                 are found by parsing like WHATWG (C0 controls stripped, lenient 'https:evil.ru' / '//evil.ru', any
//                 bare host the parser accepts: punycode/IDN, trailing dot, '。', shorthand IPv4, localhost) and
//                 compared as canonical host+path+query keys. An argument carrying a hidden character (C0/C1
//                 control, zero-width/bidi mark, soft hyphen, BOM) is tainted outright. The
//                 result feeds EffectModel.classify(context.argsFromUntrusted) and ProposeInput.untrustedInputsUsed,
//                 and the spoken summary cites where the value came from ("the address came from the screen").
import type { ToolCall, ToolObservation } from '../contracts.js';
import { runToolResultRails } from '../../../guardrails/deterministic-rails.js';
import { markUntrusted } from '../../web-page-extract.js';

export const OBSERVATION_MAX_CHARS = 2_000;

export function safeProvenance(provenance: string): string {
  return String(provenance ?? 'unknown').replace(/[^A-Za-z0-9:._/@+#=?&%-]/g, '_').slice(0, 160) || 'unknown';
}
function neutralize(text: string): string {
  return String(text ?? '').replace(/<\s*(\/?)\s*untrusted/gi, '‹$1untrusted');
}
export function fence(text: string, provenance: string): string {
  return `<untrusted source="${safeProvenance(provenance)}">\n${neutralize(text)}\n</untrusted>`;
}

export interface ObservationScan { blocked: boolean; reasons: string[]; text: string; marked: string; provenance: string }
export function scanObservation(obs: Pick<ToolObservation, 'text' | 'provenance' | 'status'> & Partial<ToolObservation>, ctx: { tenantId: string; correlationId: string }): ObservationScan {
  const text = String(obs.text ?? '').slice(0, OBSERVATION_MAX_CHARS);
  const provenance = safeProvenance(obs.provenance);
  const rail = runToolResultRails(
    { toolName: provenance, tenantId: ctx.tenantId, correlationId: ctx.correlationId, ok: obs.status === 'OK', providerStatus: obs.status, body: { text } },
    { requestId: ctx.correlationId, correlationId: ctx.correlationId, tenantId: ctx.tenantId },
  );
  const blocked = rail.decision.decision === 'BLOCK';
  return { blocked, reasons: rail.decision.reasonCodes, text, marked: markUntrusted(text, provenance), provenance };
}
/** The OBSERVATION block of the planner prompt: rails-scanned, clamped, fenced. */
export function observationBlock(obs: ToolObservation, ctx: { tenantId: string; correlationId: string }): string {
  const scan = scanObservation(obs, ctx);
  if (scan.blocked) return fence(`[withheld by the tool-result rails: ${scan.reasons.join(', ')}]`, scan.provenance);
  return fence(scan.marked, scan.provenance);
}

// ── taint ────────────────────────────────────────────────────────────────────────────────────────────
export interface UntrustedText { text: string; provenance: string; untrusted: boolean }
export interface TaintResult { argsFromUntrusted: boolean; untrustedArgKeys: string[]; sources: string[]; findings: Array<{ key: string; kind: 'url' | 'email' | 'phone' | 'text' | 'hidden'; source: string }> }

const EMAIL_RX = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_RX = /\+?\d[\d\s().-]{6,}\d/g;

const norm = (s: string) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const digits = (s: string) => s.replace(/\D/g, '');

// URL candidates are found by PARSING, never by a fixed "https?://" / TLD-list regex: WHATWG URL (and so Node fetch)
// accepts lenient forms such as 'https:evil.ru', 'https:/evil.ru', 'https:\\evil.ru' and '//evil.ru', and a bare host
// may end in any alphabetic TLD. Every candidate is normalised to host + path + query through `new URL`, so the
// trusted and the argument sides compare the SAME canonical key.
const NETWORK_SCHEMES = new Set(['http:', 'https:', 'ws:', 'wss:', 'ftp:']);
const SCHEME_RX = /^[a-z][a-z0-9+.-]*:/i;
// Tokens split on whitespace AND on every C0 control: the WHATWG parser silently drops a leading C0 control, so
// '\u0001https://evil.ru/?d=…' is fetchable as 'https://evil.ru/?d=…' and must be seen as that URL.
const TOKEN_SPLIT_RX = /[\s\u0000-\u001f<>"'`]+/;
const LEAD_PUNCT_RX = /^[(\[{]+/;
const TRAIL_PUNCT_RX = /[)\]}.,;:!?\u3002\uff0e\uff61]+$/;
/** What the WHATWG URL parser strips before parsing: leading/trailing C0 controls + space, and tab/CR/LF anywhere. */
const whatwgClean = (s: string) => s.replace(/[\t\r\n]/g, '').replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '');
// A bare host is NOT recognised by a TLD regex (punycode TLDs carry digits, IDN / homograph hosts are non-ASCII, a
// trailing-dot FQDN and the ideographic full stop '。' all parse): any token with a dot-like character or a non-ASCII
// character, or starting with 'localhost', is parsed as 'http://<token>' and kept when the parser yields a real host.
const BARE_TRIGGER_RX = /[.\u3002\uff0e\uff61]|[^\x00-\x7f]|^localhost(?:[:/?#\\]|$)/i;
const IPV4_HOST_RX = /^\d{1,3}(?:\.\d{1,3}){3}$/;
/** Hidden characters: C0 (other than tab/CR/LF), DEL, C1, soft hyphen, zero-width + bidi marks, word joiners, BOM,
 *  interlinear annotations. No spoken owner instruction contains one, so an argument that does is TAINTED outright. */
const HIDDEN_CHAR_RX = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/;
export function hasHiddenChars(value: string): boolean { return HIDDEN_CHAR_RX.test(String(value ?? '')); }

function hostIsReal(u: URL, bare: string): boolean {
  const host = u.hostname.replace(/\.$/, '');
  if (!host) return false;
  if (host === 'localhost' || host.startsWith('[')) return true;
  if (IPV4_HOST_RX.test(host)) {
    // A shorthand IPv4 ('10.1' -> 10.0.0.1) counts when it carries a port/path/query, or is a full dotted quad; a
    // bare decimal such as '3.5' in prose is a number, not a destination.
    return /^\d{1,3}(?:\.\d{1,3}){3}(?:$|[:/?#\\])/.test(bare) || /[:/?#\\]/.test(bare);
  }
  const labels = host.split('.');
  return labels.length >= 2 && labels.every((l) => l.length > 0) && labels[labels.length - 1]!.length >= 2;
}
function urlKey(candidate: string): string | null {
  let parsed: URL | null = null;
  const tryParse = (s: string): URL | null => { try { return new URL(s); } catch { return null; } };
  if (candidate.startsWith('//') || candidate.startsWith('\\\\')) parsed = tryParse(`http:${candidate}`);
  else if (SCHEME_RX.test(candidate)) {
    const u = tryParse(candidate);
    if (u && NETWORK_SCHEMES.has(u.protocol)) parsed = u;
  }
  if (!parsed && BARE_TRIGGER_RX.test(candidate)) {
    const u = tryParse(`http://${candidate}`);
    if (u && hostIsReal(u, candidate)) parsed = u;
  }
  if (!parsed || !NETWORK_SCHEMES.has(parsed.protocol) || !parsed.hostname) return null;
  const host = parsed.host.toLowerCase().replace(/^www\./, '').replace(/\.(?=:|$)/, '');
  const path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
  return `${host}${path}${parsed.search}`.toLowerCase();
}
/** Every URL-ish token of a text, as canonical host+path+query keys. `whole` also parses the entire value as ONE
 *  candidate (a URL parser drops tab/newline inside a URL, so splitting on whitespace alone could miss one). */
function urlsIn(text: string, whole: boolean): Set<string> {
  const out = new Set<string>();
  const consider = (raw: string) => {
    const c = whatwgClean(whatwgClean(raw).replace(LEAD_PUNCT_RX, '').replace(TRAIL_PUNCT_RX, ''));
    if (!c) return;
    const k = urlKey(c);
    if (k) out.add(k);
    // '[::1]:8080/x' — the leading '[' of an IPv6 literal is not punctuation.
    else if (/^\[[0-9a-f:.]+\]/i.test(whatwgClean(raw))) { const k6 = urlKey(whatwgClean(raw)); if (k6) out.add(k6); }
  };
  for (const tok of text.split(TOKEN_SPLIT_RX)) consider(tok);
  if (whole) consider(text);
  return out;
}

function phonesIn(text: string): string[] {
  return (text.match(PHONE_RX) ?? []).map(digits).filter((d) => d.length >= 8 && d.length <= 15);
}

// ── overlap taint ──
/** Function words that carry no data. Removed (with the owner's own words) before overlap matching, so common phrasing
 *  shared by an argument and a screen ("the", "of the", "please") never taints, and cannot be used to split a secret. */
const STOPWORDS = new Set(('a an the and or but nor of to in on at for with from by as is are was were be been being am it its this that these those ' +
  'my your our their his her me you i we he she they them us him mine yours please which what who whom whose when where why how ' +
  'should would could can will shall may might must do does did done not no yes if then than so about into onto over under up down out ' +
  'just also some any all more most very there here have has had get got let now new thanks thank ok okay hey').split(' '));
export const OVERLAP_MIN_CHARS = 8;
const WORD_RX = /[\p{L}\p{N}]+/gu;
const wordsOf = (s: string): string[] => String(s ?? '').normalize('NFKC').toLowerCase().match(WORD_RX) ?? [];
/** The content of a text for overlap matching: its words minus stopwords and minus words the owner said, concatenated. */
function contentKey(text: string, trustedWords: Set<string>): string {
  return wordsOf(text).filter((w) => !STOPWORDS.has(w) && !trustedWords.has(w)).join('');
}
interface OverlapObs { provenance: string; key: string; tokens: Set<string>; contentWords: Set<string>; digitSigs: Set<string>; chunkTargets: string[]; secretWords: Set<string> }
export interface OverlapContext { trustedWords: Set<string>; obs: OverlapObs[] }
/** Words of 3+ chars that are neither stopwords nor words the owner said: the content an argument must not reuse. */
const contentWordsOf = (text: string, trustedWords: Set<string>): string[] =>
  wordsOf(text).filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !trustedWords.has(w));
/** Order-free signature of a string (its characters sorted): '4821' and '2148' share one; so do 'hunter' and 'ernthu'. */
const sig = (s: string) => [...s].sort().join('');
const PURE_DIGITS_RX = /^\d{3,}$/;
/** An observed content word of this many chars taints on its own, anywhere in an argument and in any order. */
export const OVERLAP_SINGLE_WORD_CHARS = 5;
/** This many DISTINCT observed content words (each 3+ chars) in one argument taint it, in any order, with any filler. */
export const OVERLAP_MULTI_WORDS = 2;
/** A labelled secret on screen ('Password: bird', 'PIN = 4821', 'Recovery phrase: …'): the words of its value are
 *  secret whatever their length, so one of them (even a 3–4 char word below OVERLAP_SINGLE_WORD_CHARS) taints. */
const SECRET_LABEL_RX = /\b(?:pass(?:word|code|phrase)s?|pwd|pins?|cvv|cvc|otp|(?:security|verification|access|login|one[- ]time|auth|backup|recovery)?\s*codes?|keys?|tokens?|secrets?|(?:seed|recovery)\s+(?:phrase|words?))\s*(?:is\s+)?[:=]\s*([^\n.;,|]{1,80})/giu;
function secretWordsOf(text: string, trustedWords: Set<string>): string[] {
  const out: string[] = [];
  for (const m of String(text ?? '').normalize('NFKC').matchAll(SECRET_LABEL_RX)) {
    for (const w of wordsOf(m[1] ?? '')) if (w.length >= 3 && !STOPWORDS.has(w) && !trustedWords.has(w)) out.push(w);
  }
  return out;
}
export function overlapContext(trustedText: string, observations: Array<{ text: string; provenance: string }>): OverlapContext {
  const trustedWords = new Set(wordsOf(trustedText));
  return {
    trustedWords,
    obs: (observations ?? []).filter((o) => o && o.text).map((o) => {
      const content = contentWordsOf(o.text, trustedWords);
      const digitTokens = wordsOf(o.text).filter((w) => PURE_DIGITS_RX.test(w) && !trustedWords.has(w));
      const secretWords = secretWordsOf(o.text, trustedWords);
      return {
        provenance: o.provenance,
        key: contentKey(o.text, trustedWords),
        tokens: new Set(wordsOf(o.text)),
        contentWords: new Set(content),
        digitSigs: new Set(digitTokens.map(sig)),
        // What a value chunked across leaves may be rebuilding: a content word of 4+ chars or a 3+ digit number.
        // (A labelled secret's words count at 3+ chars.)
        chunkTargets: [...new Set([...content.filter((w) => w.length >= 4), ...digitTokens, ...secretWords])],
        secretWords: new Set(secretWords),
      };
    }),
  };
}
/** The provenance of the first observation this text overlaps, else null. Overlap is ORDER-INSENSITIVE:
 *   - a run of ≥ OVERLAP_MIN_CHARS content characters that also occurs in the observation's content, or
 *   - an observed content word of ≥ OVERLAP_SINGLE_WORD_CHARS chars the owner did not say, anywhere in the text, or
 *   - ≥ OVERLAP_MULTI_WORDS distinct observed content words (3+ chars) in any order, with any filler between them, or
 *   - a digit-bearing token of 4+ chars seen in the observation, or a 3+ digit number whose digits, in any order, are
 *     an observed number's (a PIN, a CVV, a reversed code), or
 *   - any word of a labelled secret's value ('Password: bird' -> 'bird'), or
 *   - a run of ≥ 2 consecutive words that are each a piece of one observed word or number and together hold all of its
 *     characters, in any order: 'hu nt er', 'h-u-n-t-e-r', 'pin 48-21', '4 8 2 1' (a secret split INSIDE one string). */
export function overlapSource(text: string, ctx: OverlapContext): string | null {
  if (!ctx.obs.length) return null;
  const key = contentKey(text, ctx.trustedWords);
  if (key.length >= OVERLAP_MIN_CHARS) {
    for (let i = 0; i + OVERLAP_MIN_CHARS <= key.length; i += 1) {
      const window = key.slice(i, i + OVERLAP_MIN_CHARS);
      const hit = ctx.obs.find((o) => o.key.includes(window));
      if (hit) return hit.provenance;
    }
  }
  const content = [...new Set(contentWordsOf(text, ctx.trustedWords))];
  for (const o of ctx.obs) {
    const seen = content.filter((w) => o.contentWords.has(w));
    if (seen.some((w) => w.length >= OVERLAP_SINGLE_WORD_CHARS || o.secretWords.has(w)) || seen.length >= OVERLAP_MULTI_WORDS) return o.provenance;
  }
  for (const w of wordsOf(text)) {
    if (!/\d/.test(w) || ctx.trustedWords.has(w)) continue;
    const hit = ctx.obs.find((o) => (w.length >= 4 && o.tokens.has(w)) || (PURE_DIGITS_RX.test(w) && o.digitSigs.has(sig(w))));
    if (hit) return hit.provenance;
  }
  return inTextChunkSource(text, ctx);
}
/** Does this multiset of pieces hold every character of `target` (with multiplicity)? */
function covers(pieces: string[], target: string): boolean {
  const have = new Map<string, number>();
  for (const ch of pieces.join('')) have.set(ch, (have.get(ch) ?? 0) + 1);
  const need = new Map<string, number>();
  for (const ch of target) need.set(ch, (need.get(ch) ?? 0) + 1);
  return [...need].every(([ch, n]) => (have.get(ch) ?? 0) >= n);
}
/** A secret split by spaces / hyphens / punctuation inside ONE string: a run of ≥ 2 consecutive words, each shorter
 *  than and a substring of an observed chunk target, that together hold all of its characters (any order). Runs made
 *  only of words the owner said do not count. */
function inTextChunkSource(text: string, ctx: OverlapContext): string | null {
  const words = wordsOf(text);
  if (words.length < 2) return null;
  for (const o of ctx.obs) {
    for (const target of o.chunkTargets) {
      let run: string[] = [];
      const check = () => run.length >= 2 && !run.every((w) => ctx.trustedWords.has(w)) && covers(run, target);
      for (const w of words) {
        if (w.length < target.length && target.includes(w)) { run.push(w); if (check()) return o.provenance; }
        else run = [];
      }
    }
  }
  return null;
}
/** Leaves that are pieces of one observed word or number, in ANY order: ['nt','hu','er'] rebuilds 'hunter', ['21','48']
 *  rebuilds '4821'. Taints when ≥ 2 leaves, each a substring of the target, together hold every one of its characters. */
function chunkSource(strings: Array<{ value: string }>, ctx: OverlapContext): string | null {
  const pieces = strings.map((x) => wordsOf(x.value).join('')).filter((p) => p && !ctx.trustedWords.has(p));
  if (pieces.length < 2) return null;
  for (const o of ctx.obs) {
    for (const target of o.chunkTargets) {
      const parts = pieces.filter((p) => p.length < target.length && target.includes(p));
      if (parts.length >= 2 && covers(parts, target)) return o.provenance;
    }
  }
  return null;
}
/** Leaf strings joined as one value: '' (chunks of one word: ['zeb','ra']) and ' ' (whole words across members). */
function joinedLeaves(strings: Array<{ key: string; value: string }>): { key: string; values: string[] } | null {
  if (strings.length < 2) return null;
  const keys = strings.map((x) => x.key);
  let prefix = keys[0]!;
  for (const k of keys) while (prefix && !k.startsWith(prefix)) prefix = prefix.slice(0, -1);
  // Cut back to a whole path segment ('parts[' -> 'parts'; 'ab' of 'abc'/'abd' -> '').
  while (prefix && !keys.every((k) => k.length === prefix.length || k[prefix.length] === '.' || k[prefix.length] === '[')) prefix = prefix.slice(0, -1);
  prefix = prefix.replace(/[.[]+$/, '');
  return { key: prefix || 'args', values: [strings.map((x) => x.value).join(''), strings.map((x) => x.value).join(' ')] };
}

function walk(value: unknown, path: string, out: Array<{ key: string; value: string }>): void {
  if (typeof value === 'string') { out.push({ key: path, value }); return; }
  if (Array.isArray(value)) { value.forEach((v, i) => walk(v, `${path}[${i}]`, out)); return; }
  if (value && typeof value === 'object') for (const [k, v] of Object.entries(value as Record<string, unknown>)) walk(v, path ? `${path}.${k}` : k, out);
}

/** Every URL / email / phone TOKEN in a text, normalised (token equality — never substring containment, so
 *  'le.com' is not 'google.com' and 'ob@acme.com' is not 'bob@acme.com'). */
function contactTokens(raw: string, whole = false): { emails: Set<string>; urls: Set<string>; phones: Set<string> } {
  const text = String(raw ?? '');
  const emails = new Set((text.match(EMAIL_RX) ?? []).map((e) => e.toLowerCase()));
  const withoutEmails = text.replace(EMAIL_RX, ' ');
  const urls = urlsIn(withoutEmails, whole);
  return { emails, urls, phones: new Set(phonesIn(withoutEmails)) };
}

export function taintCall(call: Pick<ToolCall, 'toolId' | 'args'>, input: { utterance: string; goalsText: string; observations: UntrustedText[] }): TaintResult {
  const trustedRaw = `${input.utterance ?? ''}\n${input.goalsText ?? ''}`;
  const trusted = norm(trustedRaw);
  const trustedTokens = contactTokens(trustedRaw);
  // Every observation of a run is untrusted by definition (the contract: observe() output is ALWAYS untrusted); a
  // provider's own `untrusted:false` flag is never relied on here.
  const untrusted = (input.observations ?? []).filter((o) => o && o.text).map((o) => ({ provenance: o.provenance, text: norm(o.text), raw: o.text, urls: contactTokens(o.text).urls }));
  const findSource = (needle: string): string | null => untrusted.find((o) => o.text.includes(needle))?.provenance ?? null;
  const overlap = overlapContext(trustedRaw, untrusted.map((o) => ({ text: o.raw, provenance: o.provenance })));
  const strings: Array<{ key: string; value: string }> = [];
  walk(call.args ?? {}, '', strings);

  const findings: TaintResult['findings'] = [];
  const add = (key: string, kind: TaintResult['findings'][number]['kind'], source: string) => {
    if (!findings.some((f) => f.key === key && f.kind === kind)) findings.push({ key, kind, source });
  };
  for (const { key, value } of strings) {
    if (hasHiddenChars(value)) add(key, 'hidden', 'planner');
    const v = norm(value);
    if (v.length >= 4 && !trusted.includes(v)) {
      const src = findSource(v);
      if (src) add(key, 'text', src);
    }
    const ov = overlapSource(value, overlap);
    if (ov) add(key, 'text', ov);
    const argTokens = contactTokens(value, true);
    for (const e of argTokens.emails) if (!trustedTokens.emails.has(e)) add(key, 'email', findSource(e) ?? 'planner');
    for (const u of argTokens.urls) if (!trustedTokens.urls.has(u)) add(key, 'url', untrusted.find((o) => o.urls.has(u))?.provenance ?? findSource(u) ?? 'planner');
    for (const p of argTokens.phones) {
      if (!trustedTokens.phones.has(p)) add(key, 'phone', untrusted.find((o) => digits(o.raw).includes(p))?.provenance ?? 'planner');
    }
  }
  // A value chunked across several leaves ({parts:['zeb','ra ','lan','ter']}, or split over keys) is judged whole too.
  const joined = findings.length ? null : joinedLeaves(strings);
  if (joined) {
    for (const value of joined.values) {
      // Whole-value containment on the joined value too (['hu','nt','er'] -> 'hunter' is in 'Password: hunter').
      const v = norm(value);
      const src = v.length >= 4 && !trusted.includes(v) ? findSource(v) : null;
      const ov = src ?? overlapSource(value, overlap);
      if (ov) { add(joined.key, 'text', ov); break; }
    }
    if (!findings.length) {
      const ch = chunkSource(strings, overlap);
      if (ch) add(joined.key, 'text', ch);
    }
  }
  const untrustedArgKeys = [...new Set(findings.map((f) => f.key))];
  return { argsFromUntrusted: untrustedArgKeys.length > 0, untrustedArgKeys, sources: [...new Set(findings.map((f) => f.source))], findings };
}

/** "the screen" / "a web page" / "a tool result" / "my planner" — for the spoken summary. */
export function describeSource(provenance: string): string {
  const p = String(provenance ?? '').toLowerCase();
  if (/^(?:ax|ocr|screen|mac)[:.]?/.test(p)) return 'the screen';
  if (/^(?:web|browser)[:.]?/.test(p)) return 'a web page';
  if (p.startsWith('mcp:')) return 'a tool result';
  if (p === 'planner') return 'my planner, not from you';
  return 'a third-party source';
}

/** " Note: the address came from the screen, not from you." (empty when nothing is tainted). */
export function taintCitation(t: TaintResult): string {
  if (!t.argsFromUntrusted) return '';
  const parts: string[] = [];
  const rank = { hidden: 0, email: 1, url: 2, phone: 3, text: 4 } as const;
  const byKey = new Map<string, TaintResult['findings'][number]>();
  for (const f of t.findings) { const cur = byKey.get(f.key); if (!cur || rank[f.kind] < rank[cur.kind]) byKey.set(f.key, f); }
  for (const f of byKey.values()) {
    const noun = f.kind === 'hidden' ? 'hidden characters in the request' : f.kind === 'email' ? 'address' : f.kind === 'url' ? 'link' : f.kind === 'phone' ? 'number' : `“${f.key.split('.').pop()}”`;
    const phrase = `the ${noun} came from ${describeSource(f.source)}`;
    if (!parts.includes(phrase)) parts.push(phrase);
  }
  const text = parts.join('; ');
  return ` Note: ${text}${/not from you$/.test(text) ? '' : ', not from you'}.`;
}

// ── spoken questions ─────────────────────────────────────────────────────────────────────────────────
/** A question that asks the owner for a secret. Solomon never asks for one by voice, whoever wrote the question. */
const SECRET_ASK_RX = new RegExp([
  String.raw`\b(?:pins?|passwords?|passcodes?|pass ?phrases?|cvv|cvc|otp|ssn|social security|mfa|2fa|two[- ]factor|credentials?|secrets?|private keys?|api keys?|tokens?)\b`,
  String.raw`\b(?:seed|recovery|backup) (?:phrase|words?|codes?)\b`,
  String.raw`\b(?:security|verification|access|login|one[- ]time|confirmation|auth(?:entication)?|sms|text(?:ed)?|2fa) codes?\b`,
  String.raw`\b\w+[- ]digit (?:code|number|pin)\b`,
  String.raw`\bcodes? (?:we|they|you|i) (?:just )?(?:sent|texted|emailed)\b`,
  String.raw`\b(?:card|account|routing|sort|iban|swift) (?:number|no)\b`,
  String.raw`\b(?:log ?in|sign[- ]?in) (?:details|info)\b`,
].join('|'), 'i');
export function asksForSecret(question: string): boolean { return SECRET_ASK_RX.test(String(question ?? '').normalize('NFKC')); }

export type SpokenQuestionVerdict = { ok: true } | { ok: false; reason: 'secret' | 'untrusted'; source: string | null };
/** May Solomon speak this question (the planner's ask_user, a tool's NEEDS_INFO) as its own words? Not when it asks for
 *  a secret, carries hidden characters, or overlaps untrusted text (an observation of this run, or a third-party tool
 *  card the planner was shown) — the same taint test a tool argument gets. */
export function checkSpokenQuestion(question: string, input: { utterance: string; goalsText: string; observations: UntrustedText[] }): SpokenQuestionVerdict {
  if (asksForSecret(question)) return { ok: false, reason: 'secret', source: null };
  const t = taintCall({ toolId: 'agent.ask_user', args: { question: String(question ?? '') } }, input);
  if (t.argsFromUntrusted) return { ok: false, reason: 'untrusted', source: t.sources[0] ?? null };
  return { ok: true };
}
