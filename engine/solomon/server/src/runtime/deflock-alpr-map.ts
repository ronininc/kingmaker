// DEFLOCK — surveillance / ALPR (automatic license-plate reader) camera locations as a Solomon world
// source. DeFlock (github.com/FoggedLens/deflock, MIT) is a crowdsourced OpenStreetMap layer of fixed
// surveillance cameras tagged man_made=surveillance + surveillance:type=ALPR; the data is public
// infrastructure LOCATION data reached through the same Overpass API Solomon already uses. This is
// surveillance-TRANSPARENCY data — where fixed public cameras are — never personal data, plate reads,
// or tracking of any individual. Read-only, geo-anchored, honest-empty (absence in OSM is not proof).
//
// Clean-room: this reuses DeFlock's public OSM tagging scheme + the public Overpass endpoint; it copies
// none of DeFlock's code. The result plugs into the world-intelligence spine like an OSIRIS op — pins
// on the sat map, a helper the context selector can choose for "surveillance / ALPR near <place>".

import { fetchPublicJson, type FetchOutcome } from './native-web-fetch.js';

export interface AlprBBox { south: number; west: number; north: number; east: number; }

export interface AlprCamera {
  id: string;
  lat: number;
  lng: number;
  surveillanceType: string;
  /** Compass bearing the camera faces, when OSM records it. */
  direction: number | null;
  /** Operator/brand when tagged (commonly "Flock Safety"). */
  operator: string | null;
  sourceUrl: string;
}

export interface AlprQueryResult {
  ok: boolean;
  count: number;
  cameras: AlprCamera[];
  bbox: AlprBBox;
  source: 'DeFlock via OpenStreetMap/Overpass';
  note: string;
  failure: string | null;
}

/** Injectable transport so the parse/shape is testable offline; returns the Overpass JSON object. */
export type AlprFetcher = (query: string, signal?: AbortSignal) => Promise<{ elements?: unknown[] } | null>;

const OVERPASS_ENDPOINT = 'https://overpass-api.de/api/interpreter';
const RESULT_CAP = 400;
const PRIVACY_NOTE = 'Public fixed-camera locations from OpenStreetMap (DeFlock). Read-only transparency data — camera presence and facing, never plate reads or personal tracking. Absence in OSM is not proof none exist.';

/** Deterministic Overpass QL for ALPRs (DeFlock's tag) within a bounding box. Bounded output. */
export function buildAlprOverpassQuery(bbox: AlprBBox): string {
  const b = `(${bbox.south},${bbox.west},${bbox.north},${bbox.east})`;
  return `[out:json][timeout:25];node["man_made"="surveillance"]["surveillance:type"="ALPR"]${b};out body ${RESULT_CAP};`;
}

/** Real transport: the SAME DNS-pinned, SSRF-guarded, egress-scanned public fetch every other source
 *  uses. Never fabricates — a blocked/failed fetch yields null (→ honest empty above). */
export const defaultAlprFetcher: AlprFetcher = async (query, signal) => {
  const url = `${OVERPASS_ENDPOINT}?data=${encodeURIComponent(query)}`;
  const outcome: FetchOutcome = await fetchPublicJson(url, { reason: 'DeFlock ALPR/surveillance map (public OpenStreetMap)', signal });
  if (!outcome.ok) return null;
  try { return JSON.parse(outcome.body) as { elements?: unknown[] }; } catch { return null; }
};

/** Query mapped ALPR/surveillance cameras in a bounding box. Read-only, honest-empty, no fabrication. */
export async function queryAlprCameras(bbox: AlprBBox, fetcher: AlprFetcher = defaultAlprFetcher, signal?: AbortSignal): Promise<AlprQueryResult> {
  const base = { bbox, source: 'DeFlock via OpenStreetMap/Overpass' as const, note: PRIVACY_NOTE };
  let data: { elements?: unknown[] } | null;
  try { data = await fetcher(buildAlprOverpassQuery(bbox), signal); }
  catch (error) { return { ...base, ok: false, count: 0, cameras: [], failure: error instanceof Error ? error.message : 'fetch failed' }; }
  const elements = Array.isArray(data?.elements) ? data!.elements! : [];
  const cameras: AlprCamera[] = [];
  for (const element of elements) {
    const el = element as { type?: string; id?: number | string; lat?: unknown; lon?: unknown; tags?: Record<string, string> };
    const lat = Number(el.lat), lng = Number(el.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const tags = el.tags ?? {};
    const dir = Number(tags.direction);
    cameras.push({
      id: `osm-${el.type ?? 'node'}-${el.id ?? cameras.length}`,
      lat, lng,
      surveillanceType: tags['surveillance:type'] || 'ALPR',
      direction: Number.isFinite(dir) ? dir : null,
      operator: tags.operator || tags.manufacturer || tags.brand || null,
      sourceUrl: `https://www.openstreetmap.org/${el.type ?? 'node'}/${el.id ?? ''}`,
    });
    if (cameras.length >= RESULT_CAP) break;
  }
  return { ...base, ok: cameras.length > 0, count: cameras.length, cameras, failure: cameras.length ? null : 'no mapped ALPR/surveillance cameras in this area' };
}

/** One honest operator line: how many, who operates them, and the transparency caveat. */
export function summarizeAlprCoverage(result: AlprQueryResult): string {
  if (!result.ok) return 'No ALPR/surveillance cameras are mapped in this area in OpenStreetMap yet (DeFlock). That is not proof none exist — coverage is crowdsourced.';
  const byOperator = new Map<string, number>();
  for (const c of result.cameras) { const key = c.operator ?? 'unknown operator'; byOperator.set(key, (byOperator.get(key) ?? 0) + 1); }
  const top = [...byOperator.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k} (${n})`).join(', ');
  return `${result.count} ALPR/surveillance cameras mapped here (DeFlock/OpenStreetMap) — ${top}. Read-only transparency data, not plate reads.`;
}
