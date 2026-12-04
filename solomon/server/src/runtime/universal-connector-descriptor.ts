import { join } from 'node:path';
import { getSqliteDir } from '../utils/runtime-paths.js';
import { logger } from '../utils/logging.js';
import { openIsolatedGovernanceStorage, type IsolatedGovernanceStorage } from '../storage/db.js';
import type { ServiceCapability } from './service-connections.js';

// ── UNIVERSAL-ADAPTER DESCRIPTOR SUBSTRATE ──────────────────────────────────────
// The "if no official connector exists, Solomon HAS/BUILDS one" substrate. This is a
// pure DESCRIPTOR layer: it captures WHERE the operator signs in, the heuristic field
// hints a governed login lane will use to type the login, and the capabilities the
// resulting adapter is allowed to expose. It NEVER drives a browser, never opens a
// session, never touches a credential. The live browser-login runtime (task #17) is a
// separate lane that CONSUMES these hints; here we only produce + register the shape.
//
// Directionality: user -> Solomon -> world. The descriptor is generated from operator
// input (a service name + a login URL), stored in an isolated registry, and later read
// by the governed connector lane. Nothing here is authoritative over governance.

/** Heuristic selectors + URL signals a governed browser-login lane consumes. Stub-safe:
 *  these are best-effort DOM hints, never a guarantee — the live lane fails closed if a
 *  hint does not match. No secret, no live session, is represented here. */
export interface ConnectorFieldHints {
  usernameSelectors: string[];
  passwordSelectors: string[];
  submitSelectors: string[];
  /** Regex source (string) that matches a URL indicating the login/auth wall. */
  loginUrlPattern: string;
  /** Regex source (string) that matches a URL indicating an authenticated surface. */
  authenticatedUrlPattern: string;
}

/** The universal adapter descriptor. A service + where to log in + how to find the
 *  login fields + what the adapter may do. This is the portable substrate a generated
 *  connector is built from when no official adapter is registered. */
export interface GenericConnectorDescriptor {
  service: string;
  displayName: string;
  loginUrl: string;
  host: string;
  fieldHints: ConnectorFieldHints;
  capabilities: ServiceCapability[];
  /** How this descriptor came to exist. GENERATED = Solomon built it heuristically. */
  origin: 'GENERATED' | 'OPERATOR_PROVIDED';
  createdAt: string;
  updatedAt: string;
}

// A login-portal adapter reads and can draft/create/update through the admin UI. Delete
// and bulkModify are deliberately NOT default-granted — they are high-risk and must be
// designed in explicitly, never auto-conjured from a bare login.
const DEFAULT_CAPABILITIES: ServiceCapability[] = ['read', 'search', 'draft', 'create', 'update'];
const VALID_CAPABILITIES: ReadonlySet<ServiceCapability> = new Set<ServiceCapability>([
  'read', 'search', 'summarize', 'draft', 'create', 'update', 'delete', 'bulkModify',
]);

function nowIso(): string { return new Date().toISOString(); }
function normService(s: string): string { return String(s ?? '').trim().toLowerCase(); }

function titleCase(service: string): string {
  const cleaned = service.replace(/[_-]+/g, ' ').trim();
  if (!cleaned) return service;
  return cleaned.replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Best-effort URL normalization: accepts a full URL or a bare host, always returns a
 *  parsed {href, host} or a fail-closed throw on something that cannot be a login URL. */
function normalizeLoginUrl(loginUrl: string, service: string): { href: string; host: string } {
  const raw = String(loginUrl ?? '').trim();
  const candidate = raw && !/^https?:\/\//i.test(raw) && /\./.test(raw) ? `https://${raw}` : raw;
  if (candidate) {
    try {
      const url = new URL(candidate);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        return { href: url.href, host: url.hostname.toLowerCase() };
      }
    } catch { /* fall through to derived default */ }
  }
  // No usable URL: derive a conservative default from the service name so the descriptor
  // is still well-formed. The live lane will refuse to act on an unverifiable host.
  const derivedHost = `${service.replace(/[^a-z0-9.-]/g, '')}.example`;
  return { href: `https://${derivedHost}/login`, host: derivedHost };
}

function sanitizeCapabilities(input?: ServiceCapability[]): ServiceCapability[] {
  if (!input || input.length === 0) return [...DEFAULT_CAPABILITIES];
  const seen = new Set<ServiceCapability>();
  for (const cap of input) if (VALID_CAPABILITIES.has(cap)) seen.add(cap);
  return seen.size > 0 ? [...seen] : [...DEFAULT_CAPABILITIES];
}

function escapeForRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function defaultFieldHints(host: string): ConnectorFieldHints {
  return {
    usernameSelectors: [
      'input[type="email"]',
      'input[name="email"]',
      'input[name="username"]',
      'input[name="login"]',
      'input[id="username"]',
      'input[autocomplete="username"]',
    ],
    passwordSelectors: [
      'input[type="password"]',
      'input[name="password"]',
      'input[autocomplete="current-password"]',
    ],
    submitSelectors: [
      'button[type="submit"]',
      'input[type="submit"]',
      'button:has-text("Sign in")',
      'button:has-text("Log in")',
      'button:has-text("Continue")',
    ],
    loginUrlPattern: '(login|signin|sign-in|sign_in|auth|sso|passport|account/login)',
    authenticatedUrlPattern: host ? escapeForRegex(host) : '.+',
  };
}

/**
 * Heuristically generate a universal adapter descriptor for a service the operator has
 * (or is about to) add. Pure/stub: no browser, no network, no credential. This is the
 * shape a governed login-portal connector is built from when no official adapter exists.
 */
export function generateConnectorDescriptor(
  service: string,
  loginUrl: string,
  options?: { capabilities?: ServiceCapability[]; displayName?: string; origin?: GenericConnectorDescriptor['origin'] },
): GenericConnectorDescriptor {
  const normalized = normService(service);
  if (!normalized) throw new Error('FAIL_CLOSED: connector descriptor requires a service.');
  const { href, host } = normalizeLoginUrl(loginUrl, normalized);
  const now = nowIso();
  return {
    service: normalized,
    displayName: String(options?.displayName ?? '').trim() || titleCase(normalized),
    loginUrl: href,
    host,
    fieldHints: defaultFieldHints(host),
    capabilities: sanitizeCapabilities(options?.capabilities),
    origin: options?.origin ?? 'GENERATED',
    createdAt: now,
    updatedAt: now,
  };
}

// ── Registry (isolated SQLite table + lazy in-memory cache) ─────────────────────

interface DescriptorRow {
  service: string;
  displayName: string;
  loginUrl: string;
  host: string;
  fieldHintsJson: string;
  capabilitiesJson: string;
  origin: string;
  createdAt: string;
  updatedAt: string;
}

let _storage: IsolatedGovernanceStorage | null = null;
function descriptorDbPath(): string { return join(getSqliteDir(), 'connector-descriptors.db'); }

function getStorage(): IsolatedGovernanceStorage {
  if (_storage) return _storage;
  const storage = openIsolatedGovernanceStorage(descriptorDbPath());
  storage.mutate({
    tenantId: 'system',
    userId: 'universal-connector-descriptor-bootstrap',
    mutationType: 'CONNECTOR_DESCRIPTOR_SCHEMA_INITIALIZED',
    entityType: 'connector_descriptor_store',
    entityId: 'connector_descriptors',
    operation: 'connectorDescriptor.ensureSchema',
    payload: { schemaVersion: 1 },
  }, (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS connector_descriptors (
        service TEXT PRIMARY KEY,
        displayName TEXT NOT NULL DEFAULT '',
        loginUrl TEXT NOT NULL DEFAULT '',
        host TEXT NOT NULL DEFAULT '',
        fieldHintsJson TEXT NOT NULL DEFAULT '{}',
        capabilitiesJson TEXT NOT NULL DEFAULT '[]',
        origin TEXT NOT NULL DEFAULT 'GENERATED',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
    `);
  });
  _storage = storage;
  return storage;
}

function rowToDescriptor(row: DescriptorRow): GenericConnectorDescriptor {
  return {
    service: row.service,
    displayName: row.displayName,
    loginUrl: row.loginUrl,
    host: row.host,
    fieldHints: JSON.parse(row.fieldHintsJson || '{}') as ConnectorFieldHints,
    capabilities: JSON.parse(row.capabilitiesJson || '[]') as ServiceCapability[],
    origin: (row.origin === 'OPERATOR_PROVIDED' ? 'OPERATOR_PROVIDED' : 'GENERATED'),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Upsert a descriptor into the registry (keyed by service). Returns the stored form. */
export function registerConnectorDescriptor(descriptor: GenericConnectorDescriptor): GenericConnectorDescriptor {
  const service = normService(descriptor.service);
  if (!service) throw new Error('FAIL_CLOSED: connector descriptor requires a service.');
  const storage = getStorage();
  const stored = storage.mutate({
    tenantId: 'system',
    userId: 'universal-connector-descriptor',
    mutationType: 'CONNECTOR_DESCRIPTOR_REGISTERED',
    entityType: 'connector_descriptor',
    entityId: service,
    operation: 'connectorDescriptor.register',
    payload: { service, origin: descriptor.origin, host: descriptor.host },
  }, (db) => {
    const existing = db.prepare('SELECT createdAt FROM connector_descriptors WHERE service = ?').get(service) as { createdAt: string } | undefined;
    const createdAt = existing?.createdAt ?? descriptor.createdAt ?? nowIso();
    const updatedAt = nowIso();
    db.prepare(`
      INSERT INTO connector_descriptors (service, displayName, loginUrl, host, fieldHintsJson, capabilitiesJson, origin, createdAt, updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(service) DO UPDATE SET
        displayName = excluded.displayName,
        loginUrl = excluded.loginUrl,
        host = excluded.host,
        fieldHintsJson = excluded.fieldHintsJson,
        capabilitiesJson = excluded.capabilitiesJson,
        origin = excluded.origin,
        updatedAt = excluded.updatedAt
    `).run(
      service,
      descriptor.displayName,
      descriptor.loginUrl,
      descriptor.host,
      JSON.stringify(descriptor.fieldHints ?? {}),
      JSON.stringify(descriptor.capabilities ?? []),
      descriptor.origin,
      createdAt,
      updatedAt,
    );
    return rowToDescriptor(db.prepare('SELECT * FROM connector_descriptors WHERE service = ?').get(service) as unknown as DescriptorRow);
  }).result;
  logger.audit('universal-connector-descriptor', 'Descriptor registered', { service, origin: descriptor.origin, host: descriptor.host });
  return stored;
}

/** Generate (if absent) AND register a descriptor for a service. Idempotent: an existing
 *  descriptor is returned untouched so operator/official descriptors are never clobbered
 *  by a generated one. This is the auto-build entrypoint. */
export function ensureConnectorDescriptor(
  service: string,
  loginUrl: string,
  options?: { capabilities?: ServiceCapability[]; displayName?: string },
): { descriptor: GenericConnectorDescriptor; generated: boolean } {
  const existing = getConnectorDescriptor(service);
  if (existing) return { descriptor: existing, generated: false };
  const descriptor = registerConnectorDescriptor(generateConnectorDescriptor(service, loginUrl, options));
  return { descriptor, generated: true };
}

export function getConnectorDescriptor(service: string): GenericConnectorDescriptor | null {
  const storage = getStorage();
  return storage.read('connectorDescriptor.get', (db) => {
    const row = db.prepare('SELECT * FROM connector_descriptors WHERE service = ?').get(normService(service)) as unknown as DescriptorRow | undefined;
    return row ? rowToDescriptor(row) : null;
  });
}

export function hasConnectorDescriptor(service: string): boolean {
  const storage = getStorage();
  return storage.read('connectorDescriptor.has', (db) => {
    const row = db.prepare('SELECT 1 AS n FROM connector_descriptors WHERE service = ?').get(normService(service)) as { n: number } | undefined;
    return Boolean(row);
  });
}

export function listConnectorDescriptors(): GenericConnectorDescriptor[] {
  const storage = getStorage();
  return storage.read('connectorDescriptor.list', (db) => {
    const rows = db.prepare('SELECT * FROM connector_descriptors ORDER BY updatedAt DESC').all() as unknown as DescriptorRow[];
    return rows.map(rowToDescriptor);
  });
}

export function removeConnectorDescriptor(service: string): boolean {
  const storage = getStorage();
  return storage.mutate({
    tenantId: 'system',
    userId: 'universal-connector-descriptor',
    mutationType: 'CONNECTOR_DESCRIPTOR_REMOVED',
    entityType: 'connector_descriptor',
    entityId: normService(service),
    operation: 'connectorDescriptor.remove',
    payload: { service: normService(service) },
  }, (db) => {
    const r = db.prepare('DELETE FROM connector_descriptors WHERE service = ?').run(normService(service));
    return r.changes > 0;
  }).result;
}

/** Test-only: drop the cached handle so a fresh process/handle can reopen the file. */
export function __closeConnectorDescriptorDbForTests(): void { try { _storage?.close(); } catch { /* ignore */ } _storage = null; }
