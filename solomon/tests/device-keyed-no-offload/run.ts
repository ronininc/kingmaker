#!/usr/bin/env tsx
/**
 * DEVICE-KEYED, NO OFFLOAD — Solomon uses only the compute of the device it is installed on (doctrine 2026-09-25)
 *
 * The compute mesh (compute-mesh, compute-mesh-dispatch, the LAN offload worker/host, the voice mesh) was
 * removed. What remains must hold these lines:
 *
 *   DKO-01  router: a capability that fits this device runs LOCAL
 *   DKO-02  router: over budget with a lighter variant → DEGRADE, running the LIGHTER weight here
 *   DKO-03  router: over budget with no lighter variant → BLOCKED (never thrash, never "send it elsewhere")
 *   DKO-04  router: executeCapabilityRoute runs DEGRADE at the routed weight and refuses BLOCKED
 *   DKO-05  HTTP /workers/capability-route: same three outcomes; any `peers` in the body are ignored
 *   DKO-06  HTTP /workers/dispatch-compute no longer exists
 *   DKO-07  a worker process on THIS machine (loopback) still registers
 *   DKO-08  a remote worker is refused — even one whose key the operator pinned
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/device-keyed-no-offload/run.ts
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import express from '../../server/node_modules/express/index.js';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void { assert.ok(cond, `FAIL ${label} ${detail}`); console.log(`PASS ${label}`); passed += 1; }

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-device-keyed-');
  await bootstrapMetaGovernanceStorage();
  const { resolveCapabilityRoute, executeCapabilityRoute } = await import('../../server/src/runtime/device-tier-capability-router.js');
  const { distributionRouter } = await import('../../server/src/routes/distribution.js');
  const runtime = await import('../../server/src/runtime/distributed-worker-runtime.js');
  runtime.initDistributedWorkerRuntime();

  const local = resolveCapabilityRoute({ capabilityId: 'twin.render', weight: 6 }, 'DESKTOP');
  check('DKO-01 fits → LOCAL', local.locus === 'LOCAL' && local.routedWeight === 6);

  const degrade = resolveCapabilityRoute({ capabilityId: 'video.gen', weight: 20, degradedWeight: 5 }, 'DESKTOP');
  check('DKO-02 over budget + lighter variant → DEGRADE at the lighter weight', degrade.locus === 'DEGRADE' && degrade.routedWeight === 5);

  const blocked = resolveCapabilityRoute({ capabilityId: 'video.gen', weight: 20 }, 'PHONE');
  check('DKO-03 over budget, nothing lighter → BLOCKED', blocked.locus === 'BLOCKED' && /FAIL_CLOSED/.test(blocked.reason) && !/peer|offload/i.test(blocked.reason));

  const ran: number[] = [];
  const out = await executeCapabilityRoute(degrade, async (_id, w) => { ran.push(w); return 'ok'; });
  await assert.rejects(() => executeCapabilityRoute(blocked, async () => 'never'), /FAIL_CLOSED/);
  check('DKO-04 execute runs the routed (lighter) weight and refuses BLOCKED', ran.join() === '5' && out.weight === 5);

  const app = express();
  app.use(express.json());
  app.use('/api/distribution', distributionRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/distribution`;
  const post = async (path: string, body: unknown) => { const r = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => ({})) as any }; };
  try {
    const peers = [{ peerId: 'tower', tier: 'SERVER', reachable: true, trusted: true }];
    const [l, d, b] = await Promise.all([
      post('/workers/capability-route', { request: { capabilityId: 'a', weight: 6 }, tier: 'DESKTOP', peers }),
      post('/workers/capability-route', { request: { capabilityId: 'b', weight: 20, degradedWeight: 5 }, tier: 'DESKTOP', peers }),
      post('/workers/capability-route', { request: { capabilityId: 'c', weight: 20 }, tier: 'PHONE', peers }),
    ]);
    check('DKO-05 HTTP route: LOCAL / DEGRADE / BLOCKED, peers ignored',
      l.json.data.locus === 'LOCAL' && d.json.data.locus === 'DEGRADE' && b.json.data.locus === 'BLOCKED' && !('peerId' in b.json.data),
      JSON.stringify([l.json.data.locus, d.json.data.locus, b.json.data.locus]));

    const gone = await post('/workers/dispatch-compute', { task: { taskId: 't', model: 'm' }, requiredCapability: 'x' });
    check('DKO-06 /workers/dispatch-compute is gone', gone.status === 404, `status=${gone.status}`);
  } finally { await new Promise<void>((r) => server.close(() => r())); }

  // Worker registration: loopback only.
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const attest = (nodeId: string) => {
    const attestation = { nodeId, runtimeHash: 'rt-1', publicKeyPem, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
    const signatureBase64 = sign(null, Buffer.from(JSON.stringify(attestation, Object.keys(attestation).sort())), privateKey).toString('base64');
    return { attestation, signatureBase64 };
  };
  const base2 = { platform: 'linux', architecture: 'x64', cpuCores: 8, memoryGb: 32, gpuKind: 'CUDA' as const, gpuMemoryGb: 24, capabilities: ['probe'], installedAdapters: ['PROBE'], cachedModels: [], maxConcurrentJobs: 1, currentJobs: 0, latencyMs: 5, runtimeHash: 'rt-1' };
  const la = attest('local-worker');
  const reg = runtime.registerDistributedWorker({ ...base2, nodeId: 'local-worker', endpoint: 'http://127.0.0.1:9010', local: true, ...la });
  check('DKO-07 a worker process on this machine still registers', reg.trustLevel === 'LOCAL');

  const ra = attest('tower-worker');
  process.env.SOLOMON_TRUSTED_WORKER_KEYS = createHash('sha256').update(publicKeyPem).digest('hex');
  let refused = '';
  try { runtime.registerDistributedWorker({ ...base2, nodeId: 'tower-worker', endpoint: 'https://tower.tail1234.ts.net:9010', ...ra }); } catch (e) { refused = (e as Error).message; }
  delete process.env.SOLOMON_TRUSTED_WORKER_KEYS;
  check('DKO-08 a remote worker is refused, even with its key pinned', refused === 'DEVICE_KEYED_NO_REMOTE_WORKERS', refused);

  console.log(`\ndevice-keyed-no-offload: ${passed}/8 PASS`);
}

main().catch((err) => { console.error(err); process.exit(1); });
