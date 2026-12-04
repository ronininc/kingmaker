import type { SecretAccessRecord, SecretRotationRecord } from '../../../../contracts/types.js';
import { appendMetaSecretAccess } from '../../storage/meta-governance.js';
import {
  getSealedSecret,
  listSealedSecretMetadata,
  revokeSealedSecret,
  storeSealedSecret,
  type SealedSecretRecord,
} from '../../storage/sealed-storage.js';

function requiredSecretField(value: string, field: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(`FAIL_CLOSED: Managed secret requires a non-empty ${field}.`);
  return normalized;
}

function requiredSecretMaterial(value: string, field: string): string {
  if (!value.trim()) throw new Error(`FAIL_CLOSED: Managed secret requires a non-empty ${field}.`);
  return value;
}

function accessRecord(params: {
  secretPath: string;
  accessType: string;
  actorId: string;
  outcome: string;
  summaryPlain: string;
  rotationFrom?: string | null;
  rotationTo?: string | null;
}): SecretAccessRecord {
  return appendMetaSecretAccess({
    secretPath: params.secretPath,
    accessType: params.accessType,
    actorId: params.actorId,
    outcome: params.outcome,
    summaryPlain: params.summaryPlain,
    rotationFrom: params.rotationFrom ?? null,
    rotationTo: params.rotationTo ?? null,
  });
}

function secretPath(scope: string, secretType: string): string {
  return `${scope}/${secretType}`;
}

function metadataContainsSecret(value: unknown, clearText: string): boolean {
  if (typeof value === 'string') return value.includes(clearText);
  if (Array.isArray(value)) return value.some((item) => metadataContainsSecret(item, clearText));
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some((item) => metadataContainsSecret(item, clearText));
  }
  return false;
}

function assertMetadataDoesNotExposeSecret(metadata: Record<string, unknown>, clearText: string): void {
  if (clearText && metadataContainsSecret(metadata, clearText)) {
    throw new Error('FAIL_CLOSED: Managed secret metadata must not contain secret material.');
  }
}

export function storeManagedSecret(params: {
  scope: string;
  secretType: string;
  clearText: string;
  actorId: string;
  metadata?: Record<string, unknown>;
}): { record: SealedSecretRecord; access: SecretAccessRecord } {
  const scope = requiredSecretField(params.scope, 'scope');
  const secretType = requiredSecretField(params.secretType, 'secretType');
  const clearText = requiredSecretMaterial(params.clearText, 'clearText');
  const actorId = requiredSecretField(params.actorId, 'actorId');
  assertMetadataDoesNotExposeSecret(params.metadata ?? {}, clearText);
  const record = storeSealedSecret({
    scope,
    secretType,
    clearText,
    metadata: params.metadata ?? {},
  });
  return {
    record,
    access: accessRecord({
      secretPath: secretPath(scope, secretType),
      accessType: 'WRITE',
      actorId,
      outcome: 'SEALED',
      summaryPlain: 'Managed secret was stored through the governed secrets layer.',
    }),
  };
}

export function readManagedSecret(params: {
  scope: string;
  secretType: string;
  actorId: string;
}): { record: SealedSecretRecord; clearText: string; access: SecretAccessRecord } {
  const scope = requiredSecretField(params.scope, 'scope');
  const secretType = requiredSecretField(params.secretType, 'secretType');
  const actorId = requiredSecretField(params.actorId, 'actorId');
  const secret = getSealedSecret({ scope, secretType });
  if (!secret) {
    throw new Error(`FAIL_CLOSED: Managed secret ${secretPath(scope, secretType)} is missing.`);
  }
  return {
    record: secret.record,
    clearText: secret.clearText,
    access: accessRecord({
      secretPath: secretPath(scope, secretType),
      accessType: 'READ',
      actorId,
      outcome: 'REVEALED_TO_CALLER',
      summaryPlain: 'Managed secret was read through the governed secrets layer.',
    }),
  };
}

export function rotateManagedSecret(params: {
  scope: string;
  secretType: string;
  nextClearText: string;
  actorId: string;
  metadata?: Record<string, unknown>;
}): SecretRotationRecord {
  const scope = requiredSecretField(params.scope, 'scope');
  const secretType = requiredSecretField(params.secretType, 'secretType');
  const nextClearText = requiredSecretMaterial(params.nextClearText, 'nextClearText');
  const actorId = requiredSecretField(params.actorId, 'actorId');
  assertMetadataDoesNotExposeSecret(params.metadata ?? {}, nextClearText);
  const previous = getSealedSecret({ scope, secretType });
  const next = storeSealedSecret({
    scope,
    secretType,
    clearText: nextClearText,
    metadata: params.metadata ?? {},
    createNewVersion: true,
  });
  if (previous?.record?.id && previous.record.id !== next.id) {
    revokeSealedSecret(previous.record.id, 'rotated');
  }
  return {
    previousSecretId: previous?.record?.id ?? null,
    nextSecretId: next.id,
    accessRecord: accessRecord({
      secretPath: secretPath(scope, secretType),
      accessType: 'ROTATE',
      actorId,
      outcome: 'ROTATED',
      summaryPlain: 'Managed secret was rotated through the governed secrets layer.',
      rotationFrom: previous?.record?.id ?? null,
      rotationTo: next.id,
    }),
  };
}

export function listManagedSecretMetadata(scope?: string): SealedSecretRecord[] {
  return listSealedSecretMetadata(scope);
}

export function revokeManagedSecret(params: { scope: string; secretType: string; actorId: string; reason: string }): SecretAccessRecord {
  const scope = requiredSecretField(params.scope, 'scope');
  const secretType = requiredSecretField(params.secretType, 'secretType');
  const actorId = requiredSecretField(params.actorId, 'actorId');
  const reason = requiredSecretField(params.reason, 'reason');
  const secret = getSealedSecret({ scope, secretType });
  if (!secret) throw new Error(`FAIL_CLOSED: Managed secret ${secretPath(scope, secretType)} is missing.`);
  revokeSealedSecret(secret.record.id, reason);
  return accessRecord({ secretPath: secretPath(scope, secretType), accessType: 'REVOKE', actorId, outcome: 'REVOKED', summaryPlain: 'Managed secret was revoked through the governed secrets layer.' });
}
