#!/usr/bin/env tsx
// SOLOMON_APPS "extract native, retire Python" — leadengine PIPELINE orchestrator, native in Solomon's
// spine. Proves the whole flow runs end to end as one governed native pipeline: FCRA block → resolve pack →
// seed (OSM) → cheap-score → top-N → enrich → money-score → compliance stamp → rank → export. Hermetic:
// discovery transport + all enrichment seams are injected, so it touches no network.
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main(): Promise<void> {
  const { runPipeline } = await import('../../server/src/apps/leadengine/pipeline.js') as any;

  // Canned OSM: Nominatim (/search) → bbox; Overpass → four businesses with varying reachable channels.
  const elements = [
    { type: 'node', id: 1, lat: 33.4, lon: -112.0, tags: { name: 'Acme Coffee', amenity: 'cafe', website: 'https://acme.example', phone: '+1 602 555 0100' } },
    { type: 'node', id: 2, lat: 33.4, lon: -112.0, tags: { name: 'Bean Bar', amenity: 'cafe', phone: '+1 602 555 0111' } }, // no website → strong trigger, phone channel
    { type: 'way', id: 3, center: { lat: 33.41, lon: -112.0 }, tags: { name: 'Roast Co', shop: 'coffee', website: 'https://roast.example' } }, // website only
    { type: 'node', id: 4, lat: 33.4, lon: -112.0, tags: { name: 'Ghost Kiosk', amenity: 'cafe' } }, // no channel at all → MoneyScore 0
  ];
  const fetchJson = async (req: any) => req.url.includes('/search')
    ? { ok: true, status: 200, json: [{ boundingbox: ['33.3', '33.5', '-112.1', '-111.9'], display_name: 'Phoenix, Arizona' }] }
    : { ok: true, status: 200, json: { elements } };
  const enrich = {
    isPublicHost: async () => true,
    resolveMx: async (domain: string) => (['acme.example', 'roast.example'].includes(domain) ? ['mx.' + domain] : []),
    recon: async (domain: string) => (domain === 'acme.example' ? [{ email: 'jane@acme.example', source: 'theHarvester' }] : []),
    classifyLine: (e164: string) => (e164 === '+16025550100' ? 'mobile' : 'fixed_line'),
  };

  // 1. FULL RUN (happy path) with export to disk.
  const dir = mkdtempSync(join(tmpdir(), 'leadengine-pipeline-'));
  try {
    const stages: string[] = [];
    const r = await runPipeline({
      yourBusiness: 'a coffee roaster', target: 'independent cafes that need websites', area: 'Phoenix AZ',
      runId: 'run777', outDir: dir, fetchJson, enrich, progress: (s: string) => stages.push(s),
    });
    assert.equal(r.blocked, false, 'a marketing use is not blocked');
    assert.equal(r.industry, 'food-beverage', 'industry inferred from the free text (coffee/cafe)');
    assert.equal(r.leads.length, 4, 'all seeded candidates flow through to the ranked result');

    // Ranked by MoneyScore desc; the no-channel lead collapses to 0 (the hard gate) and sinks to the tail.
    const scores = r.leads.map((l: any) => l.moneyScore);
    assert.deepEqual(scores, [...scores].sort((a, b) => b - a), 'final leads are ranked by MoneyScore desc');
    assert.equal(r.leads[0].moneyScore, Math.max(...scores), 'the highest MoneyScore leads');
    const ghost = r.leads.find((l: any) => l.businessName === 'Ghost Kiosk');
    assert.ok(ghost.moneyScore === 0 && ghost.reachabilityStatus === 'none', 'the unreachable lead scored 0, honestly');
    assert.equal(scores[scores.length - 1], 0, 'a 0-score lead sinks to the tail of the ranking');

    // Enrichment actually ran on the reachable leads.
    const acme = r.leads.find((l: any) => l.businessName === 'Acme Coffee');
    assert.ok(acme.observedEmails().includes('jane@acme.example'), 'Acme got an observed email via recon');
    assert.equal(acme.phone, '+16025550100', 'Acme phone canonicalized to E.164');
    assert.equal(acme.phoneLineType, 'mobile', 'line type from the injected classifier');

    // Every lead is money-scored AND compliance-stamped.
    assert.ok(r.leads.every((l: any) => l.compliance && (l.compliance as any).marketingUseOnly === true), 'every lead carries a compliance stamp');
    assert.ok(acme.compliance.flags.includes('mobile_line'), 'Acme (mobile) carries the TCPA mobile flag');

    // Export produced both artifacts, named by run id.
    assert.ok(existsSync(r.xlsxPath) && r.xlsxPath.endsWith('leads-run777.xlsx'), 'xlsx written');
    assert.ok(existsSync(r.csvPath) && r.csvPath.endsWith('leads-run777.csv'), 'csv written');

    // Progress covers the whole flow.
    for (const s of ['seeding', 'seeded', 'scored', 'enriching', 'compliance', 'done']) assert.ok(stages.includes(s), `stage ${s} emitted`);
  } finally { rmSync(dir, { recursive: true, force: true }); }

  // 2. FCRA HARD BLOCK — refused before any work, no leads, no export.
  const blocked = await runPipeline({ yourBusiness: 'my agency', target: 'tenant screening and background checks', area: 'Phoenix AZ', runId: 'b1', fetchJson, enrich });
  assert.ok(blocked.blocked && /FCRA hard block/.test(blocked.blockReason), 'an FCRA use is hard-blocked');
  assert.ok(blocked.leads.length === 0 && blocked.xlsxPath === null, 'a blocked run produces nothing');

  // 3. NO CANDIDATES — geocode ok but Overpass empty → TERMINAL acquisition failure (a paid run must
  // NOT be delivered as a done-but-empty export; the /api/apps route returns 502, not a zero-lead 200).
  const emptyDir = mkdtempSync(join(tmpdir(), 'leadengine-empty-'));
  try {
    const none = await runPipeline({
      yourBusiness: 'x', target: 'y', area: 'Nowhere', runId: 'e1', outDir: emptyDir,
      fetchJson: async (req: any) => req.url.includes('/search') ? { ok: true, status: 200, json: [{ boundingbox: ['1', '2', '3', '4'], display_name: 'z' }] } : { ok: true, status: 200, json: { elements: [] } },
    });
    assert.ok(none.leads.length === 0 && !none.blocked, 'no candidates → no leads, not FCRA-blocked');
    assert.equal(none.acquisitionFailed, true, 'an empty acquisition is a terminal failure, not a fulfilled run');
    assert.ok(none.acquisitionFailureReason.length > 0, 'the terminal failure carries a coverage reason');
    assert.equal(none.xlsxPath, null, 'no empty workbook is exported for an empty acquisition');
    assert.equal(none.csvPath, null, 'no empty CSV is exported for an empty acquisition');
  } finally { rmSync(emptyDir, { recursive: true, force: true }); }

  // 4. INDUSTRY INFERENCE + limitations surfaced honestly.
  const rei = await runPipeline({ yourBusiness: 'real estate wholesaler', target: 'motivated sellers', area: 'Phoenix AZ', fetchJson, enrich, runId: 'r1' });
  assert.equal(rei.industry, 'real-estate', 'real-estate inferred');
  assert.ok(rei.coverageNotes.some((n: string) => /skip-trace consumer/.test(n)), 'real-estate reachability caveats surfaced (never faked around)');

  // 5. enrichTopN / finalLeadCount bound the work + the output.
  const bounded = await runPipeline({ yourBusiness: 'a coffee roaster', target: 'cafes', area: 'Phoenix AZ', runId: 't1', fetchJson, enrich, enrichTopN: 2, finalLeadCount: 1 });
  assert.equal(bounded.leads.length, 1, 'finalLeadCount caps the returned leads');

  console.log('LEADENGINE_PIPELINE PASS · full native pipeline: FCRA block → pack → OSM seed → cheap-score → top-N → enrich → money-score → compliance → rank → export; governed egress + injectable seams, honest coverage, unreachable collapses to 0');
}

main().catch((error) => { console.error(error); process.exit(1); });
