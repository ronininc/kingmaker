#!/usr/bin/env tsx
// THE CONSOLE AS A CONTROL SURFACE.
//
// The claim under test is not "state can be displayed". It is that the wall is
// the thing being manipulated: one mutation lane behind both the voice and the
// pointer, questions that branch without stopping the work they are about, and a
// local corpus that saves fetching without ever saving verification.
//
// Several of these assert a NEGATIVE — that a parent pane is untouched, that no
// fetch happened under SAFE_LOCAL, that a stale verdict is not reused. Those are
// the ones worth having: every failure this surface exists to prevent is
// invisible from the outside unless something asserts its absence.

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  openPane, pushFrame, settlePane, branchInquiry, currentWall, getPane, childPanes,
  resetWall, MAX_FRAMES_PER_PANE, MAX_PANES,
} from '../../server/src/runtime/evidence-feed.js';
import { applyProjectMutation, mutationRemark } from '../../server/src/runtime/project-mutation.js';
import { sessionAsEvidence, resumeRemark } from '../../server/src/runtime/session-evidence.js';
import { findInCorpus, type CorpusDocument } from '../../server/src/runtime/local-corpus.js';
import {
  verifyDocument, isStale, dueForRecheck, documentHash, resetLedgerCache,
  VERIFICATION_TTL_MS,
} from '../../server/src/runtime/corpus-verification.js';
import { researchCorpusFirst, substantiveTerms } from '../../server/src/runtime/corpus-first-research.js';
import { saveSession, getSession, discardSession, resetSessionCache, loadSessions } from '../../server/src/runtime/session-store.js';
import type { ElicitationSession } from '../../server/src/runtime/elicitation-session.js';

const T0 = 1_800_000_000_000;

function session(over: Partial<ElicitationSession> = {}): ElicitationSession {
  return {
    sessionId: 's1',
    goal: "we're building a website today",
    deliverable: 'website',
    forWhom: 'restaurant',
    checklist: {
      deliverable: 'website',
      slots: [
        { id: 'purpose', question: 'What is it for?', why: 'shapes everything', blocking: true, fillableBy: ['OPERATOR'] },
        { id: 'business_name', question: 'What is it called?', why: 'goes on the page', blocking: true, fillableBy: ['CONNECTED_DATA', 'OPERATOR'] },
        { id: 'pages', question: 'Which pages?', why: 'structure', blocking: false, fillableBy: ['RESEARCH', 'OPERATOR'] },
      ],
    },
    answers: {},
    connected: { business_name: 'Vito’s' },
    researched: { pages: 'Home, Menu, About' },
    corrections: [],
    edits: [],
    ...over,
  };
}

function doc(over: Partial<CorpusDocument> & { text: string }): CorpusDocument {
  return { sourceId: 'corpus:x', title: 'X', origin: 'BOOTSTRAP', ...over };
}

/**
 * Long enough to clear the 200-char floor, and carrying sentences sampleClaims
 * will actually pick up — a fixture with no checkable claim would exercise the
 * no-corroboration path while appearing to test corroboration.
 */
const FILLER = [
  'Wholesale produce prices are recorded weekly across 12 regional markets and the seasonal average is published shortly afterwards.',
  'Distribution costs have risen across most of the sector, and case pricing is the figure most operators watch through the season.',
  'Reference material continues here so the document clears the minimum body size required of a usable reference rather than a fragment.',
].join(' ');

/** Deliberately has no sentence a claim sampler can check. */
const NO_CLAIMS = 'Padding padding padding padding padding padding padding padding padding padding. '.repeat(4);

/**
 * Long, well-formed, and sharing no term with the produce question — so a
 * document that fails to match fails for the right reason. FILLER cannot be
 * reused here: it mentions wholesale prices, which is exactly what the query
 * asks about.
 */
const UNRELATED = [
  'The tide moved slowly against the harbour wall and the light was already going.',
  'Three gulls have settled on the far breakwater where the older boats are moored.',
  'Nothing in this passage concerns commerce, produce, markets, or the cost of anything at all.',
].join(' ');

async function main(): Promise<void> {
  let passed = 0;
  const tmp = mkdtempSync(join(tmpdir(), 'solomon-console-'));
  const env = { ...process.env, HOME: tmp, SOLOMON_CORPUS_LEDGER: join(tmp, 'ledger.json'), SOLOMON_SESSION_STORE: join(tmp, 'sessions.json') };

  // ── THE FEED ───────────────────────────────────────────────────────────────

  // EC-01: A pane is a sequence, not a result. It opens running and settles.
  resetWall();
  openPane({ paneId: 'p1', kind: 'RETRIEVAL', title: 'wholesale tomato price' });
  pushFrame('p1', 'asking the local service');
  pushFrame('p1', 'reading 4 sources');
  const p1 = getPane('p1')!;
  assert.equal(p1.status, 'RUNNING');
  assert.equal(p1.frames.length, 2);
  settlePane('p1', 'DONE');
  assert.equal(getPane('p1')!.status, 'DONE');
  console.log('PASS EC-01 a pane opens running, accumulates frames, and settles');
  passed += 1;

  // EC-02: FRAMES ARE BOUNDED. Solomon runs for hours on 8GB; an unbounded feed
  // is a leak that ends in a swap storm.
  resetWall();
  openPane({ paneId: 'p2', kind: 'RENDER', title: 'render' });
  for (let i = 0; i < MAX_FRAMES_PER_PANE + 25; i += 1) pushFrame('p2', `frame ${i}`);
  const p2 = getPane('p2')!;
  assert.equal(p2.frames.length, MAX_FRAMES_PER_PANE);
  assert.match(p2.frames.at(-1)!.text, /frame 64/, 'the newest frames are the ones kept');
  console.log(`PASS EC-02 a feed is bounded at ${MAX_FRAMES_PER_PANE} frames, keeping the newest`);
  passed += 1;

  // EC-03: THE ONE THAT MATTERS. Asking about a pane must not disturb it. A
  // render mid-way through 400 frames keeps rendering while the operator
  // interrogates the texture it pulled.
  resetWall();
  openPane({ paneId: 'render1', kind: 'RENDER', title: 'kitchen scene' });
  pushFrame('render1', 'frame 118 of 400');
  const before = JSON.stringify(getPane('render1'));
  const branched = branchInquiry({ paneId: 'q1', parentPaneId: 'render1', question: 'where did that texture come from?' });
  const after = JSON.stringify(getPane('render1'));
  assert.equal(before, after, 'the parent pane must be byte-identical after a branch');
  assert.equal(getPane('render1')!.status, 'RUNNING', 'the work keeps running');
  assert.equal(branched.pane!.parentPaneId, 'render1');
  assert.equal(childPanes('render1').length, 1);
  console.log('PASS EC-03 a branched inquiry leaves the running parent byte-identical');
  passed += 1;

  // EC-03b: REGRESSION. Opening the child used to EVICT the parent it had just
  // validated — evictIfNeeded's age sweep runs on every openPane, not only when
  // the wall is full, so branchInquiry checked the parent existed and then
  // deleted it two lines later. The operator clicked a pane finished eleven
  // minutes ago, asked a question, and was told the pane no longer existed —
  // about a pane still on their screen, which their own question had destroyed.
  resetWall();
  const longAgo = new Date(T0);
  openPane({ paneId: 'settled1', kind: 'RETRIEVAL', title: 'finished work', now: () => longAgo });
  settlePane('settled1', 'DONE', undefined, () => longAgo);
  // Eleven minutes later — past SETTLED_RETENTION_MS.
  const elevenMinutesOn = new Date(T0 + 11 * 60_000);
  const child = branchInquiry({ paneId: 'q-late', parentPaneId: 'settled1', question: 'which source?', now: () => elevenMinutesOn });
  assert.ok(child.pane, 'the branch succeeds');
  assert.ok(getPane('settled1'), 'AND THE PARENT SURVIVES ITS OWN CHILD BEING OPENED');
  console.log('PASS EC-03b opening a child no longer evicts the parent it just validated');
  passed += 1;

  // EC-03c: The count pass had the same hole from the other side — a parent
  // settled SECONDS ago was evicted because the child pushed the wall over
  // MAX_PANES. The branch created the pressure that killed its own parent.
  resetWall();
  const t = new Date(T0);
  openPane({ paneId: 'parent-fresh', kind: 'RETRIEVAL', title: 'just finished', now: () => t });
  settlePane('parent-fresh', 'DONE', undefined, () => t);
  // Fill to EXACTLY MAX_PANES including the parent, so it is the child's own
  // openPane that pushes the wall over and triggers the count pass. Any more and
  // an unrelated pane does the evicting, which is ordinary retention policy
  // rather than a branch destroying its own subject.
  for (let i = 0; i < MAX_PANES - 1; i += 1) {
    openPane({ paneId: `filler${i}`, kind: 'RENDER', title: `filler ${i}`, now: () => t });
    settlePane(`filler${i}`, 'DONE', undefined, () => t);
  }
  assert.equal(currentWall().length, MAX_PANES, 'the wall is exactly full before the question is asked');
  branchInquiry({ paneId: 'q-pressure', parentPaneId: 'parent-fresh', question: 'which source?', now: () => t });
  assert.ok(getPane('parent-fresh'), 'a parent settled seconds ago survives wall pressure created by its own child');
  console.log('PASS EC-03c a branch cannot evict its parent by filling the wall');
  passed += 1;

  // EC-03d: A pane with RUNNING work hanging off it is never swept, so an
  // inquiry that outlives its subject's retention window does not lose it
  // mid-flight and settle FAILED on a parent that was there when it started.
  resetWall();
  openPane({ paneId: 'subject', kind: 'RETRIEVAL', title: 'subject', now: () => new Date(T0) });
  settlePane('subject', 'DONE', undefined, () => new Date(T0));
  openPane({ paneId: 'slow-inquiry', kind: 'INQUIRY', title: 'slow', parentPaneId: 'subject', now: () => new Date(T0) });
  // Something else opens much later, triggering the sweep.
  openPane({ paneId: 'unrelated', kind: 'RENDER', title: 'unrelated', now: () => new Date(T0 + 30 * 60_000) });
  assert.ok(getPane('subject'), 'the subject survives while an inquiry about it is still running');
  console.log('PASS EC-03d a pane with a running inquiry on it is never swept');
  passed += 1;

  // EC-04: Running work sorts first — it is the part that is changing.
  resetWall();
  openPane({ paneId: 'old', kind: 'RETRIEVAL', title: 'old' });
  settlePane('old', 'DONE');
  openPane({ paneId: 'live', kind: 'RENDER', title: 'live' });
  assert.equal(currentWall()[0]!.paneId, 'live');
  console.log('PASS EC-04 the wall puts running work first');
  passed += 1;

  // EC-05: A question about a pane that is gone says so, rather than opening an
  // orphan that can never be answered.
  resetWall();
  const orphan = branchInquiry({ paneId: 'q2', parentPaneId: 'nope', question: 'why?' });
  assert.equal(orphan.pane, null);
  assert.match(orphan.reason!, /no longer on the wall/i);
  console.log('PASS EC-05 an inquiry about a vanished pane is refused with a reason');
  passed += 1;

  // ── ONE MUTATION LANE ──────────────────────────────────────────────────────

  // EC-06: An empty slot fills, and the record carries the origin.
  const s1 = session();
  const filled = applyProjectMutation(s1, { slotId: 'purpose', value: 'get people ordering', origin: 'CONSOLE' });
  assert.equal(filled.applied, true);
  assert.equal(s1.answers.purpose, 'get people ordering');
  assert.equal(filled.record!.origin, 'CONSOLE');
  assert.equal(filled.record!.overrode, undefined, 'filling an empty slot overrides nothing');
  console.log('PASS EC-06 a console edit fills a slot and records its origin');
  passed += 1;

  // EC-07: OVERRIDING A SOURCE IS VISIBLE. Contradicting Clover is the operator's
  // right, but it must be legible afterwards.
  const s2 = session();
  const over = applyProjectMutation(s2, { slotId: 'business_name', value: 'Vito Catering', origin: 'VOICE' });
  assert.equal(over.record!.overrode, 'CONNECTED_DATA');
  assert.equal(over.record!.from, 'Vito’s', 'the record shows what was displaced');
  assert.match(mutationRemark(over.record!), /instead of what your connected data had/i);
  console.log('PASS EC-07 overriding connected data is recorded and said out loud');
  passed += 1;

  // EC-08: Changing your own earlier answer is NOT an override — flagging that
  // would be noise.
  const s3 = session({ answers: { purpose: 'first idea' } });
  const changed = applyProjectMutation(s3, { slotId: 'purpose', value: 'second idea', origin: 'VOICE' });
  assert.equal(changed.record!.overrode, undefined);
  console.log('PASS EC-08 changing your own answer is not reported as an override');
  passed += 1;

  // EC-09: CLEARING falls back to the source rather than leaving a blank that
  // shadows a value that could have answered it.
  const s4 = session({ answers: { business_name: 'typo' } });
  applyProjectMutation(s4, { slotId: 'business_name', value: '', origin: 'CONSOLE' });
  assert.equal(s4.answers.business_name, undefined);
  const cleared = sessionAsEvidence(s4).cards.find((c) => c.slotId === 'business_name')!;
  assert.equal(cleared.value, 'Vito’s', 'the connected value comes back');
  assert.equal(cleared.state, 'FROM_DATA');
  console.log('PASS EC-09 clearing a slot falls back to the connected source');
  passed += 1;

  // EC-10: A console edit CANCELS the pending question. Asking for what was just
  // handed over is the clearest sign screen and voice are not one system.
  const s5 = session({ askedSlotId: 'purpose' });
  const answered = applyProjectMutation(s5, { slotId: 'purpose', value: 'bookings', origin: 'CONSOLE' });
  assert.equal(answered.answeredPending, true);
  assert.equal(s5.askedSlotId, undefined, 'Solomon must not now ask what it was about to ask');
  console.log('PASS EC-10 editing the pending slot on the console cancels the question');
  passed += 1;

  // EC-11: A slot the checklist no longer has is REFUSED — the console was
  // looking at a build the correction already re-scoped.
  const s6 = session();
  const gone = applyProjectMutation(s6, { slotId: 'menu_pdf', value: 'x', origin: 'CONSOLE' });
  assert.equal(gone.applied, false);
  assert.match(gone.reason!, /no longer has/i);
  assert.equal(s6.edits.length, 0, 'a refused mutation writes no history');
  console.log('PASS EC-11 a mutation against a dropped slot is refused, not written');
  passed += 1;

  // EC-12: A no-op is reported as one rather than logged as a change.
  const s7 = session({ answers: { purpose: 'same' } });
  assert.equal(applyProjectMutation(s7, { slotId: 'purpose', value: 'same', origin: 'VOICE' }).applied, false);
  assert.equal(s7.edits.length, 0);
  console.log('PASS EC-12 re-stating an existing value is a no-op, not an edit');
  passed += 1;

  // ── THE PROJECTION ─────────────────────────────────────────────────────────

  // EC-13: EVERY VALUE CARRIES ITS PROVENANCE. An operator arguing with a value
  // needs to know what they are arguing with.
  const s8 = session({ answers: { purpose: 'ordering' } });
  const ev = sessionAsEvidence(s8);
  const byId = Object.fromEntries(ev.cards.map((c) => [c.slotId, c]));
  assert.equal(byId.purpose!.sourceLabel, 'you told me');
  assert.equal(byId.business_name!.sourceLabel, 'from your connected data');
  assert.equal(byId.pages!.sourceLabel, 'I looked this up');
  assert.equal(ev.progress.answered, 3);
  assert.equal(ev.readyToBuild, true);
  console.log('PASS EC-13 every card states where its value came from, in plain words');
  passed += 1;

  // EC-14: An unfilled blocking slot is visible AS blocking, and readiness is false.
  const s9 = session({ connected: {}, researched: {} });
  const ev2 = sessionAsEvidence(s9);
  assert.equal(ev2.readyToBuild, false);
  assert.equal(ev2.progress.blockingLeft, 2);
  assert.equal(ev2.cards.find((c) => c.slotId === 'purpose')!.state, 'NEEDED');
  assert.match(ev2.headline, /2 still needed/);
  console.log('PASS EC-14 unfilled blocking requirements are visible and block readiness');
  passed += 1;

  // EC-15: The resume line is ONE sentence — the detail is on screen, and reading
  // it aloud is how a recap becomes something people talk over.
  const remark = resumeRemark(sessionAsEvidence(session()), 7 * 60_000);
  assert.match(remark, /7 minutes ago/);
  assert.equal(remark.split(/(?<=[.!?])\s+/).filter(Boolean).length <= 2, true, `too long to say: ${remark}`);
  console.log(`PASS EC-15 the resume line stays short: "${remark.slice(0, 62)}..."`);
  passed += 1;

  // ── PERSISTENCE ────────────────────────────────────────────────────────────

  // EC-16: A session outlives the process, and comes back with its answers.
  resetSessionCache();
  const s10 = session({ answers: { purpose: 'ordering' }, edits: [] });
  saveSession(s10, env);
  resetSessionCache();
  const back = getSession('s1', env)!;
  assert.equal(back.answers.purpose, 'ordering');
  assert.equal(back.goal, s10.goal);
  assert.ok(back.startedAt && back.touchedAt, 'ages are recorded so the pane can show them');
  console.log('PASS EC-16 a session survives the process with its answers intact');
  passed += 1;

  // EC-17: Discarding is one move, and it actually removes it.
  assert.equal(discardSession('s1', env), true);
  assert.equal(getSession('s1', env), null);
  console.log('PASS EC-17 a restored session can be thrown away in one move');
  passed += 1;

  // EC-18: A CORRUPT STORE YIELDS NOTHING. Half a restored interview looks
  // resumable and is wrong in ways the operator cannot see.
  resetSessionCache();
  writeFileSync(join(tmp, 'sessions.json'), '{ not json at all', 'utf8');
  assert.equal(loadSessions(env).size, 0);
  console.log('PASS EC-18 a corrupt session store restores nothing rather than a fragment');
  passed += 1;

  // EC-19..24 (capture + highlight) RETIRED with source-capture.ts, which never ran in production.
  // What they protected now lives where captures actually run, and is proven there:
  // tests/capture-network-posture (no page opened unless STANDARD; elided passages steer correctly).

  // Shared page fixture (the corpus tests below read it).
  const page = 'Before text here. Wholesale tomato cases averaged forty-one dollars this season. After text here.';

  // ── THE CORPUS ─────────────────────────────────────────────────────────────

  // EC-25: THE SNIPPET IS THE MATCH KEY, because it is proof. A title-only match
  // is returned but marked, so it is never mistaken for the source of the text.
  const both = findInCorpus({
    tenantId: 'primary', snippet: 'Wholesale tomato cases averaged forty-one dollars this season.', title: 'Tomatoes',
    documents: [
      doc({ sourceId: 'a', title: 'Tomatoes', text: 'An article about tomatoes that does not contain the passage.' }),
      doc({ sourceId: 'b', title: 'Produce Prices', text: page }),
    ],
  })!;
  assert.equal(both.document.sourceId, 'b', 'the document that CONTAINS the text wins over the matching title');
  assert.equal(both.via, 'SNIPPET');
  console.log('PASS EC-25 the corpus matches on the passage, not the title');
  passed += 1;

  // EC-26: Title match is flagged as the weaker thing it is.
  const titled = findInCorpus({
    tenantId: 'primary', snippet: 'text that appears in no local document whatsoever here', title: 'Tomatoes',
    documents: [doc({ sourceId: 'a', title: 'Tomatoes', text: 'unrelated body' })],
  })!;
  assert.equal(titled.via, 'TITLE');
  console.log('PASS EC-26 a title-only corpus match is marked as such');
  passed += 1;

  // ── VERIFY ONCE, AND AGAIN EACH MONTH ──────────────────────────────────────

  // EC-27: A document is verified once and the verdict is reused — that is the
  // saving. A thousand documents cost a thousand checks, once.
  resetLedgerCache();
  let checks = 0;
  const reference = doc({ sourceId: 'corpus:ref', title: 'Reference', text: FILLER });
  const corroborate = async () => { checks += 1; return { supported: 3, note: 'three of three held up.' }; };
  const first = await verifyDocument(reference, { env, corroborate, now: () => T0 });
  const second = await verifyDocument(reference, { env, corroborate, now: () => T0 + 60_000 });
  assert.equal(first.verdict, 'VERIFIED');
  assert.equal(checks, 1, 'the second call must reuse the standing verdict');
  assert.equal(second.verifiedAt, first.verifiedAt);
  console.log('PASS EC-27 a verified document is not re-verified while unchanged');
  passed += 1;

  // EC-28: EDITING RE-ARMS IT. A filename-keyed ledger would let content be
  // swapped under a verified name — verification theatre.
  const edited = doc({ sourceId: 'corpus:ref', title: 'Reference', text: `${FILLER} plus a new paragraph entirely.` });
  assert.notEqual(documentHash(edited.text), documentHash(reference.text));
  await verifyDocument(edited, { env, corroborate, now: () => T0 + 120_000 });
  assert.equal(checks, 2, 'changed bytes must be checked again');
  console.log('PASS EC-28 changing a document re-arms verification via its hash');
  passed += 1;

  // EC-29: THE MONTHLY RE-CHECK. Same bytes, but the world may have moved.
  const later = T0 + VERIFICATION_TTL_MS + 60_000;
  assert.equal(isStale(first, later), true);
  await verifyDocument(reference, { env, corroborate, now: () => later });
  assert.equal(checks, 3, 'an expired verdict is re-corroborated even though the bytes are identical');
  console.log('PASS EC-29 a verdict expires after a month and the claims are re-checked');
  passed += 1;

  // EC-30: dueForRecheck is the SCHEDULABLE queue — a user waiting on an answer
  // should not fund a library-wide re-corroboration.
  const due = dueForRecheck([reference], env, later + VERIFICATION_TTL_MS * 2);
  assert.equal(due.length, 1);
  assert.equal(dueForRecheck([reference], env, later).length, 0, 'freshly re-checked work is not queued again');
  console.log('PASS EC-30 expired documents surface as a schedulable re-check queue');
  passed += 1;

  // EC-31: A document too thin to support anything is REJECTED, not counted.
  resetLedgerCache();
  const thin = await verifyDocument(doc({ sourceId: 'corpus:thin', title: 'Thin', text: 'too short' }), { env: { ...env, SOLOMON_CORPUS_LEDGER: join(tmp, 'l2.json') } });
  assert.equal(thin.verdict, 'REJECTED');
  console.log('PASS EC-31 a document too thin to be evidence is rejected');
  passed += 1;

  // EC-32: A FAILED CORROBORATION IS NOT A PASS. It means the check did not
  // happen, and the verdict stays what provenance alone can justify.
  resetLedgerCache();
  const env3 = { ...env, SOLOMON_CORPUS_LEDGER: join(tmp, 'l3.json') };
  const attempted = await verifyDocument(reference, {
    env: env3, now: () => T0,
    corroborate: async () => { throw new Error('search unavailable'); },
  });
  assert.equal(attempted.verdict, 'VERIFIED', 'provenance still stands');
  assert.equal(attempted.method, 'PROVENANCE', 'but it is NOT claimed as corroborated');
  assert.match(attempted.reason, /did not complete/i);
  console.log('PASS EC-32 a failed corroboration does not become a corroborated verdict');
  passed += 1;

  // EC-33: Nothing supported means REJECTED — a local file does not get to be
  // evidence merely by being nearby.
  resetLedgerCache();
  const rejected = await verifyDocument(reference, {
    env: { ...env, SOLOMON_CORPUS_LEDGER: join(tmp, 'l4.json') }, now: () => T0,
    corroborate: async () => ({ supported: 0, note: 'nothing held up.' }),
  });
  assert.equal(rejected.verdict, 'REJECTED');
  console.log('PASS EC-33 a document whose claims find no support is rejected');
  passed += 1;

  // ── LOAD OFF THE NETWORK, NOT OFF VERIFICATION ─────────────────────────────

  // EC-34: Two verified documents carrying the question's terms cover it, and
  // the network is not needed.
  resetLedgerCache();
  const env5 = { ...env, SOLOMON_CORPUS_LEDGER: join(tmp, 'l5.json') };
  const covered = await researchCorpusFirst({
    query: 'wholesale tomato case price',
    tenantId: 'primary', env: env5, now: () => T0,
    documents: [
      doc({ sourceId: 'a', title: 'Produce', text: `${FILLER} Wholesale tomato case price averaged forty-one dollars.` }),
      doc({ sourceId: 'b', title: 'Market', text: `${FILLER} The tomato case price at wholesale held steady this season.` }),
    ],
  });
  assert.equal(covered.coverage, 'FULL');
  assert.equal(covered.networkNeeded, false);
  assert.equal(covered.passages.length, 2);
  console.log('PASS EC-34 two verified local documents cover a question without a lookup');
  passed += 1;

  // EC-35: COVERAGE FAILS TOWARD SEARCHING. One document is not enough — being
  // wrong here produces an under-grounded answer that looks fully grounded.
  const partial = await researchCorpusFirst({
    query: 'wholesale tomato case price',
    tenantId: 'primary', env: env5, now: () => T0,
    documents: [doc({ sourceId: 'a', title: 'Produce', text: `${FILLER} Wholesale tomato case price averaged forty-one dollars.` })],
  });
  assert.equal(partial.coverage, 'PARTIAL');
  assert.equal(partial.networkNeeded, true, 'one source must still go to the network');
  console.log('PASS EC-35 a single local source still triggers a search');
  passed += 1;

  // EC-36: AN UNVERIFIED DOCUMENT IS NOT EVIDENCE. The corpus saves fetching,
  // never checking — otherwise the source area is the softest target here.
  resetLedgerCache();
  const unverified = await researchCorpusFirst({
    query: 'wholesale tomato case price',
    tenantId: 'primary', env: { ...env, SOLOMON_CORPUS_LEDGER: join(tmp, 'l6.json') }, now: () => T0,
    verifyOptions: { corroborate: async () => ({ supported: 0, note: 'unsupported.' }) },
    documents: [
      doc({ sourceId: 'a', title: 'Produce', text: `${FILLER} Wholesale tomato case price averaged forty-one dollars.` }),
      doc({ sourceId: 'b', title: 'Market', text: `${FILLER} The tomato case price at wholesale held steady.` }),
    ],
  });
  assert.equal(unverified.passages.length, 0);
  assert.equal(unverified.networkNeeded, true);
  assert.equal(unverified.skipped.length, 2, 'both were skipped, and why is reported');
  console.log('PASS EC-36 unverified local documents are skipped and the search still runs');
  passed += 1;

  // EC-37: An irrelevant library costs nothing — only matching documents are
  // verified, so the check is not moved rather than removed.
  resetLedgerCache();
  let verifiedCount = 0;
  await researchCorpusFirst({
    query: 'wholesale tomato case price',
    tenantId: 'primary', env: { ...env, SOLOMON_CORPUS_LEDGER: join(tmp, 'l7.json') }, now: () => T0,
    verifyOptions: { corroborate: async () => { verifiedCount += 1; return { supported: 2, note: 'ok.' }; } },
    documents: [
      doc({ sourceId: 'x', title: 'Poetry', text: UNRELATED }),
      doc({ sourceId: 'y', title: 'Harbour', text: UNRELATED }),
    ],
  });
  assert.equal(verifiedCount, 0, 'documents with no bearing on the question are never verified');
  console.log('PASS EC-37 non-matching documents are not verified, so the cost is removed not moved');
  passed += 1;

  // EC-38: The query is reduced to what carries it.
  assert.deepEqual(substantiveTerms('What should I do about my tomato prices?'), ['tomato', 'prices']);
  console.log('PASS EC-38 a query reduces to its substantive terms');
  passed += 1;

  // EC-39: A document with nothing checkable in it stays a PROVENANCE verdict.
  // It must not silently count as corroborated just because a seam was supplied
  // and nothing came back — "no claims sampled" is not "claims confirmed".
  resetLedgerCache();
  let sampled = 0;
  const inert = await verifyDocument(doc({ sourceId: 'corpus:inert', title: 'Inert', text: NO_CLAIMS }), {
    env: { ...env, SOLOMON_CORPUS_LEDGER: join(tmp, 'l8.json') }, now: () => T0,
    corroborate: async () => { sampled += 1; return { supported: 9, note: 'never reached.' }; },
  });
  assert.equal(sampled, 0, 'nothing checkable means nothing was checked');
  assert.equal(inert.method, 'PROVENANCE', 'and it must not be recorded as corroborated');
  assert.equal(inert.corroboration, undefined);
  console.log('PASS EC-39 a document with no checkable claims is not recorded as corroborated');
  passed += 1;

  rmSync(tmp, { recursive: true, force: true });
  console.log(`\nevidence-console ${passed}/36`);
  if (passed !== 36) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((error) => { console.error(error); process.exit(1); });
