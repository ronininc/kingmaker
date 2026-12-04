import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

// Proves the SIX new OSIRIS ingestion ops (fires, flights, satellites, infrastructure, malware,
// cyber-attacks) as an ADDITIVE extension of the existing 7-op reader. For each op we assert:
//   (a) parseOsirisResearch routes a natural topical query to the op,
//   (b) an upstream-shaped stub yields MULTIPLE geo-anchored evidenceViews (label, lat/lng, place,
//       status, honest claimLimit; itemTime and https liveUrl where the source carries them),
//   (c) the observation has a valid confidence in [0,1] and an op-specific summary.
// Stub responses are shaped byte-for-byte like the REAL upstream JSON observed from osirisai.live
// (fires: FIRMS lat/lng/frp + HHMM `time`; flights: `commercial_flights`; satellites; infrastructure
// city/country/capacityMW/reactors; malware: `threats` with urlhaus `reference`; cyber-attacks:
// `attacks` with src_/dst_ coordinates — the TARGET dst is the anchor).
async function main() {
  process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'osiris-extended-')), 'data');
  process.env.NODE_ENV = 'test';
  const { initDb } = await import('../../server/src/storage/db.js'); initDb();
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  createTenant('test', 'Test', 'standard');
  createTenant('empty', 'Empty', 'standard');
  const { ensureOsirisLiveSkill, parseOsirisResearch, readOsirisLiveIntelligence } =
    await import('../../server/src/runtime/osiris-live-intelligence.js');
  ensureOsirisLiveSkill('test');
  ensureOsirisLiveSkill('empty');

  const run = (tenant: string, op: string, response: unknown) =>
    readOsirisLiveIntelligence(tenant as any, { operations: [op as any] }, async () =>
      ({ invocationId: `receipt-${op}`, state: 'SUCCEEDED', httpStatus: 200, response } as any));

  // Same local→UTC normalisation the runtime uses for string timestamps.
  const iso = (v: string) => new Date(Date.parse(v)).toISOString();

  // Guard: none of the 7 pre-existing ops changed shape (no regression on the union / display url).
  assert.deepEqual(
    parseOsirisResearch('Use Osiris to summarize earthquakes, maritime, cables and live news')?.operations,
    ['earthquakes', 'maritime', 'submarine-cables'],
    'existing 7-op routing is unchanged',
  );

  // ============================== fires ==============================
  assert.deepEqual(
    parseOsirisResearch('What are the latest wildfires and hotspots burning right now?')?.operations,
    ['fires'], 'fires: topical query routes to fires',
  );
  const fires = await run('test', 'fires', {
    fires: [
      { lat: 59.915, lng: 32.356, brightness: 295.45, confidence: 'nominal', date: '2026-09-06', time: '0001', frp: 0.61, type: 'fire' },
      { lat: -13.095, lng: 16.929, brightness: 321.29, confidence: 'nominal', date: '2026-09-06', time: '0020', frp: 1.35, type: 'fire' },
    ], total: 2, timestamp: '2026-09-07T00:00:00Z',
  });
  assert.equal(fires.evidenceViews.length, 2, 'fires yield one view per detection');
  const fire0 = fires.evidenceViews[0]!;
  assert.equal(fire0.id, 'osiris-fire-1');
  assert.match(fire0.label, /^Active fire · FRP 0\.61$/);
  assert.equal(fire0.lat, 59.915); assert.equal(fire0.lng, 32.356);
  assert.equal(fire0.place, 'fire');
  assert.equal(fire0.status, 'METADATA_ONLY'); assert.equal(fire0.liveUrl, null);
  assert.equal(fire0.itemTime, null, 'FIRMS HHMM "0001" is not a parseable time → honest null, no fabricated stamp');
  assert.match(fire0.claimLimit, /unverified observation/i);
  assert.equal(fires.observations[0]!.confidence, 0.5);
  assert.ok(fires.confidence >= 0 && fires.confidence <= 1);
  assert.match(fires.observations[0]!.summary, /active fire detections/i);

  // ============================== flights ==============================
  assert.deepEqual(
    parseOsirisResearch('Show me current commercial flights and aircraft in the sky')?.operations,
    ['flights'], 'flights: topical query routes to flights',
  );
  const flights = await run('test', 'flights', {
    commercial_flights: [
      { callsign: 'UAL1121', lat: 43.9378, lng: -89.7124, alt: 9746, heading: 308, speed_knots: 414.9, model: 'Unknown', icao24: 'ab1644', registration: 'N/A', airline_code: 'UAL', category: 'commercial', grounded: false, type: 'flight' },
      { callsign: '', lat: 23.1173, lng: 50.6507, model: '', icao24: 'aae310', registration: 'ABC123', airline_code: 'IGO', category: 'commercial' },
    ], total: 2, timestamp: '2026-09-07T00:01:00Z',
  });
  assert.equal(flights.evidenceViews.length, 2, 'flights yield one view per aircraft');
  const fl0 = flights.evidenceViews[0]!;
  assert.equal(fl0.label, 'UAL1121 · Unknown');
  assert.equal(fl0.lat, 43.9378); assert.equal(fl0.lng, -89.7124);
  assert.equal(fl0.place, 'UAL');
  assert.equal(fl0.status, 'METADATA_ONLY', 'no per-flight source page upstream → metadata only');
  assert.equal(fl0.liveUrl, null); assert.equal(fl0.itemTime ?? null, null);
  assert.equal(flights.evidenceViews[1]!.label, 'ABC123 · commercial', 'label falls back callsign→registration and model→category');
  assert.equal(flights.observations[0]!.confidence, 0.6);
  assert.ok(flights.confidence >= 0 && flights.confidence <= 1);
  assert.match(flights.observations[0]!.summary, /commercial flight positions/i);

  // ============================== satellites ==============================
  assert.deepEqual(
    parseOsirisResearch('Which satellites are overhead in orbit right now?')?.operations,
    ['satellites'], 'satellites: topical query routes to satellites',
  );
  const sats = await run('test', 'satellites', {
    satellites: [
      { name: 'CALSPHERE 1', lat: -47.8626, lng: -62.6041, alt: 1014, mission: 'Unknown', category: 'other', noradId: '00900' },
      { name: 'LES-5', lat: 2.7138, lng: -147.9956, alt: 33560, mission: 'comms', category: 'communications', noradId: '01866' },
    ], total: 2, timestamp: '2026-09-07T00:02:00Z',
  });
  assert.equal(sats.evidenceViews.length, 2, 'satellites yield one view per object');
  const s0 = sats.evidenceViews[0]!;
  assert.equal(s0.label, 'CALSPHERE 1 · Unknown');
  assert.equal(s0.lat, -47.8626); assert.equal(s0.lng, -62.6041);
  assert.equal(s0.place, 'NORAD 00900');
  assert.equal(s0.status, 'METADATA_ONLY'); assert.equal(s0.liveUrl, null);
  assert.equal(sats.evidenceViews[1]!.label, 'LES-5 · comms');
  assert.equal(sats.observations[0]!.confidence, 0.6);
  assert.ok(sats.confidence >= 0 && sats.confidence <= 1);
  assert.match(sats.observations[0]!.summary, /satellite ground-track positions/i);

  // ============================== infrastructure ==============================
  assert.deepEqual(
    parseOsirisResearch('What is the current status of nuclear power plants and the grid?')?.operations,
    ['infrastructure'], 'infrastructure: topical query routes to infrastructure',
  );
  const infra = await run('test', 'infrastructure', {
    infrastructure: [
      { id: 'nuc-ua-zaporizhzhia', name: 'Zaporizhzhia NPP', city: 'Enerhodar', country: 'Ukraine', lat: 47.5113, lng: 34.5861, status: 'Active Conflict Zone', reactors: 6, capacityMW: 5700, owner: 'Energoatom (Russian controlled)' },
      { id: 'nuc-ua-rivne', name: 'Rivne NPP', city: 'Varash', country: 'Ukraine', lat: 51.3278, lng: 25.8917, status: 'Operational', reactors: 4, capacityMW: 2835, owner: 'Energoatom' },
    ], total: 2, timestamp: '2026-09-07T00:03:00Z',
  });
  assert.equal(infra.evidenceViews.length, 2, 'infrastructure yields one view per facility');
  const i0 = infra.evidenceViews[0]!;
  assert.equal(i0.label, 'Zaporizhzhia NPP · 5700MW · 6 reactors');
  assert.equal(i0.lat, 47.5113); assert.equal(i0.lng, 34.5861);
  assert.equal(i0.place, 'Enerhodar, Ukraine');
  assert.equal(i0.status, 'METADATA_ONLY'); assert.equal(i0.liveUrl, null);
  assert.equal(infra.observations[0]!.confidence, 0.55);
  assert.ok(infra.confidence >= 0 && infra.confidence <= 1);
  assert.match(infra.observations[0]!.summary, /infrastructure records/i);
  assert.match(infra.observations[0]!.summary, /Zaporizhzhia NPP \(Active Conflict Zone\)/, 'non-operational status is flagged in the summary');

  // ============================== malware ==============================
  assert.deepEqual(
    parseOsirisResearch('Show me the latest malware and botnet C2 activity today')?.operations,
    ['malware'], 'malware: topical query routes to malware',
  );
  const malware = await run('test', 'malware', {
    threats: [
      { id: 'urlhaus-42.85.187.243', lat: 41.8048, lng: 123.433, ip: '42.85.187.243', port: 40832, malware: 'Mozi', status: 'online', first_seen: '2026-09-07 21:47:24', last_seen: '2026-09-07 21:47:24', country: 'CN', city: 'Shenyang', asn: 4837, as_name: 'CHINA UNICOM', threat_type: 'malware_download', reference: 'https://urlhaus.abuse.ch/url/3913654/' },
      { id: 'x2', lat: -33.5968, lng: 19.0031, ip: '105.184.248.13', port: 58983, malware: 'Mozi', status: 'online', first_seen: '2026-09-07 21:45:25', last_seen: '2026-09-07 21:45:25', country: 'ZA', city: 'Drakenstein', threat_type: 'malware_download' },
    ], total: 2, timestamp: '2026-09-07T21:50:00Z',
  });
  assert.equal(malware.evidenceViews.length, 2, 'malware yields one view per indicator');
  const m0 = malware.evidenceViews[0]!;
  assert.equal(m0.label, 'Mozi · Shenyang');
  assert.equal(m0.lat, 41.8048); assert.equal(m0.lng, 123.433);
  assert.equal(m0.place, 'Shenyang, CN');
  assert.equal(m0.itemTime, iso('2026-09-07 21:47:24'), 'last_seen carried through as itemTime');
  assert.equal(m0.liveUrl, 'https://urlhaus.abuse.ch/url/3913654/', 'urlhaus https reference becomes the live source');
  assert.equal(m0.status, 'LIVE_LINK');
  assert.equal(malware.evidenceViews[1]!.status, 'METADATA_ONLY', 'indicator without a reference degrades to metadata');
  assert.equal(malware.evidenceViews[1]!.liveUrl, null);
  assert.equal(malware.observations[0]!.confidence, 0.5);
  assert.ok(malware.confidence >= 0 && malware.confidence <= 1);
  assert.match(malware.observations[0]!.summary, /threat-intel indicators/i);

  // ============================== cyber-attacks ==============================
  assert.deepEqual(
    parseOsirisResearch('What are the live cyber attacks and DDoS intrusions happening now?')?.operations,
    ['cyber-attacks'], 'cyber-attacks: topical query routes to cyber-attacks',
  );
  const cyber = await run('test', 'cyber-attacks', {
    attacks: [
      { id: 'ca-0', src_lng: 36.921, src_lat: 56.451, dst_lng: -99.325, dst_lat: 36.814, malware: 'Emotet', target_ip: '162.243.103.246', target_country: 'US', port: 443, severity: 9, action: 'CREDENTIAL HARVEST', status: 'offline' },
      { id: 'ca-1', src_lng: 22.657, src_lat: 56.932, dst_lng: -98.977, dst_lat: 37.729, malware: 'Emotet', target_ip: '162.243.103.246', target_country: 'US', port: 443, severity: 9, action: 'EXFILTRATION', status: 'offline' },
    ], total: 2, timestamp: '2026-09-07T00:05:00Z',
  });
  assert.equal(cyber.evidenceViews.length, 2, 'cyber-attacks yield one view per event');
  const cy0 = cyber.evidenceViews[0]!;
  assert.equal(cy0.label, 'Emotet → US · 9');
  assert.equal(cy0.lat, 36.814, 'anchor is the TARGET dst_lat, not the source');
  assert.equal(cy0.lng, -99.325, 'anchor is the TARGET dst_lng, not the source');
  assert.equal(cy0.place, 'US');
  assert.equal(cy0.status, 'METADATA_ONLY'); assert.equal(cy0.liveUrl, null);
  assert.equal(cyber.observations[0]!.confidence, 0.5);
  assert.ok(cyber.confidence >= 0 && cyber.confidence <= 1);
  assert.match(cyber.observations[0]!.summary, /attack-map events/i);

  // ---- fail-closed: empty upstream falls through to the single metadata-only square (as the 7 ops do) ----
  const emptyFires = await run('empty', 'fires', { fires: [], total: 0, timestamp: '2026-09-07T00:00:00Z' });
  assert.equal(emptyFires.evidenceViews.length, 1, 'empty upstream keeps the single metadata square');
  assert.equal(emptyFires.evidenceViews[0]!.id, 'osiris-fires');
  assert.equal(emptyFires.evidenceViews[0]!.status, 'METADATA_ONLY');
  assert.equal(emptyFires.evidenceViews[0]!.lat, null);

  // Every new op produced multiple geo-anchored views with a valid confidence + summary this run.
  for (const [op, res] of [['fires', fires], ['flights', flights], ['satellites', sats], ['infrastructure', infra], ['malware', malware], ['cyber-attacks', cyber]] as const) {
    assert.ok(res.evidenceViews.length >= 2, `${op} produced multiple evidence views`);
    assert.ok(res.evidenceViews.filter((v) => v.lat !== null && v.lng !== null).length >= 2, `${op} carried multiple geo-anchored views`);
    assert.ok(res.observations.length === 1, `${op} produced one observation`);
    const c = res.observations[0]!.confidence;
    assert.ok(typeof c === 'number' && c >= 0 && c <= 1, `${op} confidence in [0,1]`);
    assert.ok(res.observations[0]!.summary.length > 0, `${op} has a non-empty summary`);
  }

  console.log('OSIRIS extended ops: fires, flights, satellites, infrastructure, malware and cyber-attacks each route from a topical query, surface multiple geo-anchored per-item evidenceViews (honest claim limits, metadata/live-link status, target-anchored cyber arcs, carried-through timestamps) and report a valid confidence + summary; empty upstream falls back to the single metadata square. all passed.');
}
void main();
