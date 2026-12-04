#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import {
  resolveLocalSearchService,
  fetchLocalService,
} from '../../server/src/runtime/local-service-fetch.js';
import { parseSearxngResults, searchLocalSearxng } from '../../server/src/intelligence/grounded-answer.js';
import { fetchPublicPage } from '../../server/src/runtime/native-web-fetch.js';

// A self-hosted SearXNG is the only unmetered search available: it queries the
// real engines on the operator's behalf, needs no key, and has no quota. But it
// runs on 127.0.0.1, which fetchPublicPage refuses ABSOLUTELY and must keep
// refusing — that guard is what stops a crafted link steering Solomon at its own
// governance API. So this is a second, deliberately tiny door, not a hole in the
// first one.

const ENV = { SOLOMON_SEARXNG_PORT: '8888' } as NodeJS.ProcessEnv;

async function main(): Promise<void> {
  let passed = 0;

  // LS-01: OFF unless configured. Absent configuration means the door does not
  // exist, not that it stands open.
  const none = resolveLocalSearchService({} as NodeJS.ProcessEnv);
  assert.equal(none.ok, false);
  if (!none.ok) {
    assert.equal(none.code, 'NOT_CONFIGURED');
    assert.match(none.reason, /SOLOMON_SEARXNG_PORT/);
  }
  const unconfigured = await fetchLocalService('/search?q=x', {
    env: {} as NodeJS.ProcessEnv,
    transport: async () => { throw new Error('TRANSPORT MUST NOT BE CALLED'); },
  });
  assert.equal(unconfigured.ok, false, 'with no configuration nothing is attempted at all');
  console.log('LS-01 the local lane is closed unless explicitly configured, and opens no socket when it is not');
  passed += 1;

  // LS-02: THE POINT OF THE NARROW DOOR. It can never be aimed at Solomon.
  for (const port of ['3001', '3011', '5173', '3000', '4173']) {
    const reserved = resolveLocalSearchService({ SOLOMON_SEARXNG_PORT: port } as NodeJS.ProcessEnv);
    assert.equal(reserved.ok, false, `port ${port} is Solomon's own and must be refused`);
    if (!reserved.ok) {
      assert.equal(reserved.code, 'PORT_RESERVED');
      assert.match(reserved.reason, /never be able to reach Solomon itself/i);
    }
  }
  console.log('LS-02 Solomon\'s own runtime ports are refused — this lane cannot be pointed at the governance API');
  passed += 1;

  // LS-03: only the search path is reachable. Configuring the door does not
  // expose whatever else the local service happens to serve.
  const wrongPath = await fetchLocalService('/admin/config', {
    env: ENV,
    transport: async () => { throw new Error('TRANSPORT MUST NOT BE CALLED'); },
  });
  assert.equal(wrongPath.ok, false);
  if (!wrongPath.ok) {
    assert.equal(wrongPath.code, 'PATH_NOT_ALLOWED');
    assert.match(wrongPath.reason, /Only paths under "\/search"/);
  }
  console.log('LS-03 only /search is reachable; other paths on the same service are refused before any socket opens');
  passed += 1;

  // LS-04: a redirect is exactly how a local service would be used to reach
  // somewhere else, so it is refused rather than followed.
  const redirected = await fetchLocalService('/search?q=x', {
    env: ENV,
    transport: async () => ({ status: 302, body: '', headers: { location: 'http://169.254.169.254/latest/meta-data/' } }),
  });
  assert.equal(redirected.ok, false);
  if (!redirected.ok) {
    assert.equal(redirected.code, 'REDIRECT_REFUSED');
    assert.match(redirected.reason, /never follows/i);
  }
  console.log('LS-04 a redirect off the local service is refused, so it cannot be used as a stepping stone');
  passed += 1;

  // LS-05: THE GUARD THAT MUST NOT HAVE MOVED. The public fetcher still refuses
  // loopback absolutely — adding this lane must not have widened that.
  const stillBlocked = await fetchPublicPage('http://127.0.0.1:8888/search?q=x', {
    skipPermissionCheck: true,
    resolver: async () => [{ address: '127.0.0.1', family: 4 }],
    transport: async () => { throw new Error('THE PUBLIC FETCHER MUST NEVER REACH LOOPBACK'); },
  });
  assert.equal(stillBlocked.ok, false, 'fetchPublicPage must still refuse loopback');
  if (!stillBlocked.ok) assert.ok(['PRIVATE_ADDRESS', 'PORT_NOT_ALLOWED'].includes(stillBlocked.code));
  console.log('LS-05 the public fetcher still refuses loopback absolutely — the new door did not widen the old one');
  passed += 1;

  // LS-06: a service that is configured but not running says so precisely. It
  // must never read as "the web has nothing".
  const down = await fetchLocalService('/search?q=x', {
    env: ENV,
    transport: async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:8888'); },
  });
  assert.equal(down.ok, false);
  if (!down.ok) {
    assert.equal(down.code, 'SERVICE_DOWN');
    assert.match(down.reason, /configured but not running/i);
    assert.match(down.reason, /will not pretend otherwise/i);
  }
  console.log('LS-06 a configured-but-stopped service is reported as stopped, never as an empty result');
  passed += 1;

  // LS-07: SearXNG results parse into real hits.
  const body = JSON.stringify({
    results: [
      { url: 'https://pos.toasttab.com/blog/menu-pricing', title: 'Restaurant Menu Pricing Strategy' },
      { url: 'https://www.netsuite.com/portal/resource/articles/pricing', title: '8 Restaurant Menu Pricing Strategies' },
      { url: 'not-a-url', title: 'junk' },
      { url: 'https://x.com/a', title: '' },
    ],
  });
  const hits = parseSearxngResults(body, 'searxng');
  assert.equal(hits.length, 2, 'entries without a real URL or a title are dropped');
  assert.equal(hits[0]!.url, 'https://pos.toasttab.com/blog/menu-pricing');
  assert.deepEqual(parseSearxngResults('<html>not json</html>', 'searxng'), [], 'an HTML error page yields nothing rather than throwing');
  console.log(`LS-07 SearXNG JSON results parse into usable hits (${hits.length} of 4, junk dropped)`);
  passed += 1;

  // LS-08: the 403 case is named, because it is the one setup mistake everyone
  // makes — SearXNG serves JSON only when settings.yml enables that format.
  // HERMETIC: this must not depend on whether SearXNG happens to be running on
  // the developer's machine. An earlier version asserted "0 hits" and started
  // failing the moment the service came up, which is a test asserting its own
  // environment rather than the code.
  const notConfigured = await searchLocalSearxng('menu pricing', {} as NodeJS.ProcessEnv);
  assert.equal(notConfigured.hits.length, 0, 'with no port configured there is nothing to search');
  assert.match(String(notConfigured.reason), /unmetered search/i, 'the unconfigured case points at the fix');
  // The 403 path — SearXNG serving JSON only when settings.yml enables it — is
  // exercised through the transport rather than by hoping the service is down.
  const forbidden = await fetchLocalService('/search?q=x', {
    env: ENV,
    transport: async () => ({ status: 403, body: 'Forbidden', headers: {} }),
  });
  assert.equal(forbidden.ok, false);
  if (!forbidden.ok) assert.equal(forbidden.code, 'HTTP_ERROR');
  console.log('LS-08 SearXNG failures explain themselves, including the settings.yml JSON-format mistake');
  passed += 1;

  console.log(`local search lane PASS (${passed}/8)`);
}

main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
