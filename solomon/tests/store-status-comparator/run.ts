import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Readiness item A2 (no-keys slice): the store-status "is the money real" comparator now checks the
// store's OWN historical trend (sudden drop + stall) from baseline.recentRevenue, on top of the static
// floor — pure, additive, and non-breaking (a baseline with no history keeps floor-only behaviour).
// Hermetic: pure function, no DB, no network. (The other real-comparator sources — benchmark, the
// Google-Sheets targets doc [keyed], inventory — remain TODO and are not claimed here.)
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const mod: any = await import(join(root, 'server/src/runtime/store-status-aggregator.ts'));
  const { compareStoreConcerns } = mod;
  const R = (revenue: number) => ({ ok: true as const, revenue, currency: 'USD' });

  // ── floor check unchanged; no history → floor-only behaviour preserved ──
  assert.equal(compareStoreConcerns({ reading: R(500) }).length, 0, 'no baseline → no concern');
  assert.match(compareStoreConcerns({ reading: R(90), baseline: { revenueFloor: 100 } })[0], /below the stored baseline floor/, 'below floor flagged');
  assert.equal(compareStoreConcerns({ reading: R(150), baseline: { revenueFloor: 100 } }).length, 0, 'above floor, no history → clean');

  // ── (1a) sudden drop vs the prior read (default 25%) ──
  const drop = compareStoreConcerns({ reading: R(600), baseline: { recentRevenue: [1000, 1000] } });
  assert.ok(drop.some((c: string) => /down 40% from the prior read/.test(c)), 'a 40% drop is flagged with the percentage');
  // a shallow dip under the threshold is NOT flagged
  assert.equal(compareStoreConcerns({ reading: R(900), baseline: { recentRevenue: [1000] } }).filter((c: string) => /sudden drop/.test(c)).length, 0, '10% dip under the 25% default → not a drop concern');
  // a custom stricter threshold flags it
  assert.ok(compareStoreConcerns({ reading: R(900), baseline: { recentRevenue: [1000], dropThresholdPct: 5 } }).some((c: string) => /sudden drop/.test(c)), 'a 5% threshold flags a 10% dip');

  // ── (1b) stall: last two prior reads + current all flat ──
  const stall = compareStoreConcerns({ reading: R(1000), baseline: { recentRevenue: [1000, 1000] } });
  assert.ok(stall.some((c: string) => /stalled store/.test(c)), 'flat across 3 reads → stall flagged');
  // genuine growth is NOT a stall and NOT a drop
  assert.equal(compareStoreConcerns({ reading: R(1200), baseline: { recentRevenue: [1000, 1100] } }).length, 0, 'healthy growth → no concern');

  // ── non-breaking: a null/absent revenue never throws and floor still governs ──
  assert.doesNotThrow(() => compareStoreConcerns({ reading: { ok: false, reason: 'x' } as any, baseline: { recentRevenue: [1000, 1000] } }));

  console.log('PASS store-status-comparator — floor (unchanged) + own-history trend: sudden drop (default 25%, tunable) and stall detection from baseline.recentRevenue; healthy growth stays clean; additive + non-breaking');
  console.log('\nALL PASS — the "is the money real" comparator now reads the store\'s own trend, no keys');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
