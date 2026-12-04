import type { AdapterExecutionRequest, AdapterExecutionResult } from '../execution-adapter-framework.js';

const CARD_KEY = /^(?:card(?:number|_number)?|pan|cvv|cvc|pin|expiry|expiration|magneticstripe|track(?:1|2))$/i;

export function containsRawCardData(value: unknown, depth = 0): boolean {
  if (depth > 12 || value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.some((item) => containsRawCardData(item, depth + 1));
  if (typeof value !== 'object') return false;
  return Object.entries(value as Record<string, unknown>).some(([key, item]) => CARD_KEY.test(key.replaceAll(/[-\s]/g, ''))
    || containsRawCardData(item, depth + 1));
}

export function boundedInteger(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

export function safeString(value: unknown, max = 200): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

export function adapterResult(
  request: AdapterExecutionRequest<any>,
  status: AdapterExecutionResult['status'],
  truthfulState: string,
  proof?: Record<string, unknown>,
  externalActionTaken = false,
): AdapterExecutionResult<Record<string, unknown>> {
  return {
    id: `commerce_${request.capability.provider.toLowerCase()}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
    tenantId: request.tenantId,
    family: request.capability.family,
    provider: request.capability.provider,
    method: request.capability.method,
    mode: request.mode,
    status,
    externalActionTaken,
    truthfulState,
    proof,
    rollbackAvailable: externalActionTaken,
    createdAt: new Date().toISOString(),
  };
}

export async function fetchJsonWithTimeout(input: {
  url: string;
  init: RequestInit;
  timeoutMs?: number;
}): Promise<{ status: number; ok: boolean; data: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 15_000);
  try {
    const response = await fetch(input.url, { ...input.init, signal: controller.signal, redirect: 'error' });
    const text = await response.text();
    let data: unknown = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = { nonJsonResponse: true, bodyLength: text.length }; }
    }
    return { status: response.status, ok: response.ok, data };
  } finally {
    clearTimeout(timer);
  }
}

export function summarizeProviderData(value: unknown): { count: number; items: Array<Record<string, unknown>> } {
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const candidates = Array.isArray(value)
    ? value
    : Array.isArray(record.result)
      ? record.result
      : Array.isArray(record.data)
        ? record.data
        : record.data && typeof record.data === 'object' && Array.isArray((record.data as Record<string, unknown>).data)
          ? (record.data as Record<string, unknown>).data as unknown[]
          : [];
  const items = candidates.slice(0, 25).map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { valueType: typeof item };
    const source = item as Record<string, unknown>;
    const safe: Record<string, unknown> = {};
    for (const key of ['id', 'pid', 'productSku', 'variantSku', 'title', 'name', 'productNameEn', 'status', 'sales_channel', 'type_name']) {
      const candidate = source[key];
      if (typeof candidate === 'string' || typeof candidate === 'number' || typeof candidate === 'boolean') safe[key] = candidate;
    }
    return safe;
  });
  const total = typeof record.total === 'number'
    ? record.total
    : record.paging && typeof record.paging === 'object' && typeof (record.paging as Record<string, unknown>).total === 'number'
      ? (record.paging as Record<string, unknown>).total as number
      : candidates.length;
  return { count: total, items };
}
