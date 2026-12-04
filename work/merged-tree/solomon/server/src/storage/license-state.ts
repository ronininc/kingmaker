import type { DatabaseSync } from 'node:sqlite';
import type { LicenseActivationTier } from '../../../contracts/types.js';
import { chainedHash, GENESIS_HASH, verifyHash } from '../utils/hashing.js';
import { generateId } from '../utils/ids.js';
import { logger } from '../utils/logging.js';
import { afterGovernedCommit, getGovernanceStorage } from './db.js';
import { noteRuntimeStatusChanged } from '../runtime/status-changes.js';

const LICENSE_ROW_ID = 'runtime';

interface LicenseRow {
  id: string;
  deploymentId: string;
  activationToken: string | null;
  licenseId: string | null;
  licensee: string | null;
  tier: LicenseActivationTier | null;
  issuedBy: string | null;
  issuedAt: string | null;
  expiresAt: string | null;
  activatedAt: string | null;
  boundFingerprint: string | null;
  lastUpdatedAt: string;
}

interface LicenseEventRow {
  id: string;
  eventType: string;
  deploymentId: string;
  licenseId: string | null;
  stateHash: string;
  previousHash: string;
  payloadJson: string;
  timestamp: string;
}

export interface StoredLicenseActivation {
  deploymentId: string;
  activationToken: string | null;
  licenseId: string | null;
  licensee: string | null;
  tier: LicenseActivationTier | null;
  issuedBy: string | null;
  issuedAt: string | null;
  expiresAt: string | null;
  activatedAt: string | null;
  boundFingerprint: string | null;
}

function now(): string {
  return new Date().toISOString();
}

function ensureLicenseRow(db = getGovernanceStorage().db()): void {
  db.prepare(`
    INSERT OR IGNORE INTO license_state (
      id,
      deploymentId,
      activationToken,
      licenseId,
      licensee,
      tier,
      issuedBy,
      issuedAt,
      expiresAt,
      activatedAt,
      boundFingerprint,
      lastUpdatedAt
    )
    VALUES (?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?)
  `).run(LICENSE_ROW_ID, generateId('dep'), now());
}

function ensureLicenseStateInitialized(): void {
  getGovernanceStorage().write('ensureLicenseRow', (db) => {
    ensureLicenseRow(db);
  });
}

function readRow(db = getGovernanceStorage().db()): LicenseRow {
  const row = db.prepare('SELECT * FROM license_state WHERE id = ?').get(LICENSE_ROW_ID) as LicenseRow | undefined;
  if (!row) {
    throw new Error('FAIL_CLOSED: License state row is missing.');
  }
  return row;
}

function mapRow(row: LicenseRow): StoredLicenseActivation {
  return {
    deploymentId: row.deploymentId,
    activationToken: row.activationToken,
    licenseId: row.licenseId,
    licensee: row.licensee,
    tier: row.tier,
    issuedBy: row.issuedBy,
    issuedAt: row.issuedAt,
    expiresAt: row.expiresAt,
    activatedAt: row.activatedAt,
    boundFingerprint: row.boundFingerprint,
  };
}

function latestLicenseHash(db: DatabaseSync): string {
  const row = db.prepare(`
    SELECT stateHash FROM license_events
    ORDER BY timestamp DESC, id DESC
    LIMIT 1
  `).get() as { stateHash: string } | undefined;
  return row?.stateHash ?? GENESIS_HASH;
}

function appendLicenseEvent(db: DatabaseSync, eventType: string, row: LicenseRow): void {
  const timestamp = now();
  const payload = {
    deploymentId: row.deploymentId,
    activationTokenPresent: Boolean(row.activationToken),
    licenseId: row.licenseId,
    licensee: row.licensee,
    tier: row.tier,
    issuedBy: row.issuedBy,
    issuedAt: row.issuedAt,
    expiresAt: row.expiresAt,
    activatedAt: row.activatedAt,
    boundFingerprint: row.boundFingerprint,
    lastUpdatedAt: row.lastUpdatedAt,
  };
  const previousHash = latestLicenseHash(db);
  const stateHash = chainedHash(previousHash, payload);

  db.prepare(`
    INSERT INTO license_events
      (id, eventType, deploymentId, licenseId, stateHash, previousHash, payloadJson, timestamp)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    generateId('lic_evt'),
    eventType,
    row.deploymentId,
    row.licenseId,
    stateHash,
    previousHash,
    JSON.stringify(payload),
    timestamp,
  );
}

export function getStoredLicenseActivation(): StoredLicenseActivation {
  ensureLicenseStateInitialized();
  return getGovernanceStorage().read('getStoredLicenseActivation', (db) => mapRow(readRow(db)));
}

export function saveLicenseActivation(params: {
  activationToken: string;
  licenseId: string;
  licensee: string;
  tier: LicenseActivationTier;
  issuedBy: string | null;
  issuedAt: string;
  expiresAt: string | null;
  boundFingerprint: string;
}): StoredLicenseActivation {
  return getGovernanceStorage().transaction('saveLicenseActivation', (db) => {
    ensureLicenseRow(db);
    const existing = readRow(db);
    const activatedAt = existing.activatedAt ?? now();
    const updatedAt = now();

    db.prepare(`
      UPDATE license_state
      SET activationToken = ?,
          licenseId = ?,
          licensee = ?,
          tier = ?,
          issuedBy = ?,
          issuedAt = ?,
          expiresAt = ?,
          activatedAt = ?,
          boundFingerprint = ?,
          lastUpdatedAt = ?
      WHERE id = ?
    `).run(
      params.activationToken,
      params.licenseId,
      params.licensee,
      params.tier,
      params.issuedBy,
      params.issuedAt,
      params.expiresAt,
      activatedAt,
      params.boundFingerprint,
      updatedAt,
      LICENSE_ROW_ID,
    );

    const row = readRow(db);
    appendLicenseEvent(db, 'ACTIVATED', row);
    afterGovernedCommit(() => noteRuntimeStatusChanged());
    logger.audit('license', 'Local activation token stored', {
      licenseId: params.licenseId,
      tier: params.tier,
      boundFingerprint: `${params.boundFingerprint.slice(0, 12)}...`,
    });

    return mapRow(row);
  });
}

export function clearLicenseActivation(): StoredLicenseActivation {
  return getGovernanceStorage().transaction('clearLicenseActivation', (db) => {
    ensureLicenseRow(db);
    const existing = readRow(db);
    db.prepare(`
      UPDATE license_state
      SET activationToken = NULL,
          licenseId = NULL,
          licensee = NULL,
          tier = NULL,
          issuedBy = NULL,
          issuedAt = NULL,
          expiresAt = NULL,
          activatedAt = NULL,
          boundFingerprint = NULL,
          lastUpdatedAt = ?
      WHERE id = ?
    `).run(now(), LICENSE_ROW_ID);

    const row = readRow(db);
    appendLicenseEvent(db, 'CLEARED', row);
    afterGovernedCommit(() => noteRuntimeStatusChanged());
    logger.audit('license', 'Local activation token cleared', {
      previousLicenseId: existing.licenseId,
    });

    return mapRow(row);
  });
}

export function verifyLicenseEventChain(): { valid: boolean; brokenAt: string[] } {
  return getGovernanceStorage().read('verifyLicenseEventChain', (db) => {
  const rows = db.prepare(`
      SELECT * FROM license_events
      ORDER BY timestamp ASC, id ASC
    `).all() as unknown as LicenseEventRow[];

    const brokenAt: string[] = [];
    for (const row of rows) {
      const payload = JSON.parse(row.payloadJson) as Record<string, unknown>;
      if (!verifyHash(row.previousHash, payload, row.stateHash)) {
        brokenAt.push(row.id);
      }
    }

    return { valid: brokenAt.length === 0, brokenAt };
  });
}
