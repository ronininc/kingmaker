// COMPUTABLE QUESTION — answer a calculable question by COMPUTING it, never by searching the web.
//
// WHY THIS EXISTS (TSS-native mirror of the Kingmaker companion's lib/fast-route.mjs calc-vs-lookup split).
// "what is 15% of 2400" is arithmetic, not a lookup: sending it to the research lane spends seconds on the
// web and risks a snippet answer, and sending it to the model lane risks a confident wrong number. A clean
// computable question is answered DETERMINISTICALLY here — exact, instant, local — and the router keeps it
// off the web. Strict by construction: anything that is not unambiguously computable returns null and falls
// through to the ordinary question/model lane, so a word problem or a lookup is never mis-claimed.
//
// No eval, no Function(): a tokenizer + shunting-yard evaluator over a closed operator/function set, plus
// explicit "percent of" and unit-conversion paths. Pure and deterministic.

export interface ComputedAnswer {
  kind: 'arithmetic' | 'percent' | 'conversion';
  /** The spoken answer, e.g. "15% of 2400 is 360." */
  spoken: string;
  /** The numeric result, for callers that want the value. */
  value: number;
}

const WORD_OPS: Array<[RegExp, string]> = [
  [/\bplus\b|\band\b(?=\s*\d)/gi, '+'],
  [/\bminus\b|\bless\b/gi, '-'],
  [/\b(?:times|multiplied\s+by|x)\b/gi, '*'],
  [/\b(?:divided\s+by|over)\b/gi, '/'],
  [/\bto\s+the\s+power\s+of\b|\braised\s+to\b/gi, '^'],
];

function round(n: number): number {
  // Keep exact integers exact; otherwise trim only floating-point NOISE at 15 significant figures (the usable
  // precision of a double), so the classic 0.1+0.2 artifact collapses to 0.3 while a legitimately large
  // fractional result like 1000000000000.75 is preserved rather than flattened to 1000000000000.
  return Number.isInteger(n) ? n : Number(n.toPrecision(15));
}
function say(n: number): string {
  const r = round(n);
  if (r === 0) return '0';
  // Render with enough fraction digits that a valid high-order decimal is never silently dropped ("1 +
  // 0.0000000000001" must not be spoken as "1"). If even 20 fraction digits can't represent it (a tiny
  // magnitude like 2^-50), the rendered value won't round-trip — speak scientific so it's never shown as 0.
  const txt = r.toLocaleString('en-US', { maximumFractionDigits: 20 });
  if (Number(txt.replace(/,/g, '')) !== r) return r.toExponential();
  return txt;
}

// ── A safe arithmetic evaluator (shunting-yard → RPN), numbers + ( ) + - * / ^ and %-as-percent-literal ──
type Tok = { t: 'num'; v: number } | { t: 'op'; v: string } | { t: 'lp' } | { t: 'rp' };
// 'neg' is unary minus — a prefix operator. Precedence 2 (above +/-, same as * /) and BELOW '^', matching
// standard arithmetic: "-2^2" = -(2^2) = -4, "2^-3^2" = 2^-(3^2) = 1/512, while a negative exponent still
// binds ("2^-3" = 0.125, "5 - -3" = 8, "2 * -3" = -6). A unary prefix is only ever pushed, never pops.
const PREC: Record<string, number> = { '+': 1, '-': 1, '*': 2, '/': 2, neg: 2, '^': 3 };
const RIGHT = new Set(['^']);

function tokenize(src: string): Tok[] | null {
  const s = src.replace(/,/g, '').replace(/[×✕]/g, '*').replace(/÷/g, '/');
  const toks: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    if (c === ' ') { i++; continue; }
    if (/[0-9.]/.test(c)) {
      let j = i + 1;
      while (j < s.length && /[0-9.]/.test(s[j]!)) j++;
      const raw = s.slice(i, j);
      const num = Number(raw);
      if (!Number.isFinite(num)) return null;
      // a trailing % turns the number into a literal fraction (e.g. "10% off 50")
      if (s[j] === '%') { if (unsafeNumericLiteral(raw)) return null; toks.push({ t: 'num', v: num / 100 }); j++; }
      else {
        // This lane presents EXACT answers, so an operand it can't represent exactly — a big integer, or a
        // fractional literal whose fraction collapsed ("9007199254740990.5" → …990) — is rejected here.
        if (unsafeNumericLiteral(raw)) return null;
        toks.push({ t: 'num', v: num });
      }
      i = j; continue;
    }
    if (c === '(') { toks.push({ t: 'lp' }); i++; continue; }
    if (c === ')') { toks.push({ t: 'rp' }); i++; continue; }
    if ('+-*/^'.includes(c)) { toks.push({ t: 'op', v: c }); i++; continue; }
    return null; // any other character → not a clean arithmetic expression
  }
  return toks.length ? toks : null;
}

function evalArithmetic(src: string): number | null {
  const toks = tokenize(src);
  if (!toks) return null;
  const out: Tok[] = [];
  const ops: Tok[] = [];
  let prev: Tok | null = null;
  for (let k = 0; k < toks.length; k++) {
    const tok = toks[k]!;
    if (tok.t === 'num') out.push(tok);
    else if (tok.t === 'op') {
      // A +/- at the start, after another operator, or after '(' is UNARY. Unary plus is a no-op; unary
      // minus becomes the prefix 'neg' operator (it must NOT pop the preceding binary operator).
      const unary = (tok.v === '-' || tok.v === '+') && (!prev || prev.t === 'op' || prev.t === 'lp');
      if (unary) {
        if (tok.v === '-') ops.push({ t: 'op', v: 'neg' });
        // unary '+' : nothing to emit
      } else {
        while (ops.length) {
          const top = ops[ops.length - 1]!;
          if (top.t === 'op' && (PREC[top.v]! > PREC[tok.v]! || (PREC[top.v]! === PREC[tok.v]! && !RIGHT.has(tok.v)))) out.push(ops.pop()!);
          else break;
        }
        ops.push(tok);
      }
    } else if (tok.t === 'lp') ops.push(tok);
    else { // rp
      while (ops.length && ops[ops.length - 1]!.t !== 'lp') out.push(ops.pop()!);
      if (!ops.length) return null; // mismatched parens
      ops.pop();
    }
    prev = tok;
  }
  while (ops.length) { const o = ops.pop()!; if (o.t === 'lp') return null; out.push(o); }
  const st: number[] = [];
  for (const tok of out) {
    if (tok.t === 'num') st.push(tok.v);
    else if (tok.t === 'op' && tok.v === 'neg') {
      const a = st.pop();
      if (a === undefined) return null;
      st.push(-a);
    } else if (tok.t === 'op') {
      const b = st.pop(); const a = st.pop();
      if (a === undefined || b === undefined) return null;
      let r: number;
      switch (tok.v) {
        case '+': r = a + b; break;
        case '-': r = a - b; break;
        case '*': r = a * b; break;
        case '/': if (b === 0) return null; r = a / b; break;
        case '^': r = a ** b; break;
        default: return null;
      }
      // A *, / or ^ of two NONZERO operands that yields exactly 0 has underflowed (e.g. 2^-1075) — the true
      // result is a tiny nonzero, not 0, so this lane must not claim "= 0" exactly. (+/- can be legitimately 0.)
      if (r === 0 && a !== 0 && b !== 0 && (tok.v === '*' || tok.v === '/' || tok.v === '^')) return null;
      st.push(r);
    } else return null;
  }
  if (st.length !== 1 || !Number.isFinite(st[0]!)) return null;
  // An integer RESULT beyond the safe range can't be reported exactly either — reject rather than claim it.
  if (Number.isInteger(st[0]!) && !Number.isSafeInteger(st[0]!)) return null;
  return st[0]!;
}

// ── Unit conversion (a closed, well-known table; everything to a base unit) ─────────────────────────────
type UnitDef = { base: string; factor: number; names: string[] };
const UNITS: UnitDef[] = [
  // length (base: metre)
  { base: 'length', factor: 1, names: ['m', 'meter', 'meters', 'metre', 'metres'] },
  { base: 'length', factor: 1000, names: ['km', 'kilometer', 'kilometers', 'kilometre', 'kilometres'] },
  { base: 'length', factor: 0.01, names: ['cm', 'centimeter', 'centimeters', 'centimetre', 'centimetres'] },
  { base: 'length', factor: 0.001, names: ['mm', 'millimeter', 'millimeters'] },
  { base: 'length', factor: 1609.344, names: ['mi', 'mile', 'miles'] },
  { base: 'length', factor: 0.3048, names: ['ft', 'foot', 'feet'] },
  { base: 'length', factor: 0.0254, names: ['in', 'inch', 'inches'] },
  { base: 'length', factor: 0.9144, names: ['yd', 'yard', 'yards'] },
  // mass (base: gram)
  { base: 'mass', factor: 1, names: ['g', 'gram', 'grams'] },
  { base: 'mass', factor: 1000, names: ['kg', 'kilogram', 'kilograms', 'kilo', 'kilos'] },
  { base: 'mass', factor: 453.59237, names: ['lb', 'lbs', 'pound', 'pounds'] },
  { base: 'mass', factor: 28.349523125, names: ['oz', 'ounce', 'ounces'] },
];
const UNIT_INDEX = new Map<string, UnitDef>();
for (const u of UNITS) for (const n of u.names) UNIT_INDEX.set(n, u);

function convertUnits(value: number, from: string, to: string): { value: number; from: UnitDef; to: UnitDef } | null {
  const f = UNIT_INDEX.get(from.toLowerCase());
  const t = UNIT_INDEX.get(to.toLowerCase());
  if (!f || !t || f.base !== t.base) return null;
  return { value: (value * f.factor) / t.factor, from: f, to: t };
}

// The accepted forms are ANCHORED to the whole (frame-stripped) utterance — a percent/conversion/sqrt that is
// merely a sub-clause of a larger question ("If 15% of 2400 is taxed, what remains?", "Is 15% of 2400 > 300?")
// must NOT be returned as the authoritative answer; those fall through to the ordinary reasoning lane.
function tryConversion(core: string): ComputedAnswer | null {
  // "convert 5 miles to kilometers", "5 miles in km", "how many km in 5 miles", "how many km is 5 miles"
  let m = /^convert\s+(-?\d[\d,]*\.?\d*)\s+([a-z]+)\s+(?:to|into|in)\s+([a-z]+)$/i.exec(core)
    ?? /^(-?\d[\d,]*\.?\d*)\s+([a-z]+)\s+(?:to|in|into)\s+([a-z]+)$/i.exec(core);
  if (m) {
    if (unsafeNumericLiteral(m[1]!)) return null;
    const v = Number(m[1]!.replace(/,/g, ''));
    const conv = convertUnits(v, m[2]!, m[3]!);
    if (conv && unsafeResult(conv.value)) return null; // e.g. "9007199254740991 cm to mm" can't be exact
    if (conv) return { kind: 'conversion', value: round(conv.value), spoken: `${say(v)} ${m[2]} is ${say(conv.value)} ${m[3]}.` };
  }
  // "how many km in/is 5 miles"
  m = /^how\s+many\s+([a-z]+)\s+(?:are\s+)?(?:in|is|to)\s+(-?\d[\d,]*\.?\d*)\s+([a-z]+)$/i.exec(core);
  if (m) {
    if (unsafeNumericLiteral(m[2]!)) return null;
    const v = Number(m[2]!.replace(/,/g, ''));
    const conv = convertUnits(v, m[3]!, m[1]!);
    if (conv && unsafeResult(conv.value)) return null;
    if (conv) return { kind: 'conversion', value: round(conv.value), spoken: `${say(v)} ${m[3]} is ${say(conv.value)} ${m[1]}.` };
  }
  return null;
}

// A numeric literal this lane can't represent EXACTLY (so it must not claim the turn):
//  (a) an integer value outside IEEE-754's safe range — incl. "9007199254740993.0" (Number rounds it), and
//  (b) a literal with a non-zero fraction that Number collapsed to an integer — "9007199254740990.5" → …990,
//      which would make "…990.5 - …990" report 0 instead of 0.5.
function unsafeNumericLiteral(raw: string): boolean {
  const s = raw.replace(/,/g, '');
  const n = Number(s);
  if (!Number.isFinite(n)) return true;
  if (Number.isInteger(n) && !Number.isSafeInteger(n)) return true;          // (a) big integer
  if (s.includes('.') && Number.isInteger(n) && /\.\d*[1-9]/.test(s)) return true; // (b) fraction lost
  return false;
}
/** An integer RESULT beyond the safe range can't be reported exactly (arithmetic/percent already guard this). */
function unsafeResult(n: number): boolean {
  return Number.isInteger(n) && !Number.isSafeInteger(n);
}

function tryPercent(core: string): ComputedAnswer | null {
  // "15% of 2400" / "15 percent of 2400" — the WHOLE (frame-stripped) question, not a sub-clause.
  const m = /^(-?\d[\d,]*\.?\d*)\s*(?:%|percent)\s+of\s+(-?\d[\d,]*\.?\d*)$/i.exec(core);
  if (!m) return null;
  // Reject unsafe integer operands/result — this lane claims EXACT answers (e.g. "9007199254740993% of 100").
  if (unsafeNumericLiteral(m[1]!) || unsafeNumericLiteral(m[2]!)) return null;
  const pct = Number(m[1]!.replace(/,/g, ''));
  const whole = Number(m[2]!.replace(/,/g, ''));
  if (!Number.isFinite(pct) || !Number.isFinite(whole)) return null;
  const value = (pct / 100) * whole;
  if (Number.isInteger(value) && !Number.isSafeInteger(value)) return null;
  return { kind: 'percent', value: round(value), spoken: `${say(pct)}% of ${say(whole)} is ${say(value)}.` };
}

const SQRT = /^(?:the\s+)?square\s+root\s+of\s+(-?\d[\d,]*\.?\d*)$/i;

/** Strip a leading question frame ("what is", "calculate", …) and trailing punctuation, so the sub-parsers
 *  can anchor to the whole remaining utterance. Pure. */
function stripFrame(q: string): string {
  return q
    .replace(/^\s*(?:hey\s+[\w']+[,\s]+)?(?:please\s+)?(?:(?:can|could)\s+you\s+(?:please\s+)?)?(?:what(?:['’]?s|\s+is)|whats|calculate|compute|work\s+out|how\s+much\s+is|solve|tell\s+me)\s+/i, '')
    .replace(/[?.!,]+\s*$/g, '')
    // drop a trailing filler ("… 2400 today", "… please", "… right now") so it doesn't defeat the anchor
    .replace(/\s+(?:today|right\s+now|now|please|exactly|then|for\s+me|again)\s*$/i, '')
    .trim();
}

function normalizeArithmetic(q: string): string {
  let s = q
    .replace(/^\s*(?:hey\s+\w+[,\s]+)?(?:what(?:'?s|\s+is)|whats|calculate|compute|work\s+out|how\s+much\s+is|solve)\b/i, ' ')
    .replace(/\?+\s*$/g, ' ')
    .replace(/\bsquared\b/gi, '^2')
    .replace(/\bcubed\b/gi, '^3');
  for (const [re, op] of WORD_OPS) s = s.replace(re, ` ${op} `);
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Compute the answer to a calculable question, or null when it is not cleanly computable (then the ordinary
 * question/model lane handles it). Pure; deterministic; no network, no eval.
 */
export function computeAnswer(transcript: string): ComputedAnswer | null {
  const q = String(transcript || '').trim();
  if (!q || q.length > 200) return null;
  // A comma between digits is only an English thousands separator when it is followed by EXACTLY three more
  // digits. Anything else ("1,5", "1,23%", "1,2345") is ambiguous (likely a decimal-comma locale) — reject
  // rather than silently deleting the comma and computing a different number ("1,5 + 2" must not become 17).
  if (/\d,(?=\d)(?!\d{3}(?:\D|$))/.test(q)) return null;
  const core = stripFrame(q);

  // Percent-of and unit conversion first (their words would confuse the arithmetic tokenizer). Anchored to
  // the whole frame-stripped utterance so a sub-clause ("Is 15% of 2400 > 300?") is NOT answered.
  const pct = tryPercent(core);
  if (pct) return pct;
  const conv = tryConversion(core);
  if (conv) return conv;

  const sqrt = SQRT.exec(core);
  if (sqrt) {
    if (unsafeNumericLiteral(sqrt[1]!)) return null; // the operand was silently rounded before sqrt — not exact
    const v = Number(sqrt[1]!.replace(/,/g, ''));
    if (v >= 0) { const r = Math.sqrt(v); if (unsafeResult(r)) return null; return { kind: 'arithmetic', value: round(r), spoken: `The square root of ${say(v)} is ${say(r)}.` }; }
  }

  // Plain arithmetic — on the frame-stripped CORE (so polite frames like "can you please calculate …" and a
  // trailing "please"/"today" are handled the same as the percent/conversion/sqrt paths, not a narrower rule).
  const expr = normalizeArithmetic(core);
  if (!/[-+*/^]/.test(expr) || !/\d/.test(expr)) return null;
  // Guard: after normalising, the expression must be ONLY numbers/operators/parens/spaces — any leftover
  // letters mean it was a word problem or a lookup ("what is the capital of..."), not arithmetic.
  if (/[a-z]/i.test(expr)) return null;
  const value = evalArithmetic(expr);
  if (value === null) return null;
  return { kind: 'arithmetic', value: round(value), spoken: `${expr.replace(/\s+/g, ' ').trim()} = ${say(value)}.` };
}

/** Does this transcript name a question Solomon should COMPUTE rather than look up? */
export function isComputableQuestion(transcript: string): boolean {
  return computeAnswer(transcript) !== null;
}
