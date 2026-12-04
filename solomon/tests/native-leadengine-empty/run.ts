#!/usr/bin/env tsx
// SECURITY (native-leadengine:empty-acquisition) — an empty acquisition must be a TERMINAL failure, not a
// produced (empty) lead set. When the OSM seed universe (Nominatim/Overpass) yields zero candidates — an
// outage or a genuine coverage gap — runPipeline must return acquisitionFailed:true with a reason and NOT
// claim/export a deliverable. Otherwise /api/apps/leadengine/run hands a paying customer a zero-lead CSV
// with HTTP 200. This flag is DISTINCT from `blocked` (an FCRA compliance refusal). Hermetic: the JSON
// discovery transport is stubbed, so it touches no network.
import assert from 'node:assert/strict';

async function main(): Promise<void> {
  const { runPipeline } = await import('../../server/src/apps/leadengine/pipeline.js') as any;

  // A named business so a NORMAL seed yields at least one candidate.
  const okElements = [
    { type: 'node', id: 1, lat: 33.4, lon: -112.0, tags: { name: 'Acme Coffee', amenity: 'cafe', phone: '+1 602 555 0100' } },
  ];

  // 1. EMPTY ACQUISITION — geocode ok, Overpass returns zero elements → terminal acquisition failure.
  const stages: string[] = [];
  const empty = await runPipeline({
    yourBusiness: 'a coffee roaster', target: 'independent cafes', area: 'Nowhere', runId: 'empty1',
    fetchJson: async (req: any) => req.url.includes('/search')
      ? { ok: true, status: 200, json: [{ boundingbox: ['1', '2', '3', '4'], display_name: 'Nowhere' }] }
      : { ok: true, status: 200, json: { elements: [] } },
    progress: (s: string) => stages.push(s),
  });
  assert.equal(empty.acquisitionFailed, true, 'zero candidates → acquisitionFailed:true');
  assert.ok(typeof empty.acquisitionFailureReason === 'string' && empty.acquisitionFailureReason.length > 0, 'a clear coverage reason is set');
  assert.equal(empty.leads.length, 0, 'no leads on an empty acquisition');
  assert.equal(empty.xlsxPath, null, 'NO xlsx exported — nothing was produced');
  assert.equal(empty.csvPath, null, 'NO csv exported — nothing was produced');
  assert.equal(empty.blocked, false, 'acquisition failure is NOT overloaded onto the FCRA blocked flag');
  assert.ok(!stages.includes('done'), 'an empty acquisition does not report completion');

  // 1b. GEOCODE OUTAGE — Nominatim itself fails (zero candidates, different root cause) → same terminal signal.
  const outage = await runPipeline({
    yourBusiness: 'a coffee roaster', target: 'cafes', area: 'Nowhere', runId: 'outage1',
    fetchJson: async () => ({ ok: false, status: 503, error: 'upstream unavailable' }),
  });
  assert.equal(outage.acquisitionFailed, true, 'a Nominatim/Overpass outage is a terminal acquisition failure');
  assert.equal(outage.leads.length, 0, 'no leads on an outage');
  assert.equal(outage.xlsxPath, null, 'no export on an outage');

  // 2. NORMAL SEED — at least one candidate → the flag is NOT set (success path unchanged).
  const ok = await runPipeline({
    yourBusiness: 'a coffee roaster', target: 'independent cafes', area: 'Phoenix AZ', runId: 'ok1',
    fetchJson: async (req: any) => req.url.includes('/search')
      ? { ok: true, status: 200, json: [{ boundingbox: ['33.3', '33.5', '-112.1', '-111.9'], display_name: 'Phoenix, Arizona' }] }
      : { ok: true, status: 200, json: { elements: okElements } },
    enrich: { isPublicHost: async () => true, classifyLine: () => 'mobile' },
  });
  assert.equal(ok.acquisitionFailed, false, 'a normal seed does not set acquisitionFailed');
  assert.equal(ok.acquisitionFailureReason, '', 'no failure reason on a successful acquisition');
  assert.ok(ok.leads.length >= 1, 'a normal seed produces leads');

  // 3. FCRA BLOCK stays distinct — a compliance refusal is NOT an acquisition failure.
  const blocked = await runPipeline({
    yourBusiness: 'my agency', target: 'tenant screening and background checks', area: 'Phoenix AZ', runId: 'b1',
    fetchJson: async () => ({ ok: true, status: 200, json: [] }),
  });
  assert.equal(blocked.blocked, true, 'an FCRA use is blocked');
  assert.equal(blocked.acquisitionFailed, false, 'an FCRA block is NOT overloaded as an acquisition failure');

  console.log('NATIVE_LEADENGINE_EMPTY PASS · empty acquisition (empty Overpass / geocode outage) is a terminal failure (acquisitionFailed:true, no export, not blocked); a normal seed and an FCRA block leave the flag clear');
}

main().catch((error) => { console.error(error); process.exit(1); });
