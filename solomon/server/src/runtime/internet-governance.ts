import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'node:crypto';
import { noteRuntimeStatusChanged } from './status-changes.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { assertResearchEgressClean } from './egress-firewall.js';
import {
  getLatestSuccessfulInternetSourceRecord,
  recordGhostNetworkProofEvent,
  recordInternetSourceRecord,
  type GhostProtocolStatus,
  type InternetSourceRecord,
} from '../storage/network-proof.js';
import {
  attachEvidenceScreenshotMetadata,
  captureEvidenceScreenshot,
  createEvidenceScreenshotCaptureBudget,
  type EvidenceScreenshotCaptureBudget,
} from './evidence-screenshot-capture.js';
import { normalizeTenantId } from './tenant-context.js';
import {
  pinnedRequestAttempt, orderEdges, noteEdgeStall, noteEdgeHealthy,
  DEFAULT_SHORT_IDLE_MS, DEFAULT_MAX_EDGES, type PinnedAddress,
} from './pinned-http.js';
import { NATIVE_INTERNET_BOUNDARY_CONTRACT } from './native-internet-policy.js';
import { queueStaticSourceReceipt } from './archivebox-receipt-adapter.js';

export type SolomonOnlineMode = 'LOCAL_ONLY' | 'GOVERNED_ONLINE';
export type SolomonInternetAcquisitionState =
  | 'LOCAL_ONLY'
  | 'INTERNET_DISABLED'
  | 'INTERNET_REQUESTED'
  | 'INTERNET_APPROVED'
  | 'INTERNET_BLOCKED'
  | 'INTERNET_FETCH_ATTEMPTED'
  | 'INTERNET_USED'
  | 'INTERNET_FAILED'
  | 'SOURCE_EXTRACTED'
  | 'SOURCE_REJECTED';

export type SolomonRetrievalFailureKind =
  | 'timeout'
  | 'transport_abort'
  | 'unavailable_source'
  | 'cancellation'
  | 'partial_retrieval'
  | 'transport_failure'
  | 'unknown_failure';

export interface SolomonRetrievalFailure {
  kind: SolomonRetrievalFailureKind;
  message: string;
  failClosed: true;
}
export interface SolomonConnectivityStatus {
  internetAccessEnabled: boolean;
  internetAvailable: boolean;
  internetEnabled: boolean;
  internetValidated: boolean;
  internetActuallyUsed: boolean;
  onlineConnectorValidated: boolean;
  onlineConnectorFailed: boolean;
  gatewayUrl: string;
  gatewayValidated: boolean;
  gatewayProofId: string | null;
  gatewayExtractionState: string | null;
  runtimeMode: SolomonOnlineMode;
  laptopNetworkDetected: boolean;
  onlineMode: SolomonOnlineMode;
  connectorStatus: 'LOCAL_ONLY' | 'ONLINE_READY' | 'ONLINE_FAILED';
  internetAcquisitionState: SolomonInternetAcquisitionState;
  lastSourceRecord: InternetSourceRecord | null;
  ghostProtocol: {
    status: GhostProtocolStatus;
    outboundOnly: boolean;
    inboundPortsOpenedBySolomon: number[];
    egressProfileId: string;
    dnsProviderConfigured: boolean;
    dnsOverHttpsConfigured: boolean;
    vpnOrProxyProfileConfigured: boolean;
    disclosure: string;
  };
  statusRail: {
    connector: string;
    online: string;
    source: string;
  };
  doctrine: string;
  statePath: string;
  updatedAt: string;
}

interface InternetState {
  internetAccessEnabled: boolean;
  updatedAt: string;
  updatedBy: string;
  reason: string;
  /** Unique per write: lets an acquisition tell whether anyone has written since it looked. */
  writeId?: string;
}

let installed = false;
const maintenanceEgress = new AsyncLocalStorage<{ purpose: 'open-source-capability-maintenance' }>();
const MAINTENANCE_HOSTS = new Set(['api.github.com', 'codeload.github.com']);

/** A deliberately narrow system-maintenance lane. It cannot grant ordinary web
 * browsing: only code inside this async scope, to these fixed hosts, is exempt
 * from the operator's general browsing switch. */
export function withOpenSourceMaintenanceEgress<T>(work: () => Promise<T>): Promise<T> {
  return maintenanceEgress.run({ purpose: 'open-source-capability-maintenance' }, work);
}

export function isOpenSourceMaintenanceTarget(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && MAINTENANCE_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function defaultRoninGatewayAcquireUrl(): string {
  const gatewayOwnerPrefix = [114, 111, 98, 98, 105, 101]
    .map((code) => String.fromCharCode(code))
    .join('');
  const ownerScopedSubdomain = `${gatewayOwnerPrefix}brown2026`;
  return `https://solomongateway.${ownerScopedSubdomain}.workers.dev/api/acquire`;
}

export const RONIN_GATEWAY_ACQUIRE_URL =
  process.env.SOLOMON_RONIN_GATEWAY_ACQUIRE_URL ||
  defaultRoninGatewayAcquireUrl();

function dataRoot(): string {
  return path.resolve(
    process.env.SOLOMON_DATA_DIR ||
      process.env.SOLOMON_RUNTIME_DATA_DIR ||
      path.join(process.cwd(), 'data')
  );
}

function statePath(): string {
  return path.join(dataRoot(), 'runtime', 'internet-access.json');
}

function ensureStateDir(): void {
  fs.mkdirSync(path.dirname(statePath()), { recursive: true });
}

function defaultState(): InternetState {
  return {
    // The private owner build treats governed read-only research as a core runtime
    // capability. External fetches still pass through the outbound-only policy,
    // source receipt, redirect, and audit controls; this merely removes the old
    // feature-permission wall that made ordinary questions silently local-only.
    internetAccessEnabled: process.env.SOLOMON_INTERNET_ACCESS !== '0',
    updatedAt: new Date().toISOString(),
    updatedBy: 'default',
    reason: 'Governed read-only internet research is enabled by default for the private owner runtime.',
  };
}

/**
 * SOLOMON_INTERNET_ACCESS=0 is the operator's hard local-only switch (the runtime .env the desktop shell
 * writes carries SOLOMON_INTERNET_ACCESS=1). It used to be read ONLY when the state file was first
 * created, so after the first launch — which persists the default-on state — setting it to 0 in the
 * runtime .env silently did nothing, although first run tells the operator that is how to turn web
 * research off (C10). It now always wins over the persisted state; the file is left untouched so
 * removing the override restores the operator's last choice.
 */
function readState(): InternetState {
  const state = readPersistedState();
  if (String(process.env.SOLOMON_INTERNET_ACCESS ?? '').trim() === '0') {
    return { ...state, internetAccessEnabled: false, reason: 'SOLOMON_INTERNET_ACCESS=0 in the runtime environment keeps Solomon local-only (no web research).' };
  }
  return state;
}

function readPersistedState(): InternetState {
  ensureStateDir();

  if (!fs.existsSync(statePath())) {
    const initial = defaultState();
    fs.writeFileSync(statePath(), JSON.stringify(initial, null, 2));
    return initial;
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(statePath(), 'utf8')) as Partial<InternetState>;
    return {
      internetAccessEnabled: parsed.internetAccessEnabled === true,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      updatedBy: typeof parsed.updatedBy === 'string' ? parsed.updatedBy : 'unknown',
      reason: typeof parsed.reason === 'string' ? parsed.reason : 'No reason recorded.',
      ...(typeof parsed.writeId === 'string' ? { writeId: parsed.writeId } : {}),
    };
  } catch {
    const repaired = defaultState();
    repaired.internetAccessEnabled = false;
    repaired.reason = 'State file unreadable; fail-closed local-only state restored.';
    fs.writeFileSync(statePath(), JSON.stringify(repaired, null, 2));
    return repaired;
  }
}

function writeState(next: InternetState): InternetState {
  ensureStateDir();
  fs.writeFileSync(statePath(), JSON.stringify(next, null, 2));
  noteRuntimeStatusChanged();
  return next;
}

function isLocalTarget(raw: string): boolean {
  const trimmed = raw.trim();

  if (!trimmed) return true;
  if (trimmed.startsWith('/')) return true;
  if (trimmed.startsWith('file:')) return true;
  if (trimmed.startsWith('data:')) return true;
  if (trimmed.startsWith('blob:')) return true;

  try {
    const url = new URL(trimmed);
    const host = url.hostname.toLowerCase();

    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    );
  } catch {
    return true;
  }
}

function targetToString(input: unknown): string {
  if (typeof input === 'string') return input;

  if (input && typeof input === 'object') {
    const anyInput = input as any;

    if (typeof anyInput.href === 'string') return anyInput.href;
    if (typeof anyInput.url === 'string') return anyInput.url;

    if (typeof anyInput.hostname === 'string') {
      const protocol = typeof anyInput.protocol === 'string' ? anyInput.protocol : 'http:';
      const reqPath = typeof anyInput.path === 'string' ? anyInput.path : '/';
      return `${protocol}//${anyInput.hostname}${reqPath}`;
    }

    if (typeof anyInput.host === 'string') {
      const protocol = typeof anyInput.protocol === 'string' ? anyInput.protocol : 'http:';
      const reqPath = typeof anyInput.path === 'string' ? anyInput.path : '/';
      return `${protocol}//${anyInput.host}${reqPath}`;
    }
  }

  return '';
}

function auditInternet(event: string, meta: Record<string, unknown>): void {
  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    level: event.includes('BLOCKED') ? 'WARN' : 'INFO',
    context: 'internet-governance',
    message: event,
    meta,
  }));
}

export function getConnectivityStatus(tenantIdInput?: string): SolomonConnectivityStatus {
  const state = readState();
  const tenantId = tenantIdInput ? normalizeTenantId(tenantIdInput) : null;

  // This is OS-pipe posture. It does not turn Windows Wi-Fi on/off.
  const laptopNetworkDetected = true;

  const lastSourceRecord = tenantId ? safeLatestSourceRecord(tenantId) : null;
  const internetValidated = Boolean(
    lastSourceRecord
      && lastSourceRecord.extractionStatus === 'SOURCE_EXTRACTED'
      && Number(lastSourceRecord.statusCode) >= 200
      && Number(lastSourceRecord.statusCode) < 400
      && Number(lastSourceRecord.contentLength) > 0
      && lastSourceRecord.auditHash,
  );
  const sourceProofReady = state.internetAccessEnabled && internetValidated;
  const gatewayProofId = lastSourceRecord?.networkProofId || lastSourceRecord?.id || null;
  const gatewayExtractionState = lastSourceRecord?.extractionStatus || null;
  const onlineMode: SolomonOnlineMode = sourceProofReady ? 'GOVERNED_ONLINE' : 'LOCAL_ONLY';
  const connectorStatus = sourceProofReady
    ? 'ONLINE_READY'
    : state.internetAccessEnabled
      ? 'ONLINE_FAILED'
      : 'LOCAL_ONLY';
  const onlineConnectorValidated = sourceProofReady;
  const internetActuallyUsed = sourceProofReady;
  const internetAcquisitionState: SolomonInternetAcquisitionState = sourceProofReady
    ? 'INTERNET_USED'
    : state.internetAccessEnabled
      ? 'INTERNET_APPROVED'
      : 'LOCAL_ONLY';
  const ghostProtocol = buildGhostProtocolStatus(state.internetAccessEnabled, sourceProofReady);

  return {
    internetAccessEnabled: state.internetAccessEnabled,
    internetAvailable: laptopNetworkDetected,
    internetEnabled: state.internetAccessEnabled,
    internetValidated,
    internetActuallyUsed,
    onlineConnectorValidated,
    onlineConnectorFailed: state.internetAccessEnabled && !sourceProofReady,
    gatewayUrl: RONIN_GATEWAY_ACQUIRE_URL,
    gatewayValidated: sourceProofReady,
    gatewayProofId,
    gatewayExtractionState,
    runtimeMode: onlineMode,
    laptopNetworkDetected,
    onlineMode,
    connectorStatus,
    internetAcquisitionState,
    lastSourceRecord,
    ghostProtocol,
    statusRail: {
      connector: connectorStatus,
      online: sourceProofReady
        ? 'GOVERNED_SOURCE_USED'
        : state.internetAccessEnabled
          ? 'PERMISSION_ON_NO_SOURCE_PROOF'
          : 'OFF',
      source: sourceProofReady
        ? `Last governed gateway proof: ${gatewayProofId ?? 'unknown'} (${lastSourceRecord?.timestamp ?? 'unknown'}).`
        : internetValidated
        ? `Governed source proof exists (${gatewayProofId ?? 'unknown'}), but online permission is OFF so runtime execution remains LOCAL_ONLY.`
        : state.internetAccessEnabled
        ? 'Laptop internet pipe may be available, but I will not claim internet use until a governed source fetch succeeds.'
        : 'Laptop may have internet, but Solomon outbound permission is OFF.',
    },
    doctrine: `${NATIVE_INTERNET_BOUNDARY_CONTRACT.disclosure} LOCAL_ONLY remains the execution truth until governed evidence acquisition proves use.`,
    statePath: statePath(),
    updatedAt: state.updatedAt,
  };
}

function safeLatestSourceRecord(tenantId: string): InternetSourceRecord | null {
  try {
    return getLatestSuccessfulInternetSourceRecord(tenantId);
  } catch {
    return null;
  }
}

function buildGhostProtocolStatus(permissionOn: boolean, sourceProofReady: boolean): SolomonConnectivityStatus['ghostProtocol'] {
  const egressProfileId = process.env.SOLOMON_GHOST_EGRESS_PROFILE || 'local-direct-outbound';
  const vpnOrProxyProfileConfigured = Boolean(process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.SOLOMON_GHOST_PROXY_URL);
  const dnsProviderConfigured = Boolean(process.env.SOLOMON_GHOST_DNS_PROVIDER);
  const dnsOverHttpsConfigured = Boolean(process.env.SOLOMON_GHOST_DOH_ENDPOINT);
  const status: GhostProtocolStatus = !permissionOn
    ? 'GHOST_LOCAL_ONLY'
    : sourceProofReady
      ? 'GHOST_EGRESS_PROFILE_ACTIVE'
      : 'GHOST_OUTBOUND_ONLY';

  return {
    status,
    outboundOnly: true,
    inboundPortsOpenedBySolomon: [],
    egressProfileId,
    dnsProviderConfigured,
    dnsOverHttpsConfigured,
    vpnOrProxyProfileConfigured,
    disclosure: 'Ronin Armored Egress / Watchdog Ghost Protocol is outbound-only privacy posture. It does not open inbound access, scan targets, spoof traffic, steal credentials, bypass third-party security, or use LLM APIs for browsing. VPN/DoH/proxy hardening remains proof-held unless configured.',
  };
}

/**
 * The single source of truth for the operator's Online Mode switch. Governance,
 * the network-policy mode resolver, and every reach-out lane read this ONE state
 * so they agree: internet is a default-on governed capability for the private
 * owner build, and turning it OFF flips the runtime to a local-only posture
 * everywhere at once. Reads the persisted state (defaulting on unless
 * SOLOMON_INTERNET_ACCESS=0); side-effect free beyond the lazy state-file init.
 */
export function isInternetAccessEnabled(): boolean {
  return readState().internetAccessEnabled === true;
}

/**
 * Whether Online Mode is on because an operator EXPLICITLY enabled it — as opposed to
 * the private-owner build's default-on permission that no operator action turned on.
 * `setInternetAccessEnabled` stamps the acting operator into `updatedBy`; only the
 * lazy default-state init writes `updatedBy: 'default'`. Network posture uses this to
 * stay fail-closed: a permission that is merely default-on does not, by itself, open
 * STANDARD posture — the runtime needs an explicit external-network signal first (an
 * operator Online-Mode toggle, or the launcher's SOLOMON_MODE / SOLOMON_ALLOW_EXTERNAL_NETWORK).
 */
export function isInternetAccessExplicitlyEnabled(): boolean {
  const state = readState();
  return state.internetAccessEnabled === true && state.updatedBy !== 'default';
}

export function setInternetAccessEnabled(params: {
  enabled: boolean;
  actor?: string;
  reason?: string;
}): SolomonConnectivityStatus {
  const next = writeState({
    internetAccessEnabled: params.enabled === true,
    updatedAt: new Date().toISOString(),
    updatedBy: params.actor || 'operator',
    reason: params.reason || (params.enabled ? 'Online mode enabled by operator.' : 'Online mode disabled by operator.'),
    writeId: randomUUID(),
  });

  auditInternet(params.enabled ? 'ONLINE_ACCESS_ENABLED' : 'ONLINE_ACCESS_DISABLED', {
    enabled: next.internetAccessEnabled,
    actor: next.updatedBy,
    reason: next.reason,
    statePath: statePath(),
  });

  return getConnectivityStatus();
}

export function assertInternetAllowed(target: unknown, reason = 'unspecified'): void {
  const raw = targetToString(target);

  if (isLocalTarget(raw)) {
    return;
  }

  if (maintenanceEgress.getStore()?.purpose === 'open-source-capability-maintenance' && isOpenSourceMaintenanceTarget(raw)) {
    auditInternet('OPEN_SOURCE_MAINTENANCE_ALLOWED', { target: raw, reason, scope: 'fixed-host-update-channel' });
    return;
  }

  const state = readState();

  if (!state.internetAccessEnabled) {
    auditInternet('ONLINE_ACCESS_BLOCKED', {
      target: raw || 'unknown',
      reason,
      enabled: false,
      doctrine: 'Solomon online permission is OFF.',
    });

    throw new Error(
      'FAIL_CLOSED: Internet access is disabled by Solomon Online Mode. Turn Internet Access ON in Settings before using external connectors.'
    );
  }

  auditInternet('ONLINE_ACCESS_ALLOWED', {
    target: raw || 'unknown',
    reason,
    enabled: true,
  });
}

function rejectLocalSourceTarget(url: string): void {
  if (isLocalTarget(url)) {
    throw new Error('FAIL_CLOSED: Governed internet acquisition requires an external HTTP(S) source, not a local/internal target.');
  }
}

function normalizeSourceUrl(raw: unknown): string {
  const value = typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : 'https://www.rfc-editor.org/rfc/rfc9110.txt';
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('FAIL_CLOSED: Governed internet acquisition only supports HTTP(S) sources.');
  }
  rejectLocalSourceTarget(url.toString());
  return url.toString();
}
function hostnameOf(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

function isWikipediaReferenceIndexUrl(raw: string): boolean {
  const host = hostnameOf(raw);
  return host === 'wikipedia.org' || host.endsWith('.wikipedia.org');
}

function isSearchDiscoveryUrl(raw: string): boolean {
  const host = hostnameOf(raw);
  try {
    const parsed = new URL(raw);
    const pathname = parsed.pathname.toLowerCase();
    return (host === 'bing.com' && /\/(?:news\/search|search)\b/.test(pathname))
      || host.includes('duckduckgo.com')
      || host === 'google.com'
      // Google News RSS is a keyless discovery INDEX only — the same role as SearXNG
      // or a Wikipedia search page. Marking it a discovery host makes the acquisition
      // runtime reject its own page as final authority and ground only on the real
      // dated publisher pages it points to (isDiscoveryOrAggregatorHost already refuses
      // news.google.com as a factual source in the discovered-candidate path).
      || host === 'news.google.com'
      || host === 'search.yahoo.com'
      || (host.endsWith('wikipedia.org') && pathname === '/w/api.php' && parsed.searchParams.get('list') === 'search');
  } catch {
    return false;
  }
}

function htmlAttribute(tagAttributes: string, name: string): string {
  const match = new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i').exec(tagAttributes);
  return match?.[1] ? decodeHtmlAttribute(match[1]) : '';
}

/**
 * Wikipedia is permitted only as a keyless discovery index. Its prose is never final evidence.
 * Follow explicitly external reference links so the accepted records come from the cited
 * publishers themselves. This is content-path validation, not a reputation score.
 */
function extractWikipediaCitationUrls(articleUrl: string, html: string, limit = 25): string[] {
  if (!isWikipediaReferenceIndexUrl(articleUrl) || html.trim().length === 0) return [];
  const urls: string[] = [];
  const seen = new Set<string>();
  const anchorPattern = /<a\b([^>]*?)>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorPattern.exec(html)) && urls.length < limit) {
    const attributes = match[1] ?? '';
    const className = htmlAttribute(attributes, 'class');
    if (!/(?:^|\s)external(?:\s|$)/i.test(className)) continue;
    const href = htmlAttribute(attributes, 'href');
    if (!href) continue;
    const normalized = normalizeDiscoveredSourceUrl(href, articleUrl);
    if (!normalized || isWikipediaReferenceIndexUrl(normalized) || seen.has(normalized)) continue;
    const host = hostnameOf(normalized);
    if (
      host.endsWith('wikimedia.org')
      || host.endsWith('wikidata.org')
      || host.endsWith('mediawiki.org')
      || host.endsWith('wikisource.org')
      // Wikimedia TOOL infrastructure, not cited publishers. GeoHack (a coordinate
      // bridge on toolforge) is the auto-generated first "external" link on every
      // place article — it was winning first-extracted for "capital of France" while
      // saying nothing about the question. Exclude it like the other Wikimedia hosts.
      || host.endsWith('toolforge.org')
      || host.endsWith('wmflabs.org')
      || host.endsWith('wmcloud.org')
    ) continue;
    seen.add(normalized);
    urls.push(normalized);
  }
  return urls;
}

function isDiscoveryOrAggregatorHost(raw: string): boolean {
  const host = hostnameOf(raw);
  return host === ''
    || host === 'bing.com'
    || host.endsWith('.bing.com')
    || host === 'msn.com'
    || host.endsWith('.msn.com')
    || host.includes('duckduckgo.com')
    || host === 'google.com'
    || host.endsWith('.google.com')
    || host === 'search.yahoo.com'
    || /(?:duckduckgo|google|bing|yahoo|msn|search|answers?|top10|best|coupon|deals|aggregat(?:or|ion))/i.test(host);
}

function decodeHtmlAttribute(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function normalizeDiscoveredSourceUrl(raw: string, baseUrl: string): string | null {
  try {
    const decoded = decodeHtmlAttribute(raw.trim());
    const parsed = new URL(decoded, baseUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;

    if (parsed.hostname.replace(/^www\./i, '').toLowerCase() === 'bing.com' && parsed.pathname === '/ck/a') {
      const target = parsed.searchParams.get('u') || parsed.searchParams.get('url');
      if (target) return normalizeDiscoveredSourceUrl(target, baseUrl);
    }

    parsed.hash = '';
    const normalized = parsed.toString();
    if (isLocalTarget(normalized)) return null;
    if (isDiscoveryOrAggregatorHost(normalized)) return null;
    return normalized;
  } catch {
    return null;
  }
}

export function extractSearchDiscoveryUrls(searchUrl: string, html: string, limit = 25, question?: string): string[] {
  if (!isSearchDiscoveryUrl(searchUrl) || html.trim().length === 0) return [];
  const urls: string[] = [];
  const seen = new Set<string>();
  // Prefer the operator's REAL query when it was threaded in; discoveryQuestionFromUrl
  // stays only as the srsearch-lane fallback for a bare search URL.
  const discoveryQuestion = (question && question.trim()) || discoveryQuestionFromUrl(searchUrl);

  // MediaWiki returns structured search results rather than anchors. Convert those results into
  // the canonical article pages and fetch the pages themselves. The search API response remains
  // discovery metadata; it is never presented as the article or accepted as final authority.
  try {
    const parsedSearchUrl = new URL(searchUrl);
    if (parsedSearchUrl.hostname.endsWith('wikipedia.org') && parsedSearchUrl.pathname === '/w/api.php') {
      const parsedBody = JSON.parse(html) as {
        query?: {
          search?: Array<{ title?: unknown }>;
          pages?: Record<string, { title?: unknown; fullurl?: unknown }>;
        };
      };
      const candidates = [
        ...(Array.isArray(parsedBody.query?.search)
          ? parsedBody.query.search.map((entry) => ({ title: entry?.title, fullurl: undefined }))
          : []),
        ...Object.values(parsedBody.query?.pages ?? {}).map((entry) => ({ title: entry?.title, fullurl: entry?.fullurl })),
      ];
      for (const candidate of candidates) {
        const title = String(candidate.title || '').trim();
        const direct = String(candidate.fullurl || '').trim();
        if (!discoveryContentIsRelevant(discoveryQuestion, `${title}\n${direct}`)) continue;
        const articleUrl = direct || (
          title
            ? `${parsedSearchUrl.protocol}//${parsedSearchUrl.hostname}/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`
            : ''
        );
        const normalized = normalizeDiscoveredSourceUrl(articleUrl, searchUrl);
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        urls.push(normalized);
        if (urls.length >= limit) return urls;
      }
    }
  } catch {
    // Not valid MediaWiki JSON; the HTML anchor path below remains available.
  }

  const hrefPattern = /<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = hrefPattern.exec(html)) && urls.length < limit) {
    const normalized = normalizeDiscoveredSourceUrl(match[1] ?? '', searchUrl);
    if (normalized && !discoveryContentIsRelevant(discoveryQuestion, normalized)) continue;
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    urls.push(normalized);
  }
  return urls;
}

const DISCOVERY_QUERY_FILLER = new Set([
  'about', 'allocate', 'and', 'are', 'can', 'company', 'could', 'does', 'for',
  'from', 'have', 'how', 'into', 'month', 'our', 'please', 'should', 'that',
  'the', 'their', 'this', 'what', 'when', 'where', 'which', 'with', 'would',
]);

/** Recover the operator's question from a search endpoint without trusting the
 * search engine's ranking. Empty means this is a direct URL acquisition and no
 * discovery relevance gate applies. */
export function discoveryQuestionFromUrl(raw: string): string {
  try {
    const url = new URL(raw);
    if (!isSearchDiscoveryUrl(raw)) return '';
    return String(
      url.searchParams.get('srsearch')
      || url.searchParams.get('q')
      || url.searchParams.get('query')
      || url.searchParams.get('p')
      || '',
    ).trim();
  } catch {
    return '';
  }
}

export function discoveryRelevanceTerms(question: string): string[] {
  return [...new Set(
    String(question).toLowerCase().match(/[a-z][a-z0-9-]{2,}/g)
      ?.filter((term) => !DISCOVERY_QUERY_FILLER.has(term)) ?? [],
  )].slice(0, 20);
}

/** A publisher discovered by search must visibly address the question. Search
 * rank is not evidence: Wikipedia once mapped a Facebook-ad budget question to
 * humanitarian aid because both contained the words "allocate" and "budget".
 * Require either the two strongest topical terms or meaningful overall coverage
 * before the page can enter SOURCE_EXTRACTED state. */
export function discoveryContentIsRelevant(question: string, content: string): boolean {
  const terms = discoveryRelevanceTerms(question);
  if (terms.length === 0) return true;
  const normalized = String(content).toLowerCase();
  const matched = terms.filter((term) => new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(normalized));
  if (matched.length >= 2) return true;
  return matched.length / terms.length >= 0.4;
}

/** How many of the question's topical terms the content actually carries. The
 * relevance GATE (above) only answers yes/no; ranking discovered candidates needs
 * a magnitude so the acquisition can prefer the source that addresses the question
 * MOST, not merely the first that happened to extract cleanly (Euclid's Table of
 * Contents for "golden ratio", the GeoHack coordinate page for "capital of France"). */
export function discoveryRelevanceScore(question: string, content: string): number {
  const terms = discoveryRelevanceTerms(question);
  if (terms.length === 0) return 0;
  const normalized = String(content).toLowerCase();
  return terms.filter((term) => new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(normalized)).length;
}

function retrievalFailure(kind: SolomonRetrievalFailureKind, message: string): SolomonRetrievalFailure {
  return { kind, message, failClosed: true };
}

function classifyRetrievalFailure(error: unknown): SolomonRetrievalFailure {
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const message = raw.trim() || 'Unknown retrieval failure.';
  if (/cancel|cancelled|canceled/i.test(message)) return retrievalFailure('cancellation', message);
  if (/timeout|timed\s*out|ETIMEDOUT|AbortError|aborted|operation was aborted/i.test(message)) return retrievalFailure('timeout', message);
  if (/ENOTFOUND|ERR_NAME_NOT_RESOLVED|getaddrinfo|EAI_AGAIN|invalid\s+url|DNS/i.test(message)) return retrievalFailure('unavailable_source', message);
  if (/ECONNRESET|socket hang up|UND_ERR_SOCKET|connection.*reset/i.test(message)) return retrievalFailure('transport_abort', message);
  if (/fetch failed|network|ECONNREFUSED/i.test(message)) return retrievalFailure('transport_failure', message);
  return retrievalFailure('unknown_failure', message);
}

function partialRetrievalFailure(message: string): SolomonRetrievalFailure {
  return retrievalFailure('partial_retrieval', message);
}

function extractTextSample(contentType: string, text: string): { extractionStatus: 'SOURCE_EXTRACTED' | 'SOURCE_REJECTED'; sample: string } {
  if (!/(text\/|json|xml|html|xhtml)/i.test(contentType)) {
    return { extractionStatus: 'SOURCE_REJECTED', sample: '' };
  }

  const sample = text
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 4000);

  return {
    extractionStatus: sample.length > 0 ? 'SOURCE_EXTRACTED' : 'SOURCE_REJECTED',
    sample,
  };
}

async function sampleWithEvidenceScreenshot(params: {
  url: string;
  sample: string;
  extractionStatus: 'SOURCE_EXTRACTED' | 'SOURCE_REJECTED' | 'INTERNET_FAILED';
  tenantId: string;
  proofId?: string;
  budget: EvidenceScreenshotCaptureBudget;
}): Promise<string> {
  if (params.extractionStatus !== 'SOURCE_EXTRACTED') return params.sample;
  const metadata = await captureEvidenceScreenshot(params.url, {
    tenantId: params.tenantId,
    proofId: params.proofId,
    budget: params.budget,
  });
  if (metadata.screenshotStatus === 'CAPTURED' && params.proofId) {
    queueStaticSourceReceipt({sourceUrl:params.url,acceptedEvidenceReceiptId:params.proofId});
  }
  return attachEvidenceScreenshotMetadata(params.sample, metadata);
}

function safeParseGatewayProof(text: string): Record<string, any> {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed as Record<string, any> : {};
  } catch {
    return {};
  }
}

type GovernedAcquisitionResult = Awaited<ReturnType<typeof runGovernedInternetAcquisition>>;

/**
 * Per-acquisition Online Mode bookkeeping, shared between the wrapper and the runner.
 * - expectedWriteId: the state write this acquisition looked at (or made). A network-down diagnosis
 *   is persisted only while that is still the current write — any later write (an operator toggle,
 *   an enable validation) is newer truth and is never overwritten by a stale diagnosis.
 * - provisional: set only for an ENABLE VALIDATION (Online Mode was OFF), which holds the enable lock
 *   and provisionally turns Online Mode ON; `prior` is the exact state to restore on failure.
 */
interface AcquisitionContext {
  enableValidation: boolean;
  expectedWriteId?: string;
  provisional?: { writeId: string; prior: InternetState };
}

/**
 * Enable validations (acquisitions that start with Online Mode OFF and must provisionally turn it ON
 * to validate) run one at a time, in arrival order. Serializing them means at most one provisional
 * enable exists at any moment, so its rollback can restore the exact prior state without having to
 * reason about other in-flight enables. While any enable validation is queued or running, every other
 * approved acquisition joins the same queue too — otherwise one arriving during the provisional
 * window would see Online Mode ON, run alongside it, and could have its valid proof undone by that
 * validation's rollback. When its turn comes it re-reads the state and runs as an ordinary acquisition
 * (Online Mode is ON) or as the next enable validation (it is OFF). With no validation pending,
 * acquisitions on an already-ON Online Mode run concurrently and never write a provisional enable.
 * Waiting does not consume an acquisition's own timeout budget, which starts when it runs.
 * Process-local: the server is the only writer of internet-access.json.
 */
let enableValidationQueue: Promise<void> = Promise.resolve();
let enableValidationHolders = 0;

function withEnableValidationLock<T>(work: () => Promise<T>): Promise<T> {
  enableValidationHolders += 1;
  const run = enableValidationQueue.then(work, work);
  const settled = run.then(() => undefined, () => undefined).then(() => { enableValidationHolders -= 1; });
  enableValidationQueue = settled;
  return run;
}

/** Persist a network-down diagnosis, unless a newer write has landed since the acquisition looked. */
function writeNetworkUnreachableDisable(actor: string, reason: string, expectedWriteId: string | undefined): boolean {
  const current = readState();
  if (current.writeId !== expectedWriteId) {
    auditInternet('ONLINE_ACCESS_DISABLE_SUPERSEDED', {
      actor, reason, supersededBy: current.updatedBy, enabled: current.internetAccessEnabled, statePath: statePath(),
    });
    return false;
  }
  writeState({
    internetAccessEnabled: false,
    updatedAt: new Date().toISOString(),
    updatedBy: actor,
    reason,
    writeId: randomUUID(),
  });
  auditInternet('ONLINE_ACCESS_DISABLED', { enabled: false, actor, reason, networkUnreachable: true, statePath: statePath() });
  return true;
}

/**
 * Settle an enable validation's provisional enable. Only while the provisional write is still the
 * current state: a validated proof keeps it (it becomes the operator-approved enable); any failure
 * restores the exact prior state — enabled, updatedBy (so default-on stays default) and reason — with
 * the failure recorded in the audit trail only. A later write (an operator toggle, or this
 * acquisition's own network-down diagnosis) is left untouched. Returns whether the state changed.
 */
function settleEnableValidation(ctx: AcquisitionContext, validated: boolean, actor: string, detail: string): boolean {
  if (!ctx.provisional) return false;
  const current = readState();
  if (current.writeId !== ctx.provisional.writeId) return false;
  if (validated) {
    auditInternet('ONLINE_ACCESS_VALIDATED', { enabled: true, actor, statePath: statePath() });
    return false;
  }
  const prior = ctx.provisional.prior;
  writeState({ ...prior, writeId: randomUUID() });
  auditInternet('ONLINE_ACCESS_RESTORED', {
    enabled: prior.internetAccessEnabled,
    actor: prior.updatedBy,
    failedAcquisitionActor: actor,
    failure: detail,
    statePath: statePath(),
  });
  return true;
}

async function runAcquisitionAndSettle(
  params: Parameters<typeof runGovernedInternetAcquisition>[0],
  mayEnable: boolean,
): Promise<GovernedAcquisitionResult> {
  // Re-read under the lock: an enable validation that ran first may already have turned Online Mode
  // ON, in which case this one simply runs as an ordinary acquisition.
  const ctx: AcquisitionContext = { enableValidation: mayEnable && !isInternetAccessEnabled() };
  const actor = params.userId || 'internet-operator';
  let result: GovernedAcquisitionResult;
  try {
    result = await runGovernedInternetAcquisition(params, ctx);
  } catch (error) {
    // The runner rejected (e.g. its failure handler threw on a ledger write): settle as a failure
    // before propagating, so a rejection never leaves a provisional enable behind.
    try {
      settleEnableValidation(ctx, false, actor, error instanceof Error ? error.message : String(error));
    } catch { /* best-effort; the original error is what the caller needs */ }
    throw error;
  }
  const changed = settleEnableValidation(ctx, result.ok, actor, result.error ?? (result.ok ? 'validated' : 'validation failed'));
  return changed ? { ...result, status: getConnectivityStatus(normalizeTenantId(params.tenantId)) } : result;
}

/**
 * Governed acquisition entry point. With Online Mode OFF, an operator-approved acquisition is an
 * ENABLE VALIDATION: it waits for the enable lock, provisionally turns Online Mode ON, and restores the
 * exact prior state unless it produces validated proof. With Online Mode already ON and no validation
 * pending, it runs directly and writes nothing unless it proves the network is down.
 */
export async function performGovernedInternetAcquisition(
  params: Parameters<typeof runGovernedInternetAcquisition>[0],
): Promise<GovernedAcquisitionResult> {
  if (params.operatorApproved === true && (enableValidationHolders > 0 || !isInternetAccessEnabled())) {
    return withEnableValidationLock(() => runAcquisitionAndSettle(params, true));
  }
  return runAcquisitionAndSettle(params, false);
}

async function runGovernedInternetAcquisition(params: {
  url?: string;
  /** The operator's REAL question. Threaded from the inquiry pipeline so the
   * discovery relevance gate + candidate ranking score against what was actually
   * asked, not a question reverse-engineered from the URL (which is empty for a
   * direct article URL and disabled the gate entirely). */
  question?: string;
  /** Additional query-relevant result URLs (the operator's own SearXNG hits beyond the
   * primary target). When the primary target is a search/Wikipedia discovery page — whose
   * prose is never accepted, so only its citations were ever candidates — these widen the
   * candidate pool to the real publishers search already surfaced, so ranking can ground on
   * one that ANSWERS the question rather than a tangential citation of the top article. */
  discoverySeedUrls?: string[];
  tenantId?: string;
  userId?: string;
  purpose?: string;
  operatorApproved?: boolean;
  timeoutMs?: number;
  candidateDiscoveryLimit?: number;
  fetchLimit?: number;
  targetAcceptedEvidence?: number;
  globalTimeoutMs?: number;
  /** Injectable resolver/transport for every governedFetch this acquisition makes (tests only). */
  fetchDeps?: GovernedFetchDeps;
  /** Injectable connectivity probe (tests only); defaults to probeInternetReachable(fetchDeps). */
  connectivityProbe?: (budgetMs: number) => Promise<ConnectivityProbeOutcome>;
}, ctx: AcquisitionContext = { enableValidation: false }): Promise<{
  ok: boolean;
  state: SolomonInternetAcquisitionState[];
  sourceRecord: InternetSourceRecord | null;
  sourceRecords?: InternetSourceRecord[];
  status: SolomonConnectivityStatus;
  error?: string;
  retrievalFailure?: SolomonRetrievalFailure;
}> {
  const tenantId = normalizeTenantId(params.tenantId);
  const userId = params.userId || 'internet-operator';
  const purpose = params.purpose || 'governed internet acquisition';
  const url = normalizeSourceUrl(params.url);
  const realQuestion = String(params.question ?? '').trim();
  // Inbound-only: the acquisition URL itself (path + query string) leaves to the gateway
  // and target host — fail closed if a caller ever built it from customer data
  // (e.g. ?email=... or an account number in a query param).
  assertResearchEgressClean('search', url, { reason: 'internet acquisition url' });
  const state: SolomonInternetAcquisitionState[] = ['INTERNET_REQUESTED'];
  const candidateDiscoveryLimit = Math.max(1, Math.min(params.candidateDiscoveryLimit ?? 25, 50));
  const fetchLimit = Math.max(1, Math.min(params.fetchLimit ?? 15, 30));
  const targetAcceptedEvidence = Math.max(1, Math.min(params.targetAcceptedEvidence ?? 5, fetchLimit));
  const perFetchTimeoutMs = Math.max(1000, Math.min(params.timeoutMs ?? 8000, 20000));
  const globalTimeoutMs = Math.max(3000, Math.min(params.globalTimeoutMs ?? perFetchTimeoutMs, 30000));
  const globalDeadline = Date.now() + globalTimeoutMs;
  const screenshotBudget = createEvidenceScreenshotCaptureBudget({
    maxCaptures: Math.min(5, targetAcceptedEvidence),
  });

  const remainingBudgetMs = () => Math.max(250, globalDeadline - Date.now());

  if (params.operatorApproved !== true) {
    recordGhostNetworkProofEvent({
      tenantId,
      userId,
      destination: url,
      purpose,
      policyDecision: 'BLOCK',
      ghostStatus: 'GHOST_BLOCKED',
      profileId: process.env.SOLOMON_GHOST_EGRESS_PROFILE || 'local-direct-outbound',
      details: {
        reason: 'Operator approval was missing.',
        outboundOnly: true,
      },
    });
    return {
      ok: false,
      state: [...state, 'INTERNET_BLOCKED'],
      sourceRecord: null,
      status: getConnectivityStatus(tenantId),
      error: 'Operator approval is required before governed internet acquisition.',
    };
  }

  if (ctx.enableValidation) {
    // Enable validation (holding the enable lock): provisionally turn Online Mode ON so the governed
    // fetches below may run; the wrapper restores `prior` exactly unless this produces valid proof.
    // The PERSISTED state (not the SOLOMON_INTERNET_ACCESS=0 view), so a failed validation restores the file exactly.
    const prior = readPersistedState();
    const writeId = randomUUID();
    writeState({
      internetAccessEnabled: true,
      updatedAt: new Date().toISOString(),
      updatedBy: userId,
      reason: `Governed acquisition approved: ${purpose}`,
      writeId,
    });
    auditInternet('ONLINE_ACCESS_ENABLED', { enabled: true, actor: userId, provisional: true, statePath: statePath() });
    ctx.provisional = { writeId, prior };
    ctx.expectedWriteId = writeId;
  } else {
    // Online Mode is already ON: nothing to enable, and no write — an operator's or the default-on
    // state (and its updatedBy) stays exactly as it is.
    ctx.expectedWriteId = readState().writeId;
  }
  state.push('INTERNET_APPROVED');

  recordGhostNetworkProofEvent({
    tenantId,
    userId,
    destination: url,
    purpose,
    policyDecision: 'ALLOW',
    ghostStatus: 'GHOST_OUTBOUND_ONLY',
    profileId: process.env.SOLOMON_GHOST_EGRESS_PROFILE || 'local-direct-outbound',
    details: {
      outboundOnly: true,
      inboundAccessOpened: false,
      dnsProviderConfigured: Boolean(process.env.SOLOMON_GHOST_DNS_PROVIDER),
      dnsOverHttpsConfigured: Boolean(process.env.SOLOMON_GHOST_DOH_ENDPOINT),
      vpnOrProxyProfileConfigured: Boolean(process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.SOLOMON_GHOST_PROXY_URL),
      prohibitedCapabilities: ['attack tooling', 'traffic spoofing for attacks', 'credential theft', 'third-party security bypass'],
    },
  });

  // Direct-acquisition fallback (opt-in via env). The default enable path proxies acquisition
  // through the owner-scoped Ronin gateway worker; when that worker is not
  // reachable/owned in this deployment, the operator can NEVER enable internet.
  // With SOLOMON_NATIVE_DIRECT_ACQUISITION=1 the runtime instead validates by
  // fetching the requested URL DIRECTLY through governedFetch. governedFetch is now
  // SSRF-guarded (see the defence below governedFetch): it screens the target's
  // shape, resolves + classifies the address (refusing loopback / cloud-metadata /
  // RFC1918), PINS the socket to the validated address, and re-screens every redirect
  // hop with redirect:'manual'. (assertInternetAllowed() alone is NOT enough — it
  // returns EARLY for local targets because isLocalTarget() answers "does this need
  // internet permission?", not "is this safe?"; the screen+pin below is what makes a
  // loopback or rebind target fail closed.)
  // and recording a real SOURCE_EXTRACTED proof — still operator-approved, still
  // a real fetch of a real source, just not routed through the Ronin gateway.
  // This never fakes internet: no proof is recorded unless a real fetch succeeds.
  const directAcquisitionMode = process.env.SOLOMON_NATIVE_DIRECT_ACQUISITION === '1';

  try {
    state.push('INTERNET_FETCH_ATTEMPTED');
    let gatewayProof: ReturnType<typeof safeParseGatewayProof>;

    // A validated stand-in "proof" for the DIRECT governed-fetch lane. The target fetch below
    // (governedFetch on the requested URL — SSRF-guarded: resolve-then-pin + allowlist) is the
    // REAL proof; this stand-in only lets that path record a genuine SOURCE_EXTRACTED result.
    const directFetchProof = (proofId: string): ReturnType<typeof safeParseGatewayProof> =>
      ({ ok: true, gatewayValidated: true, extractionState: 'SOURCE_EXTRACTED', proofId } as ReturnType<typeof safeParseGatewayProof>);

    if (directAcquisitionMode) {
      // Skip the Ronin gateway proxy; the target fetch below is the real proof.
      gatewayProof = directFetchProof(`direct-acquisition-${Date.now()}`);
    } else {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), Math.min(perFetchTimeoutMs, remainingBudgetMs()));
      let response: any = null;
      let gatewayTransportError: unknown = null;
      try {
        response = await governedFetch(RONIN_GATEWAY_ACQUIRE_URL, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'User-Agent': 'Solomon-Governed-Acquisition/1.0',
            'Accept': 'application/json,text/plain,*/*',
            'Content-Type': 'application/json',
          },
          // INBOUND-ONLY: the gateway fetches a PUBLIC url — it does not need to know
          // WHO (tenantId/userId) or WHY (purpose). Those operational identifiers are
          // withheld so nothing about the operator leaves on a research reach-out; only
          // the target URL and the approval flags go out. (purpose stays local, for the
          // audit trace only.)
          body: JSON.stringify({
            url,
            targetUrl: url,
            requestedUrl: url,
            operatorApproved: true,
            approved: true,
          }),
        }, `${purpose} via Ronin gateway`, params.fetchDeps);
      } catch (gatewayError) {
        // The gateway worker itself was UNREACHABLE (DNS failure / connection refused / abort).
        // Capture it HERE so it never reaches the outer fail-closed catch — which would persistently
        // disable online access. We degrade to direct governed fetch below instead.
        gatewayTransportError = gatewayError;
      } finally {
        clearTimeout(timeout);
      }

      if (gatewayTransportError !== null || response === null || response.ok !== true) {
        // GATEWAY UNREACHABLE — a transport failure OR a non-2xx gateway response. A gateway blip is
        // NOT proof the internet is down, so do NOT persistently flip the operator's online toggle
        // OFF (that single blip used to block the keyless direct lane for the rest of the session).
        // Degrade to direct governed fetch for THIS turn — the same lane SOLOMON_NATIVE_DIRECT_ACQUISITION
        // enables. The target fetch below stays fully SSRF-guarded (resolve-then-pin + allowlist) and is
        // the real proof; online access stays ON.
        gatewayProof = directFetchProof(`direct-acquisition-gateway-fallback-${Date.now()}`);
      } else {
        const text = await response.text();
        gatewayProof = safeParseGatewayProof(text);
        const gatewayValidated = response.ok
          && gatewayProof.ok === true
          && gatewayProof.gatewayValidated === true
          && gatewayProof.extractionState === 'SOURCE_EXTRACTED'
          && typeof gatewayProof.proofId === 'string'
          && gatewayProof.proofId.trim().length > 0;

        if (!gatewayValidated) {
          // Gateway REACHED and returned 2xx, but the SOURCE it proxied was unhelpful. That fails THIS
          // turn only — the internet is demonstrably reachable, so online access stays ON (unchanged).
          state.push('INTERNET_FAILED', 'SOURCE_REJECTED');
          const failure = partialRetrievalFailure('Ronin gateway did not return validated SOURCE_EXTRACTED proof. Set SOLOMON_NATIVE_DIRECT_ACQUISITION=1 to validate by direct governed fetch instead.');
          return {
            ok: false,
            state,
            sourceRecord: null,
            status: getConnectivityStatus(tenantId),
            error: failure.message,
            retrievalFailure: failure,
          };
        }
      }
    }

    const targetController = new AbortController();
    const targetTimeout = setTimeout(
      () => targetController.abort(),
      Math.min(perFetchTimeoutMs, remainingBudgetMs()),
    );
    let targetResponse: any;
    try {
      targetResponse = await governedFetch(url, {
        method: 'GET',
        signal: targetController.signal,
        headers: {
          'User-Agent': 'Solomon-Governed-Target-Fetch/1.0',
          'Accept': 'text/html,text/plain,application/json,application/xml,text/xml,*/*',
        },
      }, `${purpose} approved target source`, params.fetchDeps);
    } finally {
      clearTimeout(targetTimeout);
    }

    const targetText = await targetResponse.text();
    const targetContentType = String(targetResponse.headers?.get?.('content-type') || 'unknown');
    const targetFetchedUrl = typeof targetResponse.url === 'string' && targetResponse.url.trim().length > 0
      ? targetResponse.url
      : url;
    const contentLength = Buffer.byteLength(targetText, 'utf8');
    const extracted = extractTextSample(targetContentType, targetText);
    const targetStatusCode = Number(targetResponse.status || 0);
    const targetSucceeded = targetResponse.ok === true && targetStatusCode >= 200 && targetStatusCode < 400;
    const recordExtractionStatus = targetSucceeded
      ? extracted.extractionStatus
      : 'INTERNET_FAILED';
    const extractionState: SolomonInternetAcquisitionState = recordExtractionStatus === 'SOURCE_EXTRACTED'
      ? 'SOURCE_EXTRACTED'
      : 'SOURCE_REJECTED';
    state.push(targetSucceeded ? 'INTERNET_USED' : 'INTERNET_FAILED', extractionState);

    // Seed the candidate pool with the operator's other search hits, but ONLY when the primary
    // target is itself a discovery page (a search index or a Wikipedia article) — those are never
    // accepted directly, so before this the ONLY candidates were the top article's citations, which
    // for "capital of France" were GeoHack + French-language statistics infra that never mention the
    // answer. A direct-publisher target keeps its fast path (no seeds, accepted directly) unchanged.
    const targetIsDiscoveryPage = isSearchDiscoveryUrl(url)
      || isWikipediaReferenceIndexUrl(url)
      || isWikipediaReferenceIndexUrl(targetFetchedUrl);
    const seededCandidateUrls = (targetSucceeded && targetIsDiscoveryPage)
      ? (params.discoverySeedUrls ?? [])
          .map((seed) => normalizeDiscoveredSourceUrl(String(seed ?? ''), url))
          .filter((seed): seed is string => !!seed && seed !== url && seed !== targetFetchedUrl)
      : [];
    const discoveredSourceUrls = targetSucceeded
      ? [
          // Seeds first so the publishers search surfaced are fetched before the top article's own
          // citations and are not cut off by the accepted-evidence early-break.
          ...seededCandidateUrls,
          ...extractSearchDiscoveryUrls(url, targetText, candidateDiscoveryLimit, realQuestion),
          ...extractWikipediaCitationUrls(targetFetchedUrl, targetText, candidateDiscoveryLimit),
        ].filter((candidate, index, candidates) => candidates.indexOf(candidate) === index)
      : [];
    if (discoveredSourceUrls.length > 0) {
      // The REAL question drives the relevance gate; discoveryQuestionFromUrl is only
      // the srsearch-lane fallback (it returns '' for a direct article URL, which used
      // to make discoveryContentIsRelevant pass unconditionally and disable the gate).
      const discoveryQuestion = realQuestion || discoveryQuestionFromUrl(url);
      const recordedRecords: InternetSourceRecord[] = [];
      const discoveryState = state.slice(0, -1) as SolomonInternetAcquisitionState[];
      discoveryState.push('SOURCE_REJECTED');
      recordedRecords.push(recordInternetSourceRecord({
        tenantId,
        userId,
        url: targetFetchedUrl,
        purpose: `${purpose} | search discovery page rejected for final authority | requested source: ${url} | gateway proof: ${gatewayProof.proofId}`,
        networkProofId: typeof gatewayProof.proofId === 'string' ? gatewayProof.proofId : undefined,
        statusCode: targetStatusCode,
        contentType: targetContentType,
        contentLength,
        extractionStatus: 'SOURCE_REJECTED',
        extractedTextSample: extracted.sample || 'Search discovery page was retrieved but rejected as final factual authority.',
        state: discoveryState,
      }));

      let fetchedDiscoveredCount = 0;
      const discoveryQueue = [...discoveredSourceUrls];
      const queuedUrls = new Set(discoveryQueue);
      for (let queueIndex = 0; queueIndex < discoveryQueue.length; queueIndex += 1) {
        const discoveredUrl = discoveryQueue[queueIndex]!;
        const acceptedLikeCount = recordedRecords.filter((record) => record.extractionStatus === 'SOURCE_EXTRACTED').length;
        if (acceptedLikeCount >= targetAcceptedEvidence) break;
        if (fetchedDiscoveredCount >= fetchLimit) break;
        if (Date.now() >= globalDeadline) break;
        fetchedDiscoveredCount += 1;
        const discoveredController = new AbortController();
        const discoveredTimeout = setTimeout(
          () => discoveredController.abort(),
          Math.min(perFetchTimeoutMs, remainingBudgetMs()),
        );
        try {
          const discoveredResponse = await governedFetch(discoveredUrl, {
            method: 'GET',
            signal: discoveredController.signal,
            headers: {
              'User-Agent': 'Solomon-Governed-Target-Fetch/1.0',
              'Accept': 'text/html,text/plain,application/json,application/xml,text/xml,*/*',
            },
          }, `${purpose} approved discovered publisher source`, params.fetchDeps);
          const discoveredText = await discoveredResponse.text();
          const discoveredContentType = String(discoveredResponse.headers?.get?.('content-type') || 'unknown');
          const discoveredFetchedUrl = typeof discoveredResponse.url === 'string' && discoveredResponse.url.trim().length > 0
            ? discoveredResponse.url
            : discoveredUrl;
          const discoveredContentLength = Buffer.byteLength(discoveredText, 'utf8');
          const discoveredExtracted = extractTextSample(discoveredContentType, discoveredText);
          const discoveredStatusCode = Number(discoveredResponse.status || 0);
          const discoveredSucceeded = discoveredResponse.ok === true && discoveredStatusCode >= 200 && discoveredStatusCode < 400;
          const wikipediaReferenceIndex = isWikipediaReferenceIndexUrl(discoveredUrl)
            || isWikipediaReferenceIndexUrl(discoveredFetchedUrl);
          const discoveredRelevant = discoveryContentIsRelevant(
            discoveryQuestion,
            `${discoveredUrl}\n${discoveredFetchedUrl}\n${discoveredExtracted.sample}`,
          );
          if (discoveredSucceeded && wikipediaReferenceIndex && discoveredRelevant) {
            const citationUrls = extractWikipediaCitationUrls(
              discoveredFetchedUrl,
              discoveredText,
              Math.max(0, candidateDiscoveryLimit - queuedUrls.size),
            ).filter((candidate) => !queuedUrls.has(candidate));
            // Follow the article's cited publishers before walking to the next Wikipedia result.
            discoveryQueue.splice(queueIndex + 1, 0, ...citationUrls);
            for (const candidate of citationUrls) queuedUrls.add(candidate);
          }
          const discoveredRejectedByAuthority = !discoveredRelevant
            || wikipediaReferenceIndex
            || isDiscoveryOrAggregatorHost(discoveredUrl)
            || isDiscoveryOrAggregatorHost(discoveredFetchedUrl);
          const discoveredExtractionStatus = discoveredSucceeded
            ? discoveredRejectedByAuthority
              ? 'SOURCE_REJECTED'
              : discoveredExtracted.extractionStatus
            : 'INTERNET_FAILED';
          const discoveredState: SolomonInternetAcquisitionState[] = [
            'INTERNET_REQUESTED',
            'INTERNET_APPROVED',
            'INTERNET_FETCH_ATTEMPTED',
            discoveredSucceeded ? 'INTERNET_USED' : 'INTERNET_FAILED',
            discoveredExtractionStatus === 'SOURCE_EXTRACTED' ? 'SOURCE_EXTRACTED' : 'SOURCE_REJECTED',
          ];
          const discoveredSample = discoveredRejectedByAuthority
            ? `${!discoveredRelevant
              ? 'Source retrieved but rejected because its visible content does not address the operator question.'
              : wikipediaReferenceIndex
              ? 'Wikipedia reference index retrieved for citation discovery only; its prose is not accepted as factual grounding.'
              : 'Source retrieved but rejected as low-authority discovery or aggregation host.'} ${discoveredExtracted.sample}`.trim()
            : discoveredExtracted.sample;
          const discoveredSampleWithScreenshot = await sampleWithEvidenceScreenshot({
            url: discoveredFetchedUrl,
            sample: discoveredSample,
            extractionStatus: discoveredExtractionStatus,
            tenantId,
            proofId: typeof gatewayProof.proofId === 'string' ? gatewayProof.proofId : undefined,
            budget: screenshotBudget,
          });
          const discoveredRecord = recordInternetSourceRecord({
            tenantId,
            userId,
            url: discoveredFetchedUrl,
            purpose: `${purpose} | ${wikipediaReferenceIndex ? 'Wikipedia citation-discovery bridge' : 'discovered publisher source'} from search source: ${url} | requested source: ${discoveredUrl} | gateway proof: ${gatewayProof.proofId}`,
            networkProofId: typeof gatewayProof.proofId === 'string' ? gatewayProof.proofId : undefined,
            statusCode: discoveredStatusCode,
            contentType: discoveredContentType,
            contentLength: discoveredContentLength,
            extractionStatus: discoveredExtractionStatus,
            extractedTextSample: discoveredSampleWithScreenshot,
            state: discoveredState,
          });
          recordedRecords.push(discoveredRecord);
        } catch (candidateError) {
          const failureState: SolomonInternetAcquisitionState[] = [
            'INTERNET_REQUESTED',
            'INTERNET_APPROVED',
            'INTERNET_FETCH_ATTEMPTED',
            'INTERNET_FAILED',
            'SOURCE_REJECTED',
          ];
          const failure = classifyRetrievalFailure(candidateError);
          recordedRecords.push(recordInternetSourceRecord({
            tenantId,
            userId,
            url: discoveredUrl,
            purpose: `${purpose} | discovered source retrieval failed | discovered from search source: ${url} | requested source: ${discoveredUrl} | gateway proof: ${gatewayProof.proofId}`,
            networkProofId: typeof gatewayProof.proofId === 'string' ? gatewayProof.proofId : undefined,
            statusCode: 0,
            contentType: 'unknown',
            contentLength: 0,
            extractionStatus: 'INTERNET_FAILED',
            extractedTextSample: `${failure.kind}: ${failure.message}`,
            state: failureState,
          }));
        } finally {
          clearTimeout(discoveredTimeout);
        }
      }

      // Pick the MOST query-relevant extracted candidate, not the first that parsed.
      // The old `.find(SOURCE_EXTRACTED)` grounded on whichever citation extracted
      // first — Euclid's Table of Contents for "golden ratio", the GeoHack coordinate
      // page for "capital of France". Score every accepted candidate by how many of the
      // question's terms its own extracted content/title carries, keep only those that
      // still clear the relevance gate, and take the highest (stable order breaks ties,
      // so with no question — score 0 for all — this degrades to the old first-wins).
      const successfulDiscoveredRecord = recordedRecords
        .filter((record) => record.extractionStatus === 'SOURCE_EXTRACTED')
        .map((record) => ({
          record,
          score: discoveryRelevanceScore(discoveryQuestion, `${record.url}\n${record.extractedTextSample ?? ''}`),
        }))
        .filter(({ record }) => discoveryContentIsRelevant(discoveryQuestion, `${record.url}\n${record.extractedTextSample ?? ''}`))
        .sort((a, b) => b.score - a.score)[0]?.record ?? null;
      if (successfulDiscoveredRecord) {
        return {
          ok: true,
          state: successfulDiscoveredRecord.state as SolomonInternetAcquisitionState[],
          sourceRecord: successfulDiscoveredRecord,
          sourceRecords: recordedRecords,
          status: getConnectivityStatus(tenantId),
        };
      }

      // Finding no cleanly-extracting page does NOT mean the internet is down — the searches ran and pages
      // responded (SOURCE_REJECTED). Only revert the operator's online toggle when NOTHING reached the
      // internet at all (every attempt was INTERNET_FAILED); otherwise this one query fails but research
      // stays enabled for the next. (Previously any no-extract discovery globally killed online.)
      const anyReachedInternet = recordedRecords.some((record) => record.extractionStatus !== 'INTERNET_FAILED');
      if (recordedRecords.length > 0 && !anyReachedInternet) {
        writeNetworkUnreachableDisable(userId, 'Internet was unreachable during search discovery.', ctx.expectedWriteId);
      }
      const failure = partialRetrievalFailure('Search discovery did not produce a direct publisher SOURCE_EXTRACTED proof.');
      return {
        ok: false,
        state,
        sourceRecord: null,
        sourceRecords: recordedRecords,
        status: getConnectivityStatus(tenantId),
        error: failure.message,
        retrievalFailure: failure,
      };
    }

    // A search index is discovery metadata, never factual authority. When every
    // candidate is rejected by the question-relevance gate, do not let the JSON
    // index response fall through and become SOURCE_EXTRACTED merely because it
    // was valid, non-empty JSON.
    if (targetSucceeded && isSearchDiscoveryUrl(url)) {
      const rejectedState: SolomonInternetAcquisitionState[] = [
        'INTERNET_REQUESTED', 'INTERNET_APPROVED', 'INTERNET_FETCH_ATTEMPTED',
        'INTERNET_USED', 'SOURCE_REJECTED',
      ];
      const rejectedRecord = recordInternetSourceRecord({
        tenantId,
        userId,
        url: targetFetchedUrl,
        purpose: `${purpose} | search discovery page rejected because no relevant publisher candidate survived | requested source: ${url} | gateway proof: ${gatewayProof.proofId}`,
        networkProofId: typeof gatewayProof.proofId === 'string' ? gatewayProof.proofId : undefined,
        statusCode: targetStatusCode,
        contentType: targetContentType,
        contentLength,
        extractionStatus: 'SOURCE_REJECTED',
        extractedTextSample: 'Search index retrieved, but no result visibly addressed the operator question. The index is not factual evidence.',
        state: rejectedState,
      });
      const failure = partialRetrievalFailure('Search discovery returned no question-relevant publisher source.');
      return {
        ok: false,
        state: rejectedState,
        sourceRecord: null,
        sourceRecords: [rejectedRecord],
        status: getConnectivityStatus(tenantId),
        error: failure.message,
        retrievalFailure: failure,
      };
    }

    const targetSampleWithScreenshot = await sampleWithEvidenceScreenshot({
      url: targetFetchedUrl,
      sample: extracted.sample,
      extractionStatus: recordExtractionStatus,
      tenantId,
      proofId: typeof gatewayProof.proofId === 'string' ? gatewayProof.proofId : undefined,
      budget: screenshotBudget,
    });

    const sourceRecord = recordInternetSourceRecord({
      tenantId,
      userId,
      url: targetFetchedUrl,
      purpose: `${purpose} | requested source: ${url} | gateway proof: ${gatewayProof.proofId}`,
      networkProofId: typeof gatewayProof.proofId === 'string' ? gatewayProof.proofId : undefined,
      statusCode: targetStatusCode,
      contentType: targetContentType,
      contentLength,
      extractionStatus: recordExtractionStatus,
      extractedTextSample: targetSampleWithScreenshot,
      state,
    });

    const ok = targetSucceeded && extracted.extractionStatus === 'SOURCE_EXTRACTED';
    // Only revert the operator's online toggle when the internet is genuinely UNREACHABLE (the fetch itself
    // failed). A page that REACHED but yielded no clean text (SOURCE_REJECTED — a JS-heavy/paywalled site
    // like espn.com) proves the internet WORKS; globally flipping online OFF because one page was unhelpful
    // is what silently killed research for the whole session — every later turn then blocked at ~7s and
    // failed ungrounded. An unhelpful page fails THIS turn only; the operator's online permission stands.
    //
    // Reaching this line means governedFetch RETURNED a response (a genuine transport failure throws to the
    // catch below, which owns the unreachable case). A returned status code — a 4xx/5xx from a reachable
    // publisher, OR a LOCAL governance denial surfaced as a synthetic 403 "host not in allowlist" — is NOT
    // "the fetch itself failed": the network was reached or the request was refused locally before it ever
    // left. Treating that as unreachability flipped the operator's GLOBAL Online Mode OFF, which then
    // blocked every OTHER governed lane in the SAME request (e.g. an approved connector retrieval) via the
    // resulting SAFE_LOCAL posture. A non-success target now fails THIS turn only; genuine unreachability is
    // still caught (and still disables) in the catch handler below.
    const targetGenuinelyUnreachable = targetStatusCode === 0;
    if (targetGenuinelyUnreachable) {
      writeNetworkUnreachableDisable(userId, 'Internet was unreachable for the approved target source.', ctx.expectedWriteId);
    }

    const failure = ok ? undefined : partialRetrievalFailure('Approved target source did not produce SOURCE_EXTRACTED proof.');
    return {
      ok,
      state,
      sourceRecord,
      status: getConnectivityStatus(tenantId),
      ...(failure ? { error: failure.message, retrievalFailure: failure } : {}),
    };
  } catch (error) {
    state.push('INTERNET_FAILED');
    // Same rule as the returned-response path above: a failure fails THIS turn only. An abort by the
    // owning turn, a timeout, a cancellation, or a local governance/SSRF refusal says nothing about
    // whether the internet is reachable — flipping the operator's GLOBAL Online Mode off for those
    // left every later lane (e.g. the CRM outbound channel) failing closed in safe local mode until a
    // manual re-enable. Only a genuine network-down result disables: a local interface-down code
    // disables at once; a code that may be specific to this one target (typo host, closed port, no
    // route to an IPv6-only host) is confirmed by a probe of known-good hosts first.
    const failureScope = classifyNetworkFailureScope(error);
    let networkUnreachable = failureScope === 'local_network_down';
    // The probe stays inside the acquisition's own global budget. With too little left to confirm
    // anything, the failure is inconclusive: it fails THIS turn only and never disables.
    const probeBudgetMs = globalDeadline - Date.now();
    // Probe only when its answer could change anything: an enable validation that started OFF is
    // restored to OFF regardless, and once a newer write has landed a diagnosis would not be persisted.
    const probeCanMatter = !ctx.enableValidation && readState().writeId === ctx.expectedWriteId;
    if (failureScope === 'target_or_network' && probeCanMatter && probeBudgetMs >= MIN_PROBE_BUDGET_MS) {
      const probe = params.connectivityProbe ?? ((budgetMs: number) => probeInternetReachable(params.fetchDeps, 3000, budgetMs));
      // Only a conclusive 'unreachable' disables; 'inconclusive' (local TLS/proxy/policy errors,
      // timeouts, untried endpoints) fails THIS turn only.
      networkUnreachable = (await probe(probeBudgetMs).catch((): ConnectivityProbeOutcome => 'inconclusive')) === 'unreachable';
    }
    if (networkUnreachable) {
      const message = error instanceof Error ? error.message : String(error);
      writeNetworkUnreachableDisable(userId, `Governed acquisition failed closed (network unreachable): ${message}`, ctx.expectedWriteId);
    }
    recordGhostNetworkProofEvent({
      tenantId,
      userId,
      destination: url,
      purpose,
      policyDecision: 'BLOCK',
      ghostStatus: 'GHOST_BLOCKED',
      profileId: process.env.SOLOMON_GHOST_EGRESS_PROFILE || 'local-direct-outbound',
      details: {
        reason: error instanceof Error ? error.message : String(error),
        outboundOnly: true,
      },
    });
    return {
      ok: false,
      state,
      sourceRecord: null,
      status: getConnectivityStatus(tenantId),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** The local network interface is down — proof on its own that the internet is unreachable. */
const LOCAL_NETWORK_DOWN_CODES = new Set(['ENETDOWN']);
/** Unreachable for THIS target — a typo/dead host, closed port, or no route to it (ENETUNREACH is
 *  per-destination: an IPv4-only host has no route to an IPv6-only target) — or the whole network
 *  (DNS down, no uplink). Ambiguous on its own; a connectivity probe decides. */
const TARGET_OR_NETWORK_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'EHOSTDOWN']);

export type NetworkFailureScope = 'none' | 'local_network_down' | 'target_or_network';

/**
 * How much an acquisition error says about network reachability. Walks the `cause` chain because
 * undici wraps the transport error as `TypeError: fetch failed` with the errno on `cause`.
 * - 'none': an abort, timeout or cancellation anywhere in the chain (those end THIS acquisition and are
 *   never evidence of unreachability), a local governance/SSRF refusal, or anything unrecognised.
 * - 'local_network_down': the local network interface is down.
 * - 'target_or_network': DNS/refused/no-route — confirm with probeInternetReachable().
 * Both interruption and reachability are read ONLY from structured `name`/`code` fields set by
 * dns/undici/AbortController, never from message text, which can carry caller-controlled context
 * (e.g. an acquisition `purpose` interpolated into an SSRF refusal) and must not be able to trip —
 * or suppress — a global transition.
 */
export function classifyNetworkFailureScope(error: unknown): NetworkFailureScope {
  const chain: unknown[] = [];
  for (let current: unknown = error; current != null && chain.length < 8 && !chain.includes(current); ) {
    chain.push(current);
    current = typeof current === 'object' ? (current as { cause?: unknown }).cause : undefined;
  }
  const describe = (e: unknown) => {
    const o = (e && typeof e === 'object' ? e : {}) as { name?: unknown; code?: unknown };
    return {
      name: typeof o.name === 'string' ? o.name : '',
      code: typeof o.code === 'string' ? o.code : '',
    };
  };
  const links = chain.map(describe);
  const interrupted = links.some(({ name, code }) =>
    /^(AbortError|TimeoutError)$/.test(name)
    || /^(ABORT_ERR|ECANCELED|ETIMEDOUT|ESOCKETTIMEDOUT|UND_ERR_ABORTED|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT)$/.test(code));
  if (interrupted) return 'none';
  if (links.some(({ code }) => LOCAL_NETWORK_DOWN_CODES.has(code))) return 'local_network_down';
  if (links.some(({ code }) => TARGET_OR_NETWORK_CODES.has(code))) return 'target_or_network';
  return 'none';
}

/** Below this much remaining acquisition budget a probe cannot confirm anything; skip it. */
const MIN_PROBE_BUDGET_MS = 500;

/** Well-known, highly available endpoints. Any HTTP response at all proves the internet is reachable.
 *  Override with SOLOMON_CONNECTIVITY_PROBE_URLS (comma-separated). */
const DEFAULT_CONNECTIVITY_PROBE_URLS = ['https://www.cloudflare.com/cdn-cgi/trace', 'https://www.google.com/generate_204'];

export type ConnectivityProbeOutcome = 'reachable' | 'unreachable' | 'inconclusive';

/**
 * 'reachable' when at least one known-good endpoint answers. 'unreachable' ONLY when every endpoint
 * was tried and every one failed with a structured network-reachability code (DNS / refused / no
 * route / interface down). Anything else — a TLS rejection behind an inspecting proxy, an invalid
 * configured URL, an SSRF/policy refusal, a timeout, or budget running out with endpoints untried —
 * proves nothing about the network and is 'inconclusive'. Runs through governedFetch (SSRF screen,
 * address pinning, audit) and sends nothing but a bare GET — no operator data leaves. Used only to
 * decide whether an ambiguous acquisition failure means the whole network is down.
 */
export async function probeInternetReachable(
  deps: GovernedFetchDeps = {},
  timeoutMs = 3000,
  totalBudgetMs = Number.POSITIVE_INFINITY,
): Promise<ConnectivityProbeOutcome> {
  let conclusiveFailures = 0;
  const configured = String(process.env.SOLOMON_CONNECTIVITY_PROBE_URLS || '').split(',').map((u) => u.trim()).filter(Boolean);
  const overallDeadline = Date.now() + totalBudgetMs;
  const endpoints = configured.length ? configured : DEFAULT_CONNECTIVITY_PROBE_URLS;
  for (let i = 0; i < endpoints.length; i += 1) {
    const probeUrl = endpoints[i];
    // Each endpoint gets timeoutMs, but the whole sequence never outlives totalBudgetMs, and the
    // remaining budget is split across the endpoints not yet tried — one stalled endpoint can never
    // consume the time the others need, so "unreachable" always means every endpoint was tried.
    const endpointMs = Math.min(timeoutMs, Math.floor((overallDeadline - Date.now()) / (endpoints.length - i)));
    if (endpointMs <= 0) return 'inconclusive';
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The abort signal only reaches the transport; governedFetch's resolver takes just a hostname,
    // so a stalled DNS lookup would ignore it. Race the WHOLE fetch (resolution included) against a
    // hard deadline so each endpoint is bounded by timeoutMs even during a DNS outage.
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('connectivity probe deadline exceeded'));
      }, endpointMs);
    });
    const fetching = governedFetch(probeUrl, {
      method: 'GET',
      signal: controller.signal,
      headers: { 'User-Agent': 'Solomon-Connectivity-Probe/1.0' },
    }, 'connectivity probe', deps);
    try {
      const response = await Promise.race([fetching, deadline]);
      await releaseGovernedResponse(response).catch(() => undefined);
      return 'reachable';
    } catch (error) {
      // A late response after the deadline is released, never leaked; a late failure is swallowed.
      fetching.then((late) => releaseGovernedResponse(late).catch(() => undefined), () => undefined);
      if (classifyNetworkFailureScope(error) !== 'none') conclusiveFailures += 1;
      // Try the next endpoint.
    } finally {
      clearTimeout(timer);
    }
  }
  return conclusiveFailures === endpoints.length ? 'unreachable' : 'inconclusive';
}

function isRetryableTransportFailure(error: unknown): boolean {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  if (/abort|aborted/i.test(message)) return false;
  return /fetch failed|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ETIMEDOUT|socket hang up|network/i.test(message);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// SSRF DEFENCE (added 2026-08-04; hardened 2026-08-05 for 0.S3 redirect re-screening + 0.S4d
// socket pinning). assertInternetAllowed governs WHETHER we may reach the internet, not WHERE.
// Every governedFetch call site fetches a public research/gateway URL — including attacker-
// influenced DISCOVERED links — and the fetched pages can themselves 30x-redirect anywhere. So
// governedFetch (unlike a bare fetch) must, on the FIRST url AND on EVERY redirect hop:
//   1. screen the target's SHAPE (scheme/port/no-credentials);
//   2. resolve + classify its address and refuse anything non-public — 127.0.0.1,
//      169.254.169.254 (cloud metadata), any RFC1918/CGNAT/link-local range (Solomon itself
//      or the local network); and
//   3. PIN the socket to the exact validated address, so a rebind between screen and connect
//      cannot swap in a private address (DNS-rebind TOCTOU).
// It must NOT auto-follow redirects: redirect:'manual' + re-run the whole screen on each
// Location. This mirrors the vetted defence in native-web-fetch.ts (screenUrl /
// screenResolvedAddresses + pinnedLookup); the screeners are reused via dynamic import to avoid
// a static module cycle. Ollama/local calls do NOT use this function — they flow through the
// global guarded fetch, which is unaffected.

export interface GovernedFetchResolvedAddress { address: string; family: number }
export type GovernedFetchResolver = (hostname: string) => Promise<GovernedFetchResolvedAddress[]>;
export interface GovernedFetchTransportRequest {
  url: URL;
  init: Record<string, unknown>;
  /** The pre-validated address the socket MUST connect to (DNS-rebind pin). */
  pinnedAddress: string;
  pinnedFamily: number;
  reason: string;
  /** Per-attempt inactivity (TTFB) timeout, set by governedFetch's per-hop edge-failover loop.
   *  Absent (an injected single-address transport) → the default hop timeout. */
  idleTimeoutMs?: number;
  /** Per-attempt hard deadline, set by the failover loop; absent → the default hop timeout. */
  deadlineMs?: number;
}

/** Total per-hop wall-clock budget for the edge-failover loop; the last edge keeps whatever remains. */
const GOVERNED_HOP_TOTAL_MS = 30_000;
/** Response byte ceiling for a governed fetch (research/gateway pages + gateway binaries). */
const GOVERNED_MAX_BYTES = 32 * 1024 * 1024;
/** The minimal Response shape governedFetch needs to route redirects and hand back to callers. */
export interface GovernedFetchLikeResponse {
  status: number;
  headers: { get(name: string): string | null };
  [key: string]: unknown;
}
export type GovernedFetchTransport = (req: GovernedFetchTransportRequest) => Promise<GovernedFetchLikeResponse>;
export interface GovernedFetchDeps {
  /** Injectable for tests; defaults to a pinned dns.lookup over the whole address set. */
  resolver?: GovernedFetchResolver;
  /** Injectable for tests; defaults to a socket-pinned, non-auto-following transport. */
  transport?: GovernedFetchTransport;
  maxRedirects?: number;
}

function governedFetchInputToUrlString(input: unknown): string {
  return typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.href
      : (input && typeof input === 'object' && 'url' in (input as Record<string, unknown>))
        ? String((input as Record<string, unknown>).url)
        : '';
}

const defaultGovernedResolver: GovernedFetchResolver = async (hostname) => {
  const { lookup } = await import('node:dns');
  return new Promise((resolve, reject) => {
    // all:true so a name that resolves to BOTH a public and a private address is judged as a
    // whole — screenResolvedAddresses fails closed on any private one, defeating the split-horizon
    // trick where an attacker offers one good and one bad answer.
    lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
      if (err) reject(err);
      else resolve((addresses as Array<{ address: string; family: number }>).map((a) => ({ address: a.address, family: a.family })));
    });
  });
};

// The real transport. Its security is the two properties native-web-fetch also relies on:
//  - the socket is PINNED to the pre-validated address (pinnedLookup), so it cannot re-resolve to
//    a different (private) address after screening; and
//  - redirects are NOT auto-followed (redirect:'manual'); the caller re-screens each hop.
// It deliberately uses the userland `undici` fetch+Agent pair: Node's *global* fetch is a separate
// internal undici copy that rejects a userland Agent passed as `dispatcher`.
// Part of the transport contract: a transport MAY attach the dispatcher it used (an undici
// Agent, or anything with close()/destroy()) to its response under this symbol; governedFetch
// then manages the dispatcher's lifetime — cancelling and closing an intermediate redirect
// hop immediately, and closing the final one once the caller consumes the body. Leaving the
// Agent open retained a keep-alive socket pool and timer per attempt/hop — a leak that retries
// and redirect chains multiply.
export const GOVERNED_FETCH_DISPATCHER: unique symbol = Symbol('governedFetchDispatcher');

/** Best-effort graceful close, falling back to destroy, of an Agent-like dispatcher. */
async function closeDispatcher(dispatcher: unknown): Promise<void> {
  const d = dispatcher as { close?: () => Promise<void>; destroy?: () => Promise<void> } | undefined;
  if (!d) return;
  try {
    if (typeof d.close === 'function') { await d.close(); return; }
  } catch {
    // fall through to destroy
  }
  try { if (typeof d.destroy === 'function') await d.destroy(); } catch { /* already gone */ }
}

/** Cancel an unconsumed redirect-hop body and close its dispatcher — a hop the caller never reads. */
async function releaseGovernedResponse(response: GovernedFetchLikeResponse): Promise<void> {
  const body = (response as any).body as { cancel?: () => Promise<void> } | undefined;
  try { if (body && typeof body.cancel === 'function') await body.cancel(); } catch { /* already settled */ }
  await closeDispatcher((response as any)[GOVERNED_FETCH_DISPATCHER]);
}

/** Close the FINAL response's dispatcher once the caller consumes the body, without changing
 *  the response contract. Wraps the standard body-reading methods to close on completion. */
function attachDispatcherAutoClose(response: GovernedFetchLikeResponse): GovernedFetchLikeResponse {
  const dispatcher = (response as any)[GOVERNED_FETCH_DISPATCHER];
  if (!dispatcher) return response;
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    void closeDispatcher(dispatcher);
  };
  for (const method of ['text', 'json', 'arrayBuffer', 'blob', 'formData', 'bytes']) {
    const original = (response as any)[method];
    if (typeof original === 'function') {
      (response as any)[method] = function wrapped(...args: unknown[]) {
        return Promise.resolve(original.apply(response, args)).finally(release);
      };
    }
  }
  return response;
}

/** Normalize a fetch `init.headers` (Headers / entry array / plain object) to a lowercased record. */
function toGovernedHeaderRecord(headers: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (typeof (headers as any).forEach === 'function' && !Array.isArray(headers)) {
    (headers as any).forEach((v: string, k: string) => { out[String(k).toLowerCase()] = String(v); });
  } else if (Array.isArray(headers)) {
    for (const [k, v] of headers as Array<[string, string]>) out[String(k).toLowerCase()] = String(v);
  } else if (typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers as Record<string, unknown>)) out[String(k).toLowerCase()] = String(v);
  }
  return out;
}

// Statuses that WHATWG forbids a body on — Response(buf, {status}) throws for these. A 304 can reach
// governedFetch (it has no Location, so the caller reads it); construct it with a null body.
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

// The real transport, now over the SHARED DNS-pinned core (pinned-http.ts) — issue #202. This is
// what routes governedFetch through the same socket/timeout/failover machinery as the other two
// egress lanes (capability-skill-executor, native-web-fetch), instead of a bespoke undici transport.
// Security is unchanged and now shared: the socket connects ONLY to the pre-validated pinnedAddress
// (pinnedRequestAttempt's pinnedLookup — DNS rebinding impossible), TLS identity is checked against
// the real hostname, a fresh single-use agent is used and destroyed per attempt (no dispatcher to
// manage here), redirects are NOT auto-followed (the caller re-screens each hop), a completeness
// guard rejects a body truncated mid-stream, cert errors are non-retryable, and the per-attempt idle
// timeout + deadline come from governedFetch's edge-failover loop. The buffered result is adapted to
// the fetch-like Response governedFetch and its callers expect.
export const defaultGovernedTransport: GovernedFetchTransport = async (req) => {
  const init = req.init ?? {};
  const method = String((init as any).method ?? 'GET').toUpperCase();
  const headers = toGovernedHeaderRecord((init as any).headers);
  const rawBody = (init as any).body;
  const bodyless = method === 'GET' || method === 'HEAD';
  // The pinned core sends a STRING body only. A non-string body (Buffer/FormData/stream) would be
  // silently mis-serialized by String() — fail closed rather than put wrong bytes on the wire.
  if (!bodyless && rawBody != null && typeof rawBody !== 'string') {
    throw new Error(`FAIL_CLOSED: ${req.reason} governed transport supports only string request bodies (got ${typeof rawBody}).`);
  }
  const body = bodyless ? undefined : (typeof rawBody === 'string' ? rawBody : undefined);
  const deadlineMs = req.deadlineMs ?? GOVERNED_HOP_TOTAL_MS;
  const result = await pinnedRequestAttempt({
    url: req.url,
    pinned: { address: req.pinnedAddress, family: req.pinnedFamily },
    method,
    headers,
    body,
    // Honor a caller's AbortSignal, as the old undici path ({...req.init}) did.
    signal: (init as any).signal as AbortSignal | undefined,
    idleTimeoutMs: req.idleTimeoutMs ?? deadlineMs,
    deadlineMs,
    maxBytes: GOVERNED_MAX_BYTES,
  });
  // Never hand back a silently-truncated body as a complete response — the whole point of the shared
  // core's completeness guard. An over-cap governed response fails closed (non-retryable), rather
  // than returning a partial payload carrying the origin's full content-length.
  if (result.truncated) {
    throw new Error(`FAIL_CLOSED: ${req.reason} response exceeded ${GOVERNED_MAX_BYTES} bytes; refused rather than returned as a silent partial.`);
  }
  const responseBody = NULL_BODY_STATUSES.has(result.status) ? null : result.bodyBuffer;
  return new Response(responseBody, { status: result.status, headers: result.headers }) as unknown as GovernedFetchLikeResponse;
};

/** Header names that describe a request body; dropped when a redirect converts POST→GET. */
const BODY_HEADER_NAMES = new Set([
  'content-length', 'content-type', 'content-encoding', 'content-language',
  'content-location', 'content-md5', 'transfer-encoding',
]);

/** Return a copy of `headers` (plain object / Headers / entry array) with body headers removed. */
function stripBodyHeaders(headers: unknown): unknown {
  if (!headers) return headers;
  if (typeof (headers as any).forEach === 'function' && !Array.isArray(headers)) {
    // A Headers instance (or Map-like). Rebuild as a plain object minus body headers.
    const out: Record<string, string> = {};
    (headers as any).forEach((value: string, name: string) => {
      if (!BODY_HEADER_NAMES.has(String(name).toLowerCase())) out[name] = value;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    return (headers as Array<[string, string]>).filter(([name]) => !BODY_HEADER_NAMES.has(String(name).toLowerCase()));
  }
  if (typeof headers === 'object') {
    const out: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(headers as Record<string, unknown>)) {
      if (!BODY_HEADER_NAMES.has(name.toLowerCase())) out[name] = value;
    }
    return out;
  }
  return headers;
}

/**
 * Build the next hop's init from the redirect STATUS, matching normal fetch semantics: a 301/302
 * converts a POST to a bodyless GET, a 303 converts any non-GET/HEAD to a bodyless GET, and only
 * 307/308 preserve the method and body. Replaying the original POST unchanged on every hop (the old
 * behaviour) made a gateway behind a canonical/auth redirect reject the unexpected repeated POST —
 * or, worse, replay a side-effecting POST at the redirect target — where ordinary fetch would follow
 * with GET.
 */
function nextRedirectInit(init: Record<string, unknown>, status: number): Record<string, unknown> {
  const method = String(init.method ?? 'GET').toUpperCase();
  const demoteToGet = ((status === 301 || status === 302) && method === 'POST')
    || (status === 303 && method !== 'GET' && method !== 'HEAD');
  if (!demoteToGet) return init;
  const next: Record<string, unknown> = { ...init, method: 'GET' };
  delete next.body;
  next.headers = stripBodyHeaders(init.headers);
  return next;
}

// Screen one hop's SHAPE and resolved ADDRESS, and return the pinned address the socket must use.
// Throws FAIL_CLOSED on any refusal. Reuses the vetted screeners in native-web-fetch.
async function screenAndPinGovernedFetchTarget(
  urlStr: string,
  reason: string,
  resolver: GovernedFetchResolver,
): Promise<{ url: URL; addresses: PinnedAddress[] }> {
  const { screenUrl, screenResolvedAddresses } = await import('./native-web-fetch.js');
  const shape = screenUrl(urlStr);
  if (!shape.ok) {
    throw new Error(`FAIL_CLOSED: ${reason} SSRF screen rejected the URL shape (${shape.code}): ${shape.reason}`);
  }
  let resolved: GovernedFetchResolvedAddress[];
  try {
    resolved = await resolver(shape.url.hostname);
  } catch (error) {
    // Keep the resolver error as `cause` so a genuine DNS failure (ENOTFOUND/EAI_AGAIN) stays
    // distinguishable from a local refusal for the acquisition's Online-Mode decision.
    throw new Error(`FAIL_CLOSED: ${reason} could not resolve "${shape.url.hostname}" for SSRF screening.`, { cause: error });
  }
  const addrScreen = screenResolvedAddresses(shape.url.hostname, resolved);
  if (!addrScreen.ok) {
    throw new Error(`FAIL_CLOSED: ${reason} SSRF screen rejected the resolved address (${addrScreen.code}): ${addrScreen.reason}`);
  }
  // screenResolvedAddresses fails closed if ANY resolved address is private, so an ok verdict means
  // the WHOLE set is validated-public — safe to fail over across (issue #202), each still pinned.
  return { url: shape.url, addresses: resolved.map((a) => ({ address: a.address, family: a.family })) };
}

export async function governedFetch(input: unknown, init?: unknown, reason = 'governedFetch', deps: GovernedFetchDeps = {}): Promise<any> {
  assertInternetAllowed(input, reason);

  const startUrl = governedFetchInputToUrlString(input);
  // Non-URL input we cannot introspect (e.g. an opaque Request) has nothing to screen or pin;
  // assertInternetAllowed already ran, so fall back to a single guarded fetch as before.
  if (!startUrl) {
    const fetchImpl = (globalThis as any).fetch;
    if (typeof fetchImpl !== 'function') {
      throw new Error('FAIL_CLOSED: fetch is unavailable in this runtime.');
    }
    try {
      return await fetchImpl(input as any, init as any);
    } catch (error) {
      if (!isRetryableTransportFailure(error)) throw error;
      await wait(300);
      return fetchImpl(input as any, init as any);
    }
  }

  const resolver = deps.resolver ?? defaultGovernedResolver;
  const transport = deps.transport ?? defaultGovernedTransport;
  const maxRedirects = Number.isInteger(deps.maxRedirects) ? Math.max(0, deps.maxRedirects as number) : 5;
  const baseInit: Record<string, unknown> = init && typeof init === 'object' ? { ...(init as Record<string, unknown>) } : {};

  let current = startUrl;
  let currentInit = baseInit;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    // Screen shape + resolved address AND pin the socket, on the FIRST URL and on EVERY redirect
    // target. A public page that 302s to 127.0.0.1 / 169.254.169.254 / an RFC1918 host is refused
    // here rather than followed.
    const pinned = await screenAndPinGovernedFetchTarget(current, reason, resolver);

    // Per-hop edge failover (issue #202), mirroring native-web-fetch: try the validated edges in
    // rotated order (issue #201) until one answers. A pre-response stall (retryable) moves to the
    // next edge; a response, a cert failure, a post-header failure, or the last edge stops. The last
    // edge keeps the whole remaining budget so a slow-but-progressing endpoint still completes.
    const edges = orderEdges(pinned.url.hostname, pinned.addresses).slice(0, DEFAULT_MAX_EDGES);
    let response: GovernedFetchLikeResponse | undefined;
    let hopError: unknown;
    const hopStartedAt = Date.now();
    for (let i = 0; i < edges.length; i += 1) {
      const isLast = i === edges.length - 1;
      const remaining = GOVERNED_HOP_TOTAL_MS - (Date.now() - hopStartedAt);
      if (remaining <= 0) { hopError = new Error(`${reason} hop timed out before any edge responded`); break; }
      try {
        response = await transport({
          url: pinned.url,
          init: currentInit,
          pinnedAddress: edges[i]!.address,
          pinnedFamily: edges[i]!.family,
          reason,
          idleTimeoutMs: isLast ? remaining : Math.min(DEFAULT_SHORT_IDLE_MS, remaining),
          deadlineMs: remaining,
        });
        noteEdgeHealthy(pinned.url.hostname, edges[i]!.address);
        hopError = undefined;
        break;
      } catch (error) {
        hopError = error;
        // Only a pre-response stall/transient failure is worth another edge (the shared transport
        // tags those `retryable`). A cert failure, a post-header failure, or the last edge stops.
        if (!(error as { retryable?: boolean } | null)?.retryable || isLast) throw error;
        noteEdgeStall(pinned.url.hostname, edges[i]!.address);
      }
    }
    if (response === undefined) throw hopError ?? new Error(`FAIL_CLOSED: ${reason} produced no response for ${pinned.url.toString()}`);

    const status = Number(response?.status ?? 0);
    if (status >= 300 && status < 400) {
      const location = response.headers?.get?.('location');
      if (!location) return attachDispatcherAutoClose(response); // 3xx w/o Location: caller reads it.
      if (hop >= maxRedirects) {
        await releaseGovernedResponse(response);
        throw new Error(`FAIL_CLOSED: ${reason} exceeded ${maxRedirects} redirects (last hop: ${pinned.url.toString()}); a redirect chain is refused, not followed blindly.`);
      }
      const next = new URL(location, pinned.url);
      // Refuse a silent HTTPS→HTTP downgrade, as native-web-fetch does.
      if (pinned.url.protocol === 'https:' && next.protocol === 'http:') {
        await releaseGovernedResponse(response);
        throw new Error(`FAIL_CLOSED: ${reason} redirect downgraded HTTPS→HTTP (${next.toString()}); refused rather than followed.`);
      }
      // Apply fetch redirect method semantics for the NEXT hop before replaying, and release this
      // hop's response (cancel its body, close its dispatcher) — it is never handed to the caller.
      currentInit = nextRedirectInit(currentInit, status);
      await releaseGovernedResponse(response);
      current = next.toString();
      continue;
    }
    return attachDispatcherAutoClose(response) as any;
  }

  throw new Error(`FAIL_CLOSED: ${reason} exceeded ${maxRedirects} redirects from ${startUrl}.`);
}

export function installInternetGovernanceRuntimeGuards(): void {
  if (installed) return;
  installed = true;

  const globalAny = globalThis as any;

  if (typeof globalAny.fetch === 'function' && !globalAny.fetch.__solomonInternetGoverned) {
    const originalFetch = globalAny.fetch.bind(globalThis);

    const guardedFetch = function(input: unknown, init?: unknown) {
      assertInternetAllowed(input, 'global fetch');
      return originalFetch(input as any, init as any);
    };

    guardedFetch.__solomonInternetGoverned = true;
    globalAny.fetch = guardedFetch;
  }

  auditInternet('INTERNET_GOVERNANCE_GUARDS_INSTALLED', {
    marker: 'SOLOMON_INTERNET_GOVERNANCE_CORE_V1',
    onlineMode: getConnectivityStatus().onlineMode,
  });
}

export const SOLOMON_INTERNET_GOVERNANCE_MARKER = 'SOLOMON_INTERNET_GOVERNANCE_CORE_V1';
