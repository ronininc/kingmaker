import { createHash, randomUUID } from 'node:crypto';
import { getGovernanceStorage, withGovernedMutation } from '../storage/db.js';

export const PAYMENT_ACCOUNT_DATA_STANDARD = 'PCI_DSS_4_0_1' as const;

export type PaymentAccountDataViolation =
  | 'PRIMARY_ACCOUNT_NUMBER'
  | 'SENSITIVE_AUTHENTICATION_DATA'
  | 'PAYMENT_TRACK_DATA'
  | 'PIN_DATA'
  | 'RAW_ACCOUNT_DATA_FIELD'
  | 'RAW_FINANCIAL_ACCOUNT'
  | 'PERSONAL_IDENTIFIER'
  | 'BOUNDARY_SCAN_LIMIT'
  | 'BOUNDARY_UNSUPPORTED_VALUE';

export interface PaymentAccountDataInspection {
  allowed: boolean;
  decision: 'TOKEN_ONLY' | 'CARD_DATA_BLOCKED' | 'BOUNDARY_SCAN_BLOCKED';
  standardVersion: typeof PAYMENT_ACCOUNT_DATA_STANDARD;
  violationClasses: PaymentAccountDataViolation[];
  pathShapes: string[];
  scannedNodes: number;
  scanComplete: boolean;
  shapeDigest: string;
  rawValuesIncluded: false;
  rawValueDigestStored: false;
}

interface InspectionLimits {
  maxDepth: number;
  maxNodes: number;
  maxStringBytes: number;
  maxTotalStringBytes: number;
}

const DEFAULT_LIMITS: InspectionLimits = Object.freeze({
  maxDepth: 32,
  maxNodes: 10_000,
  maxStringBytes: 128 * 1024,
  maxTotalStringBytes: 512 * 1024,
});

const SAD_KEYS = new Set([
  'cvv', 'cvv2', 'cvc', 'cvc2', 'cid', 'cav2', 'cvn', 'securitycode', 'cardsecuritycode',
  'cardverificationvalue', 'cardverificationcode', 'cardverificationnumber',
]);
const TRACK_KEYS = new Set(['track', 'track1', 'track2', 'trackdata', 'magneticstripe', 'magneticstripedata']);
const PIN_KEYS = new Set(['pin', 'pinblock', 'encryptedpinblock', 'personalidentificationnumber']);
const ACCOUNT_KEYS = new Set([
  'pan', 'primaryaccountnumber', 'cardnumber', 'creditcardnumber', 'debitcardnumber',
  'cardaccountnumber', 'fullpan', 'encryptedpan', 'hashedpan', 'paymentcardnumber',
]);
const FINANCIAL_ACCOUNT_KEYS = new Set([
  'accountnumber', 'bankaccountnumber', 'achaccountnumber', 'checkingaccountnumber',
  'routingnumber', 'iban', 'internationalbankaccountnumber',
]);

function normalizedKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function keyKind(value: string): 'sad' | 'track' | 'pin' | 'account' | 'financial' | 'field' {
  const normalized = normalizedKey(value);
  if (SAD_KEYS.has(normalized)) return 'sad';
  if (TRACK_KEYS.has(normalized)) return 'track';
  if (PIN_KEYS.has(normalized)) return 'pin';
  if (ACCOUNT_KEYS.has(normalized)) return 'account';
  if (FINANCIAL_ACCOUNT_KEYS.has(normalized)) return 'financial';
  return 'field';
}

function isMeaningful(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value as object).length > 0;
  return true;
}

function luhnValid(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19 || /^0+$/.test(digits)) return false;
  let sum = 0;
  let alternate = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = digits.charCodeAt(index) - 48;
    if (alternate) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    alternate = !alternate;
  }
  return sum % 10 === 0;
}

function containsPan(value: string): boolean {
  const pattern = /(^|[^\d])((?:\d[ -]?){12,18}\d)(?!\d)/g;
  for (const match of value.matchAll(pattern)) {
    const digits = match[2]!.replace(/[ -]/g, '');
    if (luhnValid(digits)) return true;
  }
  return false;
}

function looksClearlyMaskedOrTruncated(value: unknown): boolean {
  const text = String(value ?? '').trim();
  if (!text) return true;
  const digits = text.replace(/\D/g, '');
  if (containsPan(text)) return false;
  if (/[*xX\u2022]/.test(text) && /^[*xX\u2022\s-]*\d{1,12}$/.test(text)) return true;
  return digits.length > 0 && digits.length <= 4;
}

function stringViolations(value: string): PaymentAccountDataViolation[] {
  const violations: PaymentAccountDataViolation[] = [];
  if (containsPan(value)) violations.push('PRIMARY_ACCOUNT_NUMBER');
  if (/%B\d{13,19}\^|;\d{13,19}=/i.test(value)) violations.push('PAYMENT_TRACK_DATA');
  if (/\b(?:cvv2?|cvc2?|cid|cav2|card\s+security\s+code|card\s+verification\s+(?:value|code|number))\s*(?:is|[:=#-])?\s*\d{3,4}\b/i.test(value)) {
    violations.push('SENSITIVE_AUTHENTICATION_DATA');
  }
  if (/\b(?:pin|pin\s*block)\s*(?:is|[:=#-])?\s*\d{4,12}\b/i.test(value)) violations.push('PIN_DATA');
  if (/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/i.test(value)) violations.push('RAW_FINANCIAL_ACCOUNT');
  if (/\b\d{3}-\d{2}-\d{4}\b/.test(value)) violations.push('PERSONAL_IDENTIFIER');
  return violations;
}

function primitiveType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/**
 * Inspect an unknown value without serializing it. The resulting digest covers only
 * topology, primitive types, and sensitive-field classes; it never incorporates keys
 * or leaf values, so a rejected PAN cannot be retained indirectly as a payload digest.
 */
export function inspectPaymentAccountData(
  value: unknown,
  limitOverrides: Partial<InspectionLimits> = {},
): PaymentAccountDataInspection {
  const limits = { ...DEFAULT_LIMITS, ...limitOverrides };
  const violations = new Set<PaymentAccountDataViolation>();
  const pathShapes = new Set<string>();
  const shape = createHash('sha256');
  const seen = new WeakSet<object>();
  let scannedNodes = 0;
  let totalStringBytes = 0;
  let scanComplete = true;

  const add = (violation: PaymentAccountDataViolation, path: string): void => {
    violations.add(violation);
    pathShapes.add(path);
  };
  const stack: Array<{ value: unknown; depth: number; path: string; fieldKind: ReturnType<typeof keyKind> | null }> = [
    { value, depth: 0, path: '$', fieldKind: null },
  ];

  while (stack.length) {
    const current = stack.pop()!;
    scannedNodes += 1;
    shape.update(`node:${primitiveType(current.value)};field:${current.fieldKind ?? 'root'};`);
    if (scannedNodes > limits.maxNodes || current.depth > limits.maxDepth) {
      scanComplete = false;
      add('BOUNDARY_SCAN_LIMIT', current.path);
      break;
    }

    if (current.fieldKind === 'sad' && isMeaningful(current.value)) add('SENSITIVE_AUTHENTICATION_DATA', current.path);
    if (current.fieldKind === 'track' && isMeaningful(current.value)) add('PAYMENT_TRACK_DATA', current.path);
    if (current.fieldKind === 'pin' && isMeaningful(current.value)) add('PIN_DATA', current.path);
    if (current.fieldKind === 'financial' && isMeaningful(current.value) && !looksClearlyMaskedOrTruncated(current.value)) {
      add('RAW_FINANCIAL_ACCOUNT', current.path);
    }
    if (current.fieldKind === 'account' && isMeaningful(current.value) && !looksClearlyMaskedOrTruncated(current.value)) {
      add('RAW_ACCOUNT_DATA_FIELD', current.path);
    }

    if (typeof current.value === 'string') {
      const bytes = Buffer.byteLength(current.value, 'utf8');
      totalStringBytes += bytes;
      if (bytes > limits.maxStringBytes || totalStringBytes > limits.maxTotalStringBytes) {
        scanComplete = false;
        add('BOUNDARY_SCAN_LIMIT', current.path);
        continue;
      }
      for (const violation of stringViolations(current.value)) add(violation, current.path);
      continue;
    }
    if (typeof current.value === 'number') {
      if (!Number.isFinite(current.value) || (Number.isInteger(current.value) && !Number.isSafeInteger(current.value))) {
        scanComplete = false;
        add('BOUNDARY_UNSUPPORTED_VALUE', current.path);
      } else if (Number.isSafeInteger(current.value) && containsPan(String(current.value))) {
        add('PRIMARY_ACCOUNT_NUMBER', current.path);
      }
      continue;
    }
    if (current.value === null || ['undefined', 'boolean', 'bigint'].includes(typeof current.value)) continue;
    if (typeof current.value === 'symbol' || typeof current.value === 'function') {
      scanComplete = false;
      add('BOUNDARY_UNSUPPORTED_VALUE', current.path);
      continue;
    }
    if (typeof current.value !== 'object') continue;

    if (seen.has(current.value)) {
      scanComplete = false;
      add('BOUNDARY_UNSUPPORTED_VALUE', current.path);
      continue;
    }
    seen.add(current.value);
    if (Array.isArray(current.value)) {
      shape.update('array;');
      for (let index = current.value.length - 1; index >= 0; index -= 1) {
        stack.push({ value: current.value[index], depth: current.depth + 1, path: `${current.path}[]`, fieldKind: current.fieldKind });
      }
      continue;
    }

    const prototype = Object.getPrototypeOf(current.value);
    if (prototype !== Object.prototype && prototype !== null) {
      scanComplete = false;
      add('BOUNDARY_UNSUPPORTED_VALUE', current.path);
      continue;
    }
    const descriptors = Object.getOwnPropertyDescriptors(current.value);
    const entries = Object.entries(descriptors);
    shape.update(`object:${entries.length};`);
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const [key, descriptor] = entries[index]!;
      const kind = keyKind(key);
      shape.update(`key:${kind};`);
      for (const violation of stringViolations(key)) add(violation, `${current.path}.*`);
      if (!('value' in descriptor)) {
        scanComplete = false;
        add('BOUNDARY_UNSUPPORTED_VALUE', `${current.path}.*`);
        continue;
      }
      stack.push({ value: descriptor.value, depth: current.depth + 1, path: `${current.path}.*`, fieldKind: kind });
    }
  }

  const violationClasses = [...violations].sort();
  const boundaryFailure = violationClasses.includes('BOUNDARY_SCAN_LIMIT') || violationClasses.includes('BOUNDARY_UNSUPPORTED_VALUE');
  return {
    allowed: violationClasses.length === 0,
    decision: violationClasses.length === 0 ? 'TOKEN_ONLY' : boundaryFailure ? 'BOUNDARY_SCAN_BLOCKED' : 'CARD_DATA_BLOCKED',
    standardVersion: PAYMENT_ACCOUNT_DATA_STANDARD,
    violationClasses,
    pathShapes: [...pathShapes].sort().slice(0, 32),
    scannedNodes,
    scanComplete,
    shapeDigest: shape.digest('hex'),
    rawValuesIncluded: false,
    rawValueDigestStored: false,
  };
}

function recordBlockedInspection(params: {
  tenantId: string;
  surface: string;
  actorId: string;
  inspection: PaymentAccountDataInspection;
}): void {
  const id = `pdbe_${randomUUID()}`;
  const createdAt = new Date().toISOString();
  const surface = /^[a-z0-9][a-z0-9-]{0,79}$/.test(params.surface) ? params.surface : 'unspecified-payment-surface';
  const actorId = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/.test(params.actorId) ? params.actorId : 'payment-data-boundary';
  withGovernedMutation({
    tenantId: params.tenantId,
    userId: actorId,
    mutationType: 'PAYMENT_ACCOUNT_DATA_BLOCKED',
    entityType: 'payment_data_boundary_event',
    entityId: id,
    operation: 'paymentDataBoundary.block',
    payload: {
      surface,
      decision: params.inspection.decision,
      violationClasses: params.inspection.violationClasses,
      pathShapes: params.inspection.pathShapes,
      scannedNodes: params.inspection.scannedNodes,
      scanComplete: params.inspection.scanComplete,
      shapeDigest: params.inspection.shapeDigest,
      standardVersion: params.inspection.standardVersion,
      rawValuesIncluded: false,
      rawValueDigestStored: false,
    },
  }, (db) => {
    db.prepare(`INSERT INTO payment_data_boundary_events
      (id, tenantId, surface, decision, violationClassesJson, pathShapesJson, scannedNodes,
       scanComplete, shapeDigest, standardVersion, rawValuesIncluded, rawValueDigestStored, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`)
      .run(id, params.tenantId, surface, params.inspection.decision,
        JSON.stringify(params.inspection.violationClasses), JSON.stringify(params.inspection.pathShapes),
        params.inspection.scannedNodes, params.inspection.scanComplete ? 1 : 0,
        params.inspection.shapeDigest, params.inspection.standardVersion, createdAt);
  });
}

export class PaymentAccountDataBoundaryError extends Error {
  readonly code = 'PAYMENT_ACCOUNT_DATA_BLOCKED';

  constructor(readonly inspection: PaymentAccountDataInspection) {
    super(`PAYMENT_ACCOUNT_DATA_BLOCKED:${inspection.violationClasses.join(',')}`);
    this.name = 'PaymentAccountDataBoundaryError';
  }
}

export function assertTokenOnlyPaymentPayload(params: {
  tenantId: string;
  surface: string;
  payload: unknown;
  actorId?: string;
}): PaymentAccountDataInspection {
  const inspection = inspectPaymentAccountData(params.payload);
  if (inspection.allowed) return inspection;
  recordBlockedInspection({
    tenantId: params.tenantId,
    surface: params.surface,
    actorId: params.actorId?.trim() || 'payment-data-boundary',
    inspection,
  });
  throw new PaymentAccountDataBoundaryError(inspection);
}

export function sanitizePaymentErrorForStorage(params: {
  tenantId: string;
  surface: string;
  error: unknown;
  actorId?: string;
}): string {
  const message = params.error instanceof Error ? params.error.message : String(params.error ?? 'PAYMENT_INBOX_HANDLER_FAILED');
  const inspection = inspectPaymentAccountData(message);
  if (inspection.allowed) return message.replace(/[\r\n\t]+/g, ' ').slice(0, 1_000);
  recordBlockedInspection({
    tenantId: params.tenantId,
    surface: params.surface,
    actorId: params.actorId?.trim() || 'payment-data-boundary',
    inspection,
  });
  return 'PAYMENT_ACCOUNT_DATA_REDACTED_FROM_ERROR';
}

export function paymentAccountDataBoundaryStatus(tenantId: string): Record<string, unknown> {
  return getGovernanceStorage().read('paymentAccountDataBoundaryStatus', (db) => {
    const rows = db.prepare(`SELECT decision, violationClassesJson, scanComplete, createdAt
      FROM payment_data_boundary_events WHERE tenantId = ? ORDER BY createdAt DESC`).all(tenantId) as Array<{
        decision: string; violationClassesJson: string; scanComplete: number; createdAt: string;
      }>;
    const violationCounts: Record<string, number> = {};
    for (const row of rows) {
      for (const violation of JSON.parse(row.violationClassesJson) as string[]) {
        violationCounts[violation] = (violationCounts[violation] ?? 0) + 1;
      }
    }
    return {
      tenantId,
      standardVersion: PAYMENT_ACCOUNT_DATA_STANDARD,
      policy: 'TOKEN_ONLY',
      technicalBoundaryEnabled: true,
      blockedAttemptCount: rows.length,
      incompleteScanBlockCount: rows.filter((row) => row.scanComplete !== 1).length,
      violationCounts,
      latestBlockedAt: rows[0]?.createdAt ?? null,
      rawValuesIncludedInReceipts: false,
      rawValueDigestsStored: false,
      externalPciValidationComplete: false,
      qsaAssessmentComplete: false,
      productionFinancialLoadReady: false,
    };
  });
}
