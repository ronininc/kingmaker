import crypto from 'node:crypto';
import type { DecisionRequest } from '../../../../contracts/types.js';
import type { ProviderConnectorConfig } from '../contracts.js';
import { logger } from '../../utils/logging.js';

const DEFAULT_TIMEOUT_MS = 15_000;

export interface PerplexityEnvelope {
  envelopeVersion: 1;
  route: 'governed_retrieval';
  tenantId: string;
  userId: string;
  framework: string;
  query: string;
  declaredValue: number | null;
  retrievalIntent: 'market_intelligence' | 'regulatory_context' | 'vendor_context' | 'general_context';
  searchDomainHint: string | null;
  queryHash: string;
}

export interface PerplexitySourceRecord {
  title: string;
  url: string;
  domain: string;
  weight: number;
}

export interface PerplexityRetrievalPayload {
  summary: string;
  confidence: number;
  keyDrivers: string[];
  uncertaintyStatement: string;
  contradictions: string[];
  sources: PerplexitySourceRecord[];
}

export interface PerplexityResponseShape {
  id?: string;
  model?: string;
  citations?: string[];
  search_results?: Array<Record<string, unknown>>;
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, Number(value.toFixed(4))));
}

function retrievalIntentForRequest(request: DecisionRequest): PerplexityEnvelope['retrievalIntent'] {
  const query = request.query.toLowerCase();
  if (/\b(vendor|supplier|pricing|quote|renewal)\b/.test(query)) return 'vendor_context';
  if (/\b(compliance|regulat|policy|legal|statute)\b/.test(query)) return 'regulatory_context';
  if (/\b(market|economy|rates|inflation|forecast|outlook|likelihood|chance|crash)\b/.test(query)) {
    return 'market_intelligence';
  }
  return 'general_context';
}

export function buildPerplexityEnvelope(
  connector: ProviderConnectorConfig,
  request: DecisionRequest,
  framework: string,
): PerplexityEnvelope {
  const searchDomainHint = typeof connector.config.searchDomain === 'string' && connector.config.searchDomain.trim()
    ? connector.config.searchDomain.trim()
    : null;
  const baseMaterial = JSON.stringify({
    tenantId: request.tenantId,
    userId: request.userId,
    query: request.query,
    framework,
    declaredValue: request.declaredValue ?? null,
    searchDomainHint,
  });
  return {
    envelopeVersion: 1,
    route: 'governed_retrieval',
    tenantId: request.tenantId,
    userId: request.userId,
    framework,
    query: request.query,
    declaredValue: request.declaredValue ?? null,
    retrievalIntent: retrievalIntentForRequest(request),
    searchDomainHint,
    queryHash: crypto.createHash('sha256').update(baseMaterial).digest('hex'),
  };
}

function resolveTimeoutMs(connector: ProviderConnectorConfig): number {
  if (Number.isFinite(connector.timeoutMs) && connector.timeoutMs > 0) {
    return connector.timeoutMs;
  }
  return DEFAULT_TIMEOUT_MS;
}

function resolveBaseUrl(connector: ProviderConnectorConfig): string {
  const baseUrl = connector.baseUrl?.trim() || connector.endpoint?.trim() || 'https://api.perplexity.ai';
  try {
    const url = new URL(baseUrl);
    return `${url.protocol}//${url.host}`;
  } catch {
    throw new Error('FAIL_CLOSED: Perplexity base URL is invalid');
  }
}

export async function postPerplexityEnvelope(
  connector: ProviderConnectorConfig,
  body: Record<string, unknown>,
): Promise<{ json: PerplexityResponseShape; latencyMs: number }> {
  const apiKey = connector.auth.apiKey?.trim();
  if (!apiKey) {
    throw new Error('FAIL_CLOSED: Perplexity connector is missing an API key');
  }
  if (!apiKey.startsWith('pplx-')) {
    throw new Error('FAIL_CLOSED: Perplexity API key format is invalid');
  }

  const timeoutMs = resolveTimeoutMs(connector);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();
  const started = Date.now();

  try {
    const response = await fetch(`${resolveBaseUrl(connector)}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const json = await response.json() as PerplexityResponseShape & { error?: { message?: string } };
    if (!response.ok) {
      throw new Error(json.error?.message || `Perplexity request failed with status ${response.status}`);
    }

    return { json, latencyMs: Date.now() - started };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      logger.warn('provider-perplexity', 'Request timed out', {
        connectorId: connector.id,
        timeoutMs,
      });
      throw new Error(`FAIL_CLOSED: Perplexity timed out after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function normalizePerplexityJson(
  raw: string,
  citations: string[] = [],
  maxCitations = 5,
): PerplexityRetrievalPayload {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(`FAIL_CLOSED: Perplexity returned invalid JSON: ${cleaned.slice(0, 200)}`);
  }

  const confidence = clamp01(typeof parsed.confidence === 'number' ? parsed.confidence : 0.5);
  const sourcesRaw = Array.isArray(parsed.sources) ? parsed.sources : [];
  const sources = sourcesRaw
    .map((item, index) => {
      if (!item || typeof item !== 'object') return null;
      const entry = item as Record<string, unknown>;
      const url = typeof entry.url === 'string' ? entry.url : citations[index] ?? '';
      if (!url) return null;
      let domain = '';
      try {
        domain = new URL(url).hostname.toLowerCase();
      } catch {
        domain = 'unknown';
      }
      return {
        title: typeof entry.title === 'string' ? entry.title : `Source ${index + 1}`,
        url,
        domain,
        weight: clamp01(typeof entry.weight === 'number' ? entry.weight : 0.5),
      };
    })
    .filter((item): item is PerplexitySourceRecord => item !== null)
    .slice(0, Math.max(1, maxCitations));

  const summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
  const keyDrivers = Array.isArray(parsed.keyDrivers)
    ? parsed.keyDrivers.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  const uncertaintyStatement = typeof parsed.uncertaintyStatement === 'string'
    ? parsed.uncertaintyStatement.trim()
    : '';

  if (summary.length === 0) {
    throw new Error('FAIL_CLOSED: Perplexity retrieval payload is missing a summary.');
  }
  if (keyDrivers.length === 0) {
    throw new Error('FAIL_CLOSED: Perplexity retrieval payload is missing key drivers.');
  }
  if (uncertaintyStatement.length === 0) {
    throw new Error('FAIL_CLOSED: Perplexity retrieval payload is missing an uncertainty statement.');
  }
  if (sources.length === 0) {
    throw new Error('FAIL_CLOSED: Perplexity retrieval payload is missing verified sources.');
  }

  return {
    summary,
    confidence,
    keyDrivers,
    uncertaintyStatement,
    contradictions: Array.isArray(parsed.contradictions)
      ? parsed.contradictions.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : [],
    sources,
  };
}

