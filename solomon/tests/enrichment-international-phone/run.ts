#!/usr/bin/env tsx
// Regression: leadengine enrichment must parse E.164 / international phone numbers, not only NANP.
// The route accepts arbitrary geographic areas, so a valid OSM number like +44 20 7946 0958 must be
// treated as a reachable phone channel (phoneValid + osm_phone reachability), NOT dropped as
// phone_unparseable. NANP domestic numbers still work; genuine junk stays unparseable.
//
// Imports the REAL modules (enrichment + scoring + lead-record). Hermetic, no network.
import assert from 'node:assert/strict';

async function main(): Promise<void> {
  const enr = await import('../../server/src/apps/leadengine/enrichment.js');
  const sco = await import('../../server/src/apps/leadengine/scoring.js');
  const { LeadRecord } = await import('../../server/src/apps/leadengine/lead-record.js') as any;
  const { enrichPhone, toE164Nanp } = enr as any;
  const { computeReachability, DEFAULT_PACK } = sco as any;

  // ── toE164Nanp: international E.164 is parsed, not rejected ───────────────────
  const uk = toE164Nanp('+44 20 7946 0958');
  assert.ok('e164' in uk, 'a valid UK E.164 number must parse (not phone_unparseable)');
  assert.equal(uk.e164, '+442079460958', 'UK number canonicalized to E.164 as-is (kept its country code)');

  const de = toE164Nanp('+49 151 12345678'); // German mobile, 13 total digits — unambiguously non-NANP
  assert.ok('e164' in de, 'a second non-NANP E.164 number must parse');
  assert.equal(de.e164, '+4915112345678', 'DE number canonicalized to E.164 as-is');

  // ── NANP domestic still works (both bare-10 and 11-with-1) ───────────────────
  const nanp10 = toE164Nanp('(602) 555-0100');
  assert.ok('e164' in nanp10 && nanp10.e164 === '+16025550100', 'bare 10-digit NANP still parses to +1…');
  const nanp11 = toE164Nanp('1 602 555 0100');
  assert.ok('e164' in nanp11 && nanp11.e164 === '+16025550100', '11-digit leading-1 NANP still parses');
  // NANP structural invalid (area code starts with 1) is still flagged 'invalid', not 'unparseable'.
  const bad = toE164Nanp('102 555 0100');
  assert.ok('invalid' in bad && bad.invalid === 'invalid', 'structurally invalid NANP stays invalid');

  // ── Genuine junk is still unparseable ────────────────────────────────────────
  const junk = toE164Nanp('call us maybe');
  assert.ok('invalid' in junk && junk.invalid === 'unparseable', 'junk string is unparseable');
  const tooShort = toE164Nanp('+123'); // has +, but too few digits for E.164
  assert.ok('invalid' in tooShort && tooShort.invalid === 'unparseable', 'a too-short +number is unparseable');

  // ── enrichPhone marks a valid international number as a valid phone ───────────
  const intl = new LeadRecord({ businessName: 'London Cafe', phone: '+44 20 7946 0958' });
  enrichPhone(intl);
  assert.equal(intl.phoneValid, true, 'international phone is valid after enrichment');
  assert.equal(intl.phone, '+442079460958', 'phone canonicalized to E.164');
  assert.ok(!intl.flags.includes('phone_unparseable'), 'international phone is NOT flagged unparseable');

  // ── computeReachability counts the international phone as a reachable channel ──
  const val = computeReachability(intl, DEFAULT_PACK);
  assert.equal(intl.reachabilityStatus, 'osm_phone', 'reachable via osm_phone (was being dropped before the fix)');
  assert.equal(val, 0.8, 'international phone yields the osm_phone reachability weight');

  // A lead whose only channel is a *junk* phone stays unreachable (no fabrication).
  const junkLead = new LeadRecord({ businessName: 'No Reach', phone: 'call us maybe' });
  enrichPhone(junkLead);
  assert.ok(junkLead.flags.includes('phone_unparseable'), 'junk phone still flagged unparseable');
  const junkVal = computeReachability(junkLead, DEFAULT_PACK);
  assert.equal(junkLead.reachabilityStatus, 'none', 'junk-only lead is unreachable');
  assert.equal(junkVal, 0.0, 'junk-only lead scores zero reachability');

  console.log('enrichment-international-phone: OK');
}

main().catch((e) => { console.error(e); process.exit(1); });
