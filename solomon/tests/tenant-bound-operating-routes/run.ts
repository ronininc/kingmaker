#!/usr/bin/env tsx
// TENANT-BOUND OPERATING ROUTES — the tenant and the requester come from the authenticated session, never a header.
//
// Proves, over HTTP with real accounts, real bearer sessions, the real optional-auth / ROOT middleware and the
// sovereign loopback owner:
//   * /api/transformation/materialize records the AUTHENTICATED operator as the Kingmaker lifecycle's requester
//     (not "system-transformation-engine"), so the operator who asked cannot approve their own YELLOW brief while a
//     distinct approver still can; an anonymous materialize is refused and materializes nothing.
//   * /api/operating state, lifecycle listing, founder-review (create + transition), scope-brief transition,
//     build-program validation and transition, and /api/capability-acquisition/gaps/* act in the SESSION's tenant:
//     a spoofed x-tenant-id (or body/query tenantId) naming another tenant is refused and reads/changes nothing
//     there. Build-program state changes additionally require ROOT in that session's own tenant.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(fileURLToPath(new URL('../../server/package.json', import.meta.url)));
const express = require('express');

const root = mkdtempSync(join(tmpdir(), 'tenant-bound-routes-'));
mkdirSync(join(root, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = root;
process.env.SOLOMON_DATA_DIR = join(root, 'data');
process.env.SOLOMON_ENV_PATH = join(root, '.env');
process.env.SOLOMON_SECURE_ROOT = join(root, 'secure');
process.env.SOLOMON_OPENDEV_DIR = join(root, 'open-dev');
process.env.SOLOMON_VAULT_DIR = join(root, 'vault');
process.env.SOLOMON_ACQUISITION_DIR = join(root, 'acquisition');
process.env.SOLOMON_COMPANION_IDEA_STORE = join(root, 'companion-ideas.json');
process.env.NODE_ENV = 'test';
// No event-driven build runs in this suite: a program's state is moved only by the requests under test.
process.env.SOLOMON_KINGMAKER_WORKER_AUTORUN = '0';
delete process.env.SOLOMON_PRIMARY_OWNER_EMAIL;

const TOTAL = 12;
let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

const YELLOW_REQUEST = 'Research the feasibility of a tide-chart widget for the dock.';
const GREEN_REQUEST = 'Build a recipe card printer for the kitchen.';

async function main(): Promise<void> {
  console.log('\n=== TENANT-BOUND OPERATING ROUTES ===');
  const { initDb, getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const auth = await import('../../server/src/storage/auth-accounts.js');
  const os = await import('../../server/src/storage/operating-system.js');
  const lj = await import('../../server/src/runtime/kingmaker-lifecycle-join.js');
  const bp = await import('../../server/src/runtime/build-program-queue-runtime.js');
  const bw = await import('../../server/src/runtime/kingmaker-build-worker.js');
  const gaps = await import('../../server/src/runtime/capability-gap-trigger.js');
  const { optionalAuthSessionMiddleware, authSessionMiddleware, requireRoles } = await import('../../server/src/runtime/account-auth.js');
  const { operatingRouter } = await import('../../server/src/routes/operating.js');
  const { transformationRouter } = await import('../../server/src/routes/transformation.js');
  const { capabilityAcquisitionRouter } = await import('../../server/src/routes/capability-acquisition.js');
  await initDb();

  const TP = 'primary';
  const TA = 'tenant-tb-a';
  for (const t of [TP, TA]) createTenant(t, t, 'standard');
  const owner = auth.createBootstrapRootAccount({ username: 'root-owner', email: 'root-owner@solomon.local', password: 'Root-Owner-9!x' });
  const managed = (username: string, role: string, defaultTenantId: string, password: string) => {
    auth.createManagedAccount({ actorAccountId: owner.account.id, username, email: `${username}@solomon.local`, password, role: role as never, defaultTenantId });
    return auth.loginWithCredentials(username, password).sessionToken;
  };
  const ownerToken = auth.loginWithCredentials('root-owner', 'Root-Owner-9!x').sessionToken;
  const opPrimary = managed('op-primary', 'OPERATOR', TP, 'Op-Primary-9!x');
  const opForeign = managed('op-foreign', 'OPERATOR', TA, 'Op-Foreign-9!x');
  const rootForeign = managed('root-foreign', 'ROOT', TA, 'Root-Foreign-9!x');
  const audit = (tenantId: string) => getGovernanceStorage().read('t', (db) => db.prepare(
    'SELECT mutationType, userId, payloadJson FROM governed_mutation_events WHERE tenantId = ? ORDER BY sequence ASC',
  ).all(tenantId) as Array<{ mutationType: string; userId: string; payloadJson: string }>);

  const app = express();
  app.use('/api/transformation', optionalAuthSessionMiddleware, express.json(), transformationRouter);
  app.use('/api/operating', optionalAuthSessionMiddleware, express.json(), operatingRouter);
  app.use('/api/capability-acquisition', authSessionMiddleware, requireRoles(['ROOT']), express.json(), capabilityAcquisitionRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
  // token null → no bearer: from this loopback socket that is the sovereign owner (root-owner, tenant primary).
  // anonymous → a relay header, so the caller is NOT the direct local peer and has no identity at all.
  type Who = { token?: string | null; tenant?: string; anonymous?: boolean };
  const headers = (who: Who): Record<string, string> => ({
    'content-type': 'application/json',
    ...(who.token ? { authorization: `Bearer ${who.token}` } : {}),
    ...(who.tenant ? { 'x-tenant-id': who.tenant } : {}),
    ...(who.anonymous ? { via: '1.1 relay' } : {}),
  });
  const post = async (p: string, body: unknown, who: Who = {}) => {
    const res = await fetch(base + p, { method: 'POST', headers: headers(who), body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() as any };
  };
  const get = async (p: string, who: Who = {}) => {
    const res = await fetch(base + p, { headers: headers(who) });
    return { status: res.status, json: await res.json() as any };
  };

  try {
    // ── /api/transformation: the requester is the authenticated operator ─────────────────────────────
    const opMat = await post('/transformation/materialize', { request: YELLOW_REQUEST, approved: true }, { token: opPrimary });
    const opBriefId = opMat.json.data?.scopeBriefId as string | undefined;
    const opLife = opMat.json.data?.lifecycleId ? lj.getKingmakerLifecycle({ tenantId: TP, lifecycleId: opMat.json.data.lifecycleId }) : undefined;
    const opSelf = await post('/operating/kingmaker/scope-brief/transition', { briefId: opBriefId, decision: 'APPROVE' }, { token: opPrimary });
    const opBriefAfterSelf = opBriefId ? lj.getScopeBrief({ tenantId: TP, briefId: opBriefId }) : undefined;
    const opSelfAudited = audit(TP).some((e) => e.mutationType === 'kingmaker_lifecycle.scope_brief_refused' && e.userId === 'op-primary' && JSON.parse(e.payloadJson).briefId === opBriefId);
    const ownerApproves = await post('/operating/kingmaker/scope-brief/transition', { briefId: opBriefId, decision: 'APPROVE' }, { token: null });
    check('TB-01 /api/transformation/materialize (bearer OPERATOR, YELLOW) records THAT operator as the lifecycle requester (not "system-transformation-engine"): their own approval of the brief is refused 403 (audited, still PENDING_APPROVAL); a distinct approver (the ROOT owner) approves it',
      opMat.status === 200 && opMat.json.data?.plan?.riskClass === 'YELLOW' && Boolean(opBriefId)
        && opLife?.requesterUserId === 'op-primary' && opLife?.riskClass === 'YELLOW'
        && opSelf.status === 403 && opBriefAfterSelf?.status === 'PENDING_APPROVAL' && opSelfAudited
        && ownerApproves.status === 200 && ownerApproves.json.data?.decision === 'APPROVE'
        && lj.getScopeBrief({ tenantId: TP, briefId: opBriefId! })?.status !== 'PENDING_APPROVAL',
      JSON.stringify({ mat: [opMat.status, opMat.json.error, opMat.json.data?.plan?.riskClass], requester: opLife?.requesterUserId, self: [opSelf.status, opSelf.json.error], brief: opBriefAfterSelf?.status, opSelfAudited, owner: [ownerApproves.status, ownerApproves.json.error] }));

    const ownMat = await post('/transformation/materialize', { request: YELLOW_REQUEST, approved: true }, { token: null });
    const ownBriefId = ownMat.json.data?.scopeBriefId as string | undefined;
    const ownLife = ownMat.json.data?.lifecycleId ? lj.getKingmakerLifecycle({ tenantId: TP, lifecycleId: ownMat.json.data.lifecycleId }) : undefined;
    const ownSelf = await post('/operating/kingmaker/scope-brief/transition', { briefId: ownBriefId, decision: 'APPROVE' }, { token: null });
    const ownBriefAfterSelf = ownBriefId ? lj.getScopeBrief({ tenantId: TP, briefId: ownBriefId }) : undefined;
    const opApproves = await post('/operating/kingmaker/scope-brief/transition', { briefId: ownBriefId, decision: 'APPROVE' }, { token: opPrimary });
    check('TB-02 the same holds for the loopback ROOT owner: materialized with requester root-owner, the owner\'s own approval is refused 403 and the brief stays pending; a distinct OPERATOR of the tenant approves it',
      ownMat.status === 200 && ownLife?.requesterUserId === 'root-owner' && Boolean(ownBriefId)
        && ownSelf.status === 403 && ownBriefAfterSelf?.status === 'PENDING_APPROVAL'
        && opApproves.status === 200 && opApproves.json.data?.decision === 'APPROVE',
      JSON.stringify({ mat: ownMat.status, requester: ownLife?.requesterUserId, self: [ownSelf.status, ownSelf.json.error], brief: ownBriefAfterSelf?.status, op: [opApproves.status, opApproves.json.error] }));

    const primaryLifecyclesBefore = lj.listKingmakerLifecycles(TP).length;
    const foreignLifecyclesBefore = lj.listKingmakerLifecycles(TA).length;
    const anonMat = await post('/transformation/materialize', { request: YELLOW_REQUEST, approved: true }, { anonymous: true });
    const spoofHeaderMat = await post('/transformation/materialize', { request: GREEN_REQUEST, approved: true }, { token: opForeign, tenant: TP });
    const spoofBodyMat = await post('/transformation/materialize', { request: GREEN_REQUEST, approved: true, tenantId: TP }, { token: opForeign });
    const spoofPlan = await post('/transformation/plan', { request: GREEN_REQUEST }, { token: opForeign, tenant: TP });
    const ownPlan = await post('/transformation/plan', { request: GREEN_REQUEST }, { token: opForeign });
    check('TB-03 /api/transformation: an anonymous materialize is refused 401 and a caller naming another tenant (x-tenant-id or body) is refused 403 TENANT_ACCESS_DENIED — no lifecycle is entered anywhere; with no tenant named, a plan is made in the caller\'s own tenant',
      anonMat.status === 401 && anonMat.json.error === 'APPROVER_NOT_AUTHENTICATED'
        && spoofHeaderMat.status === 403 && spoofHeaderMat.json.error === 'TENANT_ACCESS_DENIED'
        && spoofBodyMat.status === 403 && spoofBodyMat.json.error === 'TENANT_ACCESS_DENIED'
        && spoofPlan.status === 403 && spoofPlan.json.error === 'TENANT_ACCESS_DENIED'
        && ownPlan.status === 200 && ownPlan.json.data?.plan?.tenantId === TA
        && lj.listKingmakerLifecycles(TP).length === primaryLifecyclesBefore && lj.listKingmakerLifecycles(TA).length === foreignLifecyclesBefore,
      JSON.stringify({ anon: [anonMat.status, anonMat.json.error], header: [spoofHeaderMat.status, spoofHeaderMat.json.error], body: [spoofBodyMat.status, spoofBodyMat.json.error], plan: [spoofPlan.status, ownPlan.status, ownPlan.json.data?.plan?.tenantId] }));

    // ── /api/operating: reads are bound to the session tenant ─────────────────────────────────────────
    os.createOperatingProject({ tenantId: TP, surface: 'SOLOMON_CUSTOMER', title: 'PRIMARY-ONLY project' });
    os.createOperatingProject({ tenantId: TA, surface: 'SOLOMON_CUSTOMER', title: 'FOREIGN-ONLY project' });
    const stateSpoofHeader = await get('/operating/state', { token: opForeign, tenant: TP });
    const stateSpoofQuery = await get(`/operating/state?tenantId=${TP}`, { token: opForeign });
    const stateOwn = await get('/operating/state', { token: opForeign });
    const stateOwnNamed = await get('/operating/state', { token: opForeign, tenant: TA });
    const statePrimary = await get('/operating/state', { token: opPrimary });
    const titles = (r: { json: any }) => (r.json.data?.projects ?? []).map((p: { title: string }) => p.title);
    check('TB-04 GET /api/operating/state: a session naming another tenant (x-tenant-id or ?tenantId) is refused 403 and sees none of its data; the session\'s own tenant (unnamed or named) still reads, and only its own projects',
      stateSpoofHeader.status === 403 && stateSpoofHeader.json.error === 'TENANT_ACCESS_DENIED' && !JSON.stringify(stateSpoofHeader.json).includes('PRIMARY-ONLY')
        && stateSpoofQuery.status === 403
        && stateOwn.status === 200 && stateOwn.json.data?.tenantId === TA && titles(stateOwn).includes('FOREIGN-ONLY project') && !titles(stateOwn).includes('PRIMARY-ONLY project')
        && stateOwnNamed.status === 200 && stateOwnNamed.json.data?.tenantId === TA
        && statePrimary.status === 200 && titles(statePrimary).includes('PRIMARY-ONLY project') && !titles(statePrimary).includes('FOREIGN-ONLY project'),
      JSON.stringify({ spoof: [stateSpoofHeader.status, stateSpoofQuery.status], own: [stateOwn.status, stateOwn.json.data?.tenantId, titles(stateOwn)], primary: titles(statePrimary) }));

    const listSpoof = await get('/operating/kingmaker/lifecycle', { token: opForeign, tenant: TP });
    const listOwn = await get('/operating/kingmaker/lifecycle', { token: opForeign });
    const listPrimary = await get('/operating/kingmaker/lifecycle', { token: opPrimary });
    const primaryIds = lj.listKingmakerLifecycles(TP).map((l) => l.lifecycleId);
    check('TB-05 GET /api/operating/kingmaker/lifecycle: naming another tenant is refused 403; the caller\'s own listing never contains another tenant\'s lifecycles; the primary session still lists its own',
      listSpoof.status === 403 && listSpoof.json.error === 'TENANT_ACCESS_DENIED'
        && listOwn.status === 200 && (listOwn.json.data?.lifecycles ?? []).every((l: { tenantId: string; lifecycleId: string }) => l.tenantId === TA && !primaryIds.includes(l.lifecycleId))
        && listPrimary.status === 200 && primaryIds.length >= 2 && primaryIds.every((id) => (listPrimary.json.data?.lifecycles ?? []).some((l: { lifecycleId: string }) => l.lifecycleId === id)),
      JSON.stringify({ spoof: listSpoof.status, own: listOwn.json.data?.lifecycles?.length, primary: [listPrimary.status, listPrimary.json.data?.lifecycles?.length, primaryIds.length] }));

    // ── /api/operating: founder review (create + transition) ─────────────────────────────────────────
    const reviewBody = { requestClass: 'PROTECTED_CHANGE', requestPlain: 'Change a protected capability.', customerFacingPlain: 'Waiting for founder review.', kingmakerFacingPlain: 'Protected change needs founder review.' };
    const reviewsIn = (t: string) => os.listOperatingState(t).founderReviews.length;
    const primaryReviewsBefore = reviewsIn(TP);
    const frSpoof = await post('/operating/founder-review', reviewBody, { token: opForeign, tenant: TP });
    const frAnon = await post('/operating/founder-review', reviewBody, { anonymous: true });
    const frForged = await post('/operating/founder-review', { ...reviewBody, requesterUserId: 'someone-else' }, { token: opPrimary });
    const frOwn = await post('/operating/founder-review', reviewBody, { token: opPrimary });
    const reviewId = frOwn.json.data?.review?.reviewId as string | undefined;
    check('TB-06 POST /api/operating/founder-review: another tenant named → 403 TENANT_ACCESS_DENIED, anonymous → 401, a typed-in requesterUserId naming someone else → 403 REQUESTER_MISMATCH, none of them creates a review; the session creates one in its own tenant with ITSELF as requester',
      frSpoof.status === 403 && frSpoof.json.error === 'TENANT_ACCESS_DENIED'
        && frAnon.status === 401 && frForged.status === 403 && frForged.json.error === 'REQUESTER_MISMATCH'
        && frOwn.status === 201 && frOwn.json.data?.review?.requesterUserId === 'op-primary' && frOwn.json.data?.review?.tenantId === TP
        && reviewsIn(TP) === primaryReviewsBefore + 1,
      JSON.stringify({ spoof: [frSpoof.status, frSpoof.json.error], anon: frAnon.status, forged: [frForged.status, frForged.json.error], own: [frOwn.status, frOwn.json.data?.review?.requesterUserId], count: [primaryReviewsBefore, reviewsIn(TP)] }));

    const reviewStatus = () => os.listOperatingState(TP).founderReviews.find((r) => r.reviewId === reviewId)?.status;
    const statusBefore = reviewStatus();
    const frtSpoof = await post('/operating/founder-review/transition', { reviewId, decision: 'APPROVE' }, { token: rootForeign, tenant: TP });
    const frtForeignOwnTenant = await post('/operating/founder-review/transition', { reviewId, decision: 'APPROVE' }, { token: rootForeign });
    const statusAfterForeign = reviewStatus();
    const frtSelf = await post('/operating/founder-review/transition', { reviewId, decision: 'APPROVE' }, { token: opPrimary });
    const frtOwner = await post('/operating/founder-review/transition', { reviewId, decision: 'APPROVE' }, { token: ownerToken });
    check('TB-07 POST /api/operating/founder-review/transition: a ROOT of another tenant naming this one is refused 403 TENANT_ACCESS_DENIED, and unnamed it acts in its own tenant where the review does not exist (refused) — the review is unchanged; the requester\'s self-approval is refused; the tenant\'s distinct ROOT approves it',
      frtSpoof.status === 403 && frtSpoof.json.error === 'TENANT_ACCESS_DENIED'
        && frtForeignOwnTenant.status === 403 && frtForeignOwnTenant.json.error !== undefined
        && statusAfterForeign === statusBefore && frtSelf.status === 403
        && frtOwner.status === 200 && reviewStatus() !== statusBefore,
      JSON.stringify({ spoof: [frtSpoof.status, frtSpoof.json.error], foreignOwn: [frtForeignOwnTenant.status, frtForeignOwnTenant.json.error], statusBefore, statusAfterForeign, self: [frtSelf.status, frtSelf.json.error], owner: [frtOwner.status, frtOwner.json.error, reviewStatus()] }));

    // ── /api/operating: scope brief transition ───────────────────────────────────────────────────────
    const pending = lj.enterKingmakerLifecycle({ tenantId: TP, title: 'Pending brief', requestPlain: YELLOW_REQUEST, requesterUserId: 'someone-in-primary' });
    const briefId = pending.brief!.briefId;
    const sbSpoof = await post('/operating/kingmaker/scope-brief/transition', { briefId, decision: 'APPROVE' }, { token: opForeign, tenant: TP });
    const sbSpoofBody = await post('/operating/kingmaker/scope-brief/transition', { briefId, decision: 'REJECT', tenantId: TP }, { token: opForeign });
    const sbForeignOwn = await post('/operating/kingmaker/scope-brief/transition', { briefId, decision: 'APPROVE' }, { token: opForeign });
    const briefAfterForeign = lj.getScopeBrief({ tenantId: TP, briefId })?.status;
    const sbPrimary = await post('/operating/kingmaker/scope-brief/transition', { briefId, decision: 'APPROVE' }, { token: opPrimary });
    check('TB-08 POST /api/operating/kingmaker/scope-brief/transition: another tenant\'s session naming this tenant (header or body) is refused 403 TENANT_ACCESS_DENIED; unnamed it cannot reach the brief (refused in its own tenant); the brief stays PENDING_APPROVAL; a same-tenant distinct approver approves it',
      sbSpoof.status === 403 && sbSpoof.json.error === 'TENANT_ACCESS_DENIED'
        && sbSpoofBody.status === 403 && sbSpoofBody.json.error === 'TENANT_ACCESS_DENIED'
        && sbForeignOwn.status === 403 && sbForeignOwn.json.error !== 'TENANT_ACCESS_DENIED'
        && briefAfterForeign === 'PENDING_APPROVAL'
        && sbPrimary.status === 200 && sbPrimary.json.data?.decision === 'APPROVE',
      JSON.stringify({ spoof: [sbSpoof.status, sbSpoof.json.error], body: [sbSpoofBody.status, sbSpoofBody.json.error], foreignOwn: [sbForeignOwn.status, sbForeignOwn.json.error], brief: briefAfterForeign, primary: [sbPrimary.status, sbPrimary.json.error] }));

    // ── /api/operating: build-program transition + validation ────────────────────────────────────────
    const green = lj.enterKingmakerLifecycle({ tenantId: TP, title: 'Green program', requestPlain: GREEN_REQUEST, requesterUserId: 'someone-in-primary' });
    await bw.whenKingmakerWorkerIdle();
    const programId = green.program!.programId;
    const programStatus = () => bp.getBuildProgram({ tenantId: TP, programId })!.status;
    const before = programStatus();
    const target = before === 'BLOCKED' ? 'QUEUED' : 'BLOCKED';
    const btSpoof = await post('/operating/build-program/transition', { programId, toStatus: target, reason: 'spoofed' }, { token: rootForeign, tenant: TP });
    const btSpoofQuery = await fetch(`${base}/operating/build-program/transition?tenantId=${TP}`, { method: 'POST', headers: headers({ token: rootForeign }), body: JSON.stringify({ programId, toStatus: target }) });
    const btForeignOwn = await post('/operating/build-program/transition', { programId, toStatus: target, reason: 'own tenant' }, { token: rootForeign });
    const afterForeign = programStatus();
    const bvSpoof = await post('/operating/build-program/validation', { programId, proofs: [{ name: 'forged', passed: true, evidence: 'none' }] }, { token: rootForeign, tenant: TP });
    const btOperator = await post('/operating/build-program/transition', { programId, toStatus: target, reason: 'tenant operator' }, { token: opPrimary });
    const afterOperator = programStatus();
    const btPrimary = await post('/operating/build-program/transition', { programId, toStatus: target, reason: 'tenant ROOT' }, { token: ownerToken });
    await bw.whenKingmakerWorkerIdle();
    check('TB-09 transition requires ROOT in the session tenant: foreign tenant claims are refused, unnamed foreign programs are not found, OPERATOR cannot move state, own ROOT can; validation remains tenant-bound',
      btSpoof.status === 403 && btSpoof.json.error === 'ROOT_IN_TENANT_REQUIRED' && btSpoofQuery.status === 403
        && btForeignOwn.status === 404 && btForeignOwn.json.error === 'PROGRAM_NOT_FOUND' && afterForeign === before
        && bvSpoof.status === 403 && bvSpoof.json.error === 'TENANT_ACCESS_DENIED'
        && btOperator.status === 403 && btOperator.json.error === 'ROOT_REQUIRED' && afterOperator === before
        && btPrimary.status === 200 && programStatus() === target,
      JSON.stringify({ before, target, spoof: [btSpoof.status, btSpoof.json.error], query: btSpoofQuery.status, foreignOwn: [btForeignOwn.status, btForeignOwn.json.error], afterForeign, bv: [bvSpoof.status, bvSpoof.json.error], primary: [btPrimary.status, btPrimary.json.error, programStatus()] }));

    // ── /api/capability-acquisition/gaps/* (ROOT-gated) ──────────────────────────────────────────────
    const primaryGap = () => gaps.detectCapabilityGaps({ tenantId: TP, threshold: 1 }).length;
    const foreignGap = () => gaps.detectCapabilityGaps({ tenantId: TA, threshold: 1 }).length;
    const gapsBefore = primaryGap();
    const sigHeader = await post('/capability-acquisition/gaps/signal', { capability: 'spoofed label printer' }, { token: rootForeign, tenant: TP });
    const sigBody = await post('/capability-acquisition/gaps/signal', { capability: 'spoofed label printer', tenantId: TP }, { token: rootForeign });
    const listSpoofGaps = await get('/capability-acquisition/gaps?threshold=1', { token: rootForeign, tenant: TP });
    const lifecyclesBeforeScan = lj.listKingmakerLifecycles(TP).length;
    const scanSpoof = await post('/capability-acquisition/gaps/scan', { threshold: 1 }, { token: rootForeign, tenant: TP });
    check('TB-10 /api/capability-acquisition/gaps/{signal,list,scan}: a ROOT homed in another tenant naming this one (header or body) is refused 403 TENANT_ACCESS_DENIED — no gap is signalled, none is listed, and a scan enters no lifecycle there',
      sigHeader.status === 403 && sigHeader.json.error === 'TENANT_ACCESS_DENIED' && sigBody.status === 403
        && listSpoofGaps.status === 403 && scanSpoof.status === 403
        && primaryGap() === gapsBefore && lj.listKingmakerLifecycles(TP).length === lifecyclesBeforeScan,
      JSON.stringify({ sig: [sigHeader.status, sigHeader.json.error, sigBody.status], list: listSpoofGaps.status, scan: scanSpoof.status, gaps: [gapsBefore, primaryGap()] }));

    const sigOwn = await post('/capability-acquisition/gaps/signal', { capability: 'foreign label printer', userId: 'typed-in-user' }, { token: rootForeign });
    const listOwnGaps = await get('/capability-acquisition/gaps?threshold=1', { token: rootForeign });
    const signalRow = audit(TA).reverse().find((e) => e.payloadJson.includes('foreign-label-printer'));
    const sigOwner = await post('/capability-acquisition/gaps/signal', { capability: 'primary label printer' }, { token: ownerToken, tenant: TP });
    const nonRoot = await get('/capability-acquisition/gaps', { token: opPrimary });
    check('TB-11 the ROOT session\'s own tenant still works: a signal lands in ITS tenant, attributed to the session identity (a body userId is ignored), and its gap listing shows it; the primary ROOT naming its own tenant signals there; a non-ROOT session is still 403 at the mount',
      sigOwn.status === 200 && foreignGap() >= 1 && signalRow?.userId === 'root-foreign'
        && listOwnGaps.status === 200 && (listOwnGaps.json.gaps ?? []).some((g: { capabilityKey: string }) => g.capabilityKey === 'foreign-label-printer')
        && !(listOwnGaps.json.gaps ?? []).some((g: { capabilityKey: string }) => g.capabilityKey === 'primary-label-printer')
        && sigOwner.status === 200 && primaryGap() === gapsBefore + 1
        && nonRoot.status === 403,
      JSON.stringify({ own: [sigOwn.status, foreignGap(), signalRow?.userId], list: [listOwnGaps.status, listOwnGaps.json.gaps?.map((g: { capabilityKey: string }) => g.capabilityKey)], owner: [sigOwner.status, primaryGap()], nonRoot: nonRoot.status }));

    // ── The session's own tenant, named explicitly, is never refused ─────────────────────────────────
    const namedOwn = await get('/operating/kingmaker/lifecycle', { token: opPrimary, tenant: TP });
    const namedOwnLoopback = await get('/operating/state', { token: null, tenant: TP });
    const loopbackSpoof = await get('/operating/state', { token: null, tenant: TA });
    check('TB-12 naming the session\'s own tenant is allowed (bearer and loopback owner); the loopback owner naming another tenant is refused like anyone else',
      namedOwn.status === 200 && namedOwnLoopback.status === 200 && namedOwnLoopback.json.data?.tenantId === TP
        && loopbackSpoof.status === 403 && loopbackSpoof.json.error === 'TENANT_ACCESS_DENIED',
      JSON.stringify({ namedOwn: namedOwn.status, loopback: [namedOwnLoopback.status, namedOwnLoopback.json.data?.tenantId], loopbackSpoof: loopbackSpoof.status }));
  } finally {
    server.close();
  }
  await bw.whenKingmakerWorkerIdle();
  assert.equal(passed, TOTAL, `expected ${TOTAL} checks, ran ${passed}`);
  console.log(`\nTENANT_BOUND_OPERATING_ROUTES PASS ${passed}/${TOTAL}`);
}

main()
  .then(() => { rmSync(root, { recursive: true, force: true }); process.exit(0); })
  .catch((error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : error);
    rmSync(root, { recursive: true, force: true });
    process.exit(1);
  });
