#!/usr/bin/env tsx
// Proves the comms morning-loop state map is BOUNDED (Codex Wave 11 finding 3826913025). The /api/comms
// /briefing route lets a client supply a fresh conversationId per call; each distinct id created an entry in
// the process-wide `loops` map (via loopPhase/startMorningBriefing) that was never removed — and every entry
// holds the prioritized inbox + message snippets, so normal long-lived use (or a caller cycling IDs) grew
// memory and retained operator mail for the server's lifetime. The fix evicts idle entries past a TTL and,
// as a hard cap, drops the least-recently-used once the map exceeds the limit.
//
// Env is set BEFORE import so the module reads the small cap. Idle TTL is set high so ONLY the LRU cap fires
// here (deterministic); the idle path shares the same evictStaleLoops routine.
process.env.SOLOMON_COMMS_LOOP_MAX = '5';
process.env.SOLOMON_COMMS_LOOP_IDLE_MS = '3600000';

import assert from 'node:assert/strict';

async function main(): Promise<void> {
  const { startMorningBriefing, loopPhase, __loopStateCountForTests, __resetMorningLoopForTests } =
    await import('../../server/src/runtime/comms-morning-loop.js');
  const emptyInbox = { items: [], counts: { high: 0, medium: 0, low: 0, total: 0, unread: 0 } };

  __resetMorningLoopForTests();
  // Ten distinct conversations, each briefed (phase 'briefed'). With a cap of 5, the map must never hold
  // more than 5 — pre-fix it held all 10 (and forever).
  for (let i = 0; i < 10; i += 1) {
    const step = startMorningBriefing('tenant-A', `conv-${i}`, emptyInbox);
    assert.equal(step.phase, 'briefed', `conv-${i} was briefed`);
  }
  assert.ok(__loopStateCountForTests() <= 5, `the loop map is bounded to the cap — got ${__loopStateCountForTests()} (pre-fix: 10, unbounded)`);
  console.log(`PASS the loop-state map is bounded (${__loopStateCountForTests()} <= 5) after 10 distinct conversations`);

  // LRU: the newest conversation survived; the oldest was evicted (so a re-read starts fresh at 'idle',
  // NOT the 'briefed' state it briefly held). This proves the eviction drops least-recently-used, not random.
  assert.equal(loopPhase('tenant-A', 'conv-9'), 'briefed', 'the most-recent conversation survived eviction');
  assert.equal(loopPhase('tenant-A', 'conv-0'), 'idle', 'the oldest conversation was evicted (its retained inbox is gone)');
  console.log('PASS LRU eviction: newest survives, oldest (with its retained mail) is evicted');

  __resetMorningLoopForTests();
  console.log('\ncomms-loop-eviction PASS');
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
