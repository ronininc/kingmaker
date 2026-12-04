// GOD'S EYE TEMPORAL (4-D) — the time dimension of the world model, via OpenStreetMap "attic data".
//
// Overpass can answer a query AS OF a past instant with the `[date:"…"]` setting: it returns the map
// exactly as the OSM database recorded it at that timestamp. Threading a validated date through the
// buildings/roads query builders gives a real 4-D layer — the same place, reconstructed at an earlier
// time — keyless and commercial-clean like the rest of the OSM layers.
//
// ── THE HONESTY BOUNDARY (load-bearing — do not overclaim) ────────────────────────────────────────
// Attic data is the history of the MAP, not the history of the WORLD. OSM began in 2004 and only has
// meaningful coverage from ~2007 onward, so a date query reflects "what OSM had mapped by then", NOT
// "what the city physically looked like then". A query for 1986 returns near-empty (OSM did not
// exist); "downtown Phoenix in 2012 vs 2024" genuinely shows how the MAP grew. So the narration must
// say "as OpenStreetMap mapped it in <year>", never "as it looked in <year>", and a pre-2007 date is
// flagged as out of OSM's history. This is a construction-first temporal layer, honestly bounded.

/** OSM's own history effectively begins here; earlier dates return sparse/empty attic data. */
export const OSM_HISTORY_START_YEAR = 2007;

/**
 * Normalise a date-ish input to a strict Overpass timestamp `YYYY-MM-DDT00:00:00Z`, or null. This is
 * ALSO the injection gate: the result is built only from validated digits, so a caller-derived value
 * can never smuggle characters into the Overpass query. Accepts a year ("2015"), a date
 * ("2015-06-01"), or a full ISO-UTC instant; rejects everything else.
 */
export function normalizeOverpassDate(input?: string | null): string | null {
  const s = String(input ?? '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(s)) return s;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (dateOnly) {
    const [, y, mo, d] = dateOnly;
    if (Number(mo) >= 1 && Number(mo) <= 12 && Number(d) >= 1 && Number(d) <= 31) return `${y}-${mo}-${d}T00:00:00Z`;
    return null;
  }
  const yearOnly = /^(\d{4})$/.exec(s);
  if (yearOnly) {
    const y = Number(yearOnly[1]);
    if (y >= 1900 && y <= 2100) return `${yearOnly[1]}-01-01T00:00:00Z`;
  }
  return null;
}

/** The `[date:"…"]` Overpass setting fragment for a validated date, or '' when there is no date. */
export function overpassDateSetting(date?: string | null): string {
  const iso = normalizeOverpassDate(date);
  return iso ? `[date:"${iso}"]` : '';
}

export interface WorldDate {
  /** Validated Overpass timestamp, or null when the transcript names no time. */
  date: string | null;
  /** The year, for narration + the pre-history warning. */
  year: number | null;
  /** TRUE when the year predates OSM's usable history (the render will be sparse/empty). */
  beforeOsmHistory: boolean;
}

/**
 * Extract an as-of time from a transcript ("in 2012", "as it was in 2010", "back in 1998", or a bare
 * "…Phoenix 2015"). Conservative: a temporal preposition, else a lone 19xx/20xx year (only consulted
 * in the already place-gated world lane, so a bare year reads as a time, not a house number).
 */
export function parseWorldDate(transcript: string): WorldDate {
  const t = String(transcript ?? '');
  const m = /\b(?:in|as\s+of|back\s+in|circa|around|during|by|year)\s+(?:the\s+year\s+)?((?:19|20)\d{2})\b/i.exec(t)
    ?? /\b((?:19|20)\d{2})\b/.exec(t);
  if (!m) return { date: null, year: null, beforeOsmHistory: false };
  const year = Number(m[1]);
  return { date: normalizeOverpassDate(String(year)), year, beforeOsmHistory: year < OSM_HISTORY_START_YEAR };
}
