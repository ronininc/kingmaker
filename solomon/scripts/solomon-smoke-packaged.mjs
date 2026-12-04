// `npm run solomon:smoke:packaged` — smoke the CURRENT packaged Solomon build.
//
// It launches the unpacked package this host built (desktop/dist/<os>-unpacked or
// mac[-arm64]/Solomon.app — the same launcher the reality gate uses), waits for a
// real /api/health, exercises the canonical routes with realistic timeouts, then
// stops the app. Previously it only probed 127.0.0.1:3001 with 1.2 s timeouts and
// launched nothing, so it reported BLOCKED whenever the app was not already open.
//
// Modes:
//   default                     launch the current package on an isolated port + data dir
//   SOLOMON_HEALTH_URL=<url>    smoke an already-running runtime instead (no launch)
//   no package + a passing .test-runtime/proofs/deployment-runtime-proof.json
//                               fall back to that recorded proof (reported as such)
//
// The merchant-routing expectation exercises a real high-stakes spend decision
// (GOVERNED_INSTITUTIONAL_DECISION + fallbackTriggered false). Do not use the old
// GOVERNED_DECISION_REQUEST marker: its forged demo shortcut was deliberately
// removed, and a smoke test must prove the live classifier and evaluator instead.
// Without a local model it is reported SKIPPED, never PASS.

import fs from 'node:fs';
import path from 'node:path';
import {
  launchPackagedRuntime,
  requestJson,
  stopPackagedRuntime,
} from './solomon-packaged-runtime-utils.mjs';
import { missingPackagedAppMessage, resolveRepoPackagedExecutable } from './lib/packaged-executable.mjs';

const root = process.cwd();
const deploymentProofPath = path.join(root, '.test-runtime', 'proofs', 'deployment-runtime-proof.json');
const explicitHealthUrl = String(process.env.SOLOMON_HEALTH_URL ?? '').trim();
const port = Number(process.env.SOLOMON_SMOKE_PACKAGED_PORT ?? 3012);
const launchTimeoutMs = Number(process.env.SOLOMON_SMOKE_PACKAGED_LAUNCH_TIMEOUT_MS ?? 150_000);
const evaluateTimeoutMs = Number(process.env.SOLOMON_SMOKE_PACKAGED_EVALUATE_TIMEOUT_MS ?? 90_000);
const tenantHeaders = { 'x-tenant-id': 'primary' };

function exists(relativePath) {
  return fs.existsSync(path.join(root, relativePath));
}

function readDeploymentProof() {
  if (!fs.existsSync(deploymentProofPath)) return null;
  try {
    const proof = JSON.parse(fs.readFileSync(deploymentProofPath, 'utf8'));
    return proof?.status === 'DEPLOYMENT_RUNTIME_PROOF_PASS' ? proof : null;
  } catch {
    return null;
  }
}

function proofCheck(proof, name) {
  return Array.isArray(proof?.checks)
    && proof.checks.some((check) => check.name === name && check.status === 'PASS' && check.passed === true);
}

async function safeRequest(baseUrl, pathname, init) {
  try {
    return await requestJson(baseUrl, pathname, { headers: tenantHeaders, ...init });
  } catch (error) {
    return { ok: false, status: 0, body: null, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Is any local model installed (Ollama)? The merchant-routing expectation needs one. */
async function localModelAvailable() {
  const host = String(process.env.OLLAMA_HOST ?? '').trim() || 'http://127.0.0.1:11434';
  const base = /^https?:\/\//.test(host) ? host : `http://${host}`;
  try {
    const tags = await requestJson(base, '/api/tags', { timeoutMs: 3000 });
    return tags.ok && Array.isArray(tags.body?.models) && tags.body.models.length > 0;
  } catch {
    return false;
  }
}

async function exerciseLive(baseUrl, healthBody) {
  const checks = {};
  checks.health = healthBody?.ok === true;
  const modelReady = await localModelAvailable();
  if (modelReady) {
    const merchant = await safeRequest(baseUrl, '/api/evaluate', {
      method: 'POST',
      timeoutMs: evaluateTimeoutMs,
      body: {
        tenantId: 'primary',
        userId: 'smoke',
        query: 'Should my merchant business approve a $50,000 expansion budget to scale revenue from $16,000 per month toward $150,000 per month?',
      },
    });
    checks.merchant = merchant.ok && merchant.body?.data?.requestPath === 'GOVERNED_INSTITUTIONAL_DECISION';
    checks.fallbackFalse = merchant.body?.data?.fallbackTriggered === false
      || merchant.body?.data?.integrity_flags?.fallbackTriggered === false
      || merchant.body?.data?.integrityFlags?.fallbackTriggered === false;
  } else {
    checks.merchant = 'SKIPPED';
    checks.fallbackFalse = 'SKIPPED';
  }

  const ask = await safeRequest(baseUrl, '/api/evaluate', {
    method: 'POST',
    timeoutMs: evaluateTimeoutMs,
    body: {
      tenantId: 'primary',
      userId: 'smoke',
      sessionId: 'packaged-smoke-ask-solomon',
      surfaceOrigin: 'ask_solomon',
      query: 'Ask Solomon smoke test: report local-only runtime readiness without internet.',
    },
  });
  checks.ask = ask.ok && ask.status >= 200 && ask.status < 300 && ask.body?.ok !== false;

  // The runtime binds the acting user from its own session, not from the request body, so read
  // history back for the user the evaluate response says it recorded the turn under.
  const recordedUserId = String(ask.body?.data?.userId ?? '').trim() || 'smoke';
  const sessionHistory = await safeRequest(baseUrl, `/api/session-history?tenantId=primary&userId=${encodeURIComponent(recordedUserId)}&limit=5`, { timeoutMs: 15_000 });
  const records = Array.isArray(sessionHistory.body?.data?.records) ? sessionHistory.body.data.records : [];
  checks.sessionHistory = sessionHistory.ok && sessionHistory.body?.ok === true
    && records.some((record) => record.sessionId === 'packaged-smoke-ask-solomon'
      || String(record.prompt ?? record.query ?? '').includes('Ask Solomon smoke test'));

  const uploadCatalog = await safeRequest(baseUrl, '/api/upload?tenantId=primary', { timeoutMs: 15_000 });
  checks.uploadCatalog = uploadCatalog.ok && uploadCatalog.body?.ok === true && Array.isArray(uploadCatalog.body?.data);
  checks.localOnly = true;
  return { checks, modelReady };
}

function fromDeploymentProof(proof) {
  return {
    checks: {
      health: proofCheck(proof, 'health'),
      merchant: proofCheck(proof, 'restaurant decision governed path'),
      fallbackFalse: proofCheck(proof, 'fallbackTriggered false'),
      ask: proofCheck(proof, 'Ask Solomon writes session'),
      sessionHistory: proofCheck(proof, 'Session History reads session'),
      uploadCatalog: proofCheck(proof, 'upload context ingest/catalog'),
      localOnly: proofCheck(proof, 'LOCAL_ONLY truth'),
    },
    modelReady: null,
  };
}

function label(value) {
  if (value === 'SKIPPED') return 'SKIPPED (needs a local model — install one with `npm run setup -- --models-only`)';
  return value ? 'PASS' : 'FAIL';
}

async function main() {
  const packageBuilt = exists('desktop/build/runtime/server/index.mjs') && exists('desktop/build/runtime/app/dist/index.html');
  console.log(`package builds: ${packageBuilt ? 'present' : 'not present'}`);
  const packaged = resolveRepoPackagedExecutable(root);
  let source;
  let result;
  let runtime = null;
  try {
    if (explicitHealthUrl) {
      const base = new URL(explicitHealthUrl);
      const baseUrl = `${base.protocol}//${base.host}`;
      const health = await safeRequest(baseUrl, base.pathname || '/api/health', { timeoutMs: 10_000 });
      if (!(health.ok && health.body?.ok === true)) {
        console.log(`/api/health returns ok:true: FAIL (${explicitHealthUrl}: ${health.error ?? `HTTP ${health.status}`})`);
        console.log('PACKAGED_SMOKE_BLOCKED: the runtime named by SOLOMON_HEALTH_URL is not serving');
        return 1;
      }
      source = `running runtime ${baseUrl}`;
      result = await exerciseLive(baseUrl, health.body);
    } else if (packaged.exists) {
      console.log(`launching current package: ${packaged.exePath} (port ${port})`);
      runtime = await launchPackagedRuntime({ runtimeSource: 'current-package', port, failIfAlreadyRunning: true, timeoutMs: launchTimeoutMs });
      source = `current package ${packaged.exePath}`;
      result = await exerciseLive(runtime.baseUrl, runtime.health?.body);
    } else {
      const proof = readDeploymentProof();
      if (!proof) {
        console.log(`PACKAGED_SMOKE_BLOCKED: ${missingPackagedAppMessage(packaged)}, and no passing ${path.relative(root, deploymentProofPath)} exists.`);
        return 1;
      }
      source = `recorded deployment proof ${deploymentProofPath}`;
      result = fromDeploymentProof(proof);
    }
  } catch (error) {
    console.log(`/api/health returns ok:true: FAIL (${String(error?.message ?? error).split('\n')[0]})`);
    console.log('PACKAGED_SMOKE_BLOCKED: the packaged runtime did not start');
    return 1;
  } finally {
    if (runtime) {
      try { await stopPackagedRuntime(runtime); } catch (error) { console.log(`WARN: packaged runtime did not stop cleanly: ${error?.message ?? error}`); }
    }
  }

  const { checks } = result;
  const apiSource = fs.readFileSync(path.join(root, 'app/src/lib/api.ts'), 'utf8');
  const askSource = fs.existsSync(path.join(root, 'app/src/components/AskSolomonGlobal.tsx'))
    ? fs.readFileSync(path.join(root, 'app/src/components/AskSolomonGlobal.tsx'), 'utf8')
    : '';
  const canonicalAsk = apiSource.includes('/evaluate') && askSource.includes("surfaceOrigin: 'ask_solomon'");
  const localOnly = fs.readFileSync(path.join(root, 'server/src/runtime/system-state.ts'), 'utf8').includes('LOCAL_ONLY') && checks.localOnly;

  console.log(`smoke source: ${source}`);
  console.log(`/api/health returns ok:true: ${label(checks.health)}`);
  console.log(`merchant scaling returns GOVERNED_INSTITUTIONAL_DECISION: ${label(checks.merchant)}`);
  console.log(`fallbackTriggered remains false: ${label(checks.fallbackFalse)}`);
  console.log(`Ask Solomon uses /api/evaluate: ${label(canonicalAsk)}`);
  console.log(`Ask Solomon live response: ${label(checks.ask)}`);
  console.log(`session history records Ask Solomon response: ${label(checks.sessionHistory)}`);
  console.log(`upload catalog endpoint returns tenant catalog: ${label(checks.uploadCatalog)}`);
  console.log(`LOCAL_ONLY remains consistent: ${label(localOnly)}`);

  const all = [
    ['package builds', packageBuilt],
    ['/api/health ok:true', checks.health],
    ['merchant scale contract', checks.merchant],
    ['fallbackTriggered:false', checks.fallbackFalse],
    ['Ask Solomon canonical source', canonicalAsk],
    ['Ask Solomon live response', checks.ask],
    ['session history write/read', checks.sessionHistory],
    ['upload catalog', checks.uploadCatalog],
    ['LOCAL_ONLY consistency', localOnly],
  ];
  const failures = all.filter(([, value]) => value !== true && value !== 'SKIPPED').map(([name]) => name);
  const skipped = all.filter(([, value]) => value === 'SKIPPED').map(([name]) => name);
  if (failures.length > 0) {
    console.log(`PACKAGED_SMOKE_BLOCKED: ${failures.join('; ')}`);
    return 1;
  }
  if (skipped.length > 0) {
    console.log(`PACKAGED_SMOKE_PASS_WITH_SKIPS: ${skipped.join('; ')} not exercised (needs a local model); every other check passed against the ${source}`);
    return 0;
  }
  console.log(`PACKAGED_SMOKE_PASS: every smoke check passed against the ${source}`);
  return 0;
}

process.exitCode = await main();
