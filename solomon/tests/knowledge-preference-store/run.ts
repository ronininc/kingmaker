import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'solomon-knowledge-preference-'));

async function main() {
  const [{ closeNodeDbs }, store] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/knowledge-preference-store.js'),
  ]);

  const tenantId = 'kp-test-tenant';

  // 1. Write a fact and a preference on DIFFERENT keys.
  store.writeFact({ tenantId, key: 'timezone', value: 'UTC', confidence: 0.6, source: 'device-locale', updatedAt: '2026-01-01T00:00:00.000Z' });
  store.writePreference({ tenantId, key: 'ui.theme', value: 'dark', confidence: 1, source: 'explicit-setting', updatedAt: '2026-01-01T00:00:00.000Z' });

  // 2. Write a CONFLICTING fact and preference on the SAME key: an inferred fact
  //    says UTC, an explicit preference says America/New_York, and the preference
  //    was recorded EARLIER than the fact — so a naive "latest write wins" rule
  //    would pick the fact. mergeSpecs must still pick the preference.
  store.writeFact({ tenantId, key: 'preferred_timezone', value: 'UTC', confidence: 0.55, source: 'inferred-from-ip', updatedAt: '2026-02-01T00:00:00.000Z' });
  store.writePreference({ tenantId, key: 'preferred_timezone', value: 'America/New_York', confidence: 0.95, source: 'explicit-setting', updatedAt: '2026-01-15T00:00:00.000Z' });

  // 3. RELOAD/REOPEN: close every cached per-node SQLite handle so the next read
  //    must hit disk fresh — proves real persistence, not an in-memory echo.
  closeNodeDbs();

  // 4. Read back the two independent, non-conflicting records after reopen.
  const readTimezoneFact = store.readFact(tenantId, 'timezone');
  const readThemePreference = store.readPreference(tenantId, 'ui.theme');
  assert.ok(readTimezoneFact, 'fact must survive a store reopen');
  assert.equal(readTimezoneFact.value, 'UTC');
  assert.equal(readTimezoneFact.kind, 'fact');
  assert.ok(readThemePreference, 'preference must survive a store reopen');
  assert.equal(readThemePreference.value, 'dark');
  assert.equal(readThemePreference.kind, 'preference');

  // 5. Read back the conflicting pair after reopen and resolve with mergeSpecs.
  const conflictingSpecs = store.readSpecs(tenantId, 'preferred_timezone');
  assert.equal(conflictingSpecs.length, 2, 'both the conflicting fact and preference must persist under the same key');

  const mergedForward = store.mergeSpecs(conflictingSpecs);
  const mergedReversed = store.mergeSpecs([...conflictingSpecs].reverse());
  assert.equal(mergedForward.kind, 'preference', 'an explicit preference must outrank an inferred fact on conflict, even when written earlier');
  assert.equal(mergedForward.value, 'America/New_York');
  assert.deepEqual(mergedForward, mergedReversed, 'merge order must never change the resolved winner');

  // 6. readMergedSpec does the read+merge in one call, sourced straight from disk.
  const readMerged = store.readMergedSpec(tenantId, 'preferred_timezone');
  assert.deepEqual(readMerged, mergedForward);

  // 7. mergeSpecs is a pure function of its input set — reshuffle 20x and confirm.
  for (let i = 0; i < 20; i += 1) {
    const shuffled = [...conflictingSpecs].sort(() => Math.random() - 0.5);
    assert.deepEqual(store.mergeSpecs(shuffled), mergedForward, 'mergeSpecs must be order-independent on every shuffle');
  }

  // 8. A same-kind conflict (two facts on one key) must resolve by recency, not insertion order.
  store.writeFact({ tenantId, key: 'headcount', value: 10, confidence: 0.5, source: 'old-report', updatedAt: '2026-01-01T00:00:00.000Z' });
  const olderFact = store.readFact(tenantId, 'headcount');
  assert.ok(olderFact);
  const newerFact: typeof olderFact = { ...olderFact, value: 12, confidence: 0.5, source: 'new-report', updatedAt: '2026-03-01T00:00:00.000Z' };
  const sameKindMerge = store.mergeSpecs([olderFact, newerFact]);
  assert.equal(sameKindMerge.value, 12, 'within the same kind, the most recently updated spec must win');

  console.log('KNOWLEDGE-PREFERENCE-STORE: PASS — fact and preference round-trip through per-node SQLite reload; mergeSpecs resolves conflicts deterministically');
}

main().catch((error) => {
  console.error('KNOWLEDGE-PREFERENCE-STORE: FAIL', error);
  process.exitCode = 1;
});
