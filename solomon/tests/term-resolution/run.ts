#!/usr/bin/env tsx
// WORKING OUT WHAT SOMEONE MEANT BY READING SOURCES AGAINST EACH OTHER.
//
// The claim is that three layers in tandem beat any one of them: dictionary for
// the literal sense, encyclopedia for the referent, slang for the register. The
// tests that matter are the ones where the layers DISAGREE, because that is where
// a single source gives the wrong answer confidently.
//
// The polarity cases are the operationally dangerous ones. Reading "that supplier
// is sick" as an illness report does not produce a slightly-off answer — it
// produces the opposite one.

import assert from 'node:assert/strict';
import {
  resolveTerm, termsWorthResolving, layerForDocument, extractGloss,
  type Sense,
} from '../../server/src/intelligence/term-resolution.js';

const dict = (term: string, gloss: string): Sense => ({ layer: 'DICTIONARY', term, gloss, source: 'Wiktionary' });
const slang = (term: string, gloss: string): Sense => ({ layer: 'SLANG', term, gloss, source: 'Wiktionary (slang sense)' });
const encyc = (term: string, gloss: string): Sense => ({ layer: 'ENCYCLOPEDIA', term, gloss, source: 'Wikipedia' });

async function main(): Promise<void> {
  let passed = 0;

  // TR-01: THE CASE THAT MOTIVATES THE WHOLE MODULE. Same word, opposite senses,
  // and the surrounding phrasing is the only thing that separates them.
  const party = resolveTerm({
    term: 'sick', context: 'that party was sick',
    senses: [dict('sick', 'affected by illness'), slang('sick', 'excellent, impressive')],
  });
  assert.equal(party.chosen!.layer, 'SLANG', party.reasoning);
  assert.equal(party.polarityConflict, true);
  console.log('PASS TR-01 "that party was sick" reads as praise, and the conflict is flagged');
  passed += 1;

  // TR-02: The same word, plainly literal. No evaluative frame, no informal
  // register — the dictionary wins.
  const chef = resolveTerm({
    term: 'sick', context: 'the chef called in sick this morning and we are short',
    senses: [dict('sick', 'affected by illness'), slang('sick', 'excellent, impressive')],
  });
  assert.equal(chef.chosen!.layer, 'DICTIONARY', chef.reasoning);
  console.log('PASS TR-02 "the chef called in sick" reads literally');
  passed += 1;

  // TR-03: A POLARITY CONFLICT IS ANNOUNCED, not resolved silently. Being wrong
  // here inverts the sentence, so Solomon says so and invites the correction.
  assert.match(chef.reasoning, /opposites/i);
  assert.match(chef.reasoning, /tell me if I have taken it the wrong way/i);
  console.log('PASS TR-03 an inverting term tells the operator it might have read it backwards');
  passed += 1;

  // TR-04: A non-inverting slang term does NOT raise the flag — a warning on half
  // the language stops meaning anything.
  const rizz = resolveTerm({
    term: 'rizz', context: 'that guy has serious rizz ngl',
    senses: [slang('rizz', 'charisma, especially romantic charm')],
  });
  assert.equal(rizz.polarityConflict, false);
  assert.equal(rizz.chosen!.layer, 'SLANG');
  console.log('PASS TR-04 ordinary slang resolves without a polarity warning');
  passed += 1;

  // TR-05: THE ENCYCLOPEDIA LAYER EARNS ITS PLACE. A referent is not a definition,
  // and a dictionary alone would give the wrong reading entirely.
  const referent = resolveTerm({
    term: 'Oppenheimer', context: 'we watched Oppenheimer last night', capitalised: true,
    senses: [encyc('Oppenheimer', 'American theoretical physicist; also a 2023 film')],
  });
  assert.equal(referent.chosen!.layer, 'ENCYCLOPEDIA');
  assert.match(referent.reasoning, /name rather than a word/i);
  console.log('PASS TR-05 a capitalised referent resolves from the encyclopedia');
  passed += 1;

  // TR-06: Referential phrasing works without capitalisation — speech-to-text
  // does not reliably capitalise, so the reading cannot depend on it.
  const lowercase = resolveTerm({
    term: 'oppenheimer', context: 'we watched oppenheimer last night',
    senses: [encyc('oppenheimer', 'American theoretical physicist; also a 2023 film')],
  });
  assert.equal(lowercase.chosen!.layer, 'ENCYCLOPEDIA');
  console.log('PASS TR-06 a referent resolves from phrasing alone, without capitalisation');
  passed += 1;

  // TR-07: INFORMAL REGISTER carries the reading when the immediate frame does not.
  const mid = resolveTerm({
    term: 'mid', context: 'ngl the new place is kinda mid bro',
    senses: [dict('mid', 'middle; central'), slang('mid', 'mediocre, unimpressive')],
  });
  assert.equal(mid.chosen!.layer, 'SLANG', mid.reasoning);
  console.log('PASS TR-07 an informal register selects the slang sense');
  passed += 1;

  // TR-08: The same word in a formal sentence stays literal.
  const midFormal = resolveTerm({
    term: 'mid', context: 'the mid section of the report covers supplier terms',
    senses: [dict('mid', 'middle; central'), slang('mid', 'mediocre, unimpressive')],
  });
  assert.equal(midFormal.chosen!.layer, 'DICTIONARY', midFormal.reasoning);
  console.log('PASS TR-08 the same word in a formal sentence stays literal');
  passed += 1;

  // TR-09: THE CHOICE IS INSPECTABLE. Every reading not taken is kept, so the
  // operator can see what Solomon rejected rather than only what it picked.
  assert.equal(party.alternatives.length, 1);
  assert.equal(party.alternatives[0]!.layer, 'DICTIONARY');
  assert.ok(party.chosen!.source, 'the chosen sense names its source');
  console.log('PASS TR-09 rejected readings are kept and the chosen one names its source');
  passed += 1;

  // TR-10: NOTHING RESOLVED IS NOT A GUESS. It returns unresolved with the lookup
  // already formed, so a term coined after the download still lands.
  const unknown = resolveTerm({ term: 'skibidi', context: 'that was so skibidi', senses: [] });
  assert.equal(unknown.unresolved, true);
  assert.equal(unknown.chosen, null);
  assert.match(unknown.lookupQuery!, /skibidi/);
  console.log(`PASS TR-10 an unknown term stays unresolved with a lookup ready: "${unknown.lookupQuery}"`);
  passed += 1;

  // TR-11: A term present ONLY in the slang layer resolves from it, formal frame
  // or not — there is nothing else to take.
  const onlySlang = resolveTerm({
    term: 'cooked', context: 'the quarterly numbers are cooked',
    senses: [slang('cooked', 'ruined, finished, in serious trouble')],
  });
  assert.equal(onlySlang.chosen!.layer, 'SLANG');
  assert.equal(onlySlang.polarityConflict, false, 'no dictionary sense means no conflict to flag');
  console.log('PASS TR-11 a slang-only term resolves without inventing a conflict');
  passed += 1;

  // ── WHAT IS WORTH RESOLVING AT ALL ─────────────────────────────────────────

  // TR-12: Resolution is CONSERVATIVE. Every sentence becoming a research task
  // would blow the latency budget on a spoken turn.
  const known = (w: string) => ['the', 'party', 'was', 'that', 'is', 'new', 'place', 'and', 'we', 'are'].includes(w);
  const worth = termsWorthResolving('that party was sick', known);
  assert.deepEqual(worth, ['sick']);
  console.log('PASS TR-12 only the unknown term is put up for resolution');
  passed += 1;

  // TR-13: An informal sentence surfaces its unknown words; a formal one is
  // stricter about it.
  const informalTerms = termsWorthResolving('ngl that place is mid bro', known);
  assert.ok(informalTerms.includes('mid'), JSON.stringify(informalTerms));
  console.log('PASS TR-13 an informal sentence surfaces its slang candidates');
  passed += 1;

  // ── LAYER ASSIGNMENT ───────────────────────────────────────────────────────

  // TR-14: A DOCUMENT'S LAYER IS DECIDED BY WHAT IT IS, not by what it says. An
  // encyclopedia article ABOUT slang is not a slang dictionary, and confusing the
  // two produces a confident wrong reading.
  // The REAL dump filenames, which is the point — "enwiki-latest-pages-articles"
  // contains no "wikipedia", and matching the pretty name would leave the
  // encyclopedia layer silently empty.
  assert.equal(layerForDocument('enwiktionary-latest-pages-articles.xml.bz2', 'BOOTSTRAP'), 'DICTIONARY');
  assert.equal(layerForDocument('enwiki-latest-pages-articles.xml.bz2', 'BOOTSTRAP'), 'ENCYCLOPEDIA');
  assert.equal(layerForDocument('simplewiki-latest-pages-articles.xml.bz2', 'BOOTSTRAP'), 'ENCYCLOPEDIA');
  assert.equal(layerForDocument('slang-glossary', 'UPLOAD'), 'SLANG');
  assert.equal(layerForDocument('quarterly-figures.xlsx', 'UPLOAD'), null, 'an ordinary upload is not a reference layer');
  console.log('PASS TR-14 layers are assigned by what a document IS, not what it mentions');
  passed += 1;

  // TR-15: A GLOSS MUST BE AN ENTRY, NOT A MENTION. The word appearing inside
  // another entry's prose is not a definition, and taking it as one would
  // attribute a meaning the source never gave.
  const entry = extractGloss('== sick ==\nsick: affected by illness or unwell in some way\n\n== other ==\nsomething else entirely here', 'sick');
  assert.ok(entry, 'a real entry is found');
  assert.match(entry!, /affected by illness/);

  const mention = extractGloss('The word cromulent appears in prose here but has no entry of its own anywhere.', 'cromulent');
  assert.equal(mention, null, 'a mention in prose is NOT accepted as a definition');
  console.log('PASS TR-15 a gloss comes from an entry, never from a passing mention');
  passed += 1;

  console.log(`\nterm-resolution ${passed}/15`);
  if (passed !== 15) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((error) => { console.error(error); process.exit(1); });
