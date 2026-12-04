// OSIRIS WORLD CONTEXT — the engine-agnostic, compact normalization of a live OSIRIS research read.
//
// OSIRIS returns a rich OsirisResearchResult (per-operation observations + geo-anchored evidence views).
// Every part of Solomon should be able to consume the SAME world picture — CodeGen (so a generated site
// can reflect the real place/event), the Evidence spread (so the geo-anchored sources appear on the
// board), and the Truth Envelope (so the answer contract can say, honestly, that live geo-anchored
// context grounded the turn). Rather than each engine re-deriving that shape from the raw result, this
// module produces ONE small, stable context object plus a one-sentence description for prompts.
//
// PURE, no I/O, no clock, no network. Everything derives from the passed result. Read-only observations
// stay read-only observations — normalization never upgrades an OSIRIS read into a verified conclusion.

import type { OsirisResearchResult } from './osiris-live-intelligence.js';

/** One geo-anchored (or metadata-only) live observation, flattened for engine-agnostic consumption. */
export interface OsirisWorldObservation {
  /** Human label for the observed source (camera name, operation, etc.). */
  label: string;
  /** WGS84 latitude, or null when the upstream record carried no usable coordinate. */
  lat: number | null;
  /** WGS84 longitude, or null when the upstream record carried no usable coordinate. */
  lng: number | null;
  /** City/region/country string from the upstream record, when present. */
  place: string | null;
  /** When this source was observed (ISO string, from the evidence view's observedAt). */
  timestamp: string;
  /** The canonical source URL the observation points at. */
  sourceUrl: string;
  /** A live/streamable URL when OSIRIS returned one, else null. */
  liveUrl: string | null;
  /** A still/preview URL when OSIRIS returned one, else null. */
  previewUrl: string | null;
  /** The per-operation confidence this observation inherits (0..1). Never a verified-truth claim. */
  confidence: number;
  /** The OSIRIS operation family this observation came from. */
  operation: string;
  /** Link fidelity of the source: a viewable stream, a preview frame, or directory metadata only. */
  status: 'LIVE_LINK' | 'PREVIEW' | 'METADATA_ONLY';
}

/** The bounding region spanned by the geo-anchored observations (WGS84 degrees). */
export interface OsirisWorldRegion {
  minLat: number;
  minLng: number;
  maxLat: number;
  maxLng: number;
}

/** The compact, engine-agnostic world picture a single OSIRIS read produced. */
export interface OsirisWorldContext {
  provider: 'OSIRIS';
  /** Every OSIRIS evidence view, flattened. May include metadata-only (non-geo) observations. */
  observations: OsirisWorldObservation[];
  /** How many observations carry usable lat/lng — i.e. can be pinned on a map/globe. */
  geoAnchoredCount: number;
  /** Bounding box over the geo-anchored observations, or null when none carried coordinates. */
  region: OsirisWorldRegion | null;
  /** Overall read confidence (the result's minimum-across-operations confidence, 0..1). */
  confidence: number;
  /** Latest observation timestamp across the read, or null when none was present. */
  observedAt: string | null;
  /** The OSIRIS display URL (map view) for the requested layers. */
  displayUrl: string;
  /** A short plain-text digest suitable for prompts, comments, and readmes. */
  digest: string;
}

/** Clamp a candidate coordinate to a finite value in range, else null. Never throws. */
function normalizeCoord(value: number | null | undefined, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < min || value > max) return null;
  return value;
}

/** Unique, order-preserving, non-empty strings (used for a compact place list in the digest). */
function uniquePlaces(values: Array<string | null>): string[] {
  const out: string[] = [];
  for (const value of values) {
    const trimmed = String(value ?? '').trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

function roundCoord(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function buildDigest(
  observations: OsirisWorldObservation[],
  geo: OsirisWorldObservation[],
  region: OsirisWorldRegion | null,
  confidence: number,
): string {
  if (observations.length === 0) {
    return 'OSIRIS live world context: no observations were returned; nothing is geo-anchored.';
  }
  const places = uniquePlaces(geo.map((o) => o.place)).slice(0, 3);
  const placeClause = places.length ? ` near ${places.join(', ')}` : '';
  const regionClause = region
    ? ` Region spans lat ${roundCoord(region.minLat)}..${roundCoord(region.maxLat)}, lng ${roundCoord(region.minLng)}..${roundCoord(region.maxLng)}.`
    : '';
  const pct = Math.round(Math.max(0, Math.min(1, confidence)) * 100);
  return `OSIRIS live world context: ${observations.length} observation${observations.length === 1 ? '' : 's'}, `
    + `${geo.length} geo-anchored${placeClause}, overall confidence ${pct}%.${regionClause} `
    + 'These are read-only live observations, not independently verified conclusions.';
}

/**
 * Normalize an OsirisResearchResult into the compact, engine-agnostic OsirisWorldContext.
 * Pure: the same result always yields the same context. Every observation inherits its own
 * operation's confidence (falling back to the overall read confidence), so an engine can weigh
 * a strong seismic observation differently from a weak directory listing.
 */
export function buildOsirisWorldContext(result: OsirisResearchResult): OsirisWorldContext {
  const confidenceByOperation = new Map<string, number>();
  for (const observation of result.observations ?? []) {
    confidenceByOperation.set(observation.operation, observation.confidence);
  }
  const observations: OsirisWorldObservation[] = (result.evidenceViews ?? []).map((view) => ({
    label: view.label,
    lat: normalizeCoord(view.lat, -90, 90),
    lng: normalizeCoord(view.lng, -180, 180),
    place: view.place ?? null,
    timestamp: view.observedAt,
    sourceUrl: view.sourceUrl,
    liveUrl: view.liveUrl ?? null,
    previewUrl: view.previewUrl ?? null,
    confidence: confidenceByOperation.get(view.operation) ?? result.confidence,
    operation: view.operation,
    status: view.status,
  }));
  const geo = observations.filter((o) => o.lat !== null && o.lng !== null);
  const region: OsirisWorldRegion | null = geo.length
    ? {
        minLat: Math.min(...geo.map((o) => o.lat as number)),
        minLng: Math.min(...geo.map((o) => o.lng as number)),
        maxLat: Math.max(...geo.map((o) => o.lat as number)),
        maxLng: Math.max(...geo.map((o) => o.lng as number)),
      }
    : null;
  const observedAt = observations.reduce<string | null>((latest, o) => {
    if (!o.timestamp) return latest;
    return !latest || o.timestamp > latest ? o.timestamp : latest;
  }, null);
  return {
    provider: 'OSIRIS',
    observations,
    geoAnchoredCount: geo.length,
    region,
    confidence: result.confidence,
    observedAt,
    displayUrl: result.displayUrl,
    digest: buildDigest(observations, geo, region, result.confidence),
  };
}

/**
 * One plain sentence describing the world context, for injection into a prompt or a spoken preface.
 * Pure and deterministic; never inflates the read into a verified claim.
 */
export function describeOsirisWorldContext(ctx: OsirisWorldContext): string {
  if (ctx.observations.length === 0) {
    return 'Live OSIRIS world context carried no observations this turn.';
  }
  const places = uniquePlaces(ctx.observations.map((o) => o.place)).slice(0, 3);
  const where = places.length
    ? ` near ${places.join(', ')}`
    : ctx.region
      ? ` around lat ${roundCoord((ctx.region.minLat + ctx.region.maxLat) / 2)}, lng ${roundCoord((ctx.region.minLng + ctx.region.maxLng) / 2)}`
      : '';
  const pct = Math.round(Math.max(0, Math.min(1, ctx.confidence)) * 100);
  return `Live OSIRIS world context: ${ctx.observations.length} read-only observation${ctx.observations.length === 1 ? '' : 's'}`
    + ` (${ctx.geoAnchoredCount} geo-anchored${where}) at ~${pct}% confidence, provided by OSIRIS and not independently verified.`;
}
