#!/usr/bin/env tsx
// Route-level governance proof for the 5 tool-scouting capabilities wired into
// the HTTP runtime: paid-media audit (Claude Ads), Trading/Finance, HyperFrames
// video, Open-Gen image, and camofox browser capture. Boots a real ephemeral
// express app, mounts each router at its production path, and drives it with
// fetch — proving the governed envelopes and fail-closed behavior at the HTTP
// boundary. No executor/network/GPU is wired, so renders/captures must fail
// closed and analysis stays draft-only. Nothing here executes.

import assert from 'node:assert/strict';
import express from '../../server/node_modules/express/index.js';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { sharedConnectorPermissionGrantRuntime } from '../../server/src/runtime/connector-permission-grants.js';
import { paidMediaAuditRouter } from '../../server/src/routes/paid-media-audit.js';
import { tradingRouter } from '../../server/src/routes/trading.js';
import { hyperframesRouter } from '../../server/src/routes/hyperframes.js';
import { openGenRouter } from '../../server/src/routes/open-gen.js';
import { camofoxRouter } from '../../server/src/routes/camofox.js';

interface Result { test: string; pass: boolean; detail: string }
const results: Result[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON TOOL ROUTES GOVERNANCE PROOF (HTTP layer)');
  console.log('============================================================\n');

  initDb();
  createTenant('primary', 'Local operator', 'standard');
  sharedConnectorPermissionGrantRuntime.resetForTests();

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  // Mounted at their production paths (auth/tier gates live in index.ts and are
  // exercised there; here we prove the governed business behavior of each router).
  app.use('/api/paid-media-audit', paidMediaAuditRouter);
  app.use('/api/trading', tradingRouter);
  app.use('/api/hyperframes', hyperframesRouter);
  app.use('/api/open-gen', openGenRouter);
  app.use('/api/camofox', camofoxRouter);

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;

  const get = async (path: string) => {
    const r = await fetch(`${base}${path}`);
    return { status: r.status, body: (await r.json()) as any };
  };
  const post = async (path: string, payload: unknown) => {
    const r = await fetch(`${base}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    return { status: r.status, body: (await r.json()) as any };
  };

  try {
    // ---------------------------------------------------------------- Claude Ads
    const adsContract = await get('/api/paid-media-audit/contract');
    check('ADS-01 GET /contract exposes the BUSINESS_SCALING governance contract',
      adsContract.status === 200 && adsContract.body.ok === true && adsContract.body.data.capabilityId === 'BUSINESS_SCALING'
        && !!adsContract.body.data.contract,
      `capabilityId=${adsContract.body?.data?.capabilityId}`);

    const audit = await post('/api/paid-media-audit/audit', {
      tenantId: 'primary', userId: 'op-1', runId: 'run-ads-1', accessMode: 'CORPORATE',
      metrics: [
        { campaignId: 'c1', platform: 'GOOGLE_ADS', kind: 'SPEND', value: 1000, state: 'VERIFIED', label: 'spend' },
        { campaignId: 'c1', platform: 'GOOGLE_ADS', kind: 'CONVERSIONS', value: 0, state: 'VERIFIED', label: 'conv' },
        { campaignId: 'c1', platform: 'GOOGLE_ADS', kind: 'REVENUE', value: null, state: 'UNVERIFIED', label: 'rev' },
      ],
      objective: 'reduce wasted spend',
    });
    check('ADS-02 POST /audit => DRAFT, never executes; unverified metric surfaced',
      audit.status === 200 && audit.body.ok === true && audit.body.data.releaseState === 'DRAFT'
        && audit.body.data.executed === false && Array.isArray(audit.body.data.unverifiedMetricKeys),
      `releaseState=${audit.body?.data?.releaseState}, executed=${audit.body?.data?.executed}`);

    const planWrite = await post('/api/paid-media-audit/plan-write', {
      tenantId: 'primary', requestedBy: 'op-1', accessMode: 'CORPORATE', connectorId: 'google-ads',
      platform: 'GOOGLE_ADS', changeSummary: 'pause wasteful ad group', diffPresented: 'ad group A: ACTIVE -> PAUSED',
      operatorConfirmed: true, approvedBy: 'owner-2',
    });
    check('ADS-03 POST /plan-write is planning-only (allowed:false, executed:false)',
      planWrite.status === 200 && planWrite.body.ok === true && planWrite.body.data.allowed === false
        && planWrite.body.data.executed === false && planWrite.body.data.requiresApproval === true,
      `allowed=${planWrite.body?.data?.allowed}, executed=${planWrite.body?.data?.executed}`);

    const adsFailClosed = await post('/api/paid-media-audit/audit', {
      tenantId: 'primary', userId: 'op-1', runId: '', accessMode: 'CORPORATE', metrics: [],
    });
    check('ADS-04 POST /audit with empty runId => fail-closed 422 (no fabricated audit)',
      adsFailClosed.status === 422 && adsFailClosed.body.ok === false && adsFailClosed.body.error === 'fail_closed',
      `status=${adsFailClosed.status}, error=${adsFailClosed.body?.error}`);

    // ------------------------------------------------------------------- Trading
    const tradeContract = await get('/api/trading/contract');
    check('TRD-01 GET /contract exposes no-autonomous-trading + simulation!=execution invariants',
      tradeContract.status === 200 && tradeContract.body.data.capabilityId === 'BUSINESS_SCALING'
        && tradeContract.body.data.contract.noAutonomousTrading === true
        && tradeContract.body.data.contract.simulationIsNotExecution === true,
      `noAutonomousTrading=${tradeContract.body?.data?.contract?.noAutonomousTrading}`);

    const analysis = await post('/api/trading/analysis', {
      tenantId: 'primary', userId: 'op-1', runId: 'run-trd-1', accessMode: 'CORPORATE',
      observations: [
        { metricKey: 'aapl/price', label: 'AAPL price', assetClass: 'EQUITY', symbol: 'AAPL', kind: 'PRICE', value: 200, unit: 'USD', sourceId: 'feed', sourceKind: 'UPLOAD', state: 'VERIFIED' },
        { metricKey: 'aapl/return', label: 'AAPL 30d', assetClass: 'EQUITY', symbol: 'AAPL', kind: 'RETURN', value: -8, unit: 'PERCENT', sourceId: 'feed', sourceKind: 'UPLOAD', state: 'VERIFIED' },
      ],
    });
    check('TRD-02 POST /analysis => DRAFT idea, never executes',
      analysis.status === 200 && analysis.body.data.releaseState === 'DRAFT' && analysis.body.data.executed === false
        && Array.isArray(analysis.body.data.ideas),
      `releaseState=${analysis.body?.data?.releaseState}, ideas=${analysis.body?.data?.ideas?.length}`);

    const backtest = await post('/api/trading/backtest', {
      tenantId: 'primary', userId: 'op-1', runId: 'run-bt-1', strategyName: 'sma-cross',
      series: [
        { timestamp: '2026-01-01', close: 100, verified: true },
        { timestamp: '2026-02-01', close: 110, verified: true },
        { timestamp: '2026-03-01', close: 130, verified: false },
      ],
    });
    check('TRD-03 POST /backtest is an explicit SIMULATION, not reality, not execution',
      backtest.status === 200 && backtest.body.data.kind === 'SIMULATION' && backtest.body.data.isReality === false
        && backtest.body.data.executed === false,
      `kind=${backtest.body?.data?.kind}, isReality=${backtest.body?.data?.isReality}`);

    const baseOrder = {
      tenantId: 'primary', requestedBy: 'op-1', accessMode: 'CORPORATE', connectorId: 'alpaca',
      symbol: 'AAPL', assetClass: 'EQUITY', side: 'SELL', quantity: 10, orderType: 'MARKET',
      changeSummary: 'trim AAPL', diffPresented: 'AAPL 40 -> 30', operatorConfirmed: true, approvedBy: 'owner-2',
    };
    const planOrder = await post('/api/trading/plan-order', baseOrder);
    check('TRD-04 POST /plan-order is planning-only; autonomous trading blocked',
      planOrder.status === 200 && planOrder.body.data.allowed === false && planOrder.body.data.executed === false
        && planOrder.body.data.autonomousTradingBlocked === true,
      `allowed=${planOrder.body?.data?.allowed}, autonomousTradingBlocked=${planOrder.body?.data?.autonomousTradingBlocked}`);

    const guaranteedOrder = await post('/api/trading/plan-order', { ...baseOrder, rationale: 'this is a guaranteed 100% return, risk-free' });
    check('TRD-05 POST /plan-order refuses guaranteed-return framing',
      guaranteedOrder.status === 200 && Array.isArray(guaranteedOrder.body.data.blockers)
        && guaranteedOrder.body.data.blockers.some((b: string) => b.startsWith('GUARANTEED_RETURN_CLAIM_REFUSED')),
      `blockers=${JSON.stringify(guaranteedOrder.body?.data?.blockers)}`);

    // ---------------------------------------------------------------- HyperFrames
    const hfContract = await get('/api/hyperframes/contract');
    check('HF-01 GET /contract identifies the media.hyperframes_video adapter',
      hfContract.status === 200 && hfContract.body.data.adapterId === 'media.hyperframes_video',
      `adapterId=${hfContract.body?.data?.adapterId}`);

    const hfDoctor = await get('/api/hyperframes/doctor');
    check('HF-02 GET /doctor reports a truthful toolchain status',
      hfDoctor.status === 200 && hfDoctor.body.ok === true && typeof hfDoctor.body.data.status === 'string',
      `status=${hfDoctor.body?.data?.status}`);

    const hfValidateBad = await post('/api/hyperframes/validate', { nonsense: true });
    check('HF-03 POST /validate rejects an invalid contract (422)',
      hfValidateBad.status === 422 && hfValidateBad.body.ok === false,
      `status=${hfValidateBad.status}`);

    const hfRender = await post('/api/hyperframes/render', { nonsense: true });
    check('HF-04 POST /render fails closed (BLOCKED, not produced) with no executor',
      hfRender.status === 200 && hfRender.body.ok === true && hfRender.body.data.status === 'BLOCKED'
        && hfRender.body.data.produced === false,
      `status=${hfRender.body?.data?.status}, produced=${hfRender.body?.data?.produced}`);

    // ------------------------------------------------------------------- Open-Gen
    const ogContract = await get('/api/open-gen/contract');
    check('OG-01 GET /contract identifies the media.open_gen_image adapter',
      ogContract.status === 200 && ogContract.body.data.adapterId === 'media.open_gen_image',
      `adapterId=${ogContract.body?.data?.adapterId}`);

    const ogLaneCloud = await get('/api/open-gen/lane?model=nano-banana');
    const ogLaneLocal = await get('/api/open-gen/lane?model=sdxl');
    check('OG-02 GET /lane classifies cloud vs local lanes',
      ogLaneCloud.body.data.lane === 'MUAPI_CLOUD' && ogLaneLocal.body.data.lane === 'LOCAL_SDCPP',
      `cloud=${ogLaneCloud.body?.data?.lane}, local=${ogLaneLocal.body?.data?.lane}`);

    const ogCloudRender = await post('/api/open-gen/render', {
      schemaVersion: 'open-gen-image-v1', model: 'nano-banana', prompt: 'a crest', width: 1024, height: 1024,
      seed: 42, steps: 30, outputName: 'x.png', governance: { networkAccess: 'DENIED', providerTokenRequired: false },
    });
    check('OG-03 POST /render cloud model => CONFIG_HOLD governed provider (not run, not hidden)',
      ogCloudRender.status === 200 && ogCloudRender.body.data.status === 'CONFIG_HOLD'
        && ogCloudRender.body.data.produced === false && ogCloudRender.body.data.lane === 'MUAPI_CLOUD',
      `status=${ogCloudRender.body?.data?.status}, lane=${ogCloudRender.body?.data?.lane}`);

    const ogValidateBad = await post('/api/open-gen/validate', { schemaVersion: 'nope' });
    check('OG-04 POST /validate rejects an invalid contract (422)',
      ogValidateBad.status === 422 && ogValidateBad.body.ok === false,
      `status=${ogValidateBad.status}`);

    // --------------------------------------------------------------------- Camofox
    const cfContract = await get('/api/camofox/contract');
    check('CF-01 GET /contract discloses anti-bypass invariants',
      cfContract.status === 200 && cfContract.body.data.adapterId === 'browser.camofox_capture'
        && Array.isArray(cfContract.body.data.prohibitedCapabilities)
        && cfContract.body.data.prohibitedCapabilities.includes('third-party security bypass'),
      `prohibited=${JSON.stringify(cfContract.body?.data?.prohibitedCapabilities)?.slice(0, 48)}…`);

    const cfNoApproval = await post('/api/camofox/capture', {
      url: 'https://example.com/menu', tenantId: 'primary', userId: 'op-1', purpose: 'recon', operatorApproved: false,
    });
    check('CF-02 POST /capture without operator approval => BLOCKED, not produced',
      cfNoApproval.status === 200 && cfNoApproval.body.data.status === 'BLOCKED' && cfNoApproval.body.data.produced === false
        && String(cfNoApproval.body.data.reason).startsWith('OPERATOR_APPROVAL_REQUIRED'),
      `status=${cfNoApproval.body?.data?.status}, reason=${String(cfNoApproval.body?.data?.reason).slice(0, 28)}…`);

    const cfPrivate = await post('/api/camofox/capture', {
      url: 'http://192.168.1.10/admin', tenantId: 'primary', userId: 'op-1', purpose: 'recon', operatorApproved: true,
    });
    check('CF-03 POST /capture of a non-public target => BLOCKED (no access-control bypass)',
      cfPrivate.status === 200 && cfPrivate.body.data.status === 'BLOCKED'
        && String(cfPrivate.body.data.reason).startsWith('URL_UNSAFE'),
      `status=${cfPrivate.body?.data?.status}, reason=${String(cfPrivate.body?.data?.reason).slice(0, 28)}…`);

    const failed = results.filter((r) => !r.pass).length;
    console.log('\n============================================================');
    console.log(`  SOLOMON TOOL ROUTES: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
    console.log('============================================================');
    if (failed > 0) process.exit(1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
