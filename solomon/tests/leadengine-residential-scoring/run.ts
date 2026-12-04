#!/usr/bin/env tsx
// SOLOMON_APPS "extract native, retire Python" — leadengine RESIDENTIAL motion (motivated-seller scoring from
// the Maricopa Assessor + an operator distress list), native in Solomon's spine. Ports
// apps/leadengine/backend/app/scoring/residential_model.py + pipeline/seed_residential.py + signals_csv.py.
//
// Proves, hermetically (canned ArcGIS rows, injected transport, zero network):
//   1. PARITY — every fixture parcel produces the SAME record (tags, signals, flags, provenance, every
//      sub-score, MoneyScore, tier) as the ORIGINAL Python (fixtures/golden.json, made by make-golden.py).
//   2. The Python's own test assertions (test_seed_residential.py, test_residential_owner_mailing_and_equity.py,
//      test_seed_pagination.py) re-asserted against the TS port.
//   3. Honesty invariants: no fabricated phone, no inferred equity, Unknown stays Unknown, unmatched distress
//      rows never become leads, verified-equity / verified-phone are the ONLY paths up.
//   4. Security: an adversarial area cannot inject into the ArcGIS WHERE clause; a formula in an owner name is
//      neutralized in the export.
//   5. Integration: a real-estate run through runPipeline takes the residential motion end to end.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

async function main(): Promise<void> {
  const seed = await import('../../server/src/apps/leadengine/residential-seed.js') as any;
  const res = await import('../../server/src/apps/leadengine/residential-scoring.js') as any;
  const { stack, pyRound } = await import('../../server/src/apps/leadengine/scoring.js') as any;
  const { LeadRecord } = await import('../../server/src/apps/leadengine/lead-record.js') as any;
  const { runPipeline } = await import('../../server/src/apps/leadengine/pipeline.js') as any;
  const { rowValues, COLUMNS, exportLeadsCsv } = await import('../../server/src/apps/leadengine/export.js') as any;

  const fixture = JSON.parse(readFileSync(join(HERE, 'fixtures', 'maricopa-parcels.json'), 'utf8'));
  const golden = JSON.parse(readFileSync(join(HERE, 'fixtures', 'golden.json'), 'utf8'));
  const YEAR = fixture.currentYear as number;
  let checks = 0;
  const ok = (cond: unknown, msg: string): void => { assert.ok(cond, msg); checks++; };
  const eq = (a: unknown, b: unknown, msg: string): void => { assert.deepEqual(a, b, msg); checks++; };

  // Canned ArcGIS transport — mirrors the Python tests' monkeypatched `_query` (page 0 only).
  const urls: string[] = [];
  const cannedFetch = (feats: unknown[]) => async (req: { url: string }) => {
    urls.push(req.url);
    const offset = Number(new URL(req.url).searchParams.get('resultOffset'));
    return { ok: true, status: 200, json: { features: offset === 0 ? feats : [] } };
  };
  const seedFixture = async () => seed.seedResidentialUniverse({ area: 'Scottsdale, AZ', limit: 50, fetchJson: cannedFetch(fixture.features), currentYear: YEAR });

  // ── 1. PARITY against the original Python ─────────────────────────────────────────────────────────────
  const seeded = await seedFixture();
  const notes: string[] = [...seeded.notes];
  const matched = seed.joinDistressCsv(seeded.records, fixture.distressCsv, notes);
  for (const r of seeded.records) res.scoreResidential(r);
  eq(matched, golden.distressMatched, 'distress join matched the same number of parcels as the Python');
  eq(notes, golden.notes, 'coverage notes are identical to the Python');
  eq(seeded.records.length, golden.records.length, 'same residential dwelling filter (vacant lot + blank-address row dropped)');
  for (let i = 0; i < golden.records.length; i++) {
    const g = golden.records[i];
    const r = seeded.records[i];
    const view = {
      address: r.address, ownerName: r.ownerName, city: r.city, lat: r.lat, lon: r.lon, phone: r.phone,
      phoneLineType: r.phoneLineType, osmTags: r.osmTags, signals: r.signals, flags: r.flags,
      provenanceFields: r.provenance.map((p: any) => p.field), provenanceSources: r.provenance.map((p: any) => p.source),
      fit: r.fit, trigger: r.trigger, reachability: r.reachability, reachabilityStatus: r.reachabilityStatus,
      abilityToPay: r.abilityToPay, abilityEstimate: r.abilityEstimate, friction: r.friction,
      timingDecay: r.timingDecay, moneyScore: r.moneyScore, tier: r.tier,
    };
    eq(view, g, `record ${i} (${g.address}) is field-for-field identical to the Python`);
  }
  for (const [area, where] of Object.entries(golden.where)) eq(seed.whereForArea(area), where, `WHERE clause for ${JSON.stringify(area)} matches the Python`);

  // Python round() semantics (exact decimal expansion, ties-to-even) — the divergence this proof caught.
  for (const [x, n, want] of [[1 - 0.45 * 0.55, 3, 0.752], [0.0625, 3, 0.062], [0.0635, 3, 0.064], [2.675, 2, 2.67], [0.125, 2, 0.12], [0.375, 2, 0.38], [8.95, 1, 8.9], [11.45, 1, 11.4], [0.9995, 3, 1.0]] as Array<[number, number, number]>) {
    eq(pyRound(x, n), want, `pyRound(${x}, ${n}) === Python round → ${want}`);
  }

  // ── 2. The Python's own tests, re-asserted ───────────────────────────────────────────────────────────
  const py = (await seed.seedResidentialUniverse({ area: 'Scottsdale, AZ', limit: 50, fetchJson: cannedFetch(fixture.features.slice(0, 3)), currentYear: YEAR })).records;
  eq(py.length, 2, 'test_residential_filter_drops_vacant_land: the vacant lot is dropped');
  const absentee = py.find((r: any) => r.ownerName.startsWith('RICHARD'));
  const local = py.find((r: any) => r.ownerName === 'JANE DOE');
  ok(absentee.osmTags['res:out_of_state'] === 'yes' && absentee.osmTags['res:absentee'] === 'yes' && absentee.osmTags['res:trust_owned'] === 'yes', 'test_absentee_and_equity_detected: out-of-state + trust flags');
  ok(absentee.osmTags['res:fcv'] === '553200' && absentee.osmTags['res:sale_price'] === '180000', 'string-number parsing ("     553,200" → 553200)');
  ok(!('res:high_equity' in absentee.osmTags) && !('res:equity_ratio' in absentee.osmTags), 'equity is NEVER inferred from sale-vs-assessed');
  ok(absentee.signals.some((s: string) => s.includes('Out-of-state owner')), 'out-of-state signal surfaced');
  ok(local.osmTags['res:absentee'] === 'no' && local.osmTags['res:tenure_years'] === 'Unknown', 'test_number_parsing_and_unknown_equity: owner-occupant; null sale date stays Unknown');
  ok(py.every((r: any) => r.phone === '' && r.phoneLineType === 'Unknown'), 'test_never_fabricates_phone');
  const fields = new Set(py[0].provenance.map((p: any) => p.field));
  ok(fields.has('owner_name') && fields.has('address') && py[0].provenance.every((p: any) => p.source === 'Maricopa County Assessor'), 'test_provenance_stamped');
  for (const r of py) res.scoreResidential(r);
  ok(absentee.reachabilityStatus === 'mailing_address' && absentee.reachability === 0.5, 'test_scoring_and_reachability: mailing address = 0.5 direct-mail channel');
  ok(absentee.moneyScore > local.moneyScore && absentee.moneyScore > 0, 'the out-of-state trust parcel outscores the plain owner-occupant');
  const joinNotes: string[] = [];
  eq(seed.joinDistressCsv(py, 'signal,apn,source\npre_foreclosure,173-25-841B,recorder\n', joinNotes), 1, 'test_distress_join_boosts_score: one match');
  res.scoreResidential(local);
  ok(local.osmTags['res:distress_pre_foreclosure'] === 'yes' && local.trigger >= 0.9, 'pre-foreclosure dominates the trigger');
  ok(local.signals.some((s: string) => s.includes('Pre Foreclosure')), 'distress signal label title-cased like the Python');

  // test_residential_owner_mailing_and_equity.py
  const attrs = { ...fixture.features[3].attributes, APN_DASH: '173-25-840A', PHYSICAL_ADDRESS: '7000 E MAIN ST SCOTTSDALE 85251' };
  const rec = seed.recordFromAssessorAttrs(attrs, "https://assessor.example/query?where=PHYSICAL_CITY='SCOTTSDALE'", YEAR);
  const mailFull = rec.osmTags['res:mail_full'];
  ok(['100 FARM RD', 'AMES', 'IA', '50010'].every((p) => mailFull.includes(p)) && mailFull !== rec.address && !mailFull.includes('SCOTTSDALE'), 'complete owner mailing captured, distinct from the property');
  const row = rowValues(1, rec);
  const addressCol = row[COLUMNS.findIndex((c: any) => c[0] === 'Address')];
  const signalsCol = String(row[COLUMNS.findIndex((c: any) => c[0] === 'StackedSignals')]);
  ok(addressCol === rec.address && signalsCol.includes('AMES') && signalsCol.includes('50010'), 'the complete owner mailing reaches the export (StackedSignals), Address stays the property');
  res.scoreResidential(rec);
  ok(rec.abilityToPay === 0.4 && /unknown/i.test(rec.abilityEstimate), 'ability_to_pay NOT inflated by inferred equity');
  eq(rec.trigger, pyRound(stack([res.RESIDENTIAL_WEIGHTS.absentee_out_of_state]), 3), 'trigger = only the out-of-state absentee weight');

  // test_seed_pagination.py — page by RAW features, not post-filter dwellings.
  const calls: Array<[number, number]> = [];
  const arcgis = (totalRaw: number) => async (req: { url: string }) => {
    const u = new URL(req.url);
    const limit = Number(u.searchParams.get('resultRecordCount'));
    const offset = Number(u.searchParams.get('resultOffset'));
    calls.push([limit, offset]);
    const n = Math.min(limit, Math.max(0, totalRaw - offset));
    const features = Array.from({ length: n }, (_, i) => ({ attributes: { APN_DASH: `100-00-${offset + i}`, OWNER_NAME: `OWNER ${offset + i}`, PHYSICAL_ADDRESS: `${offset + i} E TEST ST SCOTTSDALE 85251`, PHYSICAL_CITY: 'SCOTTSDALE', PHYSICAL_ZIP: '85251', MAIL_STATE: 'AZ', LIVING_SPACE: (offset + i) % 2 === 0 ? '   1,500' : '' } }));
    return { ok: true, status: 200, json: { features } };
  };
  const paged = await seed.seedResidentialUniverse({ area: 'Scottsdale', limit: 40, fetchJson: arcgis(1000) });
  ok(paged.records.length === 40 && calls.length > 1, `does not stop early on half-filtered full pages (${paged.records.length} records over ${calls.length} pages)`);
  ok(paged.notes.some((n: string) => n.startsWith('Coverage cap')), 'coverage cap is reported honestly');
  calls.length = 0;
  const exhausted = await seed.seedResidentialUniverse({ area: 'Scottsdale', limit: 400, fetchJson: arcgis(30) });
  ok(exhausted.records.length === 15 && calls.length === 1, 'a short raw page ends paging (15 dwellings of 30 raw)');

  // ── 3. Honesty invariants on the scorer ──────────────────────────────────────────────────────────────
  const base = () => new LeadRecord({ osmTags: { 'res:mail_address': '1 A ST', 'res:out_of_state': 'yes', 'res:absentee': 'yes', 'res:tenure_years': '20' } });
  const verifiedEquity = base(); verifiedEquity.osmTags['res:equity_verified'] = 'yes';
  res.scoreResidential(verifiedEquity);
  ok(verifiedEquity.abilityToPay === 0.75 && verifiedEquity.trigger === pyRound(stack([0.55, 0.40]), 3), 'ONLY a debt/lien-verified equity tag raises ability (0.75) and adds the 0.40 weight');
  const withPhone = base(); withPhone.phone = '+16025550100'; withPhone.phoneValid = true;
  res.scoreResidential(withPhone);
  ok(withPhone.reachabilityStatus === 'owner_phone' && withPhone.reachability === 0.8, 'a VERIFIED owner phone beats the mailing channel');
  const unverifiedPhone = base(); unverifiedPhone.phone = '+16025550100'; unverifiedPhone.phoneValid = false;
  res.scoreResidential(unverifiedPhone);
  ok(unverifiedPhone.reachabilityStatus === 'mailing_address' && unverifiedPhone.reachability === 0.5, 'an unverified phone never sets reachability');
  const noChannel = new LeadRecord({ osmTags: { 'res:out_of_state': 'yes', 'res:distress_pre_foreclosure': 'yes' } });
  ok(res.scoreResidential(noChannel) === 0 && noChannel.flags.includes('no_reachable_channel'), 'no channel → MoneyScore collapses to 0 (hard gate), flagged');
  const tierA = new LeadRecord({ phone: '+16025550100', phoneValid: true, osmTags: { 'res:distress_pre_foreclosure': 'yes', 'res:distress_tax_delinquency': 'yes', 'res:equity_verified': 'yes', 'res:mail_address': 'x' } });
  res.scoreResidential(tierA);
  ok(tierA.tier === 'A' && tierA.moneyScore === pyRound(0.6 * tierA.trigger * 0.8 * 0.75 * 100, 1), `stacked distress + verified phone + verified equity reaches Tier A (${tierA.moneyScore})`);
  const recent = base(); recent.osmTags['res:tenure_years'] = '1';
  res.scoreResidential(recent);
  ok(recent.friction === 0.5 && recent.flags.includes('recent_purchase'), 'a <2yr tenure is friction');
  const unknownTenure = base(); unknownTenure.osmTags['res:tenure_years'] = 'Unknown';
  res.scoreResidential(unknownTenure);
  ok(unknownTenure.friction === 0, 'Unknown tenure contributes no friction (never guessed)');

  // ── 4. Security ──────────────────────────────────────────────────────────────────────────────────────
  const where = seed.whereForArea("Scottsdale' OR 1=1 --");
  ok(where === "PHYSICAL_CITY = 'SCOTTSDALE OR'" && !where.slice(17, -1).includes("'"), `adversarial area cannot break out of the WHERE literal (${where})`);
  urls.length = 0;
  const injected = await seed.seedResidentialUniverse({ area: "x'; DROP TABLE parcels; --", fetchJson: cannedFetch([]) });
  ok(urls.length === 1 && new URL(urls[0]).searchParams.get('where') === "PHYSICAL_CITY = 'X DROP TABLE PARCELS'" && injected.records.length === 0, 'the injected area reaches ArcGIS only as an inert quoted city');
  const noArea = await seed.seedResidentialUniverse({ area: '1234', fetchJson: async () => { throw new Error('must not be called'); } });
  ok(noArea.records.length === 0 && /Could not turn/.test(noArea.notes[0]), 'an unusable area produces an honest empty seed with NO egress');
  const evil = seed.recordFromAssessorAttrs({ OWNER_NAME: '=HYPERLINK("http://evil.example","x")', PHYSICAL_ADDRESS: '1 A ST', LIVING_SPACE: '900', MAIL_ADDRESS: '1 A ST', MAIL_STATE: 'AZ' }, 'u', YEAR);
  res.scoreResidential(evil);
  ok(exportLeadsCsv([evil]).includes(`'=HYPERLINK`), 'a formula in an owner name is neutralized in the export');
  const failing = await seed.seedResidentialUniverse({ area: 'Scottsdale', fetchJson: async () => ({ ok: false, status: 503 }), sleep: async () => {} });
  ok(failing.records.length === 0 && failing.notes.some((n: string) => /query failed/.test(n)), 'an Assessor outage is reported, never papered over');
  const rejected = await seed.seedResidentialUniverse({ area: 'Scottsdale', fetchJson: async () => ({ ok: true, status: 200, json: { error: { code: 400 } } }) });
  ok(rejected.notes.some((n: string) => /rejected the query/.test(n)), 'an ArcGIS error payload is reported, not parsed as parcels');
  const badCsv: string[] = [];
  ok(seed.joinDistressCsv(py, 'signal,apn\n"unterminated,1', badCsv) === 0 && /could not be read/.test(badCsv[0]), 'an unreadable distress list is skipped honestly');
  const seedSource = readFileSync(join(HERE, '..', '..', 'server', 'src', 'apps', 'leadengine', 'residential-seed.ts'), 'utf8');
  ok(/fetchJson \?\? governedJsonFetch/.test(seedSource) && !/\bfetch\(/.test(seedSource), 'the default Assessor transport is the governed SSRF-safe lane (no raw fetch)');

  // ── 5. Integration: a real-estate run takes the residential motion through runPipeline ─────────────────
  urls.length = 0;
  const run = await runPipeline({ yourBusiness: 'real estate wholesaler', target: 'motivated sellers', area: 'Scottsdale, AZ', runId: 'res1', fetchJson: cannedFetch(fixture.features), distressCsv: fixture.distressCsv, currentYear: YEAR });
  ok(run.industry === 'real-estate' && !run.acquisitionFailed && run.leads.length === golden.records.length, 'real-estate run seeds from the Assessor (not OSM) and returns every parcel');
  ok(urls.every((u) => u.startsWith('https://gis.mcassessor.maricopa.gov/')), 'only the Assessor was queried — no homeowner OSINT / OSM egress');
  const scores = run.leads.map((l: any) => l.moneyScore);
  eq(scores, [...scores].sort((a: number, b: number) => b - a), 'residential leads are ranked by MoneyScore');
  eq([...golden.records.map((g: any) => g.moneyScore)].sort((a: number, b: number) => b - a), scores, 'pipeline scores equal the Python golden scores');
  ok(run.leads.every((l: any) => l.compliance && Object.keys(l.compliance).length > 0), 'every parcel is compliance-stamped before export');
  ok(run.coverageNotes.some((n: string) => /skip-trace/.test(n)) && run.coverageNotes.some((n: string) => /Distress list/.test(n)), 'reach caveats + distress coverage surfaced');
  const empty = await runPipeline({ yourBusiness: 'real estate wholesaler', target: 'motivated sellers', area: 'Scottsdale', runId: 'res2', fetchJson: cannedFetch([]) });
  ok(empty.acquisitionFailed && empty.leads.length === 0 && empty.xlsxPath === null, 'an empty Assessor seed is a TERMINAL acquisition failure, not an empty deliverable');
  const b2b = await runPipeline({ yourBusiness: 'saas agency', target: 'b2b distributors', area: 'Phoenix', runId: 'b1', fetchJson: async (req: any) => (req.url.includes('/search') ? { ok: true, status: 200, json: [] } : { ok: true, status: 200, json: { elements: [] } }) });
  ok(b2b.industry === 'b2b' && b2b.acquisitionFailed && !urls.some((u) => u.includes('nominatim')), 'non-real-estate runs still take the OSM motion');

  console.log(`LEADENGINE RESIDENTIAL SCORING PASS · ${checks} checks · ${golden.records.length}/${golden.records.length} parcels byte-identical to the Python`);
}

main().catch((e) => { console.error(e); process.exit(1); });
