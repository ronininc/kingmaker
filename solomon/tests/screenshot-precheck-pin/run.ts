#!/usr/bin/env tsx
// Proves the evidence-screenshot precheck connects ONLY to the address the guard already validated, not a
// fresh DNS resolution of the hostname. guardEvidenceScreenshotUrl resolves each hop and checks every
// address is public, but the precheck request used an ordinary fetch(url) that re-resolved the hostname —
// so a DNS rebind between the check and the request could send the precheck GET to loopback / link-local
// metadata / private space (pinning Chrome afterwards does not protect this request). The fix routes the
// precheck through pinnedPrecheckRequest, whose socket lookup returns only the validated IP.
//
// Deterministic test: a hostname under the RFC-2606 `.invalid` TLD never resolves in real DNS. A pinned
// request to it still reaches a loopback server (destination decided by the guard, not DNS), while a plain
// fetch() of the same URL is at the mercy of resolution and cannot — exactly the rebinding gap the pin closes.
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

async function main(): Promise<void> {
  const seen: { host?: string; url?: string } = {};
  const server = http.createServer((req, res) => { seen.host = req.headers.host; seen.url = req.url; res.statusCode = 204; res.end(); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as AddressInfo).port;
  try {
    const mod: any = await import('../../server/src/runtime/evidence-screenshot-capture.js');
    const pinnedPrecheckRequest = mod.pinnedPrecheckRequest;
    assert.equal(typeof pinnedPrecheckRequest, 'function', 'pinnedPrecheckRequest must be exported so the precheck pin is provable');

    const host = `solomon-pin-test.invalid:${port}`;
    const url = `http://${host}/probe`;

    // FIX: pinned to loopback → the request reaches the server despite the non-resolvable hostname, because
    // the connect address is the guard-validated IP, not a DNS lookup of `solomon-pin-test.invalid`.
    const probe = await pinnedPrecheckRequest(url, '127.0.0.1', 4, 3000);
    assert.equal(probe.status, 204, 'the pinned precheck connects to the VALIDATED address, not a re-resolution of the hostname');
    assert.equal(seen.host, host, 'the hostname is preserved as the Host header (TLS/routing identity); only the socket IP is pinned');
    assert.equal(seen.url, '/probe', 'the request path is preserved');

    // CONTROL: an unpinned fetch() of the same hostname is DNS-decided and cannot reach the server here
    // (the name does not resolve; in a rebinding attack it would resolve to a private/loopback/metadata IP).
    // This is precisely the difference the pin makes: destination chosen by re-resolution vs by validation.
    await assert.rejects(fetch(url), 'an unpinned request to the hostname is at the mercy of DNS resolution');

    console.log('SCREENSHOT_PRECHECK_PIN PASS · precheck reaches only the guard-validated address; hostname kept for Host/TLS; the unpinned path is DNS-decided');
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
