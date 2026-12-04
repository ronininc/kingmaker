#!/usr/bin/env tsx
// SOLOMON_APPS "extract native, retire Python" — leadengine Stage: discovery → enrich, native in Solomon's
// spine. Proves OSM discovery (Nominatim geocode → Overpass) and the native enrichers (email discovery,
// syntax+MX verification, NANP phone validation) run natively, routed through Solomon's governed egress
// lane, preserving leadengine's honesty invariants (unknowns stay Unknown; provenance stamped; synthesized
// pattern emails never count as observed). Hermetic: transports + MX resolver + recon are injected.
import assert from 'node:assert/strict';

async function main(): Promise<void> {
  const disc = await import('../../server/src/apps/leadengine/discovery.js');
  const enr = await import('../../server/src/apps/leadengine/enrichment.js');
  const { LeadRecord, UNKNOWN } = await import('../../server/src/apps/leadengine/lead-record.js') as any;
  const { seedUniverse } = disc as any;
  const { discoverEmails, verifyEmails, enrichPhone, toE164Nanp } = enr as any;

  // ── DISCOVERY ──────────────────────────────────────────────────────────────
  // A fake governed fetcher: Nominatim (/search) → a bbox; Overpass (POST) → OSM elements. Zero network.
  const overpassElements = [
    { type: 'node', id: 1, lat: 33.4, lon: -112.0, tags: { name: 'Acme Coffee', website: 'https://www.acme.example', phone: '+1 602 555 0100', 'addr:housenumber': '100', 'addr:street': 'Main St', 'addr:city': 'Phoenix' } },
    { type: 'node', id: 1, lat: 33.4, lon: -112.0, tags: { name: 'Acme Coffee' } }, // exact dup of node/1 → collapsed
    { type: 'way', id: 2, center: { lat: 33.41, lon: -112.01 }, tags: { name: 'Acme Coffee' } }, // same NAME, distinct id → survives
    { type: 'node', id: 3, tags: { amenity: 'bench' } }, // unnamed → not a usable lead
  ];
  const okFetch = async (req: any) => req.url.includes('/search')
    ? { ok: true, status: 200, json: [{ boundingbox: ['33.3', '33.5', '-112.1', '-111.9'], display_name: 'Phoenix, Arizona' }] }
    : { ok: true, status: 200, json: { elements: overpassElements } };

  const seeded = await seedUniverse({ area: 'Phoenix AZ', seedTarget: 5, fetchJson: okFetch });
  assert.equal(seeded.records.length, 2, 'exact-dup collapsed by OSM id, same-name distinct id survives, unnamed skipped');
  const acme = seeded.records[0];
  assert.equal(acme.businessName, 'Acme Coffee', 'name from OSM');
  assert.equal(acme.domain, 'acme.example', 'domain derived from website (www stripped)');
  assert.equal(acme.address, '100 Main St, Phoenix', 'address assembled from addr:* tags');
  assert.ok(acme.provenance.some((p: any) => p.field === 'website' && /openstreetmap/i.test(p.source)), 'website is provenance-stamped to OSM');
  assert.ok(seeded.notes.some((n: string) => /OSM coverage: seeded 2/.test(n)), 'thin coverage is noted honestly (2 < target 5)');

  // Failure honesty: geocode miss and Overpass outage both degrade to notes, never fabricated leads.
  const noGeo = await seedUniverse({ area: 'Nowhere', fetchJson: async () => ({ ok: true, status: 200, json: [] }) });
  assert.equal(noGeo.records.length, 0, 'un-geocodable area yields no leads');
  assert.ok(noGeo.notes.some((n: string) => /Could not geocode/.test(n)), 'geocode miss is a coverage note');
  const overpassDown = await seedUniverse({ area: 'Phoenix AZ', fetchJson: async (req: any) => req.url.includes('/search') ? { ok: true, status: 200, json: [{ boundingbox: ['1', '2', '3', '4'], display_name: 'x' }] } : { ok: false, status: 429, error: 'rate limited' } });
  assert.ok(overpassDown.records.length === 0 && overpassDown.notes.some((n: string) => /rate-limited\/unavailable/.test(n)), 'Overpass outage → empty + honest note, no fabrication');

  // ── ENRICH: email discovery ──────────────────────────────────────────────────
  // Role-pattern inboxes are synthesized (unverified); an injected recon promotes an OBSERVED address.
  let reconCalls = 0;
  const rec = new LeadRecord({ businessName: 'Acme', domain: 'acme.example' });
  await discoverEmails(rec, {
    isPublicHost: async () => true,
    recon: async () => { reconCalls++; return [{ email: 'jane@acme.example', source: 'theHarvester' }]; },
  });
  assert.equal(reconCalls, 1, 'recon ran because the host passed the SSRF gate');
  assert.ok(rec.patternEmails.includes('info@acme.example') && !rec.patternEmails.includes('jane@acme.example'), 'role inboxes are pattern (unverified); the observed address is not');
  assert.deepEqual(rec.observedEmails(), ['jane@acme.example'], 'only the source-observed address counts as a real channel');
  assert.ok(rec.emails.every((e: string) => e.endsWith('@acme.example')), 'no off-domain address is ever accepted');

  // SSRF gate closed → external recon is skipped, honestly noted; role patterns still added.
  reconCalls = 0;
  const priv = new LeadRecord({ businessName: 'Acme', domain: 'acme.example' });
  await discoverEmails(priv, { isPublicHost: async () => false, recon: async () => { reconCalls++; return []; } });
  assert.equal(reconCalls, 0, 'recon is NOT run against a non-public host (SSRF guard)');
  assert.ok(priv.coverageNotes.some((n: string) => /skipped external recon \(SSRF guard\)/.test(n)), 'the skip is noted');

  // No domain → nothing invented, flagged honestly.
  const noDom = new LeadRecord({ businessName: 'NoWeb' });
  await discoverEmails(noDom);
  assert.ok(noDom.flags.includes('no_domain') && noDom.emails.length === 0, 'no domain → no emails, flagged');

  // ── ENRICH: email verification (syntax + MX) ────────────────────────────────
  const v = new LeadRecord({ businessName: 'Acme', domain: 'acme.example', emails: ['jane@acme.example', 'info@acme.example', 'ghost@nomx.example'], patternEmails: ['info@acme.example'] });
  await verifyEmails(v, {
    resolveMx: async (domain: string) => (domain === 'acme.example' ? ['mx.acme.example'] : []),
    smtpConfirm: async (addr: string) => addr === 'jane@acme.example',
  });
  assert.deepEqual(v.emails.sort(), ['info@acme.example', 'jane@acme.example'], 'MX-passing addresses kept; the no-MX address dropped');
  assert.deepEqual(v.patternEmails, ['info@acme.example'], 'a synthesized address that passes MX stays UNVERIFIED (MX ≠ mailbox)');
  assert.deepEqual(v.verifiedEmails, ['jane@acme.example'], 'only an SMTP-confirmed mailbox is promoted to verified');
  assert.ok(v.flags.includes('email_undeliverable_dropped'), 'the dropped address is flagged');
  assert.ok(v.provenance.some((p: any) => /syntax\+MX/.test(p.source)), 'verification is provenance-stamped');

  // All undeliverable → the lead is flagged unreachable by email.
  const dead = new LeadRecord({ domain: 'nomx.example', emails: ['x@nomx.example'] });
  await verifyEmails(dead, { resolveMx: async () => [] });
  assert.ok(dead.emails.length === 0 && dead.flags.includes('email_unreachable'), 'no deliverable address → email_unreachable');

  // ── ENRICH: phone (NANP) ────────────────────────────────────────────────────
  const p = new LeadRecord({ phone: '+1 (602) 555-0100' });
  enrichPhone(p, { classifyLine: () => 'fixed_line' });
  assert.equal(p.phone, '+16025550100', 'phone canonicalized to E.164');
  assert.ok(p.phoneValid && p.phoneLineType === 'fixed_line', 'valid + line type from the injected classifier');
  assert.ok(p.provenance.some((pr: any) => pr.field === 'phoneLineType'), 'phone enrichment is stamped');

  const pNoClass = new LeadRecord({ phone: '602-555-0142' });
  enrichPhone(pNoClass);
  assert.ok(pNoClass.phoneValid && pNoClass.phoneLineType === UNKNOWN, 'without a classifier the line type honestly stays Unknown');

  const badArea = new LeadRecord({ phone: '111-555-0100' });
  enrichPhone(badArea);
  assert.ok(badArea.flags.includes('phone_invalid') && !badArea.phoneValid, 'a non-NANP area code is invalid, not faked');
  const junk = new LeadRecord({ phone: '12' });
  enrichPhone(junk);
  assert.ok(junk.flags.includes('phone_unparseable'), 'unparseable phone is flagged');
  assert.ok('invalid' in toE164Nanp('5551234') && !('e164' in toE164Nanp('6025550100') === false), 'toE164Nanp: short → invalid, 10-digit NANP → e164');

  // ── HONESTY BASELINE — a fresh record invents nothing.
  const blank = new LeadRecord();
  assert.equal(blank.businessName, UNKNOWN, 'unset identity stays Unknown');
  assert.equal(blank.reachabilityStatus, 'none', 'no reachability claimed by default');

  console.log('LEADENGINE_DISCOVERY_ENRICH PASS · OSM discovery + native enrichers (email discover/verify, NANP phone) run native in Solomon via the governed egress lane; SSRF-gated recon, pattern≠observed, MX≠mailbox, unknowns stay Unknown, provenance stamped');
}

main().catch((error) => { console.error(error); process.exit(1); });
