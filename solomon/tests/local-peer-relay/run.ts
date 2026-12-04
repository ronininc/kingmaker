#!/usr/bin/env tsx
/**
 * LOCAL PEER vs RELAY — a tunnel is never "the owner at the desk" (home-base remote access, prerequisite)
 *
 * Sovereign local mode admits a loopback caller as ROOT with no password. Cloudflare Tunnel (cloudflared)
 * and `tailscale serve` terminate a REMOTE connection and re-open it to Solomon from 127.0.0.1, so a
 * socket-only loopback check would admit anyone who reached the tunnel as ROOT. isDirectLocalPeer requires a
 * loopback socket AND no relay header; every loopback-trust decision now uses it.
 *
 * Real HTTP server on 127.0.0.1 — every request below genuinely arrives over loopback.
 *
 *   LPR-01  a direct local request is admitted as the sovereign ROOT owner (no regression at the desk)
 *   LPR-02  the same request as cloudflared delivers it (cf-connecting-ip, cf-ray) → 401
 *   LPR-03  as `tailscale serve` delivers it (tailscale-user-login, x-forwarded-for) → 401
 *   LPR-04  a generic reverse proxy (x-forwarded-for / forwarded / via) → 401
 *   LPR-05  helper: empty socket address is never loopback; ::ffff:127.0.0.1 with no relay header is
 *
 * GATE SENSITIVITY: make sovereign-local-session's loopbackPeer check only the socket and LPR-02..04 flip to 200.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/local-peer-relay/run.ts
 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from '../../server/node_modules/express/index.js';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-local-peer-relay-');
  process.env.NODE_ENV = 'test';
  delete process.env.SOLOMON_DEPLOYMENT_PROFILE;
  delete process.env.SOLOMON_REQUIRE_LOGIN;
  await bootstrapMetaGovernanceStorage();
  const [{ authSessionMiddleware, requireRoles, getAuthenticatedSession }, { markSovereignLocalRuntime }, { isDirectLocalPeer }] = await Promise.all([
    import('../../server/src/runtime/account-auth.js'),
    import('../../server/src/runtime/sovereign-local-session.js'),
    import('../../server/src/runtime/local-peer.js'),
  ]);

  const app = express();
  app.get('/protected', authSessionMiddleware, requireRoles(['ROOT']), (_req, res) => {
    res.json({ ok: true, role: getAuthenticatedSession(res).account.role });
  });
  const server = await new Promise<import('node:http').Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const status = async (headers: Record<string, string> = {}) => (await fetch(`${base}/protected`, { headers })).status;

  let passed = 0;
  const check = (label: string, cond: boolean, detail = '') => { assert.ok(cond, `FAIL ${label} ${detail}`); console.log(`PASS ${label}`); passed += 1; };
  try {
    assert.equal(markSovereignLocalRuntime({} as NodeJS.ProcessEnv), true);

    check('LPR-01 a direct local request is the sovereign ROOT owner', (await status()) === 200);

    const cf = await status({ 'cf-connecting-ip': '203.0.113.7', 'cf-ray': '8a1b2c3d4e5f-LAX' });
    check('LPR-02 a Cloudflare Tunnel request is NOT the owner at the desk', cf === 401, `status=${cf}`);

    const ts = await status({ 'tailscale-user-login': 'robbie@example.com', 'x-forwarded-for': '100.101.102.103' });
    check('LPR-03 a tailscale serve request is NOT the owner at the desk', ts === 401, `status=${ts}`);

    const generic = await Promise.all([
      status({ 'x-forwarded-for': '198.51.100.4' }),
      status({ forwarded: 'for=198.51.100.4' }),
      status({ via: '1.1 some-proxy' }),
    ]);
    check('LPR-04 any generic relay header drops the no-password shortcut', generic.every((s) => s === 401), JSON.stringify(generic));

    check('LPR-05 helper: empty address never loopback; mapped IPv4 loopback with no relay is',
      !isDirectLocalPeer({ socket: { remoteAddress: '' }, headers: {} })
      && !isDirectLocalPeer({ socket: null, headers: {} })
      && isDirectLocalPeer({ socket: { remoteAddress: '::ffff:127.0.0.1' }, headers: { host: 'localhost:3001' } })
      && !isDirectLocalPeer({ socket: { remoteAddress: '100.101.102.103' }, headers: {} }));
  } finally {
    markSovereignLocalRuntime({ SOLOMON_REQUIRE_LOGIN: '1' } as NodeJS.ProcessEnv);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  console.log(`\nlocal-peer-relay: ${passed}/5 PASS`);
}

main().catch((err) => { console.error(err); process.exit(1); });
