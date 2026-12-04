import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the ONE shared classifier both maps run — ronin-sop-v1, adopted verbatim from the AZ session
// (canonical source: ronininc-site worker/pitch.ts). Core correctness: a non-pitchable place
// (apartment/office/school/hospital/worship/transit) is EXCLUDED — never surfaced as a target (the
// mis-pitch fix). Parks/rec = RECHARGE. Payment-taking storefront kinds = MONEY, and the pitch angle
// (payments/crm/both → orosolu/ronin/both) follows CARD/SERVICE/BOTHSET + the website gate.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const m: any = await import(join(root, 'server/src/runtime/merchant-classifier.ts'));
  const { classifyMerchant, cooperState, COOPER_COLORS, MERCHANT_RULESET_VERSION, RULESET_FINGERPRINT } = m;

  assert.equal(MERCHANT_RULESET_VERSION, 'ronin-sop-v1', 'vendored copy is pinned to the canonical version');

  // ── EXCLUDED — never pitched (the mis-pitch fix) ────────────────────────────
  for (const [name, tags] of [
    ['Sunset Apartments', { building: 'apartments' }],
    ['Maple Residences', { building: 'residential' }],
    ['Acme Corp', { office: 'company' }],
    ['Lincoln Elementary', { amenity: 'school' }],
    ['Valley Hospital', { amenity: 'hospital' }],
    ['Grace Chapel', { amenity: 'place_of_worship' }],
    ['Central Station', { public_transport: 'station' }],
    ['City Hall', { amenity: 'townhall' }],
  ] as const) {
    const c = classifyMerchant({ name, tags: tags as any });
    assert.equal(c.kind, 'excluded', `${name} must be EXCLUDED (got ${c.kind})`);
    assert.equal(c.pitchable, false);
  }
  assert.equal(classifyMerchant({ tags: { shop: 'clothes' } }).kind, 'excluded', 'unnamed → not a lead');

  // ── RECHARGE — parks/rec only ──────────────────────────────────────────────
  assert.equal(classifyMerchant({ name: 'Roosevelt Park', tags: { leisure: 'park' } }).kind, 'recharge');
  assert.equal(classifyMerchant({ name: 'Civic Garden', tags: { leisure: 'garden' } }).kind, 'recharge');

  // ── MONEY + pitch angle (CARD/SERVICE/BOTHSET + website gate) ───────────────
  // CARD with NO website → both (they need a site AND payments).
  const diner = classifyMerchant({ name: 'Corner Diner', tags: { amenity: 'restaurant' } });
  assert.equal(diner.kind, 'money'); assert.equal(diner.angle, 'both'); assert.equal(diner.vertical, 'both', 'card + no website → both');
  // CARD WITH a website → payments → OROSOLU.
  const cafe = classifyMerchant({ name: 'Bean There', tags: { amenity: 'cafe', website: 'https://bean.example' } });
  assert.equal(cafe.kind, 'money'); assert.equal(cafe.angle, 'payments'); assert.equal(cafe.vertical, 'orosolu', 'card + website → payments/orosolu');
  // BOTHSET (dental/gym/auto/…) → both regardless of website.
  assert.equal(classifyMerchant({ name: 'Fit Club', tags: { leisure: 'fitness_centre' } }).vertical, 'both', 'gym → both');
  assert.equal(classifyMerchant({ name: 'Sunridge Dental', tags: { amenity: 'dentist' } }).vertical, 'both', 'dental → both');
  // SERVICE-only on a MERCHANT kind → crm → RONIN.
  const ins = classifyMerchant({ name: 'Valley Insurance', tags: { office: 'insurance' } });
  assert.equal(ins.kind, 'money'); assert.equal(ins.vertical, 'ronin', 'insurance is a service merchant → crm/ronin');

  // ── Cooper state (score-based, ronin-sop-v1) ───────────────────────────────
  assert.equal(cooperState({ geo: 'none' }), 'cold', 'no geo → white');
  assert.equal(cooperState({}), 'cold');
  assert.equal(cooperState({ geo: 'geocoded' }), 'workable', 'geocoded (1) → yellow');
  assert.equal(cooperState({ geo: 'exact', hasWebsiteOrIndustry: true }), 'strong', 'exact(2)+site(1)=3 → orange');
  assert.equal(cooperState({ geo: 'geocoded', hasWebsiteOrIndustry: true, angleDecided: true }), 'strong', '1+1+1=3 → orange');
  assert.equal(cooperState({ capitalLeak: true, geo: 'none' }), 'leak', 'a client capital-leak is red even with no geo');
  // Canonical Cooper hexes from the store /companion origin (58311).
  assert.equal(COOPER_COLORS.cold, '#e9e7e0'); assert.equal(COOPER_COLORS.workable, '#e8c15a');
  assert.equal(COOPER_COLORS.strong, '#e08a3c'); assert.equal(COOPER_COLORS.leak, '#e0544e');

  assert.ok(/^[0-9a-f]{8}$/.test(RULESET_FINGERPRINT), 'ruleset carries an 8-hex drift fingerprint for cross-copy comparison');

  console.log(`PASS merchant-classifier (${MERCHANT_RULESET_VERSION}, fp=${RULESET_FINGERPRINT}) — excluded set never pitched, parks/rec=recharge, money split by CARD/SERVICE/BOTHSET+website → orosolu/ronin/both, Cooper score states`);
  console.log('\nALL PASS — one shared ecosystem ruleset adopted verbatim; the apartment/office mis-pitch is fixed at the source');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
