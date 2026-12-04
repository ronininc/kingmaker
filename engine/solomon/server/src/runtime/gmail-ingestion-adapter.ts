import { request as httpsRequest } from 'node:https';
import { logger } from '../utils/logging.js';
import { readGoogleWorkspaceAccessToken } from './google-workspace-readonly-auth.js';
import { resolvePublicOAuthTarget } from './connector-oauth-runtime.js';
import type { InboxItem } from './comms-triage.js';
import type { InboxProvider } from './comms-turn.js';

// ── GMAIL INGESTION ADAPTER ──────────────────────────────────────────────────────
// Turns the operator's own connected Gmail mailbox into the InboxItem[] the morning
// comms loop reads. INBOUND ONLY: it lists and reads messages (gmail.readonly), it
// never sends, edits, deletes or moves anything, and nothing leaves the machine except
// the authenticated read to Google's own API with the operator's own token.
//
// The building agent never sees a password: authentication is the vaulted OAuth access
// token minted by the existing connector-oauth flow (operator authorized once), read
// here through readGoogleWorkspaceAccessToken — the single plaintext exit, which also
// auto-refreshes a near-expired token and throws an honest reason when Gmail is not
// connected. FAIL-CLOSED throughout: no token, a missing scope, an API error, an SSRF
// rejection or a parse failure all resolve to { connected: false, items: [] } — we
// never claim an inbox we could not actually read, and we never fabricate a message.

const GMAIL_API_HOST = 'gmail.googleapis.com';
const GMAIL_BASE = `https://${GMAIL_API_HOST}/gmail/v1`;
const RESPONSE_BYTE_CAP = 5_000_000; // 5 MB — a metadata listing is tiny; this only bounds abuse
const REQUEST_TIMEOUT_MS = 15_000;

/** A low-level authenticated GET returning the parsed JSON body and HTTP status. */
export type GmailApiGet = (url: string, accessToken: string) => Promise<{ status: number; body: unknown }>;

export interface GmailIngestionDeps {
  /** Resolves the operator's Gmail access token, or throws an honest reason when not connected. */
  getAccessToken?: (tenantId: string) => Promise<string>;
  /** The guarded authenticated GET; injected in tests so no real Google / network is touched. */
  apiGet?: GmailApiGet;
  /** How many recent INBOX messages to pull (bounded 1..100). */
  maxMessages?: number;
}

interface NormalizedGmail { item: InboxItem; threadId: string; internalMs: number }

// ── pure helpers (exported for direct unit tests) ────────────────────────────────

/** Case-insensitive header lookup over Gmail's payload.headers array. */
export function headerValue(headers: unknown, name: string): string | undefined {
  if (!Array.isArray(headers)) return undefined;
  const want = name.toLowerCase();
  for (const h of headers) {
    if (h && typeof h === 'object' && String((h as { name?: unknown }).name ?? '').toLowerCase() === want) {
      const v = (h as { value?: unknown }).value;
      if (typeof v === 'string') return v;
    }
  }
  return undefined;
}

/** Decode the small set of HTML entities Gmail leaves in `snippet`. */
export function decodeSnippet(text: string): string {
  return String(text ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&#0*39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .trim();
}

/** Best-effort RFC 2047 encoded-word decode ("=?UTF-8?B?..?=" / "=?UTF-8?Q?..?="). */
export function decodeEncodedWords(input: string): string {
  const raw = String(input ?? '');
  if (!raw.includes('=?')) return raw.trim();
  // RFC 2047: linear whitespace between two ADJACENT encoded words is ignored. Strip it
  // BEFORE decoding — afterwards the ?=/=? boundary markers are gone and the join can no
  // longer match. Whitespace between an encoded word and a plain word is left intact.
  const joined = raw.replace(/\?=\s+=\?/g, '?==?');
  const decoded = joined.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_m, charset: string, enc: string, data: string) => {
    try {
      // Honor the declared charset: Latin-1/Windows-1252 high bytes must NOT be reinterpreted
      // as UTF-8 (that turns "Café" into "Caf�"). latin1 maps each byte 1:1 to U+00XX.
      const cs: BufferEncoding = /windows-1252|cp1252|iso-8859-1|latin-?1/i.test(charset) ? 'latin1' : 'utf8';
      if (enc.toUpperCase() === 'B') return Buffer.from(data, 'base64').toString(cs);
      // Q-encoding: '_' is space, =XX is a hex byte.
      const bytes: number[] = [];
      for (let i = 0; i < data.length; i++) {
        const ch = data[i];
        if (ch === '_') { bytes.push(0x20); continue; }
        if (ch === '=' && i + 2 < data.length) { bytes.push(parseInt(data.slice(i + 1, i + 3), 16)); i += 2; continue; }
        bytes.push(ch.charCodeAt(0));
      }
      return Buffer.from(bytes).toString(cs);
    } catch { return _m; }
  });
  return decoded.trim();
}

/** Parse an RFC 5322 From header into a display name and address. */
export function parseFromHeader(value: string | undefined): { email: string; name?: string } {
  const raw = decodeEncodedWords(String(value ?? '').trim());
  if (!raw) return { email: '' };
  const angled = raw.match(/^(.*?)<\s*([^<>]+?)\s*>\s*$/);
  if (angled) {
    let name = angled[1].trim().replace(/^"(.*)"$/, '$1').trim();
    const email = angled[2].trim();
    if (name.toLowerCase() === email.toLowerCase()) name = '';
    return name ? { email, name } : { email };
  }
  // No angle brackets: the whole thing is the address (possibly bare).
  return { email: raw.replace(/^"(.*)"$/, '$1').trim() };
}

/** Normalize one Gmail messages.get(metadata) body into an InboxItem (or null if unusable). */
export function normalizeGmailMessage(raw: unknown): NormalizedGmail | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  const id = typeof m.id === 'string' ? m.id : '';
  if (!id) return null;
  const threadId = typeof m.threadId === 'string' && m.threadId ? m.threadId : id;
  const labelIds = Array.isArray(m.labelIds) ? m.labelIds.map(String) : [];
  const headers = (m.payload as { headers?: unknown } | undefined)?.headers;

  const from = parseFromHeader(headerValue(headers, 'From'));
  const subjectRaw = headerValue(headers, 'Subject');
  const subject = subjectRaw ? decodeEncodedWords(subjectRaw) : undefined;
  const snippet = typeof m.snippet === 'string' && m.snippet ? decodeSnippet(m.snippet) : undefined;

  const internalMs = typeof m.internalDate === 'string' && /^\d+$/.test(m.internalDate) ? Number(m.internalDate) : NaN;
  let receivedAt: string | undefined;
  if (Number.isFinite(internalMs) && internalMs > 0) receivedAt = new Date(internalMs).toISOString();
  else {
    const dateHeader = headerValue(headers, 'Date');
    const parsed = dateHeader ? Date.parse(dateHeader) : NaN;
    if (Number.isFinite(parsed)) receivedAt = new Date(parsed).toISOString();
  }

  // Routing metadata for threading a reply — the RFC 2822 Message-ID (distinct from Gmail's
  // internal id) and the existing References chain. Opaque; never shown, never part of consent.
  const messageIdHeader = headerValue(headers, 'Message-ID') ?? headerValue(headers, 'Message-Id');
  const references = headerValue(headers, 'References');

  const item: InboxItem = {
    id,
    from: from.email,
    ...(from.name ? { fromName: from.name } : {}),
    ...(subject ? { subject } : {}),
    ...(snippet ? { snippet } : {}),
    ...(receivedAt ? { receivedAt } : {}),
    unread: labelIds.includes('UNREAD'),
    threadId,
    ...(messageIdHeader ? { messageIdHeader: messageIdHeader.trim() } : {}),
    ...(references ? { references: references.trim() } : {}),
  };
  return { item, threadId, internalMs: Number.isFinite(internalMs) ? internalMs : 0 };
}

/** Collapse a thread to its newest message; return items newest-first. */
export function dedupeThreadsKeepNewest(list: NormalizedGmail[]): InboxItem[] {
  const byThread = new Map<string, NormalizedGmail>();
  for (const entry of list) {
    const existing = byThread.get(entry.threadId);
    if (!existing || entry.internalMs >= existing.internalMs) byThread.set(entry.threadId, entry);
  }
  return [...byThread.values()].sort((a, b) => b.internalMs - a.internalMs).map((e) => e.item);
}

/** SSRF host allowlist: only https to Gmail's own API host is reachable from this adapter. */
export function assertGmailApiHost(url: string): void {
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error('GMAIL_INGEST_INVALID_URL'); }
  if (parsed.protocol !== 'https:') throw new Error(`GMAIL_INGEST_INSECURE_SCHEME:${parsed.protocol}`);
  if (parsed.username || parsed.password) throw new Error('GMAIL_INGEST_URL_CREDENTIALS_BLOCKED');
  if (parsed.hostname.toLowerCase() !== GMAIL_API_HOST) throw new Error(`GMAIL_INGEST_HOST_NOT_ALLOWED:${parsed.hostname.toLowerCase()}`);
}

// ── guarded transport (default apiGet) ───────────────────────────────────────────

/** Authenticated GET to the Gmail API, pinned to a public address for gmail.googleapis.com. */
export async function guardedGmailGet(url: string, accessToken: string): Promise<{ status: number; body: unknown }> {
  assertGmailApiHost(url);
  const { target, hostname, address, family } = await resolvePublicOAuthTarget(url);
  if (hostname !== GMAIL_API_HOST) throw new Error(`GMAIL_INGEST_HOST_NOT_ALLOWED:${hostname}`);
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
        if (total > RESPONSE_BYTE_CAP) { res.destroy(new Error('GMAIL_INGEST_RESPONSE_TOO_LARGE')); return; }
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

// ── the provider ─────────────────────────────────────────────────────────────────

function clampMax(value: number | undefined): number {
  const n = Number.isFinite(value) ? Math.floor(value as number) : 25;
  return Math.max(1, Math.min(100, n));
}

/**
 * Build the InboxProvider the comms lane consumes. With no operator Gmail connection,
 * getAccessToken throws (no network) and this returns { connected: false } — the honest
 * "inbox not connected" the loop already speaks. Once Gmail is OAuth-connected, "good
 * morning" briefs the real mailbox.
 */
export function createGmailInboxProvider(deps: GmailIngestionDeps = {}): InboxProvider {
  const getAccessToken = deps.getAccessToken
    ?? ((tenantId: string) => readGoogleWorkspaceAccessToken({ tenantId, serviceId: 'gmail', actorId: 'gmail-ingestion' }));
  const apiGet = deps.apiGet ?? guardedGmailGet;
  const max = clampMax(deps.maxMessages);

  return async (tenantId: string): Promise<{ connected: boolean; items: InboxItem[] }> => {
    let token: string;
    try { token = await getAccessToken(tenantId); }
    catch { return { connected: false, items: [] }; } // not connected / needs reconnect — honest

    try {
      const list = await apiGet(`${GMAIL_BASE}/users/me/messages?labelIds=INBOX&maxResults=${max}`, token);
      if (list.status !== 200) return { connected: false, items: [] }; // API error → fail closed
      const body = (list.body ?? {}) as { messages?: unknown };
      // Gmail omits `messages` entirely for an empty inbox — a valid connected-empty state.
      if (!Array.isArray(body.messages)) return { connected: true, items: [] };
      const refs = body.messages.slice(0, max).filter((r): r is { id: string } => !!r && typeof (r as { id?: unknown }).id === 'string');

      const normalized: NormalizedGmail[] = [];
      let failedReads = 0;
      for (const ref of refs) {
        const got = await apiGet(
          `${GMAIL_BASE}/users/me/messages/${encodeURIComponent(ref.id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=Message-ID&metadataHeaders=References`,
          token,
        );
        // Account-level auth loss mid-flight (grant revoked, token expired) is not a
        // per-message condition — the mailbox is no longer readable. Fail closed for the
        // whole call rather than briefing a partial or empty inbox as if it were complete.
        if (got.status === 401 || got.status === 403) return { connected: false, items: [] };
        if (got.status !== 200 || !got.body) { failedReads++; continue; } // one transient miss: skip, keep the rest
        const n = normalizeGmailMessage(got.body);
        if (n && n.item.from) normalized.push(n);
      }
      // The list was non-empty but NOTHING could be read → we cannot honestly claim the
      // inbox (a connected:true/items:[] here is indistinguishable from a real empty inbox).
      if (refs.length > 0 && normalized.length === 0) return { connected: false, items: [] };
      // A partial read is allowed to proceed, but never silently: record what was dropped.
      if (failedReads > 0) logger.warn('gmail-ingestion', `Partial inbox read: ${failedReads}/${refs.length} messages could not be fetched`, { tenantId });
      return { connected: true, items: dedupeThreadsKeepNewest(normalized) };
    } catch {
      return { connected: false, items: [] }; // transport/parse threw → fail closed
    }
  };
}
