#!/usr/bin/env tsx
// SELF-ASSESSMENT POLL BUDGET — the Electron main process POSTed its desktop snapshot to
// /api/health/self-assessment every 45 s, and every POST made the backend build a FULL self-assessment
// that nobody read (80 builds an hour on an idle 8 GB Mac). Now:
//   - desktop: the snapshot is re-read locally every 30 s, POSTed only on change or on a 60 s heartbeat
//     (below the server's layer TTL), with `report: false`;
//   - server: `report: false` only caches the layers (202, no build); a real read builds once per
//     tenant + snapshot per SELF_ASSESSMENT_CACHE_TTL_MS, concurrent identical reads share one build,
//     and a changed snapshot is never answered from the cached report.
// Hermetic: express on loopback with the sovereign owner, the builder replaced by a counting stub.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';
import express from '../../server/node_modules/express/index.js';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

let passed = 0;
function pass(name: string): void { passed += 1; console.log(`  ok ${passed} - ${name}`); }

async function main(): Promise<void> {
  const sched = await import(pathToFileURL(join(REPO, 'desktop', 'desktop-snapshot-schedule.mjs')).href);
  const health = await import('../../server/src/routes/health.js');

  // ── Desktop schedule ──────────────────────────────────────────────────────
  assert.equal(sched.SNAPSHOT_CHECK_MS, 30_000);
  assert.ok(sched.SNAPSHOT_HEARTBEAT_MS >= 60_000, 'an unchanged snapshot is re-posted at most once a minute');
  assert.ok(health.DESKTOP_SNAPSHOT_TTL_MS <= 90_000, 'a closed desktop app\'s layers (e.g. a mic grant) expire within 90 s — the TTL is not widened to fit the heartbeat');
  assert.ok(sched.SNAPSHOT_HEARTBEAT_MS < health.DESKTOP_SNAPSHOT_TTL_MS, 'the heartbeat keeps the server layer TTL from lapsing while the app runs');
  // The heartbeat only fires on a local check, so the real gap between two unchanged posts is the heartbeat rounded UP to a check.
  const effectiveGap = Math.ceil(sched.SNAPSHOT_HEARTBEAT_MS / sched.SNAPSHOT_CHECK_MS) * sched.SNAPSHOT_CHECK_MS;
  assert.ok(effectiveGap + sched.SNAPSHOT_CHECK_MS <= health.DESKTOP_SNAPSHOT_TTL_MS, `unchanged posts land every ${effectiveGap} ms, a full check of slack inside the ${health.DESKTOP_SNAPSHOT_TTL_MS} ms TTL`);
  const snap = { voice: { runtimePipeline: 'STARTING' }, permissions: { microphone: 'granted', accessibility: 'granted', screen: 'granted' } };
  const sig = sched.snapshotSignature(snap);
  assert.equal(sig, sched.snapshotSignature({ permissions: { screen: 'granted', accessibility: 'granted', microphone: 'granted' }, voice: { runtimePipeline: 'STARTING' } }), 'key order is irrelevant');
  assert.equal(sched.shouldPostSnapshot({ now: 0, signature: sig, lastSignature: null, lastPostedAt: null }), true, 'first snapshot posts');
  assert.equal(sched.shouldPostSnapshot({ now: 30_000, signature: sig, lastSignature: sig, lastPostedAt: 0 }), false, 'unchanged within the heartbeat: no request');
  const revoked = sched.snapshotSignature({ ...snap, permissions: { ...snap.permissions, microphone: 'denied' } });
  assert.equal(sched.shouldPostSnapshot({ now: 30_000, signature: revoked, lastSignature: sig, lastPostedAt: 0 }), true, 'a changed grant posts at the next check');
  assert.equal(sched.shouldPostSnapshot({ now: 30_000, signature: sig, lastSignature: sig, lastPostedAt: 0, lastPostOk: false }), true, 'a failed post retries');
  assert.equal(sched.shouldPostSnapshot({ now: sched.SNAPSHOT_HEARTBEAT_MS, signature: sig, lastSignature: sig, lastPostedAt: 0 }), true, 'heartbeat due');
  let posts = 0; let last: { sig: string | null; at: number | null } = { sig: null, at: null };
  for (let now = sched.SNAPSHOT_FIRST_POST_DELAY_MS; now <= 3_600_000; now += sched.SNAPSHOT_CHECK_MS) {
    if (sched.shouldPostSnapshot({ now, signature: sig, lastSignature: last.sig, lastPostedAt: last.at })) { posts += 1; last = { sig, at: now }; }
  }
  assert.ok(posts <= 61, `an idle hour costs at most one cheap report:false post a minute: ${posts}`);
  assert.deepEqual(sched.snapshotPostBody(snap), { desktop: snap, report: false });
  pass(`desktop schedule: local check every 30 s, POST only on change / 60 s heartbeat (${posts} report:false posts in an idle hour, none of which builds a report; was 80 full builds), body report:false`);

  const main = readFileSync(join(REPO, 'desktop', 'main.mjs'), 'utf8');
  const producer = main.slice(main.indexOf('async function postDesktopSnapshot'), main.indexOf('}).catch(() => { /* never block on telemetry */ });'));
  assert.match(producer, /if \(!shouldPostSnapshot\(\{[^}]*\}\)\) return;\s*const res = await fetch\(`\$\{backendUrl\}\/api\/health\/self-assessment`/, 'the POST is gated by the schedule');
  assert.match(producer, /body: JSON\.stringify\(snapshotPostBody\(desktop\)\)/);
  assert.match(producer, /setInterval\(\(\) => \{ void postDesktopSnapshot\(\); \}, SNAPSHOT_CHECK_MS\)/);
  assert.ok(!/45_000/.test(producer), 'no hard-coded 45 s network poll left');
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
  assert.ok(pkg.build.files.includes('desktop/desktop-snapshot-schedule.mjs'), 'the packaged app ships the schedule module main.mjs imports');
  pass('main.mjs gates its POST on shouldPostSnapshot and sends report:false; the module is in the packaged file list');

  // ── Server: report:false is cheap, reads are cached ───────────────────────
  initMetaGovernanceTestRuntime('solomon-sa-budget-');
  process.env.NODE_ENV = 'test';
  delete process.env.SOLOMON_DEPLOYMENT_PROFILE;
  delete process.env.SOLOMON_REQUIRE_LOGIN;
  await bootstrapMetaGovernanceStorage();
  const [{ optionalAuthSessionMiddleware }, { markSovereignLocalRuntime }] = await Promise.all([
    import('../../server/src/runtime/account-auth.js'),
    import('../../server/src/runtime/sovereign-local-session.js'),
  ]);
  assert.equal(markSovereignLocalRuntime({} as NodeJS.ProcessEnv), true);
  const builds: any[] = [];
  health.__setSelfAssessmentBuilderForTest((async (args: any) => {
    builds.push(args);
    await new Promise((r) => setTimeout(r, 30));
    return { built: builds.length, desktop: args.desktop ?? null };
  }) as any);
  const app = express();
  app.use('/api/health', optionalAuthSessionMiddleware, express.json({ limit: '1mb' }), health.healthRouter);
  const server = await new Promise<import('node:http').Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/health/self-assessment`;
  const post = async (body: unknown) => { const r = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as any }; };
  const get = async () => { const r = await fetch(base); return { status: r.status, body: await r.json() as any }; };
  try {
    const cachedOnly = await post({ desktop: snap, report: false });
    assert.equal(cachedOnly.status, 202, JSON.stringify(cachedOnly.body));
    assert.deepEqual(cachedOnly.body.data.layers.sort(), ['permissions', 'voice']);
    assert.equal(builds.length, 0, 'the desktop refresh builds NO self-assessment');
    pass('POST {desktop, report:false} → 202, layers cached, zero self-assessment builds');

    const [a, b, c] = await Promise.all([get(), get(), get()]);
    assert.equal(a.status, 200); assert.deepEqual(a.body.data, b.body.data); assert.deepEqual(b.body.data, c.body.data);
    assert.equal(builds.length, 1, `three concurrent reads share one build (got ${builds.length})`);
    assert.deepEqual(builds[0].desktop.permissions, snap.permissions, 'the read reports the cached desktop layers');
    await get();
    assert.equal(builds.length, 1, 'a read within the TTL is served from cache');
    pass(`reads within ${health.SELF_ASSESSMENT_CACHE_TTL_MS} ms: one build for concurrent + repeated reads`);

    await post({ desktop: { ...snap, permissions: { ...snap.permissions, microphone: 'denied' } }, report: false });
    const after = await get();
    assert.equal(builds.length, 2, 'a changed snapshot is a new key — never answered from the stale report');
    assert.equal(after.body.data.desktop.permissions.microphone, 'denied');
    const withReport = await post({ desktop: snap });
    assert.equal(withReport.status, 200, 'a POST without report:false still returns the full report (CLI contract unchanged)');
    pass('a changed snapshot rebuilds; POST without report:false keeps returning the report');
  } finally {
    health.__setSelfAssessmentBuilderForTest(null);
    await new Promise<void>((r) => server.close(() => r()));
  }
  console.log(`SELF_ASSESSMENT_POLL_BUDGET PASS · ${passed} checks`);
}

main().then(() => process.exit(0)).catch((error) => {
  console.error('SELF_ASSESSMENT_POLL_BUDGET FAIL', error);
  process.exit(1);
});
