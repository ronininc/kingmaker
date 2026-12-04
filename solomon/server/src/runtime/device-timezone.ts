// DEVICE TIMEZONE — this install's IANA zone, with no I/O beyond Intl and the environment.
//
// Split out of device-location.ts (which re-exports these unchanged) so a module that only needs the zone — the
// outbound business day (runtime/outbound/config.ts) — does not pull the location resolver's map, place and
// IP-geolocation graph, and with it network modules, into its imports. Never a hard-coded zone: the operator's
// SOLOMON_TIMEZONE / TZ when valid, else the system's own (Intl), else UTC.

export function systemTimezone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

/** The device's timezone — the default for any record that needs one (never a hardcoded zone). */
export function deviceTimezone(env: NodeJS.ProcessEnv = process.env): string {
  const override = String(env.SOLOMON_TIMEZONE ?? env.TZ ?? '').trim();
  if (override && isValidTimezone(override)) return override;
  return systemTimezone();
}

export function isValidTimezone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}
