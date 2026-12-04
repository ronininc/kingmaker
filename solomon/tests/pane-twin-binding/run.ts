#!/usr/bin/env tsx
// THE BOARD THE OPERATOR ACTUALLY LOOKS AT.
//
// The console was built long ago and has been showing "No evidence connected ·
// awaiting twin binding" ever since. This is the mapping that connects it, and
// the tests worth having are about RESTRAINT rather than layout.
//
// The board has Relevance, Reliability and Freshness cells on every screen. They
// render as "—" and "AWAIT" until something fills them, and a board of dashes
// looks unfinished — which is exactly the pressure that produces invented
// numbers on a governance surface. Most of what follows asserts that a cell
// nobody measured stays empty.

import assert from 'node:assert/strict';
import {
  panesToBoard, freshnessOf, relevanceOf, reliabilityOf,
} from '../../server/src/runtime/pane-twin-binding.js';
import { openPane, pushFrame, settlePane, currentWall, resetWall } from '../../server/src/runtime/evidence-feed.js';

const T0 = 1_800_000_000_000;
const at = (ms: number) => new Date(T0 + ms);

async function main(): Promise<void> {
  let passed = 0;

  // TB-01: AN EMPTY WALL DOES NOT DISPERSE THE ORB. Three placeholders and no
  // orb is a worse idle state than the orb itself.
  resetWall();
  const idle = panesToBoard(currentWall(), T0);
  assert.equal(idle.shouldShowEvidence, false);
  assert.equal(idle.slots.length, 3, 'the rig is always three screens');
  assert.equal(idle.engines.length, 0, 'idle means cyan, no engine tags');
  assert.match(idle.caption, /awaiting twin binding/);
  console.log('PASS TB-01 an empty wall leaves the orb whole and untinted');
  passed += 1;

  // TB-02: Pane status maps onto the chips the console already has. RUNNING
  // reading as NOT_CAPTURED is literally true — work in flight has captured
  // nothing yet — so a board mid-render never claims a result it lacks.
  resetWall();
  openPane({ paneId: 'run1', kind: 'RENDER', title: 'kitchen scene', now: () => at(0) });
  openPane({ paneId: 'done1', kind: 'RETRIEVAL', title: 'wholesale price', now: () => at(0) });
  settlePane('done1', 'DONE', undefined, () => at(1000));
  openPane({ paneId: 'fail1', kind: 'INQUIRY', title: 'about the render', now: () => at(0) });
  settlePane('fail1', 'FAILED', 'nothing found', () => at(1000));
  const board = panesToBoard(currentWall(), T0 + 2000);
  const byId = Object.fromEntries(board.slots.map((s) => [s.id, s]));
  assert.equal(byId.run1!.state, 'NOT_CAPTURED');
  assert.equal(byId.done1!.state, 'CAPTURED');
  assert.equal(byId.fail1!.state, 'FAILED');
  console.log('PASS TB-02 pane status maps onto the console\'s existing four chips');
  passed += 1;

  // TB-03: RUNNING WORK TAKES THE PRIMARY SCREEN. It is the part that is
  // changing, and the primary screen is the one being looked at.
  assert.equal(board.slots[0]!.id, 'run1');
  assert.equal(board.slots[0]!.slot, 'primary');
  assert.equal(board.slots[0]!.lane, 'CONCLUSION');
  console.log('PASS TB-03 running work takes the primary screen');
  passed += 1;

  // TB-04: A FAILURE IS SHOWN AS CONFLICTING, not quietly filed. It is the thing
  // needing attention.
  assert.equal(byId.fail1!.lane, 'CONFLICTING');
  console.log('PASS TB-04 a failed pane renders in the conflicting lane');
  passed += 1;

  // TB-05: THE TELEMETRY THAT NOBODY MEASURED STAYS EMPTY. This is the whole
  // point. A render pane has no relevance score and no reliability verdict, and
  // the board must show AWAIT rather than a plausible number.
  assert.equal(byId.run1!.relevance, null, 'a render has no measured relevance');
  assert.equal(byId.run1!.reliability, null, 'and no verification verdict');
  console.log('PASS TB-05 unmeasured telemetry cells stay null rather than being invented');
  passed += 1;

  // TB-06: FRESHNESS IS ALWAYS REAL — it is arithmetic on the pane's own
  // timestamps, which is why it is the one cell always filled.
  resetWall();
  openPane({ paneId: 'fresh', kind: 'RENDER', title: 'r', now: () => at(0) });
  assert.equal(freshnessOf(currentWall()[0]!, T0 + 1000), 'LIVE', 'running and just moved');
  assert.equal(freshnessOf(currentWall()[0]!, T0 + 30_000), '30s');
  assert.equal(freshnessOf(currentWall()[0]!, T0 + 300_000), '5m');
  assert.equal(freshnessOf(currentWall()[0]!, T0 + 7_200_000), '2h');
  console.log('PASS TB-06 freshness is computed from real timestamps, never AWAIT');
  passed += 1;

  // TB-07: RELEVANCE IS REAL WHERE A CAPTURE MEASURED IT. locatePassage returns
  // EXACT / LONGEST_RUN / NOT_FOUND — three known values, so it maps honestly.
  resetWall();
  openPane({ paneId: 'cap', kind: 'SOURCE_CAPTURE', title: 'a source', now: () => at(0) });
  pushFrame('cap', 'located', { locus: { match: 'EXACT' } }, () => at(10));
  assert.equal(relevanceOf(currentWall()[0]!), 1);
  pushFrame('cap', 'located', { locus: { match: 'LONGEST_RUN' } }, () => at(20));
  assert.equal(relevanceOf(currentWall()[0]!), 0.6);
  // NOT_FOUND is a REAL zero — the text Solomon reasoned from is not on the page.
  pushFrame('cap', 'located', { locus: { match: 'NOT_FOUND' } }, () => at(30));
  assert.equal(relevanceOf(currentWall()[0]!), 0);
  console.log('PASS TB-07 relevance comes from the capture\'s own match quality');
  passed += 1;

  // TB-08: A PROVENANCE-ONLY VERDICT IS NOT FULL CONFIDENCE. It establishes known
  // bytes of known origin and explicitly NOT that the claims are true, so it must
  // not render as 100%.
  resetWall();
  openPane({ paneId: 'ver', kind: 'RETRIEVAL', title: 'corpus', now: () => at(0) });
  pushFrame('ver', 'verified', { verification: { verdict: 'VERIFIED', method: 'PROVENANCE' } }, () => at(10));
  assert.equal(reliabilityOf(currentWall()[0]!), 0.5, 'provenance alone is not certainty');
  pushFrame('ver', 'verified', { verification: { verdict: 'VERIFIED', method: 'PROVENANCE_AND_CORROBORATION' } }, () => at(20));
  assert.equal(reliabilityOf(currentWall()[0]!), 1);
  pushFrame('ver', 'verified', { verification: { verdict: 'REJECTED', method: 'PROVENANCE' } }, () => at(30));
  assert.equal(reliabilityOf(currentWall()[0]!), 0);
  pushFrame('ver', 'unchecked', { verification: { verdict: 'UNVERIFIED' } }, () => at(40));
  assert.equal(reliabilityOf(currentWall()[0]!), null, 'unverified is not a score, it is an absence');
  console.log('PASS TB-08 a provenance-only verdict renders as half, never as certainty');
  passed += 1;

  // TB-09: ENGINES BLEND PROPORTIONALLY, which is the console's own model — two
  // renders and one retrieval tints toward Titan without losing Evidence.
  resetWall();
  openPane({ paneId: 'r1', kind: 'RENDER', title: 'a', now: () => at(0) });
  openPane({ paneId: 'r2', kind: 'RENDER', title: 'b', now: () => at(0) });
  openPane({ paneId: 'e1', kind: 'RETRIEVAL', title: 'c', now: () => at(0) });
  const blended = panesToBoard(currentWall(), T0);
  const weights = Object.fromEntries(blended.engines.map((e) => [e.key, e.weight]));
  assert.equal(weights.titan, 2);
  assert.equal(weights.evidence, 1);
  console.log('PASS TB-09 engines blend by how many panes are running for each');
  passed += 1;

  // TB-10: A SETTLED PANE STOPS TINTING THE ORB. Colour means "working now"; an
  // orb that never returns to cyan stops meaning anything.
  settlePane('r1', 'DONE', undefined, () => at(100));
  settlePane('r2', 'DONE', undefined, () => at(100));
  const cooled = panesToBoard(currentWall(), T0 + 200);
  assert.equal(cooled.engines.find((e) => e.key === 'titan'), undefined, 'finished renders stop tinting');
  assert.equal(cooled.engines.find((e) => e.key === 'evidence')?.weight, 1, 'the still-running one remains');
  console.log('PASS TB-10 finished work stops colouring the orb');
  passed += 1;

  // TB-11: THE CONDUCTOR IS EXCLUDED FROM THE BLEND — the console's own note says
  // so. A project held open is not an engine working, and tinting for it would
  // mean the orb never returns to idle.
  resetWall();
  openPane({ paneId: 'proj', kind: 'PROJECT', title: 'website build', now: () => at(0) });
  openPane({ paneId: 'dec', kind: 'DECISION', title: 'evaluating', now: () => at(0) });
  const conductor = panesToBoard(currentWall(), T0);
  assert.equal(conductor.engines.length, 0, 'project and decision panes tint nothing');
  assert.equal(conductor.shouldShowEvidence, true, 'but they are still worth showing');
  console.log('PASS TB-11 the decision conductor is excluded from the orb blend');
  passed += 1;

  // TB-12: OVERFLOW GOES TO THE TRACEABILITY QUEUE rather than being dropped. The
  // rig holds three; everything else is still visible as a tile.
  resetWall();
  for (let i = 0; i < 7; i += 1) {
    openPane({ paneId: `p${i}`, kind: 'RETRIEVAL', title: `pane ${i}`, now: () => at(i) });
  }
  const overflow = panesToBoard(currentWall(), T0 + 100);
  assert.equal(overflow.slots.length, 3);
  assert.equal(overflow.queue.length, 4, 'the remaining four are queued, not lost');
  assert.ok(overflow.queue.every((q) => q.lane === 'TRACEABILITY'));
  console.log('PASS TB-12 panes beyond the three screens appear in the traceability queue');
  passed += 1;

  // TB-13: EVERY SCREEN CARRIES ITS PANE ID, because a screen is a control — a
  // click has to reach the right pane to ask about it.
  assert.ok(overflow.slots.every((s) => s.paneId), 'screens are clickable targets');
  assert.ok(overflow.queue.every((q) => q.paneId));
  console.log('PASS TB-13 every screen and tile carries the pane behind it');
  passed += 1;

  // TB-14: THE LAST FRAME IS SHOWN. The board says what the work is doing right
  // now, not merely that it is running.
  resetWall();
  openPane({ paneId: 'live', kind: 'RENDER', title: 'scene', now: () => at(0) });
  pushFrame('live', 'frame 118 of 400', undefined, () => at(10));
  pushFrame('live', 'frame 119 of 400', undefined, () => at(20));
  assert.equal(panesToBoard(currentWall(), T0 + 30).slots[0]!.detail, 'frame 119 of 400');
  console.log('PASS TB-14 the screen shows the latest line from the feed');
  passed += 1;

  // TB-15: A RENDERED IMAGE BINDS TO THE SCREEN, routed through the media
  // endpoint rather than as a bare filesystem path.
  resetWall();
  openPane({ paneId: 'shot', kind: 'SOURCE_CAPTURE', title: 'captured page', now: () => at(0) });
  pushFrame('shot', 'captured', { imagePath: '/Users/x/.solomon/captures/a.png' }, () => at(10));
  const bound = panesToBoard(currentWall(), T0 + 20).slots[0]!;
  assert.equal(bound.src!.kind, 'img');
  assert.match(bound.src!.url, /^\/api\/twin\/media\?path=/);
  assert.ok(!bound.src!.url.includes(' '), 'the path is encoded');
  console.log('PASS TB-15 a captured image binds through the media endpoint, not a raw path');
  passed += 1;

  console.log(`\npane-twin-binding ${passed}/15`);
  if (passed !== 15) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((error) => { console.error(error); process.exit(1); });
