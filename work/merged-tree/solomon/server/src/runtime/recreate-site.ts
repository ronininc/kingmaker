// "Go look at their site and rebuild it" — the branded-reconstruction path.
//
// A merchant hands over a URL; Solomon fetches the page AND its stylesheets,
// measures the real brand (name, headline, logo, colours, fonts, section
// structure), and turns those measurements into a build spec. Nothing here is
// invented: every field carries MIMIC provenance and is measured from the source,
// or it is left to the template and recorded in `unmet`. The original HTML is kept
// so the reconstruction can be shown beside it.
//
// Fidelity is a branded reconstruction, not a pixel clone: real colours, copy and
// logo land on Solomon's clean layout. Reproducing the source's exact layout would
// need a headless render, which this path deliberately does not do.

import { profileSite, stylesheetLinks, type SiteProfile } from './web-page-extract.js';
import { specFromProfile, mergeSpecs, parseSiteSpec, describeSpec, type SiteSpec } from './codegen-site-spec.js';
import { fetchPublicPage } from './native-web-fetch.js';
import { BARE_HOST, firstBareHost } from './third-party-web-lookup.js';

const BARE_HOST_ALL = new RegExp(BARE_HOST.source, 'gi');

export interface RecreationResult {
  /** The merged build spec: measured-from-site values, overridden by anything the operator asked for. */
  spec: SiteSpec;
  /** The raw fetched HTML, retained so the original can be rendered beside the rebuild. */
  originalHtml: string;
  profile: SiteProfile;
  /** Operator-readable account of what was honoured and what could not be. */
  describe: string;
  /** Whether the page (and its stylesheets) were actually fetched. */
  fetched: boolean;
  /** Present when the fetch did not happen or was impaired. */
  reason?: string;
}

/**
 * Pure core: given already-fetched HTML (+ optional external CSS text), build the
 * reconstruction spec. No I/O, so it is deterministic and unit-testable.
 */
export function buildRecreationSpec(input: {
  html: string;
  url: string;
  extraCss?: string;
  operatorPrompt?: string;
}): RecreationResult {
  const profile = profileSite(input.html, input.url, { extraCss: input.extraCss });
  const mimic = specFromProfile(profile);
  // The operator always wins over the mimicked site — "rebuild this but in our
  // colours" must land on our colours (mergeSpecs enforces the precedence).
  const operator = parseSiteSpec(input.operatorPrompt ?? '');
  const spec = mergeSpecs(mimic, operator);
  return { spec, originalHtml: input.html, profile, describe: describeSpec(spec), fetched: true };
}

/** Result shape of a governed page fetch, kept minimal so any fetch transport fits. */
export interface FetchedPage {
  ok: boolean;
  html?: string;
  truncated?: boolean;
  reason?: string;
  /** The final URL after any redirects. Relative stylesheets/logos and the snapshot
   * base must resolve against this, not the originally-requested URL, or a redirect
   * (e.g. `/` → `/en/home`) fetches the wrong CSS and drops the brand signals. */
  finalUrl?: string;
}

/**
 * Live path: fetch the page through the caller's governed transport, then fetch a
 * bounded set of its linked stylesheets (real colours/fonts usually live there),
 * and build the spec. The transport is injected so the SSRF/egress gate stays with
 * the caller and this stays testable.
 */
export async function recreateSiteFromUrl(input: {
  url: string;
  operatorPrompt?: string;
  /** The transport is passed the REMAINING fan-out budget so it can bound (abort)
   * each stylesheet fetch at the shared deadline instead of running its own full
   * per-request timeout past it. */
  fetchPage: (url: string, opts?: { timeoutMs?: number }) => Promise<FetchedPage>;
  maxStylesheets?: number;
  /** Wall-clock budget for the stylesheet fan-out, in ms (default 12s). */
  stylesheetBudgetMs?: number;
}): Promise<RecreationResult> {
  const page = await input.fetchPage(input.url);
  if (!page.ok || !page.html) {
    // Fail-closed: no fetch means no measurements. The caller decides whether to
    // fall back to an ungrounded build; it is never silently pretended to be real.
    const empty = buildRecreationSpec({ html: '', url: input.url, operatorPrompt: input.operatorPrompt });
    return { ...empty, fetched: false, reason: page.reason ?? 'The reference site could not be fetched.' };
  }

  // Resolve every relative asset (and the snapshot base) against the FINAL url after
  // redirects, not the originally-requested one — otherwise a redirected page fetches
  // the wrong stylesheets and profiles against a base that no longer exists.
  const baseUrl = page.finalUrl ?? input.url;
  const cssUrls = stylesheetLinks(page.html, baseUrl).slice(0, Math.max(0, input.maxStylesheets ?? 3));
  // A wall-clock budget spanning the stylesheet fan-out, so a page linking slow or
  // many stylesheets cannot hold the request open past it. The remaining budget is
  // handed to each fetch so one begun near the deadline is aborted at it, rather than
  // being allowed to spend the transport's full per-request timeout beyond the cap.
  const deadline = Date.now() + (input.stylesheetBudgetMs ?? 12_000);
  let extraCss = '';
  for (const cssUrl of cssUrls) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    try {
      const css = await input.fetchPage(cssUrl, { timeoutMs: remaining });
      if (css.ok && css.html) extraCss += `\n${css.html}`;
    } catch {
      // A stylesheet that will not load simply is not measured; it never fails the build.
    }
  }

  const result = buildRecreationSpec({
    html: page.html,
    url: baseUrl,
    extraCss,
    operatorPrompt: input.operatorPrompt,
  });
  return { ...result, fetched: true, reason: page.truncated ? 'The page was truncated at the size cap, so later sections may be missing.' : undefined };
}

export interface GroundedRecreation {
  /** Present when the source yielded a measurable brand. */
  groundingSpec?: SiteSpec;
  /** The raw fetched HTML, kept so the original can be shown beside the rebuild. */
  originalHtml?: string;
  sourceUrl: string;
  /** The transcript with every URL stripped, so a raw link never leaks into copy. */
  cleanedPrompt: string;
  /** Operator-facing account: "Grounded from <url>…" or the fail-open reason. */
  note: string;
}

/**
 * The one grounding step, shared by the voice route and the /execute route: detect
 * a URL, fetch the page (and stylesheets) through the SSRF-gated lane, measure the
 * brand, and keep the original. Returns null when there is no URL (an ordinary
 * from-scratch build); fail-open with a stated reason when the fetch does not land.
 */
// A URL alone is not permission to fetch it. Ground only when the operator asked to
// REBUILD/RECREATE from a source — so "add a link to https://x" never triggers an
// eager server-side fetch of an arbitrary page.
const RECREATE_INTENT = /\b(?:re-?build|re-?create|re-?make|redesign|clone|replicate|mimic|copy\s+(?:this|the|that)|based\s+on|modell?ed\s+on|similar\s+to|reverse[\s-]?engineer)\b|\bdigital\s+twin\b/i;

export async function groundRecreationFromTranscript(transcript: string): Promise<GroundedRecreation | null> {
  const sourceUrl = firstSiteInText(transcript);
  if (!sourceUrl) return null;
  if (!RECREATE_INTENT.test(String(transcript ?? ''))) return null;
  // Strip the URL AND the rebuild COMMAND itself, so "rebuild this site <url>" does not survive as
  // "rebuild this site" — otherwise buildPremiumStaticSiteFiles/briefFor turns that command into the
  // visible hero lede and meta description. A grounded reconstruction reads its copy from the measured
  // page (via the groundingSpec) or the brand-based fallback; only a REAL descriptive tail the operator
  // added ("... but make it dark and minimal") is kept. An all-command prompt correctly becomes empty
  // (codegenPrompt is only used on the grounded branch, so empty ⇒ measured/brand copy, never a fallback
  // to the raw transcript).
  const cleanedPrompt = String(transcript ?? '')
    .replace(/\bhttps?:\/\/[^\s"'<>]+/gi, ' ')
    .replace(BARE_HOST_ALL, ' ')
    .replace(/\breverse[\s-]?engineer\b|\b(?:build\s+(?:me\s+)?)?(?:a\s+)?digital\s+twin(?:\s+of(?:\s+it)?)?\b/gi, ' ')
    .replace(/\b(?:re-?build|re-?create|re-?make|redesign|clone|replicate|mimic|copy|based\s+on|modell?ed\s+on|similar\s+to)\b/gi, ' ')
    .replace(/\b(?:this|that|the|our|my|a|an)\s+(?:site|website|web\s*site|page|homepage|home\s*page|store|storefront|shop|brand|business|company)\b/gi, ' ')
    .replace(/^\s*(?:please|for\s+me|can\s+you|could\s+you|i\s+want\s+(?:you\s+to\s+)?|i'?d\s+like\s+(?:you\s+to\s+)?|but|and|then)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const rec = await recreateSiteFromUrl({
    url: sourceUrl,
    operatorPrompt: transcript,
    fetchPage: async (u, opts) => {
      const outcome = await fetchPublicPage(u, {
        reason: 'branded site reconstruction',
        // Bound a stylesheet fetch to the caller's remaining fan-out budget so it is
        // aborted at the deadline rather than spending the full default timeout.
        ...(opts?.timeoutMs != null ? { policy: { timeoutMs: opts.timeoutMs } } : {}),
      });
      return outcome.ok
        ? { ok: true, html: outcome.body, truncated: outcome.truncated, finalUrl: outcome.url }
        : { ok: false, reason: outcome.reason };
    },
  });
  // Retain grounding when ANY real measurement landed — not only brandName/palette. A page with no
  // usable <title> and fewer than two colours can still have a measured H1, typography, CTA, or section
  // structure (each carries MIMIC provenance); rejecting those discarded genuine measurements and
  // generated an unrelated site from the instruction instead.
  const hasMeasuredSignal = rec.fetched && (
    rec.spec.brandName || rec.spec.palette || rec.spec.heroHeadline || rec.spec.logoUrl
    || Object.values(rec.spec.provenance ?? {}).includes('MIMIC')
  );
  if (hasMeasuredSignal) {
    const colourNote = rec.spec.palette ? 'its colours' : 'no measurable colours (they live in unfetched styles)';
    return {
      groundingSpec: rec.spec,
      originalHtml: rec.originalHtml,
      sourceUrl,
      cleanedPrompt,
      note: ` Grounded from ${sourceUrl}: rebuilt ${rec.spec.brandName ?? 'the site'} with ${colourNote}.`,
    };
  }
  return { sourceUrl, cleanedPrompt, note: ` I could not read ${sourceUrl} to ground it (${rec.reason ?? 'no brand measured'}), so I built from your words.` };
}

/** The first http(s) URL in a transcript, so "rebuild this site: <url>" is
 * recognizable. Trailing sentence punctuation and unbalanced closers are trimmed,
 * but a balanced path like `/wiki/Foo_(bar)` is preserved; the result is validated
 * so a malformed string is never handed to the fetcher. */
/** The site a recreation names: a full URL, else a bare domain ("ronininc.org" → https://ronininc.org/). */
export function firstSiteInText(text: string): string | null {
  const url = firstUrlInText(text);
  if (url) return url;
  const host = firstBareHost(text);
  if (!host) return null;
  try { return new URL(`https://${host}`).toString(); } catch { return null; }
}

export function firstUrlInText(text: string): string | null {
  const m = /\bhttps?:\/\/[^\s"'<>]+/i.exec(String(text ?? ''));
  if (!m) return null;
  let url = m[0];
  // Strip trailing sentence punctuation and closing brackets/quotes.
  url = url.replace(/[.,!?;:'"\]}]+$/, '');
  // A trailing ")" is only punctuation when it has no matching "(" in the URL.
  while (url.endsWith(')') && (url.match(/\(/g)?.length ?? 0) < (url.match(/\)/g)?.length ?? 0)) {
    url = url.slice(0, -1);
  }
  try { return new URL(url).toString(); } catch { return null; }
}
