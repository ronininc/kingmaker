// SUPERLATIVE QUESTIONS — "what is the tallest mountain in Arizona", "which is the longest river in Texas".
//
// Two things go wrong with them (sbench sb-muindxoa, live 2026-09-27):
//  - RETRIEVAL: encyclopedias state a landform's height as its HIGHEST POINT, not its "tallest mountain",
//    so the literal query returns "List of tallest mountains in the Solar System" and tallest-building
//    lists while the pages that name Humphreys Peak ("the highest point in Arizona") are never read.
//  - SCOPE: a superlative is only an answer inside the asked scope. "Sugarloaf Mountain, of Arizona is
//    the tallest peak in the … Hummingbird Springs Wilderness" names Arizona but is the tallest of a
//    DIFFERENT scope, and it shipped as the answer.
// Pure, no I/O: parsed once, used by the search (one extra restated query) and by answer affinity.

export interface SuperlativeAsk {
  superlative: string;   // as asked: "tallest"
  synonyms: string[];    // words a source states it with: tallest → tallest|highest
  kind: string;          // "mountain"
  kindWords: string[];   // mountain → mountain|peak|summit|point|...
  scope: string;         // "arizona"
}

const SUPERLATIVE_SYNONYMS: Record<string, string[]> = {
  tallest: ['tallest', 'highest'],
  highest: ['highest', 'tallest'],
  largest: ['largest', 'biggest'],
  biggest: ['biggest', 'largest'],
};
// A landform's "tallest/highest" is published as its highest point / peak / summit.
const LANDFORM_KINDS = new Set(['mountain', 'mountains', 'peak', 'peaks', 'summit', 'point', 'hill', 'hills', 'elevation']);
const LANDFORM_WORDS = ['mountain', 'peak', 'summit', 'point', 'hill', 'elevation', 'mount'];

export function parseSuperlativeAsk(question: string): SuperlativeAsk | null {
  const q = String(question ?? '').toLowerCase().replace(/[?!.]+\s*$/, '').trim();
  const m = q.match(/^(?:what|which)(?:'s|\s+(?:is|was|are|were))\s+the\s+(\w+est|most\s+\w+)\s+([a-z]+)\s+(?:in|of|on)\s+(?:the\s+)?([a-z][a-z .'-]{1,60})$/);
  if (!m) return null;
  const [, superlative, rawKind, rawScope] = m as unknown as [string, string, string, string];
  const scope = rawScope.replace(/\s+/g, ' ').trim();
  if (!scope) return null;
  const kind = rawKind.replace(/s$/, '');
  const landform = LANDFORM_KINDS.has(rawKind) || LANDFORM_KINDS.has(kind);
  return {
    superlative,
    synonyms: SUPERLATIVE_SYNONYMS[superlative] ?? [superlative],
    kind,
    kindWords: landform ? LANDFORM_WORDS : [kind],
    scope,
  };
}

/** The ONE extra search a height superlative about a landform earns: how sources actually state it. */
export function superlativeRestatedQuery(question: string): string | null {
  const ask = parseSuperlativeAsk(question);
  if (!ask || !ask.synonyms.includes('highest') || !ask.kindWords.includes('point')) return null;
  return `highest point in ${ask.scope}`;
}

const KIND_AS_MODIFIER = /^(?:range|ranges|chain|chains|pass|passes|park|town|city|resort|area|region|county|trail|road|highway|lake|railway|railroad|ski|home|view|state|states)$/;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * How well a sentence states THIS superlative. +5 in scope and of the asked kind; −3 when the same
 * superlative + kind is scoped somewhere else ("tallest peak in the … Wilderness", "tallest mountains
 * in the Solar System"); −1 for the right scope but a different kind ("tallest building in Arizona");
 * 0 when the sentence makes no such claim. "in the state / the state's" is a page's reference to its
 * own subject and counts as in scope — the page title then decides which state (titleFocus).
 */
export function superlativeAffinity(ask: SuperlativeAsk, sentence: string): number {
  const s = String(sentence ?? '').toLowerCase().replace(/\s+/g, ' ');
  const sup = ask.synonyms.map(escape).join('|');
  const claim = new RegExp(`\\b(?:${sup})\\b`, 'g');
  const scopeRe = new RegExp(`\\b${escape(ask.scope)}\\b`);
  const selfScope = /\b(?:in|of)\s+the\s+(?:state|country|nation|province|territory|region|city|county)\b|\bthe\s+(?:state|country|nation|province|city)['\u2019]s\b/;
  const scores: number[] = [];
  for (const m of s.matchAll(claim)) {
    const at = (m.index ?? 0) + m[0].length;
    const before = s.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0);
    // The noun the superlative modifies is within the next few words ("highest natural point",
    // "tallest planetary mountain"); scope is read from just after it.
    const next = [...s.slice(at, at + 48).matchAll(/[a-z'-]+/g)].slice(0, 4);
    const kindIdx = next.findIndex((w) => ask.kindWords.some((k) => w[0].startsWith(k)));
    const kindAt = kindIdx >= 0 ? next[kindIdx] : undefined;
    // "the highest mountain RANGE", "tallest mountain PASS": the kind word only modifies another noun.
    const kindHit = !!kindAt && !KIND_AS_MODIFIER.test(next[kindIdx + 1]?.[0] ?? '');
    const tailStart = kindAt ? at + (kindAt.index ?? 0) + kindAt[0].length : at + (next[0] ? (next[0].index ?? 0) + next[0][0].length : 0);
    const tail = s.slice(tailStart, tailStart + 70);
    const scopedTail = tail.match(/^\s*(?:\([^)]*\)\s*)?(?:,\s*)?(?:in|of|on|within)\s+(.{0,60})/);
    // The scope may qualify the claim anywhere in its own clause — "the longest river that is entirely
    // within Texas", "…with both its source and its mouth within Texas" — not only right after the noun.
    // …ending where a NEW statement starts: "the 50 highest county high points in the United States, 30 are
    // located in Colorado" is scoped to the United States.
    const clause = tail.split(/[;]|\s+(?:and|but|while|whereas)\s+(?:the|it)\s+|,\s+(?=\d|(?:which|where|while|whereas)\b)/)[0]!;
    // Before the superlative only a POSSESSIVE names its scope ("Arizona's highest", "the state's highest");
    // "Sugarloaf Mountain, of Arizona is the tallest peak IN the … Wilderness" is scoped by what follows.
    const possessive = new RegExp(`(?:\\b${escape(ask.scope)}|\\bthe\\s+(?:state|country|nation|province|city))['\u2019]s\\s+(?:[a-z]+\\s+)?$`).test(before);
    // A sub-region of the scope is a different, smaller scope: Longs Peak is "the highest peak in … northern
    // Colorado"; Colorado's is Mount Elbert.
    // Likewise "‹place›, ‹scope›" (La Plata County, Colorado; Flagstaff, Arizona) names a place INSIDE it.
    const subRegion = new RegExp(`\\b(?:north|south|east|west|central|upper|lower|greater)(?:ern)?\\s+${escape(ask.scope)}\\b|[a-z],\\s+${escape(ask.scope)}\\b`).test(clause);
    const inScope = subRegion ? false : scopedTail
      ? scopeRe.test(clause) || selfScope.test(clause)
      : scopeRe.test(clause) || selfScope.test(clause) || possessive || (/^\s*(?:point\s+)?is\b/.test(tail) && selfScope.test(s));
    const elsewhere = !!scopedTail && !inScope;
    if (kindHit && inScope) scores.push(5);
    else if (kindHit && elsewhere) scores.push(-3);
    else if (!kindHit && inScope) scores.push(-1);
  }
  // One in-scope statement answers, whatever else the sentence compares it with; otherwise the
  // strongest mis-scoped claim decides.
  if (scores.length === 0) return 0;
  return Math.max(...scores) > 0 ? Math.max(...scores) : Math.min(...scores);
}
