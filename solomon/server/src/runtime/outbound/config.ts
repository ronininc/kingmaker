// OUTBOUND CONFIG — the owner's settings for the daily loop (slice 2, plan §3.4).
//
// ob_config is append-only per tenant: a change inserts version + 1 and the highest version is current. A row
// is never rewritten or removed, so every earlier setting stays readable. Each change writes one ledger ACTION,
// outbound.config.set {version, configHash, changed: [keys]}, and never a field value.
//
// Validation is pure and strict (validateOutboundConfig); a refusal is CONFIG_INVALID and names the field:
//   • identity (fromName, postalAddress, unsubscribeLine) and yourBusiness: one line, no control characters
//     (CR/LF can never reach a header), at most 200 characters;
//   • timezone: the IANA zone of the business day (when "today" is, when the batch expires, when 05:45 is), or
//     null to use the DEVICE's own zone. Operator rule 2026-09-27: no place is ever a hard-coded default, so
//     when neither the config nor the device names a zone, `timezone` is missing and arming is refused;
//   • at most 5 mailboxes: a valid address, dailyCap 1..50, minSpacingSec ≥ 60, a window inside 0..1440 with
//     start < end, and an optional IANA timezone for its sending day (absent → the business zone);
//   • bookingLink: https and at most 500 characters, or null;
//   • at most 10 segments: segment and campaign ids /^[a-z0-9][a-z0-9-]{0,40}$/, target and area non-empty and
//     at most 120 characters, each (segment, campaign) once;
//   • slice 3: unsubscribeBaseUrl, an https URL ending in "=" or "/" (the item's token is appended to it, e.g.
//     https://crm.example/api/unsubscribe?token=), or null; verifier {maxChecksPerRun 0..100, default 0 (no paid
//     check until the owner sets it), costMicrosPerCheck 0..10 000 000}, merged field by field like the identity.
// A stored row whose hash no longer matches its JSON, or that no longer validates, reads as no config (fail
// closed). `missing` is what arming still needs: the three identity fields, yourBusiness, mailboxes, segments,
// and timezone when no zone can be resolved.
import { getDb } from '../../storage/db.js';
import { sha256 } from '../../utils/hashing.js';
import { deviceTimezone } from '../device-timezone.js';
import type { SegmentPlan } from './daily-job.js';
import { DEFAULT_MAILBOX_LIMITS, HARD_MAX_DAILY_PER_MAILBOX, HARD_MIN_SPACING_SEC, type MailboxConfig } from './mailbox-planner.js';
import type { SenderIdentity } from './outreach-batch.js';
import { isValidTimeZone, requireTimeZone } from './local-time.js';
import { ensureOutboundTables, headerSafe, outboundLedger, outboundNow, outboundTransaction, parseJson, requireTenant, type Row } from './store.js';
import { normalizeAddress } from './suppression.js';

export interface OutboundConfig {
  schema: 'outbound-config-v1';
  senderIdentity: SenderIdentity;
  yourBusiness: string;
  mailboxes: MailboxConfig[];
  bookingLink: string | null;
  segments: SegmentPlan[];
  /** IANA zone of the business day, or null = the device's own zone. */
  timezone: string | null;
  /** Slice 3: the https base each item's unsubscribe token is appended to in the footer, or null (no link: not dispatchable). */
  unsubscribeBaseUrl: string | null;
  /** Slice 3: the paid verifier's per-run cap (0 = never called) and the owner's price per billed check, in micro-dollars. */
  verifier: OutboundVerifierConfig;
}

export interface OutboundVerifierConfig { maxChecksPerRun: number; costMicrosPerCheck: number }

/** `timezone` is the zone in force: the config's own, else the device's; null when neither is known. */
export interface OutboundConfigRead { config: OutboundConfig | null; version: number; configHash: string | null; missing: string[]; timezone: string | null }

export const OUTBOUND_CONFIG_KEYS = ['senderIdentity', 'yourBusiness', 'mailboxes', 'bookingLink', 'segments', 'timezone', 'unsubscribeBaseUrl', 'verifier'] as const;
export const OUTBOUND_CONFIG_LIMITS = { maxMailboxes: 5, maxSegments: 10, maxIdentityChars: 200, maxBookingLinkChars: 500, maxSegmentTextChars: 120, maxUnsubscribeUrlChars: 300, maxChecksPerRun: 100, maxCostMicrosPerCheck: 10_000_000 } as const;
const VERIFIER_KEYS = ['maxChecksPerRun', 'costMicrosPerCheck'] as const;
const IDENTITY_KEYS = ['fromName', 'postalAddress', 'unsubscribeLine'] as const;
const ALL_MISSING = ['senderIdentity.fromName', 'senderIdentity.postalAddress', 'senderIdentity.unsubscribeLine', 'yourBusiness', 'mailboxes', 'segments', 'timezone'];
// A device whose only zone is UTC has not said where it is (a headless server's default), so it does not count
// as a business zone unless the owner names it: in the config, or explicitly in SOLOMON_TIMEZONE / TZ.
const UTC_LIKE = /^(?:Etc\/)?(?:UTC|UCT|GMT|Universal|Zulu|Greenwich)(?:[+-]0)?$/i;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]/;
const DEFAULT_WINDOW = { startMinute: 9 * 60, endMinute: 17 * 60 } as const;

/** A refused setting. The message carries the code, so error mapping by code works; `field` names what to fix. */
export class OutboundConfigError extends Error {
  readonly code = 'CONFIG_INVALID';
  constructor(readonly field: string, why: string) {
    super(`CONFIG_INVALID: ${field} ${why}`);
    this.name = 'OutboundConfigError';
  }
}

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The device's business zone, or null when it has not said one (see UTC_LIKE). Never a hard-coded zone. */
export function resolveDeviceBusinessTimezone(env: NodeJS.ProcessEnv = process.env): string | null {
  const zone = deviceTimezone(env);
  if (!isValidTimeZone(zone)) return null;
  const named = [env.SOLOMON_TIMEZONE, env.TZ].map((v) => String(v ?? '').trim()).filter(Boolean);
  if (UTC_LIKE.test(zone) && !named.includes(zone)) return null;
  return requireTimeZone(zone);
}

let deviceZone: () => string | null = () => resolveDeviceBusinessTimezone();
/** Test seam: the device's zone (null = the device names none). Pass null to restore the real resolver. */
export function __setDeviceTimezoneForTests(fn: (() => string | null) | null): void { deviceZone = fn ?? (() => resolveDeviceBusinessTimezone()); }

/** The zone in force for a config: its own, else the device's. null = unknown (arming is refused). */
export function effectiveTimezone(c: Pick<OutboundConfig, 'timezone'> | null): string | null {
  if (c?.timezone && isValidTimeZone(c.timezone)) return c.timezone;
  let zone: string | null = null;
  try { zone = deviceZone(); } catch { zone = null; }
  return zone && isValidTimeZone(zone) ? zone : null;
}

function validTimezone(field: string, raw: unknown): string | null {
  if (raw == null || raw === '') return null;
  if (typeof raw !== 'string' || CONTROL.test(raw) || !isValidTimeZone(raw.trim())) throw bad(field, 'must be an IANA time zone such as Europe/London');
  return requireTimeZone(raw.trim());
}
const bad = (field: string, why: string): OutboundConfigError => new OutboundConfigError(field, why);

function oneLine(field: string, value: unknown, max: number, required = false): string {
  if (value == null) { if (required) throw bad(field, 'is required'); return ''; }
  if (typeof value !== 'string') throw bad(field, 'must be text');
  if (CONTROL.test(value)) throw bad(field, 'must be one line with no control characters');
  const clean = headerSafe(value);
  if (clean.length > max) throw bad(field, `must be at most ${max} characters`);
  if (required && !clean) throw bad(field, 'is required');
  return clean;
}

function integer(field: string, value: unknown, min: number, max: number): number {
  const n = typeof value === 'number' ? value : NaN;
  if (!Number.isInteger(n) || n < min || n > max) throw bad(field, `must be a whole number from ${min} to ${max}`);
  return n;
}

function validMailbox(raw: unknown, i: number): MailboxConfig {
  const f = `mailboxes[${i}]`;
  if (!isObject(raw)) throw bad(f, 'must be an object');
  const address = typeof raw.address === 'string' && !CONTROL.test(raw.address) ? normalizeAddress(raw.address) : null;
  if (!address) throw bad(`${f}.address`, 'must be a valid email address');
  const mailboxId = raw.mailboxId == null ? address : oneLine(`${f}.mailboxId`, raw.mailboxId, 80, true);
  const window = raw.window == null ? DEFAULT_WINDOW : raw.window;
  if (!isObject(window)) throw bad(`${f}.window`, 'must be {startMinute, endMinute}');
  const startMinute = integer(`${f}.window.startMinute`, window.startMinute, 0, 1440);
  const endMinute = integer(`${f}.window.endMinute`, window.endMinute, 0, 1440);
  if (startMinute >= endMinute) throw bad(`${f}.window`, 'must start before it ends');
  const mailbox: MailboxConfig = {
    mailboxId,
    address,
    dailyCap: integer(`${f}.dailyCap`, raw.dailyCap ?? DEFAULT_MAILBOX_LIMITS.dailyCap, 1, HARD_MAX_DAILY_PER_MAILBOX),
    minSpacingSec: integer(`${f}.minSpacingSec`, raw.minSpacingSec ?? DEFAULT_MAILBOX_LIMITS.minSpacingSec, HARD_MIN_SPACING_SEC, 86_400),
    window: { startMinute, endMinute },
  };
  // A fixed UTC offset cannot follow DST, so it is refused: a mailbox names a zone or uses the business zone.
  if (raw.utcOffsetMinutes !== undefined) throw bad(`${f}.utcOffsetMinutes`, 'is not supported; set timezone (an IANA zone) instead');
  const zone = validTimezone(`${f}.timezone`, raw.timezone);
  if (zone) mailbox.timezone = zone;
  return mailbox;
}

function validSegment(raw: unknown, i: number): SegmentPlan {
  const f = `segments[${i}]`;
  if (!isObject(raw)) throw bad(f, 'must be an object');
  const id = (key: 'segmentId' | 'campaignId'): string => {
    const v = raw[key];
    if (typeof v !== 'string' || !ID_RE.test(v)) throw bad(`${f}.${key}`, 'must match ^[a-z0-9][a-z0-9-]{0,40}$');
    return v;
  };
  const max = OUTBOUND_CONFIG_LIMITS.maxSegmentTextChars;
  const segment: SegmentPlan = {
    segmentId: id('segmentId'),
    campaignId: id('campaignId'),
    target: oneLine(`${f}.target`, raw.target, max, true),
    area: oneLine(`${f}.area`, raw.area, max, true),
  };
  const industry = oneLine(`${f}.industryOverride`, raw.industryOverride, max);
  if (industry) segment.industryOverride = industry;
  return segment;
}

function validBookingLink(raw: unknown): string | null {
  if (raw == null || raw === '') return null;
  if (typeof raw !== 'string' || CONTROL.test(raw) || /\s/.test(raw.trim())) throw bad('bookingLink', 'must be one https URL');
  const link = raw.trim();
  if (link.length > OUTBOUND_CONFIG_LIMITS.maxBookingLinkChars) throw bad('bookingLink', `must be at most ${OUTBOUND_CONFIG_LIMITS.maxBookingLinkChars} characters`);
  let url: URL;
  try { url = new URL(link); } catch { throw bad('bookingLink', 'must be one https URL'); }
  if (url.protocol !== 'https:' || !url.hostname) throw bad('bookingLink', 'must be an https URL');
  if (url.username || url.password) throw bad('bookingLink', 'must not carry credentials');
  return link;
}

function validUnsubscribeBaseUrl(raw: unknown): string | null {
  if (raw == null || raw === '') return null;
  const field = 'unsubscribeBaseUrl';
  if (typeof raw !== 'string' || CONTROL.test(raw) || /\s/.test(raw.trim())) throw bad(field, 'must be one https URL');
  const link = raw.trim();
  if (link.length > OUTBOUND_CONFIG_LIMITS.maxUnsubscribeUrlChars) throw bad(field, `must be at most ${OUTBOUND_CONFIG_LIMITS.maxUnsubscribeUrlChars} characters`);
  let url: URL;
  try { url = new URL(link); } catch { throw bad(field, 'must be one https URL'); }
  if (url.protocol !== 'https:' || !url.hostname) throw bad(field, 'must be an https URL');
  if (url.username || url.password) throw bad(field, 'must not carry credentials');
  if (url.hash) throw bad(field, 'must not carry a #fragment');
  // The token is appended as-is, so the base must end where the token belongs: a "token" query parameter
  // ("...?token=" or "...&token="), on an unsubscribe endpoint (the last path segment names it). Whether it is the
  // CRM's own endpoint is checked against the CRM's readout at dispatch (unsubscribe_url_prefix, never written here).
  if (!/[?&]token=$/.test(link)) throw bad(field, 'must end with "?token=" (the token is appended to it)');
  const lastSegment = url.pathname.split('/').filter(Boolean).pop() ?? '';
  if (!/unsubscribe/i.test(lastSegment)) throw bad(field, 'must be the unsubscribe endpoint (its path must end in .../unsubscribe)');
  return link;
}

function validVerifier(raw: unknown): OutboundVerifierConfig {
  if (raw == null) return { maxChecksPerRun: 0, costMicrosPerCheck: 0 };
  if (!isObject(raw)) throw bad('verifier', 'must be {maxChecksPerRun, costMicrosPerCheck}');
  for (const key of Object.keys(raw)) if (!(VERIFIER_KEYS as readonly string[]).includes(key)) throw bad(`verifier.${key}`, 'is not a verifier setting');
  return {
    maxChecksPerRun: integer('verifier.maxChecksPerRun', raw.maxChecksPerRun ?? 0, 0, OUTBOUND_CONFIG_LIMITS.maxChecksPerRun),
    costMicrosPerCheck: integer('verifier.costMicrosPerCheck', raw.costMicrosPerCheck ?? 0, 0, OUTBOUND_CONFIG_LIMITS.maxCostMicrosPerCheck),
  };
}

export function emptyOutboundConfig(): OutboundConfig {
  return { schema: 'outbound-config-v1', senderIdentity: { fromName: '', postalAddress: '', unsubscribeLine: '' }, yourBusiness: '', mailboxes: [], bookingLink: null, segments: [], timezone: null,
    unsubscribeBaseUrl: null, verifier: { maxChecksPerRun: 0, costMicrosPerCheck: 0 } };
}

/** Pure. A whole config in, the normalized config out, or OutboundConfigError naming the field. */
export function validateOutboundConfig(raw: unknown): OutboundConfig {
  if (!isObject(raw)) throw bad('config', 'must be an object');
  const identity = raw.senderIdentity == null ? {} : raw.senderIdentity;
  if (!isObject(identity)) throw bad('senderIdentity', 'must be an object');
  const maxId = OUTBOUND_CONFIG_LIMITS.maxIdentityChars;
  const senderIdentity: SenderIdentity = {
    fromName: oneLine('senderIdentity.fromName', identity.fromName, maxId),
    postalAddress: oneLine('senderIdentity.postalAddress', identity.postalAddress, maxId),
    unsubscribeLine: oneLine('senderIdentity.unsubscribeLine', identity.unsubscribeLine, maxId),
  };
  const rawMailboxes = raw.mailboxes == null ? [] : raw.mailboxes;
  if (!Array.isArray(rawMailboxes)) throw bad('mailboxes', 'must be a list');
  if (rawMailboxes.length > OUTBOUND_CONFIG_LIMITS.maxMailboxes) throw bad('mailboxes', `must be at most ${OUTBOUND_CONFIG_LIMITS.maxMailboxes}`);
  const mailboxes = rawMailboxes.map(validMailbox);
  const seenMailbox = new Set<string>();
  mailboxes.forEach((m, i) => {
    if (seenMailbox.has(m.mailboxId) || seenMailbox.has(`@${m.address}`)) throw bad(`mailboxes[${i}]`, 'repeats another mailbox');
    seenMailbox.add(m.mailboxId);
    seenMailbox.add(`@${m.address}`);
  });
  const rawSegments = raw.segments == null ? [] : raw.segments;
  if (!Array.isArray(rawSegments)) throw bad('segments', 'must be a list');
  if (rawSegments.length > OUTBOUND_CONFIG_LIMITS.maxSegments) throw bad('segments', `must be at most ${OUTBOUND_CONFIG_LIMITS.maxSegments}`);
  const segments = rawSegments.map(validSegment);
  const seenSegment = new Set<string>();
  segments.forEach((s, i) => {
    const key = `${s.segmentId}\u0000${s.campaignId}`;
    if (seenSegment.has(key)) throw bad(`segments[${i}]`, 'repeats another segment and campaign');
    seenSegment.add(key);
  });
  return {
    schema: 'outbound-config-v1',
    senderIdentity,
    yourBusiness: oneLine('yourBusiness', raw.yourBusiness, maxId),
    mailboxes,
    bookingLink: validBookingLink(raw.bookingLink),
    segments,
    timezone: validTimezone('timezone', raw.timezone),
    unsubscribeBaseUrl: validUnsubscribeBaseUrl(raw.unsubscribeBaseUrl),
    verifier: validVerifier(raw.verifier),
  };
}

/** What arming still needs. No config → everything but a zone the device already supplies. */
export function missingConfigFields(c: OutboundConfig | null): string[] {
  const zoneMissing = effectiveTimezone(c) === null;
  if (!c) return ALL_MISSING.filter((k) => k !== 'timezone' || zoneMissing);
  const out: string[] = [];
  for (const key of IDENTITY_KEYS) if (!String(c.senderIdentity?.[key] ?? '').trim()) out.push(`senderIdentity.${key}`);
  if (!String(c.yourBusiness ?? '').trim()) out.push('yourBusiness');
  if (!c.mailboxes?.length) out.push('mailboxes');
  if (!c.segments?.length) out.push('segments');
  if (zoneMissing) out.push('timezone');
  return out;
}

function latestRow(tenantId: string): Row | undefined {
  return getDb().prepare('SELECT * FROM ob_config WHERE tenant_id = ? ORDER BY version DESC LIMIT 1').get(tenantId) as Row | undefined;
}

/** The current config. version 0 = never configured. An unreadable or tampered row → config null (fail closed). */
export function getOutboundConfig(tenantId: string): OutboundConfigRead {
  requireTenant(tenantId);
  ensureOutboundTables();
  const row = latestRow(tenantId);
  if (!row) return { config: null, version: 0, configHash: null, missing: missingConfigFields(null), timezone: effectiveTimezone(null) };
  const version = Number(row.version) || 0;
  const stored = parseJson<unknown>(row.config_json, null);
  let config: OutboundConfig | null = null;
  try {
    if (stored !== null && sha256(stored) === String(row.config_hash)) config = validateOutboundConfig(stored);
  } catch { config = null; }
  return { config, version, configHash: config ? String(row.config_hash) : null, missing: missingConfigFields(config), timezone: effectiveTimezone(config) };
}

/**
 * Apply a partial change ({senderIdentity?, yourBusiness?, mailboxes?, bookingLink?, segments?}) as a new
 * version. senderIdentity merges field by field; the lists are replaced whole. `expectedVersion`, when given,
 * must be the current version (CONFIG_CONFLICT otherwise), so two editors never overwrite each other blind.
 */
export function setOutboundConfig(tenantId: string, by: string, patch: unknown, opts: { expectedVersion?: number } = {}): OutboundConfigRead {
  requireTenant(tenantId);
  const who = String(by ?? '').trim();
  if (!who) throw new Error('CONFIG_REQUIRES_A_NAMED_HUMAN');
  if (!isObject(patch)) throw new Error('INVALID_BODY: the change must be an object');
  const keys = Object.keys(patch);
  if (!keys.length) throw new Error('INVALID_BODY: nothing to change');
  for (const key of keys) if (!(OUTBOUND_CONFIG_KEYS as readonly string[]).includes(key)) throw bad(key, 'is not an outbound setting');
  const current = getOutboundConfig(tenantId);
  if (opts.expectedVersion !== undefined && opts.expectedVersion !== current.version) throw new Error('CONFIG_CONFLICT');
  const base = current.config ?? emptyOutboundConfig();
  let senderIdentity: Obj = { ...base.senderIdentity };
  if ('senderIdentity' in patch) {
    if (!isObject(patch.senderIdentity)) throw bad('senderIdentity', 'must be an object');
    for (const key of Object.keys(patch.senderIdentity)) if (!(IDENTITY_KEYS as readonly string[]).includes(key)) throw bad(`senderIdentity.${key}`, 'is not a sender identity field');
    senderIdentity = { ...senderIdentity, ...patch.senderIdentity };
  }
  // The verifier settings merge field by field too (setting the cap never resets the price).
  let verifier: unknown = base.verifier;
  if ('verifier' in patch) verifier = isObject(patch.verifier) ? { ...base.verifier, ...patch.verifier } : patch.verifier;
  // Validate outside the transaction, so a refusal keeps its field (a throw inside comes back as FAIL_CLOSED).
  const config = validateOutboundConfig({ ...base, ...patch, senderIdentity, verifier });
  const configHash = sha256(config);
  const version = current.version + 1;
  const written = outboundTransaction('outbound.config.set', () => {
    // Guarded: someone else's change since the read above loses this race to them, never silently.
    const latest = Number(latestRow(tenantId)?.version ?? 0) || 0;
    if (latest !== current.version) return false;
    getDb().prepare('INSERT INTO ob_config (tenant_id, version, config_json, config_hash, changed_by, changed_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(tenantId, version, JSON.stringify(config), configHash, who, outboundNow());
    outboundLedger({ tenantId, userId: who, recordType: 'ACTION', kind: 'outbound.config.set', detail: { version, configHash, changed: keys } });
    return true;
  });
  if (!written) throw new Error('CONFIG_CONFLICT');
  return { config, version, configHash, missing: missingConfigFields(config), timezone: effectiveTimezone(config) };
}

/** Every tenant that has ever saved an outbound config (the tick's candidates), sorted. */
export function listConfiguredTenants(): string[] {
  ensureOutboundTables();
  return (getDb().prepare('SELECT DISTINCT tenant_id FROM ob_config ORDER BY tenant_id').all() as Row[]).map((r) => String(r.tenant_id));
}
