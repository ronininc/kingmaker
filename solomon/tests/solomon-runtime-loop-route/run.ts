#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import express from '../../server/node_modules/express/index.js';
import { solomonRuntimeLoopRouter } from '../../server/src/routes/solomon-runtime-loop.js';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';

async function main(): Promise<void> {
  initDb(); createTenant('primary', 'Local operator', 'standard');
  const app = express(); app.use(express.json()); app.use('/api/solomon-runtime', solomonRuntimeLoopRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/api/solomon-runtime`;
    const architecture = await fetch(`${base}/architecture`).then((response) => response.json()) as any;
    assert.equal(architecture.ok, true);
    assert.ok(architecture.data.graph.nodes.some((node: any) => node.id === 'OPENALEPH'));
    assert.ok(architecture.data.capabilityPackages.some((entry: any) => entry.packageId === 'BUSINESS' && entry.orchestrationRole === 'DOMAIN_ADAPTER'));
    const createdResponse = await fetch(`${base}/runs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ runId: 'route-run', objective: 'Build a local interactive simulation', observations: [{ receiptId: 'user-brief', sourceId: 'upload://brief', sourceKind: 'UPLOAD', claimKey: 'requirement', statement: 'It must be interactive', confidence: 1 }] }) });
    const created = await createdResponse.json() as any;
    assert.equal(createdResponse.status, 201);
    assert.equal(created.data.phase, 'AWAITING_USER_CHOICE');
    assert.equal(created.data.proposals.length, 3);
    const approvedSelection = await fetch(`${base}/runs/route-run/selection`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ proposalId: created.data.proposals[0].proposalId, approved: true, customInstructions: ['Use voice-addressable scene entities'] }) }).then((response) => response.json()) as any;
    assert.equal(approvedSelection.data.phase, 'GOVERNING');
    assert.ok(approvedSelection.data.selection.customInstructions.includes('Use voice-addressable scene entities'));
    const read = await fetch(`${base}/runs/route-run`).then((response) => response.json()) as any;
    assert.equal(read.data.request.objective, 'Build a local interactive simulation');
    console.log('SOLOMON_RUNTIME_LOOP_ROUTE PASS · architecture discovery and grounded proposal entrypoint proven');
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
}
main().catch((error) => { console.error(error); process.exit(1); });
