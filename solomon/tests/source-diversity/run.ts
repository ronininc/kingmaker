#!/usr/bin/env tsx
/**
 * SOURCE DIVERSITY SUITE
 *
 * The evidence box must show INDEPENDENT VIEWPOINTS, not several pages from one site. The old read
 * selection was `readList.slice(0, maxPages)` — front-loaded with one strong domain, it read 3 pages of
 * the SAME owner and the box collapsed to one viewpoint. selectDiverseReadSet spreads the budget across
 * DISTINCT registrable domains first (best-ranked per domain), then backfills — the "no single source,
 * equal spread" goal.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/source-diversity/run.ts
 */
import { selectDiverseReadSet } from '../../server/src/intelligence/grounded-answer.js';

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];
const check = (t: string, c: boolean, d: string): void => { results.push({ test: t, pass: c, detail: d }); console.log(`  ${c ? 'PASS' : 'FAIL'} ${t}: ${d}`); };
const reg = (u: string): string => new URL(u).hostname.toLowerCase().split('.').slice(-2).join('.');
const distinct = (hits: { url: string }[]): number => new Set(hits.map((h) => reg(h.url))).size;

function main(): void {
  // Ranked hits, front-loaded with one owner (a.com), then two other owners, then more a.com.
  const hits = [
    { url: 'https://a.com/1' }, { url: 'https://a.com/2' }, { url: 'https://a.com/3' },
    { url: 'https://b.org/1' }, { url: 'https://c.net/1' }, { url: 'https://a.com/4' },
  ];

  const three = selectDiverseReadSet(hits, 3);
  check('3 read slots span 3 DISTINCT owners, not 3 pages from one site',
    distinct(three) === 3, JSON.stringify(three.map((h) => h.url)));
  check('the best-ranked page of each domain is chosen (a.com/1, not a.com/2)',
    three[0].url === 'https://a.com/1', three[0].url);

  const five = selectDiverseReadSet(hits, 5);
  check('backfill fills remaining slots after the domain spread (still all 3 owners represented)',
    five.length === 5 && distinct(five) === 3, `${five.length} picked, ${distinct(five)} owners`);

  // Degenerate: one owner only → still returns up to max (never invents diversity that is not there).
  const oneOwner = selectDiverseReadSet([{ url: 'https://x.com/1' }, { url: 'https://x.com/2' }], 5);
  check('one owner only → returns what exists, never fabricates a spread', oneOwner.length === 2, `${oneOwner.length}`);

  check('empty / max 0 are safe', selectDiverseReadSet([], 3).length === 0 && selectDiverseReadSet(hits, 0).length === 0, 'ok');

  const p = results.filter((r) => r.pass).length, f = results.length - p;
  console.log(`\n  source-diversity ${p}/${results.length} passed, ${f} failed`);
  process.exit(f > 0 ? 1 : 0);
}
main();
