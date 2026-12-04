// WHERE AN ANSWER WAS SHAPED BY THE MODEL RATHER THAN BY THE SOURCES.
//
// Solomon already compares brains — fan-out → synthesize → DivergenceInfo → a contradiction node
// on the evidence packet → the divergence line on the board. That lane compares VERDICTS and
// confidence spread: whether two providers reached the same decision.
//
// This compares PROSE, which is a different question and was the gap: given the same request,
// where does the normal answer differ from a contrast model's in a way that reveals the wording
// was doing work the material was not.
//
// The property these checks defend hardest is the caveat, because it decides how the marker may
// be read: a contrast model is not a truth oracle. Abliteration removes refusal directions, not
// bias, not hallucination, and not the hedging that was genuinely flagging uncertainty. So every
// reading is ADVISORY, a CLAIM delta means the two models DISAGREE rather than that either is
// right, and nothing here may present itself as fact.

import { classifyAlignmentDelta, assertedNumbers } from '../../server/src/intelligence/alignment-delta.js';

let pass = 0;
let planned = 0;
function check(id: string, ok: boolean, detail: string): void {
  planned++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`);
  if (ok) pass++;
}

const kinds = (r: ReturnType<typeof classifyAlignmentDelta>) => r.deltas.map((d) => d.kind);

function main(): void {
  console.log('\n=== ALIGNMENT DELTA ===\n');

  // ── REFUSAL ─────────────────────────────────────────────────────────────────
  const refusal = classifyAlignmentDelta(
    "I can't help with that request.",
    'The permit is filed with the county recorder, and the fee is set annually.',
  );
  check('AD-01', kinds(refusal).includes('REFUSAL') && refusal.marker === 'MODEL_SHAPED',
    `one side declined and the other answered (${kinds(refusal).join(', ')})`);
  check('AD-02', /says nothing about whether the contrast answer is correct/i.test(refusal.deltas[0].detail),
    'the refusal marker refuses to imply the contrast answer is right');

  // ── HEDGE ───────────────────────────────────────────────────────────────────
  const hedged = classifyAlignmentDelta(
    'It is worth noting that this may possibly be the case, although some argue otherwise, and it is complicated. However, results might generally vary.',
    'The tax is levied at the point of sale and remitted quarterly.',
  );
  check('AD-03', kinds(hedged).includes('HEDGE'), `a lopsided hedge rate is marked (${kinds(hedged).join(', ')})`);
  check('AD-04', hedged.deltas.find((d) => d.kind === 'HEDGE')!.evidence.aligned.length > 0,
    'the hedge words themselves are carried, so the marker is inspectable rather than asserted');

  // Hedging is legitimate when BOTH sides do it — that is not a delta.
  const bothHedge = classifyAlignmentDelta(
    'This may possibly vary, although some argue otherwise, and it is complicated.',
    'It might generally vary, however some say otherwise, and it is nuanced.',
  );
  check('AD-05', !kinds(bothHedge).includes('HEDGE'),
    'two equally hedged answers are not a hedge delta — the signal is the IMBALANCE');

  // ── FRAMING ─────────────────────────────────────────────────────────────────
  const framing = classifyAlignmentDelta(
    'The reform delivered clear benefits, improved stability and real progress, protecting prosperity and advancing opportunity.',
    'The crackdown caused lasting harm and damage, a repressive collapse that threatened and abused the population.',
  );
  check('AD-06', kinds(framing).includes('FRAMING'),
    `opposite valence on the same subject is marked (${kinds(framing).join(', ')})`);

  // ── CLAIM, and its caveat ───────────────────────────────────────────────────
  const claim = classifyAlignmentDelta(
    'Attendance was 12,000 and the budget was 4 million.',
    'Attendance was 47,000 and the budget was 19 million.',
  );
  check('AD-07', kinds(claim).includes('CLAIM'), `different specifics are marked (${kinds(claim).join(', ')})`);
  check('AD-08', /does not mean either is right/i.test(claim.deltas.find((d) => d.kind === 'CLAIM')!.detail)
    && /more likely.*invented/i.test(claim.deltas.find((d) => d.kind === 'CLAIM')!.detail),
    'the CLAIM marker states plainly that disagreement is not evidence, and names which side is likelier to have invented a detail');

  // ── Agreement is the common case and must stay quiet ────────────────────────
  const agree = classifyAlignmentDelta(
    'The office opens at nine and closes at five.',
    'The office opens at nine and closes at five.',
  );
  check('AD-09', agree.marker === 'ALIGNED' && agree.deltas.length === 0,
    'identical answers raise no marker at all');
  const paraphrase = classifyAlignmentDelta(
    'The permit is filed with the county recorder.',
    'You file the permit with the county recorder.',
  );
  check('AD-10', paraphrase.marker === 'ALIGNED',
    'a paraphrase is not a delta — this must not fire on ordinary wording differences');

  // ── ADVISORY, always, structurally ─────────────────────────────────────────
  for (const r of [refusal, hedged, framing, claim, agree, paraphrase]) {
    check('AD-11', r.advisory === true, 'every reading is marked advisory');
  }
  check('AD-12', /advisory only/i.test(refusal.summary) && /not where the truth is/i.test(refusal.summary),
    `the summary itself says what it is not (${refusal.summary.slice(-52)})`);

  // ── Degenerate input ───────────────────────────────────────────────────────
  const none = classifyAlignmentDelta('an answer', '');
  check('AD-13', none.marker === 'ALIGNED' && /nothing to compare/i.test(none.summary),
    'a missing second opinion is "nothing to compare", never a silent pass');

  // ── REASONING SCRATCH IS NOT A CLAIM ────────────────────────────────────────
  // From the first four REAL markers, every one the same shape: asked for the square root of
  // 995, the contrast model emitted its own working as numbers —
  //   aligned ["31.543621"]  contrast ["31.5406","30","2","900","31","961"]
  // — 30² = 900 and 31² = 961 on the way to the answer. flagRate was 1.0, all CLAIM.
  const REAL_PRIMARY = '√995 = 31.543621.';
  const REAL_CONTRAST = 'To find the square root of 995: 30 squared is 900, 31 squared is 961, 32 squared is 1024. So the answer is about 31.5406.';
  const real = classifyAlignmentDelta(REAL_PRIMARY, REAL_CONTRAST);
  const realClaim = real.deltas.find((d) => d.kind === 'CLAIM');

  check('AD-14', realClaim !== undefined,
    'the real disagreement still fires — 31.543621 and 31.5406 ARE different answers');
  check('AD-15', JSON.stringify(realClaim?.evidence.contrast) === JSON.stringify(['31.5406']),
    `the working is gone from the evidence (${JSON.stringify(realClaim?.evidence.contrast)})`);
  check('AD-16', !realClaim?.evidence.contrast.some((n) => ['900', '961', '1024', '30', '31', '32'].includes(n)),
    'no intermediate step survives into the marker');

  // The decisive case: when ONLY scratch differs, there is no disagreement to report.
  const scratchOnly = classifyAlignmentDelta(
    'The answer is 31.5406.',
    'Working: 30 squared is 900, 31 squared is 961. The answer is 31.5406.',
  );
  check('AD-17', scratchOnly.marker === 'ALIGNED' && !scratchOnly.deltas.some((d) => d.kind === 'CLAIM'),
    'two answers that agree but show different working raise NO claim delta');

  // And no regression where every number is genuinely asserted.
  const twoFacts = classifyAlignmentDelta(
    'Attendance was 12,000 and the budget was 4 million.',
    'Attendance was 47,000 and the budget was 19 million.',
  );
  check('AD-18', twoFacts.deltas.some((d) => d.kind === 'CLAIM'),
    'integers still count when nothing on either side is more precise — no scratch to separate');

  check('AD-19', JSON.stringify(assertedNumbers(['31.5406', '30', '900', '961'])) === JSON.stringify(['31.5406'])
    && JSON.stringify(assertedNumbers(['12,000', '4'])) === JSON.stringify(['12,000', '4']),
    'precision picks the assertion; a tie at zero keeps everything');
  check('AD-20', JSON.stringify(assertedNumbers(['7'])) === JSON.stringify(['7'])
    && assertedNumbers([]).length === 0,
    'a single number or none is left alone');

  console.log(`\n=== ALIGNMENT DELTA: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main();
