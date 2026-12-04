import assert from 'node:assert/strict';

async function main() {
  const { listOpenDataSources, getOpenDataSource, selectSourcesForIntent } = await import(
    '../../server/src/runtime/open-data-source-catalog.js'
  );

  // ---- (a) every entry is well-formed -------------------------------------------------------
  const sources = listOpenDataSources();
  assert.ok(sources.length >= 9, 'catalog must cover at least the 9 required sources');

  const requiredIds = [
    'courtlistener', 'data-gov', 'opencorporates', 'opensky-network', 'nasa-firms',
    'weather-gov', 'gdelt', 'usgs-earthquakes', 'overpass-osm',
  ];
  const ids = sources.map((s) => s.id);
  for (const id of requiredIds) assert.ok(ids.includes(id), `missing required source: ${id}`);

  // Unique ids.
  assert.equal(new Set(ids).size, ids.length, 'source ids must be unique');

  const validAuth = new Set(['none', 'api-key']);
  const httpsUrl = /^https:\/\/[^\s]+$/;
  for (const s of sources) {
    assert.ok(typeof s.id === 'string' && s.id.length > 0, `id non-empty for ${s.id}`);
    assert.ok(typeof s.name === 'string' && s.name.length > 0, `name non-empty for ${s.id}`);
    assert.ok(typeof s.category === 'string' && s.category.length > 0, `category non-empty for ${s.id}`);
    assert.ok(Array.isArray(s.endpoints) && s.endpoints.length >= 1, `endpoints present for ${s.id}`);
    for (const ep of s.endpoints) assert.match(ep, httpsUrl, `endpoint must be an https URL for ${s.id}: ${ep}`);
    assert.ok(validAuth.has(s.auth), `auth must be none|api-key for ${s.id}`);
    assert.ok(typeof s.license === 'string' && s.license.length > 0, `license non-empty for ${s.id}`);
    assert.equal(typeof s.geoCapable, 'boolean', `geoCapable boolean for ${s.id}`);
    assert.ok(typeof s.updateCadence === 'string' && s.updateCadence.length > 0, `updateCadence non-empty for ${s.id}`);
    assert.ok(typeof s.description === 'string' && s.description.length > 0, `description non-empty for ${s.id}`);
    assert.ok(typeof s.sampleQuery === 'string' && s.sampleQuery.length > 0, `sampleQuery non-empty for ${s.id}`);
  }

  // Descriptor-only guarantee: no accidental secret-looking tokens in any endpoint.
  for (const s of sources) {
    for (const ep of s.endpoints) {
      assert.ok(!/api[_-]?key=|token=|secret/i.test(ep), `endpoint must carry no secret for ${s.id}: ${ep}`);
    }
  }

  // getOpenDataSource lookup.
  assert.equal(getOpenDataSource('nasa-firms')?.name, 'NASA FIRMS (active fires)');
  assert.equal(getOpenDataSource('does-not-exist'), undefined);

  // ---- (b) intent -> right sources ---------------------------------------------------------
  const idsOf = (text: string) => selectSourcesForIntent(text).map((s) => s.id);

  // Fire near the grid: active-fire + weather + world-events + infrastructure.
  const fire = idsOf('There is a wildfire threatening the power grid near Flagstaff');
  for (const expected of ['nasa-firms', 'weather-gov', 'gdelt', 'overpass-osm']) {
    assert.ok(fire.includes(expected), `fire-grid intent should select ${expected}; got ${fire.join(',')}`);
  }

  // Flight: aviation only.
  const flight = idsOf('Show me the flights over Phoenix right now');
  assert.ok(flight.includes('opensky-network'), `flight intent should select opensky; got ${flight.join(',')}`);
  assert.ok(!flight.includes('courtlistener'), 'flight intent should not select legal');

  // Business / ownership: business registry.
  const business = idsOf('Who owns this business, Acme Holdings LLC?');
  assert.ok(business.includes('opencorporates'), `business intent should select opencorporates; got ${business.join(',')}`);

  // Legal: court records.
  const legal = idsOf('Is there a court case or lawsuit against them?');
  assert.ok(legal.includes('courtlistener'), `legal intent should select courtlistener; got ${legal.join(',')}`);
  assert.ok(!legal.includes('opensky-network'), 'legal intent should not select aviation');

  // Weather: NWS.
  const weather = idsOf('What is the weather forecast and any severe storm alerts?');
  assert.ok(weather.includes('weather-gov'), `weather intent should select weather-gov; got ${weather.join(',')}`);

  // Earthquake: USGS.
  const quake = idsOf('Any recent earthquakes above magnitude 4?');
  assert.ok(quake.includes('usgs-earthquakes'), `quake intent should select usgs; got ${quake.join(',')}`);

  // Output preserves catalog order (fire selection is a subset in catalog order).
  const catalogOrder = sources.map((s) => s.id);
  const fireOrdered = fire.slice().sort((a, b) => catalogOrder.indexOf(a) - catalogOrder.indexOf(b));
  assert.deepEqual(fire, fireOrdered, 'selection must preserve catalog order');

  // No duplicates in any selection.
  assert.equal(new Set(fire).size, fire.length, 'selection must not duplicate sources');

  // ---- (c) determinism ---------------------------------------------------------------------
  const command = 'A wildfire is spreading and knocked out the power grid; any news?';
  const first = idsOf(command);
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(idsOf(command), first, 'selectSourcesForIntent must be deterministic');
  }

  // ---- (d) unknown intent -> small sensible default, NOT everything -------------------------
  const unknown = idsOf('please write me a haiku about the color blue');
  assert.deepEqual(unknown, ['data-gov', 'gdelt'], 'unknown intent should fall back to the small default');
  assert.ok(unknown.length < sources.length, 'default must not be the whole catalog');

  const empty = idsOf('   ');
  assert.deepEqual(empty, ['data-gov', 'gdelt'], 'empty intent should fall back to the small default');

  console.log(
    `open-data-source-catalog: ${sources.length} well-formed sources, intent routing (fire/flight/business/legal/weather/quake), catalog-order + dedupe, determinism, and bounded unknown default — all passed.`,
  );
}

void main();
