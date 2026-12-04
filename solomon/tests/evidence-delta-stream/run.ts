#!/usr/bin/env tsx
// EVIDENCE DELTA STREAM — the feed emits only what moved, without ever leaving a
// fresh subscriber staring at a blank wall.
//
// The claim under test is that the delta channel is a strict, ADDITIVE companion
// to the full snapshot:
//   • a caller with no cursor is handed a baseline — the same wall currentWall
//     returns — so a new tab is never blank;
//   • a caller holding a cursor gets back ONLY the panes that changed since it,
//     and the ids that vanished, and nothing else;
//   • the full-snapshot path (currentWall) is byte-for-byte unaffected;
//   • a cursor too old to reconcile against the bounded tombstone log degrades to
//     a baseline rather than to a silently stale wall.
//
// Several of these assert a NEGATIVE — an unchanged poll returns no panes, an
// old snapshot still shows a pane the delta has since retracted — because a delta
// channel that leaks unchanged panes, or forgets to retract a removed one, is
// wrong in exactly the way that is invisible until something asserts its absence.

import { createResultsHarness } from '../meta-governance/setup.js';
import {
  openPane, pushFrame, settlePane, currentWall, resetWall, wallDelta,
  MAX_PANES,
} from '../../server/src/runtime/evidence-feed.js';

const h = createResultsHarness('EVIDENCE DELTA STREAM');
h.start();

const T0 = 1_800_000_000_000;
const ids = (panes: { paneId: string }[]): string[] => panes.map((p) => p.paneId).sort();

// EDS-01: A FRESH SUBSCRIBER GETS A BASELINE. No cursor means "I hold nothing" —
// the answer must be the whole wall, marked as a baseline, not an empty diff.
resetWall();
openPane({ paneId: 'p1', kind: 'RETRIEVAL', title: 'wholesale tomato price' });
pushFrame('p1', 'reading 4 sources');
openPane({ paneId: 'p2', kind: 'RENDER', title: 'kitchen scene' });
const base = wallDelta();
h.check('EDS-01 no cursor → baseline snapshot of the whole wall',
  base.baseline === true && ids(base.panes).join(',') === 'p1,p2' && base.removed.length === 0,
  JSON.stringify({ baseline: base.baseline, panes: ids(base.panes), cursor: base.cursor }));

// EDS-02: THE BASELINE IS THE SAME WALL AS THE SNAPSHOT PATH. The delta channel
// must not invent, drop, or reorder panes relative to currentWall.
h.check('EDS-02 baseline panes match the full-snapshot path exactly',
  JSON.stringify(base.panes) === JSON.stringify(currentWall()),
  `baseline=${ids(base.panes)} currentWall=${ids(currentWall())}`);

// EDS-03: A DELTA EMITS ONLY WHAT CHANGED. Holding the baseline cursor, a change
// to one pane comes back alone — the untouched pane is not re-sent.
const c0 = base.cursor;
pushFrame('p1', 'reading 6 sources');           // p1 moved; p2 did not
const d1 = wallDelta(c0);
h.check('EDS-03 delta since cursor carries only the changed pane',
  d1.baseline === false && ids(d1.panes).join(',') === 'p1' && d1.removed.length === 0,
  JSON.stringify({ baseline: d1.baseline, panes: ids(d1.panes), cursor: d1.cursor }));

// EDS-04: AN UNCHANGED POLL IS EMPTY BUT ADVANCES NOTHING. Nothing moved since
// the last delta, so the panes list is empty and the cursor is stable — this is
// the common case the channel exists to make cheap.
const d2 = wallDelta(d1.cursor);
h.check('EDS-04 a poll with nothing new returns an empty, non-baseline delta',
  d2.baseline === false && d2.panes.length === 0 && d2.removed.length === 0 && d2.cursor === d1.cursor,
  JSON.stringify({ panes: ids(d2.panes), cursor: d2.cursor }));

// EDS-05: A NEW PANE SHOWS UP IN THE NEXT DELTA. Opening work mid-stream reaches
// a client already subscribed, without a re-baseline.
openPane({ paneId: 'p3', kind: 'CODEGEN', title: 'writing the route' });
const d3 = wallDelta(d2.cursor);
h.check('EDS-05 a pane opened after the cursor appears in the delta',
  d3.baseline === false && ids(d3.panes).join(',') === 'p3',
  JSON.stringify({ panes: ids(d3.panes) }));

// EDS-06: A REMOVAL IS RETRACTED VIA `removed`. A pane evicted after the caller's
// cursor is reported as gone, so a client can drop it — the delta channel does
// not silently leave a stale pane on the wall.
resetWall();
openPane({ paneId: 'old', kind: 'RETRIEVAL', title: 'finished work', now: () => new Date(T0) });
settlePane('old', 'DONE', undefined, () => new Date(T0));
const beforeEvict = wallDelta();                 // cursor while 'old' is still up
// Eleven minutes on, past SETTLED_RETENTION_MS — opening a new pane sweeps 'old'.
openPane({ paneId: 'fresh', kind: 'RENDER', title: 'new work', now: () => new Date(T0 + 11 * 60_000) });
const d4 = wallDelta(beforeEvict.cursor);
h.check('EDS-06 an evicted pane is reported in removed and the newcomer in panes',
  d4.removed.includes('old') && ids(d4.panes).join(',') === 'fresh' && !currentWall().some((p) => p.paneId === 'old'),
  JSON.stringify({ panes: ids(d4.panes), removed: d4.removed }));

// EDS-07: A FRESH SUBSCRIBER AFTER A REMOVAL SEES CURRENT TRUTH. The baseline for
// a cursorless caller reflects the eviction — it shows 'fresh', never the gone
// 'old', and reports nothing as removed (there is no prior state to reconcile).
const base2 = wallDelta();
h.check('EDS-07 a new subscriber baseline reflects the eviction, with no removed list',
  base2.baseline === true && ids(base2.panes).join(',') === 'fresh' && base2.removed.length === 0,
  JSON.stringify({ baseline: base2.baseline, panes: ids(base2.panes), removed: base2.removed }));

// EDS-08: AN INVALID OR ZERO CURSOR FALLS BACK TO A BASELINE. cursor 0, negatives
// and non-finite inputs cannot address any revision, so they are treated as "I
// hold nothing" rather than producing an empty (and therefore blank) diff.
const zero = wallDelta(0);
const negative = wallDelta(-5);
const nan = wallDelta(Number.NaN);
h.check('EDS-08 cursor 0 / negative / NaN → baseline, never an empty diff',
  zero.baseline === true && negative.baseline === true && nan.baseline === true &&
  ids(zero.panes).join(',') === 'fresh',
  JSON.stringify({ zero: zero.baseline, negative: negative.baseline, nan: nan.baseline }));

// EDS-09: A CURSOR OLDER THAN THE TOMBSTONE LOG DEGRADES TO A BASELINE. Once
// enough removals have aged out of the bounded log, an ancient cursor can no
// longer be told which panes vanished — so it is given a baseline (which cannot
// be stale) instead of a diff missing its retractions. Generate well over the
// tombstone bound of removals by cycling far past MAX_PANES.
resetWall();
for (let i = 0; i < MAX_PANES * 20; i += 1) {
  openPane({ paneId: `z${i}`, kind: 'RENDER', title: `z${i}`, now: () => new Date(T0) });
  settlePane(`z${i}`, 'DONE', undefined, () => new Date(T0));
}
const ancient = wallDelta(1);                    // a cursor from the very beginning
h.check('EDS-09 a cursor below the forgotten-removal horizon degrades to a baseline',
  ancient.baseline === true && ancient.panes.length === currentWall().length,
  JSON.stringify({ baseline: ancient.baseline, panes: ancient.panes.length, wall: currentWall().length }));

// EDS-10: THE SNAPSHOT PATH IS UNTOUCHED BY THE DELTA CHANNEL. Reading a delta is
// pure — it must not mutate the wall, so currentWall is identical before and
// after a delta read.
const snapshotBefore = JSON.stringify(currentWall());
wallDelta(2);
wallDelta();
const snapshotAfter = JSON.stringify(currentWall());
h.check('EDS-10 reading deltas does not mutate the wall (snapshot path unchanged)',
  snapshotBefore === snapshotAfter, `equal=${snapshotBefore === snapshotAfter}`);

h.finish();
