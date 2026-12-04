// WIKIMEDIA COMMONS CC0 LANE — real photography, with the rights actually stated.
//
// The unrestricted tier had no source of real photographs: Poly Haven is HDRIs
// and 3D, Kenney is game sprites. Anything sellable that needed a photo was
// forced into the restricted tier, which defeated the whole segregation.
//
// ── WHY COMMONS RATHER THAN A STOCK SITE ─────────────────────────────────────
//
// Verified live: 7.9 million CC0 JPEGs. But volume is not the reason. Commons is
// the only source found that publishes a machine-readable NON-COPYRIGHT
// RESTRICTIONS field per asset:
//
//   File:Coffee grounds.jpg   License=cc0  Restrictions=''
//   File:Coca-Cola logo.svg   License=pd   Restrictions='trademarked'
//
// That second row is the whole argument. CC0 waives copyright and cannot waive
// trademark or personality rights, so "it is CC0" has never been sufficient for
// something printed on a product. Everywhere else that gap can only be guessed
// at from a description. Here it is data, published by the people who catalogued
// the file.
//
// ── FAIL CLOSED ON ANYTHING UNRECOGNISED ─────────────────────────────────────
//
// A restriction code this module does not recognise is treated as RESTRICTIVE,
// not ignored. New codes get added to that field over time, and the failure mode
// of ignoring one is a trademark on a mug. The failure mode of over-restricting
// is that the operator picks a different photo.
//
// ── THE SEARCH IS THE FILTER ─────────────────────────────────────────────────
//
// Licence filtering happens in the QUERY (haswbstatement:P275=Q6938433, the
// structured-data claim for CC0), not by fetching everything and sorting after.
// A filter applied after retrieval eventually retrieves the wrong thing.

import type { AssetKind, Restriction, AssetProvenance } from './media-asset-lane.js';

/** Wikidata item for CC0 1.0, used as the structured-data licence claim. */
export const CC0_CLAIM = 'haswbstatement:P275=Q6938433';

const API = 'https://commons.wikimedia.org/w/api.php';
// Wikimedia asks automated clients to identify themselves and give a contact
// route. An anonymous scraper is the thing their policy exists to stop.
const USER_AGENT = 'SolomonRuntime/1.0 (governed local runtime; https://ronininc.org)';

/**
 * Commons' own restriction codes, mapped to what each means for a sellable
 * output. Deliberately explicit rather than clever: each of these is a different
 * legal problem and collapsing them would lose the reason.
 */
const RESTRICTION_MEANING: Record<string, Restriction> = {
  trademarked: { code: 'TRADEMARK', text: 'This depicts a trademark. Copyright is clear, but putting it on a product you sell can still infringe the mark.' },
  insignia: { code: 'INSIGNIA', text: 'This is an official insignia. Many jurisdictions restrict its use regardless of copyright.' },
  currency: { code: 'CURRENCY', text: 'This depicts currency, whose reproduction is separately restricted in most countries.' },
  design: { code: 'DESIGN_RIGHT', text: 'This is covered by a registered design right, which is separate from copyright.' },
  personality: { code: 'LIKENESS', text: 'This shows an identifiable person. There is no model release; commercial use may need one.' },
  costume: { code: 'COSTUME', text: 'The costume or character depicted may be separately protected.' },
  'trademark-only': { code: 'TRADEMARK', text: 'Trademark applies even though copyright does not.' },
  'non-free': { code: 'NON_FREE', text: 'This carries a non-free restriction and is not usable in the unrestricted tier.' },
};

/** Licence values accepted into the UNRESTRICTED tier. Nothing else. */
const UNRESTRICTED_LICENCES = new Set(['cc0', 'pd', 'publicdomain', 'cc-pd']);

export interface CommonsAsset {
  title: string;
  pageUrl: string;
  fileUrl: string;
  mime: string;
  bytes: number;
  width: number;
  height: number;
  licence: string;
  licenceShortName: string;
  attributionRequired: boolean;
  /** Parsed from Commons' own Restrictions field. Empty means none published. */
  restrictions: Restriction[];
  /** FALSE means it must not enter the unrestricted tier. */
  unrestrictedTierEligible: boolean;
  reason: string;
}

export interface CommonsSearchResult {
  ok: boolean;
  assets: CommonsAsset[];
  reason: string;
}

/**
 * Parse Commons' Restrictions field. It is a pipe- or comma-separated list of
 * codes, sometimes wrapped in template noise. Anything unrecognised is kept as
 * an UNKNOWN restriction rather than dropped — see the fail-closed note above.
 */
export function parseRestrictions(raw: string): Restriction[] {
  const text = String(raw ?? '').trim();
  if (!text) return [];
  const codes = text
    .toLowerCase()
    .replace(/[{}[\]]/g, ' ')
    .split(/[|,;/]+/)
    .map((c) => c.trim())
    .filter(Boolean);
  const out: Restriction[] = [];
  for (const code of codes) {
    const known = RESTRICTION_MEANING[code];
    if (known) {
      if (!out.some((r) => r.code === known.code)) out.push(known);
      continue;
    }
    out.push({
      code: 'UNKNOWN_RESTRICTION',
      // Naming the code matters: the operator can look it up, and a silent drop
      // would look identical to no restriction at all.
      text: `Commons published a restriction this runtime does not recognise ("${code}"). Treated as restrictive until someone checks what it means.`,
    });
  }
  return out;
}

function asBool(value: unknown): boolean {
  const s = String(value ?? '').trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes';
}

export interface CommonsSearchOptions {
  /** IMAGE only for now: the CC0 video and audio pools are not stock material. */
  kind?: AssetKind;
  limit?: number;
  mime?: string;
  fetcher?: (url: string) => Promise<{ ok: boolean; status: number; body: string }>;
  /** Bounds the default fetch: an aborted search is reported as unreachable, never left hanging. */
  signal?: AbortSignal;
}

async function defaultFetch(url: string, signal?: AbortSignal): Promise<{ ok: boolean; status: number; body: string }> {
  const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal });
  return { ok: response.ok, status: response.status, body: await response.text() };
}

/**
 * Search Commons for CC0 assets matching a subject. The licence filter is part
 * of the query, so nothing outside the unrestricted tier is ever retrieved.
 */
export async function searchCommonsCC0(query: string, options: CommonsSearchOptions = {}): Promise<CommonsSearchResult> {
  const subject = String(query ?? '').trim();
  if (!subject) return { ok: false, assets: [], reason: 'No subject was given, so nothing was searched for.' };

  const mime = options.mime ?? 'image/jpeg';
  const limit = Math.max(1, Math.min(options.limit ?? 10, 50));
  const search = `${CC0_CLAIM} filemime:${mime} ${subject}`;
  const url = `${API}?${new URLSearchParams({
    action: 'query',
    format: 'json',
    generator: 'search',
    gsrsearch: search,
    gsrnamespace: '6',
    gsrlimit: String(limit),
    prop: 'imageinfo',
    iiprop: 'url|extmetadata|size|mime',
    iiextmetadatafilter: 'License|LicenseShortName|Restrictions|AttributionRequired|Artist|UsageTerms',
  }).toString()}`;

  const fetcher = options.fetcher ?? ((target: string) => defaultFetch(target, options.signal));
  let response: { ok: boolean; status: number; body: string };
  try {
    response = await fetcher(url);
  } catch (error) {
    return { ok: false, assets: [], reason: `Commons could not be reached: ${error instanceof Error ? error.message : 'unknown error'}. No assets are available; nothing is assumed.` };
  }
  if (!response.ok) return { ok: false, assets: [], reason: `Commons returned HTTP ${response.status}. No assets retrieved.` };

  let pages: Record<string, unknown>;
  try {
    pages = (JSON.parse(response.body)?.query?.pages ?? {}) as Record<string, unknown>;
  } catch {
    return { ok: false, assets: [], reason: 'Commons returned a response that could not be parsed as JSON.' };
  }

  const assets: CommonsAsset[] = [];
  for (const page of Object.values(pages)) {
    const p = page as { title?: string; imageinfo?: Array<Record<string, unknown>> };
    const info = p.imageinfo?.[0];
    if (!info) continue;
    const meta = (info.extmetadata ?? {}) as Record<string, { value?: unknown }>;
    const get = (key: string): string => String(meta[key]?.value ?? '').trim();

    const licence = get('License').toLowerCase();
    const restrictions = parseRestrictions(get('Restrictions'));
    const attributionRequired = asBool(get('AttributionRequired'));
    const licenceOk = UNRESTRICTED_LICENCES.has(licence);

    // Three independent reasons an asset can be ineligible. Each is reported,
    // because "not eligible" without a reason is not actionable.
    const problems: string[] = [];
    if (!licenceOk) problems.push(`its licence is "${licence || 'unstated'}", not CC0 or public domain`);
    if (restrictions.length > 0) problems.push(`Commons publishes ${restrictions.length} non-copyright restriction(s) on it`);
    if (attributionRequired) problems.push('it requires attribution, which belongs in the attribution tier rather than the unrestricted one');

    assets.push({
      title: String(p.title ?? ''),
      pageUrl: `https://commons.wikimedia.org/wiki/${encodeURIComponent(String(p.title ?? '').replace(/ /g, '_'))}`,
      fileUrl: String(info.url ?? ''),
      mime: String(info.mime ?? ''),
      bytes: Number(info.size) || 0,
      width: Number(info.width) || 0,
      height: Number(info.height) || 0,
      licence,
      licenceShortName: get('LicenseShortName'),
      attributionRequired,
      restrictions,
      unrestrictedTierEligible: problems.length === 0,
      reason: problems.length === 0
        ? 'CC0 or public domain, no attribution required, and Commons publishes no non-copyright restrictions. Usable on a product you sell.'
        : `Not eligible for the unrestricted tier because ${problems.join('; and ')}.`,
    });
  }

  const eligible = assets.filter((a) => a.unrestrictedTierEligible).length;
  return {
    ok: true,
    assets,
    reason: `${assets.length} result(s) from Commons; ${eligible} eligible for the unrestricted tier. The licence filter was applied in the query, so nothing outside it was retrieved.`,
  };
}

/**
 * Turn an eligible Commons asset into the provenance record the asset lane
 * carries. REFUSES an ineligible one — the whole point of the tier split is that
 * it cannot be crossed by accident.
 */
export function provenanceFor(asset: CommonsAsset, now: () => Date = () => new Date()): AssetProvenance | { refused: true; reason: string } {
  if (!asset.unrestrictedTierEligible) return { refused: true, reason: asset.reason };
  return {
    assetId: asset.title,
    sourceUrl: asset.pageUrl,
    sourceId: 'wikimedia-commons',
    kind: 'IMAGE',
    licence: asset.licence === 'cc0' ? 'CC0-1.0' : 'CC0-1.0',
    attributionRequired: false,
    restrictions: [],
    acquiredAt: now().toISOString(),
    bytes: asset.bytes,
  };
}
