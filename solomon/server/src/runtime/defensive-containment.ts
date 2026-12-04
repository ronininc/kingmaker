import { createHash, randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { getGovernanceStorage, isGovernanceStorageReady, withGovernedMutation } from '../storage/db.js';
import { appendLedger } from '../storage/ledger.js';

export type ContainmentDimension = 'IP' | 'DEVICE' | 'FINGERPRINT' | 'SESSION';
export type ContainmentScope = 'GLOBAL' | 'TENANT';
export type DefensiveAttackVector = 'PROMPT_INJECTION' | 'DATA_EXFIL' | 'SECRET_LEAK' | 'MALFORMED' | 'BEHAVIORAL';

export interface DefensiveSourceIdentity {
  ip?: string | null;
  deviceId?: string | null;
  userAgent?: string | null;
  sessionToken?: string | null;
}

export interface DefendedIntrusionProof {
  attackId: string;
  shieldId: string;
  tenantId: string;
  stage: string;
  vector: DefensiveAttackVector;
  sandboxed: true;
  blocked: true;
  immune: true;
  /** At least two independent runtime signals are required before an identity is denied. */
  confidenceSignals: Array<'DETERMINISTIC_DETECTOR' | 'STATIC_SHIELD_REPLAY' | 'SANDBOX_REPLAY' | 'IMMUNE_SHIELD' | 'AUTH_ANOMALY' | 'EGRESS_BLOCK'>;
  reasonCodes: string[];
  identity: DefensiveSourceIdentity;
  /** Tenant-local by default. GLOBAL must be an explicit trusted-sensor decision. */
  scope?: ContainmentScope;
  /** A device identifier alone is not proof that Solomon manages the device. */
  managedDeviceEnrollmentProven?: boolean;
}

export interface DefensiveContainmentResult {
  contained: boolean;
  banIds: string[];
  dimensions: ContainmentDimension[];
  scope: ContainmentScope;
  sessionRevocationRequired: boolean;
  connectionAction: 'REJECT_AND_CLOSE' | 'NO_ACTION';
  managedDeviceAction: 'QUARANTINE_ELIGIBLE' | 'NOT_ENROLLED_OR_UNPROVEN';
  outboundRetaliationAllowed: false;
  truthBoundary: string;
}

export const DEFENSIVE_RETREAT_CONTRACT = Object.freeze({
  mode:'DEFENSIVE_CONTAINMENT_PRIMITIVE' as const,
  status:'UPLOAD_INGRESS_SENSOR_WIRED' as const,
  automaticIngressSensorWired:false,
  automaticUploadIngressSensorWired:true,
  automaticRecordingTwinRoutingWired:false,
  durableDenyPrimitiveImplemented:true,
  outboundRetaliationAllowed:false,
  effect:'Upload ingress automatically retreats raw bytes into quarantine and excludes unproven content from catalogs and engines. Broad ingress and recording-twin sensors are not claimed; a suspicious upload signal alone does not prove identity or activate a durable ban.',
});

type BanRow = {
  banId: string;
  tenantId: string;
  scope: ContainmentScope;
  scopeKey: string;
  dimension: ContainmentDimension;
  identityHash: string;
  attackId: string;
  shieldId: string;
  vector: string;
  stage: string;
  status: 'ACTIVE' | 'REVOKED';
  createdAt: string;
  lastMatchedAt: string | null;
  matchCount: number;
};

const MAX_IDENTITY_LENGTH = 2_048;
let schemaReady = false;

function now(): string { return new Date().toISOString(); }
function clean(value: string | null | undefined): string | null {
  const normalized = String(value ?? '').trim().slice(0, MAX_IDENTITY_LENGTH);
  return normalized || null;
}
function identityHash(dimension: ContainmentDimension, value: string): string {
  // Raw network/device/session identifiers are never stored in the containment ledger.
  return createHash('sha256').update(`solomon-defensive-v1\0${dimension}\0${value}`).digest('hex');
}
function isLoopback(value: string): boolean {
  const ip = value.toLowerCase().replace(/^::ffff:/, '');
  return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
}

function scopeKey(scope: ContainmentScope, tenantId: string): string {
  return scope === 'GLOBAL' ? 'GLOBAL' : `TENANT:${tenantId}`;
}

function ensureSchema(): void {
  if (schemaReady) return;
  getGovernanceStorage().write('ensureDefensiveContainmentSchema', (db) => {
    const existingColumns = db.prepare(`PRAGMA table_info(defensive_containment_bans)`).all() as Array<{ name: string }>;
    const migrateLegacy = existingColumns.length > 0 && !existingColumns.some((column) => column.name === 'scopeKey');
    if (migrateLegacy) {
      db.exec(`
        DROP INDEX IF EXISTS idx_defensive_bans_active;
        DROP INDEX IF EXISTS idx_defensive_bans_tenant;
        ALTER TABLE defensive_containment_bans RENAME TO defensive_containment_bans_legacy;
      `);
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS defensive_containment_bans (
        banId TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        scope TEXT NOT NULL,
        scopeKey TEXT NOT NULL,
        dimension TEXT NOT NULL,
        identityHash TEXT NOT NULL,
        attackId TEXT NOT NULL,
        shieldId TEXT NOT NULL,
        vector TEXT NOT NULL,
        stage TEXT NOT NULL,
        reasonCodesJson TEXT NOT NULL,
        evidenceDigest TEXT NOT NULL,
        status TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        lastMatchedAt TEXT,
        matchCount INTEGER NOT NULL DEFAULT 0,
        revokedAt TEXT,
        revokedBy TEXT,
        revokeReason TEXT,
        UNIQUE(scopeKey, dimension, identityHash)
      );
      CREATE INDEX IF NOT EXISTS idx_defensive_bans_active
        ON defensive_containment_bans(status, scopeKey, dimension, identityHash);
      CREATE INDEX IF NOT EXISTS idx_defensive_bans_tenant
        ON defensive_containment_bans(tenantId, createdAt DESC);
      CREATE TABLE IF NOT EXISTS defensive_containment_events (
        eventId TEXT PRIMARY KEY,
        banId TEXT,
        eventType TEXT NOT NULL,
        dimension TEXT,
        identityHash TEXT,
        detailJson TEXT NOT NULL,
        createdAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_defensive_events_time
        ON defensive_containment_events(createdAt DESC);
    `);
    if (migrateLegacy) {
      db.exec(`
        INSERT OR IGNORE INTO defensive_containment_bans
          (banId,tenantId,scope,scopeKey,dimension,identityHash,attackId,shieldId,vector,stage,reasonCodesJson,evidenceDigest,status,createdAt,lastMatchedAt,matchCount,revokedAt,revokedBy,revokeReason)
        SELECT banId,tenantId,'TENANT','TENANT:' || tenantId,dimension,identityHash,attackId,shieldId,vector,stage,reasonCodesJson,evidenceDigest,status,createdAt,lastMatchedAt,matchCount,revokedAt,revokedBy,revokeReason
        FROM defensive_containment_bans_legacy;
        DROP TABLE defensive_containment_bans_legacy;
      `);
    }
  });
  schemaReady = true;
}

function identityDimensions(identity: DefensiveSourceIdentity): Array<{ dimension: ContainmentDimension; value: string }> {
  const ip = clean(identity.ip);
  const device = clean(identity.deviceId);
  const userAgent = clean(identity.userAgent);
  const session = clean(identity.sessionToken);
  const dimensions: Array<{ dimension: ContainmentDimension; value: string }> = [];
  // Banning loopback would lock the local desktop operator out of their own Solomon.
  if (ip && !isLoopback(ip)) dimensions.push({ dimension:'IP', value:ip.replace(/^::ffff:/, '') });
  if (device) dimensions.push({ dimension:'DEVICE', value:device });
  if (device) dimensions.push({ dimension:'FINGERPRINT', value:`${device}\0${userAgent ?? 'unknown-agent'}` });
  if (session) dimensions.push({ dimension:'SESSION', value:session });
  return dimensions;
}

function evidenceDigest(proof: DefendedIntrusionProof): string {
  return createHash('sha256').update(JSON.stringify({
    attackId:proof.attackId,
    shieldId:proof.shieldId,
    tenantId:proof.tenantId,
    stage:proof.stage,
    vector:proof.vector,
    signals:[...new Set(proof.confidenceSignals)].sort(),
    reasons:[...new Set(proof.reasonCodes)].sort(),
    sandboxed:proof.sandboxed,
    blocked:proof.blocked,
    immune:proof.immune,
    scope:proof.scope ?? 'TENANT',
    managedDeviceEnrollmentProven:proof.managedDeviceEnrollmentProven === true,
  })).digest('hex');
}

/**
 * Post-defense response for a confirmed, sandboxed attack. It acts only on
 * Solomon-controlled boundaries: connection rejection, local deny records,
 * session revocation handoff, and enrolled-device quarantine eligibility.
 * It never sends exploit, shutdown, or mutation traffic to an external device.
 */
export function containDefendedIntrusion(proof: DefendedIntrusionProof): DefensiveContainmentResult {
  const signals = [...new Set(proof.confidenceSignals)];
  const scope = proof.scope ?? 'TENANT';
  if (!proof.sandboxed || !proof.blocked || !proof.immune || signals.length < 2) {
    return {
      contained:false, banIds:[], dimensions:[], scope, sessionRevocationRequired:false,
      connectionAction:'NO_ACTION', managedDeviceAction:'NOT_ENROLLED_OR_UNPROVEN', outboundRetaliationAllowed:false,
      truthBoundary:'Containment requires a sandboxed, blocked, immune result with at least two independent confidence signals.',
    };
  }
  if (!isGovernanceStorageReady()) {
    return {
      contained:false, banIds:[], dimensions:[], scope, sessionRevocationRequired:false,
      connectionAction:'NO_ACTION', managedDeviceAction:'NOT_ENROLLED_OR_UNPROVEN', outboundRetaliationAllowed:false,
      truthBoundary:'Governed storage is unavailable; no durable ban is claimed.',
    };
  }
  const dimensions = identityDimensions(proof.identity);
  if (!dimensions.length) {
    return {
      contained:false, banIds:[], dimensions:[], scope, sessionRevocationRequired:false,
      connectionAction:'NO_ACTION', managedDeviceAction:'NOT_ENROLLED_OR_UNPROVEN', outboundRetaliationAllowed:false,
      truthBoundary:'No attributable IP, device, fingerprint, or session identifier was available; the attack evidence remains defensible but no identity ban is claimed.',
    };
  }
  ensureSchema();
  const createdAt = now();
  const digest = evidenceDigest(proof);
  const banScopeKey = scopeKey(scope, proof.tenantId);
  const banIds: string[] = [];
  withGovernedMutation({
    tenantId: proof.tenantId,
    userId: 'defensive-containment',
    mutationType: 'DEFENSIVE_IDENTITIES_CONTAINED',
    entityType: 'defensive_containment_incident',
    entityId: digest,
    operation: 'defensiveContainment.containIntrusion',
    payload: { evidenceDigest: digest, scope, dimensions: dimensions.map((entry) => entry.dimension), confidenceSignalCount: signals.length, rawIdentityIncluded: false },
  }, (db) => {
    for (const identity of dimensions) {
      const hashed = identityHash(identity.dimension, identity.value);
      const existing = db.prepare(`SELECT banId FROM defensive_containment_bans
        WHERE scopeKey=? AND dimension=? AND identityHash=?`).get(
          banScopeKey, identity.dimension, hashed,
        ) as { banId: string } | undefined;
      const banId = existing?.banId ?? randomUUID();
      db.prepare(`INSERT INTO defensive_containment_bans
        (banId,tenantId,scope,scopeKey,dimension,identityHash,attackId,shieldId,vector,stage,reasonCodesJson,evidenceDigest,status,createdAt,lastMatchedAt,matchCount,revokedAt,revokedBy,revokeReason)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'ACTIVE',?,NULL,0,NULL,NULL,NULL)
        ON CONFLICT(scopeKey,dimension,identityHash) DO UPDATE SET
          status='ACTIVE',revokedAt=NULL,revokedBy=NULL,revokeReason=NULL
      `).run(
        banId, proof.tenantId, scope, banScopeKey, identity.dimension, hashed, proof.attackId, proof.shieldId,
        proof.vector, proof.stage, JSON.stringify([...new Set(proof.reasonCodes)].slice(0, 50)), digest, createdAt,
      );
      db.prepare(`INSERT INTO defensive_containment_events
        (eventId,banId,eventType,dimension,identityHash,detailJson,createdAt) VALUES (?,?,?,?,?,?,?)`).run(
        randomUUID(), banId, 'POST_DEFENSE_BAN_ACTIVATED', identity.dimension, hashed,
        JSON.stringify({ attackId:proof.attackId, shieldId:proof.shieldId, vector:proof.vector, stage:proof.stage, scope, attributedTenantId:proof.tenantId, permanentUntilAuditedOverride:true }), createdAt,
      );
      banIds.push(banId);
    }
  });
  try {
    appendLedger({
      tenantId:proof.tenantId,
      userId:'defensive-containment',
      requestPayload:{ event:'defended_intrusion_contained', attackId:proof.attackId, shieldId:proof.shieldId, vector:proof.vector, stage:proof.stage, evidenceDigest:digest },
      responsePayload:{ banIds, scope, dimensions:dimensions.map((entry) => entry.dimension), outboundRetaliationAllowed:false },
      recordType:'ACTION',
    });
  } catch { /* The durable deny records already exist; ledger append is additive. */ }
  return {
    contained:true,
    banIds,
    dimensions:dimensions.map((entry) => entry.dimension),
    scope,
    sessionRevocationRequired:dimensions.some((entry) => entry.dimension === 'SESSION'),
    connectionAction:'REJECT_AND_CLOSE',
    managedDeviceAction:clean(proof.identity.deviceId) && proof.managedDeviceEnrollmentProven === true
      ? 'QUARANTINE_ELIGIBLE'
      : 'NOT_ENROLLED_OR_UNPROVEN',
    outboundRetaliationAllowed:false,
    truthBoundary:scope === 'GLOBAL'
      ? 'A GLOBAL deny record is active for middleware matching. No exploit, shutdown command, or outbound retaliation is sent to an external device.'
      : 'A tenant-scoped deny record is durable for tenant-aware callers. No automatic ingress sensor or recording-twin routing is claimed, and no outbound retaliation is sent.',
  };
}

export function requestDefensiveIdentity(req: Request): DefensiveSourceIdentity {
  const authorization = clean(req.header('authorization'));
  const sessionToken = authorization?.toLowerCase().startsWith('bearer ') ? authorization.slice(7).trim() : null;
  return {
    ip:clean(req.socket.remoteAddress)?.replace(/^::ffff:/, '') ?? null,
    deviceId:clean(req.header('x-solomon-device-id')),
    userAgent:clean(req.header('user-agent')),
    sessionToken,
  };
}

export function activeDefensiveBans(
  identity: DefensiveSourceIdentity,
  options: { tenantId?: string; globalOnly?: boolean } = {},
): BanRow[] {
  if (!isGovernanceStorageReady()) return [];
  ensureSchema();
  const dimensions = identityDimensions(identity);
  if (!dimensions.length) return [];
  const allowedScopeKeys = options.globalOnly === true
    ? ['GLOBAL']
    : ['GLOBAL', ...(options.tenantId ? [scopeKey('TENANT', options.tenantId)] : [])];
  const matches = getGovernanceStorage().read('findActiveDefensiveContainment', (db) => {
    const found: BanRow[] = [];
    for (const item of dimensions) {
      const hashed = identityHash(item.dimension, item.value);
      const placeholders = allowedScopeKeys.map(() => '?').join(',');
      const rows = db.prepare(`SELECT banId,tenantId,scope,scopeKey,dimension,identityHash,attackId,shieldId,vector,stage,status,createdAt,lastMatchedAt,matchCount
        FROM defensive_containment_bans
        WHERE scopeKey IN (${placeholders}) AND dimension=? AND identityHash=? AND status='ACTIVE'`).all(
          ...allowedScopeKeys, item.dimension, hashed,
        ) as BanRow[];
      found.push(...rows);
    }
    return found;
  });
  // The overwhelmingly common no-ban lookup is read-only. Matching is the only
  // request path that mutates counters and appends a rejection event.
  if (!matches.length) return [];
  const matchedAt = now();
  withGovernedMutation({
    tenantId: options.tenantId ?? 'system',
    userId: 'defensive-containment-middleware',
    mutationType: 'DEFENSIVE_CONTAINMENT_MATCH_RECORDED',
    entityType: 'defensive_containment_match',
    entityId: createHash('sha256').update(matches.map((row) => row.banId).sort().join('|')).digest('hex'),
    operation: 'defensiveContainment.recordMatch',
    payload: { matchCount: matches.length, dimensions: [...new Set(matches.map((row) => row.dimension))], rawIdentityIncluded: false },
  }, (db) => {
    for (const row of matches) {
      db.prepare(`UPDATE defensive_containment_bans SET lastMatchedAt=?,matchCount=matchCount+1
        WHERE banId=? AND status='ACTIVE'`).run(matchedAt, row.banId);
      db.prepare(`INSERT INTO defensive_containment_events
        (eventId,banId,eventType,dimension,identityHash,detailJson,createdAt) VALUES (?,?,?,?,?,?,?)`).run(
        randomUUID(), row.banId, 'BANNED_IDENTITY_REJECTED', row.dimension, row.identityHash,
        JSON.stringify({ connectionAction:'REJECT_AND_CLOSE', scope:row.scope }), matchedAt,
      );
    }
  });
  return matches.map((row) => ({
    ...row,
    lastMatchedAt:matchedAt,
    matchCount:Number(row.matchCount ?? 0) + 1,
  }));
}

export function revokeDefensiveBan(input: { banId: string; tenantId: string; operatorId: string; reason: string }): boolean {
  if (!isGovernanceStorageReady()) return false;
  ensureSchema();
  const operatorId = clean(input.operatorId);
  const reason = clean(input.reason);
  if (!operatorId || !reason || reason.length < 12) throw new Error('AUDITED_OVERRIDE_REASON_REQUIRED');
  const revokedAt = now();
  const result = withGovernedMutation({
    tenantId: input.tenantId,
    userId: operatorId,
    mutationType: 'DEFENSIVE_CONTAINMENT_BAN_REVOCATION_EVALUATED',
    entityType: 'defensive_containment_ban',
    entityId: input.banId,
    operation: 'defensiveContainment.revokeBan',
    payload: { reasonDigest: createHash('sha256').update(reason).digest('hex'), rawReasonIncluded: false },
  }, (db) => db.prepare(`UPDATE defensive_containment_bans
      SET status='REVOKED',revokedAt=?,revokedBy=?,revokeReason=?
      WHERE banId=? AND tenantId=? AND status='ACTIVE'`).run(
        revokedAt, operatorId, reason, input.banId, input.tenantId,
      )).result;
  return Number(result.changes ?? 0) === 1;
}

export function listDefensiveBans(tenantId: string, limit = 200): Array<{
  banId: string;
  scope: ContainmentScope;
  dimension: ContainmentDimension;
  attackId: string;
  shieldId: string;
  vector: string;
  stage: string;
  status: 'ACTIVE' | 'REVOKED';
  createdAt: string;
  lastMatchedAt: string | null;
  matchCount: number;
  permanentUntilAuditedOverride: true;
}> {
  if (!isGovernanceStorageReady()) return [];
  ensureSchema();
  return getGovernanceStorage().read('listDefensiveBans', (db) => {
    const rows = db.prepare(`SELECT banId,scope,dimension,attackId,shieldId,vector,stage,status,createdAt,lastMatchedAt,matchCount
      FROM defensive_containment_bans WHERE tenantId=? ORDER BY createdAt DESC LIMIT ?`).all(
        tenantId, Math.max(1, Math.min(1_000, limit)),
      ) as BanRow[];
    return rows.map((row) => ({
      banId:row.banId,
      scope:row.scope,
      dimension:row.dimension,
      attackId:row.attackId,
      shieldId:row.shieldId,
      vector:row.vector,
      stage:row.stage,
      status:row.status,
      createdAt:row.createdAt,
      lastMatchedAt:row.lastMatchedAt,
      matchCount:Number(row.matchCount ?? 0),
      permanentUntilAuditedOverride:true,
    }));
  });
}

const FAIL_CLOSED_CONTAINMENT_PREFIXES = [
  '/api/mission-runtime-events/terminal',
  '/api/connector-orchestration',
  '/api/connectors',
  '/api/upload',
  '/api/automation-workflows',
  '/api/payment-shadow',
  '/api/processor-sandbox',
  '/api/capability-skills',
  '/api/media-direction',
  '/api/merchant-workflows',
  '/api/mission-action-ledger',
  '/api/connector-permission-grants',
  '/api/distribution',
  '/api/native-control/host',
  '/api/godot/host',
  '/api/execution',
  // WP3: governed Mac control drives the real desktop — fail closed while the deny store is down.
  '/api/device/mac-control',
  '/api/control-mac',
];

function containmentRequiredForRequest(req: Request): boolean {
  return FAIL_CLOSED_CONTAINMENT_PREFIXES.some((prefix) => req.path.startsWith(prefix));
}

function sendContainmentUnavailable(res: Response): void {
  res.setHeader('Connection', 'close');
  res.status(503).json({
    ok:false,
    error:'DEFENSIVE_CONTAINMENT_UNAVAILABLE',
    message:'A protected action cannot proceed while the defensive deny store is unavailable.',
    retryable:true,
    outboundRetaliation:false,
  });
}

export function defensiveContainmentMiddleware(req: Request, res: Response, next: NextFunction): void {
  const failClosed = containmentRequiredForRequest(req);
  try {
    if (!isGovernanceStorageReady()) {
      if (failClosed) { sendContainmentUnavailable(res); return; }
      next();
      return;
    }
    // Pre-auth middleware cannot trust a caller-supplied tenant. It enforces only
    // bans that a trusted sensor explicitly scoped GLOBAL.
    const matches = activeDefensiveBans(requestDefensiveIdentity(req), { globalOnly:true });
    if (!matches.length) { next(); return; }
    res.setHeader('Connection', 'close');
    res.status(403).json({
      ok:false,
      error:'DEFENSIVE_CONTAINMENT_ACTIVE',
      message:'This source is denied after a confirmed, sandboxed intrusion. Access remains blocked pending audited operator review.',
      banReferences:matches.map((match) => match.banId),
      permanentUntilAuditedOverride:true,
      outboundRetaliation:false,
    });
  } catch {
    if (failClosed) { sendContainmentUnavailable(res); return; }
    // Read-only/non-protected routes remain available during a containment-store outage.
    next();
  }
}
