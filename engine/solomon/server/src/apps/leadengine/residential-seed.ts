// NATIVE EXTRACTION — leadengine Stage 1 (residential): seed residential parcels + owners from the Maricopa
// County Assessor, and join an operator-exported distress list. Ports
// apps/leadengine/backend/app/pipeline/seed_residential.py + pipeline/signals_csv.py.
//
// GOVERNANCE WIN: the Python used raw `requests`. Here the Assessor query rides the same governed, SSRF-safe,
// Online-Mode-gated JSON lane as the OSM seed (discovery.ts governedJsonFetch → fetchPublicJson). The fetcher
// is injectable, so the proof is hermetic (canned ArcGIS rows, zero network).
//
// Honesty invariants (verbatim in intent):
//   • All Assessor fields arrive as STRINGS ("     553,200"); numbers are parsed client-side.
//   • Unknown stays "Unknown" — a null sale date never becomes a fabricated tenure/equity number.
//   • The reachable channel is the owner MAILING ADDRESS (direct mail). A phone is NEVER invented.
//   • Equity is NOT inferred from sale-vs-assessed (no mortgage/lien data in this feed); FCV + sale price are
//     kept as DATA only. No res:high_equity / res:equity_ratio key is ever emitted.
//   • A distress row that matches no seeded parcel is COUNTED and reported, never fabricated into a lead.
import { UNKNOWN, LeadRecord } from './lead-record.js';
import { governedJsonFetch, type JsonFetcher } from './discovery.js';

export const MARICOPA_ASSESSOR_QUERY_URL =
  'https://gis.mcassessor.maricopa.gov/arcgis/rest/services/MaricopaDynamicQueryService/MapServer/3/query';
export const ASSESSOR_SOURCE = 'Maricopa County Assessor';

const OUT_FIELDS = [
  'APN_DASH', 'OWNER_NAME', 'INCAREOF',
  'MAIL_ADDRESS', 'MAIL_CITY', 'MAIL_STATE', 'MAIL_ZIP',
  'PHYSICAL_ADDRESS', 'PHYSICAL_CITY', 'PHYSICAL_ZIP',
  'SALE_DATE', 'SALE_PRICE', 'FCV_CUR', 'LPV_CUR',
  'CONST_YEAR', 'LIVING_SPACE', 'LAND_SIZE', 'LONGITUDE', 'LATITUDE', 'PUC',
].join(',');

export type AssessorAttrs = Record<string, string | number | null | undefined>;

/** Parse an Assessor numeric string ('     553,200') -> number, or null if blank/non-numeric. */
export function parseAssessorNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).replace(/,/g, '').trim();
  if (!s || !/\d/.test(s)) return null;
  // Python float() semantics: the WHOLE string must be numeric.
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Pull a 4-digit year (19xx/20xx) out of a SALE_DATE string in any common format; null if absent. */
export function saleYear(raw: unknown): number | null {
  if (!raw) return null;
  const m = /(19|20)\d{2}/.exec(String(raw));
  return m ? Number(m[0]) : null;
}

function cleanStr(raw: unknown): string {
  const s = raw === null || raw === undefined ? '' : String(raw).trim();
  return s.replace(/\s+/g, ' ');
}

/** Collapse an address to comparable alnum-only uppercase (owner-occupant detection). */
function normAddr(s: string): string {
  return (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Strip the trailing 'CITY ZIP' off PHYSICAL_ADDRESS, leaving the street line only. */
export function streetOnly(physical: string, city: string, zip: string): string {
  let s = physical || '';
  if (zip) s = s.replace(new RegExp(`\\s*${escapeRegExp(zip)}\\s*$`), '');
  if (city) s = s.replace(new RegExp(`\\s*${escapeRegExp(city)}\\s*$`, 'i'), '');
  return s.trim();
}

/** Build a SAFE Assessor WHERE clause from the free-text area (a ZIP or a city). '1=0' = unusable. */
export function whereForArea(area: string): string {
  const token = (area || '').split(',')[0].trim();
  if (/^\d{5}$/.test(token)) return `PHYSICAL_ZIP = '${token}'`;
  // City: uppercase, letters/spaces only — defuses quotes/injection into the ArcGIS where clause.
  const city = token.toUpperCase().replace(/[^A-Z ]/g, '').trim();
  if (!city) return '1=0'; // honest empty, never a fabricated universe
  return `PHYSICAL_CITY = '${city}'`;
}

function titleCase(s: string): string {
  return s.split(' ').map((w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w)).join(' ');
}

/**
 * Build one LeadRecord from an Assessor parcel row; null for non-residential rows (no dwelling / no address).
 * `currentYear` is injectable for deterministic tenure in proofs.
 */
export function recordFromAssessorAttrs(attrs: AssessorAttrs, sourceUrl: string, currentYear = new Date().getFullYear()): LeadRecord | null {
  const living = parseAssessorNumber(attrs.LIVING_SPACE);
  if (!living || living <= 0) return null; // no dwelling -> vacant land / non-SFR, not a residential lead
  const physical = cleanStr(attrs.PHYSICAL_ADDRESS);
  if (!physical) return null;

  const rec = new LeadRecord();
  rec.businessName = physical; // the property IS the lead
  rec.ownerName = cleanStr(attrs.OWNER_NAME) || UNKNOWN;
  rec.address = physical;
  rec.city = cleanStr(attrs.PHYSICAL_CITY);
  rec.lat = parseAssessorNumber(attrs.LATITUDE);
  rec.lon = parseAssessorNumber(attrs.LONGITUDE);
  rec.phone = ''; // NEVER faked — homeowner phone is not in this source
  rec.phoneLineType = UNKNOWN;

  const apn = cleanStr(attrs.APN_DASH);
  const mailAddr = cleanStr(attrs.MAIL_ADDRESS);
  const mailCity = cleanStr(attrs.MAIL_CITY);
  const mailState = cleanStr(attrs.MAIL_STATE).toUpperCase();
  const mailZip = cleanStr(attrs.MAIL_ZIP);
  const careOf = cleanStr(attrs.INCAREOF);
  const year = saleYear(attrs.SALE_DATE);
  const salePrice = parseAssessorNumber(attrs.SALE_PRICE);
  const fcv = parseAssessorNumber(attrs.FCV_CUR);

  // COMPLETE owner-mailing (street + city + state + zip) — the actual direct-mail channel. Append only the
  // components the street block does not already contain, so a full-block MAIL_ADDRESS is not duplicated.
  const mailStateZip = [mailState, mailZip].filter(Boolean).join(' ');
  const mailParts = [mailAddr];
  for (const part of [mailCity, mailStateZip]) {
    if (part && !normAddr(mailParts.join(' ')).includes(normAddr(part))) mailParts.push(part);
  }
  const mailFull = mailParts.filter(Boolean).join(', ');

  // Absentee: out-of-state mailing is the strongest free signal. Local absentee = the property street is NOT
  // the prefix of the mailing block (the Assessor's MAIL_ADDRESS is a full block; containment detects owner-occupants).
  const outOfState = Boolean(mailState && mailState !== 'AZ');
  const physStreet = streetOnly(physical, cleanStr(attrs.PHYSICAL_CITY), cleanStr(attrs.PHYSICAL_ZIP));
  const mailHasProperty = Boolean(mailAddr && physStreet && normAddr(mailAddr).startsWith(normAddr(physStreet)));
  const absentee = outOfState || Boolean(mailAddr && !mailHasProperty);

  // Tenure is honest Assessor data (from the sale date). Equity is NOT inferred here (no debt/lien data).
  const tenureYears = year ? currentYear - year : null;

  rec.osmTags = {
    'res:apn': apn,
    'res:mail_address': mailAddr,
    'res:mail_city': mailCity,
    'res:mail_state': mailState,
    'res:mail_zip': mailZip,
    'res:mail_full': mailFull,
    'res:absentee': absentee ? 'yes' : 'no',
    'res:out_of_state': outOfState ? 'yes' : 'no',
    'res:sale_year': year ? String(year) : UNKNOWN,
    'res:tenure_years': tenureYears !== null ? String(tenureYears) : UNKNOWN,
    // Honest Assessor facts kept as DATA, never as an equity claim.
    'res:sale_price': salePrice ? String(Math.trunc(salePrice)) : UNKNOWN,
    'res:fcv': fcv ? String(Math.trunc(fcv)) : UNKNOWN,
    'res:trust_owned': /\bTRUST\b/.test(rec.ownerName.toUpperCase()) ? 'yes' : 'no',
    'res:care_of': careOf,
  };

  if (outOfState) rec.addSignal(`Out-of-state owner (mails to ${mailState}) — absentee / tired-landlord signal`);
  else if (absentee) rec.addSignal('Owner mails elsewhere — absentee owner');
  if (tenureYears !== null && tenureYears >= 15) {
    rec.addSignal(`Long tenure — owner acquired ~${tenureYears} yrs ago (Assessor sale date)`);
  }
  // Surface the COMPLETE owner-mailing on the record so the direct-mail channel reaches the export
  // (the export renders signals; osmTags are not exported).
  if (mailFull) rec.addSignal(`Owner mailing (direct-mail channel): ${mailFull}`);
  if (rec.osmTags['res:trust_owned'] === 'yes') rec.addSignal('Trust-owned — possible estate / downsize motivation');
  if (careOf) rec.addSignal("Owner listed 'in care of' — possible heir / manager (estate signal)");

  if (mailAddr) rec.stamp('owner_mailing_address', ASSESSOR_SOURCE, sourceUrl);
  rec.stamp('owner_name', ASSESSOR_SOURCE, sourceUrl);
  rec.stamp('address', ASSESSOR_SOURCE, sourceUrl);
  return rec;
}

export interface ResidentialSeedInput {
  area: string;
  limit?: number;
  /** Assessor query endpoint (defaults to the Maricopa public ArcGIS parcel layer). */
  queryUrl?: string;
  /** Transport (defaults to Solomon's governed, SSRF-safe JSON lane). */
  fetchJson?: JsonFetcher;
  currentYear?: number;
  /** Backoff sleeper for 429/transient retries (injectable so proofs never wait). */
  sleep?: (ms: number) => Promise<void>;
}

export interface ResidentialSeedResult { records: LeadRecord[]; notes: string[] }

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function queryAssessor(input: ResidentialSeedInput, where: string, limit: number, offset: number): Promise<Record<string, unknown> | null> {
  const fetchJson = input.fetchJson ?? governedJsonFetch;
  const sleep = input.sleep ?? defaultSleep;
  const params = new URLSearchParams({
    where, outFields: OUT_FIELDS, returnGeometry: 'false', resultRecordCount: String(limit),
    resultOffset: String(offset), orderByFields: 'APN_DASH', f: 'json',
  });
  const url = `${input.queryUrl ?? MARICOPA_ASSESSOR_QUERY_URL}?${params.toString()}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try { res = await fetchJson({ url, method: 'GET', reason: 'leadengine residential Assessor seed' }); }
    catch { await sleep(1000 * (attempt + 1)); continue; }
    if (res.status === 429) { await sleep(1500 * (attempt + 1)); continue; }
    if (res.ok && res.json && typeof res.json === 'object') return res.json as Record<string, unknown>;
    await sleep(1000 * (attempt + 1));
  }
  return null;
}

/** Seed residential owner leads for an area from the Assessor. Honest on failure/coverage — never fabricates. */
export async function seedResidentialUniverse(input: ResidentialSeedInput): Promise<ResidentialSeedResult> {
  const notes: string[] = [];
  const limit = Math.max(1, Math.floor(input.limit ?? 400));
  const where = whereForArea(input.area);
  if (where === '1=0') {
    notes.push(`Could not turn '${input.area}' into a Maricopa city/ZIP — no residential seed produced.`);
    return { records: [], notes };
  }
  const records: LeadRecord[] = [];
  const page = Math.min(limit, 1000); // ArcGIS caps per page; paginate up to `limit`
  let offset = 0;
  const sourceUrl = `${input.queryUrl ?? MARICOPA_ASSESSOR_QUERY_URL}?where=${where}`;
  while (records.length < limit) {
    const requested = Math.min(page, limit - records.length);
    const data = await queryAssessor(input, where, requested, offset);
    if (data === null) { notes.push('Maricopa Assessor query failed (network/service) — returning partial coverage.'); break; }
    if ('error' in data) { notes.push(`Maricopa Assessor rejected the query for '${input.area}' — check the city/ZIP spelling.`); break; }
    const feats = Array.isArray(data.features) ? data.features as Array<{ attributes?: AssessorAttrs }> : [];
    if (!feats.length) break;
    for (const f of feats) {
      const rec = recordFromAssessorAttrs(f?.attributes ?? {}, sourceUrl, input.currentYear);
      if (rec) records.push(rec);
    }
    // Last page = fewer RAW features than requested (NOT the post-filter dwelling count: a full page of
    // mostly non-residential parcels still has more pages behind it).
    if (feats.length < requested) break;
    offset += feats.length;
  }
  if (!records.length) notes.push(`No residential parcels with a dwelling found for '${input.area}'.`);
  else if (records.length >= limit) notes.push(`Coverage cap: seeded the first ${limit} parcels for '${input.area}' (more exist).`);
  return { records, notes };
}

// ── Distress-list join (signals_csv.py) ─────────────────────────────────────────────────────────────────
const DISTRESS_SIGNALS = new Set(['pre_foreclosure', 'tax_delinquency', 'code_violation']);

/** Minimal RFC-4180 CSV parser (quoted fields, escaped quotes, CRLF, BOM). Header row -> objects. */
export function parseCsv(text: string): Array<Record<string, string>> {
  const src = text.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
      continue;
    }
    if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += c;
  }
  if (inQuotes) throw new Error('unterminated quoted field');
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const nonEmpty = rows.filter((r) => !(r.length === 1 && r[0] === ''));
  if (!nonEmpty.length) return [];
  const header = nonEmpty[0];
  return nonEmpty.slice(1).map((r) => Object.fromEntries(header.map((h, idx) => [h, r[idx] ?? ''])));
}

const normAddrLower = (s: string): string => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const normApn = (s: string): string => (s || '').replace(/[^0-9]/g, '');

/**
 * Stamp acute distress triggers (pre-foreclosure / tax / code) from an operator-exported county list onto
 * matching seeded parcels — by APN (best) or normalized address. Returns the number of records matched.
 * Unmatched rows are counted in a coverage note, never turned into leads.
 */
export function joinDistressCsv(records: LeadRecord[], csvText: string, notes: string[]): number {
  let rows: Array<Record<string, string>>;
  try { rows = parseCsv(csvText); }
  catch (error) {
    notes.push(`Distress list could not be read (${error instanceof Error ? error.message : 'parse error'}) — skipped, no leads faked.`);
    return 0;
  }
  const byApn = new Map<string, LeadRecord>();
  const byAddr = new Map<string, LeadRecord>();
  for (const r of records) {
    const apn = r.osmTags?.['res:apn'];
    if (apn) byApn.set(normApn(apn), r);
    if (r.address) byAddr.set(normAddrLower(r.address), r);
  }
  let matched = 0;
  let unmatched = 0;
  for (const row of rows) {
    const low: Record<string, string> = {};
    for (const [k, v] of Object.entries(row)) low[(k || '').trim().toLowerCase()] = (v || '').trim();
    const signal = (low.signal ?? '').toLowerCase();
    if (!DISTRESS_SIGNALS.has(signal)) continue;
    const rec = byApn.get(normApn(low.apn ?? '')) ?? byAddr.get(normAddrLower(low.address ?? ''));
    if (!rec) { unmatched++; continue; }
    rec.osmTags[`res:distress_${signal}`] = 'yes';
    rec.addSignal(`${titleCase(signal.replace(/_/g, ' '))} (from exported county distress list)`);
    rec.stamp(`distress_${signal}`, low.source || 'operator distress list', '');
    matched++;
  }
  if (unmatched) notes.push(`Distress list: ${unmatched} row(s) matched no seeded parcel (not fabricated into leads).`);
  if (matched) notes.push(`Distress list: stamped ${matched} parcel(s) with an acute motivated-seller trigger.`);
  return matched;
}
