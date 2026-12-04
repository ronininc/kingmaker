#!/usr/bin/env tsx
// SESSION-LOAD TRACKER — the live counter feeding intent-fusion's SESSION_LOAD channel.
// The invariants: counts are windowed (recent density), the continuous-stretch clock is
// tracked SEPARATELY so a long stretch survives the count window, a real break restarts
// the stretch, idle zeroes it, and it never throws into a turn. Deterministic via an
// injected clock.

import assert from 'node:assert/strict';
import { recordTurn, computeSessionLoad, __resetSessionLoad } from '../../server/src/runtime/perception/session-load-tracker.ts';
import { fuseIntent } from '../../server/src/runtime/perception/intent-fusion.ts';

let passed = 0;
function check(label: string, cond: boolean): void { assert.ok(cond, label); console.log(`PASS ${label}`); passed += 1; }

const MIN = 60_000;
const KEY = 'tenant-a␟session-1';

__resetSessionLoad();

// Unknown session → zeros.
const zero = computeSessionLoad('nope', 0);
check('SLT-01 unknown session → zeros', zero.turnsInWindow === 0 && zero.highStakesInWindow === 0 && zero.continuousMinutes === 0 && zero.windowMinutes === 30);

// Count turns + high-stakes within the window.
let t = 1_000_000_000_000;
recordTurn({ key: KEY, highStakes: false, now: t });
recordTurn({ key: KEY, highStakes: true, now: t + 2 * MIN });
recordTurn({ key: KEY, highStakes: true, now: t + 4 * MIN });
const load1 = computeSessionLoad(KEY, t + 5 * MIN);
check('SLT-02 turnsInWindow counts recent turns', load1.turnsInWindow === 3);
check('SLT-03 highStakesInWindow counts high-stakes', load1.highStakesInWindow === 2);
check('SLT-04 continuousMinutes accrues within a stretch', Math.round(load1.continuousMinutes) === 5);

// Old marks fall out of the 30-min COUNT window.
const load2 = computeSessionLoad(KEY, t + 45 * MIN); // now idle > break gap too
check('SLT-05 marks older than 30 min drop from counts', load2.turnsInWindow === 0 && load2.highStakesInWindow === 0);
check('SLT-06 idle longer than the break gap → continuous stretch resets to 0', load2.continuousMinutes === 0);

// A real break (gap > 8 min) restarts the stretch clock.
__resetSessionLoad();
let b = 2_000_000_000_000;
recordTurn({ key: KEY, highStakes: false, now: b });
recordTurn({ key: KEY, highStakes: false, now: b + 20 * MIN }); // 20-min gap = a break
const afterBreak = computeSessionLoad(KEY, b + 22 * MIN);
check('SLT-07 a break restarts the stretch (≈2 min, not 22)', Math.round(afterBreak.continuousMinutes) === 2);

// The two-clock invariant: a 90-min unbroken stretch survives the 30-min count window.
__resetSessionLoad();
let s = 3_000_000_000_000;
for (let m = 0; m <= 90; m += 5) recordTurn({ key: KEY, highStakes: false, now: s + m * MIN }); // gaps of 5 min < break
const long = computeSessionLoad(KEY, s + 90 * MIN);
check('SLT-08a 90-min stretch is visible on the continuous clock', Math.round(long.continuousMinutes) === 90);
check('SLT-08b but counts stay windowed to ~30 min', long.turnsInWindow <= 7 && long.turnsInWindow >= 6);

// Integration: a heavy stretch drives intent-fusion to load≥0.6 and a lint-clean nudge.
const reading = fuseIntent({ text: 'ok next', sessionLoad: long });
check('SLT-09a heavy live load raises fused load', reading.load >= 0.6);
check('SLT-09b heavy live load surfaces a wellbeing nudge', typeof reading.wellbeingNudge === 'string' && reading.wellbeingNudge!.length > 0);

// Robustness: an empty key never throws and never records.
__resetSessionLoad();
let threw = false;
try { recordTurn({ key: '', highStakes: true, now: 1 }); } catch { threw = true; }
check('SLT-10 empty key is a safe no-op (never throws)', threw === false && computeSessionLoad('', 2).turnsInWindow === 0);

// Reset clears state.
__resetSessionLoad();
check('SLT-11 reset clears sessions', computeSessionLoad(KEY, s + 90 * MIN).turnsInWindow === 0);

console.log(`\nsession-load-tracker ${passed}/${passed}`);
