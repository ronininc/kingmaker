// ── ACTIVE LOCATION CONTEXT — the map's world data, kept AFTER wake ───────────
//
// The pre-wake opportunity map is a UI surface (the RPG skin is a client-CRM gimmick); the DATA
// behind it — where the operator is, the region, the nearby opportunities, and the OSIRIS / God's Eye
// world data that grounds a real place — must OUTLIVE the map so a woken Solomon can use it for
// EVERYTHING it does. Example: "render this real place for an ad" → the workflow reads the active
// location context and grounds the render on the actual place instead of a generic one.
//
// This is a per-tenant, TTL-bounded in-memory store: the map's location-context route writes the
// resolved snapshot here on every load, and any engine/turn reads it via getActiveLocationContext.
// It holds a COMPACT summary (region + coords + opportunity counts + a bounded set of top targets +
// world-data availability flags), never the full feed — enough to ground a workflow, cheap to carry.

export interface LocationOpportunitySummary {
  total: number;
  money: number;
  recharge: number;
  /** MONEY targets with no website — the prime build/pitch targets. */
  primeNoSite: number;
}

export interface LocationTarget {
  name: string;
  category: string;
  /** payments→orosolu · crm→ronin · both (from the shared classifier). */
  vertical?: string;
  lat: number;
  lng: number;
  hasWebsite: boolean;
}

import type { MapLocationResult } from './map-location-service.js';

export interface ActiveLocationContext {
  tenantId: string;
  source: 'geolocation' | 'ip' | 'none';
  lat: number | null;
  lng: number | null;
  region: { key: string; label: string } | null;
  opportunitySummary: LocationOpportunitySummary;
  /** A bounded set of the nearest/top opportunities, for grounding (e.g. a real place to render). */
  topTargets: LocationTarget[];
  /** Which world-intelligence layers are available to enrich a render of this place. */
  world: { osiris: boolean; godsEye: boolean };
  /** The FULL resolved map result — the render payload a woken map-engine answer replays in the orb
   *  centre (map + pins), so a location answer needs no re-fetch. Structurally the app's ContextResult. */
  render?: MapLocationResult;
  updatedAt: number;
}

const store = new Map<string, ActiveLocationContext>();
const TTL_MS = 6 * 60 * 60 * 1000; // 6h — a working session; stale fixes are dropped, never served.
const MAX_TARGETS = 12;

/** Persist the map's resolved snapshot for a tenant. Bounds the target set; stamps updatedAt. */
export function setActiveLocationContext(ctx: Omit<ActiveLocationContext, 'updatedAt'>): ActiveLocationContext {
  const saved: ActiveLocationContext = {
    ...ctx,
    topTargets: (ctx.topTargets ?? []).slice(0, MAX_TARGETS),
    updatedAt: Date.now(),
  };
  store.set(ctx.tenantId, saved);
  return saved;
}

/** Read the active location context for a tenant, or null if none / expired (never a stale fix). */
export function getActiveLocationContext(tenantId: string): ActiveLocationContext | null {
  const c = store.get(tenantId);
  if (!c) return null;
  if (Date.now() - c.updatedAt > TTL_MS) { store.delete(tenantId); return null; }
  return c;
}

/** One-line grounding hint for a workflow that wants "where are we" without the full object. */
export function locationGroundingLine(ctx: ActiveLocationContext | null): string | null {
  if (!ctx) return null;
  const place = ctx.region?.label ?? (ctx.lat != null && ctx.lng != null ? `${ctx.lat.toFixed(3)}, ${ctx.lng.toFixed(3)}` : null);
  if (!place) return null;
  const layers = [ctx.world.osiris ? 'OSIRIS' : '', ctx.world.godsEye ? "Ronin Atlas" : ''].filter(Boolean).join(' + ');
  return `Operator's current place: ${place}${layers ? ` (grounded by ${layers})` : ''} — ${ctx.opportunitySummary.money} nearby targets, ${ctx.opportunitySummary.primeNoSite} with no website.`;
}

/** Test/reset hook — clears the store (no effect on any real workflow). */
export function __resetActiveLocationContext(): void {
  store.clear();
}

// ── THE OPERATOR'S HOME REGION — durable, local, no network ──────────────────────
//
// Everything above is written by ONE caller: the CRM map route, when the operator opens the map
// in the UI. So a voice turn, a headless run, or the first turn after a restart has no location
// at all — measured 2026-09-23, getActiveLocationContext returned null and the region enrichment
// built for entity search never fired even once. Searching "Valley Titans" without a region
// found namesakes in Kansas and Iowa; adding "Mesa Arizona" by hand reached the operator's own
// neighbourhood immediately. The mechanism was right and had nothing to read.
//
// So the region is REMEMBERED. Three properties, each deliberate:
//
//   LOCAL. A file under the data root and an env override. No IP lookup, no geolocation call, no
//   third party told where the operator is in order to answer a question about their own client.
//   Where someone lives is not a thing to source over the network as a side effect of a search.
//
//   DURABLE. It survives a restart, which the 6h in-memory TTL above deliberately does not —
//   that TTL exists so a stale FIX is never served, and a home region is not a fix.
//
//   SELF-POPULATING. The map writes it whenever it resolves a real region, so after the operator
//   has used the map once it is simply there. The env var is for a fresh box or a headless host.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getDataRoot } from '../utils/runtime-paths.js';

export interface HomeRegion {
  key: string;
  label: string;
  lat: number | null;
  lng: number | null;
  /** How this was learned, so a turn can say where its grounding came from. */
  source: 'operator-env' | 'map-resolved';
  updatedAt: string;
}

const HOME_REGION_ENV = 'SOLOMON_HOME_REGION';
let homeRegionCache: HomeRegion | null | undefined;

function homeRegionPath(): string {
  return join(getDataRoot(), 'runtime', 'home-region.json');
}

/** Parse `SOLOMON_HOME_REGION` — "Phoenix, Arizona" or "Phoenix, Arizona@33.4484,-112.0740". */
export function parseHomeRegionEnv(raw: string | undefined | null): HomeRegion | null {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  const [labelPart, coordPart] = value.split('@');
  const label = labelPart.trim();
  if (!label) return null;
  let lat: number | null = null;
  let lng: number | null = null;
  if (coordPart) {
    const [latRaw, lngRaw] = coordPart.split(',').map((part) => Number(part.trim()));
    if (Number.isFinite(latRaw) && Number.isFinite(lngRaw)) { lat = latRaw; lng = lngRaw; }
  }
  return {
    key: label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
    label, lat, lng, source: 'operator-env', updatedAt: new Date().toISOString(),
  };
}

/** The operator's remembered home region: the env override first, then the persisted file. */
export function readHomeRegion(env: NodeJS.ProcessEnv = process.env): HomeRegion | null {
  const fromEnv = parseHomeRegionEnv(env[HOME_REGION_ENV]);
  if (fromEnv) return fromEnv;
  if (homeRegionCache !== undefined) return homeRegionCache;
  try {
    const path = homeRegionPath();
    homeRegionCache = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as HomeRegion : null;
  } catch { homeRegionCache = null; }
  return homeRegionCache;
}

/** Remember a resolved region so the next turn — and the next restart — still has it. */
export function rememberHomeRegion(region: { key: string; label: string; lat?: number | null; lng?: number | null }): HomeRegion | null {
  const label = String(region?.label ?? '').trim();
  if (!label) return null;
  const saved: HomeRegion = {
    key: String(region.key ?? label.toLowerCase().replace(/[^a-z0-9]+/g, '-')),
    label,
    lat: Number.isFinite(region.lat as number) ? Number(region.lat) : null,
    lng: Number.isFinite(region.lng as number) ? Number(region.lng) : null,
    source: 'map-resolved',
    updatedAt: new Date().toISOString(),
  };
  try {
    const path = homeRegionPath();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(saved, null, 2));
    homeRegionCache = saved;
  } catch { /* a persist hiccup must never fail the turn that resolved it */ }
  return saved;
}

/** Test seam — drops the cached read so a fixture file is picked up. */
export function __resetHomeRegionCache(): void { homeRegionCache = undefined; }

/**
 * The location a turn should ground on: the live map snapshot when there is one, otherwise the
 * remembered home region. The fallback carries `source: 'operator'` and NO opportunity data — it
 * is a region, not a survey, and must not be mistaken for a live map result.
 */
export function getGroundingLocationContext(tenantId: string, env: NodeJS.ProcessEnv = process.env): ActiveLocationContext | null {
  const live = getActiveLocationContext(tenantId);
  if (live) return live;
  const home = readHomeRegion(env);
  if (!home) return null;
  return {
    tenantId,
    source: 'none',
    lat: home.lat,
    lng: home.lng,
    region: { key: home.key, label: home.label },
    opportunitySummary: { total: 0, money: 0, recharge: 0, primeNoSite: 0 },
    topTargets: [],
    world: { osiris: home.lat != null, godsEye: home.lat != null },
    updatedAt: Date.now(),
  };
}
