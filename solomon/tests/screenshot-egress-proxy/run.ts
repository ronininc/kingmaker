#!/usr/bin/env tsx
// Proves the evidence-screenshot EGRESS PROXY's per-request target-validation decision refuses private
// destinations and allows public ones. The single --host-resolver-rules pin only constrains the target
// hostname; a redirect, subresource, or IP-literal navigation under any OTHER host could still reach
// loopback / RFC1918 / link-local metadata (169.254.169.254) unconstrained. The fix routes ALL of Chrome's
// traffic through a local proxy whose every HTTP request and CONNECT tunnel is validated by
// resolveEgressTargetAddress: it returns null (REFUSE) for any address that resolves into private space and
// the pinned address (ALLOW) for a public one. This unit-tests that decision directly — a full browser E2E
// is not required to prove the per-request guard rejects private targets.
//
// resolveEgressTargetAddress reuses the SSRF classifier (isPrivateResolvedAddress), so this also guards
// against the classifier being weakened for the proxy path. DNS is injected so a hostname "resolving to" a
// private IP is exercised deterministically; IP literals need no DNS.
import assert from 'node:assert/strict';

type Addr = { address: string; family: number };
const fakeLookup = (addr: string, family: number) => async (_h: string, _o: { all: true }): Promise<Addr[]> => [{ address: addr, family }];

async function main(): Promise<void> {
  const mod: any = await import('../../server/src/runtime/evidence-screenshot-capture.js');
  const resolveEgressTargetAddress = mod.resolveEgressTargetAddress;
  assert.equal(typeof resolveEgressTargetAddress, 'function', 'resolveEgressTargetAddress (the proxy target validator) must be exported so its refuse/allow decision is provable');
  assert.equal(typeof mod.startEvidenceEgressProxy, 'function', 'startEvidenceEgressProxy (the proxy factory) must be exported');

  // REFUSE: IP-literal targets in loopback / RFC1918 / link-local metadata / IPv6 loopback (no DNS needed).
  assert.equal(await resolveEgressTargetAddress('127.0.0.1'), null, '127.0.0.1 (loopback) target must be REFUSED');
  assert.equal(await resolveEgressTargetAddress('10.0.0.5'), null, '10.x (RFC1918) target must be REFUSED');
  assert.equal(await resolveEgressTargetAddress('169.254.169.254'), null, '169.254.169.254 (cloud metadata) target must be REFUSED');
  assert.equal(await resolveEgressTargetAddress('[::1]'), null, '::1 (IPv6 loopback, bracketed) target must be REFUSED');
  assert.equal(await resolveEgressTargetAddress('192.168.1.10'), null, '192.168.x (RFC1918) target must be REFUSED');

  // REFUSE: a PUBLIC-looking hostname that RESOLVES to a private address (DNS-rebinding shape) — the exact
  // case a single hostname pin misses for redirects/subresources. Injected DNS makes it deterministic.
  assert.equal(await resolveEgressTargetAddress('evil.example.com', fakeLookup('169.254.169.254', 4)), null, 'a hostname resolving to metadata must be REFUSED');
  assert.equal(await resolveEgressTargetAddress('rebind.example.com', fakeLookup('127.0.0.1', 4)), null, 'a hostname resolving to loopback must be REFUSED');

  // ALLOW: a public unicast address is permitted, and the returned address is the one to connect/pin to.
  const pubLiteral = await resolveEgressTargetAddress('93.184.216.34');
  assert.deepEqual(pubLiteral, { address: '93.184.216.34', family: 4 }, 'a public IP-literal target must be ALLOWED and pinned to itself');
  const pubHost = await resolveEgressTargetAddress('example.com', fakeLookup('93.184.216.34', 4));
  assert.deepEqual(pubHost, { address: '93.184.216.34', family: 4 }, 'a hostname resolving to a public address must be ALLOWED and pinned to the validated IP');

  // Unresolvable / empty fails closed (REFUSE).
  assert.equal(await resolveEgressTargetAddress(''), null, 'an empty target must be REFUSED (fail-closed)');

  console.log('SCREENSHOT_EGRESS_PROXY PASS · proxy validator REFUSES loopback/RFC1918/metadata/::1 (literal and DNS-resolved) and ALLOWS only public unicast, pinning the validated IP');
}

main().catch((error) => { console.error(error); process.exit(1); });
