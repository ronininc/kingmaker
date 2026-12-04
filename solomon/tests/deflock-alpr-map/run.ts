import assert from 'node:assert/strict';

// DeFlock ALPR/surveillance source: public OSM camera locations via Overpass. Read-only, honest-empty,
// no fabrication. Pure parse is testable offline with a stubbed transport.
async function main() {
  const { buildAlprOverpassQuery, queryAlprCameras, summarizeAlprCoverage } = await import('../../server/src/runtime/deflock-alpr-map.js');

  const bbox = { south: 33.2, west: -112.4, north: 33.7, east: -111.8 };

  // ── Overpass query shape ────────────────────────────────────────────────────────────────────────
  const q = buildAlprOverpassQuery(bbox);
  assert.match(q, /man_made"="surveillance"/);
  assert.match(q, /"surveillance:type"="ALPR"/);
  assert.match(q, /33\.2,-112\.4,33\.7,-111\.8/);
  assert.match(q, /out:json/);

  // ── Parse real-shaped Overpass elements → geo-anchored cameras with direction + operator ─────────
  const sample = { elements: [
    { type: 'node', id: 1, lat: 33.61, lon: -112.24, tags: { man_made: 'surveillance', 'surveillance:type': 'ALPR', direction: '270', operator: 'Flock Safety' } },
    { type: 'node', id: 2, lat: 33.49, lon: -112.34, tags: { man_made: 'surveillance', 'surveillance:type': 'ALPR', direction: '155', manufacturer: 'Motorola' } },
    { type: 'node', id: 3, lat: 33.50, lon: -112.34, tags: { man_made: 'surveillance', 'surveillance:type': 'ALPR' } }, // no direction/operator
    { type: 'node', id: 4, lat: NaN, lon: -112.0, tags: {} }, // bad coords → dropped
  ] };
  const res = await queryAlprCameras(bbox, async () => sample);
  assert.equal(res.ok, true);
  assert.equal(res.count, 3, 'bad-coord node dropped');
  assert.equal(res.cameras[0].operator, 'Flock Safety');
  assert.equal(res.cameras[0].direction, 270);
  assert.equal(res.cameras[1].operator, 'Motorola', 'manufacturer used when operator absent');
  assert.equal(res.cameras[2].direction, null, 'missing direction → null, not 0/NaN');
  assert.match(res.cameras[0].sourceUrl, /openstreetmap\.org\/node\/1/);
  assert.match(res.note, /transparency|never plate reads|not proof/i, 'privacy note present');

  // ── Honest empty — no ALPRs mapped ────────────────────────────────────────────────────────────────
  const empty = await queryAlprCameras(bbox, async () => ({ elements: [] }));
  assert.equal(empty.ok, false); assert.equal(empty.count, 0);
  assert.match(String(empty.failure), /no mapped/i);
  assert.match(summarizeAlprCoverage(empty), /not proof none exist|crowdsourced/i, 'empty summary is honest, not a dead-end');

  // ── No fabrication — a blocked (null) or throwing transport yields empty, never invented cameras ──
  const blocked = await queryAlprCameras(bbox, async () => null);
  assert.equal(blocked.ok, false); assert.equal(blocked.cameras.length, 0);
  const threw = await queryAlprCameras(bbox, async () => { throw new Error('EGRESS_BLOCKED'); });
  assert.equal(threw.ok, false); assert.match(String(threw.failure), /EGRESS_BLOCKED/);

  // ── Summary groups by operator ──────────────────────────────────────────────────────────────────
  const sum = summarizeAlprCoverage(res);
  assert.match(sum, /3 ALPR/); assert.match(sum, /Flock Safety \(1\)/); assert.match(sum, /transparency/i);

  // ── Determinism ─────────────────────────────────────────────────────────────────────────────────
  assert.deepEqual(await queryAlprCameras(bbox, async () => sample), await queryAlprCameras(bbox, async () => sample));

  console.log('deflock-alpr-map: Overpass query shape, geo-anchored parse (direction/operator), honest-empty, no-fabrication on block/throw, operator summary, determinism — all passed');
}

main().catch((error) => { console.error(error); process.exit(1); });
