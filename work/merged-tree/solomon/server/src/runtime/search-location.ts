// SEARCH LOCATION — one resolver from ANY operator input to a lat/lon + label + an HONEST precision
// (operator, 2026-09-27: "nearest 1200 cameras to the search location the user inputs even if its an
// email address or an ip"). Reuses the existing edges: the governed Nominatim geocoder (place intel's
// geocode dep) and the governed IP geolocation (ip-geolocation.resolveIpLocation → governedJsonFetch).
//
//   place / address  → geocoded (OpenStreetMap Nominatim) — precision "place"
//   "lat,lon"        → used directly — precision "exact point"
//   IPv4 / IPv6      → public: coarse IP geolocation (city/region, NEVER an address);
//                      private/reserved (10/8, 192.168/16, 127/8, fc00::/7 …) → "private network address,
//                      no public location" (never geolocated — that would locate THIS server instead)
//   email            → ONLY the domain is used; the local part never leaves this function.
//                      personal/webmail domain → "a personal email address carries no location";
//                      business domain → the ORGANISATION's hosting location (DNS → IP geolocation),
//                      labelled "hosting location, may not be the office" — never the person.
//   bare domain/URL  → same as a business domain.
//   anything else    → honest "couldn't place '<input>'". Never falls back to the device home.
//
// Pure except for the injected deps → hermetically testable.

export type SearchInputKind = 'place' | 'coordinates' | 'ip' | 'email' | 'domain';
export type SearchPrecision = 'place' | 'exact-point' | 'coarse-ip' | 'organisation-hosting';

export interface SearchLocationHit {
  ok: true;
  kind: SearchInputKind;
  query: string;
  label: string;
  lat: number;
  lon: number;
  precision: SearchPrecision;
  /** One honest sentence about what this point is (and is not). */
  precisionNote: string;
  resolvedBy: 'named' | 'coordinates' | 'ip' | 'email-domain' | 'domain';
  source: string;
}
export interface SearchLocationMiss {
  ok: false;
  kind: SearchInputKind;
  query: string;
  error: 'PLACE_NOT_FOUND' | 'NO_PUBLIC_LOCATION' | 'PERSONAL_EMAIL' | 'DOMAIN_UNRESOLVED' | 'HOSTED_ON_CDN';
  message: string;
}
export type SearchLocation = SearchLocationHit | SearchLocationMiss;

export interface IpGeoFix { lat: number; lng: number; city?: string; region?: string; country?: string; org?: string }
export interface SearchLocationDeps {
  geocode: (place: string) => Promise<{ label: string; lat: number; lon: number } | null>;
  /** Coarse geolocation of a PUBLIC ip (never called with a private/reserved one). */
  ipGeo: (ip: string) => Promise<IpGeoFix | null>;
  /** DNS A/AAAA records of a domain. */
  resolveHost: (domain: string) => Promise<string[]>;
}

// ── Classification (pure) ────────────────────────────────────────────────────────────────────────

const LAT_LON = /^\s*\(?\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*\)?\s*$/;
export function parseLatLon(text: string): { lat: number; lon: number } | null {
  const m = LAT_LON.exec(String(text ?? ''));
  if (!m) return null;
  const lat = Number(m[1]); const lon = Number(m[2]);
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

export function ipVersion(text: string): 4 | 6 | null {
  const v = String(text ?? '').trim().replace(/^\[|\]$/g, '');
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v);
  if (v4) return v4.slice(1).every((o) => Number(o) <= 255 && !(o.length > 1 && o.startsWith('0'))) ? 4 : null;
  if (!v.includes(':') || !/^[0-9a-f:.]+$/i.test(v)) return null;
  const parts = v.split('::');
  if (parts.length > 2) return null;
  const groups = parts.flatMap((p) => (p ? p.split(':') : []));
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g) && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(g))) return null;
  return parts.length === 2 ? (groups.length <= 7 ? 6 : null) : groups.length === 8 ? 6 : null;
}

/** Expand an IPv6 address to 8 numeric groups (embedded IPv4 tail supported). */
function ipv6Groups(v: string): number[] {
  let text = v.toLowerCase();
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (tail) { const o = tail[1].split('.').map(Number); text = text.slice(0, -tail[1].length) + `${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`; }
  const [head, rest] = text.includes('::') ? text.split('::') : [text, null];
  const h = head ? head.split(':').filter(Boolean) : [];
  const r = rest ? rest.split(':').filter(Boolean) : [];
  const fill = rest === null ? [] : Array(8 - h.length - r.length).fill('0');
  return [...h, ...fill, ...r].map((g) => parseInt(g, 16));
}

/** Private, loopback, link-local, CGNAT, multicast, documentation and other reserved ranges. */
export function isNonPublicIp(text: string): boolean {
  const v = String(text ?? '').trim().replace(/^\[|\]$/g, '');
  const ver = ipVersion(v);
  if (ver === 4) {
    const [a, b, c] = v.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 // this-net, private, loopback, multicast + reserved (240/4, broadcast)
      || (a === 100 && b >= 64 && b <= 127) // CGNAT 100.64/10
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 198 && (b === 18 || b === 19)) // IETF, TEST-NET-1, benchmarking
      || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113); // TEST-NET-2/3
  }
  if (ver === 6) {
    const g = ipv6Groups(v);
    if (g.length !== 8 || g.some((x) => !Number.isFinite(x))) return true;
    if (g.every((x) => x === 0)) return true; // ::
    if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
    if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isNonPublicIp(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`); // ::ffff:a.b.c.d
    if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
    if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((g[0] & 0xff00) === 0xff00) return true; // multicast
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // discard-only 100::/64
    return false;
  }
  return true;
}

const EMAIL = /^\s*([^\s@<>()]+)@([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)+)\s*$/i;
const DOMAIN = /^\s*(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.)+[a-z]{2,63})(?::\d+)?(?:[/?#]\S*)?\s*$/i;

/** Personal / webmail / consumer-ISP mail domains: an address there says nothing about where anyone is. */
const PERSONAL_EXACT = new Set(('gmail.com googlemail.com outlook.com hotmail.com live.com msn.com passport.com yahoo.com ymail.com rocketmail.com '
  + 'icloud.com me.com mac.com proton.me protonmail.com protonmail.ch pm.me aol.com aim.com gmx.com gmx.net gmx.de web.de yandex.com yandex.ru ya.ru '
  + 'mail.ru bk.ru inbox.ru list.ru internet.ru rambler.ru qq.com foxmail.com 163.com 126.com yeah.net sina.com sina.cn sohu.com aliyun.com '
  + 'naver.com daum.net hanmail.net kakao.com zoho.com zohomail.com fastmail.com fastmail.fm tutanota.com tutanota.de tuta.io tuta.com hey.com '
  + 'mail.com email.com usa.com post.com rediffmail.com libero.it virgilio.it tiscali.it alice.it orange.fr wanadoo.fr free.fr laposte.net sfr.fr '
  + 't-online.de freenet.de btinternet.com sky.com virginmedia.com talktalk.net comcast.net verizon.net att.net sbcglobal.net bellsouth.net cox.net '
  + 'charter.net spectrum.net earthlink.net optonline.net frontier.com rogers.com shaw.ca sympatico.ca videotron.ca bigpond.com bigpond.net.au '
  + 'optusnet.com.au xtra.co.nz seznam.cz wp.pl o2.pl interia.pl onet.pl hushmail.com duck.com mailfence.com posteo.de posteo.net mailbox.org '
  + 'runbox.com disroot.org riseup.net cock.li skiff.com yahoo.co.uk yahoo.co.jp yahoo.fr yahoo.de yahoo.es yahoo.it yahoo.com.br yahoo.com.mx '
  + 'uol.com.br bol.com.br terra.com.br ig.com.br hotmail.co.uk hotmail.fr hotmail.de hotmail.es hotmail.it outlook.fr outlook.de outlook.es '
  + 'live.co.uk live.fr live.nl windowslive.com 139.com 189.cn 21cn.com tom.com').split(/\s+/));
const PERSONAL_FAMILY = /^(?:(?:[a-z0-9-]+\.)*)?(?:gmail|googlemail|hotmail|outlook|live|yahoo|ymail|aol|gmx|yandex|icloud|protonmail|proton|zoho|mail|email|inbox|webmail)\.[a-z.]{2,12}$/i;
export function isPersonalEmailDomain(domain: string): boolean {
  const d = String(domain ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (PERSONAL_EXACT.has(d)) return true;
  // Regional variants of the big webmail families (yahoo.co.in, hotmail.com.ar, gmx.at, yandex.kz …).
  const base = d.split('.').slice(-3).join('.');
  return PERSONAL_FAMILY.test(base) && !/\.(?:gov|mil|edu|ac)\b/.test(d);
}

export function classifySearchInput(raw: string): { kind: SearchInputKind; value: string } {
  const text = String(raw ?? '').trim();
  if (parseLatLon(text)) return { kind: 'coordinates', value: text };
  const bare = text.replace(/^\[|\]$/g, '');
  if (ipVersion(bare)) return { kind: 'ip', value: bare };
  const email = EMAIL.exec(text);
  if (email) return { kind: 'email', value: email[2].toLowerCase() }; // ONLY the domain is kept
  const domain = DOMAIN.exec(text);
  if (domain && !/\s/.test(text)) return { kind: 'domain', value: domain[1].toLowerCase() };
  return { kind: 'place', value: text };
}

const CLOUD_OR_CDN = /cloudflare|akamai|fastly|amazon|aws|google|microsoft|azure|digitalocean|ovh|hetzner|linode|akamai|vercel|netlify|incapsula|imperva|edgecast|stackpath|limelight|cdn77|bunny|squarespace|wix|shopify|automattic|wordpress|github|heroku|oracle|alibaba|tencent/i;
const r4 = (n: number) => Math.round(n * 1e4) / 1e4;
const place = (fix: IpGeoFix) => [fix.city, fix.region, fix.country].filter(Boolean).join(', ');

/** Resolve ANY operator input to a search location (or an honest refusal). */
export async function resolveSearchLocation(input: string, deps: SearchLocationDeps): Promise<SearchLocation> {
  const query = String(input ?? '').trim().slice(0, 200);
  const { kind, value } = classifySearchInput(query);
  if (kind === 'coordinates') {
    const p = parseLatLon(value)!;
    return { ok: true, kind, query, label: `${r4(p.lat)}, ${r4(p.lon)}`, lat: p.lat, lon: p.lon, precision: 'exact-point',
      precisionNote: 'Exact coordinates as given.', resolvedBy: 'coordinates', source: 'coordinates given' };
  }
  if (kind === 'ip') {
    if (isNonPublicIp(value)) return { ok: false, kind, query, error: 'NO_PUBLIC_LOCATION', message: `${value} is a private network address — it has no public location.` };
    const fix = await deps.ipGeo(value);
    if (!fix || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lng)) return { ok: false, kind, query, error: 'PLACE_NOT_FOUND', message: `I couldn't place the IP address ${value}: the geolocation lookup failed or has no public location for it.` };
    const where = place(fix) || `${r4(fix.lat)}, ${r4(fix.lng)}`;
    return { ok: true, kind, query, label: `IP ${value} — approx. ${where}`, lat: fix.lat, lon: fix.lng, precision: 'coarse-ip',
      precisionNote: `Coarse IP geolocation (city/region level${fix.org ? `, network: ${fix.org}` : ''}) — NOT a street address, and not necessarily where a person is.`,
      resolvedBy: 'ip', source: 'IP geolocation (governed lookup)' };
  }
  if (kind === 'email' && isPersonalEmailDomain(value)) {
    return { ok: false, kind, query: `…@${value}`, error: 'PERSONAL_EMAIL', message: `A personal email address (${value}) carries no location — I won't guess where a person is. Name a place instead.` };
  }
  if (kind === 'email' || kind === 'domain') {
    const shown = kind === 'email' ? `…@${value}` : value;
    let addresses: string[] = [];
    try { addresses = await deps.resolveHost(value); } catch { addresses = []; }
    const publicIp = addresses.find((a) => ipVersion(a) && !isNonPublicIp(a));
    if (!publicIp) return { ok: false, kind, query: shown, error: 'DOMAIN_UNRESOLVED', message: `I couldn't place ${value}: the domain has no public web host to locate.` };
    const fix = await deps.ipGeo(publicIp);
    if (!fix || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lng)) return { ok: false, kind, query: shown, error: 'PLACE_NOT_FOUND', message: `I couldn't place ${value}: geolocating its web host ${publicIp} failed or it has no public location.` };
    const cdn = !!fix.org && CLOUD_OR_CDN.test(fix.org);
    // A cloud/CDN edge says NOTHING about where the organisation is (press@tfl.gov.uk resolved to Cloudflare
    // in San Francisco and showed SF cameras for a London body, 2026-09-27). Refuse honestly instead.
    if (cdn) return { ok: false, kind, query: shown, error: 'HOSTED_ON_CDN', message: `${value} is served from ${fix.org}, a cloud/CDN network — that says nothing about where the organisation is. Name its city instead.` };
    const where = place(fix) || `${r4(fix.lat)}, ${r4(fix.lng)}`;
    return { ok: true, kind, query: shown, label: `${value} hosting — approx. ${where}`, lat: fix.lat, lon: fix.lng, precision: 'organisation-hosting',
      precisionNote: `${value}: the organisation's web-hosting location (${publicIp}${fix.org ? `, ${fix.org}` : ''}) — ${cdn ? 'a cloud/CDN data-centre, almost certainly NOT the office' : 'may not be the office'}. This locates the organisation's server, never a person.`,
      resolvedBy: kind === 'email' ? 'email-domain' : 'domain', source: 'DNS + IP geolocation (governed lookup)' };
  }
  const hit = await deps.geocode(value);
  if (!hit || !Number.isFinite(hit.lat) || !Number.isFinite(hit.lon)) return { ok: false, kind, query, error: 'PLACE_NOT_FOUND', message: `I couldn't place "${query}". Try a fuller name (city, country), coordinates, or an address.` };
  return { ok: true, kind, query, label: hit.label, lat: hit.lat, lon: hit.lon, precision: 'place', precisionNote: 'OpenStreetMap place match.', resolvedBy: 'named', source: 'OpenStreetMap Nominatim' };
}

// ── Default (real) edges ─────────────────────────────────────────────────────────────────────────

/** Coarse geolocation of a PUBLIC ip through the existing governed lane (ip-geolocation.resolveIpLocation). */
export async function defaultIpGeo(ip: string): Promise<IpGeoFix | null> {
  if (!ipVersion(ip) || isNonPublicIp(ip)) return null; // never let resolveIpLocation fall back to THIS server's ip
  const { resolveIpLocation } = await import('./ip-geolocation.js');
  const { governedJsonFetch } = await import('../apps/leadengine/discovery.js');
  let raw: Record<string, unknown> | null = null;
  const capture = (async (req: Parameters<typeof governedJsonFetch>[0]) => {
    const res = await governedJsonFetch({ ...req, reason: 'search location (ip geolocation)' });
    if (res.ok && res.json && typeof res.json === 'object') raw = res.json as Record<string, unknown>;
    return res;
  }) as typeof governedJsonFetch;
  const fix = await resolveIpLocation({ clientIp: ip, fetchJson: capture });
  if (!fix || fix.source !== 'client-ip') return null;
  const j = (raw ?? {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  return { lat: fix.lat, lng: fix.lng, city: fix.city, region: fix.region, country: s(j.country_name) ?? s(j.country), org: s(j.org) ?? s(j.asn_org) ?? s(j.isp) };
}

/** DNS A (then AAAA) records, bounded. */
export async function defaultResolveHost(domain: string): Promise<string[]> {
  const dns = await import('node:dns/promises');
  const withTimeout = <T>(p: Promise<T>) => Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('DNS_TIMEOUT')), 3000))]);
  try { return await withTimeout(dns.resolve4(domain)); } catch { /* try v6 */ }
  try { return await withTimeout(dns.resolve6(domain)); } catch { return []; }
}
