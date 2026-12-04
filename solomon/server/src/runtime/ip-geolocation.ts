// IP-GEO FALLBACK for the Solomon map — a coarse location fix when device geolocation is
// denied or unavailable, so the map still opens around where the operator actually is.
//
// Reuses the leadengine's governed JSON transport (an INBOUND read, no data sent out beyond the
// lookup itself). The Electron case is handled explicitly: the renderer talks to a localhost
// server, so the CLIENT ip is loopback/private — geolocating that is useless. When the client ip
// is local we ask the provider to geolocate the SERVER'S OWN public egress ip instead (call with
// no ip), which is where the operator's machine actually is. Device geolocation is always
// preferred; this is only the fallback. Injectable transport → hermetically testable.

import { governedJsonFetch, type JsonFetcher } from '../apps/leadengine/discovery.js';

const DEFAULT_IPGEO_BASE = process.env.SOLOMON_IPGEO_URL || 'https://ipapi.co';

/** True for loopback / RFC1918 / link-local / unique-local addresses (a local client). */
export function isPrivateOrLoopback(ip?: string | null): boolean {
  if (!ip) return true;
  let v = ip.trim().toLowerCase();
  if (v === '' || v === '::1' || v === 'localhost') return true;
  if (v.startsWith('::ffff:')) v = v.slice(7); // IPv4-mapped IPv6
  if (v === '127.0.0.1' || v.startsWith('127.')) return true;
  if (v.startsWith('10.') || v.startsWith('192.168.') || v.startsWith('169.254.')) return true;
  const m = /^172\.(\d+)\./.exec(v);
  if (m) { const n = Number(m[1]); if (n >= 16 && n <= 31) return true; }
  if (v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80:')) return true; // ULA / link-local
  return false;
}

export interface IpLocation { lat: number; lng: number; city?: string; region?: string; source: 'client-ip' | 'server-ip' }

/** Resolve a coarse {lat,lng} from an IP. A local/loopback client → geolocate the server's own
 *  public egress ip (the operator's real location); a public client ip → geolocate that ip.
 *  Returns null on any failure — the caller degrades to a neutral view, never a faked fix. */
export async function resolveIpLocation(input: {
  clientIp?: string | null;
  fetchJson?: JsonFetcher;
  baseUrl?: string;
}): Promise<IpLocation | null> {
  const fetchJson = input.fetchJson ?? governedJsonFetch;
  const base = (input.baseUrl ?? DEFAULT_IPGEO_BASE).replace(/\/+$/, '');
  const local = isPrivateOrLoopback(input.clientIp);
  const url = local ? `${base}/json/` : `${base}/${encodeURIComponent(String(input.clientIp))}/json/`;
  let res;
  try { res = await fetchJson({ url, reason: 'map ip-geolocation' }); }
  catch { return null; }
  if (!res.ok || !res.json || typeof res.json !== 'object') return null;
  const j = res.json as Record<string, unknown>;
  // Providers vary: ipapi.co uses latitude/longitude; ip-api.com uses lat/lon.
  const lat = Number(j.latitude ?? j.lat);
  const lng = Number(j.longitude ?? j.lon ?? j.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  // Some providers return {error:true} with 200 for reserved/invalid ranges — reject those.
  if (j.error === true || j.reserved === true) return null;
  return {
    lat, lng,
    city: typeof j.city === 'string' ? j.city : undefined,
    region: typeof j.region === 'string' ? j.region : (typeof j.region_code === 'string' ? j.region_code : undefined),
    source: local ? 'server-ip' : 'client-ip',
  };
}
