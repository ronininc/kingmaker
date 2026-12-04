#!/usr/bin/env tsx
// GROUNDING-RECALL-PROVENANCE — a recalled answer is honestly labelled, and can be forced fresh.
//
// Operator: "retain what it learned and bring it up faster... but show me it was recalled, not
// fresh, and let me force a re-search." cacheReadEnabled gates whether the cache tiers are read
// (forceRefresh bypasses them); cacheServeMeta stamps the provenance tier ('memory' this session
// vs 'durable' across restarts) with a human age. These pin both behaviors.

import assert from 'node:assert/strict';
import { cacheReadEnabled, cacheServeMeta, looksLikeForceRefresh, looksLikeForgetCommand } from '../../server/src/intelligence/grounded-answer.js';

let passed = 0;
function check(label: string, cond: boolean): void {
  assert.ok(cond, `FAIL ${label}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

function main(): void {
  // Force-refresh bypasses the cache; a normal real run reads it; an injected search/fetcher run does not.
  check('GRP-01 a normal real run reads the cache', cacheReadEnabled({}) === true);
  check('GRP-02 forceRefresh bypasses BOTH cache tiers (search again)', cacheReadEnabled({ forceRefresh: true }) === false);
  check('GRP-03 an injected-search run never reads the cache', cacheReadEnabled({ search: async () => ({ hits: [], provider: 'x', tried: [] }) }) === false);
  check('GRP-04 an injected-fetcher run never reads the cache', cacheReadEnabled({ fetcher: async () => ({ ok: false, status: 0 } as never) }) === false);

  // Provenance: the tier is carried honestly, with a human age and the raw readAt.
  const mem = cacheServeMeta('memory', 5_000, 111);
  check('GRP-05 a same-session hit is tier=memory with a human age', mem.tier === 'memory' && mem.readAt === 111 && typeof mem.description === 'string' && mem.description.length > 0);
  const dur = cacheServeMeta('durable', 3 * 24 * 60 * 60 * 1000, 222);
  check('GRP-06 a cross-restart recall is tier=durable', dur.tier === 'durable' && dur.readAt === 222 && dur.ageMs === 3 * 24 * 60 * 60 * 1000);
  check('GRP-07 the two tiers are distinguishable (durable != memory)', dur.tier !== mem.tier);

  // Spoken "search again" is understood as a force-refresh; ordinary questions are not.
  for (const said of ['search again', 'look it up again', 'check that again', 'give me a fresh search', "don't use the cached answer", 'ignore the cache']) {
    check(`GRP force-refresh: "${said}"`, looksLikeForceRefresh(said) === true);
  }
  for (const said of ['what is the deepest lake', 'say that again', 'add a lead named Maria', 'build a dashboard']) {
    check(`GRP not force-refresh: "${said}"`, looksLikeForceRefresh(said) === false);
  }

  // Spoken "forget that / that's wrong" is understood as a forget (evict); questions are not.
  for (const said of ['forget what you learned about that', "that's wrong, forget it", 'unlearn that', 'that is outdated']) {
    check(`GRP forget-command: "${said}"`, looksLikeForgetCommand(said) === true);
  }
  for (const said of ['what is the deepest lake', 'why is that important', 'search again']) {
    check(`GRP not forget-command: "${said}"`, looksLikeForgetCommand(said) === false);
  }

  console.log(`\ngrounding-recall-provenance ${passed}/24`);
  if (passed !== 24) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== GROUNDING-RECALL-PROVENANCE: PASS ===');
}

main();
