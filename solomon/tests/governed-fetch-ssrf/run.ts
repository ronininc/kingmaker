#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import {
  governedFetch,
  defaultGovernedTransport,
  setInternetAccessEnabled,
  getConnectivityStatus,
  GOVERNED_FETCH_DISPATCHER,
  type GovernedFetchResolver,
  type GovernedFetchTransport,
  type GovernedFetchLikeResponse,
} from '../../server/src/runtime/internet-governance.js';

// SSRF on governedFetch (fixes 0.S3 redirect re-screening + 0.S4d socket pinning).
//
// governedFetch is the lane that fetches attacker-influenced research/gateway URLs and
// the DISCOVERED links inside them. Before this fix it screened only the FIRST url, then
// handed the request to global fetch with the default redirect:'follow' — so a public
// page could 30x-redirect to 127.0.0.1 / 169.254.169.254 / an RFC1918 host and be
// followed straight into Solomon's own loopback API, and the screened address was never
// pinned to the socket (a DNS rebind could swap it after the check).
//
// Every case below injects a stub transport/resolver (no real network) EXCEPT GFS-07,
// which drives the REAL pinned transport against a live local server so the pin itself
// is proven, not just threaded.

const PUBLIC_IP = '93.184.216.34';
const PUBLIC_IP_2 = '104.16.0.1';

/** A resolver that answers with whatever address the test dictates ('*' = default). */
function resolverFor(map: Record<string, string[]>): GovernedFetchResolver {
  return async (hostname: string) => {
    const hits = map[hostname] ?? map['*'] ?? [];
    if (!hits.length) throw new Error('ENOTFOUND');
    return hits.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };
}

/** A minimal WHATWG-Response-like object, exactly what governedFetch + its callers read. */
function stubResponse(over: {
  status?: number;
  body?: string;
  location?: string;
  contentType?: string;
  url?: string;
} = {}): GovernedFetchLikeResponse {
  const status = over.status ?? 200;
  const headers = new Map<string, string>();
  if (over.location) headers.set('location', over.location);
  headers.set('content-type', over.contentType ?? 'text/html');
  const body = over.body ?? '<h1>hello</h1>';
  return {
    status,
    ok: status >= 200 && status < 300,
    url: over.url ?? '',
    headers: { get: (name: string) => headers.get(name.toLowerCase()) ?? null },
    text: async () => body,
  } as unknown as GovernedFetchLikeResponse;
}

const mustNotRun: GovernedFetchTransport = async () => {
  throw new Error('TRANSPORT MUST NEVER BE REACHED — the target should have been refused before any socket');
};

async function expectRejected(promise: Promise<unknown>, pattern: RegExp, label: string): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    assert.match(err.message, pattern, `${label}: reason "${err.message}"`);
    return err;
  }
  throw new assert.AssertionError({ message: `${label}: expected a FAIL_CLOSED rejection, but the fetch resolved` });
}

async function main(): Promise<void> {
  let passed = 0;

  // The lane is governed by the operator's Online Mode switch. Enable it so the SSRF
  // screen — not the permission gate — is the thing under test. Restore posture at the end.
  const priorPosture = getConnectivityStatus().internetAccessEnabled;
  setInternetAccessEnabled({ enabled: true, actor: 'ssrf-proof', reason: 'GFS online-mode precondition' });

  try {
    // ── GFS-01: a DIRECT private target (via DNS) is refused before any socket ─────────
    // internal.evil resolves to an RFC1918 address; the transport must never run.
    await expectRejected(
      governedFetch('http://internal.evil/', { method: 'GET' }, 'GFS-01', {
        resolver: resolverFor({ 'internal.evil': ['10.0.0.5'] }),
        transport: mustNotRun,
      }),
      /FAIL_CLOSED[\s\S]*PRIVATE_ADDRESS/,
      'GFS-01 direct RFC1918 target',
    );
    console.log('PASS GFS-01 a direct target resolving to an RFC1918 address is refused before any socket opens');
    passed += 1;

    // ── GFS-02: a DIRECT cloud-metadata target is refused (credential-theft address) ──
    await expectRejected(
      governedFetch('http://169.254.169.254/latest/meta-data/iam/', { method: 'GET' }, 'GFS-02', {
        resolver: resolverFor({ '169.254.169.254': ['169.254.169.254'] }),
        transport: mustNotRun,
      }),
      /FAIL_CLOSED[\s\S]*CLOUD_METADATA/,
      'GFS-02 direct cloud metadata',
    );
    console.log('PASS GFS-02 a direct 169.254.169.254 (cloud metadata) target is refused');
    passed += 1;

    // ── GFS-03: THE 0.S3 FIX. A PUBLIC page that 30x-redirects to cloud metadata is ───
    // caught at the hop. The stub transport returns a 200 for the metadata host, so if
    // the redirect were auto-followed WITHOUT re-screening (the old bug) that attacker
    // response would be returned. The fix refuses at the re-screen, and the metadata
    // host is NEVER fetched.
    // http start + http metadata target: same-scheme, so the ADDRESS re-screen (not the
    // https->http downgrade guard) is what must catch it — that is the 0.S3 defence.
    let publicHops = 0;
    let metadataHops = 0;
    const redirectErr = await expectRejected(
      governedFetch('http://public.example/start', { method: 'GET' }, 'GFS-03', {
        resolver: resolverFor({ 'public.example': [PUBLIC_IP], '169.254.169.254': ['169.254.169.254'] }),
        transport: async (req) => {
          if (req.url.hostname === 'public.example') {
            publicHops += 1;
            return stubResponse({ status: 302, location: 'http://169.254.169.254/latest/meta-data/', url: req.url.toString() });
          }
          metadataHops += 1; // would only run if the redirect were followed unscreened
          return stubResponse({ status: 200, body: 'AWS_SECRET_ACCESS_KEY=leaked', url: req.url.toString() });
        },
      }),
      /FAIL_CLOSED[\s\S]*CLOUD_METADATA/,
      'GFS-03 redirect to cloud metadata',
    );
    assert.equal(publicHops, 1, 'only the first public hop should have been fetched');
    assert.equal(metadataHops, 0, 'the metadata host must NEVER be fetched — the redirect is re-screened, not followed');
    assert.doesNotMatch(redirectErr.message, /leaked/, 'the attacker body must not have been returned');
    console.log('PASS GFS-03 a public page that redirects to cloud metadata is caught at the hop — the redirect target is re-screened, never followed');
    passed += 1;

    // ── GFS-03b: same defence for a redirect to loopback (127.0.0.1 — Solomon itself) ─
    let loopbackHops = 0;
    await expectRejected(
      governedFetch('https://public.example/start', { method: 'GET' }, 'GFS-03b', {
        resolver: resolverFor({ 'public.example': [PUBLIC_IP], 'internal.evil': ['127.0.0.1'] }),
        transport: async (req) => {
          if (req.url.hostname === 'public.example') {
            return stubResponse({ status: 301, location: 'https://internal.evil/admin', url: req.url.toString() });
          }
          loopbackHops += 1;
          return stubResponse({ status: 200, body: 'loopback body', url: req.url.toString() });
        },
      }),
      /FAIL_CLOSED[\s\S]*PRIVATE_ADDRESS[\s\S]*LOOPBACK/,
      'GFS-03b redirect to loopback',
    );
    assert.equal(loopbackHops, 0, 'the loopback host must never be fetched across a redirect');
    console.log('PASS GFS-03b a public page that redirects to 127.0.0.1 (loopback) is likewise refused');
    passed += 1;

    // ── GFS-04: a normal PUBLIC fetch proceeds, and the pinned address is THREADED to ─
    // the transport (0.S4d part 1: the loop computes + pins the validated address).
    let pinnedSeen = '';
    const good = await governedFetch('https://public.example/page', { method: 'GET' }, 'GFS-04', {
      resolver: resolverFor({ 'public.example': [PUBLIC_IP] }),
      transport: async (req) => {
        pinnedSeen = req.pinnedAddress;
        assert.equal(req.pinnedFamily, 4, 'the family of the validated address is pinned too');
        return stubResponse({ status: 200, body: 'genuine public page', url: req.url.toString() });
      },
    });
    assert.equal(Number(good.status), 200, 'a legitimate public fetch must succeed');
    assert.equal(await good.text(), 'genuine public page', 'the real body is handed back to the caller');
    assert.equal(pinnedSeen, PUBLIC_IP, 'the transport MUST receive the validated address to pin the socket to');
    console.log('PASS GFS-04 a normal public fetch proceeds and the validated address is pinned through to the transport');
    passed += 1;

    // ── GFS-05: LEGITIMATE public→public redirects are still followed (the guard is ──
    // not a blanket redirect-deny) and each hop is independently pinned.
    const pins: string[] = [];
    const followed = await governedFetch('https://public.example/start', { method: 'GET' }, 'GFS-05', {
      resolver: resolverFor({ 'public.example': [PUBLIC_IP], 'public2.example': [PUBLIC_IP_2] }),
      transport: async (req) => {
        pins.push(req.pinnedAddress);
        if (req.url.hostname === 'public.example') {
          return stubResponse({ status: 302, location: 'https://public2.example/final', url: req.url.toString() });
        }
        return stubResponse({ status: 200, body: 'landed on public2', url: req.url.toString() });
      },
    });
    assert.equal(Number(followed.status), 200);
    assert.equal(await followed.text(), 'landed on public2');
    assert.deepEqual(pins, [PUBLIC_IP, PUBLIC_IP_2], 'each hop must be resolved and pinned independently');
    console.log('PASS GFS-05 a public->public redirect is still followed, and every hop is independently re-screened and pinned');
    passed += 1;

    // ── GFS-06: an https->http redirect is refused rather than silently downgrading ──
    await expectRejected(
      governedFetch('https://secure.example/', { method: 'GET' }, 'GFS-06', {
        resolver: resolverFor({ '*': [PUBLIC_IP] }),
        transport: async (req) => req.url.protocol === 'https:'
          ? stubResponse({ status: 302, location: 'http://secure.example/next', url: req.url.toString() })
          : stubResponse({ status: 200, url: req.url.toString() }),
      }),
      /FAIL_CLOSED[\s\S]*HTTPS.*HTTP/,
      'GFS-06 https->http downgrade',
    );
    console.log('PASS GFS-06 an https->http redirect is refused rather than silently downgrading transport security');
    passed += 1;

    // ── GFS-06b: REDIRECT METHOD SEMANTICS. A POST that receives a 301/302/303 is replayed
    // as a bodyless GET on the next hop (matching ordinary fetch), while 307/308 preserve the
    // method and body. Replaying the original POST unchanged made gateways behind a
    // canonical/auth redirect reject the request or replay a side effect.
    for (const status of [301, 302, 303]) {
      const hops: Array<{ method: unknown; hasBody: boolean; hasContentType: boolean }> = [];
      const res = await governedFetch('https://api.example/acquire', {
        method: 'POST',
        body: 'payload=1',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-keep': 'yes' },
      }, `GFS-06b-${status}`, {
        resolver: resolverFor({ 'api.example': [PUBLIC_IP], 'api2.example': [PUBLIC_IP_2] }),
        transport: async (req) => {
          const init = req.init as Record<string, unknown>;
          const headers = (init.headers ?? {}) as Record<string, string>;
          const lowerKeys = Object.keys(headers).map((k) => k.toLowerCase());
          hops.push({ method: init.method, hasBody: init.body !== undefined, hasContentType: lowerKeys.includes('content-type') });
          if (req.url.hostname === 'api.example') {
            return stubResponse({ status, location: 'https://api2.example/final', url: req.url.toString() });
          }
          return stubResponse({ status: 200, body: 'ok', url: req.url.toString() });
        },
      });
      assert.equal(Number(res.status), 200, `${status}: final hop ok`);
      assert.deepEqual(hops[0], { method: 'POST', hasBody: true, hasContentType: true }, `${status}: first hop is the original POST`);
      assert.equal(hops[1].method, 'GET', `${status}: POST is demoted to GET after a ${status}`);
      assert.equal(hops[1].hasBody, false, `${status}: the body is dropped on the demoted GET`);
      assert.equal(hops[1].hasContentType, false, `${status}: content-type header is dropped on the demoted GET`);
    }
    for (const status of [307, 308]) {
      const hops: Array<{ method: unknown; hasBody: boolean }> = [];
      await governedFetch('https://api.example/acquire', { method: 'POST', body: 'payload=1' }, `GFS-06b-${status}`, {
        resolver: resolverFor({ 'api.example': [PUBLIC_IP], 'api2.example': [PUBLIC_IP_2] }),
        transport: async (req) => {
          const init = req.init as Record<string, unknown>;
          hops.push({ method: init.method, hasBody: init.body !== undefined });
          if (req.url.hostname === 'api.example') return stubResponse({ status, location: 'https://api2.example/final', url: req.url.toString() });
          return stubResponse({ status: 200, url: req.url.toString() });
        },
      });
      assert.equal(hops[1].method, 'POST', `${status}: method is preserved`);
      assert.equal(hops[1].hasBody, true, `${status}: body is preserved`);
    }
    console.log('PASS GFS-06b redirect method semantics: 301/302/303 demote POST→bodyless GET; 307/308 preserve method+body');
    passed += 1;

    // ── GFS-06c: the per-attempt/per-hop dispatcher is CLOSED and intermediate redirect
    // bodies are CANCELLED — no keep-alive socket pool or timer is retained.
    const closedDispatchers: string[] = [];
    const cancelledBodies: string[] = [];
    let dispatcherSeq = 0;
    const instrumentedRedirect = await governedFetch('https://public.example/start', { method: 'GET' }, 'GFS-06c', {
      resolver: resolverFor({ 'public.example': [PUBLIC_IP], 'public2.example': [PUBLIC_IP_2] }),
      transport: async (req) => {
        const id = `d${dispatcherSeq += 1}`;
        const dispatcher = { close: async () => { closedDispatchers.push(id); } };
        const isRedirect = req.url.hostname === 'public.example';
        const base = isRedirect
          ? stubResponse({ status: 302, location: 'https://public2.example/final', url: req.url.toString() })
          : stubResponse({ status: 200, body: 'final', url: req.url.toString() });
        (base as any).body = { cancel: async () => { cancelledBodies.push(id); } };
        (base as any)[GOVERNED_FETCH_DISPATCHER] = dispatcher;
        return base;
      },
    });
    assert.equal(Number(instrumentedRedirect.status), 200, 'redirect chain resolves to the final 200');
    // The intermediate (redirect) hop's dispatcher is closed and its body cancelled during the follow.
    assert.ok(closedDispatchers.includes('d1'), 'the redirect hop dispatcher is closed');
    assert.ok(cancelledBodies.includes('d1'), 'the redirect hop body is cancelled, not abandoned');
    // The final hop's dispatcher closes once the caller consumes the body.
    assert.ok(!closedDispatchers.includes('d2'), 'the final dispatcher stays open until the body is read');
    await instrumentedRedirect.text();
    assert.ok(closedDispatchers.includes('d2'), 'the final dispatcher is closed after the body is consumed');
    console.log('PASS GFS-06c dispatchers are closed and intermediate redirect bodies cancelled — no retained socket pools');
    passed += 1;

    // ── GFS-07: THE REAL PINNED TRANSPORT (0.S4d). Every case above injects a fake ────
    // transport, so the actual pinning path was never executed. Drive the GENUINE
    // undici transport against a real listening server using a hostname that cannot
    // resolve at all — only the pin can reach it — and confirm redirect:'manual' so
    // the transport does NOT auto-follow.
    const { createServer } = await import('node:http');
    const server = createServer((req, res) => {
      if (req.url === '/redir') {
        res.writeHead(302, { location: 'http://pin-proof.invalid/final' });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<h1>reached the pinned address</h1>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    try {
      const pinned = await defaultGovernedTransport({
        url: new URL(`http://pin-proof.invalid:${port}/`),
        init: {},
        pinnedAddress: '127.0.0.1',
        pinnedFamily: 4,
        reason: 'GFS-07 real pin',
      });
      assert.equal(Number(pinned.status), 200, 'the real transport must connect via the pinned address despite an unresolvable hostname');
      assert.ok(String(await (pinned as any).text()).includes('reached the pinned address'), 'the pinned socket carries the real response');

      const notFollowed = await defaultGovernedTransport({
        url: new URL(`http://pin-proof.invalid:${port}/redir`),
        init: {},
        pinnedAddress: '127.0.0.1',
        pinnedFamily: 4,
        reason: 'GFS-07 manual redirect',
      });
      assert.equal(Number(notFollowed.status), 302, 'the transport must NOT auto-follow — it hands the 302 back for the caller to re-screen');
      assert.equal(notFollowed.headers.get('location'), 'http://pin-proof.invalid/final', 'the Location header is readable (redirect:manual, not opaque)');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    console.log('PASS GFS-07 the REAL transport pins the socket to the validated address (unresolvable hostname still reached) and does not auto-follow redirects');
    passed += 1;

    // ── GFS-09: per-hop EDGE FAILOVER (issue #202) — a pre-response stall on the first ──
    // validated edge fails over to the next, so an intermittent single-edge TTFB stall no longer
    // sinks the whole fetch. Both edges are validated-public; only the pinned socket target differs.
    {
      const attempted: string[] = [];
      const failedOver = await governedFetch('https://failover.example/data', { method: 'GET' }, 'GFS-09', {
        resolver: resolverFor({ 'failover.example': [PUBLIC_IP, PUBLIC_IP_2] }),
        transport: async (req) => {
          attempted.push(req.pinnedAddress);
          if (req.pinnedAddress === PUBLIC_IP) {
            throw Object.assign(new Error('TTFB stall on the first edge'), { retryable: true });
          }
          return stubResponse({ status: 200, body: 'ok', url: req.url.toString() });
        },
      });
      assert.equal(Number(failedOver.status), 200, 'the fetch succeeds by failing over to the healthy edge');
      assert.deepEqual(attempted, [PUBLIC_IP, PUBLIC_IP_2], 'the stalled first edge is tried, then failover reaches the healthy second edge — each pinned');
    }
    console.log('PASS GFS-09 a pre-response stall on the first edge fails over to the next validated edge (each independently pinned)');
    passed += 1;

    // ── GFS-08: the operator's Online Mode switch still governs the whole lane ────────
    setInternetAccessEnabled({ enabled: false, actor: 'ssrf-proof', reason: 'GFS-08 online-mode gate' });
    await expectRejected(
      governedFetch('https://public.example/', { method: 'GET' }, 'GFS-08', {
        resolver: resolverFor({ '*': [PUBLIC_IP] }),
        transport: mustNotRun,
      }),
      /FAIL_CLOSED[\s\S]*disabled/,
      'GFS-08 online mode off',
    );
    console.log('PASS GFS-08 with Online Mode OFF the fetch is refused before any screening or socket — the operator switch governs this lane too');
    passed += 1;
  } finally {
    // Leave the operator's posture exactly as we found it.
    setInternetAccessEnabled({ enabled: priorPosture, actor: 'ssrf-proof', reason: 'GFS restoring operator posture' });
  }

  assert.equal(getConnectivityStatus().internetAccessEnabled, priorPosture, 'the proof must leave the operator posture unchanged');
  console.log(`governed fetch SSRF PASS (${passed}/12)`);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
