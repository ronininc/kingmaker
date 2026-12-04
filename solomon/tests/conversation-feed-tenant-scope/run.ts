#!/usr/bin/env tsx
// Proves the per-conversation live feed cannot leak, inject, or be denied ACROSS TENANTS.
//
// ── WHY THIS IS STRUCTURAL NOW ───────────────────────────────────────────────
// The feed used to key every buffer, subscriber and owner tag on the client-supplied
// conversationId ALONE, then bolt on owner-tracking (claim-once buffer owner, foreign-owner
// teardown) to stop a hijacker FLIPPING who owns a shared buffer. That closed the flip, but
// left two holes open, because A and B still wrote to the same physical key:
//   • PRE-CLAIM  — B registers+publishes a guessable id BEFORE the victim A first publishes,
//                  becoming the owner, so A's later events are tagged to B and B reads them
//                  (and A is denied its own feed).
//   • INJECTION / DENIAL — B running a turn on A's id pushes events into A's shared buffer
//                  (read back as A's) and can flood A's own events out of the bounded tail.
//
// The fix namespaces the storage key by tenant: the effective key is `${tenant}␟${conversationId}`.
// Tenant B operating on conversationId X touches key `B␟X`; A's X is key `A␟X`. They are different
// buffers, different subscriber sets, different fan-out — so NO cross-tenant interaction is possible,
// by construction, and the owner-tag apparatus is no longer what carries the isolation. Every
// production publisher writes under its OWN request-bound tenant (passed explicitly), so the write
// namespace cannot be hijacked even by re-registering the id (the floodable registration map is only
// a fallback for the untenanted local path). Tested against the real turn-feed module.
import assert from 'node:assert/strict';

interface FeedEvent { seq: number; conversationId: string; phase: string; detail: string }

const results: { name: string; pass: boolean; detail: string }[] = [];
function check(name: string, pass: boolean, detail: string): void {
  results.push({ name, pass, detail });
  console.log(`  ${pass ? '✓' : '✗'} ${name}: ${detail}`);
}

async function main(): Promise<void> {
  const feed: any = await import('../../server/src/runtime/turn-feed.js');
  const {
    __resetTurnFeed, __turnFeedSubscriberCount,
    subscribeTenantScopedTurnFeed, subscribeTurnFeed, registerTurnConversation, publishTurnEvent,
    recentTurnEvents, recentTurnEventsForTenant,
  } = feed;
  const details = (events: FeedEvent[]): string[] => events.map((e) => e.detail);

  // ── A. The owner is unaffected: same-tenant snapshot + live delivery still work. ─────────────
  __resetTurnFeed();
  {
    const live: FeedEvent[] = [];
    registerTurnConversation('conv-mine', 'tenant-a');
    subscribeTenantScopedTurnFeed('conv-mine', 'tenant-a', (e: FeedEvent) => live.push(e));
    publishTurnEvent('conv-mine', 'routed', 'my own turn', { engine: 'evidence', tenantId: 'tenant-a' });
    check('A live: owner receives its own conversation events', live.length === 1 && live[0].detail === 'my own turn', `${details(live).join(',') || '∅'}`);
    check('A snapshot: owner replays its own buffered tail', recentTurnEventsForTenant('conv-mine', 'tenant-a').length === 1, `${recentTurnEventsForTenant('conv-mine', 'tenant-a').length} event(s)`);
  }

  // ── B. PRE-CLAIM. B registers+publishes a guessable id FIRST (as tenant-b); A later runs its
  //      real turn on the same id (as tenant-a). Under the namespaced key, B owns B␟X and A owns
  //      A␟X — B must read NONE of A's events, and A must NOT be denied its own feed. ────────────
  __resetTurnFeed();
  {
    // B pre-claims and publishes on the guessable id.
    registerTurnConversation('conv-shared', 'tenant-b');
    publishTurnEvent('conv-shared', 'executing', 'B pre-claim line', { tenantId: 'tenant-b' });
    // A now runs its real turn on the SAME id.
    registerTurnConversation('conv-shared', 'tenant-a');
    publishTurnEvent('conv-shared', 'answered', 'A private transcript line', { tenantId: 'tenant-a' });

    const aTail = recentTurnEventsForTenant('conv-shared', 'tenant-a') as FeedEvent[];
    const bTail = recentTurnEventsForTenant('conv-shared', 'tenant-b') as FeedEvent[];
    check('B pre-claim: victim A is NOT denied its own feed', details(aTail).includes('A private transcript line'), `A reads [${details(aTail).join(',') || '∅'}]`);
    check('B pre-claim: B reads NONE of A\'s events', !details(bTail).includes('A private transcript line'), `B reads [${details(bTail).join(',') || '∅'}]`);
    check('B pre-claim: A does not read B\'s pre-claim line either', !details(aTail).includes('B pre-claim line'), `A reads [${details(aTail).join(',') || '∅'}]`);
  }

  // ── C. INJECTION. A runs its turn (explicit tenant-a). B tries to inject by RE-REGISTERING the
  //      id to itself and publishing on it. A's feed — snapshot AND live — must contain only A's
  //      events, never B's injected line. This is the case the old flip test missed: it checked the
  //      owner tag did not flip, but B's injected event still polluted the shared buffer. ─────────
  __resetTurnFeed();
  {
    const aLive: FeedEvent[] = [];
    subscribeTenantScopedTurnFeed('conv-inj', 'tenant-a', (e: FeedEvent) => aLive.push(e));
    registerTurnConversation('conv-inj', 'tenant-a');
    publishTurnEvent('conv-inj', 'answered', 'A real answer', { tenantId: 'tenant-a' });
    // Attacker B: re-register the victim id to itself, then publish on it.
    registerTurnConversation('conv-inj', 'tenant-b');
    publishTurnEvent('conv-inj', 'executing', 'INJECTED by B', { tenantId: 'tenant-b' });

    const aTail = recentTurnEventsForTenant('conv-inj', 'tenant-a') as FeedEvent[];
    check('C injection: A snapshot contains A\'s answer', details(aTail).includes('A real answer'), `A reads [${details(aTail).join(',') || '∅'}]`);
    check('C injection: A snapshot does NOT contain B\'s injected line', !details(aTail).includes('INJECTED by B'), `A reads [${details(aTail).join(',') || '∅'}]`);
    check('C injection: A live stream never receives B\'s injected line', !details(aLive).includes('INJECTED by B'), `A live [${details(aLive).join(',') || '∅'}]`);
  }

  // ── D. DENIAL. A publishes one event (explicit tenant-a). B floods the SAME id past the bounded
  //      tail (as tenant-b). A's single event must survive in A's namespace, and no flood line may
  //      appear in A's feed. ──────────────────────────────────────────────────────────────────────
  __resetTurnFeed();
  {
    publishTurnEvent('conv-den', 'answered', 'A survives', { tenantId: 'tenant-a' });
    for (let i = 0; i < 260; i += 1) publishTurnEvent('conv-den', 'executing', `flood ${i}`, { tenantId: 'tenant-b' });
    const aTail = recentTurnEventsForTenant('conv-den', 'tenant-a') as FeedEvent[];
    check('D denial: A\'s event is not flooded out of its own feed', details(aTail).includes('A survives'), `A reads ${aTail.length} event(s)`);
    check('D denial: no flood line leaks into A\'s feed', aTail.every((e) => !e.detail.startsWith('flood ')), `A reads [${details(aTail).slice(0, 3).join(',')}${aTail.length > 3 ? ',…' : ''}]`);
  }

  // ── E. Later-claim LIVE guard: B opens a tenant-scoped subscription on an as-yet unpublished id;
  //      A then claims and publishes it. B receives nothing (its subscription is on B␟X). ──────────
  __resetTurnFeed();
  {
    const bLive: FeedEvent[] = [];
    subscribeTenantScopedTurnFeed('conv-race', 'tenant-b', (e: FeedEvent) => bLive.push(e));
    registerTurnConversation('conv-race', 'tenant-a');
    publishTurnEvent('conv-race', 'routed', 'A chose an engine', { engine: 'evidence', tenantId: 'tenant-a' });
    publishTurnEvent('conv-race', 'answered', 'A produced words', { tenantId: 'tenant-a' });
    check('E later-claim: B\'s live subscription receives none of A\'s events', bLive.length === 0, `B live [${details(bLive).join(',') || '∅'}]`);
    check('E later-claim: no lingering B handler on A\'s namespace', __turnFeedSubscriberCount('conv-race', 'tenant-a') === 0, `count=${__turnFeedSubscriberCount('conv-race', 'tenant-a')}`);
  }

  // ── F. The untenanted LOCAL namespace (single-operator mode) still pools raw publishers, and a
  //      tenant-scoped reader never reads that local buffer. ────────────────────────────────────
  __resetTurnFeed();
  {
    const rawSeen: FeedEvent[] = [];
    subscribeTurnFeed('conv-local', (e: FeedEvent) => rawSeen.push(e));
    publishTurnEvent('conv-local', 'heard', 'local line'); // no tenant → local namespace
    check('F local: the raw per-conversation API still delivers in single-operator mode', details(rawSeen).includes('local line'), `[${details(rawSeen).join(',') || '∅'}]`);
    check('F local: raw snapshot reads the local buffer', details(recentTurnEvents('conv-local') as FeedEvent[]).includes('local line'), `${(recentTurnEvents('conv-local') as FeedEvent[]).length} event(s)`);
    check('F local: a tenant-scoped reader never reads the untenanted local buffer', (recentTurnEventsForTenant('conv-local', 'tenant-a') as FeedEvent[]).length === 0, `tenant reads ${(recentTurnEventsForTenant('conv-local', 'tenant-a') as FeedEvent[]).length}`);
  }

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log(`\nCONVERSATION_FEED_TENANT_SCOPE ${passed}/${results.length}${failed ? ` — ${failed} FAILED` : ' PASS · tenant-namespaced key: pre-claim, injection, denial and later-claim all leak nothing cross-tenant; owner never denied'}`);
  if (failed) { results.filter((r) => !r.pass).forEach((r) => console.error(`  ✗ ${r.name}: ${r.detail}`)); process.exit(1); }
}

main().catch((error) => { console.error(error); process.exit(1); });
