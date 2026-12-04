#!/usr/bin/env tsx
// EVIDENCE-DASHBOARD-ROUTE — the client-facing seam that emits the 3-box render model.
//
// Proves the route composes the engines-in-tandem ensemble into the dashboard model, preserves the
// truth invariant over the wire (no PRODUCED box without real output; a produced output flips only
// its box; a non-live source is labelled demo), and fails closed on a missing query.

import assert from 'node:assert/strict';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

async function main(): Promise<void> {
  console.log('\n=== EVIDENCE-DASHBOARD-ROUTE ===');
  const express = (await import('../../server/node_modules/express/index.js')).default;
  const { evidenceDashboardRouter } = await import('../../server/src/routes/evidence-dashboard.js');
  const app = express();
  app.use('/api/ed', express.json(), evidenceDashboardRouter);
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/ed`;

    // No produced output: 3 center boxes, none PRODUCED.
    const r1 = await (await fetch(`${base}/compose`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: 'build a running NIC dashboard' }) })).json() as { ok: boolean; data: { centerBoxes: Array<{ renderState: string; title: string }>; rotatingEvidence: unknown[] } };
    check('EDRT-01 the route returns a 3-box model', r1.ok === true && r1.data.centerBoxes.length === 3);
    check('EDRT-02 no box is PRODUCED without real output', r1.data.centerBoxes.every((b) => b.renderState !== 'PRODUCED'),
      r1.data.centerBoxes.map((b) => b.renderState).join(','));

    // With produced output: only produced boxes flip; a non-live source is labelled demo.
    const r2 = await (await fetch(`${base}/compose`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      query: 'build a running NIC dashboard',
      actuals: {
        render: { engineId: 'titan', summary: 'Live preview rendered.', rendered: true },
        programStatus: 'Built — scaffold.',
        evidenceSources: [{ title: 'kernel docs', sourceLabel: 'kernel.org', live: true }, { title: 'sample', sourceLabel: 'fixture', live: false }],
      },
    }) })).json() as { ok: boolean; data: { centerBoxes: Array<{ renderState: string }>; rotatingEvidence: Array<{ title: string; summary: string; renderState: string }> } };
    check('EDRT-03 a produced render flips box1 to PRODUCED', r2.data.centerBoxes[0].renderState === 'PRODUCED');
    check('EDRT-04 rotating evidence carries a produced source', r2.data.rotatingEvidence.some((b) => b.title === 'kernel docs' && b.renderState === 'PRODUCED'));
    check('EDRT-05 a non-live source is labelled demo over the wire', r2.data.rotatingEvidence.some((b) => b.title === 'sample' && /demo/i.test(b.summary)));

    // Fail-closed on a missing query.
    const r3 = await fetch(`${base}/compose`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
    check('EDRT-06 a missing query fails closed (400)', r3.status === 400);
  } finally {
    server.close();
  }

  console.log(`\nevidence-dashboard-route ${passed}/6`);
  if (passed !== 6) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== EVIDENCE-DASHBOARD-ROUTE: PASS ===');
}

main().catch((e) => { console.error(e); process.exit(1); });
