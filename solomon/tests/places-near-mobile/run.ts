// A mobile-vendor ask ("taco trucks") must never label fixed restaurants as trucks.
import assert from 'node:assert/strict';
import { parsePlacesNearRequest, findPlacesNear } from '../../server/src/runtime/places-near.js';

let passed = 0;
const pass = (m: string) => { passed += 1; console.log(`PASS ${m}`); };
const geo = { ok: true, json: [{ boundingbox: ['33.44', '33.46', '-112.08', '-112.06'], display_name: 'Downtown, Central City, Phoenix, Arizona' }] };
const fake = (elements: unknown[]) => async (req: { url: string }) => req.url.includes('nominatim') ? geo : { ok: true, json: { elements } };
const at = (id: number, tags: Record<string, string>) => ({ type: 'node', id, lat: 33.45 + id / 10000, lon: -112.07, tags });
async function main() {
const restaurants = [at(1, { name: 'Chipotle', amenity: 'fast_food', cuisine: 'mexican' }), at(2, { name: 'Taco Bell Cantina', amenity: 'fast_food', cuisine: 'mexican' })];

{
  const truck = parsePlacesNearRequest('what taco trucks are near downtown Phoenix');
  assert.ok(truck?.mobile, 'taco trucks is a mobile ask');
  assert.ok(truck!.filters.some((f) => f.includes('street_vendor')), 'queries street vendors');
  assert.equal(parsePlacesNearRequest('what taco shops are near downtown Phoenix')?.mobile, undefined, 'taco shops is not mobile');
  assert.ok(parsePlacesNearRequest('any food trucks near downtown Phoenix')?.mobile, 'food trucks parses and is mobile');
  pass('PNM-01 truck/cart/trailer is parsed as a vendor FORM, separate from cuisine');
}
{
  const req = parsePlacesNearRequest('what taco trucks are near downtown Phoenix')!;
  const r = await findPlacesNear(req, { fetchJson: fake(restaurants) as never });
  assert.doesNotMatch(r.answer, /^\d+ (?:of \d+ )?taco trucks/, 'restaurants are never counted as trucks');
  assert.match(r.answer, /no taco trucks mapped/i);
  assert.match(r.answer, /fixed taco restaurants/i);
  pass('PNM-02 no mapped trucks → says so, and labels the fallback as restaurants');
}
{
  const req = parsePlacesNearRequest('what taco trucks are near downtown Phoenix')!;
  const r = await findPlacesNear(req, { fetchJson: fake([...restaurants, at(3, { name: 'Tacos El Guero', amenity: 'fast_food', cuisine: 'mexican', street_vendor: 'yes' }), at(4, { name: 'La Lonchera Truck', amenity: 'fast_food', cuisine: 'mexican' })]) as never });
  assert.match(r.answer, /^2 taco trucks within/);
  assert.doesNotMatch(r.answer, /Chipotle|Taco Bell/);
  pass('PNM-03 mapped trucks (street_vendor tag or truck-ish name) are listed, restaurants excluded');
}
{
  const req = parsePlacesNearRequest('what taco shops are near downtown Phoenix')!;
  const r = await findPlacesNear(req, { fetchJson: fake(restaurants) as never });
  assert.match(r.answer, /^2 taco shops within/);
  pass('PNM-04 a fixed-venue ask is unchanged');
}
console.log(`\nplaces-near-mobile ${passed}/4`);
}
void main().catch((e) => { console.error(e); process.exit(1); });
