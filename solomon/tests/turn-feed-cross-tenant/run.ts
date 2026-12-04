#!/usr/bin/env tsx
// CROSS-TENANT ISOLATION IS STRUCTURAL — BY KEYING, NOT BY OWNERSHIP.  (#127 redesign)
//
// The previous assertion drove the BARE (untenanted) publish API — publishTurnEvent(id)
// with no tenant + registerTurnConversation(id, tenant) — and demanded first-come
// "claim-once" ownership on it. That property is only satisfiable by a pre-claim
// live-feed DoS: an attacker who pre-registers a guessed conversationId becomes its
// "owner", so the real operator's own bare `heard`/routing publishes are then dropped,
// permanently locking them out of their own feed. The runtime correctly refuses to
// ship that DoS, so the old test stayed honestly red. See #127.
//
// The guarantee production actually relies on is STRUCTURAL: every write is keyed
// `${tenantId}␟${conversationId}` (turn-feed.ts feedKey). A foreign tenant publishing
// to the SAME conversationId lands in its OWN namespace and can never reach — or evict —
// the victim's. This suite pins THAT invariant, on the explicit-tenant API production
// uses, and proves the anti-DoS property the old design violated: a flood from tenant B
// cannot touch tenant A's feed and never locks A out. No ownership race, no drop, no DoS.

import assert from 'node:assert/strict';
import {
  publishTurnEvent, recentTurnEventsForTenant, subscribeTenantTurnFeed, __resetTurnFeed,
} from '../../server/src/runtime/turn-feed.js';

async function main(): Promise<void> {
  let passed = 0;
  __resetTurnFeed();

  // XT-01: two tenants publish to the SAME conversationId. Each event lands ONLY in its
  // own tenant-namespaced buffer — isolation by construction, no ownership contest.
  publishTurnEvent('conv-x', 'heard', 'A private transcript', { tenantId: 'tenant-a', engine: 'crm' });
  publishTurnEvent('conv-x', 'heard', 'B secret transcript', { tenantId: 'tenant-b', engine: 'crm' });
  assert.deepEqual(recentTurnEventsForTenant('conv-x', 'tenant-a').map((e) => e.detail),
    ['A private transcript'], "tenant B leaked into tenant A's buffer");
  assert.deepEqual(recentTurnEventsForTenant('conv-x', 'tenant-b').map((e) => e.detail),
    ['B secret transcript'], "tenant A leaked into tenant B's buffer");
  console.log('PASS XT-01 same conversationId, two tenants → each event isolated to its own (tenant,id) namespace');
  passed += 1;

  // XT-02: activation streams are isolated too — a tenant-scoped subscription only ever
  // receives its own tenant namespace, never the other tenant's.
  __resetTurnFeed();
  const aStream: string[] = []; const bStream: string[] = [];
  const offA = subscribeTenantTurnFeed('tenant-a', (e) => aStream.push(e.detail));
  const offB = subscribeTenantTurnFeed('tenant-b', (e) => bStream.push(e.detail));
  publishTurnEvent('conv-y', 'executing', 'A work', { tenantId: 'tenant-a', engine: 'codegen' });
  publishTurnEvent('conv-y', 'executing', 'B work', { tenantId: 'tenant-b', engine: 'codegen' });
  assert.deepEqual(aStream, ['A work'], "tenant A's stream saw another tenant's event");
  assert.deepEqual(bStream, ['B work'], "tenant B's stream saw another tenant's event");
  offA(); offB();
  console.log('PASS XT-02 tenant-scoped subscriptions only receive their own tenant namespace');
  passed += 1;

  // XT-03 (the anti-DoS property the old claim-once design VIOLATED): a foreign tenant B
  // floods the SAME conversationId. Tenant A's feed is untouched and A is NEVER locked
  // out — it keeps publishing and reading its own buffer. There is no first-come ownership
  // to pre-claim, so there is no denial-of-service.
  __resetTurnFeed();
  assert.ok(publishTurnEvent('conv-z', 'heard', 'A first', { tenantId: 'tenant-a' }),
    'the real operator must be able to publish');
  for (let i = 0; i < 500; i += 1) {
    publishTurnEvent('conv-z', 'heard', `B flood ${i}`, { tenantId: 'tenant-b' });
  }
  const aAfterFlood = publishTurnEvent('conv-z', 'answered', 'A second', { tenantId: 'tenant-a' });
  assert.ok(aAfterFlood, 'the real operator must STILL publish after a foreign flood (no lock-out = no DoS)');
  assert.deepEqual(recentTurnEventsForTenant('conv-z', 'tenant-a').map((e) => e.detail),
    ['A first', 'A second'], "tenant A's feed was evicted or polluted by tenant B's flood");
  console.log('PASS XT-03 a foreign-tenant flood cannot evict or lock out the owner — no pre-claim DoS');
  passed += 1;

  console.log(`\nturn-feed-cross-tenant ${passed}/3`);
  if (passed !== 3) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
