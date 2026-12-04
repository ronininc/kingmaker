// CODE LICENCE GATE — the obligations that ship inside the binary.
//
// The media asset lane governs what a build DEPICTS. This governs what it is
// BUILT FROM. They are different problems with different failure modes, and the
// Godot Asset Library makes the difference concrete: a page of MIT plugins that
// are genuinely fine to sell, sitting next to a "Rokojori Public Indie License"
// that nobody has read.
//
// ── PERMISSIVE IS NOT FREE OF OBLIGATION ─────────────────────────────────────
//
// This is the part people get wrong, because "MIT" gets treated as "do anything".
// MIT says: "The above copyright notice and this permission notice shall be
// included in all copies or substantial portions of the Software." Shipping a
// game containing MIT code with no licence notice is a breach — a mild, easily
// fixed one, but a breach, and it is universal because nobody thinks about it.
//
// So permissive code does NOT block a sale. It creates a NOTICE obligation, and
// this module discharges it by generating the third-party licence document that
// ships with the build. An obligation you can satisfy automatically should never
// be a blocker; it should be a solved problem.
//
// ── COPYLEFT IS A DIFFERENT ANSWER ENTIRELY ──────────────────────────────────
//
// GPL and AGPL code BUNDLED into a game means the whole game must be offered
// under the GPL, including source. That is incompatible with selling a
// proprietary binary, so it is REFUSED rather than noted. The distinction is not
// the licence's permissiveness, it is the BOUNDARY: ffmpeg is GPL and this
// runtime uses it happily, because it is invoked as a separate process and never
// linked. Bundled inside the shipped artifact, the same code is a different
// legal object.
//
// ── UNKNOWN IS REFUSED, NOT ASSUMED ──────────────────────────────────────────
//
// "Rokojori Public Indie License" may well permit exactly what the operator
// wants. Nobody here has read it, and a licence nobody has read cannot be relied
// on at the moment money changes hands. It is refused with a note saying it needs
// review — not rejected forever, just not silently accepted.

export type CodeLicenceClass =
  /** Sellable. Requires the notice to be reproduced in the distribution. */
  | 'PERMISSIVE_NOTICE'
  /** Sellable, requires notice AND a NOTICE file if the project ships one. */
  | 'PERMISSIVE_NOTICE_FILE'
  /** Bundling forces the whole work under the same licence. Refused. */
  | 'COPYLEFT_BLOCKS'
  /** Copyleft only when statically linked/bundled — which is what shipping does. */
  | 'WEAK_COPYLEFT_BLOCKS'
  /** No obligations at all. */
  | 'PUBLIC_DOMAIN'
  /** Nobody has read it. Refused pending review. */
  | 'UNKNOWN_BLOCKS';

interface LicenceRule {
  class: CodeLicenceClass;
  /** What the operator has to actually DO. */
  obligation: string;
}

/**
 * Matched on a normalised licence string. Deliberately conservative: a licence
 * that does not match a known identifier is UNKNOWN and blocks, rather than being
 * pattern-matched into the nearest familiar thing.
 */
const LICENCE_RULES: Array<{ test: RegExp; rule: LicenceRule }> = [
  { test: /^(?:cc0|cc-0|public[- ]domain|unlicense)/i,
    rule: { class: 'PUBLIC_DOMAIN', obligation: 'None. No notice is required.' } },
  { test: /^(?:mit|expat)\b/i,
    rule: { class: 'PERMISSIVE_NOTICE', obligation: 'Reproduce the copyright line and the MIT permission notice in the distribution.' } },
  { test: /^(?:isc)\b/i,
    rule: { class: 'PERMISSIVE_NOTICE', obligation: 'Reproduce the copyright line and the ISC permission notice.' } },
  { test: /^bsd[- ]?(?:2|3)?/i,
    rule: { class: 'PERMISSIVE_NOTICE', obligation: 'Reproduce the copyright line and the BSD conditions. The 3-clause form also forbids using the authors’ names to endorse your product.' } },
  { test: /^apache/i,
    rule: { class: 'PERMISSIVE_NOTICE_FILE', obligation: 'Reproduce the Apache-2.0 licence, state any changes you made, and include the upstream NOTICE file verbatim if the project ships one.' } },
  { test: /^(?:zlib|libpng)/i,
    rule: { class: 'PERMISSIVE_NOTICE', obligation: 'Reproduce the notice; do not misrepresent the origin of the software.' } },
  { test: /^(?:agpl)/i,
    rule: { class: 'COPYLEFT_BLOCKS', obligation: 'AGPL reaches even network use. Bundling this into a product you sell requires releasing your source under the AGPL.' } },
  { test: /^(?:gpl|gnu general public)/i,
    rule: { class: 'COPYLEFT_BLOCKS', obligation: 'Bundling GPL code requires the whole work to be offered under the GPL, including source. Use it across a process boundary instead, as this runtime does with ffmpeg.' } },
  { test: /^(?:lgpl)/i,
    rule: { class: 'WEAK_COPYLEFT_BLOCKS', obligation: 'LGPL permits dynamic linking, but a bundled game statically includes it, which triggers the copyleft. Either link dynamically and document how to replace it, or do not bundle it.' } },
  // File- and module-level copyleft. Read and known — so not UNKNOWN — but bundling them into a proprietary
  // build still carries source obligations, so they block exactly as LGPL does unless kept across a boundary.
  { test: /^(?:mpl|mozilla public)/i,
    rule: { class: 'WEAK_COPYLEFT_BLOCKS', obligation: 'MPL is file-level copyleft: every MPL file you ship, modified or not, stays under the MPL with its notices, and its source must be offered. Keep MPL files as separate files or a separate package; never fold them into a proprietary source file.' } },
  { test: /^(?:epl|eclipse public)/i,
    rule: { class: 'WEAK_COPYLEFT_BLOCKS', obligation: 'EPL is module-level copyleft: EPL modules you ship, and your changes to them, must be offered as source under the EPL. Keep it a separate module; do not merge it into proprietary code.' } },
  { test: /^(?:eupl|european union public)/i,
    rule: { class: 'WEAK_COPYLEFT_BLOCKS', obligation: 'EUPL covers the work and its derivatives and requires their source to be offered. Keep it a separate component across a clear boundary; do not merge it into proprietary code.' } },
  { test: /^(?:cddl|common development and distribution)/i,
    rule: { class: 'WEAK_COPYLEFT_BLOCKS', obligation: 'CDDL is file-level copyleft, like the MPL: CDDL files keep their licence and notices and their source must be offered. Keep them as separate files; never fold them into a proprietary source file.' } },
  { test: /^(?:cc[- ]?by[- ]?nc|.*non[- ]?commercial)/i,
    rule: { class: 'COPYLEFT_BLOCKS', obligation: 'Non-commercial licences forbid selling the result outright.' } },
  { test: /^(?:cc[- ]?by[- ]?sa)/i,
    rule: { class: 'COPYLEFT_BLOCKS', obligation: 'ShareAlike forces the derived work under the same licence, which is incompatible with selling a proprietary build.' } },
  { test: /^(?:cc[- ]?by)(?![- ]?(?:nc|sa|nd))/i,
    rule: { class: 'PERMISSIVE_NOTICE', obligation: 'Credit the author, link the licence, and state whether you modified it.' } },
];

export interface CodeDependency {
  id: string;
  name: string;
  /** As published. Not normalised by the caller — that is this module's job. */
  licence: string;
  /** The actual licence text, which is what the notice obligation requires. */
  licenceText?: string;
  copyrightHolder?: string;
  sourceUrl?: string;
  /**
   * TRUE when used across a process boundary rather than bundled. This is the
   * distinction that makes GPL ffmpeg fine and GPL bundled code fatal.
   */
  separateProcess?: boolean;
}

export interface LicenceVerdict {
  dependency: CodeDependency;
  class: CodeLicenceClass;
  /** FALSE means this cannot ship inside a product being sold. */
  bundlable: boolean;
  obligation: string;
  /** Set when the obligation cannot currently be discharged. */
  problem?: string;
}

// ── SPDX LICENCE EXPRESSIONS ─────────────────────────────────────────────────
//
// npm and most registries publish SPDX expressions, not single names: "MIT OR
// Apache-2.0", "(GPL-2.0-only WITH Classpath-exception-2.0)", "BSD-3-Clause AND
// MIT". Prefix-matching the raw string got these dangerously wrong: "MIT AND
// GPL-3.0" read as MIT (the GPL obligation silently dropped) and "GPL-3.0 OR
// MIT" read as GPL (a sellable choice refused). The expression is parsed:
//
//   expr   := and ( OR and )*          OR binds loosest
//   and    := with ( AND with )*
//   with   := atom [ WITH exception ]
//   atom   := licence-id | '(' expr ')'
//
// and evaluated conservatively:
//   • OR  — the licensee may CHOOSE, so the least restrictive KNOWN option wins
//           (an unread option never beats a read one);
//   • AND — every obligation applies at once, so the MOST restrictive wins and
//           an unread licence anywhere in the conjunction blocks it;
//   • WITH — an SPDX exception only ever ADDS permissions. A recognised linking
//           exception on a copyleft licence is recorded; it does not by itself
//           make bundling safe (the copyleft component's own source obligations
//           remain), so the class is kept and the exception is surfaced for
//           review. An unrecognised exception is ignored, never relied on.
// Operators are the SPDX upper-case keywords. Anything that does not parse is
// UNKNOWN and blocks — a malformed expression is not read as its first word.

type SpdxNode =
  | { kind: 'id'; id: string; exception?: string }
  | { kind: 'and' | 'or'; left: SpdxNode; right: SpdxNode };

const SPDX_OPERATOR = /(?:^|[\s()])(?:AND|OR|WITH)(?=[\s()]|$)/;

/** True when the string is an SPDX compound expression rather than a single licence name. */
export function isSpdxExpression(raw: string): boolean {
  return SPDX_OPERATOR.test(String(raw ?? ''));
}

export function parseSpdxExpression(raw: string): { ok: true; node: SpdxNode } | { ok: false; error: string } {
  const tokens = String(raw ?? '').replace(/\(/g, ' ( ').replace(/\)/g, ' ) ').split(/\s+/).filter(Boolean);
  let pos = 0;
  const peek = (): string | undefined => tokens[pos];
  const isOperator = (token: string | undefined): boolean => token === 'AND' || token === 'OR' || token === 'WITH';
  const parseAtom = (): SpdxNode => {
    const token = tokens[pos];
    if (token === undefined) throw new Error('UNEXPECTED_END');
    if (token === '(') {
      pos += 1;
      const inner = parseOr();
      if (tokens[pos] !== ')') throw new Error('UNBALANCED_PARENTHESES');
      pos += 1;
      return inner;
    }
    if (token === ')' || isOperator(token)) throw new Error(`UNEXPECTED_TOKEN:${token}`);
    pos += 1;
    // A licence id may legitimately be several words in the wild ("Apache License 2.0").
    let id = token;
    while (peek() !== undefined && !isOperator(peek()) && peek() !== '(' && peek() !== ')') { id += ` ${tokens[pos]}`; pos += 1; }
    return { kind: 'id', id };
  };
  const parseWith = (): SpdxNode => {
    const node = parseAtom();
    if (peek() === 'WITH') {
      pos += 1;
      const exception = tokens[pos];
      if (exception === undefined || isOperator(exception) || exception === '(' || exception === ')') throw new Error('WITH_WITHOUT_EXCEPTION');
      pos += 1;
      if (node.kind !== 'id') throw new Error('WITH_ON_COMPOUND');
      return { ...node, exception };
    }
    return node;
  };
  const parseAnd = (): SpdxNode => {
    let node = parseWith();
    while (peek() === 'AND') { pos += 1; node = { kind: 'and', left: node, right: parseWith() }; }
    return node;
  };
  const parseOr = (): SpdxNode => {
    let node = parseAnd();
    while (peek() === 'OR') { pos += 1; node = { kind: 'or', left: node, right: parseAnd() }; }
    return node;
  };
  try {
    const node = parseOr();
    if (pos !== tokens.length) throw new Error(`TRAILING_TOKEN:${tokens[pos]}`);
    return { ok: true, node };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Restrictiveness order used to combine an expression. Higher = more restrictive. */
const RESTRICTIVENESS: Record<CodeLicenceClass, number> = {
  PUBLIC_DOMAIN: 0,
  PERMISSIVE_NOTICE: 1,
  PERMISSIVE_NOTICE_FILE: 2,
  WEAK_COPYLEFT_BLOCKS: 3,
  COPYLEFT_BLOCKS: 4,
  UNKNOWN_BLOCKS: 5,
};

/** Exceptions that grant linking permission on top of a copyleft licence. */
const LINKING_EXCEPTIONS = /^(?:classpath-exception-2\.0|gcc-exception-(?:2\.0|3\.1)|llvm-exception|autoconf-exception-.*|bison-exception-2\.2|font-exception-2\.0|openjdk-assembly-exception-1\.0|universal-foss-exception-1\.0)$/i;

interface EvaluatedLicence {
  class: CodeLicenceClass;
  obligation: string;
  /** The leaf licence(s) the verdict rests on. */
  basis: string[];
  unknown: string[];
  notes: string[];
}

function normaliseLeaf(raw: string): string {
  return raw.replace(/^\(|\)$/g, '').replace(/\s+licen[cs]e$/i, '').trim();
}

function evaluateLeaf(id: string, exception?: string): EvaluatedLicence {
  const matched = LICENCE_RULES.find((r) => r.test.test(normaliseLeaf(id)));
  if (!matched) return { class: 'UNKNOWN_BLOCKS', obligation: 'Read the licence and decide.', basis: [id], unknown: [id], notes: [] };
  const notes: string[] = [];
  if (exception) {
    const copyleft = matched.rule.class === 'COPYLEFT_BLOCKS' || matched.rule.class === 'WEAK_COPYLEFT_BLOCKS';
    if (LINKING_EXCEPTIONS.test(exception)) {
      notes.push(copyleft
        ? `${id} WITH ${exception}: a recognised linking exception. It relaxes what linking obliges, but the ${id} component itself stays under its licence — reviewed as copyleft, not waved through.`
        : `${id} WITH ${exception}: the exception only adds permissions to an already permissive licence.`);
    } else {
      notes.push(`${id} WITH ${exception}: an exception this runtime does not recognise. Exceptions only add permissions, so ${id} is assessed on its own; the exception is not relied on.`);
    }
  }
  return { class: matched.rule.class, obligation: matched.rule.obligation, basis: [exception ? `${id} WITH ${exception}` : id], unknown: [], notes };
}

function evaluateSpdx(node: SpdxNode): EvaluatedLicence {
  if (node.kind === 'id') return evaluateLeaf(node.id, node.exception);
  const left = evaluateSpdx(node.left);
  const right = evaluateSpdx(node.right);
  if (node.kind === 'or') {
    // Choice: prefer a KNOWN option, then the least restrictive.
    const options = [left, right].sort((a, b) => RESTRICTIVENESS[a.class] - RESTRICTIVENESS[b.class]);
    const chosen = options[0];
    return { ...chosen, notes: [...chosen.notes, `Dual-licensed: using the ${chosen.basis.join(' + ')} option.`] };
  }
  // Conjunction: all obligations at once; the most restrictive class decides.
  const worst = RESTRICTIVENESS[left.class] >= RESTRICTIVENESS[right.class] ? left : right;
  return {
    class: worst.class,
    obligation: left.obligation === right.obligation ? left.obligation : `${left.obligation} AND ${right.obligation}`,
    basis: [...left.basis, ...right.basis],
    unknown: [...left.unknown, ...right.unknown],
    notes: [...left.notes, ...right.notes],
  };
}

export function classifyCodeLicence(dependency: CodeDependency): LicenceVerdict {
  const raw = String(dependency.licence ?? '').trim();
  if (isSpdxExpression(raw)) return classifySpdxExpression(dependency, raw);
  const normalised = normaliseLeaf(raw);

  const matched = LICENCE_RULES.find((r) => r.test.test(normalised));
  if (!matched) {
    return {
      dependency,
      class: 'UNKNOWN_BLOCKS',
      bundlable: false,
      obligation: 'Read the licence and decide.',
      // Not "rejected" — unread. The distinction matters because the operator may
      // well be entitled to use it, and saying so keeps the door open.
      problem: `"${raw || 'no licence stated'}" is not a licence this runtime recognises, so nobody here has read it. It may permit exactly what you want; it cannot be relied on at the moment money changes hands until somebody checks. Review it and add it to the rules, or remove the dependency.`,
    };
  }

  return applyBoundaryAndNotice(dependency, raw, matched.rule.class, matched.rule.obligation);
}

function classifySpdxExpression(dependency: CodeDependency, raw: string): LicenceVerdict {
  const parsed = parseSpdxExpression(raw);
  if (!parsed.ok) {
    return {
      dependency, class: 'UNKNOWN_BLOCKS', bundlable: false, obligation: 'Read the licence and decide.',
      problem: `"${raw}" looks like an SPDX licence expression but does not parse (${parsed.error}). A malformed expression is not read as its first word; fix the declared licence or review it by hand.`,
    };
  }
  const evaluated = evaluateSpdx(parsed.node);
  if (evaluated.class === 'UNKNOWN_BLOCKS') {
    return {
      dependency, class: 'UNKNOWN_BLOCKS', bundlable: false, obligation: 'Read the licence and decide.',
      problem: `"${raw}" requires ${evaluated.unknown.map((id) => `"${id}"`).join(', ')}, which this runtime does not recognise, so nobody here has read it. Review it and add it to the rules, or remove the dependency.`,
    };
  }
  const verdict = applyBoundaryAndNotice(dependency, raw, evaluated.class, evaluated.obligation);
  const notes = evaluated.notes.length ? ` ${evaluated.notes.join(' ')}` : '';
  return { ...verdict, obligation: `${verdict.obligation}${notes}` };
}

function applyBoundaryAndNotice(dependency: CodeDependency, raw: string, cls: CodeLicenceClass, obligation: string): LicenceVerdict {
  // THE BOUNDARY. Copyleft across a process boundary is fine — this runtime
  // already relies on that for ffmpeg and SearXNG.
  if ((cls === 'COPYLEFT_BLOCKS' || cls === 'WEAK_COPYLEFT_BLOCKS') && dependency.separateProcess) {
    return {
      dependency, class: cls, bundlable: true,
      obligation: `${obligation} Used across a process boundary here, which is the arrangement that keeps it out of your code — do not bundle or link it.`,
    };
  }
  if (cls === 'COPYLEFT_BLOCKS' || cls === 'WEAK_COPYLEFT_BLOCKS') {
    return { dependency, class: cls, bundlable: false, obligation, problem: obligation };
  }

  // Permissive still has to be dischargeable, and it cannot be without the text.
  if (cls !== 'PUBLIC_DOMAIN' && !String(dependency.licenceText ?? '').trim()) {
    return {
      dependency, class: cls, bundlable: false, obligation,
      problem: `${dependency.name} is ${raw}, which requires its notice to be reproduced in the distribution — but its licence text was never captured, so the notice cannot be produced. Fetch the LICENSE file from ${dependency.sourceUrl ?? 'the project'} and record it.`,
    };
  }

  return { dependency, class: cls, bundlable: true, obligation };
}

export interface CodeClearance {
  clear: boolean;
  verdicts: LicenceVerdict[];
  blockers: LicenceVerdict[];
  /** The document that must ship with the build. Empty when nothing is bundled. */
  noticeFile: string;
  reason: string;
}

/**
 * Clear a set of dependencies for bundling into something sold, and produce the
 * notice document that discharges the permissive obligations.
 */
export function clearCodeForSale(dependencies: CodeDependency[], productName = 'this product'): CodeClearance {
  const verdicts = dependencies.map(classifyCodeLicence);
  const blockers = verdicts.filter((v) => !v.bundlable);
  const bundled = verdicts.filter((v) => v.bundlable && !v.dependency.separateProcess);

  return {
    clear: blockers.length === 0,
    verdicts,
    blockers,
    noticeFile: blockers.length === 0 ? buildNoticeFile(bundled, productName) : '',
    reason: blockers.length === 0
      ? `All ${verdicts.length} dependencies may be bundled. ${bundled.filter((v) => v.class !== 'PUBLIC_DOMAIN').length} carry a notice obligation, discharged by the generated licence document.`
      : `${blockers.length} of ${verdicts.length} dependencies cannot ship inside a product you sell.`,
  };
}

/**
 * The third-party licence document. This is the artefact that turns "MIT
 * requires a notice" from an obligation into a solved problem — it ships beside
 * the binary and the obligation is discharged.
 */
export function buildNoticeFile(verdicts: LicenceVerdict[], productName: string): string {
  const withObligations = verdicts.filter((v) => v.class !== 'PUBLIC_DOMAIN');
  if (withObligations.length === 0) return '';

  const lines: string[] = [
    `THIRD-PARTY SOFTWARE NOTICES FOR ${productName.toUpperCase()}`,
    '',
    `${productName} incorporates the following third-party software. Each is`,
    'reproduced below under the terms of its own licence.',
    '',
    '='.repeat(74),
    '',
  ];
  for (const v of withObligations) {
    const d = v.dependency;
    lines.push(`${d.name}`);
    if (d.copyrightHolder) lines.push(`Copyright (c) ${d.copyrightHolder}`);
    lines.push(`Licence: ${d.licence}`);
    if (d.sourceUrl) lines.push(`Source: ${d.sourceUrl}`);
    lines.push('');
    lines.push(String(d.licenceText ?? '').trim());
    lines.push('');
    lines.push('-'.repeat(74));
    lines.push('');
  }
  return lines.join('\n');
}
