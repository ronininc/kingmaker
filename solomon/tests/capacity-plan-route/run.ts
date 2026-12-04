import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

// Proves the progressive model-load plan is a LIVE, invokable capability via GET /api/capacity — it
// returns THIS host's per-role plan (resident/on-demand/handoff + heavy concurrency), and ?device=all
// returns the planned profiles for every supported device (8GB M3, 24GB M5). Closes the wiring: the plan
// the runtime lanes consult (resolveRoleLoad / roleHandsOff) is also inspectable/governable over HTTP.
async function main() {
  initMetaGovernanceTestRuntime('capacity-plan-'); // isolate runtime paths; Ollama being down is fine
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const { default: express } = await import(join(root, 'server/node_modules/express/index.js')) as any;
  const { capacityPlanRouter } = await import(join(root, 'server/src/routes/capacity-plan.ts'));
  const app = express(); app.use(express.json()); app.use('/api/capacity', capacityPlanRouter);
  const server = await new Promise<any>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/capacity';
  try {
    const r = await fetch(base);
    const body = await r.json() as any;
    assert.equal(r.status, 200);
    assert.equal(body.ok, true);
    const host = body.data.host;
    assert.ok(host && Array.isArray(host.roles) && host.roles.length === 9, 'host plan carries all 9 model roles');
    assert.ok(['SERIALIZED_HEAVY_ENGINES', 'BOUNDED_CONCURRENT'].includes(host.device.executionMode), 'live host execution mode');
    assert.ok(host.heavyConcurrency >= 1, 'a heavy-engine concurrency is set for this host');
    const codegen = host.roles.find((x: any) => x.role === 'codegen');
    assert.equal(codegen.model, 'qwen2.5-coder:3b', 'codegen kept at 3b on the live host');
    console.log('PASS GET /api/capacity returns THIS host progressive model-load plan (9 roles, live mode, keep-3b)');

    const all = await (await fetch(base + '?device=all')).json() as any;
    const devices = all.data.supportedDevices;
    assert.ok(Array.isArray(devices) && devices.length >= 2, 'supported-device profiles are returned');
    const m3 = devices.find((d: any) => d.device.totalMemoryGb === 8);
    const m5 = devices.find((d: any) => d.device.totalMemoryGb === 24);
    assert.equal(m3.device.executionMode, 'SERIALIZED_HEAVY_ENGINES');
    assert.equal(m5.device.executionMode, 'BOUNDED_CONCURRENT');
    assert.ok(m5.resident.length > m3.resident.length, 'the 24GB profile keeps more warm than the 8GB one');
    assert.ok(m5.handoff.length < m3.handoff.length, 'the 24GB profile hands off less');
    console.log('PASS GET /api/capacity?device=all returns the progressive 8GB M3 → 24GB M5 growth');

    console.log('\nALL PASS — progressive model-load plan is live + inspectable (orphan wired to a route + startup)');
  } finally { await new Promise<void>((r) => server.close(() => r())); }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
