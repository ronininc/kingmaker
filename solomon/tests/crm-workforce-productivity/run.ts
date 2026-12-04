import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the workforce-productivity engine (the admin's real-time "who's working, who's not" dataset
// for any CRM we build). Pure over a synthetic event list with a fixed `now`, so recency-based status
// is deterministic. Confirms: active/idle/offline by last-event recency; a roster member with ZERO
// events still surfaces (offline, 0 — the "not working" signal); window + future events excluded;
// weighted score, per-active-hour rate, trend, working-first ordering, and team rollup; weights tunable.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const mod: any = await import(join(root, 'server/src/runtime/crm-workforce-productivity.ts'));
  const { computeWorkforceProductivity } = mod;

  const now = new Date('2026-09-19T12:00:00.000Z');
  const events = [
    // Ana — worked minutes ago → ACTIVE, across 3 distinct hours (2 today, 1 yesterday).
    { employeeId: 'ana', employeeName: 'Ana', kind: 'note_filed', occurredAt: '2026-09-19T11:55:00.000Z' },   // w3, today
    { employeeId: 'ana', employeeName: 'Ana', kind: 'lead_added', occurredAt: '2026-09-19T09:00:00.000Z' },   // w2, today
    { employeeId: 'ana', employeeName: 'Ana', kind: 'message_sent', occurredAt: '2026-09-18T10:00:00.000Z' }, // w2, in-window
    // Ben — last event 60 min ago → IDLE. Plus a FUTURE event that must be ignored.
    { employeeId: 'ben', employeeName: 'Ben', kind: 'deal_updated', occurredAt: '2026-09-19T11:00:00.000Z' },  // w4, today
    { employeeId: 'ben', employeeName: 'Ben', kind: 'message_sent', occurredAt: '2026-09-20T09:00:00.000Z' },  // FUTURE → excluded
    // Cara — last real work 3 days ago → OFFLINE. Plus an OUT-OF-WINDOW event that must be ignored.
    { employeeId: 'cara', employeeName: 'Cara', kind: 'message_sent', occurredAt: '2026-09-16T12:00:00.000Z' },// w2, in-window
    { employeeId: 'cara', employeeName: 'Cara', kind: 'lead_added', occurredAt: '2026-09-01T12:00:00.000Z' },  // 18d ago → excluded
  ];
  // Dan is on the roster but did NOTHING — must still show as offline, 0.
  const roster = [
    { employeeId: 'ana', employeeName: 'Ana' }, { employeeId: 'ben', employeeName: 'Ben' },
    { employeeId: 'cara', employeeName: 'Cara' }, { employeeId: 'dan', employeeName: 'Dan' },
  ];

  const ds = computeWorkforceProductivity(events, { now, roster });
  const by: Record<string, any> = Object.fromEntries(ds.employees.map((e: any) => [e.employeeId, e]));

  // ── status by recency ──
  assert.equal(by.ana.status, 'active', 'worked 5 min ago → active');
  assert.equal(by.ben.status, 'idle', 'worked 60 min ago → idle');
  assert.equal(by.cara.status, 'offline', 'worked 3 days ago → offline');
  assert.equal(by.dan.status, 'offline', 'no activity → offline');

  // ── the "who is NOT working" signal: a roster member with zero events still appears ──
  assert.ok(by.dan, 'a zero-activity roster member still surfaces');
  assert.equal(by.dan.weightedWindow, 0);
  assert.equal(by.dan.eventsToday, 0);
  assert.equal(by.dan.lastActiveAt, null);
  assert.equal(by.dan.minutesSinceActive, null);

  // ── window + future exclusion ──
  assert.equal(by.cara.weightedWindow, 2, 'the 18-day-old event is outside the 7-day window');
  assert.equal(by.ben.weightedWindow, 4, 'the future event is ignored');

  // ── weighted scores (note_filed 3 + lead_added 2 today; +message_sent 2 yesterday) ──
  assert.equal(by.ana.weightedToday, 5);
  assert.equal(by.ana.weightedWindow, 7);
  assert.equal(by.ana.eventsToday, 2);
  assert.equal(by.ana.byKind.note_filed, 1);
  assert.equal(by.ana.byKind.message_sent, 1);

  // ── rate = weighted work / distinct active hours (3 hours → 7/3) ──
  assert.equal(by.ana.ratePerActiveHour, 2.33);

  // ── trend: worked today, ~nothing prior → up ──
  assert.equal(by.ana.trend, 'up');

  // ── team rollup ──
  assert.equal(ds.team.totalEmployees, 4);
  assert.equal(ds.team.activeNow, 1);
  assert.equal(ds.team.idle, 1);
  assert.equal(ds.team.offline, 2);
  assert.equal(ds.team.eventsToday, 3, 'Ana 2 + Ben 1');
  assert.equal(ds.team.weightedToday, 9, 'Ana 5 + Ben 4');
  assert.equal(ds.team.weightedWindow, 13, 'Ana 7 + Ben 4 + Cara 2 + Dan 0');

  // ── ordering: working first (active → idle → offline), then most productive ──
  assert.deepEqual(ds.employees.map((e: any) => e.employeeId), ['ana', 'ben', 'cara', 'dan'],
    'active first, then idle, then offline by window score (Cara 2 > Dan 0)');

  // ── weights are tunable ──
  const boosted = computeWorkforceProductivity(events, { now, roster, weights: { note_filed: 10 } });
  const anaBoost = boosted.employees.find((e: any) => e.employeeId === 'ana');
  assert.equal(anaBoost.weightedToday, 12, 'note_filed reweighted 3→10 (10 + lead_added 2)');

  // ── custom thresholds: tighten "active" to 3 min → Ana (5 min) becomes idle ──
  const strict = computeWorkforceProductivity(events, { now, roster, thresholds: { activeMinutes: 3, idleMinutes: 120 } });
  assert.equal(strict.employees.find((e: any) => e.employeeId === 'ana').status, 'idle', 'tighter activeMinutes reclassifies');

  console.log('PASS crm-workforce-productivity — real-time who-is-working dataset: active/idle/offline by recency, zero-activity roster member surfaces (the not-working signal), window+future exclusion, weighted score + per-active-hour rate + trend, working-first ordering, team rollup, tunable weights + thresholds');
  console.log('\nALL PASS — an admin of any CRM we build gets an honest, activity-derived productivity dataset (no surveillance)');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
