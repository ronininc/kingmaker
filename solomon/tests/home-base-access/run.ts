#!/usr/bin/env tsx
/**
 * HOME-BASE ACCESS — reach the home base from other devices; pairing is the only trust (device-keyed doctrine)
 *
 * Real HTTP server on 127.0.0.1. "At the desk" = no relay header; "through the tunnel" = the headers
 * cloudflared adds (the request still arrives on loopback — exactly the case that must not be trusted).
 *
 *   HBA-01  link: PRIVATE when tailscale serves THIS port (default), CLOUDFLARE fallback, else LOCAL_ONLY;
 *           a tailnet serving a different port is not a link to Solomon
 *   HBA-02  at the desk: /access works and reports atHomeBase
 *   HBA-03  at the desk: a one-time code is minted
 *   HBA-04  through the tunnel with no pairing: every owner route is 401
 *   HBA-05  through the tunnel: the right code pairs the device; the code is single-use
 *   HBA-06  a paired device is the owner through the tunnel, but is NOT at home base
 *   HBA-07  a paired device cannot mint codes to pair more devices (AT_HOME_BASE_REQUIRED)
 *   HBA-08  repeated wrong codes burn every live code (brute force → 429, even the right code then fails)
 *   HBA-09  unpairing revokes immediately; the desk's own access is unaffected
 *   HBA-10  not a sovereign install (password wall on) → the whole surface is 404
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/home-base-access/run.ts
 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from '../../server/node_modules/express/index.js';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-home-base-access-');
  process.env.NODE_ENV = 'test';
  delete process.env.SOLOMON_DEPLOYMENT_PROFILE;
  delete process.env.SOLOMON_REQUIRE_LOGIN;
  delete process.env.SOLOMON_CF_TUNNEL_HOSTNAME;
  await bootstrapMetaGovernanceStorage();
  const [{ markSovereignLocalRuntime }, { createHomeBaseRouter }, { resolveHomeBaseLink, __resetPairingCodes }, { getOwnerSovereignSession }] = await Promise.all([
    import('../../server/src/runtime/sovereign-local-session.js'),
    import('../../server/src/routes/home-base.js'),
    import('../../server/src/runtime/home-base-access.js'),
    import('../../server/src/storage/auth-accounts.js'),
  ]);

  let passed = 0;
  const check = (label: string, cond: boolean, detail = '') => { assert.ok(cond, `FAIL ${label} ${detail}`); console.log(`PASS ${label}`); passed += 1; };

  // HBA-01 — pure resolution with injected probes
  const serving = (port: number) => ({ Web: { 'hb.tail1234.ts.net:443': { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } } } });
  const priv = resolveHomeBaseLink(3001, { tailscaleServeStatus: () => serving(3001), cloudflareHostname: () => 'hb.example.com' });
  const cf = resolveHomeBaseLink(3001, { tailscaleServeStatus: () => null, cloudflareHostname: () => 'hb.example.com' });
  const none = resolveHomeBaseLink(3001, { tailscaleServeStatus: () => null, cloudflareHostname: () => null });
  const other = resolveHomeBaseLink(3001, { tailscaleServeStatus: () => serving(8080), cloudflareHostname: () => null });
  check('HBA-01 private by default, Cloudflare fallback, else local-only; wrong port is no link',
    priv.mode === 'PRIVATE' && priv.remoteUrl === 'https://hb.tail1234.ts.net' && priv.cloudflareConfigured
    && cf.mode === 'CLOUDFLARE' && cf.remoteUrl === 'https://hb.example.com'
    && none.mode === 'LOCAL_ONLY' && none.remoteUrl === null && other.mode === 'LOCAL_ONLY',
    JSON.stringify({ priv: priv.mode, cf: cf.mode, none: none.mode, other: other.mode }));

  assert.equal(markSovereignLocalRuntime({} as NodeJS.ProcessEnv), true);
  assert.ok(getOwnerSovereignSession(), 'owner account provisioned');
  const app = express();
  app.use('/api/home-base', createHomeBaseRouter(3001));
  const server = await new Promise<import('node:http').Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/home-base`;
  const TUNNEL = { 'cf-connecting-ip': '203.0.113.9', 'cf-ray': '8a1b2c3d4e5f-LAX' };
  const req = async (method: string, path: string, opts: { headers?: Record<string, string>; token?: string; body?: unknown } = {}) => {
    const headers: Record<string, string> = { ...(opts.headers ?? {}), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...(opts.body ? { 'content-type': 'application/json' } : {}) };
    const r = await fetch(`${base}${path}`, { method, headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) as any };
  };

  try {
    // HBA-02
    const desk = await req('GET', '/access');
    check('HBA-02 at the desk: access works and says atHomeBase', desk.status === 200 && desk.body.data.atHomeBase === true && Array.isArray(desk.body.data.devices));

    // HBA-03
    const mint = await req('POST', '/pairing');
    const code: string = mint.body?.data?.code ?? '';
    check('HBA-03 at the desk: a one-time code is minted', mint.status === 200 && /^[A-Z2-9]{5}-[A-Z2-9]{5}$/.test(code), JSON.stringify(mint.body));

    // HBA-04
    const [a, p, d] = await Promise.all([req('GET', '/access', { headers: TUNNEL }), req('POST', '/pairing', { headers: TUNNEL }), req('DELETE', '/devices/x', { headers: TUNNEL })]);
    check('HBA-04 through the tunnel, unpaired: every owner route is 401', a.status === 401 && p.status === 401 && d.status === 401, JSON.stringify([a.status, p.status, d.status]));

    // HBA-05
    const paired = await req('POST', '/pair', { headers: TUNNEL, body: { code: code.toLowerCase(), deviceName: 'Robbie iPhone' } });
    const token: string = paired.body?.data?.sessionToken ?? '';
    const reuse = await req('POST', '/pair', { headers: TUNNEL, body: { code, deviceName: 'Second' } });
    check('HBA-05 the code pairs the device (case-insensitive) and is single-use', paired.status === 200 && token.length > 20 && reuse.status === 401, JSON.stringify([paired.status, reuse.status]));

    // HBA-06
    const remote = await req('GET', '/access', { headers: TUNNEL, token });
    check('HBA-06 the paired device is the owner through the tunnel, not at home base',
      remote.status === 200 && remote.body.data.atHomeBase === false && remote.body.data.devices.some((x: any) => x.deviceName === 'Robbie iPhone'), JSON.stringify(remote.body).slice(0, 200));

    // HBA-07
    const chain = await req('POST', '/pairing', { headers: TUNNEL, token });
    check('HBA-07 a paired device cannot mint codes for more devices', chain.status === 403 && chain.body.error === 'AT_HOME_BASE_REQUIRED');

    // HBA-08
    __resetPairingCodes();
    const fresh = (await req('POST', '/pairing')).body.data.code as string;
    const guesses: number[] = [];
    for (let i = 0; i < 8; i++) guesses.push((await req('POST', '/pair', { headers: TUNNEL, body: { code: `WRONG-${i}AAAA`, deviceName: 'x' } })).status);
    const afterLock = await req('POST', '/pair', { headers: TUNNEL, body: { code: fresh, deviceName: 'x' } });
    check('HBA-08 brute force burns every live code', guesses.slice(0, 7).every((s) => s === 401) && guesses[7] === 429 && afterLock.status === 429, JSON.stringify({ guesses, after: afterLock.status }));
    __resetPairingCodes();

    // HBA-09
    const deviceId = remote.body.data.devices.find((x: any) => x.deviceName === 'Robbie iPhone').id as string;
    const revoked = await req('DELETE', `/devices/${deviceId}`);
    const afterRevoke = await req('GET', '/access', { headers: TUNNEL, token });
    const deskStill = await req('GET', '/access');
    check('HBA-09 unpairing is immediate; the desk is unaffected', revoked.status === 200 && afterRevoke.status === 401 && deskStill.status === 200);

    // HBA-10
    markSovereignLocalRuntime({ SOLOMON_REQUIRE_LOGIN: '1' } as NodeJS.ProcessEnv);
    const off = await req('GET', '/access');
    check('HBA-10 not a sovereign home base → the surface does not exist', off.status === 404 && off.body.error === 'NOT_A_HOME_BASE');
  } finally {
    markSovereignLocalRuntime({ SOLOMON_REQUIRE_LOGIN: '1' } as NodeJS.ProcessEnv);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  console.log(`\nhome-base-access: ${passed}/10 PASS`);
}

main().catch((err) => { console.error(err); process.exit(1); });
