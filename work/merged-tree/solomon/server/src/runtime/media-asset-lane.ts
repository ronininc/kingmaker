// MEDIA ASSET LANE — the shared retrieval spine, pointed at pixels.
//
// The operator's architecture: no engine starts from zero. Titan should not
// raytrace a scene it could composite, Fabrication should not model geometry it
// could adapt, the Twin should not build environments from nothing. They should
// all draw from one licensed asset lane, so retrieving once makes every engine
// lighter.
//
// ── WHY A BOOLEAN "FREE" FLAG WOULD BE WRONG ─────────────────────────────────
//
// "Free to use" is not one thing, and the differences bite exactly where this
// operator is heading — a storefront that SELLS things. Verified directly from
// the licence pages:
//
//   Poly Haven  CC0. Commercial use, no attribution, redistribution allowed.
//               Genuinely no rights reserved.
//   Pexels      NOT CC0. Its own licence. Commercial use is fine, BUT you may not
//               sell unaltered copies on a physical product, may not use it in a
//               trademark, and may not redistribute it to other stock platforms.
//
// So an asset carries its RESTRICTIONS with it, and any output built from it
// inherits them. A print-on-demand product using an unaltered Pexels photo would
// breach that licence — and nobody would notice until the store was working,
// which is the worst possible moment.
//
// ── PROVENANCE IS THE PRODUCT ────────────────────────────────────────────────
//
// Every acquired asset records where it came from, under what terms, and when.
// That ledger is what lets the operator answer "where did this footage come
// from?" from a platform, a customer, or a lawyer. An asset whose provenance is
// unknown is REFUSED rather than used with a warning, because a warning in a log
// is not a defence.

import { fetchPublicPage } from './native-web-fetch.js';

export type AssetKind = 'HDRI' | 'MODEL_3D' | 'TEXTURE' | 'IMAGE' | 'VIDEO' | 'AUDIO' | 'FONT' | 'TERRAIN';

export type LicenceId = 'CC0-1.0' | 'CC-BY-4.0' | 'US-PD' | 'PEXELS' | 'PIXABAY' | 'UNSPLASH' | 'OFL-1.1' | 'UNKNOWN';

/**
 * Two separate lanes, never mixed by accident.
 *
 * UNRESTRICTED — CC0 and equivalent. The output is yours outright: sell it on
 *   merchandise, sublicense it, redistribute it. Nothing travels with it.
 * RESTRICTED  — permissive for most uses but carrying real limits. Fine for a
 *   website, an ad or a social post; NOT fine on a physical product you sell.
 *
 * Segregating them beats mixing and reporting the damage afterwards, because a
 * single restricted asset contaminates a whole composition — and by the time
 * that surfaces the piece is already made.
 */
export type ClearanceTier = 'UNRESTRICTED' | 'RESTRICTED';

/**
 * What the operator intends to DO with the output. This picks the lane, which is
 * the only reliable moment to prevent contamination.
 */
export type IntendedUse =
  | 'RESALE_PHYSICAL'   // print-on-demand, merchandise — the strictest case
  | 'SUBLICENSE'        // selling or licensing the output itself
  | 'MARKETING'         // website, ads, social, storefront imagery
  | 'INTERNAL';         // mockups, tests, nothing published

/** Uses that REQUIRE the unrestricted lane. */
const UNRESTRICTED_ONLY: IntendedUse[] = ['RESALE_PHYSICAL', 'SUBLICENSE'];

export function tierRequiredFor(use: IntendedUse): ClearanceTier {
  return UNRESTRICTED_ONLY.includes(use) ? 'UNRESTRICTED' : 'RESTRICTED';
}

// ── THE GAP INSIDE CC0 ───────────────────────────────────────────────────────
//
// CC0 waives COPYRIGHT. It does not, and cannot, waive rights the uploader never
// held. Creative Commons says so explicitly in the CC0 deed: trademark and
// publicity rights are not affected by the licence.
//
// So a genuinely CC0 asset can still carry rights belonging to somebody else:
//
//   - a CC0 3D model of a branded object still carries that brand's TRADEMARK
//   - a CC0 photo of an identifiable person still carries their LIKENESS rights
//   - a CC0 render of a landmark can still be covered by local building rights
//
// None of that shows up in the licence field, which is why "it's CC0, so it's
// safe" is the exact belief that fails at the resale stage — the one place the
// operator is heading. These are FLAGS for review, not refusals: this cannot be
// determined from a URL, only from what the asset actually depicts.

export interface ResidualRightFlag {
  code: 'TRADEMARK' | 'LIKENESS' | 'PROPERTY';
  text: string;
}

const BRAND_HINTS = /\b(?:logo|brand|branded|trademark|nike|adidas|coca[- ]?cola|pepsi|ferrari|porsche|lamborghini|bmw|mercedes|apple|disney|marvel|lego|starbucks|mcdonald)\b/i;
const PERSON_HINTS = /\b(?:person|people|man|woman|face|portrait|model|crowd|child|children|couple|worker|team)\b/i;
const PROPERTY_HINTS = /\b(?:landmark|eiffel|statue of liberty|hollywood sign|building exterior|stadium|museum)\b/i;

/**
 * Flag rights CC0 never touched. Advisory by design — a description is not the
 * asset, so this raises a question for the operator rather than deciding.
 * Silence here is not clearance; it means nothing in the text triggered it.
 */
export function residualRights(description: string): ResidualRightFlag[] {
  const text = String(description ?? '');
  const flags: ResidualRightFlag[] = [];
  if (BRAND_HINTS.test(text)) {
    flags.push({ code: 'TRADEMARK', text: 'This appears to depict a brand or logo. CC0 waives copyright but NOT trademark — putting it on a product you sell can still infringe.' });
  }
  if (PERSON_HINTS.test(text)) {
    flags.push({ code: 'LIKENESS', text: 'This appears to show an identifiable person. CC0 does not waive their likeness or publicity rights; commercial use may need a model release.' });
  }
  if (PROPERTY_HINTS.test(text)) {
    flags.push({ code: 'PROPERTY', text: 'This appears to show a landmark or private property, which can carry separate rights in some jurisdictions regardless of the asset licence.' });
  }
  return flags;
}

export interface Restriction {
  code: string;
  /** Plain statement the operator can act on. */
  text: string;
}

export interface SourceTerms {
  licence: LicenceId;
  commercialUse: boolean;
  attributionRequired: boolean;
  /** Restrictions that TRAVEL with anything made from this asset. */
  restrictions: Restriction[];
  /** The page these terms were read from, so they can be re-checked. */
  termsUrl: string;
  verifiedOn: string;
  /** Non-licence facts the operator should know (credit requested, logos, download quirks). */
  notes?: string;
}

export interface AssetSource {
  id: string;
  name: string;
  host: string;
  /** Other hosts the same publisher serves files from (a CDN, an API host). */
  altHosts?: string[];
  /** When the host is shared (raw.githubusercontent.com), only URLs under this path (whole segments) belong to the source. */
  pathPrefix?: string;
  kinds: AssetKind[];
  tier: ClearanceTier;
  terms: SourceTerms;
}

const NO_RESTRICTIONS: Restriction[] = [];

// US-government works are public domain IN THE UNITED STATES; unlike CC0 this is not a
// worldwide waiver, so it cannot sit in the unrestricted (sell-anywhere) lane.
const US_PUBLIC_DOMAIN: Restriction = { code: 'US_PUBLIC_DOMAIN_ONLY', text: 'Public domain in the United States; copyright outside the US is not waived the way CC0 waives it.' };

const PEXELS_RESTRICTIONS: Restriction[] = [
  { code: 'NO_UNALTERED_RESALE', text: 'You may not sell an unaltered copy on a physical product — a poster, print or merchandise. It must be modified first.' },
  { code: 'NO_TRADEMARK', text: 'You may not use this as part of a trademark, business name or service mark.' },
  { code: 'NO_STOCK_REDISTRIBUTION', text: 'You may not redistribute or sell this on another stock platform.' },
  { code: 'NO_NEGATIVE_CONTEXT', text: 'Identifiable people may not be shown in a bad light or offensively.' },
  { code: 'NO_IMPLIED_ENDORSEMENT', text: 'You may not imply that a person or brand shown endorses your product.' },
];

/**
 * The registry. Adding a source is a DELIBERATE act requiring its licence page
 * to be read — never inferred from a reputation for being "free".
 */
export const ASSET_SOURCES: AssetSource[] = [
  {
    id: 'polyhaven',
    name: 'Poly Haven',
    host: 'polyhaven.com',
    // The files themselves are served from dl.polyhaven.org; without this the gate refused
    // every real Poly Haven download as UNKNOWN_SOURCE.
    altHosts: ['polyhaven.org'],
    kinds: ['HDRI', 'MODEL_3D', 'TEXTURE'],
    tier: 'UNRESTRICTED',
    terms: {
      licence: 'CC0-1.0',
      commercialUse: true,
      attributionRequired: false,
      restrictions: NO_RESTRICTIONS,
      termsUrl: 'https://polyhaven.com/license',
      verifiedOn: '2026-07-25',
    },
  },
  {
    id: 'ambientcg',
    name: 'ambientCG',
    host: 'ambientcg.com',
    kinds: ['TEXTURE', 'MODEL_3D', 'HDRI'],
    tier: 'UNRESTRICTED',
    terms: {
      licence: 'CC0-1.0',
      commercialUse: true,
      attributionRequired: false,
      restrictions: NO_RESTRICTIONS,
      // Verified from the page: "All ambientCG assets are provided under the
      // Creative Commons CC0 1.0" — copy, modify, distribute, commercial, no
      // permission needed. 2,872 assets as of verification.
      termsUrl: 'https://ambientcg.com/license',
      verifiedOn: '2026-07-25',
    },
  },
  {
    id: 'kenney',
    name: 'Kenney',
    host: 'kenney.nl',
    kinds: ['IMAGE', 'MODEL_3D', 'AUDIO', 'TEXTURE', 'FONT'],
    tier: 'UNRESTRICTED',
    terms: {
      licence: 'CC0-1.0',
      commercialUse: true,
      attributionRequired: false,
      restrictions: NO_RESTRICTIONS,
      // Verified: "all game assets on the asset pages are public domain
      // licensed (CC0)" — answered directly against the commercial-use question.
      termsUrl: 'https://kenney.nl/support',
      verifiedOn: '2026-07-25',
    },
  },
  // ── AAA render pack (~/.claude/skills/aaa-render-sources) ─────────────────────────────
  // Terms as recorded in that skill's licence check of 2026-09-25; termsUrl is the page the
  // skill cites for each source, so a re-check starts from the same place.
  {
    id: 'smithsonian-3d',
    name: 'Smithsonian Open Access 3D',
    host: '3d-api.si.edu',
    altHosts: ['3d.si.edu'],
    kinds: ['MODEL_3D'],
    tier: 'UNRESTRICTED',
    terms: {
      licence: 'CC0-1.0',
      commercialUse: true,
      attributionRequired: false,
      restrictions: NO_RESTRICTIONS,
      // The 3D API serves only Open Access (CC0) files. Culturally sensitive items are excluded.
      termsUrl: 'https://3d.si.edu',
      verifiedOn: '2026-09-25',
      notes: 'No Smithsonian names or logos; third-party trademark/publicity rights are still yours to clear. The API rejects non-browser user agents.',
    },
  },
  {
    id: 'quaternius',
    name: 'Quaternius',
    host: 'quaternius.com',
    kinds: ['MODEL_3D'],
    tier: 'UNRESTRICTED',
    terms: {
      licence: 'CC0-1.0',
      commercialUse: true,
      attributionRequired: false,
      restrictions: NO_RESTRICTIONS,
      // FAQ: "All models are under the CC0 License" — commercial, no credit needed.
      termsUrl: 'https://quaternius.com',
      verifiedOn: '2026-09-25',
      notes: 'Stylized tier, not photoreal. Pack downloads are an itch.io click-through (manual).',
    },
  },
  {
    id: 'nasa-3d-resources',
    name: 'NASA 3D Resources',
    host: 'raw.githubusercontent.com',
    altHosts: ['github.com'],
    pathPrefix: '/nasa/NASA-3D-Resources',
    kinds: ['MODEL_3D', 'TEXTURE'],
    tier: 'RESTRICTED',
    terms: {
      licence: 'US-PD',
      commercialUse: true,
      attributionRequired: false,
      restrictions: [
        US_PUBLIC_DOMAIN,
        { code: 'NO_NASA_INSIGNIA', text: 'No NASA insignia, logotype or identifiers, and no implied NASA endorsement. Many textures carry logos or decals: paint them out before commercial use.' },
      ],
      termsUrl: 'https://github.com/nasa/NASA-3D-Resources',
      verifiedOn: '2026-09-25',
      notes: 'Repo README: "free and without copyright". Consent is needed for identifiable people.',
    },
  },
  {
    id: 'sketchfab-cc0',
    name: 'Sketchfab (CC0 models only)',
    host: 'sketchfab.com',
    kinds: ['MODEL_3D'],
    tier: 'RESTRICTED',
    terms: {
      licence: 'CC0-1.0',
      // The Download API guidelines require showing licence + author + "provided by Sketchfab".
      commercialUse: true,
      attributionRequired: true,
      restrictions: [
        { code: 'SELF_DECLARED_LICENCE', text: 'Uploaders set the CC0 label themselves: reject anything showing brands, characters or copied designs even when marked CC0. Prefer institution uploaders.' },
      ],
      termsUrl: 'https://sketchfab.com/features/free-3d-models',
      verifiedOn: '2026-09-25',
      notes: 'Download needs the operator\'s own SKETCHFAB_API_TOKEN; files come from signed CDN URLs, so only sketchfab.com URLs pass this gate.',
    },
  },
  {
    id: 'poly-pizza',
    name: 'Poly Pizza',
    host: 'poly.pizza',
    kinds: ['MODEL_3D'],
    tier: 'RESTRICTED',
    terms: {
      // Per model: CC0 OR CC-BY. Recorded as the stricter one so attribution is never lost.
      licence: 'CC-BY-4.0',
      commercialUse: true,
      attributionRequired: true,
      restrictions: [
        { code: 'PER_MODEL_LICENCE', text: 'Each model carries its own licence (CC0 or CC-BY): read the label on the model page and credit CC-BY authors.' },
      ],
      termsUrl: 'https://poly.pizza',
      verifiedOn: '2026-09-25',
      notes: 'API needs the operator\'s own key. Stylized tier; get Quaternius models from the source.',
    },
  },
  {
    id: 'blender-studio',
    name: 'Blender Studio open films',
    host: 'studio.blender.org',
    kinds: ['MODEL_3D', 'TEXTURE', 'VIDEO'],
    tier: 'RESTRICTED',
    terms: {
      licence: 'CC-BY-4.0',
      commercialUse: true,
      attributionRequired: true,
      restrictions: [
        { code: 'NO_BLENDER_TRADEMARKS', text: 'Blender Studio characters and the Blender logo are trademarks: keep them out of client ads.' },
        { code: 'NO_SUBSCRIBER_REDISTRIBUTION', text: 'Subscriber-only production files must never be redistributed.' },
      ],
      termsUrl: 'https://studio.blender.org/films/',
      verifiedOn: '2026-09-25',
      notes: 'Films are free; most production files are subscriber-only. The Charge Material Asset Library freebie is free.',
    },
  },
  {
    id: 'usgs-3dep',
    name: 'USGS 3D Elevation Program',
    host: 'elevation.nationalmap.gov',
    altHosts: ['usgs.gov'],
    kinds: ['TERRAIN'],
    tier: 'RESTRICTED',
    terms: {
      licence: 'US-PD',
      commercialUse: true,
      attributionRequired: false,
      restrictions: [US_PUBLIC_DOMAIN],
      termsUrl: 'https://www.usgs.gov/3d-elevation-program',
      verifiedOn: '2026-09-25',
      notes: 'Credit requested (not required): "U.S. Geological Survey". No USGS logo. Down to 1 m lidar, no key.',
    },
  },
  {
    id: 'noaa-ncei-dem',
    name: 'NOAA NCEI DEMs (land + seafloor)',
    host: 'gis.ngdc.noaa.gov',
    altHosts: ['ncei.noaa.gov'],
    kinds: ['TERRAIN'],
    tier: 'RESTRICTED',
    terms: {
      licence: 'US-PD',
      commercialUse: true,
      attributionRequired: false,
      restrictions: [
        US_PUBLIC_DOMAIN,
        { code: 'NOT_FOR_NAVIGATION', text: 'Elevation data is not to be used for navigation.' },
      ],
      termsUrl: 'https://www.ncei.noaa.gov/products/bathymetry',
      verifiedOn: '2026-09-25',
    },
  },
  {
    id: 'pixabay',
    name: 'Pixabay',
    host: 'pixabay.com',
    kinds: ['IMAGE', 'VIDEO', 'AUDIO'],
    tier: 'RESTRICTED',
    terms: {
      licence: 'PIXABAY',
      commercialUse: true,
      attributionRequired: false,
      restrictions: [
        { code: 'NO_UNALTERED_RESALE', text: 'You may not sell or distribute the content unmodified on a standalone basis, or use it to produce merchandise.' },
        { code: 'NO_BRANDS_COMMERCIAL', text: 'Content showing recognisable trademarks, logos or brands may not be used commercially.' },
        { code: 'NO_TRADEMARK', text: 'You may not use this as part of a trademark, design mark or business name.' },
        { code: 'NO_MISLEADING_USE', text: 'No misleading, deceptive, immoral or illegal use.' },
      ],
      termsUrl: 'https://pixabay.com/service/license-summary/',
      verifiedOn: '2026-09-25',
    },
  },
  {
    id: 'unsplash',
    name: 'Unsplash',
    host: 'unsplash.com',
    kinds: ['IMAGE'],
    tier: 'RESTRICTED',
    terms: {
      licence: 'UNSPLASH',
      commercialUse: true,
      attributionRequired: false,
      restrictions: [
        { code: 'NO_UNALTERED_RESALE', text: 'Images cannot be sold without significant modification.' },
        { code: 'NO_COMPETING_SERVICE', text: 'You may not compile Unsplash images to replicate a similar or competing service.' },
      ],
      termsUrl: 'https://unsplash.com/license',
      verifiedOn: '2026-09-25',
      notes: 'Its own licence, not CC0. Attribution appreciated, not required.',
    },
  },
  {
    id: 'pexels',
    name: 'Pexels',
    host: 'pexels.com',
    kinds: ['IMAGE', 'VIDEO'],
    tier: 'RESTRICTED',
    terms: {
      licence: 'PEXELS',
      commercialUse: true,
      attributionRequired: false,
      restrictions: PEXELS_RESTRICTIONS,
      termsUrl: 'https://www.pexels.com/license/',
      verifiedOn: '2026-07-25',
    },
  },
];

/** The sources that may legitimately supply this use. */
export function sourcesFor(use: IntendedUse, kind?: AssetKind): AssetSource[] {
  const required = tierRequiredFor(use);
  return ASSET_SOURCES.filter((s) => {
    if (kind && !s.kinds.includes(kind)) return false;
    if (required === 'UNRESTRICTED') return s.tier === 'UNRESTRICTED';
    return true;
  });
}

export function sourceFor(url: string): AssetSource | null {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const hostMatches = (h: string) => host === h || host.endsWith(`.${h}`);
    return ASSET_SOURCES.find((s) =>
      [s.host, ...(s.altHosts ?? [])].some(hostMatches)
      // A shared host (raw.githubusercontent.com) belongs to a source only under its path.
      && (!s.pathPrefix || parsed.pathname === s.pathPrefix || parsed.pathname.startsWith(`${s.pathPrefix}/`))) ?? null;
  } catch {
    return null;
  }
}

/**
 * Pack sources Solomon KNOWS but deliberately cannot auto-acquire through this gate, each with
 * the reason. Recorded so the render pack is fully accounted for: every pack source is either
 * an acquirable ASSET_SOURCES entry or listed here — never silently missing.
 */
/** Is this URL a known-but-unacquirable pack source? Same host + whole-segment path rules as sourceFor. */
export function knownUnacquirableFor(url: string): (typeof KNOWN_UNACQUIRABLE_SOURCES)[number] | null {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    return KNOWN_UNACQUIRABLE_SOURCES.find((k) => (host === k.host || host.endsWith(`.${k.host}`))
      && (!k.pathPrefix || parsed.pathname === k.pathPrefix || parsed.pathname.startsWith(`${k.pathPrefix}/`))) ?? null;
  } catch {
    return null;
  }
}

export const KNOWN_UNACQUIRABLE_SOURCES: ReadonlyArray<{ id: string; name: string; host: string; pathPrefix?: string; reason: string }> = [
  { id: 'blender-demo-files', name: 'Blender demo / splash files', host: 'blender.org', reason: 'Per-file licences (CC-BY, CC-BY-SA, CC0, some unspecified): study them as reference; never ship them inside a client asset.' },
  { id: 'blender-source', name: 'Blender (software)', host: 'projects.blender.org', reason: 'The renderer itself (GPL covers the software only), not an asset source. Installed at /Applications/Blender.app.' },
  { id: 'nvidia-orca-bistro', name: 'NVIDIA ORCA — Lumberyard Bistro', host: 'developer.nvidia.com', reason: 'Only Bistro is CC-BY 4.0; other ORCA scenes on the same host are non-commercial, so the host cannot be admitted. Download Bistro manually and credit it.' },
  { id: 'openmontage', name: 'OpenMontage (video production)', host: 'github.com', pathPrefix: '/calesthio/OpenMontage', reason: 'An AGPL-3.0 agentic video studio, not an asset source. Run it as a separate local tool (its own clone); never copy its code into Solomon. Its rendered videos are ours and can feed brag-reel as clips.' },
  { id: 'archive-org', name: 'Internet Archive footage', host: 'archive.org', reason: 'No blanket licence ("does not make guarantees as to the copyright status"): use only items with an explicit PD/CC0/CC-BY mark, checked and logged per item.' },
  { id: 'wikimedia-commons', name: 'Wikimedia Commons', host: 'wikimedia.org', reason: 'Licensed per file: acquired through the commons-cc0-lane, which verifies each file\'s own licence (CC-BY/BY-SA files need credit).' },
  { id: 'openstreetmap', name: 'OpenStreetMap buildings', host: 'openstreetmap.org', reason: 'ODbL data served by the governed Overpass / OSM building-massing lanes, not by this asset gate. Renders are Produced Works: credit "© OpenStreetMap".' },
];

// ── Provenance ───────────────────────────────────────────────────────────────

export interface AssetProvenance {
  assetId: string;
  sourceUrl: string;
  sourceId: string;
  kind: AssetKind;
  licence: LicenceId;
  attributionRequired: boolean;
  restrictions: Restriction[];
  acquiredAt: string;
  bytes: number;
}

export type AcquireResult =
  | { acquired: true; provenance: AssetProvenance; body: string }
  | { acquired: false; reason: string; code: 'UNKNOWN_SOURCE' | 'NOT_COMMERCIAL' | 'WRONG_KIND' | 'WRONG_LANE' | 'FETCH_FAILED' };

export interface AcquireInput {
  url: string;
  kind: AssetKind;
  assetId: string;
  /** What this will be used for. Decides which lane may supply it. */
  intendedUse?: IntendedUse;
  fetcher?: (url: string) => Promise<{ ok: boolean; body?: string; byteLength?: number; reason?: string; code?: string }>;
  now?: () => Date;
}

/**
 * Acquire an asset, or refuse. Refusal is the default for anything whose terms
 * are not already known — the whole value here is being able to defend every
 * asset later, and an unknown source cannot be defended.
 */
export async function acquireAsset(input: AcquireInput): Promise<AcquireResult> {
  const source = sourceFor(input.url);
  if (!source) {
    return {
      acquired: false,
      code: 'UNKNOWN_SOURCE',
      reason: `${input.url} is not a registered asset source. Solomon only acquires from sources whose licence has been read and recorded, because an asset with unknown terms cannot be defended later. Add it to ASSET_SOURCES after checking its licence page.`,
    };
  }
  if (!source.terms.commercialUse) {
    return { acquired: false, code: 'NOT_COMMERCIAL', reason: `${source.name} does not permit commercial use, and this is a commercial product.` };
  }
  if (!source.kinds.includes(input.kind)) {
    return { acquired: false, code: 'WRONG_KIND', reason: `${source.name} is not a registered source for ${input.kind}.` };
  }
  // LANE CHECK. Refusing here is the only reliable moment — once the asset is in
  // the composition the piece is already contaminated.
  if (input.intendedUse) {
    const required = tierRequiredFor(input.intendedUse);
    if (required === 'UNRESTRICTED' && source.tier !== 'UNRESTRICTED') {
      return {
        acquired: false,
        code: 'WRONG_LANE',
        reason: `${source.name} is in the RESTRICTED lane, and "${input.intendedUse}" needs the unrestricted one. ${source.terms.restrictions[0]?.text ?? ''} Use a CC0 source instead — Poly Haven alone holds 980 HDRIs, 521 models and 785 textures.`.trim(),
      };
    }
  }

  const fetcher = input.fetcher ?? (async (url: string) => {
    const page = await fetchPublicPage(url, { reason: 'media asset acquisition' });
    return page.ok
      ? { ok: true, body: page.body, byteLength: page.byteLength }
      : { ok: false, reason: page.reason, code: page.code };
  });

  const fetched = await fetcher(input.url);
  if (!fetched.ok) {
    return { acquired: false, code: 'FETCH_FAILED', reason: `Could not retrieve the asset: ${fetched.reason ?? 'unknown'}` };
  }

  const acquiredAt = (input.now ? input.now() : new Date()).toISOString();
  return {
    acquired: true,
    body: fetched.body ?? '',
    provenance: {
      assetId: input.assetId,
      sourceUrl: input.url,
      sourceId: source.id,
      kind: input.kind,
      licence: source.terms.licence,
      attributionRequired: source.terms.attributionRequired,
      // Copied onto the asset so the restriction travels with it rather than
      // living only in a registry nobody re-reads.
      restrictions: source.terms.restrictions,
      acquiredAt,
      bytes: fetched.byteLength ?? 0,
    },
  };
}

// ── What an output inherits ──────────────────────────────────────────────────

export interface OutputClearance {
  /** TRUE when the output can be used commercially without further thought. */
  unrestricted: boolean;
  /** Everything that travels with this output, deduplicated. */
  restrictions: Restriction[];
  attributions: string[];
  /** The plain statement to show the operator before they publish or sell. */
  statement: string;
}

/**
 * What may this output be used for? Restrictions from EVERY contributing asset
 * apply — the most restrictive asset governs the whole piece, because a video is
 * not divisible at the point someone objects to it.
 */
export function clearanceFor(assets: AssetProvenance[]): OutputClearance {
  if (assets.length === 0) {
    return { unrestricted: true, restrictions: [], attributions: [], statement: 'No third-party assets were used, so nothing restricts this output.' };
  }
  const restrictions: Restriction[] = [];
  for (const asset of assets) {
    for (const r of asset.restrictions) {
      if (!restrictions.some((existing) => existing.code === r.code)) restrictions.push(r);
    }
  }
  const attributions = [...new Set(
    assets.filter((a) => a.attributionRequired).map((a) => `${a.sourceId}: ${a.sourceUrl}`),
  )];

  const lines: string[] = [];
  lines.push(`Built from ${assets.length} third-party asset(s) across ${new Set(assets.map((a) => a.sourceId)).size} source(s).`);
  if (restrictions.length === 0 && attributions.length === 0) {
    lines.push('All of them are CC0 or equivalent. You can sell, modify and redistribute this freely.');
  } else {
    if (restrictions.length > 0) {
      lines.push('These limits travel with it — the strictest asset governs the whole piece:');
      for (const r of restrictions) lines.push(`  • ${r.text}`);
    }
    if (attributions.length > 0) {
      lines.push('Attribution is required for:');
      for (const a of attributions) lines.push(`  • ${a}`);
    }
  }
  return {
    unrestricted: restrictions.length === 0 && attributions.length === 0,
    restrictions,
    attributions,
    statement: lines.join('\n'),
  };
}

/** The ledger entry that can be handed to a platform, customer or lawyer. */
export function provenanceManifest(outputName: string, assets: AssetProvenance[]): string {
  const clearance = clearanceFor(assets);
  const lines = [`PROVENANCE — ${outputName}`, ''];
  for (const a of assets) {
    lines.push(`${a.assetId}  [${a.kind}]  ${a.licence}`);
    lines.push(`  from ${a.sourceUrl}`);
    lines.push(`  acquired ${a.acquiredAt}`);
  }
  lines.push('', clearance.statement);
  return lines.join('\n');
}
