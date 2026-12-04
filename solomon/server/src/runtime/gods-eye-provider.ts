// GOD'S EYE VIEW — governed geospatial-intelligence provider.
// Ronin Atlas is this program's name on screen and in speech (operator, 2026-10-07); the code keeps the God's Eye identifiers.
//
// Upstream: https://github.com/bilawalsidhu/gods-eye-view (MIT, code only).
// A photorealistic 3D-globe intelligence console: live aircraft, vessels,
// satellites, earthquakes, fires, traffic, CCTV, radio, and public
// infrastructure, plus a voice tool catalog and a cinematic scene director.
//
// This module is the SOLOMON side of the seam. It never downloads, starts, or
// executes the upstream app. It inspects a local checkout and answers the
// governance questions Solomon must be able to prove.
//
// ── THE ENFORCEMENT POINT IS THE OUTPUT BOUNDARY, NOT THE INSTALL ────────────
//
// Solomon itself is a PERSONAL program. It is used to gather evidence and to
// generate products; the PRODUCTS are what become commercial, not the program.
// That is the governing frame here, and it changes where a NonCommercial licence
// bites. CC BY-NC restricts the USE of a work for commercial advantage — so the
// TeleGeography submarine-cable data (CC BY-NC-SA 3.0) is fine to hold and use
// INSIDE Solomon for personal evidence-gathering, and is only restricted when its
// bytes would flow into a SOLD deliverable. This is the same boundary Solomon's
// media-asset lane already enforces: the asset lane governs what a build DEPICTS.
//
// So this provider does NOT block installation on NonCommercial data. It:
//   1. installs freely for personal use (code MIT is the only install gate),
//   2. marks which sources are OUTPUT-RESTRICTED (their bytes may not be exported
//      into a commercial product), and
//   3. records a SOVEREIGN BUILD TARGET for each restricted source — the
//      commercial-clean data we build our own layer from so the capability stops
//      depending on the restricted source at all. (sovereign-augmentation:
//      own the capability, don't rent the dataset.)
//
// ── CODE LICENCE — MIT (a satisfiable NOTICE obligation) or UNKNOWN (review). ─
// ── TRUTH BOUNDARY — a rendered track/camera/overlay proves bytes were fetched
//    and drawn from a declared source. It does NOT prove an identity, intent,
//    threat, presence, or absence. LLM scene summaries are advisory proposals,
//    never certified facts. (prove-before-speak.)
//
// The upstream OpenAI Realtime voice transport (src/voice/gevRealtime.js) is an
// attached, untrusted brain. Solomon does not adopt it: the value is the tool
// SCHEMA (src/voice/gevActions.js), rehosted on Solomon's local voice spine, and
// any scene-summary text is ranked as an LLM_PROPOSAL by intelligence-authority.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from './artifact-read-tracker.js';
import { join, resolve } from 'node:path';
import { godsEyeInspectionCandidates, isGodsEyeInstalled } from './gods-eye-install.js';

export type GodsEyeCodeLicense = 'MIT' | 'UNKNOWN';

/**
 * One upstream data source and the terms Solomon honours when it renders a layer
 * from it. `commercialOutputOk === false` means the source is fine for personal,
 * in-console evidence use but its bytes may NOT be exported into a commercial
 * product; such sources carry a `sovereignAlternative` — the commercial-clean
 * data we build our own replacement layer from. `keyless` marks the
 * zero-credential sources that drop straight into the native-grounding lane.
 */
export interface GodsEyeDataSource {
  id: string;
  layer: string;
  license: string;
  /** May this source's bytes ship inside a commercial output/deliverable? */
  commercialOutputOk: boolean;
  keyless: boolean;
  attribution: string;
  /** Present only for bundled datasets that ship as a deletable folder. */
  bundledPath?: string;
  /** For output-restricted sources: the commercial-clean data to build our own layer from. */
  sovereignAlternative?: string;
}

/**
 * The provenance ledger for every layer God's Eye can render. Not decoration:
 * the evidence surface reads `attribution` to draw the per-claim cite-line, and
 * `commercialOutputOk === false` is what flags a layer as export-restricted (and
 * names the sovereign source we replace it with).
 */
export const GODS_EYE_DATA_PROVENANCE: readonly GodsEyeDataSource[] = [
  // Runtime, metered, bring-your-own-key. Live-only; Google content may not be cached/stored.
  { id: 'google-3d-tiles', layer: 'photorealistic-globe', license: 'Google Maps Platform ToS', commercialOutputOk: true, keyless: false, attribution: 'Google' },
  { id: 'tomtom-flow', layer: 'traffic', license: 'TomTom ToS (BYOK)', commercialOutputOk: true, keyless: false, attribution: 'Traffic flow data © TomTom' },
  // Runtime, keyless / free, commercial-clean.
  { id: 'adsb-lol', layer: 'aircraft', license: 'ODbL 1.0', commercialOutputOk: true, keyless: true, attribution: 'adsb.lol contributors (ODbL)' },
  { id: 'aisstream', layer: 'vessels', license: 'Public AIS broadcast (no formal ToS)', commercialOutputOk: true, keyless: false, attribution: 'AISStream.io' },
  { id: 'celestrak', layer: 'satellites', license: 'US-gov origin, citation requested', commercialOutputOk: true, keyless: true, attribution: 'CelesTrak — Dr. T.S. Kelso' },
  { id: 'usgs', layer: 'earthquakes', license: 'U.S. public domain', commercialOutputOk: true, keyless: true, attribution: 'U.S. Geological Survey' },
  { id: 'nasa-firms', layer: 'fires', license: 'CC0 / U.S. public domain', commercialOutputOk: true, keyless: true, attribution: 'NASA FIRMS (EOSDIS)' },
  { id: 'osm-overpass', layer: 'roads-infrastructure', license: 'ODbL 1.0', commercialOutputOk: true, keyless: true, attribution: '© OpenStreetMap contributors' },
  { id: 'gbfs', layer: 'bikeshare', license: 'Per-feed attribution', commercialOutputOk: true, keyless: true, attribution: 'Feed operator (e.g. Austin BCycle)' },
  { id: 'radio-browser', layer: 'radio', license: 'PDDL 1.0 (public domain)', commercialOutputOk: true, keyless: true, attribution: 'Radio Browser' },
  { id: 'launch-library-2', layer: 'space-missions', license: 'The Space Devs terms (attribution encouraged)', commercialOutputOk: true, keyless: true, attribution: 'Launch Library 2 — The Space Devs' },
  { id: 'gdelt', layer: 'regional-headlines', license: 'GDELT ToU (commercial OK w/ citation)', commercialOutputOk: true, keyless: true, attribution: 'GDELT Project' },
  { id: 'open-meteo', layer: 'weather', license: 'CC BY 4.0', commercialOutputOk: true, keyless: true, attribution: 'Weather data by Open-Meteo.com' },
  { id: 'reearth-terrain', layer: 'terrain', license: 'CC BY 4.0 (mesh) / EGM2008 (NGA PD)', commercialOutputOk: true, keyless: true, attribution: 'Re:Earth Terrain / Mapterhorn (CC BY 4.0) / EGM2008 (NGA)' },
  // Every agency the God's Eye camera registry loads (tools/gods-eye/solomon-gods-eye.patch →
  // src/solomon/cameraRegistry.js, whose CCTV_EGRESS_PREFIXES pins each catalog + frame host). AZ511's
  // official API needs a developer key (AZ511_API_KEY); every other feed is keyless.
  { id: 'city-cctv', layer: 'cctv', license: 'Per-agency open-data terms', commercialOutputOk: true, keyless: true, attribution: 'City of Austin / Caltrans / TfL Open Data / WSDOT / NYC DOT / AZ511 (ADOT) / DATA.GOV.HK Transport Department / NZ Transport Agency Waka Kotahi / Fintraffic Digitraffic (CC BY 4.0) / DriveBC / City of Toronto Open Data / data.gov.sg (LTA) / Vegagerðin' },
  // Bundled snapshots (committed folders). ODbL share-alike is fine for commercial output.
  { id: 'datacenters', layer: 'datacenters', license: 'ODbL 1.0', commercialOutputOk: true, keyless: true, attribution: '© OpenStreetMap contributors', bundledPath: 'src/data/local_data/datacenters' },
  { id: 'dams', layer: 'dams', license: 'ODbL 1.0', commercialOutputOk: true, keyless: true, attribution: '© OpenStreetMap contributors (+ Open Infrastructure Map)', bundledPath: 'src/data/local_data/dams' },
  { id: 'natural-earth', layer: 'physical-regions', license: 'Public domain', commercialOutputOk: true, keyless: true, attribution: 'Made with Natural Earth', bundledPath: 'src/data/local_data/natural_earth' },
  { id: 'datasf-neighborhoods', layer: 'neighborhoods', license: 'PDDL 1.0 (public domain)', commercialOutputOk: true, keyless: true, attribution: 'City & County of San Francisco — DataSF', bundledPath: 'src/data/local_data/neighborhoods' },

  // ── OUTPUT-RESTRICTED: personal in-console use OK; NOT exportable into a sold
  //    product. Each names the commercial-clean source we build our own from. ──
  { id: 'opensky', layer: 'aircraft', license: 'Non-commercial research', commercialOutputOk: false, keyless: false, attribution: 'OpenSky Network (Schäfer et al., IPSN 2014)', sovereignAlternative: 'adsb.lol (ODbL) — already bundled as the flights fallback; promote to primary for exportable outputs.' },
  { id: 'google-news-rss', layer: 'regional-headlines', license: 'Personal, non-commercial', commercialOutputOk: false, keyless: true, attribution: 'Google News RSS', sovereignAlternative: 'GDELT DOC 2.0 (commercial OK w/ citation) — already the fallback; make it the primary headline source for exportable outputs.' },
  { id: 'telegeography-cables', layer: 'submarine-cables', license: 'CC BY-NC-SA 3.0', commercialOutputOk: false, keyless: true, attribution: '© TeleGeography — submarinecablemap.com', bundledPath: 'src/data/local_data/telegeography_submarine_cables', sovereignAlternative: "Build our own from OSM route=submarine_cable / man_made=submarine_cable + landing points (ODbL, commercial-OK w/ share-alike) and public regulator/ITU filings. High priority — critical for evidence-gathering." },
] as const;

export interface GodsEyeSovereignBuildTarget {
  sourceId: string;
  layer: string;
  restrictedLicense: string;
  buildFrom: string;
}

export interface GodsEyeProviderInspection {
  schemaVersion: 'solomon-gods-eye-provider-v1';
  available: boolean;
  root: string | null;
  revision: string | null;
  codeLicense: GodsEyeCodeLicense;
  /**
   * Personal install is permitted whenever the code is MIT and present. This
   * flag never blocks on NonCommercial data — that is an OUTPUT concern below.
   */
  installReady: boolean;
  /** Source ids whose bytes may NOT be exported into a commercial deliverable. */
  outputRestrictedSources: string[];
  /** Layers affected by an output restriction (personal-use rendering still allowed). */
  outputRestrictedLayers: string[];
  /** Bundled NonCommercial folders physically present in the checkout (informational, not a block). */
  nonCommercialBundledPresent: string[];
  /** What to build so a restricted layer becomes commercial-clean. */
  sovereignBuildTargets: GodsEyeSovereignBuildTarget[];
  layerTypes: string[];
  keylessLayerCount: number;
  integrationSeams: Array<{ id: string; path: string; present: boolean }>;
  /** The upstream OpenAI Realtime transport — an attached untrusted brain Solomon drops. */
  hostileOracleTransportPresent: boolean;
  /** The reusable tool schema Solomon rehosts on its local voice spine. */
  voiceToolSchemaPresent: boolean;
  catalogDigest: string;
  truthBoundary: string;
  outputBoundary: string;
}

const TRUTH_BOUNDARY =
  "Ronin Atlas is a live geospatial-intelligence and rendering provider. A visible track, camera, or overlay proves that bytes were fetched from a declared source and rendered; it does NOT by itself prove an identity, an intent, a threat, presence, absence, or any real-world claim. Every layer carries its source attribution, and LLM-derived scene summaries are advisory proposals ranked below deterministic sources — never certified facts.";

const OUTPUT_BOUNDARY =
  'Solomon is a personal program; its OUTPUTS are what may be commercial. Output-restricted layers may be rendered and used for personal evidence-gathering inside Solomon, but their bytes must not be exported into a sold deliverable until replaced by their sovereign build target.';

// DIMENSIONALITY HONESTY INVARIANT.
// God's Eye's real-Earth render surface is a keyless 2-D orthographic canvas
// (GeospatialEvidenceRenderer.tsx) — deliberately NOT Cesium / Google 3-D tiles.
// The honest label must say so and must NEVER claim true 3-D. Synthetic true-3-D
// worlds are a DIFFERENT engine (spatial.godot); conflating the two would sell a
// 2-D globe as a 3-D one. This is emitted programmatically (not only as a comment
// or a catalog string) so the claim is guarded by a test, not left to drift.
export const GODS_EYE_RENDER_DIMENSIONALITY = '2D_ORTHOGRAPHIC_CANVAS' as const;
export const GODS_EYE_DIMENSIONALITY_BOUNDARY =
  "Ronin Atlas renders a real-Earth 2-D orthographic canvas globe (keyless, no Cesium and no Google 3-D tiles). It is NOT true 3-D geospatial — true-3-D geo is a separate, larger build. Never label Ronin Atlas as true/real 3-D.";

/**
 * A God's Eye render-surface label is HONEST iff it marks the surface 2-D and
 * never asserts true/real 3-D (or a 3-D globe/tiles/Cesium surface). Pure and
 * deterministic — the single guard the catalog label, the provider, and the proof
 * all share so the 2-D claim cannot silently become a 3-D one.
 */
export function isHonestGodsEyeDimensionLabel(label: string): boolean {
  const l = String(label ?? '').toLowerCase();
  const declares2d = /\b2-?d\b/.test(l);
  const claimsTrue3d =
    /\btrue\s*3-?d\b/.test(l) ||
    /\breal[- ]?3-?d\b/.test(l) ||
    /\b3-?d\s+(?:globe|tiles|earth|render|geospatial|world)\b/.test(l) ||
    /\bcesium\b/.test(l);
  return declares2d && !claimsTrue3d;
}

function revisionAt(root: string): string | null {
  try {
    const head = readFileSync(join(root, '.git', 'HEAD'), 'utf8').trim();
    if (/^[a-f0-9]{40}$/i.test(head)) return head;
    const ref = /^ref:\s+(.+)$/.exec(head)?.[1];
    return ref ? readFileSync(join(root, '.git', ref), 'utf8').trim() : null;
  } catch {
    return null;
  }
}

function detectCodeLicense(root: string): GodsEyeCodeLicense {
  try {
    return /MIT License/.test(readFileSync(join(root, 'LICENSE'), 'utf8')) ? 'MIT' : 'UNKNOWN';
  } catch {
    return 'UNKNOWN';
  }
}

const INTEGRATION_SEAMS: Array<[string, string]> = [
  // Adopt: the intent→verb tool catalog, decoupled from the OpenAI transport.
  ['voice-tool-catalog', 'src/voice/gevActions.js'],
  ['camera-verbs', 'src/cameraVerbs.js'],
  ['annotation-engine', 'src/annotations/annotationEngine.js'],
  ['scene-director', 'src/scenes/director.js'],
  ['data-manager', 'src/data/manager.js'],
  // Attribution ledger — feeds the evidence-surface cite-line.
  ['data-credits', 'src/data/dataCredits.js'],
  ['hud', 'src/hud.js'],
  // Drop: the attached untrusted brain. Present in a raw checkout; must be replaced.
  ['openai-realtime-transport', 'src/voice/gevRealtime.js'],
];

const RESTRICTED = GODS_EYE_DATA_PROVENANCE.filter((source) => source.commercialOutputOk === false);
const SOVEREIGN_BUILD_TARGETS: GodsEyeSovereignBuildTarget[] = RESTRICTED.map((source) => ({
  sourceId: source.id,
  layer: source.layer,
  restrictedLicense: source.license,
  buildFrom: source.sovereignAlternative ?? 'TODO: identify a commercial-clean source.',
}));

/**
 * Inspect a local God's Eye checkout without executing it. Pass an explicit
 * root, or rely on the ONE install root (gods-eye-install.ts: SOLOMON_GODS_EYE_APP_ROOT,
 * else the older SOLOMON_GODS_EYE_ROOT, else upstream-tools/gods-eye-full — the checkout
 * scripts/gods-eye-setup.mjs builds), with the legacy raw upstream-tools/gods-eye as a fallback.
 */
export function inspectGodsEyeProvider(explicitRoot?: string): GodsEyeProviderInspection {
  const configured = String(explicitRoot || '').trim();
  const candidates = [configured, ...godsEyeInspectionCandidates()]
    .filter(Boolean)
    .map((candidate) => resolve(candidate));
  const root = candidates.find((candidate) => existsSync(join(candidate, 'package.json')) && existsSync(join(candidate, 'src', 'voice', 'gevActions.js'))) ?? null;

  const layerTypes = [...new Set(GODS_EYE_DATA_PROVENANCE.map((source) => source.layer))].sort();
  const keylessLayerCount = new Set(GODS_EYE_DATA_PROVENANCE.filter((source) => source.keyless).map((source) => source.layer)).size;
  const outputRestrictedSources = RESTRICTED.map((source) => source.id);
  const outputRestrictedLayers = [...new Set(RESTRICTED.map((source) => source.layer))].sort();
  const catalogDigest = createHash('sha256').update(JSON.stringify({ layerTypes, provenance: GODS_EYE_DATA_PROVENANCE })).digest('hex');

  const base = {
    schemaVersion: 'solomon-gods-eye-provider-v1' as const,
    outputRestrictedSources,
    outputRestrictedLayers,
    sovereignBuildTargets: SOVEREIGN_BUILD_TARGETS,
    layerTypes,
    keylessLayerCount,
    catalogDigest,
    truthBoundary: TRUTH_BOUNDARY,
    outputBoundary: OUTPUT_BOUNDARY,
  };

  if (!root) {
    return {
      ...base,
      available: false,
      root: null,
      revision: null,
      codeLicense: 'UNKNOWN',
      installReady: false,
      nonCommercialBundledPresent: [],
      integrationSeams: INTEGRATION_SEAMS.map(([id, path]) => ({ id, path, present: false })),
      hostileOracleTransportPresent: false,
      voiceToolSchemaPresent: false,
    };
  }

  const codeLicense = detectCodeLicense(root);
  const nonCommercialBundledPresent = RESTRICTED
    .filter((source) => source.bundledPath && existsSync(join(root, source.bundledPath)))
    .map((source) => source.bundledPath as string);

  return {
    ...base,
    available: true,
    root,
    revision: revisionAt(root),
    codeLicense,
    installReady: codeLicense === 'MIT',
    nonCommercialBundledPresent,
    integrationSeams: INTEGRATION_SEAMS.map(([id, path]) => ({ id, path, present: existsSync(join(root, path)) })),
    hostileOracleTransportPresent: existsSync(join(root, 'src', 'voice', 'gevRealtime.js')),
    voiceToolSchemaPresent: existsSync(join(root, 'src', 'voice', 'gevActions.js')),
  };
}

/**
 * The install gate used by engine presence detection. A God's Eye checkout
 * counts as an installed capability when it is present and MIT-licensed. It is
 * NOT gated on NonCommercial data: personal in-console use is permitted, and the
 * NonCommercial restriction is enforced later, at the output boundary, by the
 * layers listed in `outputRestrictedSources`.
 */
export function godsEyeInstallReady(explicitRoot?: string): boolean {
  const inspection = inspectGodsEyeProvider(explicitRoot);
  if (!inspection.available || inspection.codeLicense !== 'MIT') return false;
  // An explicit root is a licence/seam question about THAT checkout. Engine presence (no root given)
  // asks the same question the router and the host ask: can the patched, installed console run?
  return explicitRoot ? true : isGodsEyeInstalled(inspection.root ?? undefined);
}

/**
 * Whether a specific layer's bytes may be exported into a commercial output.
 * Personal, in-console rendering is always allowed; this governs export only.
 */
export function godsEyeLayerExportableToCommercialOutput(layer: string): boolean {
  const sources = GODS_EYE_DATA_PROVENANCE.filter((source) => source.layer === layer);
  if (sources.length === 0) return false;
  return sources.some((source) => source.commercialOutputOk);
}
