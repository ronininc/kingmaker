import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { getGeneratedMediaDir } from '../utils/runtime-paths.js';
import { canonicalJson } from '../utils/canonical-json.js';
import { listCapabilitySkills } from './capability-skill-registry.js';
import { invokeCapabilitySkill } from './capability-skill-executor.js';
import { NASA_IMAGERY_LAYER, NASA_IMAGERY_SKILL, nasaImageryManifest } from './nasa-imagery-manifest.js';
import { getNetworkPolicyMode } from './network-policy.js';
import { fetchLiveMap, type LiveMapResult } from './live-map-engine.js';
import { sharedConnectorPermissionGrantRuntime } from './connector-permission-grants.js';

import { displaySurfaceAttached } from './turn-feed.js';
export type SatelliteBounds = [number, number, number, number]; // west, south, east, north
export interface SatelliteRequest { tenantId: string; date?: string; bbox?: SatelliteBounds; location?: string; }
export interface SatelliteImage {
  imageUrl: string; imageryDate: string; retrievedAt: string; sourceUrl: string;
  attribution: string; bbox: SatelliteBounds; location: string; invocationId: string;
  cached: boolean; notice: string; sha256: string;
}
const NOTICE = 'Daily satellite imagery, not live video. Clouds and missing swaths may obscure the surface. Image date is the product day, not an exact capture time for every pixel. This image does not establish traffic or property ownership.';
const TTL = 10 * 60_000;
const inFlight = new Map<string, Promise<SatelliteImage>>();
type Invoker = typeof invokeCapabilitySkill;

export function latestImageryDate(xml: unknown): string {
  if (typeof xml !== 'string') throw new Error('NASA_AVAILABILITY_INVALID');
  const domain = /<Domain>([^<]+)<\/Domain>/.exec(xml)?.[1];
  const today = new Date().toISOString().slice(0, 10);
  const dates = (domain?.match(/\d{4}-\d{2}-\d{2}/g) ?? []).filter(date => date <= today).sort();
  if (!dates.length) throw new Error('NASA_AVAILABILITY_MISSING');
  return dates[dates.length - 1];
}

export function validateSatelliteRequest(request: SatelliteRequest): SatelliteBounds {
  if (request.date && (!/^\d{4}-\d{2}-\d{2}$/.test(request.date) || !Number.isFinite(Date.parse(request.date)) || new Date(request.date).toISOString().slice(0, 10) !== request.date || request.date > new Date().toISOString().slice(0, 10))) throw new Error('SATELLITE_DATE_INVALID');
  const bbox = request.bbox ?? [-180, -90, 180, 90];
  if (!Array.isArray(bbox) || bbox.length !== 4 || bbox.some(x => !Number.isFinite(x)) || bbox[0] < -180 || bbox[2] > 180 || bbox[1] < -90 || bbox[3] > 90 || bbox[0] >= bbox[2] || bbox[1] >= bbox[3]) throw new Error('SATELLITE_BOUNDS_INVALID');
  return bbox;
}

// Uses the same registered, permission-checked, audited invoker as any other skill.
// Cache is bounded to 32 small snapshots; no world downloads or background polling.
export async function acquireSatelliteImagery(request: SatelliteRequest, invoke: Invoker = invokeCapabilitySkill): Promise<SatelliteImage> {
  const bbox = validateSatelliteRequest(request);
  const skill = listCapabilitySkills(request.tenantId).find(s => s.manifest.name === NASA_IMAGERY_SKILL && s.status === 'REGISTERED' && s.integrityValid && canonicalJson(s.manifest) === canonicalJson(nasaImageryManifest(request.tenantId)));
  if (!skill) throw new Error('NASA_SATELLITE_SKILL_NOT_REGISTERED');
  const grant = sharedConnectorPermissionGrantRuntime.check({ tenantId: request.tenantId, connectorId: NASA_IMAGERY_SKILL, requestedScope: 'connector_read', consume: true });
  if (!grant.granted && grant.status !== 'none') throw new Error(`CONNECTOR_PERMISSION_${grant.status.toUpperCase()}`);
  const key = createHash('sha256').update(canonicalJson({ tenant: request.tenantId, date: request.date ?? 'latest', bbox })).digest('hex').slice(0, 24);
  const directory = getGeneratedMediaDir();
  const metadataPath = join(directory, `nasa-satellite-${key}.json`);
  let cached: SatelliteImage | undefined;
  try {
    const saved = JSON.parse(readFileSync(metadataPath, 'utf8')) as SatelliteImage;
    const filename = /^\/generated-media\/(nasa-satellite-(?:image-)?[a-f0-9]+\.png)$/.exec(saved.imageUrl)?.[1];
    const imagePath = filename ? join(directory, filename) : '';
    if (imagePath && existsSync(imagePath) && createHash('sha256').update(readFileSync(imagePath)).digest('hex') === saved.sha256) cached = { ...saved, cached: true };
  } catch { /* Missing/invalid cache must not be represented as imagery. */ }
  if (getNetworkPolicyMode() !== 'STANDARD') {
    if (cached) return { ...cached, notice: `Offline saved image. ${NOTICE}` };
    throw new Error('SATELLITE_OFFLINE_NO_SAVED_IMAGE');
  }
  if (cached && Date.now() - Date.parse(cached.retrievedAt) < TTL) return cached;
  if (inFlight.has(key)) return inFlight.get(key)!;
  if (inFlight.size >= 2) throw new Error('SATELLITE_BUSY_TRY_AGAIN');
  const task = (async () => {
    let date = request.date;
    if (!date) {
      const availability = await invoke({ tenantId: request.tenantId, skillId: skill.id, operationId: 'describe-availability', query: { SERVICE: 'WMTS', REQUEST: 'DescribeDomains', VERSION: '1.0.0', LAYER: NASA_IMAGERY_LAYER, TILEMATRIXSET: 'GoogleMapsCompatible_Level9' } });
      if (availability.state !== 'SUCCEEDED') throw new Error(`NASA_AVAILABILITY_HTTP_${availability.httpStatus}`);
      date = latestImageryDate(availability.response);
    }
    const result = await invoke({ tenantId: request.tenantId, skillId: skill.id, operationId: 'read-imagery', query: {
      SERVICE: 'WMS', REQUEST: 'GetMap', VERSION: '1.1.1', LAYERS: NASA_IMAGERY_LAYER,
      STYLES: '', FORMAT: 'image/png', TRANSPARENT: 'FALSE', SRS: 'EPSG:4326',
      BBOX: bbox.join(','), WIDTH: 1024, HEIGHT: 512, TIME: date,
    } });
    if (result.state !== 'SUCCEEDED') throw new Error(`NASA_IMAGERY_HTTP_${result.httpStatus}`);
    const body = result.response as { encoding?: string; contentType?: string; base64?: string };
    if (body?.encoding !== 'base64' || body.contentType !== 'image/png' || !body.base64 || body.base64.length > 2_700_000) throw new Error('NASA_IMAGE_RESPONSE_INVALID');
    const bytes = Buffer.from(body.base64, 'base64');
    if (bytes.length < 24 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || bytes.readUInt32BE(16) !== 1024 || bytes.readUInt32BE(20) !== 512) throw new Error('NASA_IMAGE_FORMAT_INVALID');
    const sourceUrl = `https://worldview.earthdata.nasa.gov/?l=${NASA_IMAGERY_LAYER}&t=${date}&v=${bbox.join(',')}`;
    // Immutable image URLs: refreshing the latest snapshot must never make an
    // older audit receipt silently display different pixels.
    const digest = createHash('sha256').update(bytes).digest('hex');
    const filename = `nasa-satellite-image-${digest}.png`;
    const image: SatelliteImage = { imageUrl: `/generated-media/${filename}`, imageryDate: date, retrievedAt: new Date().toISOString(), sourceUrl, attribution: 'NASA Worldview / NASA GIBS — NOAA-20 VIIRS', bbox, location: request.location || 'Global Earth', invocationId: result.invocationId, cached: false, notice: NOTICE, sha256: digest };
    writeFileSync(join(directory, filename), bytes, { mode: 0o600 });
    writeFileSync(metadataPath, JSON.stringify(image), { mode: 0o600 });
    const old = readdirSync(directory).filter(name => /^nasa-satellite-[a-f0-9]+\.json$/.test(name)).sort((a, b) => statSync(join(directory, b)).mtimeMs - statSync(join(directory, a)).mtimeMs).slice(32);
    for (const name of old) { try { unlinkSync(join(directory, name)); } catch { /* best effort cache eviction */ } }
    const retained = new Set(readdirSync(directory).filter(name => /^nasa-satellite-[a-f0-9]+\.json$/.test(name)).flatMap(name => {
      try { return [String(JSON.parse(readFileSync(join(directory, name), 'utf8')).imageUrl).split('/').pop()]; } catch { return []; }
    }));
    for (const name of readdirSync(directory).filter(name => /^nasa-satellite-(?:image-)?[a-f0-9]+\.png$/.test(name))) {
      if (!retained.has(name)) { try { unlinkSync(join(directory, name)); } catch { /* An evicted proof becomes unavailable, never different imagery. */ } }
    }
    return image;
  })();
  inFlight.set(key, task);
  try { return await task; }
  catch (error) { if (cached) return { ...cached, notice: `Refresh failed; showing saved image from ${cached.retrievedAt}. ${NOTICE}` }; throw error; }
  finally { inFlight.delete(key); }
}

export async function satelliteMapForCommand(tenantId: string, text: string): Promise<LiveMapResult> {
  const date = text.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
  let location = 'Global Earth';
  let bbox: SatelliteBounds | undefined;
  const place = text.match(/\b(?:imagery|images?|feed|view|map|photos?)\s+(?:of|over|for|in)\s+(.+?)(?:\s+(?:on|from)\s+\d{4}-\d{2}-\d{2}|[.!?]|$)/i)?.[1]?.trim();
  if (place && !/^(?:the\s+)?(?:world|earth|globe|planet)$/i.test(place)) {
    if (getNetworkPolicyMode() !== 'STANDARD') throw new Error('SATELLITE_PLACE_LOOKUP_REQUIRES_ONLINE_MODE');
    const resolved = await fetchLiveMap(`show map of ${place}`);
    const { latitude, longitude } = resolved.report;
    bbox = [Math.max(-180, longitude - 2), Math.max(-90, latitude - 1), Math.min(180, longitude + 2), Math.min(90, latitude + 1)];
    location = resolved.report.location;
  }
  const image = await acquireSatelliteImagery({ tenantId, date, bbox, location });
  const proofId = `nasa-gibs:${image.invocationId}`;
  const answer = `${image.cached ? 'Showing saved' : 'Retrieved'} NASA satellite imagery for ${location}, dated ${image.imageryDate}${displaySurfaceAttached() ? ', in your evidence box' : ''}. This is daily imagery, not a live camera; cloud cover and incomplete coverage may hide details.${image.notice.startsWith('Refresh failed') ? ' The refresh failed, so this is the last saved image.' : ''}`;
  return {
    answer,
    report: { kind: 'live-map', location, latitude: (image.bbox[1] + image.bbox[3]) / 2, longitude: (image.bbox[0] + image.bbox[2]) / 2, zoom: 0, maxZoom: 0, provider: 'NASA GIBS', sourceUrl: image.sourceUrl, embedUrl: image.imageUrl, proofId, observedAt: image.retrievedAt, layers: [{ id: 'satellite', label: 'NOAA-20 VIIRS daily imagery', visible: true }], satelliteImage: image },
    source: { title: `NASA satellite imagery — ${image.imageryDate}`, url: image.sourceUrl, domain: 'earthdata.nasa.gov', relevantPassage: answer, proofId },
  };
}
