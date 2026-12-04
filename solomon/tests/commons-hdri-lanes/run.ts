#!/usr/bin/env tsx
// The two acquisition lanes that turn boxes-under-a-procedural-sky into
// something lit by a real place, with the rights defensible afterwards.

import assert from 'node:assert/strict';
import { existsSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseRestrictions, searchCommonsCC0, provenanceFor, CC0_CLAIM, type CommonsAsset } from '../../server/src/runtime/commons-cc0-lane.js';
import { acquireHdri, suggestHdri, HDRI_PRESETS } from '../../server/src/runtime/hdri-environment-lane.js';

const page = (title: string, licence: string, restrictions: string, attribution = 'false') => ({
  title, imageinfo: [{ url: `https://upload.wikimedia.org/${title}`, size: 12345, width: 800, height: 600, mime: 'image/jpeg',
    extmetadata: { License: { value: licence }, Restrictions: { value: restrictions }, AttributionRequired: { value: attribution }, LicenseShortName: { value: licence.toUpperCase() } } }],
});
const stub = (pages: unknown[]) => async (url: string) => ({ ok: true, status: 200, body: JSON.stringify({ query: { pages: Object.fromEntries(pages.map((p, i) => [i, p])) } }), url });

async function main(): Promise<void> {
  let passed = 0;

  // CH-01: Commons' restriction codes carry their real meaning, deduplicated.
  assert.deepEqual(parseRestrictions(''), []);
  assert.equal(parseRestrictions('trademarked')[0]!.code, 'TRADEMARK');
  assert.equal(parseRestrictions('personality')[0]!.code, 'LIKENESS');
  assert.equal(parseRestrictions('trademarked|currency').length, 2);
  assert.equal(parseRestrictions('trademarked|trademarked').length, 1);
  console.log('PASS CH-01 Commons restriction codes are parsed to their real legal meaning');
  passed += 1;

  // CH-02: FAIL CLOSED. An unrecognised code is restrictive, not ignored — new
  // codes appear over time and the cost of ignoring one is a trademark on a mug.
  const unknown = parseRestrictions('some-new-code-2027');
  assert.equal(unknown.length, 1);
  assert.equal(unknown[0]!.code, 'UNKNOWN_RESTRICTION');
  assert.match(unknown[0]!.text, /some-new-code-2027/, 'the unrecognised code must be named so it can be looked up');
  console.log('PASS CH-02 an unrecognised restriction is treated as restrictive and named, not dropped');
  passed += 1;

  // CH-03: eligibility needs all three — CC0/PD, no restrictions, no attribution.
  const r = await searchCommonsCC0('coffee', { fetcher: stub([
    page('File:Clean.jpg', 'cc0', ''),
    page('File:Logo.svg', 'pd', 'trademarked'),
    page('File:Shared.jpg', 'cc-by-sa-4.0', ''),
    page('File:Credited.jpg', 'cc0', '', 'true'),
  ]) });
  assert.equal(r.ok, true);
  const by = (t: string) => r.assets.find((a) => a.title === t)!;
  assert.equal(by('File:Clean.jpg').unrestrictedTierEligible, true);
  assert.equal(by('File:Logo.svg').unrestrictedTierEligible, false);
  assert.match(by('File:Logo.svg').reason, /non-copyright restriction/);
  assert.equal(by('File:Shared.jpg').unrestrictedTierEligible, false);
  assert.match(by('File:Shared.jpg').reason, /not CC0 or public domain/);
  assert.equal(by('File:Credited.jpg').unrestrictedTierEligible, false);
  assert.match(by('File:Credited.jpg').reason, /attribution tier/);
  console.log('PASS CH-03 eligibility requires CC0/PD, zero restrictions AND no attribution — each rejection says which failed');
  passed += 1;

  // CH-04: the tier boundary cannot be crossed by accident.
  const refused = provenanceFor(by('File:Logo.svg'));
  assert.ok('refused' in refused && refused.refused === true);
  const ok = provenanceFor(by('File:Clean.jpg'), () => new Date('2026-07-25T00:00:00Z'));
  assert.ok(!('refused' in ok));
  if (!('refused' in ok)) { assert.equal(ok.licence, 'CC0-1.0'); assert.equal(ok.restrictions.length, 0); }
  console.log('PASS CH-04 an ineligible asset is refused provenance — the tier split cannot be crossed by accident');
  passed += 1;

  // CH-05: the licence filter is in the QUERY. A filter applied after retrieval
  // eventually retrieves the wrong thing.
  let seen = '';
  await searchCommonsCC0('beach', { fetcher: async (url) => { seen = url; return { ok: true, status: 200, body: '{"query":{"pages":{}}}' }; } });
  assert.ok(seen.includes(encodeURIComponent(CC0_CLAIM).replace(/%3A/g, ':').split('%20')[0]!) || seen.includes('haswbstatement'));
  assert.ok(/gsrnamespace=6/.test(seen), 'the search must be scoped to the File namespace');
  console.log('PASS CH-05 the CC0 filter is applied in the query, not after retrieval');
  passed += 1;

  // CH-06: a network failure reports itself; nothing is assumed.
  const down = await searchCommonsCC0('x', { fetcher: async () => { throw new Error('offline'); } });
  assert.equal(down.ok, false);
  assert.equal(down.assets.length, 0);
  assert.match(down.reason, /nothing is assumed/i);
  console.log('PASS CH-06 an unreachable Commons yields no assets and says so, rather than assuming');
  passed += 1;

  // CH-07: the environment must match the scene's own light, or it silently
  // contradicts what the operator asked for.
  assert.equal(suggestHdri(380).preset, 'night_city');
  assert.equal(suggestHdri(3200).preset, 'overcast');
  assert.match(suggestHdri(380).reason, /Bright daylight would contradict/);
  assert.ok(Object.values(HDRI_PRESETS).every((p) => p.slug.length > 3));
  console.log('PASS CH-07 the suggested environment follows the scene\'s key level rather than contradicting it');
  passed += 1;

  // CH-08: a real acquisition, live. Poly Haven is CC0, so the result must say
  // so on the asset rather than in a registry nobody re-reads.
  const cache = mkdtempSync(join(tmpdir(), 'hdri-'));
  try {
    const got = await acquireHdri({ slug: 'studio_small_09', resolution: '1k', cacheDir: cache });
    if (!got.acquired) {
      console.log(`SKIP CH-08 — Poly Haven unreachable (${got.reason}). NOT a verification.`);
    } else {
      assert.ok(existsSync(got.path));
      assert.ok(got.bytes > 100_000, `only ${got.bytes} bytes — that is not an HDRI`);
      assert.equal(got.licence, 'CC0-1.0');
      assert.equal(got.attributionRequired, false);
      assert.equal(got.cached, false, 'first acquisition into an empty cache cannot be a hit');
      const again = await acquireHdri({ slug: 'studio_small_09', resolution: '1k', cacheDir: cache });
      assert.ok(again.acquired && again.cached, 'the second acquisition must come from cache');
      console.log(`PASS CH-08 acquired a real ${(got.bytes / 1e6).toFixed(1)}MB CC0 HDRI and served the repeat from cache`);
      passed += 1;
    }
  } finally { rmSync(cache, { recursive: true, force: true }); }

  // CH-09: a bad slug refuses rather than half-succeeding.
  const bad = await acquireHdri({ slug: 'definitely_not_a_real_hdri_slug_xyz', cacheDir: '/tmp/nope-' + Date.now() });
  assert.equal(bad.acquired, false);
  if (!bad.acquired) assert.ok(['NOT_FOUND', 'FETCH_FAILED', 'NO_SUCH_RESOLUTION'].includes(bad.code));
  console.log('PASS CH-09 an unknown HDRI slug refuses with a reason rather than half-succeeding');
  passed += 1;

  console.log(`commons + hdri lanes PASS (${passed}/9)`);
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
