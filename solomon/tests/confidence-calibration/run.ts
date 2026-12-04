#!/usr/bin/env tsx
/**
 * CONFIDENCE CALIBRATION SUITE
 *
 * The confidence Solomon SPEAKS must be calibrated to EVIDENCE — not a flat floor, not the model's
 * self-rating. Before this, buildConfidenceReport floored any grounded answer with ONE corroborating
 * source to 85% HIGH: a live turn spoke "85% confident" over a single Newsweek homepage while its own
 * truth-state was 0.35. It now scales with the COUNT and DEPTH of independent corroborating sources with
 * diminishing returns — one source is MODERATE, HIGH is earned by corroboration, a snippet-only read
 * counts ~0.4 of a page read, and the model's self-rating is ignored.
 *
 * Every call below passes a self-rated 99% to prove it can never inflate the evidence-based number.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/confidence-calibration/run.ts
 */
import { buildConfidenceReport } from '../../server/src/intelligence/answer-evidence.js';

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];
const check = (t: string, c: boolean, d: string): void => { results.push({ test: t, pass: c, detail: d }); console.log(`  ${c ? 'PASS' : 'FAIL'} ${t}: ${d}`); };

const ev = (sufficiency: string, nProven: number, snippetOnly = false) => ({
  sources: Array.from({ length: nProven }, (_v, i) => ({ state: i % 2 ? 'ONLINE_PROVEN' : 'LOCAL_PROVEN' })),
  sufficiency,
  snippetOnly,
} as unknown as Parameters<typeof buildConfidenceReport>[1]);
// one grounded, page-read source carrying a specific authority rank (0=social .. 5=OFFICIAL).
const evA = (rank: number) => ({
  sources: [{ state: 'ONLINE_PROVEN', authority: { class: 'x', domain: null, rank } }],
  sufficiency: 'grounded', snippetOnly: false,
} as unknown as Parameters<typeof buildConfidenceReport>[1]);
// grounded sources with explicit owners + types, for the bias/diversity BASIS.
const evD = (defs: Array<{ url: string; klass: string }>) => ({
  sources: defs.map((d) => ({ state: 'ONLINE_PROVEN', url: d.url, authority: { class: d.klass, domain: null, rank: 3 } })),
  sufficiency: 'grounded', snippetOnly: false,
} as unknown as Parameters<typeof buildConfidenceReport>[1]);
// self-rated 99% throughout — evidence must govern regardless.
const rep = (sufficiency: string, n: number, snip = false) => buildConfidenceReport(99, ev(sufficiency, n, snip), 'what is the news of the week');

function main(): void {
  console.log('\n============================================================');
  console.log('  CONFIDENCE CALIBRATION SUITE');
  console.log('============================================================\n');

  const g0 = rep('grounded', 0), g1 = rep('grounded', 1), g2 = rep('grounded', 2), g3 = rep('grounded', 3);

  check('one grounded source is MODERATE, never HIGH (was floored to 85%)',
    g1.band === 'MODERATE' && g1.percent < 70, `1 source -> ${g1.percent}% ${g1.band}`);
  check('HIGH is EARNED by corroboration across several sources',
    g3.band === 'HIGH' && g3.percent >= 70, `3 sources -> ${g3.percent}% ${g3.band}`);
  check('confidence rises monotonically with corroboration',
    g0.percent < g1.percent && g1.percent < g2.percent && g2.percent < g3.percent,
    `${g0.percent} < ${g1.percent} < ${g2.percent} < ${g3.percent}`);

  const snip = rep('grounded', 1, true);
  check('a snippet-only read counts less than a page-read source',
    snip.percent < g1.percent && snip.band !== 'HIGH', `snippet x1 -> ${snip.percent}% ${snip.band}`);

  const ung = rep('ungrounded', 0);
  // Operator rule on the Machine UI branch (answer-evidence.ts): NO PROVEN SOURCE = 0% (was a 20% floor), followed by a diagnosis + fix.
  check('an ungrounded answer is LOW and flagged a guess',
    ung.band === 'LOW' && ung.isGuess === true && ung.percent === 0, `${ung.percent}% ${ung.band} guess=${ung.isGuess}`);

  const par = rep('partial', 5);
  check('partial support never reaches HIGH, however many sources',
    par.band !== 'HIGH', `partial x5 -> ${par.percent}% ${par.band}`);

  const hi = buildConfidenceReport(99, ev('grounded', 1), 'q');
  const lo = buildConfidenceReport(0, ev('grounded', 1), 'q');
  check('the model self-rating cannot inflate confidence (evidence governs)',
    hi.percent === lo.percent, `self-rated 99 -> ${hi.percent}%, self-rated 0 -> ${lo.percent}%`);

  // AUTHORITY-WEIGHTED: a field-authoritative source corroborates harder than a homepage or a forum.
  const official1 = buildConfidenceReport(99, evA(5), 'q'); // OFFICIAL — SEC filing / .gov record
  const pub1 = buildConfidenceReport(99, evA(3), 'q');      // ordinary editorial / news publication
  const forum1 = buildConfidenceReport(99, evA(1), 'q');    // user forum
  check('one OFFICIAL (authoritative) source corroborates harder — reaches HIGH',
    official1.band === 'HIGH' && official1.percent >= 70, `official x1 -> ${official1.percent}% ${official1.band}`);
  check('authority orders single-source confidence: official > publication > forum',
    official1.percent > pub1.percent && pub1.percent > forum1.percent, `${official1.percent} > ${pub1.percent} > ${forum1.percent}`);

  // BIAS/DIVERSITY BASIS — the confidence explains WHY, in terms of independent viewpoint spread.
  const diverse = buildConfidenceReport(99, evD([{ url: 'https://sec.gov/a', klass: 'OFFICIAL' }, { url: 'https://reuters.com/b', klass: 'PUBLICATION' }, { url: 'https://apnews.com/c', klass: 'PUBLICATION' }]), 'q');
  check('domain diversity is not misrepresented as proven agreement or low bias',
    /source domains across/.test(diverse.basis ?? '') && /does not establish agreement/.test(diverse.basis ?? ''), diverse.basis ?? '(none)');
  check('many headlines cannot inflate shallow evidence into HIGH confidence',
    rep('grounded', 20, true).band !== 'HIGH' && rep('grounded', 20, true).percent <= 60, 'headline ceiling');
  const concentrated = buildConfidenceReport(99, evD([{ url: 'https://x.com/1', klass: 'PUBLICATION' }, { url: 'https://x.com/2', klass: 'PUBLICATION' }, { url: 'https://x.com/3', klass: 'PUBLICATION' }]), 'q');
  check('basis FLAGS concentration when several sources share one owner (one viewpoint)',
    /one owner|one viewpoint/.test(concentrated.basis ?? ''), concentrated.basis ?? '(none)');
  const single = buildConfidenceReport(99, evD([{ url: 'https://one.com/a', klass: 'PUBLICATION' }]), 'q');
  check('basis says a single source is not independently corroborated',
    /single source/.test(single.basis ?? ''), single.basis ?? '(none)');

  const p = results.filter((r) => r.pass).length, f = results.length - p;
  console.log(`\n------------------------------------------------------------`);
  console.log(`  confidence-calibration ${p}/${results.length} passed, ${f} failed`);
  console.log(`------------------------------------------------------------\n`);
  process.exit(f > 0 ? 1 : 0);
}
main();
