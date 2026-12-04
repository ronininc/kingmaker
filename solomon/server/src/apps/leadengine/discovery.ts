// NATIVE EXTRACTION — leadengine Stage 1 (seed the candidate universe from OpenStreetMap), native in
// Solomon's spine. Ports apps/leadengine/backend/app/pipeline/seed.py. Nominatim geocodes the area to a
// bounding box; Overpass lists businesses inside it using the pack's OSM selectors. All free public data.
//
// GOVERNANCE WIN: the Python used raw `requests` with its own net_guard. Here every outbound call goes
// through Solomon's ONE governed egress lane — fetchPublicJson (native-web-fetch.ts), which is SSRF-safe
// (resolve-then-pin, refuses non-public targets) and honors the operator's Online Mode. The JSON fetcher
// is injectable so the proof is hermetic (canned Nominatim/Overpass responses, zero network).
//
// Honesty (from seed.py): on failure we record a coverage note and return what we have — we NEVER
// fabricate businesses to hit a target count; an unnamed OSM feature is not a usable lead.
import { fetchPublicJson } from '../../runtime/native-web-fetch.js';
import { UNKNOWN, LeadRecord } from './lead-record.js';

const OSM_BASE = 'https://www.openstreetmap.org';
const DEFAULT_SELECTORS = ['shop', 'office', 'craft'];
const DEFAULT_SEED_TARGET = 400;

export interface JsonResult { ok: boolean; status: number; json?: unknown; error?: string }
export type JsonFetcher = (req: { url: string; method?: 'GET' | 'POST'; body?: string; headers?: Record<string, string>; reason?: string }) => Promise<JsonResult>;

/** Default fetcher: Solomon's governed, SSRF-safe JSON egress lane. */
export const governedJsonFetch: JsonFetcher = async (req) => {
  const out = await fetchPublicJson(req.url, {
    method: req.method ?? 'GET',
    body: req.body,
    headers: req.headers,
    reason: req.reason ?? 'leadengine OSM discovery',
  });
  if (!out.ok) return { ok: false, status: out.status ?? 0, error: out.reason };
  try { return { ok: true, status: out.status, json: JSON.parse(out.body) }; }
  catch { return { ok: false, status: out.status, error: 'non-JSON response from a JSON endpoint' }; }
};

export function domainOf(url: string): string {
  if (!url) return '';
  let u = url;
  if (!u.includes('://')) u = 'http://' + u;
  let host = '';
  try { host = new URL(u).hostname.toLowerCase(); } catch { return ''; }
  return host.startsWith('www.') ? host.slice(4) : host;
}

function normSelector(sel: string): string {
  const s = sel.trim();
  if (s.includes('~')) {
    const [key, ...rest] = s.split('~');
    return `"${key.trim()}"~${rest.join('~').trim()}`;
  }
  return `"${s}"`;
}

export function overpassQuery(bbox: [number, number, number, number], selectors: string[], limit: number): string {
  const [south, west, north, east] = bbox;
  const box = `${south},${west},${north},${east}`;
  const lines: string[] = [];
  for (const sel of selectors) {
    const norm = normSelector(sel);
    lines.push(`  node[${norm}](${box});`);
    lines.push(`  way[${norm}](${box});`);
  }
  return `[out:json][timeout:60];\n(\n${lines.join('\n')}\n);\nout center tags ${limit};`;
}

function addrFromTags(tags: Record<string, string>): string {
  const parts = [
    [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' '),
    tags['addr:city'] || tags['addr:suburb'] || '',
    tags['addr:state'] || '',
    tags['addr:postcode'] || '',
  ];
  const joined = parts.filter(Boolean).join(', ').replace(/^,\s*|,\s*$/g, '');
  return joined || UNKNOWN;
}

export interface GeoResult { bbox: [number, number, number, number]; displayName: string }

export async function geocodeArea(area: string, opts: { nominatimUrl: string; contact: string; fetchJson: JsonFetcher }): Promise<GeoResult | null> {
  const params = new URLSearchParams({ q: area, format: 'jsonv2', limit: '1', email: opts.contact });
  const url = opts.nominatimUrl.replace(/\/+$/, '') + '/search?' + params.toString();
  const res = await opts.fetchJson({ url, reason: 'leadengine geocode' });
  if (!res.ok || !Array.isArray(res.json) || res.json.length === 0) return null;
  const item = res.json[0] as Record<string, unknown>;
  const box = item.boundingbox as unknown[];
  if (!Array.isArray(box) || box.length !== 4) return null;
  const nums = box.map((v) => Number(v));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  // Nominatim boundingbox order is [south, north, west, east]; seed.py reorders to (south, west, north, east).
  const [south, north, west, east] = nums;
  return { bbox: [south, west, north, east], displayName: String(item.display_name ?? area) };
}

export interface SeedInput {
  area: string;
  selectors?: string[];
  seedTarget?: number;
  nominatimUrl?: string;
  overpassUrl?: string;
  contact?: string;
  fetchJson?: JsonFetcher;
}

export interface SeedResult { records: LeadRecord[]; notes: string[] }

/** Seed the candidate universe for an area. Returns records + human-readable coverage notes. */
export async function seedUniverse(input: SeedInput): Promise<SeedResult> {
  const notes: string[] = [];
  const fetchJson = input.fetchJson ?? governedJsonFetch;
  const nominatimUrl = input.nominatimUrl ?? 'https://nominatim.openstreetmap.org';
  const overpassUrl = input.overpassUrl ?? 'https://overpass-api.de/api/interpreter';
  const contact = input.contact ?? 'leads@ronininc.org';
  const selectors = input.selectors && input.selectors.length ? input.selectors : DEFAULT_SELECTORS;
  const limit = input.seedTarget ?? DEFAULT_SEED_TARGET;

  const geo = await geocodeArea(input.area, { nominatimUrl, contact, fetchJson });
  if (!geo) {
    notes.push(`Could not geocode "${input.area}" — no candidates seeded (coverage gap).`);
    return { records: [], notes };
  }

  const query = overpassQuery(geo.bbox, selectors, limit);
  const res = await fetchJson({
    url: overpassUrl,
    method: 'POST',
    body: 'data=' + encodeURIComponent(query),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    reason: 'leadengine overpass',
  });
  let elements: Array<Record<string, unknown>> = [];
  if (res.ok && res.json && typeof res.json === 'object' && Array.isArray((res.json as Record<string, unknown>).elements)) {
    elements = (res.json as { elements: Array<Record<string, unknown>> }).elements;
  } else {
    notes.push('Overpass API was rate-limited/unavailable — seed universe is partial or empty.');
  }

  const records: LeadRecord[] = [];
  const seen = new Set<string>();
  for (const el of elements) {
    const tags = (el.tags as Record<string, string>) || {};
    const name = tags.name;
    if (!name) continue; // an unnamed OSM feature is not a usable lead

    const center = (el.center as Record<string, number>) || {};
    const lat = (el.lat as number) ?? center.lat ?? null;
    const lon = (el.lon as number) ?? center.lon ?? null;

    // De-duplicate by real-world identity, not display name: two locations of a chain share a name but
    // are distinct businesses. The OSM type/id uniquely identifies each feature; fall back to name+coords.
    const osmType = el.type as string | undefined;
    const osmIdent = el.id as string | number | undefined;
    const key = osmType != null && osmIdent != null
      ? `${osmType}/${osmIdent}`
      : [name.trim().toLowerCase(), String(lat), String(lon), addrFromTags(tags).toLowerCase()].join('|');
    if (seen.has(key)) continue;
    seen.add(key);

    const website = tags.website || tags['contact:website'] || '';
    const phone = tags.phone || tags['contact:phone'] || tags['contact:mobile'] || '';
    const osmUrl = `${OSM_BASE}/${osmType}/${osmIdent}`;

    const rec = new LeadRecord({
      businessName: name.trim(),
      address: addrFromTags(tags),
      city: tags['addr:city'] || '',
      lat,
      lon,
      osmId: `${osmType}/${osmIdent}`,
      osmTags: tags,
      website,
      domain: domainOf(website),
      phone,
    });
    rec.stamp('businessName', 'OpenStreetMap (Overpass)', osmUrl);
    if (website) rec.stamp('website', 'OpenStreetMap (Overpass)', osmUrl);
    if (phone) rec.stamp('phone', 'OpenStreetMap (Overpass)', osmUrl);
    records.push(rec);
  }

  if (records.length < limit) {
    notes.push(`OSM coverage: seeded ${records.length} named businesses for "${geo.displayName}" (target ${limit}). Some areas have thin OSM tagging.`);
  }
  return { records, notes };
}
