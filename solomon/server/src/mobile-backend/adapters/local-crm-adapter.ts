import {
  preflightAdapterRequest,
  type AdapterExecutionRequest,
  type AdapterExecutionResult,
  type GovernedExecutionAdapter,
} from '../execution-adapter-framework.js';

const MAX_RECORDS_PER_ACTION = 5_000;

interface LocalCrmPayload extends Record<string, unknown> {
  records?: unknown[];
  filters?: {
    statuses?: string[];
    tagsAll?: string[];
    tagsAny?: string[];
  };
  channel?: 'EMAIL' | 'SMS';
}

interface NormalizedCrmRecord {
  id: string;
  status: string | null;
  tags: string[];
  consent: {
    email: boolean | null;
    sms: boolean | null;
  };
}

type LocalCrmProof = Record<string, unknown>;

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonicalize(item)]));
  }
  return value;
}

function digest(value: unknown): string {
  const input = JSON.stringify(canonicalize(value)) ?? 'undefined';
  // Four independently seeded FNV-1a lanes provide a stable 128-bit operation
  // identity without importing Node built-ins into the Cloudflare worker graph.
  const seeds = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35];
  return seeds.map((seed) => {
    let hash = seed >>> 0;
    for (let index = 0; index < input.length; index += 1) {
      hash ^= input.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
  }).join('');
}

function nonEmptyStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean))];
}

function consentValue(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function normalizeRecord(value: unknown): NormalizedCrmRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id.trim() : '';
  if (!id) return null;
  const consent = record.consent && typeof record.consent === 'object' && !Array.isArray(record.consent)
    ? record.consent as Record<string, unknown>
    : {};
  return {
    id,
    status: typeof record.status === 'string' && record.status.trim() ? record.status.trim().toLowerCase() : null,
    tags: nonEmptyStrings(record.tags).map((tag) => tag.toLowerCase()),
    consent: {
      email: consentValue(consent.email),
      sms: consentValue(consent.sms),
    },
  };
}

function normalizeRecords(payload: LocalCrmPayload): { records: NormalizedCrmRecord[]; error: string | null } {
  if (!Array.isArray(payload.records)) return { records: [], error: 'Local CRM action requires a records array supplied by the tenant-scoped store.' };
  if (payload.records.length > MAX_RECORDS_PER_ACTION) {
    return { records: [], error: `Local CRM action is limited to ${MAX_RECORDS_PER_ACTION} records per bounded execution.` };
  }

  const records = payload.records.map(normalizeRecord);
  if (records.some((record) => record === null)) {
    return { records: [], error: 'Every CRM record requires a non-empty string id.' };
  }
  const normalized = records as NormalizedCrmRecord[];
  if (new Set(normalized.map((record) => record.id)).size !== normalized.length) {
    return { records: [], error: 'CRM record ids must be unique within one governed action.' };
  }
  return { records: normalized, error: null };
}

function result(
  request: AdapterExecutionRequest<LocalCrmPayload>,
  status: AdapterExecutionResult<LocalCrmProof>['status'],
  truthfulState: string,
  proof?: LocalCrmProof,
): AdapterExecutionResult<LocalCrmProof> {
  const payloadDigest = digest(request.payload ?? {});
  const identity = digest({
    tenantId: request.tenantId,
    userId: request.userId,
    capabilityId: request.capability.id,
    mode: request.mode,
    idempotencyKey: request.idempotencyKey?.trim() || null,
    payloadDigest,
  }).slice(0, 32);
  return {
    id: `local_crm_${identity}`,
    tenantId: request.tenantId,
    family: request.capability.family,
    provider: request.capability.provider,
    method: request.capability.method,
    mode: request.mode,
    status,
    externalActionTaken: false,
    truthfulState,
    proof,
    rollbackAvailable: false,
    createdAt: new Date().toISOString(),
  };
}

function validateLocalRequest(request: AdapterExecutionRequest<LocalCrmPayload>): AdapterExecutionResult<LocalCrmProof> | null {
  const blocked = preflightAdapterRequest(request);
  if (blocked) return blocked;

  if (request.capability.method === 'LOG_OUTCOME') {
    return result(request, 'BLOCKED', 'Durable CRM outcome logging is not implemented by this computation-only adapter. No outcome was recorded.');
  }

  const normalized = normalizeRecords(request.payload ?? {});
  if (normalized.error) return result(request, 'FAILED', normalized.error);

  if (request.capability.method === 'FILTER_BY_CONSENT' && !['EMAIL', 'SMS'].includes(String(request.payload?.channel ?? ''))) {
    return result(request, 'FAILED', 'FILTER_BY_CONSENT requires channel EMAIL or SMS.');
  }
  return null;
}

function segment(records: NormalizedCrmRecord[], payload: LocalCrmPayload): LocalCrmProof {
  const statuses = nonEmptyStrings(payload.filters?.statuses).map((status) => status.toLowerCase());
  const tagsAll = nonEmptyStrings(payload.filters?.tagsAll).map((tag) => tag.toLowerCase());
  const tagsAny = nonEmptyStrings(payload.filters?.tagsAny).map((tag) => tag.toLowerCase());
  const selected = records.filter((record) => {
    if (statuses.length && (!record.status || !statuses.includes(record.status))) return false;
    if (tagsAll.length && !tagsAll.every((tag) => record.tags.includes(tag))) return false;
    if (tagsAny.length && !tagsAny.some((tag) => record.tags.includes(tag))) return false;
    return true;
  });
  const selectedRecordIds = selected.map((record) => record.id);
  return {
    inputCount: records.length,
    selectedCount: selected.length,
    rejectedCount: records.length - selected.length,
    selectedRecordIds,
    resultDigest: digest(selectedRecordIds),
    filtersApplied: { statuses, tagsAll, tagsAny },
  };
}

function filterByConsent(records: NormalizedCrmRecord[], payload: LocalCrmPayload): LocalCrmProof {
  const channel = payload.channel as 'EMAIL' | 'SMS';
  const key = channel.toLowerCase() as 'email' | 'sms';
  const selected = records.filter((record) => record.consent[key] === true);
  const unknown = records.filter((record) => record.consent[key] === null);
  const denied = records.filter((record) => record.consent[key] === false);
  const selectedRecordIds = selected.map((record) => record.id);
  return {
    channel,
    inputCount: records.length,
    selectedCount: selected.length,
    deniedCount: denied.length,
    unknownCount: unknown.length,
    selectedRecordIds,
    resultDigest: digest(selectedRecordIds),
    policy: 'EXPLICIT_TRUE_ONLY',
  };
}

function compute(request: AdapterExecutionRequest<LocalCrmPayload>): LocalCrmProof {
  const { records } = normalizeRecords(request.payload ?? {});
  return request.capability.method === 'FILTER_BY_CONSENT'
    ? filterByConsent(records, request.payload ?? {})
    : segment(records, request.payload ?? {});
}

/**
 * Real, side-effect-free everyday CRM primitives. The route feeding this adapter
 * replaces caller records with tenant-scoped store records, and the proof contains
 * identifiers/counts only—not names, addresses, message bodies, or credentials.
 */
export const localCrmAdapter: GovernedExecutionAdapter<LocalCrmPayload, LocalCrmProof> = {
  family: 'CRM',
  provider: 'GENERIC',
  methods: ['SEGMENT_CUSTOMERS', 'FILTER_BY_CONSENT', 'LOG_OUTCOME'],

  validate(request) {
    const blocked = validateLocalRequest({ ...request, mode: 'VALIDATE' });
    if (blocked) return blocked;
    return result(request, 'VALID', 'Tenant-scoped CRM payload is valid for bounded local computation.', {
      inputCount: request.payload?.records?.length ?? 0,
      payloadDigest: digest(request.payload ?? {}),
    });
  },

  stage(request) {
    const blocked = validateLocalRequest({ ...request, mode: 'STAGE' });
    if (blocked) return blocked;
    return result(request, 'STAGED', 'CRM computation staged. No record was changed and no external action was performed.', {
      inputCount: request.payload?.records?.length ?? 0,
      payloadDigest: digest(request.payload ?? {}),
    });
  },

  async execute(request) {
    const blocked = validateLocalRequest({ ...request, mode: 'EXECUTE' });
    if (blocked) return blocked;
    const proof = compute(request);
    return result(request, 'EXECUTED', 'CRM computation completed locally against tenant-scoped input. No CRM record or external system was mutated.', proof);
  },

  async rollback(request) {
    return result({ ...request, mode: 'ROLLBACK' }, 'BLOCKED', 'This adapter performs read-only computation, so there is no mutation to roll back.', {
      externalActionTaken: false,
    });
  },

  async verify(request) {
    const blocked = validateLocalRequest({ ...request, mode: 'VERIFY' });
    if (blocked) return blocked;
    const proof = compute(request);
    return result(request, 'VERIFIED', 'CRM computation was deterministically recomputed from the current tenant-scoped input.', proof);
  },
};
