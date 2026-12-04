#!/usr/bin/env tsx
// Finding apps:rate-limit-plan — the guest-reachable /api/apps/appforge/plan route runs planAppSpec
// (a local model, up to 20s, large prompts) with no auth and no rate/concurrency limit. Left unbounded,
// a flood of anonymous plan requests saturates the shared local inference lane. The fix bounds anonymous
// planning with a small per-IP token bucket (a guest still gets to try) plus a global in-flight cap;
// beyond the cap the route sheds load with 429.
//
// This drives the REAL appsRouter, mounted the way the running server mounts it (optional-auth +
// 2 MiB JSON body). It is hermetic: the local model is never contacted — SOLOMON_OLLAMA_ENDPOINT
// is pointed at a closed port so planAppSpec's health probe fails fast and it returns its
// deterministic heuristic spec. No real model runs. The 429 responses fire in the limiter, BEFORE
// planAppSpec is ever reached, so they are independent of any inference at all.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from '../../server/node_modules/express/index.js';

async function main(): Promise<void> {
  process.env.NODE_ENV = 'test';
  // Hermetic inference seam: a closed port makes planAppSpec's Ollama health probe fail fast and fall
  // back to its deterministic heuristic — a real plan result, but with NO model call and NO egress.
  const priorEndpoint = process.env.SOLOMON_OLLAMA_ENDPOINT;
  process.env.SOLOMON_OLLAMA_ENDPOINT = 'http://127.0.0.1:1';

  const { appsRouter } = await import('../../server/src/routes/apps.js');

  const app = express();
  // Mirror the real mount: optional-auth (guests welcome) + a 2 MiB JSON body. No session is set,
  // so every request below is an anonymous guest — exactly the flood the limiter must bound.
  app.use('/api/apps', express.json({ limit: '2mb' }), appsRouter);

  const server = await new Promise<import('node:http').Server>((resolve) => {
    const listening = app.listen(0, () => resolve(listening));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/apps`;
  const plan = () =>
    fetch(`${base}/appforge/plan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'a simple todo app for my team' }),
    });

  try {
    // ── 1) A single guest plan still works (200 + a real spec, produced by the heuristic fallback) ──
    const first = await plan();
    assert.equal(first.status, 200, 'a single anonymous guest plan must still succeed');
    const firstBody = await first.json() as any;
    assert.ok(firstBody.spec && typeof firstBody.spec === 'object', 'a successful plan returns a spec');
    assert.ok(Array.isArray(firstBody.spec.entities) && firstBody.spec.entities.length > 0, 'the spec has entities');
    console.log('PASS APR-01 a single anonymous guest plan still works (200 + spec)');

    // ── 2) Within the per-IP token bucket (capacity 3) the guest gets a few plans ──
    const second = await plan();
    const third = await plan();
    assert.equal(second.status, 200, '2nd plan within the bucket succeeds');
    assert.equal(third.status, 200, '3rd plan within the bucket succeeds');
    console.log('PASS APR-02 anonymous plans within the per-IP bucket succeed (200)');

    // ── 3) Beyond the anonymous cap the route sheds load with 429 (NOT a 500, NOT a model call) ──
    const fourth = await plan();
    assert.equal(fourth.status, 429, 'beyond the per-IP cap the plan route must return 429');
    const fourthBody = await fourth.json() as any;
    assert.ok(/rate limit|busy|concurrent/i.test(String(fourthBody.error)), 'the 429 explains the limit');
    assert.equal(fourthBody.spec, undefined, 'a rate-limited request must not run planning or return a spec');

    // A subsequent request stays limited (the bucket is empty; refill over a few ms is negligible).
    const fifth = await plan();
    assert.equal(fifth.status, 429, 'the bucket stays empty — continued flooding stays 429');
    console.log('PASS APR-03 beyond the per-IP cap the plan route returns 429 with no spec');

    console.log('apps plan rate-limit PASS (3/3)');
  } finally {
    if (priorEndpoint === undefined) delete process.env.SOLOMON_OLLAMA_ENDPOINT;
    else process.env.SOLOMON_OLLAMA_ENDPOINT = priorEndpoint;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
