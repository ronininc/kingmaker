#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import express from '../../server/node_modules/express/index.js';
import { loopbackRequestGuard, isLoopbackOrigin } from '../../server/src/runtime/loopback-request-guard.js';

// SEC-001 regression: the local-mode loopback guard used to admit `Origin: null` as if it were
// an ABSENT Origin. A sandboxed iframe / file: / data: page could then send a simple form POST
// (no preflight) — e.g. a body-less POST /api/connectivity/toggle, which the handler reads as
// enabled !== true and uses to switch Online Mode OFF. Hermetic: a real express app with the
// real guard in front of a stub route, on an ephemeral loopback port. No Solomon state touched.

async function main() {
const hits: string[] = [];
const app = express();
app.use(loopbackRequestGuard());
app.all('/api/connectivity/toggle', (req: any, res: any) => { hits.push(req.method); res.json({ ok: true }); });

const server = http.createServer(app);
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = (server.address() as AddressInfo).port;

function send(method: string, headers: Record<string, string>): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: '/api/connectivity/toggle', headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: raw ? JSON.parse(raw) : null }));
    });
    req.on('error', reject);
    req.end();
  });
}

let passed = 0;
async function check(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

try {
  // LOG-01: the exact exploit — Origin: null, body-less form POST — is refused before the handler.
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    await check(`LOG-01 Origin: null ${method} → 403, handler never reached`, async () => {
      const before = hits.length;
      const r = await send(method, { origin: 'null', 'content-type': 'application/x-www-form-urlencoded' });
      assert.equal(r.status, 403);
      assert.equal(r.body.ok, false);
      assert.match(r.body.error, /CSRF defense/);
      assert.equal(hits.length, before, 'the state-changing handler must not run');
    });
  }

  // LOG-02: null is rejected on safe methods too — no first-party caller sends it and CORS never
  // lists it, so there is no legitimate opaque-origin reader to preserve.
  await check('LOG-02 Origin: null GET → 403', async () => {
    assert.equal((await send('GET', { origin: 'null' })).status, 403);
  });

  // LOG-03: case/whitespace variants of null are not a bypass.
  await check('LOG-03 Origin: " NULL " → 403', async () => {
    assert.equal((await send('POST', { origin: ' NULL ' })).status, 403);
  });

  // LOG-04: loopback origins (packaged renderer, Vite dev, IPv6 loopback) still pass.
  for (const origin of ['http://127.0.0.1:3001', 'http://localhost:5173', 'http://[::1]:3001', 'https://localhost']) {
    await check(`LOG-04 Origin ${origin} POST → 200`, async () => {
      const before = hits.length;
      const r = await send('POST', { origin });
      assert.equal(r.status, 200);
      assert.equal(hits.length, before + 1);
    });
  }

  // LOG-05: absent Origin (curl, Electron main process, in-process fetch) still passes.
  await check('LOG-05 no Origin POST → 200', async () => {
    assert.equal((await send('POST', {})).status, 200);
  });

  // LOG-06: foreign origins and non-http loopback-hostname schemes are refused.
  for (const origin of ['https://evil.com', 'http://127.0.0.1.evil.com', 'file://localhost', 'data:text/html,x']) {
    await check(`LOG-06 Origin ${origin} POST → 403`, async () => {
      assert.equal((await send('POST', { origin })).status, 403);
    });
  }

  // LOG-07: DNS-rebinding Host is still refused even with a loopback Origin.
  await check('LOG-07 Host: evil.com → 403', async () => {
    const r = await send('POST', { host: 'evil.com:3001', origin: `http://127.0.0.1:${port}` });
    assert.equal(r.status, 403);
    assert.match(r.body.error, /DNS-rebinding/);
  });

  await check('LOG-08 isLoopbackOrigin unit table', () => {
    assert.equal(isLoopbackOrigin('null'), false);
    assert.equal(isLoopbackOrigin(''), false);
    assert.equal(isLoopbackOrigin('http://127.0.0.1:3001'), true);
    assert.equal(isLoopbackOrigin('file://localhost'), false);
  });

  // LOG-09: the server really mounts THIS guard in local mode, before any router, and the blanket
  // 'null' exception is gone from index.ts (guards against a copy-paste regression of the old block).
  await check('LOG-09 index.ts wires the guard first and has no null exception', () => {
    const src = readFileSync(fileURLToPath(new URL('../../server/src/index.ts', import.meta.url)), 'utf8');
    const mount = src.indexOf('if (!PUBLIC_SAAS_BOUNDARY.enabled) app.use(loopbackRequestGuard());');
    assert.ok(mount > 0, 'loopbackRequestGuard must be mounted in local mode');
    assert.ok(mount < src.indexOf('app.use(publicSaasIngressBoundary('), 'guard must precede every other middleware');
    assert.ok(mount < src.indexOf("app.use('/api/connectivity'"), 'guard must precede the connectivity router');
    assert.doesNotMatch(src, /origin !== 'null'/, "the blanket Origin: null exception must not return");
  });
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

console.log(`\nloopback-origin-guard: ${passed} checks passed`);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
