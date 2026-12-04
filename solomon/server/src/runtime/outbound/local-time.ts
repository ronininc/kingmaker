// LOCAL TIME — the business day in the tenant's own IANA time zone (outbound slice 2).
//
// Operator rule (2026-09-27, HARD; tests/location-agnostic): no place is ever a hard-coded default. The outbound
// day used to be a fixed −07:00; it is now whatever zone the tenant's config names, or the device's own zone
// (config.ts), and nothing runs when neither is known. Every function here takes the zone explicitly.
//
// Pure: no storage, no clock, no network. Intl does the zone maths, so a day is right across DST: a local day
// starts at its first local instant (00:00, or the first instant after a midnight gap) and ends one millisecond
// before the next local day starts, so a spring-forward day is 23 h long and a fall-back day 25 h.
const MINUTE_MS = 60_000;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    formatters.set(timeZone, f);
  }
  return f;
}

/** A real IANA zone Intl can use (a named region such as Europe/London, or UTC). Fixed offsets are refused. */
export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== 'string' || !timeZone.trim() || /^[+-]\d/.test(timeZone.trim())) return false;
  try { formatter(timeZone.trim()); return true; } catch { return false; }
}

/** The zone as the owner named it (case fixed: 'europe/london' → 'Europe/London'), or throws INVALID_TIMEZONE.
 *  An alias keeps its own name: ICU would rename Asia/Kolkata to Asia/Calcutta, which is the same zone. */
export function requireTimeZone(timeZone: unknown): string {
  if (!isValidTimeZone(timeZone)) throw new Error('INVALID_TIMEZONE: a business day needs an IANA time zone');
  const named = timeZone.trim();
  const resolved = formatter(named).resolvedOptions().timeZone;
  return resolved.toLowerCase() === named.toLowerCase() ? resolved : named;
}

/** Local wall-clock parts of an instant in the zone. */
function wallParts(ms: number, timeZone: string): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  const get = (parts: Intl.DateTimeFormatPart[], type: string): number => Number(parts.find((p) => p.type === type)?.value ?? NaN);
  const parts = formatter(timeZone).formatToParts(new Date(ms));
  return { y: get(parts, 'year'), mo: get(parts, 'month'), d: get(parts, 'day'), h: get(parts, 'hour') % 24, mi: get(parts, 'minute'), s: get(parts, 'second') };
}

/** Minutes the zone is ahead of UTC at an instant (−420 for UTC−7, 0 or 60 for London, 330 for Kolkata). */
export function zoneOffsetMinutes(ms: number, timeZone: string): number {
  const floor = Math.floor(ms / 1000) * 1000;
  const w = wallParts(floor, timeZone);
  return Math.round((Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - floor) / MINUTE_MS);
}

function parseDay(day: string): { y: number; mo: number; d: number } {
  const m = DAY_RE.exec(String(day ?? ''));
  if (!m) throw new Error('INVALID_PREPARED_FOR: expected YYYY-MM-DD.');
  const utc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (new Date(utc).toISOString().slice(0, 10) !== day) throw new Error('INVALID_PREPARED_FOR: not a calendar date.');
  return { y: Number(m[1]), mo: Number(m[2]), d: Number(m[3]) };
}

/**
 * The UTC instant of local wall time `minuteOfDay` (0..1440) on `day` in the zone. A wall time that occurs twice
 * (the repeated fall-back hour) maps to its first occurrence; one inside a spring-forward gap moves forward by the
 * gap (02:30 in a 02:00–03:00 gap → 03:30), so a midnight that does not exist maps to the day's first instant.
 */
export function localWallTimeMs(day: string, minuteOfDay: number, timeZone: string): number {
  const { y, mo, d } = parseDay(day);
  const zone = requireTimeZone(timeZone);
  const naive = Date.UTC(y, mo - 1, d, 0, minuteOfDay);
  // Offsets either side of the guess; trying the larger offset first picks the first occurrence of a repeated hour.
  const candidates = [...new Set([zoneOffsetMinutes(naive - 86_400_000 / 2, zone), zoneOffsetMinutes(naive, zone), zoneOffsetMinutes(naive + 86_400_000 / 2, zone)])].sort((a, b) => b - a);
  for (const off of candidates) {
    const utc = naive - off * MINUTE_MS;
    if (zoneOffsetMinutes(utc, zone) === off) return utc;
  }
  // In a gap no offset round-trips: the wall time does not exist, so take the instant the clock jumps to.
  const before = Math.min(...candidates);
  return naive - before * MINUTE_MS;
}

/** The calendar day `n` days after `day` ('YYYY-MM-DD'; zone-free). */
export function addDays(day: string, n: number): string {
  const { y, mo, d } = parseDay(day);
  return new Date(Date.UTC(y, mo - 1, d + n)).toISOString().slice(0, 10);
}

/** The first instant of `day` in the zone (ISO). Throws on a malformed day or zone. */
export function startOfLocalDay(day: string, timeZone: string): string { return new Date(localWallTimeMs(day, 0, timeZone)).toISOString(); }

/** The last millisecond of `day` in the zone (ISO): one before the next local day starts. A batch expires here. */
export function endOfLocalDay(day: string, timeZone: string): string {
  return new Date(localWallTimeMs(addDays(day, 1), 0, timeZone) - 1).toISOString();
}

/** The local calendar date ('YYYY-MM-DD') of an instant in the zone. */
export function localDateOf(iso: string, timeZone: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) throw new Error('INVALID_TIMESTAMP');
  const w = wallParts(t, requireTimeZone(timeZone));
  return `${String(w.y).padStart(4, '0')}-${String(w.mo).padStart(2, '0')}-${String(w.d).padStart(2, '0')}`;
}

/** '9:00 AM' — the local clock time of an instant in the zone, or null for an unreadable instant. */
export function localClock(iso: string, timeZone: string): string | null {
  const t = Date.parse(iso);
  if (!Number.isFinite(t) || !isValidTimeZone(timeZone)) return null;
  const w = wallParts(t, timeZone);
  return `${w.h % 12 || 12}:${String(w.mi).padStart(2, '0')} ${w.h < 12 ? 'AM' : 'PM'}`;
}
