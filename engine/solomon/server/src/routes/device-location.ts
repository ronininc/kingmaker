// GET/POST /api/device/home-location — the device's home location (location-agnostic defaults).
//
//   GET                → the resolved home (operator setting → granted OS fix → timezone → governed
//                        coarse IP → ask once). `?local=1` skips the network tier entirely.
//   POST {lat,lng,label?}  → the operator names where this install is (top tier from now on).
//   POST {place}           → same, geocoded through the governed egress lane (OSM Nominatim).
//   POST {asked:true}      → record that the operator was asked (ask once, not every turn).
//   DELETE             → clear the explicit setting.
//
// A named place in a turn ALWAYS overrides this; the home is only the default for "near me" /
// no place given. See server/src/runtime/device-location.ts.
import { Router, type Request, type Response } from 'express';
import {
  clearOperatorHomeLocation,
  markHomeLocationAsked,
  resolveDeviceHomeLocation,
  resolveDeviceHomeLocationSync,
  setOperatorHomeLocation,
} from '../runtime/device-location.js';

export const deviceLocationRouter = Router();

deviceLocationRouter.get('/', async (req: Request, res: Response) => {
  try {
    const local = String(req.query.local ?? '') === '1';
    const data = local ? resolveDeviceHomeLocationSync() : await resolveDeviceHomeLocation();
    res.json({ ok: true, data });
  } catch (error) {
    res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'HOME_LOCATION_FAILED' });
  }
});

async function geocodePlace(place: string): Promise<{ label: string; lat: number; lng: number; countryCode: string | null } | null> {
  const { governedGeospatialJsonFetch } = await import('../runtime/gods-eye-geospatial-fetch.js');
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&addressdetails=1&q=${encodeURIComponent(place)}`;
  const out = await governedGeospatialJsonFetch({ url, headers: { accept: 'application/json' }, reason: 'operator home-location setting (geocode)' });
  const hit = out.ok && Array.isArray(out.json) ? (out.json as Array<Record<string, any>>)[0] : null;
  const lat = Number(hit?.lat); const lng = Number(hit?.lon);
  if (!hit || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const label = String(hit.name || String(hit.display_name || place).split(',')[0]).trim() || place;
  const cc = typeof hit.address?.country_code === 'string' ? hit.address.country_code.toUpperCase() : null;
  return { label, lat, lng, countryCode: cc };
}

deviceLocationRouter.post('/', async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (body.asked === true) { markHomeLocationAsked(); return res.json({ ok: true, data: resolveDeviceHomeLocationSync() }); }
    const lat = Number(body.lat); const lng = Number(body.lng);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      return res.json({ ok: true, data: setOperatorHomeLocation({ label: typeof body.label === 'string' ? body.label : null, lat, lng }) });
    }
    const place = typeof body.place === 'string' ? body.place.trim().slice(0, 160) : '';
    if (!place) return res.status(400).json({ ok: false, error: 'HOME_LOCATION_NEEDS_PLACE_OR_COORDINATES' });
    const hit = await geocodePlace(place);
    if (!hit) return res.status(404).json({ ok: false, error: `HOME_LOCATION_PLACE_NOT_FOUND:${place}` });
    return res.json({ ok: true, data: setOperatorHomeLocation(hit) });
  } catch (error) {
    return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'HOME_LOCATION_SET_FAILED' });
  }
});

deviceLocationRouter.delete('/', (_req: Request, res: Response) => {
  clearOperatorHomeLocation();
  res.json({ ok: true, data: resolveDeviceHomeLocationSync() });
});
