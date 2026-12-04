// Content guard for invented build content. A small local model will occasionally reach for a slur
// as a "gritty" nickname; the chunk is then sent back with feedback like any other validation
// problem, so the operator never sees it in their game.
const SLURS = [
  'raghead', 'towelhead', 'sand ?n[i1]gg', 'n[i1]gg(?:er|a|uh)', 'k[iy]ke', 'sp[i1]c', 'wetback', 'beaner', 'ch[i1]nk', 'gook',
  'jap', 'coon', 'darkie', 'porch ?monkey', 'jungle ?bunny', 'f[a4]g(?:got)?', 'dyke', 'tr[a4]nny', 'retard(?:ed)?', 'gypsy', 'gyp',
  'wop', 'dago', 'kraut', 'redskin', 'squaw', 'half-?breed', 'camel ?jockey', 'paki', 'zipperhead', 'slant ?eye',
];
const SLUR_RX = new RegExp(`\\b(?:${SLURS.join('|')})s?\\b`, 'gi');

/** Offensive terms found anywhere in a chunk's JSON; empty = clean. */
export function contentProblems(value: unknown): string[] {
  const text = JSON.stringify(value ?? '');
  const hits = [...new Set((text.match(SLUR_RX) ?? []).map((h) => h.toLowerCase()))];
  return hits.map((h) => `remove the slur "${h}" — use an original nickname or plain name instead`);
}
