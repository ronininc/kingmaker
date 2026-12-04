#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import {
  acquireAsset, sourceFor, sourcesFor, clearanceFor, provenanceManifest, tierRequiredFor, residualRights,
  ASSET_SOURCES, type AssetProvenance,
} from '../../server/src/runtime/media-asset-lane.js';

// One retrieval spine for every engine. The value is not the fetching — it is
// being able to DEFEND every asset afterwards. "Free to use" is not one thing:
// Poly Haven is CC0 (sell it, modify it, no attribution), while Pexels forbids
// selling an unaltered copy on a physical product. On a storefront, that
// difference is the whole ballgame.

const ok = async () => ({ ok: true, body: 'BYTES', byteLength: 2048 });

async function main(): Promise<void> {
  let passed = 0;

  // MAL-01: an unregistered source is REFUSED, not fetched with a warning.
  const unknown = await acquireAsset({
    url: 'https://random-blog.example.com/cool-video.mp4', kind: 'VIDEO', assetId: 'a1',
    fetcher: async () => { throw new Error('MUST NOT FETCH'); },
  });
  assert.equal(unknown.acquired, false);
  if (!unknown.acquired) {
    assert.equal(unknown.code, 'UNKNOWN_SOURCE');
    assert.match(unknown.reason, /cannot be defended later/i);
  }
  console.log('PASS MAL-01 an unregistered source is refused before any fetch — unknown terms cannot be defended');
  passed += 1;

  // MAL-02: registered sources carry their VERIFIED terms, read from the actual
  // licence page rather than assumed.
  const ph = ASSET_SOURCES.find((s) => s.id === 'polyhaven')!;
  assert.equal(ph.terms.licence, 'CC0-1.0');
  assert.equal(ph.terms.attributionRequired, false);
  assert.equal(ph.terms.restrictions.length, 0);
  const px = ASSET_SOURCES.find((s) => s.id === 'pexels')!;
  assert.notEqual(px.terms.licence, 'CC0-1.0', 'Pexels is NOT CC0 and must not be recorded as such');
  assert.ok(px.terms.restrictions.length >= 3);
  assert.ok(ASSET_SOURCES.every((s) => s.terms.termsUrl.startsWith('https://')), 'every source cites the page its terms came from');
  console.log(`PASS MAL-02 Poly Haven is CC0 with no restrictions; Pexels carries ${px.terms.restrictions.length} real ones`);
  passed += 1;

  // MAL-03: the kind must match. A source registered for HDRIs is not a source
  // for video just because it is trusted.
  const wrongKind = await acquireAsset({
    url: 'https://polyhaven.com/a/studio_small_09', kind: 'VIDEO', assetId: 'a2',
    fetcher: async () => { throw new Error('MUST NOT FETCH'); },
  });
  assert.equal(wrongKind.acquired, false);
  if (!wrongKind.acquired) assert.equal(wrongKind.code, 'WRONG_KIND');
  console.log('PASS MAL-03 a source trusted for one asset kind is not trusted for another');
  passed += 1;

  // MAL-04: a good acquisition records provenance, with the restrictions COPIED
  // onto the asset rather than left in a registry nobody re-reads.
  const got = await acquireAsset({
    url: 'https://www.pexels.com/video/abc-123/', kind: 'VIDEO', assetId: 'clip1',
    fetcher: ok, now: () => new Date('2026-07-25T12:00:00Z'),
  });
  assert.equal(got.acquired, true);
  if (got.acquired) {
    assert.equal(got.provenance.licence, 'PEXELS');
    assert.equal(got.provenance.bytes, 2048);
    assert.equal(got.provenance.acquiredAt, '2026-07-25T12:00:00.000Z');
    assert.ok(got.provenance.restrictions.some((r) => r.code === 'NO_UNALTERED_RESALE'));
  }
  console.log('PASS MAL-04 an acquired asset carries its own restrictions, not just a pointer to a registry');
  passed += 1;

  // MAL-05: THE ONE THAT MATTERS. Restrictions propagate to the OUTPUT, and the
  // strictest asset governs the whole piece — a video is not divisible at the
  // point somebody objects to it.
  const cc0: AssetProvenance = {
    assetId: 'hdri1', sourceUrl: 'https://polyhaven.com/a/x', sourceId: 'polyhaven', kind: 'HDRI',
    licence: 'CC0-1.0', attributionRequired: false, restrictions: [], acquiredAt: '2026-07-25T12:00:00Z', bytes: 100,
  };
  const restricted = (got as Extract<typeof got, { acquired: true }>).provenance;

  const clean = clearanceFor([cc0]);
  assert.equal(clean.unrestricted, true);
  assert.match(clean.statement, /sell, modify and redistribute this freely/i);

  const mixed = clearanceFor([cc0, restricted]);
  assert.equal(mixed.unrestricted, false, 'ONE restricted asset restricts the whole output');
  assert.ok(mixed.restrictions.some((r) => r.code === 'NO_UNALTERED_RESALE'));
  assert.match(mixed.statement, /strictest asset governs/i);
  console.log('PASS MAL-05 one restricted asset restricts the entire output — the strictest terms govern');
  passed += 1;

  // MAL-06: restrictions are deduplicated, so the same warning is not repeated
  // once per asset until the operator stops reading it.
  const many = clearanceFor([restricted, restricted, restricted]);
  assert.equal(many.restrictions.filter((r) => r.code === 'NO_UNALTERED_RESALE').length, 1);
  console.log('PASS MAL-06 repeated restrictions are stated once, not once per asset');
  passed += 1;

  // MAL-07: the manifest is the artefact handed to a platform or a customer.
  const manifest = provenanceManifest('product-hero.mp4', [cc0, restricted]);
  assert.match(manifest, /PROVENANCE — product-hero\.mp4/);
  assert.match(manifest, /polyhaven\.com/);
  assert.match(manifest, /pexels\.com/);
  assert.match(manifest, /acquired 2026-07-25/);
  assert.match(manifest, /unaltered copy on a physical product/i);
  console.log('PASS MAL-07 the manifest names every asset, its source, its date and what it forbids');
  passed += 1;

  // ── LANE SEGREGATION ───────────────────────────────────────────────────────
  // Better than mixing and reporting the damage: keep the lanes apart, and pick
  // the lane from what the output is FOR. That is the only moment contamination
  // can actually be prevented rather than discovered.

  // MAL-08: the intended use decides the lane.
  assert.equal(tierRequiredFor('RESALE_PHYSICAL'), 'UNRESTRICTED');
  assert.equal(tierRequiredFor('SUBLICENSE'), 'UNRESTRICTED');
  assert.equal(tierRequiredFor('MARKETING'), 'RESTRICTED');
  assert.equal(tierRequiredFor('INTERNAL'), 'RESTRICTED');
  console.log('PASS MAL-08 selling or sublicensing an output forces the unrestricted lane; marketing does not');
  passed += 1;

  // MAL-09: a restricted source is REFUSED for a use that needs the clean lane,
  // BEFORE the asset ever enters the composition.
  const contaminating = await acquireAsset({
    url: 'https://www.pexels.com/photo/xyz/', kind: 'IMAGE', assetId: 'p1',
    intendedUse: 'RESALE_PHYSICAL',
    fetcher: async () => { throw new Error('MUST NOT FETCH'); },
  });
  assert.equal(contaminating.acquired, false);
  if (!contaminating.acquired) {
    assert.equal(contaminating.code, 'WRONG_LANE');
    assert.match(contaminating.reason, /RESTRICTED lane/);
    assert.match(contaminating.reason, /980 HDRIs/);
  }
  console.log('PASS MAL-09 a restricted source is refused for a resale product before it can contaminate anything');
  passed += 1;

  // MAL-10: the SAME source is fine for marketing. The lane is about the use,
  // not a blanket judgement on the source.
  const forMarketing = await acquireAsset({
    url: 'https://www.pexels.com/photo/xyz/', kind: 'IMAGE', assetId: 'p2',
    intendedUse: 'MARKETING', fetcher: ok,
  });
  assert.equal(forMarketing.acquired, true, 'Pexels is perfectly good for a website hero');
  console.log('PASS MAL-10 the same source is allowed for marketing — the lane follows the use, not a blanket ban');
  passed += 1;

  // MAL-11: asking which sources may supply a use returns only that lane.
  const forResale = sourcesFor('RESALE_PHYSICAL');
  assert.ok(forResale.every((s) => s.tier === 'UNRESTRICTED'));
  assert.ok(forResale.some((s) => s.id === 'polyhaven'));
  assert.ok(!forResale.some((s) => s.id === 'pexels'));
  assert.ok(sourcesFor('MARKETING').length > forResale.length, 'marketing may draw from both lanes');
  console.log('PASS MAL-11 the resale lane offers only CC0 sources; marketing may draw from both');
  passed += 1;

  // MAL-12: MIXING WITHIN THE CLEAN LANE. Several CC0 assets combined stay
  // completely unrestricted — that is what makes an all-CC0 composition sellable
  // outright, and why the clean lane is worth staying inside.
  const cc0b: AssetProvenance = { ...cc0, assetId: 'model1', kind: 'MODEL_3D', sourceUrl: 'https://polyhaven.com/a/y' };
  const cc0c: AssetProvenance = { ...cc0, assetId: 'tex1', kind: 'TEXTURE', sourceUrl: 'https://polyhaven.com/a/z' };
  const allClean = clearanceFor([cc0, cc0b, cc0c]);
  assert.equal(allClean.unrestricted, true, 'CC0 + CC0 + CC0 stays CC0-clean — restrictions cannot appear from nowhere');
  assert.equal(allClean.restrictions.length, 0);
  console.log('PASS MAL-12 many CC0 assets combined stay unrestricted — the mixed output is sellable outright');
  passed += 1;

  // MAL-13: the clean lane must be WIDE, or the restricted one gets used out of
  // necessity. Every unrestricted source must genuinely carry zero restrictions
  // — a source added to this lane on reputation rather than its licence page
  // would silently contaminate every sellable output.
  const clean_ = ASSET_SOURCES.filter((s) => s.tier === 'UNRESTRICTED');
  assert.ok(clean_.length >= 3, 'the clean lane needs enough sources to stand alone');
  for (const s of clean_) {
    assert.equal(s.terms.restrictions.length, 0, `${s.name} is in the unrestricted lane but carries restrictions`);
    assert.equal(s.terms.commercialUse, true, `${s.name} must permit commercial use`);
    assert.equal(s.terms.attributionRequired, false, `${s.name} must not require attribution`);
    assert.equal(s.terms.licence, 'CC0-1.0', `${s.name} must be CC0, verified from ${s.terms.termsUrl}`);
  }
  // Every asset kind a sellable product needs must be reachable WITHOUT the
  // restricted lane, otherwise the segregation collapses in practice.
  for (const kind of ['IMAGE', 'MODEL_3D', 'TEXTURE', 'HDRI', 'AUDIO'] as const) {
    assert.ok(sourcesFor('RESALE_PHYSICAL', kind).length > 0, `no CC0 source supplies ${kind}, so resale would be forced into the restricted lane`);
  }
  console.log(`PASS MAL-13 ${clean_.length} verified-CC0 sources cover image, 3D, texture, HDRI and audio — resale never needs the restricted lane`);
  passed += 1;

  // MAL-14: THE GAP INSIDE CC0. The licence waives copyright and nothing else,
  // so a CC0 asset can still carry somebody else's trademark or likeness. This
  // is the belief that fails at exactly the resale stage.
  assert.deepEqual(residualRights('a plain wooden crate texture'), []);
  const tm = residualRights('3D model of a Ferrari with the brand logo');
  assert.ok(tm.some((f) => f.code === 'TRADEMARK'));
  assert.match(tm[0]!.text, /waives copyright but NOT trademark/i);
  const lk = residualRights('portrait of a woman smiling in a cafe');
  assert.ok(lk.some((f) => f.code === 'LIKENESS'));
  assert.match(lk.find((f) => f.code === 'LIKENESS')!.text, /model release/i);
  assert.ok(residualRights('photo of the Eiffel Tower at night').some((f) => f.code === 'PROPERTY'));
  console.log('PASS MAL-14 CC0 waives copyright only — trademark, likeness and property rights are flagged for review');
  passed += 1;

  console.log(`media asset lane PASS (${passed}/14)`);
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
