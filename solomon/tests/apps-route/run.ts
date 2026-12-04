#!/usr/bin/env tsx
// LIVE-ROUTE integration proof for the natively-extracted app capabilities. Mounts the real appsRouter on
// an express app and drives it over HTTP — proving the extracted appforge/leadengine capabilities are
// reachable and working through a governed route, not just as modules. Hermetic: appforge planning falls
// back to the deterministic heuristic offline, leadengine's discovery/Assessor transport is a canned seam,
// and the FCRA hard-block path touches no network.
//
// The two ARTIFACT PRODUCERS (/appforge/build → ZIP, /leadengine/run → CSV) are PAID products and carry
// their own entitlement gate on top of the optional-auth mount: an unauthenticated guest is rejected with
// 401 (proven authoritatively by the apps-entitlement suite) BEFORE any capability runs. This proof mirrors
// the real optionalAuthSessionMiddleware seam — req.solomonAuthSession is set ONLY for an entitled caller —
// so it can (1) confirm the hardened guest→401 gate and (2) still drive the real capability behind it as an
// entitled caller. The guest-reachable planner (/appforge/plan) is exercised without a session, as a guest.
//
// Then, over the same real HTTP surface, BOTH states of the credit-ledger flag (SOLOMON_APPS_CREDIT_LEDGER):
//   OFF (default) — behavior identical, every response says credits are not being charged, no ledger opened;
//   ON            — debit per run, 402 at zero, exactly-once refund on failure, durable pending caps, restart
//                   recovery, Idempotency-Key replay (same artifact, no second debit), provenance returned,
//                   tenant-scoped balances, ROOT-only grants, admin (ROOT) unmetered.
// And the residential distress list: uploaded CSV → the real upload quarantine → promoted derivative →
// residential flow; oversized / not-applicable / card-data lists are refused before anything runs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-apps-route-'));
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_APPS_CREDIT_LEDGER;

const require = createRequire(fileURLToPath(new URL('../../server/package.json', import.meta.url)));
const express = require('express');
const HERE = dirname(fileURLToPath(import.meta.url));
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');

const SESSIONS: Record<string, unknown> = {
  entitled: { account: { id: 'acct-test', role: 'OPERATOR', defaultTenantId: 'tenant-a' } },
  'entitled-a2': { account: { id: 'acct-test-2', role: 'OPERATOR', defaultTenantId: 'tenant-a' } },
  'entitled-b': { account: { id: 'acct-b', role: 'OPERATOR', defaultTenantId: 'tenant-b' } },
  root: { account: { id: 'root-1', role: 'ROOT', defaultTenantId: 'primary' } },
};

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  const apps = await import('../../server/src/routes/apps.js') as any;
  const { appsRouter } = apps;
  let checks = 0;
  const ok = (cond: unknown, msg: string): void => { assert.ok(cond, msg); checks++; };

  const app = express();
  // Auth seam, mirroring the real optionalAuthSessionMiddleware the router is mounted behind:
  // populate req.solomonAuthSession ONLY when the caller presents a known session marker, leaving a
  // guest with no session (exactly as the optional-auth mount does for an anonymous caller). This
  // is the same stub the passing apps-entitlement suite uses.
  app.use('/api/apps', (req: any, _res: any, next: any) => {
    const session = SESSIONS[String(req.headers['x-test-session'] ?? '')];
    if (session) req.solomonAuthSession = session;
    next();
  }, express.json({ limit: '25mb' }), appsRouter);
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  const post = (path: string, body: unknown, entitled: boolean | string = false, headers: Record<string, string> = {}) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(entitled ? { 'x-test-session': entitled === true ? 'entitled' : entitled } : {}), ...headers },
      body: JSON.stringify(body),
    });
  const postJson = async (path: string, body: unknown, session: string, headers: Record<string, string> = {}) => {
    const r = await post(path, body, session, headers);
    return { status: r.status, json: await r.json() as any };
  };
  const getJson = async (path: string, session: string) => {
    const r = await fetch(base + path, { headers: { 'x-test-session': session } });
    return { status: r.status, json: await r.json() as any };
  };

  try {
    // 1. Inventory — the capabilities are advertised as native + live.
    const inv = await (await fetch(base + '/api/apps')).json();
    assert.ok(inv.capabilities.some((c: any) => c.app === 'appforge' && c.native) && inv.capabilities.some((c: any) => c.app === 'leadengine' && c.native), 'both extracted capabilities are advertised as native');
    ok(inv.credits?.ledgerEnabled === false, 'the inventory says the credit ledger is off by default');

    // 2. appforge plan — NL prompt → app-spec (heuristic offline, still a real valid spec). The planner is
    //    guest-reachable, so this is exercised WITHOUT a session, as a guest.
    const planRes = await post('/api/apps/appforge/plan', { prompt: 'a booking app for a barbershop' });
    assert.equal(planRes.status, 200, 'plan returns 200');
    const plan = await planRes.json();
    assert.ok(plan.spec?.entities?.length >= 1 && typeof plan.providerLane === 'string', 'plan returns a real app-spec via the governed lane');

    // 3. HARDENED GATE — the artifact producers are paid; an unauthenticated GUEST is rejected at the route
    //    with 401 and receives NO artifact, BEFORE the capability runs (cross-checked with apps-entitlement).
    const guestBuild = await post('/api/apps/appforge/build', { prompt: 'a task tracker with tasks and projects' }, false);
    assert.equal(guestBuild.status, 401, 'a guest build is rejected at the entitlement gate (401)');
    const guestBuildBody = await guestBuild.json();
    assert.equal(guestBuildBody.error, 'auth_required', 'with the honest auth_required reason');
    assert.equal(guestBuildBody.zipBase64, undefined, 'a guest must not receive the ZIP artifact');

    const guestRun = await post('/api/apps/leadengine/run', { yourBusiness: 'my agency', target: 'coffee shops', area: 'Phoenix AZ' }, false);
    assert.equal(guestRun.status, 401, 'a guest lead run is rejected at the entitlement gate (401)');
    assert.equal((await guestRun.json()).csvBase64, undefined, 'a guest must not receive the CSV artifact');

    // 4. appforge build — plan → generate → package; an ENTITLED caller passes the gate and a real
    //    downloadable zip comes back (the live-route capability proof, behind the governed gate).
    const buildRes = await post('/api/apps/appforge/build', { prompt: 'a task tracker with tasks and projects' }, true);
    assert.equal(buildRes.status, 200, 'an entitled build returns 200');
    const build = await buildRes.json();
    assert.equal(build.codegenEngine, 'builtin', 'built-in codegen used (no external agent wired)');
    assert.ok(build.files.some((f: any) => f.path === 'index.html'), 'the generated app is in the response');
    const zip = Buffer.from(build.zipBase64, 'base64');
    assert.deepEqual([...zip.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04], 'the response carries a real .zip (PK signature)');

    // 5. validation — an entitled caller with a missing prompt passes the gate and reaches the handler's
    //    own validation (400).
    assert.equal((await post('/api/apps/appforge/plan', {})).status, 400, 'missing prompt → 400');
    assert.equal((await post('/api/apps/appforge/build', {}, true)).status, 400, 'entitled build with missing prompt → 400 at the handler');

    // 6. leadengine — an FCRA-regulated intent is HARD-BLOCKED (422) at the route, before any network. Driven
    //    as an ENTITLED caller so it passes the entitlement gate and reaches the route's compliance block.
    const blockedRes = await post('/api/apps/leadengine/run', { yourBusiness: 'my agency', target: 'tenant screening and background checks', area: 'Phoenix AZ' }, true);
    assert.equal(blockedRes.status, 422, 'an FCRA use is refused with 422');
    assert.match((await blockedRes.json()).reason, /FCRA hard block/, 'with the honest reason');

    // 7. leadengine — an entitled caller with missing required fields → 400.
    assert.equal((await post('/api/apps/leadengine/run', { yourBusiness: 'x' }, true)).status, 400, 'missing fields → 400');
    checks += 17; // the 17 assert.* calls in blocks 1-7 above

    // ── 8. Credit ledger OFF (the default) ──────────────────────────────────────────────────────────────
    const downGen = async () => ({ ok: false, value: null, model: 'none', latencyMs: 1, providerLane: 'LOCAL_PROVIDER_UNAVAILABLE' });
    apps.__setAppsRouteSeamsForTests({ buildPlan: downGen });
    const ledgerDb = (product: string) => join(runtimeRoot, 'data', 'sqlite', 'apps', `${product}-run-ledger.db`);
    ok(build.credits?.ledgerEnabled === false && build.credits?.charged === false && /not being charged/.test(build.credits?.message), 'OFF: the build response says credits are not being charged');
    const off1 = await postJson('/api/apps/appforge/build', { prompt: 'a menu app' }, 'entitled', { 'idempotency-key': 'off-key-000001' });
    const off2 = await postJson('/api/apps/appforge/build', { prompt: 'a menu app' }, 'entitled', { 'idempotency-key': 'off-key-000001' });
    ok(off1.status === 200 && off2.status === 200 && off1.json.zipBase64 && off2.json.zipBase64 && off2.json.reused === undefined, 'OFF: behavior is identical — an Idempotency-Key is not interpreted, both builds run');
    ok(!existsSync(ledgerDb('appforge')) && !existsSync(ledgerDb('leadengine')), 'OFF: no credit ledger is opened');
    const offCredits = await getJson('/api/apps/credits', 'entitled');
    ok(offCredits.status === 200 && offCredits.json.ledgerEnabled === false, 'OFF: GET /credits reports the ledger off');

    // ── 9. Credit ledger ON — App Forge over HTTP ─────────────────────────────────────────────────────
    process.env.SOLOMON_APPS_CREDIT_LEDGER = '1';
    const broke = await postJson('/api/apps/appforge/build', { prompt: 'a CRM with contacts' }, 'entitled');
    const afLedger = apps.appsCreditLedger('appforge');
    ok(broke.status === 402 && broke.json.error === 'purchase_required' && broke.json.credits.balance === 0 && afLedger.list('tenant:tenant-a').length === 0, 'ON: no credits → 402 purchase_required; nothing built, nothing charged, no run row');
    const notRoot = await postJson('/api/apps/credits/grant', { product: 'appforge', tenantId: 'tenant-a', credits: 5 }, 'entitled');
    ok(notRoot.status === 403 && afLedger.balance('tenant:tenant-a') === 0, 'a non-ROOT caller cannot grant credits');
    const grant = await postJson('/api/apps/credits/grant', { product: 'appforge', tenantId: 'tenant-a', credits: 2 }, 'root');
    ok(grant.status === 200 && grant.json.balance === 2 && grant.json.subscriberId === 'tenant:tenant-a', 'ROOT grants 2 App Forge credits to tenant-a');
    const bal = await getJson('/api/apps/credits', 'entitled');
    ok(bal.json.ledgerEnabled && bal.json.subscriberId === 'tenant:tenant-a' && bal.json.products.appforge.balance === 2 && bal.json.products.leadengine.balance === 0, 'GET /credits shows the tenant-scoped balances');
    const paid = await postJson('/api/apps/appforge/build', { prompt: 'a CRM with contacts and deals' }, 'entitled', { 'idempotency-key': 'build-key-0001' });
    const paidZip = Buffer.from(paid.json.zipBase64 ?? '', 'base64');
    ok(paid.status === 200 && paid.json.credits.chargedThisRequest === true && paid.json.credits.balance === 1 && typeof paid.json.runId === 'string', 'ON: a build debits exactly one credit (balance 2 → 1)');
    ok(paid.json.provenance?.runId === paid.json.runId && paid.json.provenance.artifactSha256 === sha(paidZip) && paid.json.provenance.subscriberId === 'tenant:tenant-a' && afLedger.verifyProvenance(paid.json.runId), 'ON: the provenance record is returned, pins the exact ZIP bytes and verifies in the ledger');
    const replay = await postJson('/api/apps/appforge/build', { prompt: 'a CRM with contacts and deals' }, 'entitled', { 'idempotency-key': 'build-key-0001' });
    ok(replay.status === 200 && replay.json.reused === true && replay.json.runId === paid.json.runId && replay.json.zipBase64 === paid.json.zipBase64 && replay.json.credits.chargedThisRequest === false && replay.json.credits.balance === 1, 'ON: an Idempotency-Key retry returns the ORIGINAL run + artifact with no second debit');
    const crossTenant = await postJson('/api/apps/appforge/build', { prompt: 'a CRM with contacts and deals' }, 'entitled-b', { 'idempotency-key': 'build-key-0001' });
    ok(crossTenant.status === 402 && crossTenant.json.reused === undefined, 'idempotency keys are tenant-scoped: another tenant cannot replay tenant-a\'s run (and has no credits: 402)');
    apps.__setAppsRouteSeamsForTests({ buildPlan: downGen, buildDeploy: { name: 'coolify', deploy: async () => { throw new Error('deploy target unreachable'); } } });
    const failed = await postJson('/api/apps/appforge/build', { prompt: 'a booking app' }, 'entitled', { 'idempotency-key': 'build-key-0002' });
    const failedRun = afLedger.get(failed.json.runId);
    ok(failed.status === 500 && failed.json.credits.refunded === true && failed.json.credits.balance === 1 && failedRun?.status === 'error' && failedRun.creditRefunded, 'ON: a failed build is marked error and its credit refunded (balance back to 1)');
    const failedReplay = await postJson('/api/apps/appforge/build', { prompt: 'a booking app' }, 'entitled', { 'idempotency-key': 'build-key-0002' });
    ok(failedReplay.status === 409 && failedReplay.json.state === 'RUN_FAILED' && afLedger.balance('tenant:tenant-a') === 1 && afLedger.events('tenant:tenant-a').filter((e: any) => e.kind === 'refund').length === 1, 'ON: replaying the failed run neither re-runs nor refunds twice (exactly one refund event)');
    apps.__setAppsRouteSeamsForTests({ buildPlan: downGen });
    const badKey = await postJson('/api/apps/appforge/build', { prompt: 'x app' }, 'entitled', { 'idempotency-key': 'bad key!' });
    ok(badKey.status === 400 && afLedger.balance('tenant:tenant-a') === 1, 'ON: a malformed Idempotency-Key is refused before anything is charged');
    const rootBuild = await postJson('/api/apps/appforge/build', { prompt: 'an inventory app' }, 'root');
    ok(rootBuild.status === 200 && rootBuild.json.credits.admin === true && rootBuild.json.credits.chargedThisRequest === false && rootBuild.json.credits.balance === null && afLedger.events('operator:root-1').some((e: any) => e.kind === 'reserve_admin'), 'ON: the device owner (ROOT) is metered as admin — recorded in the chain, never debited');
    // Idempotency keys are bound to the request and scoped to the account (Stripe-style).
    const runsBeforeReuse = afLedger.list('tenant:tenant-a').length;
    const reusedKey = await postJson('/api/apps/appforge/build', { prompt: 'a recipe blog with photos' }, 'entitled', { 'idempotency-key': 'build-key-0001' });
    ok(reusedKey.status === 422 && reusedKey.json.error === 'IDEMPOTENCY_KEY_REUSED' && reusedKey.json.zipBase64 === undefined && reusedKey.json.reused === undefined && reusedKey.json.credits.chargedThisRequest === false && afLedger.balance('tenant:tenant-a') === 1 && afLedger.list('tenant:tenant-a').length === runsBeforeReuse, 'ON: the same Idempotency-Key with a DIFFERENT prompt is refused 422 IDEMPOTENCY_KEY_REUSED — never the first prompt\'s ZIP; nothing run or charged');
    const sameKeyOtherAccount = await postJson('/api/apps/appforge/build', { prompt: 'a CRM with contacts and deals' }, 'entitled-a2', { 'idempotency-key': 'build-key-0001' });
    ok(sameKeyOtherAccount.status === 200 && sameKeyOtherAccount.json.reused === undefined && sameKeyOtherAccount.json.runId !== paid.json.runId && sameKeyOtherAccount.json.credits.chargedThisRequest === true && afLedger.balance('tenant:tenant-a') === 0, 'ON: another account of the SAME tenant using the same key gets its own run (charged), never the first account\'s artifact');
    const otherReplay = await postJson('/api/apps/appforge/build', { prompt: 'a CRM with contacts and deals' }, 'entitled-a2', { 'idempotency-key': 'build-key-0001' });
    ok(otherReplay.status === 200 && otherReplay.json.reused === true && otherReplay.json.runId === sameKeyOtherAccount.json.runId && afLedger.balance('tenant:tenant-a') === 0, 'ON: that account\'s own retry replays its own run (no second debit)');

    // Durable pending caps (counted from ledger rows, so they hold across processes/restarts).
    apps.__appsCreditLedgerForTests.reset();
    process.env.APPFORGE_MAX_PENDING_RUNS_PER_SUBSCRIBER = '1';
    const capped = apps.appsCreditLedger('appforge');
    capped.grantCredits('tenant:tenant-a', 1);
    const inflight = capped.reserve({ subscriberId: 'tenant:tenant-a', prompt: 'another instance is building this' });
    const balBeforeCap = capped.balance('tenant:tenant-a');
    const pendingRes = await postJson('/api/apps/appforge/build', { prompt: 'a notes app' }, 'entitled');
    ok(pendingRes.status === 429 && pendingRes.json.state === 'TOO_MANY_PENDING_RUNS' && pendingRes.json.scope === 'subscriber' && capped.balance('tenant:tenant-a') === balBeforeCap, 'ON: the durable per-tenant pending cap refuses with 429 and charges nothing');
    // Restart recovery: the in-flight run was interrupted by a "restart" → error + exactly-once refund on reopen.
    capped.markRunning(inflight.run.id);
    apps.__appsCreditLedgerForTests.reset();
    const reopened = apps.appsCreditLedger('appforge');
    const recovered = reopened.get(inflight.run.id);
    ok(recovered.status === 'error' && recovered.creditRefunded && /restart/.test(recovered.message) && reopened.balance('tenant:tenant-a') === balBeforeCap + 1, 'ON: a restart refunds the interrupted run exactly once and frees its pending slot');
    const afterRestart = await postJson('/api/apps/appforge/build', { prompt: 'a notes app' }, 'entitled');
    ok(afterRestart.status === 200 && afterRestart.json.credits.chargedThisRequest === true, 'ON: with the pending slot freed, the next build is accepted and charged');
    delete process.env.APPFORGE_MAX_PENDING_RUNS_PER_SUBSCRIBER;
    ok(reopened.verifyEventChain() === null, 'ON: every credit movement over HTTP is an intact hash chain');

    // ── 10. Residential distress list (ledger OFF) — upload quarantine → residential flow ──────────────────
    delete process.env.SOLOMON_APPS_CREDIT_LEDGER;
    const fixture = JSON.parse(readFileSync(join(HERE, '..', 'leadengine-residential-scoring', 'fixtures', 'maricopa-parcels.json'), 'utf8'));
    const golden = JSON.parse(readFileSync(join(HERE, '..', 'leadengine-residential-scoring', 'fixtures', 'golden.json'), 'utf8'));
    const assessorUrls: string[] = [];
    const cannedAssessor = (features: unknown[]) => async (req: { url: string }) => {
      assessorUrls.push(req.url);
      const offset = Number(new URL(req.url).searchParams.get('resultOffset'));
      return { ok: true, status: 200, json: { features: offset === 0 ? features : [] } };
    };
    apps.__setAppsRouteSeamsForTests({ buildPlan: downGen, leadFetchJson: cannedAssessor(fixture.features) });
    const residential = { yourBusiness: 'real estate wholesaler', target: 'motivated sellers', area: 'Scottsdale, AZ' };
    const withList = await postJson('/api/apps/leadengine/run', { ...residential, distressCsv: fixture.distressCsv, distressFilename: 'county export.csv' }, 'entitled');
    let promotedHere = false;
    if (withList.status === 503 && withList.json.error === 'DISTRESS_LIST_ANALYSIS_UNAVAILABLE') {
      ok(withList.json.credits.ledgerEnabled === false, 'distress list: this host cannot prove the quarantine sandbox → honest 503, nothing run');
      console.log('SKIP (environment) distress-list promotion checks: no kernel-isolation adapter (bwrap/unshare/sandbox-exec) on this host; the route refused honestly with 503.');
    } else {
      promotedHere = true;
      const csv = Buffer.from(withList.json.csvBase64 ?? '', 'base64').toString('utf8');
      ok(withList.status === 200 && withList.json.distressList?.quarantineStatus === 'PROMOTED_DERIVATIVE' && /^[a-f0-9]{64}$/.test(withList.json.distressList.derivativeSha256) && withList.json.distressList.sourceSha256 === sha(fixture.distressCsv), 'distress list: the uploaded CSV went through the upload quarantine and only the promoted derivative was used');
      ok(withList.json.coverageNotes.some((n: string) => n.includes(`Distress list: stamped ${golden.distressMatched} parcel(s)`)) && /Pre Foreclosure/.test(csv), `distress list: the residential flow joined it (${golden.distressMatched} parcels stamped, pre-foreclosure in the CSV)`);
      ok(withList.json.leadCount === golden.records.length && assessorUrls.every((u) => u.startsWith('https://gis.mcassessor.maricopa.gov/')) && withList.json.credits.ledgerEnabled === false, 'distress list: the run took the residential (Assessor) motion; credits not charged with the ledger off');
      const cardData = await postJson('/api/apps/leadengine/run', { ...residential, distressCsv: 'signal,apn,source,card\npre_foreclosure,173-25-841B,recorder,4111 1111 1111 1111\n' }, 'entitled');
      ok(cardData.status === 422 && cardData.json.error === 'DISTRESS_LIST_QUARANTINED' && cardData.json.indicators.length > 0, `distress list: a list carrying card data stays in quarantine (422, ${cardData.json.indicators?.map((i: any) => i.code).join(',')})`);
    }
    const notApplicable = await postJson('/api/apps/leadengine/run', { yourBusiness: 'saas agency', target: 'b2b distributors', area: 'Phoenix', distressCsv: fixture.distressCsv }, 'entitled');
    ok(notApplicable.status === 400 && notApplicable.json.error === 'DISTRESS_LIST_NOT_APPLICABLE', 'distress list: refused (400) outside the residential motion');
    ok((await postJson('/api/apps/leadengine/run', { ...residential, distressCsv: { rows: [] } }, 'entitled')).json.error === 'DISTRESS_LIST_INVALID', 'distress list: non-text payloads are refused');
    process.env.SOLOMON_LEADENGINE_DISTRESS_MAX_BYTES = '64';
    const tooBig = await postJson('/api/apps/leadengine/run', { ...residential, distressCsv: fixture.distressCsv }, 'entitled');
    delete process.env.SOLOMON_LEADENGINE_DISTRESS_MAX_BYTES;
    ok(tooBig.status === 413 && tooBig.json.error === 'DISTRESS_LIST_TOO_LARGE', 'distress list: bounded size — an oversized list is refused 413 before quarantine');

    // ── 11. Credit ledger ON — Lead Engine over HTTP ─────────────────────────────────────────────────────
    process.env.SOLOMON_APPS_CREDIT_LEDGER = '1';
    const leGrant = await postJson('/api/apps/credits/grant', { product: 'leadengine', tenantId: 'tenant-a', credits: 3 }, 'root');
    ok(leGrant.status === 200 && leGrant.json.balance === 3, 'ROOT grants 3 Lead Engine credits (a separate product ledger)');
    const leLedger = apps.appsCreditLedger('leadengine');
    const lePaid = await postJson('/api/apps/leadengine/run', { ...residential, ...(promotedHere ? { distressCsv: fixture.distressCsv } : {}) }, 'entitled', { 'idempotency-key': 'lead-key-00001' });
    const leCsv = Buffer.from(lePaid.json.csvBase64 ?? '', 'base64');
    ok(lePaid.status === 200 && lePaid.json.credits.chargedThisRequest === true && lePaid.json.credits.balance === 2 && lePaid.json.provenance?.product === 'leadengine', 'ON: a lead run debits one Lead Engine credit (3 → 2)');
    ok(lePaid.json.provenance.artifactSha256 === sha(leCsv) && lePaid.json.provenance.detail?.motion === 'residential-assessor' && lePaid.json.provenance.detail?.leadCount === lePaid.json.leadCount && leLedger.verifyProvenance(lePaid.json.runId), 'ON: lead-run provenance pins the CSV bytes, the motion and the lead count');
    if (promotedHere) ok(lePaid.json.provenance.detail.distressListSha256 === lePaid.json.distressList.derivativeSha256, 'ON: provenance binds the quarantine-promoted distress list by hash');
    const leReplay = await postJson('/api/apps/leadengine/run', { ...residential, ...(promotedHere ? { distressCsv: fixture.distressCsv } : {}) }, 'entitled', { 'idempotency-key': 'lead-key-00001' });
    ok(leReplay.status === 200 && leReplay.json.reused === true && leReplay.json.csvBase64 === lePaid.json.csvBase64 && leReplay.json.credits.balance === 2, 'ON: a lead-run retry (the same request) returns the original CSV with no second debit');
    const leRunsBefore = leLedger.list('tenant:tenant-a').length;
    const leReused = await postJson('/api/apps/leadengine/run', { ...residential, area: 'Tempe, AZ', ...(promotedHere ? { distressCsv: fixture.distressCsv } : {}) }, 'entitled', { 'idempotency-key': 'lead-key-00001' });
    ok(leReused.status === 422 && leReused.json.error === 'IDEMPOTENCY_KEY_REUSED' && leReused.json.csvBase64 === undefined && leReused.json.credits.balance === 2 && leLedger.list('tenant:tenant-a').length === leRunsBefore, 'ON: the same key with a different lead request (another area) is refused 422 — never the first run\'s CSV; nothing run or charged');
    if (promotedHere) {
      const leOtherList = await postJson('/api/apps/leadengine/run', { ...residential, distressCsv: `${fixture.distressCsv}\n` }, 'entitled', { 'idempotency-key': 'lead-key-00001' });
      ok(leOtherList.status === 422 && leOtherList.json.error === 'IDEMPOTENCY_KEY_REUSED', 'ON: the same key with a different distress list is refused too (the upload\'s hash is part of the request)');
    }
    apps.__setAppsRouteSeamsForTests({ buildPlan: downGen, leadFetchJson: cannedAssessor([]) });
    const empty = await postJson('/api/apps/leadengine/run', residential, 'entitled');
    ok(empty.status === 502 && empty.json.acquisitionFailed === true && empty.json.credits.refunded === true && empty.json.credits.balance === 2, 'ON: an empty acquisition is not a deliverable — 502 and the credit is refunded');
    const fcra = await postJson('/api/apps/leadengine/run', { yourBusiness: 'my agency', target: 'tenant screening and background checks', area: 'Phoenix AZ' }, 'entitled');
    ok(fcra.status === 422 && fcra.json.blocked === true && fcra.json.credits.refunded === true && fcra.json.credits.balance === 2, 'ON: an FCRA-blocked run is refused and refunded');
    const leBroke = await postJson('/api/apps/leadengine/run', residential, 'entitled-b');
    ok(leBroke.status === 402 && leBroke.json.error === 'purchase_required', 'ON: a tenant with no Lead Engine credits gets 402');
    ok(leLedger.verifyEventChain() === null && leLedger.events('tenant:tenant-a').filter((e: any) => e.kind === 'refund').length === 2, 'ON: exactly two refunds (empty + FCRA) in an intact chain');

    console.log(`APPS_ROUTE PASS · ${checks} checks · extracted appforge + leadengine capabilities are LIVE through /api/apps (governed): guest→401 at the paid gate, entitled plan → app-spec, entitled build → downloadable zip, FCRA hard-block enforced at the route; credit ledger OFF (identical, says not charged) and ON (debit, 402, exactly-once refund, durable pending caps, restart recovery, idempotent replay, provenance, tenant-scoped, ROOT grants); residential distress list through the upload quarantine`);
  } finally {
    delete process.env.SOLOMON_APPS_CREDIT_LEDGER;
    apps.__setAppsRouteSeamsForTests(null);
    apps.__appsCreditLedgerForTests.reset();
    server.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
