export interface OsirisNewsItem {
  title: string; description: string; url: string; publishedAt?: string; source?: string;
  // OSIRIS geo-tags many OSINT records with a `coords:[lat,lng]` pair (confirmed against the
  // upstream: Ukraine items land at ~49N/31E, Israel/Gaza items at ~31N/34E). Carried through so the
  // news evidence surface can pin each record on the sat map instead of dropping it to a bare link.
  lat?: number; lng?: number;
}

const short=(value:unknown,limit:number)=>String(value??'').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().slice(0,limit);
const finite=(value:unknown):number|null=>{ const n=Number(value); return Number.isFinite(n)?n:null; };
/** OSIRIS news `coords` is a [lat, lng] pair (or null / coords_default). Only accept a real pair. */
function newsCoords(item:any):{lat?:number;lng?:number}{
  const coords=item?.coords;
  if(!Array.isArray(coords)||coords.length<2) return {};
  const lat=finite(coords[0]), lng=finite(coords[1]);
  if(lat===null||lng===null) return {};
  return { lat, lng };
}

/** Convert OSIRIS's aggregated OSINT records into bounded discovery hits. The
 * description is still untrusted source text; callers must fetch the linked
 * record and apply their normal relevance, injection and corroboration gates. */
export function parseOsirisNewsItems(value: unknown): OsirisNewsItem[] {
  const items = Array.isArray((value as any)?.news) ? (value as any).news : [];
  const seen = new Set<string>();
  const out: OsirisNewsItem[] = [];
  for (const item of items.slice(0, 80)) {
    const title = short(item?.title, 240);
    const description = short(item?.description, 1200);
    const url = String(item?.link ?? item?.url ?? '').trim();
    if (title.length < 8 || !description || seen.has(url)) continue;
    try {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol)) continue;
    } catch { continue; }
    seen.add(url);
    const date = Date.parse(String(item?.published ?? item?.pubDate ?? ''));
    out.push({
      title, description, url,
      ...(Number.isFinite(date) ? { publishedAt:new Date(date).toISOString() } : {}),
      ...(item?.source ? { source:short(item.source,120) } : {}),
      ...newsCoords(item),
    });
    if (out.length >= 30) break;
  }
  return out;
}
