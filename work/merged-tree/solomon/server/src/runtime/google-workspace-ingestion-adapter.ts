import { request as httpsRequest } from 'node:https';
import { logger } from '../utils/logging.js';
import { readGoogleWorkspaceAccessToken } from './google-workspace-readonly-auth.js';
import { resolvePublicOAuthTarget } from './connector-oauth-runtime.js';
import type { KnownContact } from './comms-triage.js';
import type { KnownContactProvider } from './comms-crm-contacts.js';

// ── GOOGLE WORKSPACE INGESTION ADAPTER ───────────────────────────────────────────
// Mirrors gmail-ingestion-adapter.ts exactly, one API host at a time: it turns the
// operator's own connected Google Calendar / Contacts / (optionally) Drive & Docs
// metadata into normalized records the briefing/knowledge loop reads, feeding them
// INBOUND into google-workspace-knowledge-store.ts. INBOUND ONLY — every transport
// function in this file is a GET; there is no POST/PATCH/DELETE path anywhere in this
// module, so there is nothing here that could send, create, or modify a calendar
// event, a contact, or a Drive file. That is structurally impossible, not merely
// policy: no function exists that could issue such a request.
//
// Authentication is the same vaulted OAuth access token minted by the existing
// connector-oauth flow (operator authorized once) and read through
// readGoogleWorkspaceAccessToken — the single plaintext exit, which also
// auto-refreshes a near-expired token and throws an honest reason when the relevant
// Google service is not connected. That is the "gated on operator OAuth" live path:
// with no connection (the case in this cloud sandbox, which cannot complete a Google
// OAuth consent screen), getAccessToken throws and every provider below resolves to
// { connected: false, items: [] } rather than fabricating a calendar or an address
// book. The live path is proven here only by construction and by this fail-closed
// behavior; the normalization/store behavior is proven with a fixture Google API
// payload, exactly as gmail-ingestion-adapter is tested (tests/gmail-ingestion/run.ts).
//
// FAIL-CLOSED throughout: no token, a missing scope, an API error, an SSRF rejection
// or a parse failure all resolve to { connected: false, items: [] } — we never claim
// a calendar or a contact list we could not actually read, and we never fabricate a
// record.

const CALENDAR_DRIVE_API_HOST = 'www.googleapis.com';
const PEOPLE_API_HOST = 'people.googleapis.com';
const ALLOWED_HOSTS = new Set([CALENDAR_DRIVE_API_HOST, PEOPLE_API_HOST]);
const RESPONSE_BYTE_CAP = 5_000_000; // 5 MB — a metadata listing is tiny; this only bounds abuse
const REQUEST_TIMEOUT_MS = 15_000;

/** A low-level authenticated GET returning the parsed JSON body and HTTP status. */
export type WorkspaceApiGet = (url: string, accessToken: string) => Promise<{ status: number; body: unknown }>;

export interface WorkspaceIngestionDeps {
  /** Resolves the operator's Google access token for a given service, or throws when not connected. */
  getAccessToken?: (tenantId: string, serviceId: string) => Promise<string>;
  /** The guarded authenticated GET; injected in tests so no real Google / network is touched. */
  apiGet?: WorkspaceApiGet;
  /** How many upcoming events / contacts to pull (bounded 1..250). */
  maxItems?: number;
}

// ── normalized record shapes (the briefing/knowledge store's inbound units) ──────

export interface CalendarKnowledgeItem {
  id: string;
  summary?: string;
  description?: string;
  location?: string;
  startAt?: string;  // ISO 8601 (date-time or all-day date)
  endAt?: string;     // ISO 8601
  allDay: boolean;
  organizerEmail?: string;
  organizerName?: string;
  attendeeEmails: string[];
  status?: string;
  htmlLink?: string;
}

export interface DriveMetadataItem {
  id: string;
  name?: string;
  mimeType?: string;
  modifiedTime?: string; // ISO 8601
  webViewLink?: string;
  ownerEmail?: string;
}

// ── pure helpers (exported for direct unit tests) ────────────────────────────────

/** SSRF host allowlist: only https to Calendar/Drive (www.googleapis.com) or People
 *  (people.googleapis.com) is reachable from this adapter — nothing else. */
export function assertWorkspaceApiHost(url: string): void {
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error('WORKSPACE_INGEST_INVALID_URL'); }
  if (parsed.protocol !== 'https:') throw new Error(`WORKSPACE_INGEST_INSECURE_SCHEME:${parsed.protocol}`);
  if (parsed.username || parsed.password) throw new Error('WORKSPACE_INGEST_URL_CREDENTIALS_BLOCKED');
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) throw new Error(`WORKSPACE_INGEST_HOST_NOT_ALLOWED:${host}`);
}

/** Normalize one Calendar Events.list `items[]` entry (or null if unusable — no id). */
export function normalizeCalendarEvent(raw: unknown): CalendarKnowledgeItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as Record<string, unknown>;
  const id = typeof e.id === 'string' ? e.id : '';
  if (!id) return null;

  const start = (e.start ?? {}) as Record<string, unknown>;
  const end = (e.end ?? {}) as Record<string, unknown>;
  const allDay = typeof start.date === 'string' && !start.dateTime;
  const startAt = typeof start.dateTime === 'string' ? start.dateTime : (typeof start.date === 'string' ? start.date : undefined);
  const endAt = typeof end.dateTime === 'string' ? end.dateTime : (typeof end.date === 'string' ? end.date : undefined);

  const organizer = (e.organizer ?? {}) as Record<string, unknown>;
  const organizerEmail = typeof organizer.email === 'string' ? organizer.email : undefined;
  const organizerName = typeof organizer.displayName === 'string' ? organizer.displayName : undefined;

  const attendees = Array.isArray(e.attendees) ? e.attendees : [];
  const attendeeEmails = attendees
    .map((a) => (a && typeof a === 'object' ? (a as Record<string, unknown>).email : undefined))
    .filter((v): v is string => typeof v === 'string' && v.length > 0);

  return {
    id,
    ...(typeof e.summary === 'string' && e.summary ? { summary: e.summary } : {}),
    ...(typeof e.description === 'string' && e.description ? { description: e.description } : {}),
    ...(typeof e.location === 'string' && e.location ? { location: e.location } : {}),
    ...(startAt ? { startAt } : {}),
    ...(endAt ? { endAt } : {}),
    allDay,
    ...(organizerEmail ? { organizerEmail } : {}),
    ...(organizerName ? { organizerName } : {}),
    attendeeEmails,
    ...(typeof e.status === 'string' && e.status ? { status: e.status } : {}),
    ...(typeof e.htmlLink === 'string' && e.htmlLink ? { htmlLink: e.htmlLink } : {}),
  };
}

/** Normalize one People API `connections[]` entry into a triage KnownContact (or null
 *  if there is nothing to match against — no name and no email). Weight is fixed and
 *  modest: this is the operator's own address book, not a CRM engagement signal. */
const GOOGLE_CONTACT_WEIGHT = 30;

export function normalizeGoogleContact(raw: unknown): KnownContact | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const names = Array.isArray(p.names) ? p.names : [];
  const emails = Array.isArray(p.emailAddresses) ? p.emailAddresses : [];

  const primaryName = names
    .map((n) => (n && typeof n === 'object' ? (n as Record<string, unknown>).displayName : undefined))
    .find((v): v is string => typeof v === 'string' && v.trim().length > 0);
  const primaryEmail = emails
    .map((em) => (em && typeof em === 'object' ? (em as Record<string, unknown>).value : undefined))
    .find((v): v is string => typeof v === 'string' && v.trim().length > 0);

  if (!primaryName && !primaryEmail) return null;
  return {
    email: primaryEmail ?? '',
    ...(primaryName ? { name: primaryName.trim() } : {}),
    weight: GOOGLE_CONTACT_WEIGHT,
  };
}

/** Normalize one Drive `files[]` metadata entry (or null if unusable — no id). Metadata
 *  only: no file content is ever requested by this adapter. */
export function normalizeDriveFile(raw: unknown): DriveMetadataItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const f = raw as Record<string, unknown>;
  const id = typeof f.id === 'string' ? f.id : '';
  if (!id) return null;
  const owners = Array.isArray(f.owners) ? f.owners : [];
  const ownerEmail = owners
    .map((o) => (o && typeof o === 'object' ? (o as Record<string, unknown>).emailAddress : undefined))
    .find((v): v is string => typeof v === 'string' && v.length > 0);
  return {
    id,
    ...(typeof f.name === 'string' && f.name ? { name: f.name } : {}),
    ...(typeof f.mimeType === 'string' && f.mimeType ? { mimeType: f.mimeType } : {}),
    ...(typeof f.modifiedTime === 'string' && f.modifiedTime ? { modifiedTime: f.modifiedTime } : {}),
    ...(typeof f.webViewLink === 'string' && f.webViewLink ? { webViewLink: f.webViewLink } : {}),
    ...(ownerEmail ? { ownerEmail } : {}),
  };
}

// ── guarded transport (default apiGet) — GET only, no other verb exists here ─────

/** Authenticated GET to Calendar/Drive or People, pinned to a public address. */
export async function guardedWorkspaceGet(url: string, accessToken: string): Promise<{ status: number; body: unknown }> {
  assertWorkspaceApiHost(url);
  const { target, hostname, address, family } = await resolvePublicOAuthTarget(url);
  if (!ALLOWED_HOSTS.has(hostname)) throw new Error(`WORKSPACE_INGEST_HOST_NOT_ALLOWED:${hostname}`);
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const req = httpsRequest({
      protocol: 'https:',
      hostname: address,
      family,
      port: target.port ? Number(target.port) : 443,
      path: `${target.pathname}${target.search}`,
      method: 'GET',
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json', host: target.host },
      servername: hostname,
      rejectUnauthorized: true,
      signal: controller.signal,
    }, (res) => {
      const chunks: Buffer[] = [];
      let total = 0;
      res.on('data', (chunk: Buffer | string) => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += bytes.byteLength;
        if (total > RESPONSE_BYTE_CAP) { res.destroy(new Error('WORKSPACE_INGEST_RESPONSE_TOO_LARGE')); return; }
        chunks.push(bytes);
      });
      res.on('error', (e) => { clearTimeout(timer); reject(e); });
      res.on('end', () => {
        clearTimeout(timer);
        const text = Buffer.concat(chunks).toString('utf8');
        let body: unknown = null;
        try { body = text ? JSON.parse(text) : null; } catch { body = null; }
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    req.on('error', (e) => { clearTimeout(timer); reject(e); });
    req.end();
  });
}

function clampMax(value: number | undefined): number {
  const n = Number.isFinite(value) ? Math.floor(value as number) : 50;
  return Math.max(1, Math.min(250, n));
}

function defaultAccessTokenReader(tenantId: string, serviceId: string): Promise<string> {
  return readGoogleWorkspaceAccessToken({ tenantId, serviceId, actorId: 'google-workspace-ingestion' });
}

// ── providers ──────────────────────────────────────────────────────────────────

export type CalendarInboundProvider = (tenantId: string) => Promise<{ connected: boolean; items: CalendarKnowledgeItem[] }>;
export type ContactsInboundProvider = (tenantId: string) => Promise<{ connected: boolean; items: KnownContact[] }>;
export type DriveInboundProvider = (tenantId: string) => Promise<{ connected: boolean; items: DriveMetadataItem[] }>;

/** Build the Calendar ingestion provider: the operator's upcoming primary-calendar
 *  events, normalized. Live path gated on operator OAuth (calendar.readonly). */
export function createGoogleCalendarInboundProvider(deps: WorkspaceIngestionDeps = {}): CalendarInboundProvider {
  const getAccessToken = deps.getAccessToken ?? defaultAccessTokenReader;
  const apiGet = deps.apiGet ?? guardedWorkspaceGet;
  const max = clampMax(deps.maxItems);

  return async (tenantId: string) => {
    let token: string;
    try { token = await getAccessToken(tenantId, 'google_calendar'); }
    catch { return { connected: false, items: [] } as const; }

    try {
      const url = `https://${CALENDAR_DRIVE_API_HOST}/calendar/v3/calendars/primary/events?maxResults=${max}&singleEvents=true&orderBy=startTime`;
      const res = await apiGet(url, token);
      if (res.status === 401 || res.status === 403) return { connected: false, items: [] } as const;
      if (res.status !== 200) return { connected: false, items: [] } as const;
      const body = (res.body ?? {}) as { items?: unknown };
      if (!Array.isArray(body.items)) return { connected: true, items: [] } as const;
      const normalized = body.items.map(normalizeCalendarEvent).filter((v): v is CalendarKnowledgeItem => v !== null);
      // A non-empty raw list that normalized to nothing usable cannot be honestly
      // claimed as a real (possibly-empty) calendar read.
      if (body.items.length > 0 && normalized.length === 0) return { connected: false, items: [] } as const;
      return { connected: true, items: normalized } as const;
    } catch {
      return { connected: false, items: [] } as const; // transport/parse threw → fail closed
    }
  };
}

/** Build the Contacts ingestion provider: the operator's People connections,
 *  normalized to KnownContact[]. Live path gated on operator OAuth (contacts.readonly). */
export function createGoogleContactsInboundProvider(deps: WorkspaceIngestionDeps = {}): ContactsInboundProvider {
  const getAccessToken = deps.getAccessToken ?? defaultAccessTokenReader;
  const apiGet = deps.apiGet ?? guardedWorkspaceGet;
  const max = clampMax(deps.maxItems);

  return async (tenantId: string) => {
    let token: string;
    try { token = await getAccessToken(tenantId, 'google_contacts'); }
    catch { return { connected: false, items: [] } as const; }

    try {
      const url = `https://${PEOPLE_API_HOST}/v1/people/me/connections?pageSize=${max}&personFields=names,emailAddresses`;
      const res = await apiGet(url, token);
      if (res.status === 401 || res.status === 403) return { connected: false, items: [] } as const;
      if (res.status !== 200) return { connected: false, items: [] } as const;
      const body = (res.body ?? {}) as { connections?: unknown };
      if (!Array.isArray(body.connections)) return { connected: true, items: [] } as const;
      const normalized = body.connections.map(normalizeGoogleContact).filter((v): v is KnownContact => v !== null);
      if (body.connections.length > 0 && normalized.length === 0) return { connected: false, items: [] } as const;
      return { connected: true, items: normalized } as const;
    } catch {
      return { connected: false, items: [] } as const;
    }
  };
}

/** Optional: Drive/Docs metadata provider (file listing only — no content is ever
 *  fetched). Live path gated on operator OAuth (drive.readonly). */
export function createGoogleDriveMetadataInboundProvider(deps: WorkspaceIngestionDeps = {}): DriveInboundProvider {
  const getAccessToken = deps.getAccessToken ?? defaultAccessTokenReader;
  const apiGet = deps.apiGet ?? guardedWorkspaceGet;
  const max = clampMax(deps.maxItems);

  return async (tenantId: string) => {
    let token: string;
    try { token = await getAccessToken(tenantId, 'google_drive'); }
    catch { return { connected: false, items: [] } as const; }

    try {
      const url = `https://${CALENDAR_DRIVE_API_HOST}/drive/v3/files?pageSize=${max}&fields=files(id,name,mimeType,modifiedTime,webViewLink,owners)&orderBy=modifiedTime desc`;
      const res = await apiGet(url, token);
      if (res.status === 401 || res.status === 403) return { connected: false, items: [] } as const;
      if (res.status !== 200) return { connected: false, items: [] } as const;
      const body = (res.body ?? {}) as { files?: unknown };
      if (!Array.isArray(body.files)) return { connected: true, items: [] } as const;
      const normalized = body.files.map(normalizeDriveFile).filter((v): v is DriveMetadataItem => v !== null);
      if (body.files.length > 0 && normalized.length === 0) return { connected: false, items: [] } as const;
      return { connected: true, items: normalized } as const;
    } catch {
      return { connected: false, items: [] } as const;
    }
  };
}

/** Adapts the Contacts provider to the existing KnownContactProvider seam
 *  (comms-crm-contacts.ts) so Google contacts weigh triage exactly like CRM contacts
 *  already do — the union point comms-crm-contacts.ts's own header comment calls out
 *  as the intended home for "a future email-bearing source". Fail-soft: any read
 *  problem yields [] so the briefing still runs unweighted, never a thrown turn. */
export function createGoogleContactsKnownContactProvider(deps: WorkspaceIngestionDeps = {}): KnownContactProvider {
  const provider = createGoogleContactsInboundProvider(deps);
  return async (tenantId: string): Promise<KnownContact[]> => {
    try {
      const res = await provider(tenantId);
      return res.connected ? res.items : [];
    } catch (error) {
      logger.warn('google-workspace-ingestion', 'Contacts read failed; briefing continues unweighted', { tenantId, error: error instanceof Error ? error.message : String(error) });
      return [];
    }
  };
}
