#!/usr/bin/env tsx
// Proves the orb is never left stuck "executing" when a turn THROWS.
//
// The /api/conversation/turn route lights the ONE orb by publishing an 'executing' turn-feed
// event the instant it engages an engine, and an 'executed' event only on the SUCCESS path.
// The bug: orbConversationId/orbEngineId were declared INSIDE the try, and the outer catch
// returned the error JSON without publishing any terminal event — so a turn that threw after
// 'executing' left the feed's last engine-lifecycle event on 'executing' forever, and the orb
// (which listens on that feed) never reformed.
//
// The fix hoists both ids above the try and, in the catch, publishes a terminal 'failed' event
// on the SAME orbConversationId registered for this turn's tenant (so the turn-feed's claim-once
// ownership guard accepts it). This test drives the REAL router, forces the governed service to
// throw (module-stubbed, so the throw lands after 'executing' is published), and asserts the last
// engine-lifecycle event the operator sees is 'failed' — not a stuck 'executing'.
//
// The service is stubbed via a module load hook rather than mocked, because tsx does not expose
// node:test's mock.module. The stub replaces ONLY governed-conversation-service (the sole importer
// is conversation.ts, and it imports exactly these two names), so nothing else in the graph breaks.
//
// The hook lives in ./stub-loader.mjs and is wired in via node:module's async `register()` API
// (not the inline synchronous `registerHooks()`) — see that file for why: mixing the sync API's
// `nextLoad` with tsx's own async TypeScript loader throws ERR_INVALID_RETURN_PROPERTY_VALUE.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import type { AddressInfo } from 'node:net';

// Force the governed turn to throw. This module is imported by conversation.ts as
// `runGovernedConversationTurn` (awaited right AFTER the 'executing' event is published) and
// `captureVoicePreviewsAsync` (voice-only; unused on this text turn but required at link time).
register('./stub-loader.mjs', import.meta.url);

interface FeedEvent { seq: number; conversationId: string; phase: string; engine: string | null }

async function main(): Promise<void> {
  // Dynamic imports AFTER registerHooks so the stub is in place before conversation.ts links.
  const [{ default: express }, conversation, turnFeed, accountAuth, db, tenants] = await Promise.all([
    import('../../server/node_modules/express/index.js') as Promise<{ default: any }>,
    import('../../server/src/routes/conversation.js'),
    import('../../server/src/runtime/turn-feed.js'),
    import('../../server/src/runtime/account-auth.js'),
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
  ]);
  const { conversationRouter } = conversation as { conversationRouter: any };
  const { subscribeTenantTurnFeed, __resetTurnFeed } = turnFeed as any;
  const { optionalAuthSessionMiddleware } = accountAuth as any;

  // The turn route validates tenant access before it engages an engine — seed an active tenant so
  // the turn actually reaches the orb-engage path (publishes 'executing') and is not short-circuited
  // with a 403 before the forced throw can land in the catch.
  (db as any).initDb();
  try { (tenants as any).createTenant('primary', 'Primary Tenant'); } catch { /* already exists */ }

  __resetTurnFeed();

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/conversation', optionalAuthSessionMiddleware, conversationRouter);
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const tenantId = 'primary';
  const conversationId = 'conv-terminal-feed-throw';
  const seen: FeedEvent[] = [];
  const unsubscribe = subscribeTenantTurnFeed(tenantId, (e: FeedEvent) => seen.push(e));

  try {
    // "research the latest updates" routes to the research engine, so the orb is engaged and
    // 'executing' is published — then the stubbed service throws and we land in the catch.
    const response = await fetch(`${baseUrl}/api/conversation/turn`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId, conversationId, userText: 'research the latest updates', mode: 'text', requestId: 'ctf-1' }),
    });
    const parsed = await response.json().catch(() => ({}));

    // The turn genuinely threw: the route returns an error envelope, not an answer.
    assert.equal(parsed.ok, false, `a thrown turn must return an error envelope, got ${JSON.stringify(parsed)}`);

    const mine = seen.filter((e) => e.conversationId === conversationId);
    const lifecycle = mine.filter((e) => e.phase === 'executing' || e.phase === 'executed' || e.phase === 'failed');

    // The engine WAS engaged (otherwise there is nothing to leave stuck).
    assert.ok(lifecycle.some((e) => e.phase === 'executing'), 'the orb must have been lit ("executing") for this engaged turn');
    // The success terminal never fired — the turn threw.
    assert.ok(!lifecycle.some((e) => e.phase === 'executed'), 'a thrown turn must NOT publish the success terminal "executed"');
    // THE FIX: a terminal "failed" event IS published, carrying the engaged engine.
    const failed = mine.find((e) => e.phase === 'failed');
    assert.ok(failed, 'a thrown turn must publish a terminal "failed" turn-feed event (not leave the orb stuck on "executing")');
    assert.equal(failed!.engine, 'research', 'the terminal "failed" event must name the engine that was engaged');
    // And the LAST thing the operator sees is that failure, not a hung "executing".
    assert.equal(lifecycle[lifecycle.length - 1].phase, 'failed', 'the final engine-lifecycle event must be "failed", never a stuck "executing"');

    console.log('CONVERSATION_TERMINAL_FEED PASS · a thrown turn publishes a terminal "failed" feed event for the engaged engine; the orb is never left stuck on "executing"');
  } finally {
    unsubscribe();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
