import { canonicalJson } from '../utils/canonical-json.js';
import { invokeCapabilitySkill } from './capability-skill-executor.js';
import { generateCapabilitySkill, listCapabilitySkills, registerCapabilitySkill } from './capability-skill-registry.js';
import { OSIRIS_LIVE_SKILL, osirisLiveIntelligenceManifest } from './osiris-live-intelligence-manifest.js';
import { parseOsirisNewsItems } from './osiris-news-parser.js';
import { parseOsirisLiveViewIntent } from './osiris-live-view-intent.js';
export { parseOsirisNewsItems } from './osiris-news-parser.js';

export type OsirisOperation = 'earthquakes' | 'global-incidents' | 'maritime' | 'submarine-cables' | 'news' | 'live-news-directory' | 'regional-cctv-directory' | 'fires' | 'flights' | 'satellites' | 'infrastructure' | 'malware' | 'cyber-attacks';
export interface OsirisResearchPlan { operations: OsirisOperation[]; cctvRegion?: string; cctvProviderRegion?: string; }
export interface OsirisObservation {
  operation: OsirisOperation; endpoint: string; fetchedAt: string; asOf: string | null;
  confidence: number; sourceFamily: string; summary: string; cached: boolean; invocationId: string;
}
export interface OsirisEvidenceView {
  id: string; operation: OsirisOperation; label: string; sourceUrl: string;
  liveUrl: string | null; previewUrl: string | null; observedAt: string;
  status: 'LIVE_LINK' | 'PREVIEW' | 'METADATA_ONLY'; claimLimit: string;
  // Geolocation carried through from the upstream record (OSIRIS returns lat/lng/city per camera and
  // incident). Previously dropped; kept now so the evidence surface can PIN each feed on the sat map
  // and every engine (Titan/Blender/Godot render, dimOS world model, research) can place the source
  // in the real world rather than treating it as a bare link.
  lat: number | null; lng: number | null; place: string | null;
  // Per-item upstream time where the source carries one (earthquake origin time, news publish time).
  // Optional so the byte-for-byte CCTV view objects are untouched; absent input keeps today's shape.
  itemTime?: string | null;
}
export interface OsirisResearchResult {
  ok: boolean; partial: boolean; provider: 'OSIRIS'; readOnly: true; pollMode: 'ON_DEMAND';
  observations: OsirisObservation[]; receipts: string[]; sources: string[];
  confidence: number; summary: string; failures: string[];
  requestedOperations: OsirisOperation[]; displayUrl: string; evidenceViews: OsirisEvidenceView[];
}

const ENDPOINTS: Record<OsirisOperation, string> = {
  earthquakes: 'https://osirisai.live/api/earthquakes',
  'global-incidents': 'https://osirisai.live/api/gdelt',
  maritime: 'https://osirisai.live/api/maritime',
  'submarine-cables': 'https://osirisai.live/data/submarine-cables.json',
  news: 'https://osirisai.live/api/news',
  'live-news-directory': 'https://osirisai.live/api/live-news',
  'regional-cctv-directory': 'https://osirisai.live/api/cctv',
  fires: 'https://osirisai.live/api/fires',
  flights: 'https://osirisai.live/api/flights',
  satellites: 'https://osirisai.live/api/satellites',
  infrastructure: 'https://osirisai.live/api/infrastructure',
  malware: 'https://osirisai.live/api/malware',
  'cyber-attacks': 'https://osirisai.live/api/cyber-attacks',
};
const CCTV_REGIONS = new Set(['arizona','uk','us-east','us-west','us-central','canada','europe','asia','middle-east','japan','hongkong','taiwan','thailand','australia','newzealand','africa-live','latam-live','europe-live']);
const US_CCTV_REGION: Record<string, string> = {
  kentucky:'us-east', ky:'us-east', ohio:'us-east', virginia:'us-east', 'west virginia':'us-east',
  pennsylvania:'us-east', 'new york':'us-east', maryland:'us-east', delaware:'us-east', 'new jersey':'us-east',
  connecticut:'us-east', massachusetts:'us-east', vermont:'us-east', maine:'us-east', 'new hampshire':'us-east',
  'rhode island':'us-east', 'north carolina':'us-east', 'south carolina':'us-east', georgia:'us-east', florida:'us-east',
  tennessee:'us-east', alabama:'us-east', mississippi:'us-east',
  texas:'us-central', oklahoma:'us-central', kansas:'us-central', nebraska:'us-central', missouri:'us-central',
  iowa:'us-central', minnesota:'us-central', wisconsin:'us-central', illinois:'us-central', indiana:'us-central',
  michigan:'us-central', arkansas:'us-central', louisiana:'us-central', 'north dakota':'us-central', 'south dakota':'us-central',
  california:'us-west', oregon:'us-west', washington:'us-west', nevada:'us-west', idaho:'us-west', montana:'us-west',
  wyoming:'us-west', utah:'us-west', colorado:'us-west', 'new mexico':'us-west', alaska:'us-west', hawaii:'us-west',
};
// UK CITIES → the provider's 'uk' CCTV region. "Show me a live feed of London" asked the provider for a
// region called "london", which does not exist, and failed NO_CAMERAS_FOUND_FOR_LONDON although the
// 'uk' feed carries hundreds of TfL JamCams tagged city:"London". The city is the REQUESTED region
// (what the answer is filtered to); 'uk' is the PROVIDER region (what is fetched).
const UK_CCTV_CITY: Record<string, string> = {
  london:'uk', 'greater london':'uk', 'central london':'uk', 'city of london':'uk', manchester:'uk', birmingham:'uk',
  glasgow:'uk', edinburgh:'uk', liverpool:'uk', leeds:'uk', bristol:'uk', sheffield:'uk', newcastle:'uk',
  nottingham:'uk', leicester:'uk', cardiff:'uk', belfast:'uk', southampton:'uk', brighton:'uk', oxford:'uk', cambridge:'uk',
  'united kingdom':'uk', britain:'uk', 'great britain':'uk',
};
// The whole-country names ARE the provider region — no city filter is applied for them.
const UK_WHOLE_COUNTRY = new Set(['united kingdom','britain','great britain']);
/** Camera bounding boxes [minLat, maxLat, minLng, maxLng] for cities whose feed rows may lack a city tag. */
const CCTV_CITY_BBOX: Record<string, [number, number, number, number]> = {
  london:[51.28, 51.70, -0.52, 0.34], 'greater london':[51.28, 51.70, -0.52, 0.34],
  'central london':[51.48, 51.54, -0.20, -0.04], 'city of london':[51.50, 51.53, -0.12, -0.07],
  manchester:[53.34, 53.57, -2.40, -2.10], birmingham:[52.38, 52.61, -2.03, -1.73],
  glasgow:[55.78, 55.93, -4.40, -4.07], edinburgh:[55.88, 56.00, -3.33, -3.08],
  liverpool:[53.33, 53.49, -3.02, -2.82], leeds:[53.70, 53.90, -1.70, -1.40], bristol:[51.40, 51.54, -2.72, -2.51],
};
/** The provider region a requested place is served from (itself when it IS a provider region). */
function cctvProviderRegionFor(requested: string): string {
  if (CCTV_REGIONS.has(requested)) return requested;
  if (UK_WHOLE_COUNTRY.has(requested)) return 'uk';
  return US_CCTV_REGION[requested] ?? UK_CCTV_CITY[requested] ?? requested;
}
const CACHE_TTL_MS = 2 * 60_000;
const cache = new Map<string, { expiresAt: number; observation: OsirisObservation; views: OsirisEvidenceView[] }>();
type Invoker = typeof invokeCapabilitySkill;

const EVIDENCE_ITEM_CAP = 12;
function unique<T>(values: T[]): T[] { return [...new Set(values)]; }
function finite(value: unknown): number | null { const n = Number(value); return Number.isFinite(n) ? n : null; }
/** USGS earthquake `time` is epoch-ms; normalise to ISO, rejecting non-finite / invalid dates. */
function isoFromEpoch(value: unknown): string | null { const n = Number(value); if (!Number.isFinite(n)) return null; const d = new Date(n); return Number.isNaN(d.getTime()) ? null : d.toISOString(); }
/** Parse an already-string timestamp (news publish time is ISO) to a canonical ISO string. */
function isoFromDate(value: unknown): string | null { const t = Date.parse(String(value ?? '')); return Number.isFinite(t) ? new Date(t).toISOString() : null; }
function short(value: unknown, limit = 150): string { return String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit); }
function rows(value: unknown, key: string): any[] { const candidate = (value as any)?.[key]; if (!Array.isArray(candidate)) throw new Error(`OSIRIS_${key.toUpperCase()}_SHAPE_INVALID`); return candidate; }
function httpsUrl(...values: unknown[]): string | null {
  for (const value of values) {
    const text = String(value ?? '').trim();
    try { const url = new URL(text); if (url.protocol === 'https:') return url.toString(); } catch { /* not a URL */ }
  }
  return null;
}
function evidenceViews(operation: OsirisOperation, response: unknown, fetchedAt: string): OsirisEvidenceView[] {
  const value = response as any;
  if (operation === 'regional-cctv-directory') {
    return rows(value, 'cameras').slice(0, 12).map((camera, index) => {
      const previewUrl = httpsUrl(camera?.previewUrl, camera?.preview_url, camera?.thumbnail, camera?.image, camera?.snapshot, camera?.feed_url);
      const liveUrl = httpsUrl(camera?.streamUrl, camera?.stream_url, camera?.embedUrl, camera?.embed_url, camera?.external_url, camera?.url, camera?.feed);
      return {
        id:`osiris-camera-${index + 1}`, operation,
        label:short(camera?.name ?? camera?.title ?? camera?.location ?? `Camera ${index + 1}`, 120),
        sourceUrl:liveUrl ?? ENDPOINTS[operation], liveUrl, previewUrl, observedAt:fetchedAt,
        status:previewUrl ? 'PREVIEW' : liveUrl ? 'LIVE_LINK' : 'METADATA_ONLY',
        claimLimit:previewUrl || liveUrl
          ? 'The visible frame is an observation. OCR-derived signs or prices require a legible timestamped capture before citation.'
          : 'OSIRIS returned a directory record, not viewable camera pixels; no visual claim is established.',
        lat:finite(camera?.lat ?? camera?.latitude), lng:finite(camera?.lng ?? camera?.lon ?? camera?.longitude),
        place:short(camera?.city ?? camera?.source ?? camera?.country, 80) || null,
      };
    });
  }
  if (operation === 'earthquakes') {
    const views = rows(value, 'earthquakes').slice(0, EVIDENCE_ITEM_CAP).map((quake, index): OsirisEvidenceView => {
      const liveUrl = httpsUrl(quake?.url);
      const magnitude = finite(quake?.magnitude);
      const place = short(quake?.place, 90) || null;
      return {
        id:`osiris-earthquake-${index + 1}`, operation,
        label:short(`${magnitude !== null ? `M${magnitude.toFixed(1)} ` : ''}${place ?? `Earthquake ${index + 1}`}`, 120),
        sourceUrl:liveUrl ?? ENDPOINTS[operation], liveUrl, previewUrl:null, observedAt:fetchedAt,
        status:liveUrl ? 'LIVE_LINK' : 'METADATA_ONLY',
        claimLimit:'USGS seismic reading surfaced via OSIRIS; magnitude, place and coordinates are the upstream record, not an independently confirmed impact assessment.',
        lat:finite(quake?.lat ?? quake?.latitude), lng:finite(quake?.lng ?? quake?.lon ?? quake?.longitude), place,
        itemTime:isoFromEpoch(quake?.time),
      };
    });
    return views.length ? views : metadataOnlyView(operation, fetchedAt);
  }
  if (operation === 'global-incidents') {
    const views = rows(value, 'events').slice(0, EVIDENCE_ITEM_CAP).map((event, index): OsirisEvidenceView => {
      const liveUrl = httpsUrl(event?.url, event?.link);
      return {
        id:`osiris-incident-${index + 1}`, operation,
        label:short(event?.name ?? event?.title ?? `Incident ${index + 1}`, 130),
        sourceUrl:liveUrl ?? ENDPOINTS[operation], liveUrl, previewUrl:null, observedAt:fetchedAt,
        status:liveUrl ? 'LIVE_LINK' : 'METADATA_ONLY',
        claimLimit:'GDACS alert surfaced via OSIRIS; the linked report is the authority. Severity and human impact require reading it before citation.',
        lat:finite(event?.lat ?? event?.latitude), lng:finite(event?.lng ?? event?.lon ?? event?.longitude),
        place:short(event?.country ?? event?.place, 80) || null,
        itemTime:isoFromDate(event?.date ?? event?.time ?? event?.published),
      };
    });
    return views.length ? views : metadataOnlyView(operation, fetchedAt);
  }
  if (operation === 'maritime') {
    const ships = rows(value, 'ships').map((ship, index): OsirisEvidenceView => {
      const liveUrl = httpsUrl(ship?.url);
      return {
        id:`osiris-ship-${index + 1}`, operation,
        label:short(ship?.name ?? ship?.callsign ?? ship?.mmsi ?? `Vessel ${index + 1}`, 90),
        sourceUrl:liveUrl ?? ENDPOINTS[operation], liveUrl, previewUrl:null, observedAt:fetchedAt,
        status:liveUrl ? 'LIVE_LINK' : 'METADATA_ONLY',
        claimLimit:'Live vessel position from the OSIRIS maritime feed; a single AIS ping is a moment-in-time observation, not a confirmed course or cargo.',
        lat:finite(ship?.lat ?? ship?.latitude), lng:finite(ship?.lng ?? ship?.lon ?? ship?.longitude),
        place:short(ship?.destination ?? ship?.country ?? ship?.flag, 80) || null,
        itemTime:isoFromDate(ship?.timestamp ?? ship?.last_seen),
      };
    });
    const chokepoints = rows(value, 'chokepoints').map((choke, index): OsirisEvidenceView => ({
      id:`osiris-chokepoint-${index + 1}`, operation,
      label:short(`${choke?.name ?? `Chokepoint ${index + 1}`}${choke?.risk ? ` (${short(choke.risk, 20)} risk)` : ''}`, 110),
      sourceUrl:ENDPOINTS[operation], liveUrl:null, previewUrl:null, observedAt:fetchedAt, status:'METADATA_ONLY',
      claimLimit:'Chokepoint metadata is static reference geography with an aggregator risk label; it is not a live vessel count or an incident confirmation.',
      lat:finite(choke?.lat ?? choke?.latitude), lng:finite(choke?.lng ?? choke?.lon ?? choke?.longitude),
      place:short(choke?.traffic, 80) || null, itemTime:null,
    }));
    const ports = rows(value, 'ports').map((port, index): OsirisEvidenceView => ({
      id:`osiris-port-${index + 1}`, operation,
      label:short(`${port?.name ?? `Port ${index + 1}`}${port?.congestion ? ` (${short(port.congestion, 20)})` : ''}`, 110),
      sourceUrl:ENDPOINTS[operation], liveUrl:null, previewUrl:null, observedAt:fetchedAt, status:'METADATA_ONLY',
      claimLimit:'Port metadata is static reference geography, not a live vessel position; congestion and dwell are the aggregator labels, not a confirmed queue.',
      lat:finite(port?.lat ?? port?.latitude), lng:finite(port?.lng ?? port?.lon ?? port?.longitude),
      place:short(port?.country, 80) || null, itemTime:null,
    }));
    // Live vessel pings first, then strategic chokepoints, then ports — the most actionable items win the cap.
    const views = [...ships, ...chokepoints, ...ports].slice(0, EVIDENCE_ITEM_CAP);
    return views.length ? views : metadataOnlyView(operation, fetchedAt);
  }
  if (operation === 'submarine-cables') {
    const views = rows(value, 'features').slice(0, EVIDENCE_ITEM_CAP).map((feature, index): OsirisEvidenceView => {
      const props = feature?.properties ?? {};
      const point = Array.isArray(props?.coordinates) ? props.coordinates : [];
      const lengthKm = finite(props?.length_km);
      return {
        id:`osiris-cable-${index + 1}`, operation,
        label:short(`${props?.name ?? props?.id ?? `Cable ${index + 1}`}${lengthKm !== null ? ` (${Math.round(lengthKm)} km)` : ''}`, 110),
        sourceUrl:ENDPOINTS[operation], liveUrl:null, previewUrl:null, observedAt:fetchedAt, status:'METADATA_ONLY',
        claimLimit:'Reference cable geography with no upstream as-of timestamp; a route line is not a live outage, cut or status signal.',
        // GeoJSON representative point is [lng, lat].
        lat:finite(point[1]), lng:finite(point[0]), place:null, itemTime:null,
      };
    });
    return views.length ? views : metadataOnlyView(operation, fetchedAt);
  }
  if (operation === 'news') {
    const views = parseOsirisNewsItems(value).slice(0, EVIDENCE_ITEM_CAP).map((item, index): OsirisEvidenceView => {
      const liveUrl = httpsUrl(item.url);
      return {
        id:`osiris-news-${index + 1}`, operation,
        label:short(item.title, 130),
        sourceUrl:liveUrl ?? ENDPOINTS[operation], liveUrl, previewUrl:null, observedAt:fetchedAt,
        status:liveUrl ? 'LIVE_LINK' : 'METADATA_ONLY',
        claimLimit:'OSIRIS surfaced this OSINT record; the linked page is untrusted until fetched, relevance-filtered and independently corroborated.',
        lat:finite(item.lat), lng:finite(item.lng), place:item.source ?? null,
        itemTime:item.publishedAt ?? null,
      };
    });
    return views.length ? views : metadataOnlyView(operation, fetchedAt);
  }
  if (operation === 'live-news-directory') {
    const views = rows(value, 'feeds').slice(0, EVIDENCE_ITEM_CAP).map((feed, index): OsirisEvidenceView => {
      const liveUrl = httpsUrl(feed?.url, feed?.stream_url, feed?.embedUrl, feed?.embed_url);
      const city = short(feed?.city, 60), country = short(feed?.country, 40);
      return {
        id:`osiris-feed-${index + 1}`, operation,
        label:short(feed?.name ?? feed?.title ?? feed?.id ?? `Feed ${index + 1}`, 110),
        sourceUrl:liveUrl ?? ENDPOINTS[operation], liveUrl, previewUrl:null, observedAt:fetchedAt,
        status:liveUrl ? 'LIVE_LINK' : 'METADATA_ONLY',
        claimLimit:'A live-news viewing link surfaced by OSIRIS; its stream content was not watched or fact-checked.',
        lat:finite(feed?.lat ?? feed?.latitude), lng:finite(feed?.lng ?? feed?.lon ?? feed?.longitude),
        place:short([city, country].filter(Boolean).join(', '), 80) || null, itemTime:null,
      };
    });
    return views.length ? views : metadataOnlyView(operation, fetchedAt);
  }
  if (operation === 'fires') {
    const views = rows(value, 'fires').slice(0, EVIDENCE_ITEM_CAP).map((fire, index): OsirisEvidenceView => {
      const frp = finite(fire?.frp);
      // FIRMS carries date + a HHMM `time` string; join them and only keep a timestamp the parser accepts.
      const stamp = [short(fire?.date, 20), short(fire?.time, 12)].filter(Boolean).join(' ').trim();
      return {
        id:`osiris-fire-${index + 1}`, operation,
        label:short(`Active fire · FRP ${frp !== null ? frp : 'unknown'}`, 90),
        sourceUrl:ENDPOINTS[operation], liveUrl:null, previewUrl:null, observedAt:fetchedAt, status:'METADATA_ONLY',
        claimLimit:'NASA FIRMS thermal-anomaly detection surfaced via OSIRIS; a satellite hotspot is an unverified observation, not a confirmed active wildfire, its cause or its impact.',
        lat:finite(fire?.lat ?? fire?.latitude), lng:finite(fire?.lng ?? fire?.lon ?? fire?.longitude),
        place:short(fire?.type, 40) || null, itemTime:stamp ? isoFromDate(stamp) : null,
      };
    });
    return views.length ? views : metadataOnlyView(operation, fetchedAt);
  }
  if (operation === 'flights') {
    const views = rows(value, 'commercial_flights').slice(0, EVIDENCE_ITEM_CAP).map((flight, index): OsirisEvidenceView => ({
      id:`osiris-flight-${index + 1}`, operation,
      label:short(`${flight?.callsign || flight?.registration || flight?.icao24 || `Flight ${index + 1}`} · ${flight?.model || flight?.category || 'aircraft'}`, 90),
      // No per-flight source page exists upstream; a position ping is metadata only.
      sourceUrl:ENDPOINTS[operation], liveUrl:null, previewUrl:null, observedAt:fetchedAt, status:'METADATA_ONLY',
      claimLimit:'ADS-B flight position surfaced via OSIRIS; a single ping is a moment-in-time observation, not a confirmed flight plan, route or destination.',
      lat:finite(flight?.lat ?? flight?.latitude), lng:finite(flight?.lng ?? flight?.lon ?? flight?.longitude),
      place:short(flight?.airline_code, 40) || null, itemTime:null,
    }));
    return views.length ? views : metadataOnlyView(operation, fetchedAt);
  }
  if (operation === 'satellites') {
    const views = rows(value, 'satellites').slice(0, EVIDENCE_ITEM_CAP).map((sat, index): OsirisEvidenceView => ({
      id:`osiris-satellite-${index + 1}`, operation,
      label:short(`${sat?.name ?? `Satellite ${index + 1}`} · ${sat?.mission || sat?.category || 'orbital'}`, 90),
      sourceUrl:ENDPOINTS[operation], liveUrl:null, previewUrl:null, observedAt:fetchedAt, status:'METADATA_ONLY',
      claimLimit:'TLE-derived sub-satellite ground point surfaced via OSIRIS; a propagated orbital position is an estimate, not a confirmed real-time fix or an operational-status signal.',
      lat:finite(sat?.lat ?? sat?.latitude), lng:finite(sat?.lng ?? sat?.lon ?? sat?.longitude),
      place:short(sat?.noradId ? `NORAD ${sat.noradId}` : sat?.category, 40) || null, itemTime:null,
    }));
    return views.length ? views : metadataOnlyView(operation, fetchedAt);
  }
  if (operation === 'infrastructure') {
    const views = rows(value, 'infrastructure').slice(0, EVIDENCE_ITEM_CAP).map((site, index): OsirisEvidenceView => {
      const capacity = finite(site?.capacityMW);
      const reactors = finite(site?.reactors);
      return {
        id:`osiris-infrastructure-${index + 1}`, operation,
        label:short(`${site?.name ?? `Facility ${index + 1}`}${capacity !== null ? ` · ${capacity}MW` : ''}${reactors ? ` · ${reactors} reactors` : ''}`, 110),
        sourceUrl:ENDPOINTS[operation], liveUrl:null, previewUrl:null, observedAt:fetchedAt, status:'METADATA_ONLY',
        claimLimit:'Reference infrastructure record (location, capacity, owner, status label) surfaced via OSIRIS; static facility metadata is not a live operational-status, outage or damage confirmation.',
        lat:finite(site?.lat ?? site?.latitude), lng:finite(site?.lng ?? site?.lon ?? site?.longitude),
        place:short([short(site?.city, 40), short(site?.country, 40)].filter(Boolean).join(', '), 80) || null, itemTime:null,
      };
    });
    return views.length ? views : metadataOnlyView(operation, fetchedAt);
  }
  if (operation === 'malware') {
    const views = rows(value, 'threats').slice(0, EVIDENCE_ITEM_CAP).map((threat, index): OsirisEvidenceView => {
      // urlhaus records carry an https `reference`; use it as the live source when present, else metadata only.
      const liveUrl = httpsUrl(threat?.reference, threat?.url);
      return {
        id:`osiris-malware-${index + 1}`, operation,
        label:short(`${threat?.malware || threat?.threat_type || `Indicator ${index + 1}`} · ${threat?.city || threat?.country || 'unknown location'}`, 90),
        sourceUrl:liveUrl ?? ENDPOINTS[operation], liveUrl, previewUrl:null, observedAt:fetchedAt,
        status:liveUrl ? 'LIVE_LINK' : 'METADATA_ONLY',
        claimLimit:'Threat-intel indicator (infected host / C2 / malware URL) surfaced via OSIRIS; an IP-geolocated indicator is an unverified observation, not a confirmed compromise, active campaign or attribution.',
        lat:finite(threat?.lat ?? threat?.latitude), lng:finite(threat?.lng ?? threat?.lon ?? threat?.longitude),
        place:short([short(threat?.city, 40), short(threat?.country, 40)].filter(Boolean).join(', '), 80) || null,
        itemTime:isoFromDate(threat?.last_seen ?? threat?.first_seen),
      };
    });
    return views.length ? views : metadataOnlyView(operation, fetchedAt);
  }
  if (operation === 'cyber-attacks') {
    const views = rows(value, 'attacks').slice(0, EVIDENCE_ITEM_CAP).map((attack, index): OsirisEvidenceView => ({
      id:`osiris-cyber-attack-${index + 1}`, operation,
      label:short(`${attack?.malware ?? `Attack ${index + 1}`} → ${attack?.target_country ?? 'unknown'}${attack?.severity !== undefined && attack?.severity !== null ? ` · ${short(attack.severity, 20)}` : ''}`, 110),
      sourceUrl:ENDPOINTS[operation], liveUrl:null, previewUrl:null, observedAt:fetchedAt, status:'METADATA_ONLY',
      claimLimit:'Attack-map event (source→target arc) surfaced via OSIRIS; a visualized attack flow is an unverified observation feed, not a confirmed intrusion, breach or successful compromise.',
      // Anchor on the TARGET (dst) coordinates — that is the location the event is asserted against.
      lat:finite(attack?.dst_lat), lng:finite(attack?.dst_lng),
      place:short(attack?.target_country, 60) || null, itemTime:null,
    }));
    return views.length ? views : metadataOnlyView(operation, fetchedAt);
  }
  return metadataOnlyView(operation, fetchedAt);
}
/** Today's single structured-observation square, kept byte-for-byte for the empty-upstream fallback. */
function metadataOnlyView(operation: OsirisOperation, fetchedAt: string): OsirisEvidenceView[] {
  return [{
    id:`osiris-${operation}`, operation, label:operation.replaceAll('-', ' '), sourceUrl:ENDPOINTS[operation],
    liveUrl:null, previewUrl:null, observedAt:fetchedAt, status:'METADATA_ONLY',
    claimLimit:'This square represents the structured OSIRIS observation used in the answer; independent corroboration is still required for a conclusion.',
    lat:null, lng:null, place:null,
  }];
}
function osirisDisplayUrl(operations: OsirisOperation[]): string {
  const layers = new Set<string>();
  for (const operation of operations) {
    if (operation === 'maritime') ['maritime','sdk_sea','sdk_naval'].forEach((item)=>layers.add(item));
    if (operation === 'regional-cctv-directory') ['cctv','cctv_previews'].forEach((item)=>layers.add(item));
    if (operation === 'live-news-directory' || operation === 'news') layers.add('live_news');
    if (operation === 'earthquakes') layers.add('earthquakes');
    if (operation === 'global-incidents') layers.add('global_incidents');
    if (operation === 'submarine-cables') layers.add('cables');
  }
  return `https://osirisai.live/?layers=${[...layers].join(',')}`;
}

export function parseOsirisResearch(text: string): OsirisResearchPlan | null {
  if (/\b(?:delete|edit|post|publish|upload|ingest|control|track a person|facial recognition)\b/i.test(text)) return null;
  const geographicLiveView = parseOsirisLiveViewIntent(text);
  if (geographicLiveView) {
    const requested = geographicLiveView.place;
    const provider = cctvProviderRegionFor(requested);
    return {
      operations:['regional-cctv-directory'],
      cctvRegion:requested,
      ...(provider !== requested ? { cctvProviderRegion:provider } : {}),
    };
  }
  const explicit = /\bosiris\b/i.test(text) && /\b(?:use|check|read|show|summari[sz]e|brief|research|map|find|look)\b/i.test(text);
  const topical = /\b(?:current|live|latest|recent|today|now|this week|last week)\b/i.test(text)
    && /\b(?:news|headlines?|earthquakes?|global incidents?|disasters?|maritime|ships?|ports?|chokepoints?|submarine cables?|undersea cables?|cctv|traffic cameras?|fires?|wildfires?|blazes?|hotspots?|flights?|aircraft|planes?|aviation|air traffic|satellites?|orbital|orbit|spacecraft|infrastructure|power (?:plant|grid)s?|grid|reactors?|nuclear|substations?|utilit(?:y|ies)|malware|botnets?|c2|threat feed|infected hosts?|cyber ?attacks?|ddos|intrusions?|breach(?:es)?)\b/i.test(text);
  if (!explicit && !topical) return null;
  const operations: OsirisOperation[] = [];
  if (/\bearthquakes?|seismic\b/i.test(text)) operations.push('earthquakes');
  if (/\bglobal incidents?|disasters?|conflicts?|gdacs\b/i.test(text)) operations.push('global-incidents');
  if (/\bmaritime|ships?|ports?|chokepoints?|naval|sea lanes?\b/i.test(text)) operations.push('maritime');
  if (/\b(?:submarine|undersea|internet) cables?\b|\bcables?\b/i.test(text)) operations.push('submarine-cables');
  if (/\bnews|headlines?|current events?\b/i.test(text)) operations.push('news');
  if (/\bnews streams?|news feeds?|broadcast streams?|watch live news\b/i.test(text)) operations.push('live-news-directory');
  if (/\bcctv|traffic cameras?|public cameras?\b/i.test(text)) operations.push('regional-cctv-directory');
  if (/\b(?:fires?|wildfires?|blazes?|hotspots?)\b/i.test(text)) operations.push('fires');
  if (/\b(?:flights?|aircraft|planes?|aviation|air traffic)\b/i.test(text)) operations.push('flights');
  if (/\b(?:satellites?|orbital|orbit|spacecraft)\b/i.test(text)) operations.push('satellites');
  if (/\b(?:infrastructure|power (?:plant|grid)s?|grid|reactors?|nuclear|substations?|utilit(?:y|ies))\b/i.test(text)) operations.push('infrastructure');
  if (/\b(?:malware|botnets?|c2|threat feed|infected hosts?)\b/i.test(text)) operations.push('malware');
  if (/\b(?:cyber ?attacks?|ddos|intrusions?|breach(?:es)?)\b/i.test(text)) operations.push('cyber-attacks');
  if (!operations.length) operations.push('news', 'global-incidents', 'maritime');
  // News-only questions must continue through the full research lane, where
  // OSIRIS discovery is combined with independent search, linked-page reads and
  // the knowledge-base comparison. Returning a direct OSIRIS summary here would
  // bypass every one of those checks.
  if (operations.length===1&&operations[0]==='news') return null;
  const knownRegion = [...CCTV_REGIONS].find(item => new RegExp(`\\b${item.replace('-', '[ -]')}\\b`, 'i').test(text));
  const stateRegion = Object.keys(US_CCTV_REGION).find(item => new RegExp(`\\b${item}\\b`, 'i').test(text));
  const ukCity = Object.keys(UK_CCTV_CITY).sort((a, b) => b.length - a.length).find(item => new RegExp(`\\b${item}\\b`, 'i').test(text));
  const region = knownRegion ?? stateRegion ?? ukCity;
  const providerRegion = region ? cctvProviderRegionFor(region) : undefined;
  return { operations: unique(operations).slice(0, 3), ...(region ? { cctvRegion:region, ...(providerRegion && providerRegion !== region ? { cctvProviderRegion:providerRegion } : {}) } : {}) };
}

function filterCctvResponse(response: unknown, requestedRegion: string, providerRegion: string): unknown {
  if (requestedRegion === providerRegion) return response;
  if (UK_WHOLE_COUNTRY.has(requestedRegion) && providerRegion === 'uk') return { ...(response as object), requestedRegion };
  const value = response as any;
  const regionAliases = requestedRegion === 'kentucky' ? ['kentucky', 'covington', '\"ky\"']
    : /^(?:greater|central|city of) london$/.test(requestedRegion) ? ['london'] : [requestedRegion];
  const bbox = CCTV_CITY_BBOX[requestedRegion];
  const cameras = rows(value, 'cameras').filter((camera) => {
    const searchable = JSON.stringify(camera).toLowerCase();
    if (regionAliases.some((alias) => searchable.includes(alias))) {
      // A named sub-area ("central london") narrows further by its box when the row has coordinates.
      if (!bbox || !/^(?:central|city of) london$/.test(requestedRegion)) return true;
    }
    // A row with no city tag (or a sub-area) is kept only when its coordinates fall inside the city's box.
    if (!bbox) return false;
    const lat = finite(camera?.lat ?? camera?.latitude);
    const lng = finite(camera?.lng ?? camera?.lon ?? camera?.longitude);
    return lat !== null && lng !== null && lat >= bbox[0] && lat <= bbox[1] && lng >= bbox[2] && lng <= bbox[3];
  });
  return { ...value, cameras, total:cameras.length, requestedRegion };
}

export function ensureOsirisLiveSkill(tenantId: string) {
  const manifest = osirisLiveIntelligenceManifest(tenantId);
  const existing = listCapabilitySkills(tenantId).find(item => item.status === 'REGISTERED' && item.integrityValid && canonicalJson(item.manifest) === canonicalJson(manifest));
  if (existing) return existing;
  const generated = generateCapabilitySkill(tenantId, manifest);
  return registerCapabilitySkill(tenantId, generated.id, true);
}

function summarize(operation: OsirisOperation, response: unknown, fetchedAt: string): Omit<OsirisObservation, 'cached'|'invocationId'> {
  const value = response as any;
  const asOf = typeof value?.timestamp === 'string' ? value.timestamp : null;
  if (operation === 'earthquakes') {
    const items = rows(value, 'earthquakes');
    const top = [...items].sort((a,b)=>(finite(b?.magnitude)??0)-(finite(a?.magnitude)??0)).slice(0,3)
      .map(item => `M${finite(item?.magnitude)?.toFixed(1) ?? '?'} ${short(item?.place, 90)}`).join('; ');
    return { operation, endpoint:ENDPOINTS[operation], fetchedAt, asOf, confidence:0.72, sourceFamily:'USGS via OSIRIS', summary:`${items.length} earthquakes in the returned window. Strongest shown: ${top || 'none listed'}.` };
  }
  if (operation === 'global-incidents') {
    const items = rows(value, 'events'); const top = items.slice(0,4).map(item=>short(item?.name,130)).filter(Boolean).join('; ');
    return { operation, endpoint:ENDPOINTS[operation], fetchedAt, asOf, confidence:0.60, sourceFamily:short(value?.source,60)||'GDACS via OSIRIS', summary:`${items.length} incident records returned. Latest listed: ${top || 'none listed'}.` };
  }
  if (operation === 'maritime') {
    const ports=rows(value,'ports'), chokepoints=rows(value,'chokepoints'), ships=rows(value,'ships');
    const strained=ports.filter(item=>String(item?.congestion).toUpperCase()!=='NORMAL').slice(0,4).map(item=>`${short(item?.name,45)} (${short(item?.congestion,25)})`).join(', ');
    return { operation, endpoint:ENDPOINTS[operation], fetchedAt, asOf, confidence:ships.length?0.55:0.42, sourceFamily:'OSIRIS maritime aggregation', summary:`${ports.length} ports, ${chokepoints.length} chokepoints and ${ships.length} live ship records returned.${strained?` Flagged ports: ${strained}.`:''} Static port metadata is not a live vessel position.` };
  }
  if (operation === 'submarine-cables') {
    const features=rows(value,'features');
    return { operation, endpoint:ENDPOINTS[operation], fetchedAt, asOf:null, confidence:0.45, sourceFamily:'OSIRIS cable dataset', summary:`${features.length} cable features returned. The dataset has no upstream as-of timestamp, so it is reference geography rather than live status.` };
  }
  if (operation === 'news') {
    const items=parseOsirisNewsItems(value);
    const top=items.slice(0,4).map(item=>item.title).join('; ');
    return { operation, endpoint:ENDPOINTS[operation], fetchedAt, asOf, confidence:items.length?0.48:0.20, sourceFamily:'OSIRIS OSINT news aggregation', summary:`${items.length} OSINT news records returned.${top?` Latest listed: ${top}.`:''} Linked records still require subject filtering, page reads and independent corroboration.` };
  }
  if (operation === 'live-news-directory') {
    const feeds=rows(value,'feeds');
    return { operation, endpoint:ENDPOINTS[operation], fetchedAt, asOf, confidence:0.35, sourceFamily:'OSIRIS stream directory', summary:`${feeds.length} live-news links returned. These links are viewing sources; their content was not watched or fact-checked.` };
  }
  if (operation === 'fires') {
    const items=rows(value,'fires');
    const hottest=[...items].sort((a,b)=>(finite(b?.frp)??0)-(finite(a?.frp)??0)).slice(0,3).map(item=>`FRP ${finite(item?.frp)??'?'} @ ${finite(item?.lat)??'?'},${finite(item?.lng)??'?'}`).join('; ');
    return { operation, endpoint:ENDPOINTS[operation], fetchedAt, asOf, confidence:0.50, sourceFamily:'NASA FIRMS via OSIRIS', summary:`${items.length} active fire detections returned.${hottest?` Highest radiative power: ${hottest}.`:''} Each is an unverified satellite thermal anomaly, not a confirmed active wildfire.` };
  }
  if (operation === 'flights') {
    const items=rows(value,'commercial_flights');
    const top=items.slice(0,4).map(item=>short(item?.callsign||item?.registration||item?.icao24,20)).filter(Boolean).join(', ');
    return { operation, endpoint:ENDPOINTS[operation], fetchedAt, asOf, confidence:0.60, sourceFamily:'OSIRIS flight-tracking aggregation', summary:`${items.length} commercial flight positions returned.${top?` Listed: ${top}.`:''} Each is a moment-in-time ADS-B ping, not a confirmed flight plan.` };
  }
  if (operation === 'satellites') {
    const items=rows(value,'satellites');
    const top=items.slice(0,4).map(item=>short(item?.name,30)).filter(Boolean).join(', ');
    return { operation, endpoint:ENDPOINTS[operation], fetchedAt, asOf, confidence:0.60, sourceFamily:'OSIRIS satellite tracking', summary:`${items.length} satellite ground-track positions returned.${top?` Listed: ${top}.`:''} Positions are propagated orbital estimates, not confirmed real-time fixes.` };
  }
  if (operation === 'infrastructure') {
    const items=rows(value,'infrastructure');
    const flagged=items.filter(item=>!/^operational$/i.test(String(item?.status??''))).slice(0,4).map(item=>`${short(item?.name,40)} (${short(item?.status,30)})`).join(', ');
    return { operation, endpoint:ENDPOINTS[operation], fetchedAt, asOf, confidence:0.55, sourceFamily:'OSIRIS infrastructure dataset', summary:`${items.length} infrastructure records returned.${flagged?` Non-operational status flagged: ${flagged}.`:''} This is static reference metadata, not a live operational-status signal.` };
  }
  if (operation === 'malware') {
    const items=rows(value,'threats');
    const top=items.slice(0,4).map(item=>short(item?.malware||item?.threat_type,30)).filter(Boolean).join(', ');
    return { operation, endpoint:ENDPOINTS[operation], fetchedAt, asOf, confidence:0.50, sourceFamily:'OSIRIS threat-intel feed', summary:`${items.length} threat-intel indicators returned.${top?` Families listed: ${top}.`:''} Each is an unverified IP-geolocated indicator, not a confirmed compromise or attribution.` };
  }
  if (operation === 'cyber-attacks') {
    const items=rows(value,'attacks');
    const top=items.slice(0,4).map(item=>`${short(item?.malware,20)}→${short(item?.target_country,10)}`).filter(Boolean).join(', ');
    return { operation, endpoint:ENDPOINTS[operation], fetchedAt, asOf, confidence:0.50, sourceFamily:'OSIRIS attack-map feed', summary:`${items.length} attack-map events returned.${top?` Listed: ${top}.`:''} An attack arc is a visualized, unverified observation feed, not a confirmed intrusion or breach.` };
  }
  const cameras=rows(value,'cameras');
  return { operation, endpoint:ENDPOINTS[operation], fetchedAt, asOf, confidence:0.30, sourceFamily:'OSIRIS public-camera directory', summary:`${cameras.length} public-camera listings returned. Availability and what each camera currently shows were not verified.` };
}

// Each upstream read gets its own deadline. A first-of-session regional CCTV directory download stalled
// with no bound (2026-09-27 02:25, "show me a live feed of london"), the route retried the whole read, and
// the voice turn hit its 45s budget and died silently. A bounded miss answers honestly instead.
const OSIRIS_READ_DEADLINE_MS = Number(process.env.SOLOMON_OSIRIS_READ_MS) || 15_000;
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`TIMEOUT_${Math.round(ms / 1000)}S`)), ms); });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

export async function readOsirisLiveIntelligence(
  tenantId: string,
  plan: OsirisResearchPlan,
  invoke: Invoker = invokeCapabilitySkill,
  observer?: (update: { phase:'requested'|'observed'|'failed'; operation:OsirisOperation; observation?:OsirisObservation; views?:OsirisEvidenceView[]; failure?:string }) => void,
): Promise<OsirisResearchResult> {
  const selected = unique(plan.operations).slice(0, 3);
  if (!selected.length) throw new Error('OSIRIS_OPERATION_REQUIRED');
  const skill = listCapabilitySkills(tenantId).find(item => item.status === 'REGISTERED' && item.integrityValid && canonicalJson(item.manifest) === canonicalJson(osirisLiveIntelligenceManifest(tenantId)));
  if (!skill) throw new Error('OSIRIS_LIVE_SKILL_NOT_REGISTERED');
  const outcomes = await Promise.all(selected.map(async (operationId): Promise<{ observation?:OsirisObservation; views?:OsirisEvidenceView[]; failure?:string }> => {
    observer?.({ phase:'requested', operation:operationId });
    if (operationId === 'regional-cctv-directory' && !plan.cctvRegion) {
      const failure = 'regional-cctv-directory: name a supported region so Solomon does not download the 8 MB global camera directory';
      observer?.({ phase:'failed', operation:operationId, failure });
      return { failure };
    }
    const providerRegion = plan.cctvProviderRegion ?? plan.cctvRegion!;
    const query: Record<string,string|number|boolean> = operationId === 'regional-cctv-directory' ? { region: providerRegion } : {};
    const key = canonicalJson({ tenantId, operationId, query, requestedRegion:operationId === 'regional-cctv-directory' ? plan.cctvRegion : undefined });
    const saved = cache.get(key);
    if (saved && saved.expiresAt > Date.now()) {
      const observation = { ...saved.observation, cached:true };
      observer?.({ phase:'observed', operation:operationId, observation, views:saved.views });
      return { observation, views:saved.views };
    }
    try {
      const result = await withDeadline(invoke({ tenantId, skillId:skill.id, operationId, query }), OSIRIS_READ_DEADLINE_MS);
      if (result.state !== 'SUCCEEDED') throw Object.assign(new Error(`HTTP_${result.httpStatus}`), { invocationId:result.invocationId });
      const response = operationId === 'regional-cctv-directory'
        ? filterCctvResponse(result.response, plan.cctvRegion!, providerRegion)
        : result.response;
      if (operationId === 'regional-cctv-directory' && rows(response, 'cameras').length === 0) {
        throw Object.assign(new Error(`NO_CAMERAS_FOUND_FOR_${plan.cctvRegion!.replace(/[^a-z0-9]+/gi, '_').toUpperCase()}`), { invocationId:result.invocationId });
      }
      const observation: OsirisObservation = { ...summarize(operationId, response, new Date().toISOString()), cached:false, invocationId:result.invocationId };
      const views = evidenceViews(operationId, response, observation.fetchedAt);
      cache.set(key,{ expiresAt:Date.now()+CACHE_TTL_MS, observation, views });
      observer?.({ phase:'observed', operation:operationId, observation, views });
      return { observation, views };
    } catch (error) {
      const failure = `${operationId}: ${error instanceof Error ? error.message : 'unavailable'}`;
      observer?.({ phase:'failed', operation:operationId, failure });
      return { failure };
    }
  }));
  const observations = outcomes.flatMap(outcome=>outcome.observation?[outcome.observation]:[]);
  const views = outcomes.flatMap(outcome=>outcome.views ?? []);
  const failures = outcomes.flatMap(outcome=>outcome.failure?[outcome.failure]:[]);
  while (cache.size > 24) cache.delete(cache.keys().next().value as string);
  const confidence = observations.length ? Math.min(...observations.map(item=>item.confidence)) : 0;
  const sourceFamilies = unique(observations.map(item=>item.sourceFamily));
  const label = sourceFamilies.length > 1 ? `${sourceFamilies.length} upstream source families` : 'single source family';
  const summary = observations.length
    ? `OSIRIS on-demand brief (${label}; confidence ${Math.round(confidence*100)}%).\n${observations.map(item=>`• ${item.summary}\n  Source: ${item.endpoint} · fetched ${item.fetchedAt} · upstream as-of ${item.asOf ?? 'unknown'}${item.cached?' · cached':''}`).join('\n')}\nThese are read-only observations, not independently verified conclusions.${failures.length?`\nIncomplete: ${failures.join('; ')}.`:''}`
    : `I could not complete the live OSIRIS read (${failures.join('; ') || 'no usable observations returned'}). This is usually a transient upstream stall, not an absence of data — try again, widen the area, or pull local news/incidents instead.`;
  return { ok:observations.length>0, partial:failures.length>0, provider:'OSIRIS', readOnly:true, pollMode:'ON_DEMAND', observations, receipts:observations.map(item=>item.invocationId), sources:observations.map(item=>item.endpoint), confidence, summary, failures, requestedOperations:selected, displayUrl:osirisDisplayUrl(selected), evidenceViews:views };
}
