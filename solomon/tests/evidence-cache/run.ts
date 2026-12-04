#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import {
  isCacheable,
  cacheKey,
  describeAge,
  EvidenceCache,
  ProviderPoliteness,
  DEFAULT_TTL_MS,
  MIN_SEARCH_INTERVAL_MS,
  BASE_PENALTY_MS,
} from '../../server/src/intelligence/evidence-cache.js';

// Two problems, one module. Every grounded answer costs a search plus a fetch
// per source, so repeating a question pays twice — and hammering a search engine
// that answers keyless requests as a courtesy gets Solomon blocked, at which
// point the whole answer lane silently falls back to the canned template.
//
// The dangerous half is staleness: serving stored evidence as if it were read
// just now is a lie, and a confidently stale price is worse than a slow fresh one.

function main(): void {
  let passed = 0;

  // ── Volatility ─────────────────────────────────────────────────────────────

  // EC-01: THE FAIL-CLOSED RULE. Anything about the present moment must never be
  // served from cache. This is the direction that must not be got wrong.
  for (const query of [
    'what is bitcoin trading at',
    'what is the price of gold today',
    'what is the weather tomorrow',
    'latest news on tariffs',
    'is the mini pc in stock',
    'what is the exchange rate right now',
    'current shipping lead time from china',
    'best selling products 2026',
    // Plurals are volatile too (evidence-cache.ts VOLATILE_MARKERS: "which STOCKS have been bullish" slipped
    // past /\bstock\b/), so a PRICES question is a present-moment question and is never cached.
    'should I raise prices at my restaurant',
    'which stocks have been bullish',
    'how did markets do over the last two weeks',
  ]) {
    const verdict = isCacheable(query);
    assert.equal(verdict.cacheable, false, `"${query}" must NOT be cacheable — got ${verdict.reason}`);
    assert.ok(verdict.reason.length > 20, 'the refusal must explain itself');
  }
  console.log('PASS EC-01 time-sensitive questions are never cached — prices, stock, weather, news, dated queries');
  passed += 1;

  // EC-02: stable general knowledge IS cacheable, or the cache is pointless.
  for (const query of [
    'what is a good gross margin for dropshipping',
    'how do I structure a menu',
    'what does gross margin mean',
    'should I add a second location for my restaurant',
  ]) {
    assert.equal(isCacheable(query).cacheable, true, `"${query}" should be cacheable`);
  }
  console.log('PASS EC-02 stable general-knowledge questions are cacheable, so the cache is not inert');
  passed += 1;

  // EC-03: the same question in different words or order is ONE entry.
  assert.equal(cacheKey('Should I raise prices?'), cacheKey('should i raise prices'));
  assert.equal(cacheKey('raise prices should i'), cacheKey('should i raise prices'), 'word order must not create a second entry');
  assert.notEqual(cacheKey('should i raise prices'), cacheKey('should i lower prices'));
  console.log('PASS EC-03 punctuation, case and word order collapse to one key; different questions do not');
  passed += 1;

  // ── The cache ──────────────────────────────────────────────────────────────

  // EC-04: a stored answer is returned with its AGE, not silently.
  let clock = 1_000_000;
  const cache = new EvidenceCache<string>(200, DEFAULT_TTL_MS, () => clock);
  assert.equal(cache.get('what is gross margin').hit, false);
  const stored = cache.set('what is gross margin', 'ANSWER');
  assert.equal(stored.stored, true);
  clock += 90 * 60 * 1000; // 90 minutes later
  const hit = cache.get('what is gross margin');
  assert.equal(hit.hit, true);
  if (hit.hit) {
    assert.equal(hit.value, 'ANSWER');
    assert.equal(hit.ageMs, 90 * 60 * 1000, 'the age must be the real elapsed time');
    assert.equal(describeAge(hit.ageMs), 'read 1 hour ago');
  }
  console.log('PASS EC-04 a cached answer is returned with the true age of its evidence');
  passed += 1;

  // EC-05: a volatile question is REFUSED storage, so it can never be served stale.
  const refused = cache.set('what is bitcoin trading at today', 'STALE PRICE');
  assert.equal(refused.stored, false);
  assert.match(refused.reason, /present moment/i);
  assert.equal(cache.get('what is bitcoin trading at today').hit, false, 'a volatile answer must never be retrievable');
  assert.equal(cache.stats().skipped, 1);
  console.log('PASS EC-05 a volatile question is refused storage entirely — it cannot be served stale later');
  passed += 1;

  // EC-06: an expired entry is DROPPED, not served with a warning. An answer past
  // its own freshness window is not an answer.
  clock += DEFAULT_TTL_MS;
  assert.equal(cache.get('what is gross margin').hit, false, 'an expired entry must not be served');
  console.log(`PASS EC-06 entries past their ${DEFAULT_TTL_MS / 3_600_000}h window are dropped rather than served with a caveat`);
  passed += 1;

  // EC-07: the cache is bounded, so it cannot grow without limit on an 8GB box.
  const small = new EvidenceCache<string>(3, DEFAULT_TTL_MS, () => clock);
  for (const q of ['what is alpha', 'what is beta', 'what is gamma', 'what is delta']) { small.set(q, q); clock += 1000; }
  assert.equal(small.size(), 3, 'the cache must stay within its bound');
  assert.equal(small.get('what is alpha').hit, false, 'the oldest entry is evicted first');
  assert.equal(small.get('what is delta').hit, true, 'the newest entry survives');
  console.log('PASS EC-07 the cache is bounded and evicts oldest-first, so it cannot grow without limit');
  passed += 1;

  // ── Provider politeness ────────────────────────────────────────────────────

  // EC-08: calls to one provider are spaced. Hammering is how access is lost.
  let pclock = 5_000_000;
  const polite = new ProviderPoliteness(() => pclock);
  assert.equal(polite.waitFor('ddg'), 0, 'the first call is immediate');
  polite.recordCall('ddg');
  assert.equal(polite.waitFor('ddg'), MIN_SEARCH_INTERVAL_MS, 'an immediate second call must wait');
  pclock += MIN_SEARCH_INTERVAL_MS;
  assert.equal(polite.waitFor('ddg'), 0, 'after the interval it may proceed');
  console.log(`PASS EC-08 calls to one provider are spaced ≥${MIN_SEARCH_INTERVAL_MS}ms apart`);
  passed += 1;

  // EC-09: THE FUSE. A provider that refuses us is put in a penalty box and
  // SKIPPED, not retried — retrying through a block is how it becomes permanent.
  const penalty = polite.recordRejection('ddg');
  assert.equal(penalty, BASE_PENALTY_MS);
  assert.equal(polite.isBlocked('ddg'), true, 'a rejecting provider must be skipped entirely');
  assert.ok(polite.waitFor('ddg') > MIN_SEARCH_INTERVAL_MS, 'a penalty dominates the routine interval');
  // Repeat offences double the penalty.
  pclock += BASE_PENALTY_MS + 1;
  assert.equal(polite.isBlocked('ddg'), false, 'the penalty expires');
  const second = polite.recordRejection('ddg');
  assert.equal(second, BASE_PENALTY_MS * 2, 'a repeat rejection doubles the backoff');
  console.log(`PASS EC-09 a rejecting provider is skipped and backs off, doubling on repeat (${BASE_PENALTY_MS}ms → ${second}ms)`);
  passed += 1;

  // EC-10: other providers are UNAFFECTED by one provider's block — that is the
  // whole point of having more than one.
  assert.equal(polite.isBlocked('marginalia'), false);
  assert.equal(polite.waitFor('marginalia'), 0);
  // And a success forgives the history, so one bad afternoon is not permanent.
  polite.recordSuccess('ddg');
  assert.equal(polite.isBlocked('ddg'), false);
  assert.equal(polite.recordRejection('ddg'), BASE_PENALTY_MS, 'the penalty resets after a success');
  console.log('PASS EC-10 one blocked provider does not affect the others, and a success clears its history');
  passed += 1;

  // EC-11: age wording is honest at every scale.
  assert.equal(describeAge(30_000), 'read moments ago');
  assert.equal(describeAge(60_000), 'read 1 minute ago');
  assert.equal(describeAge(25 * 60_000), 'read 25 minutes ago');
  assert.equal(describeAge(3 * 3_600_000), 'read 3 hours ago');
  console.log('PASS EC-11 evidence age is described honestly from moments to hours');
  passed += 1;

  console.log(`evidence cache PASS (${passed}/11)`);
}

main();
