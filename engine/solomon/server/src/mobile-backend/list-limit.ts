export function normalizeMobileListLimit(value: unknown, fallback = 25, maximum = 200): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(1, Math.min(Math.trunc(parsed), maximum)) : fallback;
}
