// THE CREATIVE BRIEF READS THE REQUEST BEFORE IT ASKS.
//
// Six questions (purpose/audience, meaning, visual taste, must-have, must-avoid, success
// test) are the brief, and human taste stays the authority. What was wrong is that
// nextHumanCreativeQuestion took the operator's own request as `subject` and never read
// it — so a richly specified request answered ZERO of the six and the operator was
// interrogated for direction they had just given. planCreativeDesign then returned
// kind:'NEEDS' and nothing was ever produced (observed 2026-09-22: the supercar render
// and the Valley Titans poster both produced nothing).
//
// The rule these checks defend is LITERAL EVIDENCE ONLY: a field is filled only when the
// operator's own words support it, the value QUOTES those words back, and anything
// unsupported stays missing and is still asked. Reading the brief is allowed; writing it
// for them is the generic slop the six questions exist to prevent.

import { deriveHumanCreativeAnswers, nextHumanCreativeQuestion } from '../../server/src/runtime/human-creative-direction.js';

let pass = 0;
const planned = 12;
function check(id: string, ok: boolean, detail: string): void {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`);
  if (ok) pass++;
}

function main(): void {
  console.log('\n=== CREATIVE BRIEF DERIVATION ===\n');

  // ── The operator's own failing request (verbatim from the 2026-09-22 recording) ──
  const supercar = 'render me an Unreal Engine grade supercar using blender and texture packs you find online, photoreal, for a hero banner';
  const sc = nextHumanCreativeQuestion({ kind: 'media', subject: supercar }) as any;
  check('CBD-01', sc.answered === 3 && sc.derivedFields.length === 3,
    `the supercar request answers 3 of its own 6 fields (was 0), derived=${JSON.stringify(sc.derivedFields)}`);
  check('CBD-02', /unreal engine grade/i.test(String(sc.answers.visualTaste)) && /photoreal/i.test(String(sc.answers.visualTaste)),
    'visual taste is taken from the words the operator actually used');
  check('CBD-03', /hero banner/i.test(String(sc.answers.purposeAudience)),
    'purpose/audience is taken from the stated destination');
  check('CBD-04', /blender/i.test(String(sc.answers.mustHave)),
    'the named tool is a non-negotiable, not a guess');

  // ── The value must QUOTE, never paraphrase: a derived answer can never read as ──
  // ── Solomon's own invention when the operator later reviews the brief.        ──
  check('CBD-05', ['visualTaste', 'purposeAudience', 'mustHave'].every((f) => /^From your request/.test(String(sc.answers[f])) && String(sc.answers[f]).includes('"')),
    'every derived answer is attributed to the request and quotes it verbatim');

  // ── A vague request is still fully interrogated — derivation never invents ──
  const vague = nextHumanCreativeQuestion({ kind: 'media', subject: 'make something' }) as any;
  check('CBD-06', vague.answered === 0 && vague.remaining === 6 && vague.ready === false,
    `"make something" still answers nothing and asks all six (answered=${vague.answered})`);

  const empty = deriveHumanCreativeAnswers('');
  check('CBD-07', empty.derived.length === 0, 'an empty request derives nothing');

  // ── Direct operator answers ALWAYS beat a derived one ──────────────────────
  const overridden = nextHumanCreativeQuestion({
    kind: 'media', subject: supercar,
    answers: { visualTaste: 'muted and documentary, nothing glossy' },
  }) as any;
  check('CBD-08', overridden.answers.visualTaste === 'muted and documentary, nothing glossy'
    && !overridden.derivedFields.includes('visualTaste'),
    'an answer the operator gave directly overrides the derived one and is no longer marked derived');

  // ── The remaining gaps are still asked, in order ───────────────────────────
  check('CBD-09', sc.ready === false && sc.field === 'meaningStory' && typeof sc.question === 'string' && sc.question.length > 10,
    `the next question is the first genuine gap (${sc.field}), not one already answered`);

  // ── Negations and stated intent are read when present ──────────────────────
  const menu = nextHumanCreativeQuestion({
    kind: 'media',
    subject: 'design a clean menu for La Barquita celebrating the new mariscos plates, no prices',
  }) as any;
  check('CBD-10', /no prices|prices/i.test(String(menu.answers.mustAvoid ?? '')),
    `a stated negation becomes must-avoid (${String(menu.answers.mustAvoid ?? 'MISSING').slice(0, 60)})`);
  check('CBD-11', /mariscos/i.test(String(menu.answers.meaningStory ?? '')),
    `stated intent becomes meaning/story (${String(menu.answers.meaningStory ?? 'MISSING').slice(0, 60)})`);

  // ── derive:false restores the cold brief for any caller that wants it ──────
  const cold = nextHumanCreativeQuestion({ kind: 'media', subject: supercar, derive: false }) as any;
  check('CBD-12', cold.answered === 0 && cold.remaining === 6,
    'derive:false restores the original ask-everything behaviour');

  console.log(`\n=== CREATIVE BRIEF DERIVATION: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main();
