#!/usr/bin/env tsx
// IS IT A FEED, OR A CARD ARRIVING LATE?
//
// The distinction this suite exists to protect: a live feed publishes DURING the
// work, an evidence card is assembled after it. Both look identical once the turn
// is over, which is exactly how the old surface passed for working — the operator
// only noticed because the minutes in between were blank.
//
// So these cases pin the properties that a card would fail: events exist before a
// turn finishes, they keep arriving after it returns (a detached render owns the
// GPU for minutes), a subscriber joining mid-work still sees what already
// happened, and a turn that DIES still says so — the case with no evidence to
// build a card from at all.

import assert from 'node:assert/strict';
import {
  publishTurnEvent, subscribeTurnFeed, subscribeTenantTurnFeed, registerTurnConversation, recentTurnEvents,
  __resetTurnFeed, __turnFeedSubscriberCount,
} from '../../server/src/runtime/turn-feed.js';

async function main(): Promise<void> {
  let passed = 0;
  __resetTurnFeed();

  // TF-01: a subscriber receives events as they are published, in order.
  const seen: string[] = [];
  const stop = subscribeTurnFeed('c1', (e) => seen.push(`${e.phase}:${e.detail}`));
  publishTurnEvent('c1', 'heard', 'add a lead');
  publishTurnEvent('c1', 'routed', 'Routed to crm', { engine: 'crm' });
  publishTurnEvent('c1', 'asked', 'What is the number?', { engine: 'crm' });
  assert.deepEqual(seen, ['heard:add a lead', 'routed:Routed to crm', 'asked:What is the number?']);
  console.log('PASS TF-01 events reach a live subscriber in publish order');
  passed += 1;

  // TF-02: THE POINT OF THE WHOLE THING. Work that continues after the turn
  // returns keeps reporting. A card is written once; this is not.
  publishTurnEvent('c1', 'executed', 'Rendered sunday roast', { engine: 'showcase' });
  publishTurnEvent('c1', 'executed', 'Rendered fish and chips', { engine: 'showcase' });
  assert.equal(seen.filter((s) => s.startsWith('executed:')).length, 2);
  console.log('PASS TF-02 events published after the turn returned still reach the feed');
  passed += 1;

  // TF-03: the engine is on the event, not inferred from the words. This is the
  // fact the operator said they had no way to see.
  const engines = recentTurnEvents('c1').map((e) => e.engine);
  assert.ok(engines.includes('crm'), 'crm never appeared as an engine on the feed');
  assert.ok(engines.includes('showcase'), 'showcase never appeared as an engine on the feed');
  console.log('PASS TF-03 each line carries the engine it is about');
  passed += 1;

  // TF-04: a surface connecting mid-work replays what it missed, so it is not
  // blank until the next event — which on a long render could be a minute away.
  const late: number[] = [];
  const stopLate = subscribeTurnFeed('c1', (e) => late.push(e.seq));
  const replay = recentTurnEvents('c1');
  assert.ok(replay.length >= 5, `replay too short: ${replay.length}`);
  publishTurnEvent('c1', 'answered', 'Done');
  assert.equal(late.length, 1, 'a late subscriber must receive only NEW events, replay comes from the snapshot');
  stopLate();
  console.log('PASS TF-04 a late subscriber replays history and then streams');
  passed += 1;

  // TF-05: unsubscribing actually detaches — a closed tab must not keep a handler
  // alive for the life of the process.
  stop();
  assert.equal(__turnFeedSubscriberCount('c1'), 0, 'a handler survived unsubscribe');
  const before = seen.length;
  publishTurnEvent('c1', 'answered', 'after unsubscribe');
  assert.equal(seen.length, before, 'an unsubscribed handler still fired');
  console.log('PASS TF-05 unsubscribe detaches the handler and drops the key');
  passed += 1;

  // TF-06: conversations are separate. The feed carries what was said and what
  // ran, so leaking it across conversations is the wrong kind of bug to have.
  __resetTurnFeed();
  const a: string[] = []; const b: string[] = [];
  const stopA = subscribeTurnFeed('conv-a', (e) => a.push(e.detail));
  const stopB = subscribeTurnFeed('conv-b', (e) => b.push(e.detail));
  publishTurnEvent('conv-a', 'heard', 'only for a');
  assert.deepEqual(a, ['only for a']);
  assert.deepEqual(b, []);
  stopA(); stopB();
  console.log('PASS TF-06 one conversation never sees another conversation activity');
  passed += 1;

  // TF-07: A SUBSCRIBER THAT THROWS MUST NOT BREAK THE TURN. Observation does not
  // get to take down the thing being observed, nor block the other watchers.
  __resetTurnFeed();
  const survivors: string[] = [];
  subscribeTurnFeed('c2', () => { throw new Error('a broken surface'); });
  subscribeTurnFeed('c2', (e) => survivors.push(e.detail));
  assert.doesNotThrow(() => publishTurnEvent('c2', 'heard', 'still delivered'));
  assert.deepEqual(survivors, ['still delivered']);
  console.log('PASS TF-07 a throwing subscriber neither breaks publish nor starves the others');
  passed += 1;

  // TF-08: bounded. A feed that grows forever is a memory leak with a dashboard.
  __resetTurnFeed();
  for (let i = 0; i < 260; i += 1) publishTurnEvent('c3', 'heard', `line ${i}`);
  const kept = recentTurnEvents('c3');
  assert.ok(kept.length <= 200, `retention unbounded: ${kept.length}`);
  assert.equal(kept.at(-1)?.detail, 'line 259', 'the newest event was dropped instead of the oldest');
  console.log('PASS TF-08 retention is bounded and keeps the newest, not the oldest');
  passed += 1;

  // TF-09: an empty conversation id is not a bucket. Publishing into '' would
  // pool unrelated turns together under one key.
  __resetTurnFeed();
  assert.equal(publishTurnEvent('', 'heard', 'nowhere'), null);
  assert.deepEqual(recentTurnEvents(''), []);
  console.log('PASS TF-09 an empty conversation id publishes nowhere');
  passed += 1;

  // TF-10: the activation stream is tenant-wide but never cross-tenant.
  __resetTurnFeed();
  const tenantA: string[] = []; const tenantB: string[] = [];
  const offTenantA = subscribeTenantTurnFeed('tenant-a', (e) => tenantA.push(e.detail));
  const offTenantB = subscribeTenantTurnFeed('tenant-b', (e) => tenantB.push(e.detail));
  registerTurnConversation('conv-a', 'tenant-a');
  publishTurnEvent('conv-a', 'executing', 'CodeGen running', { engine: 'codegen' });
  assert.deepEqual(tenantA, ['CodeGen running']);
  assert.deepEqual(tenantB, []);
  offTenantA(); offTenantB();
  console.log('PASS TF-10 tenant activation stream receives its graph only');
  passed += 1;

  // TF-11: an over-long conversationId is NEVER used as a map key (Codex 3827697479).
  // /api/conversation/turn is guest-reachable and its 2 MB JSON limit let a caller send a
  // nearly-2 MB conversationId; with up to 2000 such keys retained, that is gigabytes of key
  // data — a memory-exhaustion DoS. A real conversationId is a short token, so anything past the
  // cap is rejected: register/publish no-op and no buffer, owner, subscriber, or tenant link is
  // ever created under it. Pre-fix (String().trim() with no length cap) the giant id was a live
  // key and the publish below reached the tenant subscriber.
  __resetTurnFeed();
  const overlongSeen: string[] = [];
  const offOverlong = subscribeTenantTurnFeed('tenant-huge', (e) => overlongSeen.push(e.detail));
  const hugeId = 'x'.repeat(50_000); // far past the 200-char cap
  registerTurnConversation(hugeId, 'tenant-huge');
  const published = publishTurnEvent(hugeId, 'executing', 'should be dropped', { engine: 'codegen' });
  assert.equal(published, null, 'publishing under an over-long conversationId is dropped (returns null)');
  assert.deepEqual(overlongSeen, [], 'no event fans out to the tenant under an over-long id');
  assert.deepEqual(recentTurnEvents(hugeId), [], 'no buffer is retained under an over-long id');
  offOverlong();
  // A normal-length id still works (the cap does not reject legitimate ids).
  const okSeen: string[] = [];
  const offOk = subscribeTenantTurnFeed('tenant-ok', (e) => okSeen.push(e.detail));
  registerTurnConversation('conv-normal', 'tenant-ok');
  publishTurnEvent('conv-normal', 'executing', 'kept', { engine: 'codegen' });
  assert.deepEqual(okSeen, ['kept'], 'a normal-length conversationId still publishes');
  offOk();
  console.log('PASS TF-11 an over-long conversationId is rejected as a map key; normal ids still work');
  passed += 1;

  console.log(`\nturn-feed ${passed}/11`);
  if (passed !== 11) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
