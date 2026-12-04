// BACKGROUND SOURCE CAPTURE — the missing server half of the "see the source as it exists online"
// loop. The client half has existed for months: App.tsx listens on the tenant turn feed for events
// carrying meta.{proofId, previewUrl} and mergeSourcePreview() upgrades the already-rendered evidence
// box from its text fallback to the REAL page pixels. No server code ever emitted that event — and the
// sync capture lane (8s hard cap, inside the turn) timed out on every cold Chrome launch on an 8GB
// host — so every box fell back to boilerplate text. This lane fixes the root:
//
//   answer commits FAST (no capture on the critical path)
//     → this lane captures each accepted source's actual page in the background (generous timeout)
//       → each landed capture is PUBLISHED onto the turn feed (meta.proofId + meta.previewUrl)
//         → the client merges it into the live box: text → the real page, seconds later.
//
// Honest by construction: a failed capture logs WHY at warn (never silently) and the box simply keeps
// its text fallback; nothing is faked. Sequential + bounded — one Chrome at a time on an 8GB host.

import { logger } from '../utils/logging.js';
import {
  captureEvidenceScreenshot,
  createEvidenceScreenshotCaptureBudget,
} from './evidence-screenshot-capture.js';
import { publishTurnEvent } from './turn-feed.js';
import { associateResearchRegion } from './vision-grounding-consumers.js';
import { claimResearchTurn, logResearchTurn, selectCapturesForResearchTurn } from '../intelligence/research-effort.js';

export interface CaptureSourceRef {
  url?: string;
  proofId?: string;
  previewUrl?: string;
  label?: string;
  /** The exact passage the answer rests on — the capture scrolls to and highlights it. */
  relevantPassage?: string;
  /** The source's provenance (web/news/reasoning/deterministic_tool/…), so the zero-capture log can say WHY. */
  provenance?: string;
}

/** Build a scroll-to-text fragment (#:~:text=…) so Chrome lands the capture ON the passage the
 *  answer actually used, natively highlighted — the box then shows the RELEVANT section of the
 *  page, not whatever happened to be above the fold. Fail-open: a fragment that matches nothing
 *  just loads the top of the page. Commas and dashes are syntax in text fragments — hard-encoded. */
export function textFragmentFor(source: CaptureSourceRef): string | null {
  const raw = String(source.relevantPassage ?? '').replace(/^Current indexed headline:\s*/i, '').trim()
    || String(source.label ?? '').trim();
  if (!raw) return null;
  // Search snippets ELIDE ("A … B"). An ellipsis inside the fragment matches nothing on the real page,
  // so steer on the LONGEST contiguous run — the largest piece of the page the answer provably quoted
  // (the rule the retired source-capture.locatePassage used, applied where captures actually run).
  const runs = raw.split(/\s*(?:\.\.\.|…)\s*/).map((r) => r.trim()).filter(Boolean);
  const longest = runs.sort((a, b) => b.length - a.length)[0] ?? raw;
  const words = longest.split(/\s+/).slice(0, 8).join(' ').replace(/["'“”‘’]/g, '').replace(/[.!?]+$/, '').trim();
  if (words.length < 12) return null;
  return encodeURIComponent(words).replace(/-/g, '%2D').replace(/,/g, '%2C');
}

const MAX_BACKGROUND_CAPTURES = 5;
// Measured on the 8GB host: a heavy page through the egress proxy needs ~25-40s to load + rasterize.
// This lane is OFF the turn's critical path (sequential, one Chrome at a time), so it can afford the
// honest budget — worst case a 5-source turn finishes its box upgrades within ~4 minutes, each landing
// live as it completes. The file watcher collects light pages in ~5-7s.
const PER_CAPTURE_TIMEOUT_MS = 45_000;
// One background run at a time process-wide: a second turn's captures queue behind the first
// rather than racing multiple Chromes on a small machine. Depth-capped so a chatty session can
// never build an unbounded backlog of multi-minute capture batches.
let chain: Promise<void> = Promise.resolve();
let pendingBatches = 0;
const MAX_PENDING_BATCHES = 3;

/**
 * Queue background captures for a turn's accepted online sources. Fire-and-forget: returns
 * immediately, never throws into the turn, and publishes each landed capture onto the turn feed
 * so the client upgrades the matching evidence box in place.
 */
/**
 * A URL worth a full-page browser CAPTURE (a readable article/page), vs a data/API endpoint whose
 * value is the DATA already fetched — not a 13–30s screenshot of raw JSON. Skipping API/data URLs was
 * the biggest single latency waste on simple turns (e.g. a weather ask captured the open-meteo JSON
 * forecast as a "page"). Pure + conservative: only clear API/data endpoints are skipped; real article
 * pages (news, wikis, docs) still capture as evidence.
 */
export function isCapturablePage(rawUrl: string): boolean {
  let u: URL;
  try { u = new URL(rawUrl); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  // API hosts: api.x, x-api.y, x.api.y — and known keyless data providers whose "page" is JSON.
  if (host.startsWith('api.') || host.includes('-api.') || host.includes('.api.')) return false;
  if (/(^|\.)open-meteo\.com$/.test(host)) return false;
  // Data-file endpoints: the payload is structured data, not a readable page.
  if (/\.(json|xml|csv|geojson|txt)$/.test(u.pathname.toLowerCase())) return false;
  return true;
}

/**
 * Ground a captured page image to the REGION that depicts the passage the answer rests on, so the
 * evidence box can highlight the real pixels instead of guessing above-the-fold. Delegates to the
 * MIT Florence-2 vision-grounding lane ([[tss-vision-grounding-lane]]) which is OFF BY DEFAULT — so
 * this is a fast no-op (returns null, zero compute) on every host until the operator installs the
 * vision sidecar. Fail-open by construction: no screenshot, too-short passage, unavailable lane, or
 * any error → null, and the capture publishes exactly as before. Returns a normalized [x,y,w,h].
 */
export async function groundCaptureRegion(params: {
  screenshotPath?: string;
  relevantPassage?: string;
}): Promise<[number, number, number, number] | null> {
  const passage = String(params.relevantPassage ?? '')
    .replace(/^Current indexed headline:\s*/i, '').trim();
  if (!params.screenshotPath || passage.length < 6) return null;
  try {
    const target = await associateResearchRegion({ imagePath: params.screenshotPath, passage });
    return target.available && target.best ? target.best.box : null;
  } catch {
    return null; // grounding is an enhancement — it never breaks a landed capture
  }
}

export function queueSourceCaptures(params: {
  tenantId: string;
  conversationId: string;
  sources: CaptureSourceRef[];
  /** The turn's input mode — a SIMPLE voice research turn captures only the sources it actually read. */
  mode?: 'voice' | 'text';
}): { queued: number } {
  // proofId is OPTIONAL — a source with a real page URL gets captured regardless; the client merges
  // the landed capture by proofId OR by url. (The original proofId-required filter silently dropped
  // every research source — a silent queued:0, the exact failure mode this lane exists to kill.)
  // API/data endpoints are excluded (isCapturablePage): their evidence is the DATA already fetched,
  // not a slow screenshot of JSON — the biggest latency waste on simple weather/lookup turns.
  const capturable = (params.sources ?? [])
    .filter((s) => !!s && typeof s.url === 'string' && /^https?:\/\//i.test(s.url) && !s.previewUrl && isCapturablePage(s.url));
  // PROPORTIONAL RESEARCH (research-effort.ts): when these sources came from a budgeted research turn,
  // capture no more pages than that turn READ (never a headline it only listed), and on a SIMPLE voice
  // turn only the sources the answer actually quoted. The research turn's one log line lands here, with
  // the capture count in it.
  const research = claimResearchTurn(params.tenantId,
    (params.sources ?? []).map((s) => s?.url).filter((u): u is string => typeof u === 'string'));
  const candidates = (research ? selectCapturesForResearchTurn(capturable, research, params.mode) : capturable)
    .slice(0, MAX_BACKGROUND_CAPTURES);
  if (research) logResearchTurn(research, candidates.length);
  if (research && candidates.length === 0) return { queued: 0 };
  if (candidates.length === 0) {
    // The zero case says WHY — silence here cost weeks. Every reason it can be zero is now named:
    //   no web page among the sources (the model's own reasoning box, a deterministic tool, a CRM connector
    //   read, a local passage), only data endpoints (a weather API — its value is the data), or every page
    //   already captured. None of those is a dropped URL. Measured 2026-10-06 on the live host: the old
    //   'total:1, withUrl:0' WARN fired on every gate refusal / local / CRM answer and read as "research URLs
    //   are being lost" while research turns were queueing their pages normally.
    const sources = params.sources ?? [];
    const web = sources.filter((s) => typeof s?.url === 'string' && /^https?:\/\//i.test(s.url!));
    const breakdown = {
      total: sources.length,
      withUrl: web.length,
      dataEndpoints: web.filter((s) => !isCapturablePage(s.url!)).length,
      alreadyCaptured: web.filter((s) => !!s.previewUrl).length,
      provenance: [...new Set(sources.map((s) => s?.provenance).filter((p): p is string => !!p))],
    };
    if (web.length === 0) logger.debug('background-source-capture', 'no web page among this turn\'s sources — nothing to capture', breakdown);
    else logger.info('background-source-capture', 'no page to capture on this turn (data endpoints or already captured)', breakdown);
    return { queued: 0 };
  }
  if (pendingBatches >= MAX_PENDING_BATCHES) {
    logger.warn('background-source-capture', `capture backlog full (${pendingBatches} batches pending) — skipping this turn's captures`, {
      skippedUrls: candidates.length,
    });
    return { queued: 0 };
  }
  logger.info('background-source-capture', `queueing ${candidates.length} page capture(s)`, {
    urls: candidates.map((s) => s.url),
  });

  pendingBatches += 1;
  chain = chain.then(async () => {
    // A generous, per-turn budget — this runs OFF the turn's critical path.
    const budget = createEvidenceScreenshotCaptureBudget({
      maxCaptures: candidates.length,
      globalTimeoutMs: PER_CAPTURE_TIMEOUT_MS * candidates.length,
    });
    let landed = 0;
    for (const source of candidates) {
      const startedAt = Date.now();
      try {
        // Navigate WITH the text fragment; publish WITHOUT it — the client merges by the
        // source's real URL, and the fragment is capture-time steering only.
        const fragment = textFragmentFor(source);
        const captureUrl = fragment ? `${source.url}#:~:text=${fragment}` : source.url!;
        const meta = await captureEvidenceScreenshot(captureUrl, {
          tenantId: params.tenantId,
          proofId: source.proofId,
          budget,
          timeoutMs: PER_CAPTURE_TIMEOUT_MS,
        });
        if (meta.screenshotStatus === 'CAPTURED' && meta.previewUrl) {
          landed += 1;
          // SUCCESS SPEAKS TOO. publishTurnEvent only reaches the in-memory feed — with no logger
          // line here a fully-successful batch was indistinguishable in the log from a hung chain
          // (that exact false alarm triggered a forensic pass).
          logger.info('background-source-capture', `captured the live page for ${source.url}`, {
            proofId: source.proofId ?? null, previewUrl: meta.previewUrl, elapsedMs: Date.now() - startedAt,
          });
          // Ground the passage to a region on the captured page (no-op until the vision sidecar is
          // installed). When present, the client draws the highlight on the real pixels.
          const region = await groundCaptureRegion({
            screenshotPath: meta.screenshotPath, relevantPassage: source.relevantPassage,
          });
          publishTurnEvent(
            params.conversationId,
            'executed',
            `Captured the live page for ${source.label ?? source.url}`,
            // url rides along so the client can merge the capture into its box even when the
            // source never carried a proofId (proofId-less research sources are common).
            // region (when grounded) rides along so the client highlights the relevant area.
            { engine: 'research', tenantId: params.tenantId, meta: { proofId: source.proofId, url: source.url, previewUrl: meta.previewUrl, ...(region ? { region } : {}) } },
          );
        } else {
          // The 2-month failure mode was SILENCE. A capture that cannot land says so, loudly.
          logger.warn('background-source-capture', `capture failed for ${source.url}`, {
            reason: meta.screenshotFailureReason ?? meta.screenshotStatus,
            proofId: source.proofId ?? null,
          });
        }
      } catch (error) {
        logger.warn('background-source-capture', `capture threw for ${source.url}`, {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    logger.info('background-source-capture', `captures complete: ${landed}/${candidates.length} landed`);
  }).catch(() => { /* the chain must survive any turn's failure */ })
    .finally(() => { pendingBatches = Math.max(0, pendingBatches - 1); });

  return { queued: candidates.length };
}
