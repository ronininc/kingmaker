/**
 * Solomon Local Coding — GBNF grammars for the codegen manifests.
 *
 * Ollama constrains a reply with a JSON schema (`format`). llama.cpp's server
 * (and the servers that copy its API) constrains decoding with a GBNF grammar
 * instead. This module converts the SAME manifest schemas the Ollama path uses
 * (OLLAMA_FILE_MANIFEST_FORMAT / OLLAMA_EDIT_MANIFEST_FORMAT) into GBNF text, so
 * both backends enforce one contract, and it carries a small recognizer that
 * checks a candidate string against a GBNF grammar.
 *
 * The recognizer exists for two reasons:
 *   1. proof — the grammar this file emits is exercised against real manifests
 *      (accept) and malformed ones (reject) without needing llama.cpp installed;
 *   2. defence in depth — a llama.cpp-compatible server that ignored or only
 *      partly honoured the grammar is caught before its reply is parsed.
 *
 * Scope, stated honestly: the converter handles the JSON-schema subset the
 * manifests use (object with properties/required, array with items/minItems,
 * string, number, integer, boolean). An unsupported keyword is refused loudly,
 * never approximated. The recognizer supports the GBNF constructs the converter
 * emits plus the common hand-written ones: literals, character classes (with
 * ranges and negation), groups, alternation, `*` `+` `?` and `{m}` `{m,}` `{m,n}`
 * repetition, and rule references. Left-recursive rules are refused rather than
 * looping. It is a recognizer, not a sampler — it never generates text.
 */

// ── JSON schema → GBNF ─────────────────────────────────────────────────────────

export interface JsonSchemaLike {
  type?: string;
  properties?: Record<string, JsonSchemaLike>;
  required?: readonly string[];
  items?: JsonSchemaLike;
  minItems?: number;
  maxItems?: number;
  [key: string]: unknown;
}

const SUPPORTED_KEYWORDS = new Set(['type', 'properties', 'required', 'items', 'minItems', 'maxItems', 'description', 'title']);

/** JSON primitives, matching llama.cpp's json-schema-to-grammar shapes. */
const PRIMITIVE_RULES: Record<string, string> = {
  // Whitespace is bounded so an unconstrained model cannot burn its budget on blanks.
  ws: '| " " | "\\n" [ \\t]{0,20}',
  // Any JSON string. Only raw control characters (U+0000..U+001F), '"' and '\\' must be escaped.
  string: '"\\"" char* "\\"" ws',
  char: '[^"\\\\\\x00-\\x1F] | "\\\\" (["\\\\/bfnrt] | "u" [0-9a-fA-F]{4})',
  number: '("-"? ([0-9] | [1-9] [0-9]{0,15})) ("." [0-9]+)? ([eE] [-+]? [0-9]{1,16})? ws',
  integer: '("-"? ([0-9] | [1-9] [0-9]{0,15})) ws',
  boolean: '("true" | "false") ws',
};

function gbnfLiteral(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
}

function ruleName(parts: string[]): string {
  return parts.join('-').replace(/[^a-zA-Z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'root';
}

/**
 * Convert a JSON schema (the manifest subset) to GBNF grammar text whose start
 * rule is `root`. Object properties are emitted in declaration order: required
 * ones are mandatory, optional ones may be omitted (the same ordering contract
 * llama.cpp's own converter uses). Throws on an unsupported keyword.
 */
export function jsonSchemaToGbnf(schema: JsonSchemaLike): string {
  const rules = new Map<string, string>();
  const usedPrimitives = new Set<string>(['ws']);

  const visit = (node: JsonSchemaLike, path: string[]): string => {
    for (const key of Object.keys(node)) {
      if (!SUPPORTED_KEYWORDS.has(key)) throw new Error(`GBNF_UNSUPPORTED_SCHEMA_KEYWORD:${key} at ${path.join('.') || 'root'}`);
    }
    switch (node.type) {
      case 'string':
      case 'number':
      case 'integer':
      case 'boolean': {
        usedPrimitives.add(node.type);
        if (node.type === 'string') usedPrimitives.add('char');
        return node.type;
      }
      case 'array': {
        if (!node.items) throw new Error(`GBNF_ARRAY_WITHOUT_ITEMS at ${path.join('.') || 'root'}`);
        const name = ruleName([...path]);
        const item = visit(node.items, [...path, 'item']);
        const min = Math.max(0, Math.floor(Number(node.minItems ?? 0)));
        const max = node.maxItems === undefined ? null : Math.max(min, Math.floor(Number(node.maxItems)));
        if (max !== null && max === 0) {
          rules.set(name, '"[" ws "]" ws');
          return name;
        }
        // first item, then (min-1).. more items after a comma.
        const restMin = Math.max(0, min - 1);
        const restMax = max === null ? '' : String(Math.max(0, max - 1));
        const rest = `("," ws ${item}){${restMin},${restMax}}`;
        const body = `${item} ${rest}`;
        rules.set(name, min === 0 ? `"[" ws (${body})? "]" ws` : `"[" ws ${body} "]" ws`);
        return name;
      }
      case 'object': {
        const name = ruleName([...path]);
        const properties = Object.entries(node.properties ?? {});
        const required = new Set(node.required ?? []);
        for (const req of required) {
          if (!properties.some(([key]) => key === req)) throw new Error(`GBNF_REQUIRED_WITHOUT_PROPERTY:${req}`);
        }
        const members = properties.map(([key, child]) => ({
          key,
          required: required.has(key),
          rule: `${gbnfLiteral(JSON.stringify(key))} ws ":" ws ${visit(child, [...path, key])}`,
        }));
        if (members.length === 0) {
          rules.set(name, '"{" ws "}" ws');
          return name;
        }
        // Emit an ordered member list where optional members may be skipped.
        // Built right-to-left: tail(i) = the members from i onward, given that at
        // least one member has already been written (so each starts with ",").
        const tails: string[] = [];
        tails[members.length] = '';
        for (let i = members.length - 1; i >= 0; i -= 1) {
          const member = members[i];
          const withMember = `"," ws ${member.rule}${tails[i + 1] ? ` ${tails[i + 1]}` : ''}`;
          tails[i] = member.required ? withMember : (tails[i + 1] ? `(${withMember} | ${tails[i + 1]})` : `(${withMember})?`);
        }
        // head(i) = the members from i onward when NOTHING has been written yet.
        const heads: string[] = [];
        heads[members.length] = '';
        for (let i = members.length - 1; i >= 0; i -= 1) {
          const member = members[i];
          const withMember = `${member.rule}${tails[i + 1] ? ` ${tails[i + 1]}` : ''}`;
          heads[i] = member.required ? withMember : (heads[i + 1] ? `(${withMember} | ${heads[i + 1]})` : `(${withMember})?`);
        }
        rules.set(name, `"{" ws ${heads[0]} "}" ws`);
        return name;
      }
      default:
        throw new Error(`GBNF_UNSUPPORTED_SCHEMA_TYPE:${String(node.type)} at ${path.join('.') || 'root'}`);
    }
  };

  const top = visit(schema, ['manifest']);
  const lines = [`root ::= ws ${top}`];
  for (const [name, body] of rules) lines.push(`${name} ::= ${body}`);
  for (const primitive of ['string', 'char', 'number', 'integer', 'boolean', 'ws']) {
    if (usedPrimitives.has(primitive)) lines.push(`${primitive} ::= ${PRIMITIVE_RULES[primitive]}`);
  }
  return `${lines.join('\n')}\n`;
}

// ── GBNF parser ────────────────────────────────────────────────────────────────

type CharRange = [number, number];
export type GbnfNode =
  | { kind: 'lit'; codes: number[] }
  | { kind: 'class'; negated: boolean; ranges: CharRange[] }
  | { kind: 'ref'; name: string }
  | { kind: 'seq'; items: GbnfNode[] }
  | { kind: 'alt'; options: GbnfNode[] }
  | { kind: 'rep'; node: GbnfNode; min: number; max: number | null };

export interface GbnfGrammar {
  rules: Map<string, GbnfNode>;
}

export type GbnfParse = { ok: true; grammar: GbnfGrammar } | { ok: false; error: string };

class GrammarSyntaxError extends Error {}

function parseEscape(src: string, i: number): { code: number; next: number } {
  // src[i] === '\\'
  const c = src[i + 1];
  if (c === undefined) throw new GrammarSyntaxError(`dangling escape at ${i}`);
  const simple: Record<string, number> = { n: 10, r: 13, t: 9, '\\': 92, '"': 34, "'": 39, '[': 91, ']': 93, '-': 45, '^': 94, '/': 47, b: 8, f: 12 };
  if (c in simple) return { code: simple[c], next: i + 2 };
  const hexLen = c === 'x' ? 2 : c === 'u' ? 4 : c === 'U' ? 8 : 0;
  if (hexLen) {
    const hex = src.slice(i + 2, i + 2 + hexLen);
    if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== hexLen) throw new GrammarSyntaxError(`bad \\${c} escape at ${i}`);
    return { code: parseInt(hex, 16), next: i + 2 + hexLen };
  }
  throw new GrammarSyntaxError(`unknown escape \\${c} at ${i}`);
}

function readCodePoint(src: string, i: number): { code: number; next: number } {
  if (src[i] === '\\') return parseEscape(src, i);
  const code = src.codePointAt(i)!;
  return { code, next: i + (code > 0xffff ? 2 : 1) };
}

/** Parse GBNF grammar text into rules. Never throws; returns a structured error. */
export function parseGbnf(text: string): GbnfParse {
  const src = String(text ?? '');
  let i = 0;
  const rules = new Map<string, GbnfNode>();

  const skipSpace = (newlines: boolean): void => {
    while (i < src.length) {
      const c = src[i];
      if (c === '#') { while (i < src.length && src[i] !== '\n') i += 1; continue; }
      if (c === ' ' || c === '\t' || c === '\r' || (newlines && c === '\n')) { i += 1; continue; }
      break;
    }
  };
  const readName = (): string => {
    const m = /^[a-zA-Z0-9_-]+/.exec(src.slice(i));
    if (!m) throw new GrammarSyntaxError(`expected a rule name at ${i}`);
    i += m[0].length;
    return m[0];
  };

  // Inside a rule body a newline ends the rule unless we are inside a group.
  const parseAlt = (depth: number): GbnfNode => {
    const options: GbnfNode[] = [parseSeq(depth)];
    for (;;) {
      skipSpace(depth > 0);
      if (src[i] === '|') {
        i += 1;
        options.push(parseSeq(depth));
        continue;
      }
      // A '|' at the start of a continuation line is also allowed at top level.
      if (depth === 0 && src[i] === '\n') {
        let j = i;
        while (j < src.length && /[\s]/.test(src[j])) j += 1;
        if (src[j] === '|') { i = j + 1; options.push(parseSeq(depth)); continue; }
      }
      break;
    }
    return options.length === 1 ? options[0] : { kind: 'alt', options };
  };

  const parseSeq = (depth: number): GbnfNode => {
    const items: GbnfNode[] = [];
    for (;;) {
      skipSpace(depth > 0);
      const c = src[i];
      if (c === undefined || c === '|' || c === ')' || (c === '\n' && depth === 0)) break;
      let node: GbnfNode;
      if (c === '"') {
        i += 1;
        const codes: number[] = [];
        while (src[i] !== '"') {
          if (i >= src.length) throw new GrammarSyntaxError('unterminated literal');
          const read = readCodePoint(src, i);
          codes.push(read.code);
          i = read.next;
        }
        i += 1;
        node = { kind: 'lit', codes };
      } else if (c === '[') {
        i += 1;
        let negated = false;
        if (src[i] === '^') { negated = true; i += 1; }
        const ranges: CharRange[] = [];
        while (src[i] !== ']') {
          if (i >= src.length) throw new GrammarSyntaxError('unterminated character class');
          const lo = readCodePoint(src, i);
          i = lo.next;
          if (src[i] === '-' && src[i + 1] !== ']' && i + 1 < src.length) {
            const hi = readCodePoint(src, i + 1);
            i = hi.next;
            if (hi.code < lo.code) throw new GrammarSyntaxError(`inverted range at ${i}`);
            ranges.push([lo.code, hi.code]);
          } else {
            ranges.push([lo.code, lo.code]);
          }
        }
        i += 1;
        node = { kind: 'class', negated, ranges };
      } else if (c === '(') {
        i += 1;
        node = parseAlt(depth + 1);
        skipSpace(true);
        if (src[i] !== ')') throw new GrammarSyntaxError(`expected ')' at ${i}`);
        i += 1;
      } else if (c === '.') {
        i += 1;
        node = { kind: 'class', negated: true, ranges: [[10, 10]] };
      } else if (/[a-zA-Z0-9_-]/.test(c)) {
        const save = i;
        const name = readName();
        // `name ::=` means we ran into the next rule (missing newline handling).
        const look = /^[ \t]*::=/.exec(src.slice(i));
        if (look) { i = save; break; }
        node = { kind: 'ref', name };
      } else {
        throw new GrammarSyntaxError(`unexpected '${c}' at ${i}`);
      }
      // Postfix repetition.
      for (;;) {
        const p = src[i];
        if (p === '*') { node = { kind: 'rep', node, min: 0, max: null }; i += 1; continue; }
        if (p === '+') { node = { kind: 'rep', node, min: 1, max: null }; i += 1; continue; }
        if (p === '?') { node = { kind: 'rep', node, min: 0, max: 1 }; i += 1; continue; }
        if (p === '{') {
          const m = /^\{\s*(\d+)\s*(?:(,)\s*(\d*)\s*)?\}/.exec(src.slice(i));
          if (!m) throw new GrammarSyntaxError(`bad repetition at ${i}`);
          const min = Number(m[1]);
          const max = m[2] ? (m[3] ? Number(m[3]) : null) : min;
          if (max !== null && max < min) throw new GrammarSyntaxError(`bad repetition bounds at ${i}`);
          node = { kind: 'rep', node, min, max };
          i += m[0].length;
          continue;
        }
        break;
      }
      items.push(node);
    }
    return items.length === 1 ? items[0] : { kind: 'seq', items };
  };

  try {
    for (;;) {
      skipSpace(true);
      if (i >= src.length) break;
      const name = readName();
      skipSpace(false);
      if (src.slice(i, i + 3) !== '::=') throw new GrammarSyntaxError(`expected '::=' after ${name} at ${i}`);
      i += 3;
      const body = parseAlt(0);
      if (rules.has(name)) throw new GrammarSyntaxError(`duplicate rule ${name}`);
      rules.set(name, body);
    }
    if (!rules.has('root')) throw new GrammarSyntaxError('grammar has no root rule');
    const missing: string[] = [];
    const walk = (node: GbnfNode): void => {
      if (node.kind === 'ref' && !rules.has(node.name)) missing.push(node.name);
      if (node.kind === 'seq') node.items.forEach(walk);
      if (node.kind === 'alt') node.options.forEach(walk);
      if (node.kind === 'rep') walk(node.node);
    };
    rules.forEach(walk);
    if (missing.length) throw new GrammarSyntaxError(`undefined rule(s): ${[...new Set(missing)].join(', ')}`);
    return { ok: true, grammar: { rules } };
  } catch (error) {
    return { ok: false, error: `GBNF_SYNTAX: ${error instanceof Error ? error.message : String(error)}` };
  }
}

// ── Recognizer ─────────────────────────────────────────────────────────────────

export interface GbnfMatch {
  ok: boolean;
  /** Furthest code-point offset any path reached (where a reject most likely went wrong). */
  furthest: number;
  error?: string;
}

const DEFAULT_MAX_STEPS = 5_000_000;

/**
 * Whether `input` is in the language of `grammar` from `root`. Set-of-positions
 * matching with per-(rule, position) memoisation, so the manifests' long string
 * bodies are linear rather than exponential. Bounded by a step budget; running
 * out of budget is reported, never treated as acceptance.
 */
export function gbnfAccepts(grammar: GbnfGrammar | string, input: string, opts: { root?: string; maxSteps?: number } = {}): GbnfMatch {
  let parsedGrammar: GbnfGrammar;
  if (typeof grammar === 'string') {
    const parsed = parseGbnf(grammar);
    if (!parsed.ok) return { ok: false, furthest: 0, error: parsed.error };
    parsedGrammar = parsed.grammar;
  } else {
    parsedGrammar = grammar;
  }
  const root = opts.root ?? 'root';
  if (!parsedGrammar.rules.has(root)) return { ok: false, furthest: 0, error: `GBNF_NO_RULE:${root}` };
  const codes = Array.from(String(input ?? ''), (ch) => ch.codePointAt(0)!);
  const memo = new Map<string, number[]>();
  const inProgress = new Set<string>();
  let steps = 0;
  let furthest = 0;
  const maxSteps = opts.maxSteps ?? Math.max(DEFAULT_MAX_STEPS, codes.length * 40);

  class BudgetExceeded extends Error {}
  class LeftRecursion extends Error {}

  const tick = (): void => {
    steps += 1;
    if (steps > maxSteps) throw new BudgetExceeded('step budget exhausted');
  };

  const matchNode = (node: GbnfNode, pos: number): number[] => {
    tick();
    switch (node.kind) {
      case 'lit': {
        for (let k = 0; k < node.codes.length; k += 1) {
          if (codes[pos + k] !== node.codes[k]) {
            furthest = Math.max(furthest, pos + k);
            return [];
          }
        }
        furthest = Math.max(furthest, pos + node.codes.length);
        return [pos + node.codes.length];
      }
      case 'class': {
        const c = codes[pos];
        if (c === undefined) return [];
        const inRange = node.ranges.some(([lo, hi]) => c >= lo && c <= hi);
        if (inRange === node.negated) { furthest = Math.max(furthest, pos); return []; }
        furthest = Math.max(furthest, pos + 1);
        return [pos + 1];
      }
      case 'ref': {
        const key = `${node.name}@${pos}`;
        const cached = memo.get(key);
        if (cached) return cached;
        if (inProgress.has(key)) throw new LeftRecursion(`left-recursive rule ${node.name}`);
        inProgress.add(key);
        const result = matchNode(parsedGrammar.rules.get(node.name)!, pos);
        inProgress.delete(key);
        memo.set(key, result);
        return result;
      }
      case 'seq': {
        let frontier = [pos];
        for (const item of node.items) {
          const next = new Set<number>();
          for (const at of frontier) for (const end of matchNode(item, at)) next.add(end);
          if (next.size === 0) return [];
          frontier = [...next];
        }
        return frontier;
      }
      case 'alt': {
        const out = new Set<number>();
        for (const option of node.options) for (const end of matchNode(option, pos)) out.add(end);
        return [...out];
      }
      case 'rep': {
        const out = new Set<number>();
        let frontier = [pos];
        if (node.min === 0) out.add(pos);
        const seen = new Set<number>([pos]);
        for (let count = 1; node.max === null || count <= node.max; count += 1) {
          const next = new Set<number>();
          for (const at of frontier) {
            for (const end of matchNode(node.node, at)) {
              // An empty iteration cannot make progress; skip it so `x*` over a nullable x terminates.
              if (end === at) continue;
              next.add(end);
            }
          }
          if (next.size === 0) break;
          frontier = [];
          for (const end of next) {
            if (count >= node.min) out.add(end);
            if (node.max === null && seen.has(end)) continue;
            seen.add(end);
            frontier.push(end);
          }
          if (frontier.length === 0) break;
        }
        return [...out];
      }
    }
  };

  try {
    const ends = matchNode({ kind: 'ref', name: root }, 0);
    const ok = ends.includes(codes.length);
    return ok
      ? { ok: true, furthest: codes.length }
      : { ok: false, furthest, error: `GBNF_REJECTED at code point ${furthest} of ${codes.length}` };
  } catch (error) {
    if (error instanceof BudgetExceeded) return { ok: false, furthest, error: 'GBNF_STEP_BUDGET_EXHAUSTED' };
    if (error instanceof LeftRecursion) return { ok: false, furthest, error: `GBNF_LEFT_RECURSION: ${error.message}` };
    // Deep recursion on pathological input is a reject, not a crash.
    return { ok: false, furthest, error: `GBNF_MATCH_ERROR: ${error instanceof Error ? error.message : String(error)}` };
  }
}
