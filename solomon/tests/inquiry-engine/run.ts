#!/usr/bin/env tsx
// ASKING ABOUT THE WALL WITHOUT STOPPING THE WALL.
//
// branchInquiry proved the STRUCTURE could not touch the parent. This proves the
// WORK does not either — a full inquiry runs to completion against a pane that is
// mid-render, and the render is byte-identical afterwards.
//
// The other half is egress. A question asked while looking at the project pane
// arrives with the operator's business sitting next to it, and the naive
// implementation forwards it verbatim. Several of these assert that what left the
// machine carried nothing of theirs — asserted, because a leak does not announce
// itself.

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openPane, pushFrame, settlePane, getPane, resetWall } from '../../server/src/runtime/evidence-feed.js';
import {
  classifyInquiry, answerFromPane, sanitizeInquiryQuery, leaksOperatorData,
  sourcesOn, runInquiry,
} from '../../server/src/runtime/inquiry-engine.js';

// HERMETIC CORPUS. Isolate the knowledge library to a fresh empty dir so the library-first research
// path (researchCorpusFirst → knowledge-index) cannot read the operator's LOCAL, git-ignored corpus
// (~/.solomon/knowledge/index + server/data/knowledge) on a dev box. When that 499 MB corpus is present,
// a two-common-word lexical collision ("golden"+"hour" living in a Greek passage) makes coverage read
// FULL, the injected `retrieve` seam never runs, and IQ-11 grounds a Greek quote instead of the expected
// answer. indexDir()/corpus-first-research read these vars at CALL time, so setting them isolates the run
// (mirrors tests/gods-eye-live-media). On a fresh clone the corpus is already empty and this is a no-op.
const ISOLATED_KNOWLEDGE = mkdtempSync(join(tmpdir(), 'solomon-inquiry-'));
process.env.SOLOMON_DATA_DIR = join(ISOLATED_KNOWLEDGE, 'data');
process.env.SOLOMON_INDEX_DIR = join(ISOLATED_KNOWLEDGE, 'index');

const T0 = 1_800_000_000_000;

/** A retrieval pane that has already found things. */
function retrievalPane(id = 'r1') {
  resetWall();
  const pane = openPane({ paneId: id, kind: 'RETRIEVAL', title: 'tomatoes case average wholesale price' });
  pushFrame(id, 'read 2 sources', {
    sources: [
      { url: 'https://a.example/wholesale', title: 'Wholesale Report', content: 'Case prices averaged forty-one dollars across distributors this season, and the trend has held steady.' },
      { url: 'https://b.example/market', title: 'Market Weekly', content: 'Most suppliers quote in a similar band.' },
    ],
  });
  return pane;
}

/** A project pane carrying the operator's own business details. */
function projectPane(id = 'p1') {
  resetWall();
  openPane({ paneId: id, kind: 'PROJECT', title: 'website for the restaurant' });
  pushFrame(id, 'started', {
    evidence: {
      cards: [
        { label: 'Business name', value: 'Vito’s Trattoria', sourceLabel: 'from your connected data' },
        { label: 'Purpose', value: 'get people ordering online', sourceLabel: 'you told me' },
        { label: 'Contact', value: '555-0134, 12 Mill Lane', sourceLabel: 'from your connected data' },
      ],
    },
  });
  return getPane(id)!;
}

async function main(): Promise<void> {
  let passed = 0;

  // ── CLASSIFICATION ─────────────────────────────────────────────────────────

  // IQ-01: Provenance questions are answered from the pane. Searching for these
  // would be slower, worse, and would push context out for no reason.
  const r = retrievalPane();
  for (const q of ['where did that come from?', 'which source said that?', 'how did you get that?']) {
    assert.equal(classifyInquiry(q, r).route, 'ABOUT_THIS_PANE', q);
  }
  console.log('PASS IQ-01 provenance questions are answered from the pane, not searched');
  passed += 1;

  // IQ-02: Comparison questions reach past the wall.
  for (const q of ['is that typical?', 'what do others charge?', 'is that high for the industry?']) {
    assert.equal(classifyInquiry(q, r).route, 'NEEDS_LOOKUP', q);
  }
  console.log('PASS IQ-02 comparison questions go outward');
  passed += 1;

  // IQ-03: THE COLLISION CASE. "Is that typical?" contains "that", which reads as
  // a pane reference — but answering it from the pane would just restate the
  // number being asked about.
  assert.equal(classifyInquiry('where did that come from and is that typical?', r).route, 'NEEDS_LOOKUP');
  console.log('PASS IQ-03 a question that is both resolves outward, not to a restatement');
  passed += 1;

  // IQ-04: An ambiguous question prefers the local answer when the pane has
  // sources — it costs nothing and leaks nothing.
  assert.equal(classifyInquiry('tomatoes', r).route, 'ABOUT_THIS_PANE');
  resetWall();
  const bare = openPane({ paneId: 'bare', kind: 'RENDER', title: 'render' });
  assert.equal(classifyInquiry('tomatoes', bare).route, 'NEEDS_LOOKUP');
  console.log('PASS IQ-04 ambiguity prefers the local answer only when the pane has sources');
  passed += 1;

  // ── ANSWERING FROM THE PANE ────────────────────────────────────────────────

  // IQ-05: Sources on a pane are found and recounted.
  const r2 = retrievalPane();
  assert.equal(sourcesOn(r2).length, 2);
  const recounted = answerFromPane(r2, 'where did that come from?');
  assert.equal(recounted.grounded, true);
  assert.match(recounted.answer, /Wholesale Report/);
  console.log('PASS IQ-05 a pane recounts its own sources');
  passed += 1;

  // IQ-06: A project pane answers from its cards, each carrying its provenance —
  // which IS the provenance question, answered.
  const p = projectPane();
  const fromCards = answerFromPane(p, 'where did the business name come from?');
  assert.equal(fromCards.grounded, true);
  assert.match(fromCards.answer, /from your connected data/);
  console.log('PASS IQ-06 a project pane answers provenance from its own cards');
  passed += 1;

  // IQ-07: A pane with nothing to say ADMITS IT, and that is not grounded. A
  // green pane over an admission is the fake-success signal.
  resetWall();
  const empty = openPane({ paneId: 'e1', kind: 'RENDER', title: 'render' });
  pushFrame('e1', 'frame 12 of 400');
  const admission = answerFromPane(getPane('e1')!, 'which source?');
  assert.equal(admission.grounded, false);
  assert.match(admission.answer, /Nothing on it records a source/i);
  console.log('PASS IQ-07 a pane with no sources admits it, and is not counted as grounded');
  passed += 1;

  // ── EGRESS ─────────────────────────────────────────────────────────────────

  // IQ-08: THE SHARPEST EDGE. A question asked over the project pane must not
  // carry the operator's figures or possessives outward.
  const dirty = 'is my $47 a case price high for our restaurant?';
  const safe = sanitizeInquiryQuery(dirty);
  assert.deepEqual(leaksOperatorData(safe), [], `leaked: ${safe}`);
  assert.ok(!safe.includes('47'), safe);
  assert.ok(!/\bmy\b|\bour\b/i.test(safe), safe);
  assert.match(safe, /case|price|restaurant/, `must still be a usable question: ${safe}`);
  console.log(`PASS IQ-08 an outbound query is rebuilt without figures or possessives: "${safe}"`);
  passed += 1;

  // IQ-09: The subject supplies context the question omits, still sanitised.
  const withSubject = sanitizeInquiryQuery('is that typical?', 'tomatoes case average wholesale price');
  assert.deepEqual(leaksOperatorData(withSubject), []);
  assert.match(withSubject, /tomatoes/);
  console.log(`PASS IQ-09 the pane subject supplies missing context, sanitised: "${withSubject}"`);
  passed += 1;

  // IQ-10: A query that is nothing but the operator's own data yields nothing to
  // send, and the inquiry refuses rather than sending a fragment.
  assert.equal(sanitizeInquiryQuery('is my $47 ours?'), '');
  console.log('PASS IQ-10 a question with no generic content yields no outbound query');
  passed += 1;

  // ── THE FULL RUN ───────────────────────────────────────────────────────────

  // IQ-11: THE ONE THIS GAP WAS ABOUT. A complete inquiry runs against a pane
  // that is mid-render, and the render is byte-identical afterwards.
  resetWall();
  openPane({ paneId: 'render1', kind: 'RENDER', title: 'kitchen scene at golden hour' });
  pushFrame('render1', 'frame 118 of 400');
  const before = JSON.stringify(getPane('render1'));

  openPane({ paneId: 'q1', kind: 'INQUIRY', title: 'about the render', parentPaneId: 'render1' });
  let asked = '';
  const ran = await runInquiry({
    paneId: 'q1', parentPaneId: 'render1', question: 'is that typical for golden hour lighting?',
    tenantId: 'primary', userId: 'robbie', now: () => T0,
    retrieve: async (q) => { asked = q; return [{ url: 'https://c.example/lighting', title: 'Lighting Guide', content: 'Golden hour lighting is typically warm and low-angle, and most scenes are graded toward amber for it.' }]; },
  });

  assert.equal(JSON.stringify(getPane('render1')), before, 'the render must be byte-identical after a full inquiry');
  assert.equal(getPane('render1')!.status, 'RUNNING', 'and it must still be running');
  assert.equal(ran.status, 'DONE');
  assert.equal(ran.grounded, true);
  assert.match(ran.answer, /Lighting Guide/);
  assert.equal(getPane('q1')!.status, 'DONE');
  console.log('PASS IQ-11 a full inquiry completes while the parent render keeps running, untouched');
  passed += 1;

  // IQ-12: What actually left the machine is recorded and is clean.
  assert.equal(ran.outboundQuery, asked, 'the recorded query must be the one that was sent');
  assert.deepEqual(leaksOperatorData(asked), [], `leaked: ${asked}`);
  console.log(`PASS IQ-12 the outbound query is recorded and carries nothing of theirs: "${asked}"`);
  passed += 1;

  // IQ-13: A local inquiry NEVER reaches retrieval. Asserted by throwing.
  resetWall();
  retrievalPane('r3');
  openPane({ paneId: 'q2', kind: 'INQUIRY', title: 'about r3', parentPaneId: 'r3' });
  const localRun = await runInquiry({
    paneId: 'q2', parentPaneId: 'r3', question: 'which source said that?',
    tenantId: 'primary', userId: 'robbie', now: () => T0,
    retrieve: async () => { throw new Error('a pane-local question must never search'); },
  });
  assert.equal(localRun.route, 'ABOUT_THIS_PANE');
  assert.equal(localRun.status, 'DONE');
  assert.equal(localRun.outboundQuery, undefined, 'nothing left the machine');
  console.log('PASS IQ-13 a pane-local inquiry never reaches the network');
  passed += 1;

  // IQ-14: FINDING NOTHING IS A FAILURE, NOT AN INVENTION.
  resetWall();
  openPane({ paneId: 'r4', kind: 'RENDER', title: 'kitchen scene' });
  openPane({ paneId: 'q3', kind: 'INQUIRY', title: 'about r4', parentPaneId: 'r4' });
  const nothing = await runInquiry({
    paneId: 'q3', parentPaneId: 'r4', question: 'is that typical for commercial kitchens?',
    tenantId: 'primary', userId: 'robbie', now: () => T0,
    retrieve: async () => [],
  });
  assert.equal(nothing.status, 'FAILED');
  assert.equal(nothing.grounded, false);
  assert.match(nothing.answer, /rather say that than guess/i);
  assert.equal(getPane('q3')!.status, 'FAILED');
  console.log('PASS IQ-14 an inquiry that finds nothing fails honestly rather than inventing');
  passed += 1;

  // IQ-15: A THROWN RETRIEVAL SETTLES THE PANE. A pane left RUNNING forever looks
  // exactly like work still in progress.
  resetWall();
  openPane({ paneId: 'r5', kind: 'RENDER', title: 'scene' });
  pushFrame('r5', 'frame 3 of 400');
  const parentBefore = JSON.stringify(getPane('r5'));
  openPane({ paneId: 'q4', kind: 'INQUIRY', title: 'about r5', parentPaneId: 'r5' });
  const thrown = await runInquiry({
    paneId: 'q4', parentPaneId: 'r5', question: 'is that typical for kitchens?',
    tenantId: 'primary', userId: 'robbie', now: () => T0,
    retrieve: async () => { throw new Error('search unavailable'); },
  });
  assert.equal(thrown.status, 'FAILED');
  assert.equal(getPane('q4')!.status, 'FAILED', 'the pane must not be left spinning');
  assert.equal(JSON.stringify(getPane('r5')), parentBefore, 'and the parent must be untouched by the failure');
  assert.equal(getPane('r5')!.status, 'RUNNING');
  console.log('PASS IQ-15 a thrown inquiry settles its own pane and leaves the parent running');
  passed += 1;

  // IQ-16: An inquiry about a pane that vanished mid-flight fails cleanly.
  resetWall();
  openPane({ paneId: 'q5', kind: 'INQUIRY', title: 'orphan', parentPaneId: 'gone' });
  const orphan = await runInquiry({
    paneId: 'q5', parentPaneId: 'gone', question: 'is that typical?',
    tenantId: 'primary', userId: 'robbie', now: () => T0,
    retrieve: async () => { throw new Error('must not search for a vanished parent'); },
  });
  assert.equal(orphan.status, 'FAILED');
  assert.match(orphan.answer, /no longer on the wall/i);
  console.log('PASS IQ-16 an inquiry whose parent vanished fails cleanly without searching');
  passed += 1;

  // IQ-17: CONCURRENCY FOR REAL. Two inquiries run against one parent at the same
  // time; both complete and the parent is unchanged.
  resetWall();
  openPane({ paneId: 'r6', kind: 'RENDER', title: 'kitchen scene at golden hour' });
  pushFrame('r6', 'frame 200 of 400');
  const snapshot = JSON.stringify(getPane('r6'));
  openPane({ paneId: 'qa', kind: 'INQUIRY', title: 'a', parentPaneId: 'r6' });
  openPane({ paneId: 'qb', kind: 'INQUIRY', title: 'b', parentPaneId: 'r6' });
  const [a, b] = await Promise.all([
    runInquiry({
      paneId: 'qa', parentPaneId: 'r6', question: 'is that typical lighting?', tenantId: 'primary', userId: 'robbie', now: () => T0,
      retrieve: async () => { await new Promise((rs) => setTimeout(rs, 15)); return [{ url: 'https://x.example/a', title: 'A', content: 'Golden hour is typically warm and low-angle in most reference material.' }]; },
    }),
    runInquiry({
      paneId: 'qb', parentPaneId: 'r6', question: 'is that typical framing?', tenantId: 'primary', userId: 'robbie', now: () => T0,
      retrieve: async () => [{ url: 'https://x.example/b', title: 'B', content: 'Framing conventions for interiors typically favour a lower camera height than eye level.' }],
    }),
  ]);
  assert.equal(a.status, 'DONE');
  assert.equal(b.status, 'DONE');
  assert.equal(JSON.stringify(getPane('r6')), snapshot, 'two concurrent inquiries still leave the parent untouched');
  assert.equal(getPane('qa')!.status, 'DONE');
  assert.equal(getPane('qb')!.status, 'DONE');
  console.log('PASS IQ-17 two concurrent inquiries both complete and neither disturbs the parent');
  passed += 1;

  // IQ-18: The inquiry pane carries the outbound query as a frame, so the
  // operator can SEE what left rather than being told it was safe.
  const frames = getPane('qa')!.frames;
  assert.ok(frames.some((f) => typeof f.detail?.outboundQuery === 'string'), 'the query must be visible on the pane');
  const shown = frames.find((f) => f.detail?.outboundQuery)!.detail!.outboundQuery as string;
  assert.deepEqual(leaksOperatorData(shown), []);
  console.log('PASS IQ-18 the outbound query is shown on the pane, so the rule is watchable');
  passed += 1;

  // IQ-19: A settled parent can still be asked about — evidence outlives the work.
  resetWall();
  retrievalPane('r7');
  settlePane('r7', 'DONE');
  openPane({ paneId: 'q7', kind: 'INQUIRY', title: 'about r7', parentPaneId: 'r7' });
  const afterSettle = await runInquiry({
    paneId: 'q7', parentPaneId: 'r7', question: 'which source said that?',
    tenantId: 'primary', userId: 'robbie', now: () => T0,
  });
  assert.equal(afterSettle.status, 'DONE');
  assert.equal(getPane('r7')!.status, 'DONE', 'asking about finished work does not reopen it');
  console.log('PASS IQ-19 finished work can still be interrogated without being reopened');
  passed += 1;

  // IQ-20: MULTIPLE SOURCES ARE COUNTED, NOT CLAIMED TO AGREE. An earlier draft
  // said "N sources agreed" — the code has never checked agreement, so that was a
  // corroboration claim invented at the point of phrasing. The operator acts on
  // this sentence; it has to be true.
  resetWall();
  openPane({ paneId: 'r8', kind: 'RENDER', title: 'kitchen scene' });
  openPane({ paneId: 'q8', kind: 'INQUIRY', title: 'about r8', parentPaneId: 'r8' });
  const multi = await runInquiry({
    paneId: 'q8', parentPaneId: 'r8', question: 'is that typical for kitchens?',
    tenantId: 'primary', userId: 'robbie', now: () => T0,
    retrieve: async () => [
      { url: 'https://d.example/1', title: 'One', content: 'Commercial kitchens are typically lit at a much higher level than dining rooms, and the fixtures differ.' },
      { url: 'https://d.example/2', title: 'Two', content: 'Kitchen lighting is usually cooler in temperature.' },
      // Flatly contradicts the first. Nothing checks that, so nothing may claim it.
      { url: 'https://d.example/3', title: 'Three', content: 'Kitchens are typically dim.' },
    ],
  });
  assert.equal(multi.status, 'DONE');
  // The ASSERTED form is what is forbidden ("sources agreed"), not the word itself
  // — the honest disclaimer necessarily contains "whether they agree".
  assert.ok(!/\bagreed\b/i.test(multi.answer), `must not claim agreement it never checked: ${multi.answer}`);
  assert.ok(!/sources? (?:agree|confirm|corroborat)/i.test(multi.answer), multi.answer);
  assert.match(multi.answer, /have not checked whether they agree/i);
  assert.equal(multi.sources.length, 3, 'all three are on the pane for the operator to judge');
  console.log('PASS IQ-20 multiple sources are counted and shown, never claimed to agree');
  passed += 1;

  // ── THE EIGHT CONFIRMED BY ADVERSARIAL REVIEW ──────────────────────────────
  // Every one of these would have passed the original suite. They are the reason
  // a test that would still pass with its guard deleted is worth nothing.

  // IQ-21: SPELLED-OUT FIGURES. Every branch of FIGURE required an ASCII digit
  // and leaksOperatorData tested /\d/, so a price spoken in words left the
  // machine and the last-ditch check called it clean. This is a voice-first
  // surface — STT writes numbers as words as often as not.
  for (const spoken of [
    'is forty-one dollars a case high for my restaurant?',
    'we are paying twenty five hundred a month, is that normal?',
    'my supplier wants three thousand dollars, is that typical?',
    'they quoted us a dozen cases at ninety quid',
  ]) {
    const cleaned = sanitizeInquiryQuery(spoken);
    assert.deepEqual(leaksOperatorData(cleaned), [], `leaked from "${spoken}" -> "${cleaned}"`);
    assert.ok(!/forty|twenty|thousand|ninety|dozen|hundred/i.test(cleaned), `figure words survived: "${cleaned}"`);
  }
  console.log('PASS IQ-21 figures spoken as words are stripped, not just digits');
  passed += 1;

  // IQ-22: But ordinary number words are NOT quantities and must survive, or the
  // sanitiser guts every query containing "one".
  const ordinary = sanitizeInquiryQuery('which one of the sources said that about tomatoes?');
  assert.match(ordinary, /tomatoes/, `the subject must survive: "${ordinary}"`);
  console.log(`PASS IQ-22 "one of the sources" is not treated as a figure: "${ordinary}"`);
  passed += 1;

  // IQ-23: A DIGIT INSIDE A WORD IS NOT A LEAK. leaksOperatorData ran /\d/ on the
  // already-sanitised query, so co2/mp4/3d tripped it and Solomon refused a
  // lookup carrying nothing of the operator's — the gate reading its own correct
  // output as a fault, indistinguishable from a working gate.
  for (const technical of ['co2 emissions per case', 'mp4 encoding settings', '3d render lighting', 'h2o purity standard']) {
    assert.deepEqual(leaksOperatorData(technical), [], `false leak on: "${technical}"`);
  }
  // And a real figure still trips it.
  assert.ok(leaksOperatorData('case price 47 dollars').length > 0);
  assert.ok(leaksOperatorData('roughly forty seven dollars a case').length > 0, 'including one written in words');
  console.log('PASS IQ-23 a digit inside a word is not a leak, but a real figure still is');
  passed += 1;

  // IQ-24: leaksOperatorData must be STABLE across calls. SPELLED_QUANTITY is a
  // /g/ regex and .test advances lastIndex — a shared stateful regex alternating
  // between true and false on identical input is its own class of bug, and this
  // one guards egress.
  const repeated = 'roughly forty seven dollars a case';
  const verdicts = [0, 1, 2, 3].map(() => leaksOperatorData(repeated).length > 0);
  assert.deepEqual(verdicts, [true, true, true, true], 'the egress check must not alternate');
  console.log('PASS IQ-24 the egress check gives the same verdict on repeated calls');
  passed += 1;

  // IQ-25: CLASSIFICATION — provenance questions using world vocabulary. The old
  // ABOUT_THE_WORLD matched the bare words average/market/standard/industry, so
  // these were sent to the network to answer something already on screen.
  const r9 = retrievalPane('r9');
  for (const q of [
    'what was the average you found?',
    'which market report did you use?',
    'is that the standard source?',
    'where did the average come from?',
  ]) {
    assert.equal(classifyInquiry(q, r9).route, 'ABOUT_THIS_PANE', `misrouted outward: "${q}"`);
  }
  console.log('PASS IQ-25 provenance questions using world vocabulary stay on the pane');
  passed += 1;

  // IQ-26: And the reverse — ABOUT_THE_WORK matched bare English question shapes
  // like "why is …", so plain world questions were answered by reciting the pane.
  for (const q of ['why is the sky blue?', 'what is a commercial kitchen?', 'why are tomatoes seasonal?']) {
    assert.notEqual(answerFromPane(retrievalPane('r10'), q).answer, '', 'sanity');
    assert.equal(classifyInquiry(q, bare).route, 'NEEDS_LOOKUP', `wrongly answered from the pane: "${q}"`);
  }
  // Genuine comparisons still go outward.
  assert.equal(classifyInquiry('is that typical?', retrievalPane('r11')).route, 'NEEDS_LOOKUP');
  console.log('PASS IQ-26 plain world questions are no longer answered by reciting the pane');
  passed += 1;

  // IQ-27: A PROJECT PANE MUST NOT DUMP UNRELATED CARDS AS AN ANSWER. The filter
  // result was discarded when empty and every card returned instead, grounded
  // true — so asking about something the build does not cover produced a
  // confident dump of the operator's business details.
  const proj = projectPane('p9');
  const unmatched = answerFromPane(proj, 'what is the delivery radius?');
  assert.equal(unmatched.grounded, false, `must not claim to have answered: ${unmatched.answer}`);
  assert.match(unmatched.answer, /Nothing on this build covers that/i);
  assert.ok(!/555-0134/.test(unmatched.answer), `must not dump the phone number: ${unmatched.answer}`);
  // A question that DOES match a card still answers.
  assert.equal(answerFromPane(proj, 'what is the business name?').grounded, true);
  console.log('PASS IQ-27 an unanswerable project question admits it instead of dumping cards');
  passed += 1;

  // IQ-28: SOURCES ARE DE-DUPLICATED. runInquiry attaches the same list to two
  // frames, so every network inquiry reported twice the sources it had — and
  // answerFromPane turns that count into a sentence said to the operator.
  resetWall();
  openPane({ paneId: 'r12', kind: 'RENDER', title: 'scene' });
  openPane({ paneId: 'q12', kind: 'INQUIRY', title: 'about r12', parentPaneId: 'r12' });
  await runInquiry({
    paneId: 'q12', parentPaneId: 'r12', question: 'is that typical for kitchen lighting?',
    tenantId: 'primary', userId: 'robbie', now: () => T0,
    retrieve: async () => [
      { url: 'https://e.example/1', title: 'One', content: 'Kitchen lighting is typically brighter than dining areas in commercial settings.' },
      { url: 'https://e.example/2', title: 'Two', content: 'Commercial kitchen lighting standards call for higher lux levels.' },
    ],
  });
  const counted = sourcesOn(getPane('q12')!);
  assert.equal(counted.length, 2, `two sources attached to two frames must count once: got ${counted.length}`);
  console.log('PASS IQ-28 a source attached to two frames is counted once');
  passed += 1;

  // IQ-29: THE BEST SOURCE IS THE RELEVANT ONE, NOT THE LONGEST. Ranking on
  // length is close to ranking on boilerplate — the longest block on a page is
  // usually navigation or terms of service.
  resetWall();
  openPane({ paneId: 'r13', kind: 'RENDER', title: 'kitchen scene' });
  openPane({ paneId: 'q13', kind: 'INQUIRY', title: 'about r13', parentPaneId: 'r13' });
  const ranked = await runInquiry({
    paneId: 'q13', parentPaneId: 'r13', question: 'is that typical for kitchen lighting?',
    tenantId: 'primary', userId: 'robbie', now: () => T0,
    retrieve: async () => [
      // Long, and about nothing.
      { url: 'https://f.example/tos', title: 'Terms of Service', content: `${'By accessing this website you agree to be bound by these terms and conditions and all applicable laws and regulations without limitation or qualification whatsoever. '.repeat(4)}` },
      // Short, and the actual answer.
      { url: 'https://f.example/light', title: 'Lighting Guide', content: 'Commercial kitchen lighting is typically 500 to 750 lux, brighter than the dining room.' },
    ],
  });
  assert.match(ranked.answer, /Lighting Guide/, `the relevant source must win, not the longest: ${ranked.answer}`);
  assert.ok(!/Terms of Service/.test(ranked.answer), ranked.answer);
  console.log('PASS IQ-29 the relevant source is quoted, not the longest boilerplate');
  passed += 1;

  // IQ-30: THE QUOTE CONTAINS THE MATCH. Corpus extracts are a 480-char window
  // centred on the matched term, and the old code quoted the first 240 — by
  // construction exactly the text BEFORE the match. The operator read a confident
  // attributed sentence that could contain none of what they asked about.
  resetWall();
  openPane({ paneId: 'r14', kind: 'RENDER', title: 'scene' });
  openPane({ paneId: 'q14', kind: 'INQUIRY', title: 'about r14', parentPaneId: 'r14' });
  const lead = 'This opening passage is entirely about unrelated matters of no interest to the question being asked, and it runs on at some length in order to fill the first part of the window completely. ';
  const buried = await runInquiry({
    paneId: 'q14', parentPaneId: 'r14', question: 'is that typical for kitchen lighting?',
    tenantId: 'primary', userId: 'robbie', now: () => T0,
    retrieve: async () => [{
      url: 'https://g.example/deep', title: 'Deep',
      content: `${lead}${lead}Kitchen lighting is typically far brighter than the surrounding rooms. ${lead}`,
    }],
  });
  assert.match(buried.answer, /[Kk]itchen lighting is typically/, `the quote must contain the match: ${buried.answer}`);
  console.log('PASS IQ-30 the quoted passage contains the matched term, not the text before it');
  passed += 1;

  // IQ-31: A source pile that answers NOTHING is reported as such rather than
  // having its longest member quoted as though it were the answer.
  resetWall();
  openPane({ paneId: 'r15', kind: 'RENDER', title: 'scene' });
  openPane({ paneId: 'q15', kind: 'INQUIRY', title: 'about r15', parentPaneId: 'r15' });
  const irrelevant = await runInquiry({
    paneId: 'q15', parentPaneId: 'r15', question: 'is that typical for kitchen lighting?',
    tenantId: 'primary', userId: 'robbie', now: () => T0,
    retrieve: async () => [
      { url: 'https://h.example/a', title: 'Harbour', content: 'The tide moved slowly against the harbour wall and the light was already going for the evening.' },
    ],
  });
  assert.equal(irrelevant.grounded, false, `nothing addressed the question: ${irrelevant.answer}`);
  assert.equal(irrelevant.status, 'FAILED');
  assert.match(irrelevant.answer, /none of them actually address/i);
  console.log('PASS IQ-31 sources that address nothing are reported, not quoted as an answer');
  passed += 1;

  console.log(`\ninquiry-engine ${passed}/31`);
  if (passed !== 31) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((error) => { console.error(error); process.exit(1); });
