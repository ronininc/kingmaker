import type { DecisionRequest, ProviderReasoningResult, Verdict } from '../../../../contracts/types.js';
import { formatEnrichedContext, hasMeaningfulContext } from '../../enrichment/context-formatter.js';
import { isLocalhostUrl } from '../../runtime/network-policy.js';
import { logger } from '../../utils/logging.js';
import { inferDomain } from '../../utils/validation.js';
import type {
  ConnectorCapability,
  ProviderAdapter,
  ProviderCapabilities,
  ProviderModule,
  ProviderRunContext,
  ProviderUsageMetadata,
} from '../contracts.js';
import { buildProviderFailure, normalizeProviderError } from '../contracts.js';

const REASONING_SCHEMA = `{
  "framework": "string - the identified domain/framework",
  "confidence": number_0_to_1,
  "confidenceDrivers": ["array of specific factors that determine confidence level"],
  "verdict": "APPROVED | CONDITIONS | ESCALATED | BLOCKED",
  "providerDisplayName": "Localhost LLM",
  "executiveSummary": "2-4 sentence operator-grade summary referencing specific case details",
  "nextSteps": ["tactical, specific action strings - not bureaucratic filler"],
  "keyRisks": ["specific downside factors for this case"],
  "changeMindFactors": ["exact facts or thresholds that would change the verdict"],
  "reasoningTrace": [
    {"step": "string", "reasoning": "case-specific analytical reasoning", "confidence": number_0_to_1}
  ]
}`;

const descriptor = {
  type: 'localhost-llm',
  connectorType: 'internal_service',
  label: 'Localhost LLM',
  description: 'Bounded localhost-only LLM bridge. Uses an OpenAI-compatible local endpoint and never calls the public internet.',
  defaultModel: 'local-model',
  supportsModel: true,
  supportsEndpoint: false,
  supportsBaseUrl: true,
  defaultAuthType: 'none',
  allowedAuthTypes: ['none', 'bearer_token', 'custom_header'],
  capabilities: {
    declared: ['text_generation', 'structured_json'],
    textGeneration: true,
    structuredJson: true,
    toolCalling: false,
    imageInput: false,
    streaming: false,
    contextWindow: 64_000,
  },
  defaultCapabilities: ['text_generation', 'structured_json'],
  supportedCapabilities: ['text_generation', 'structured_json'],
  authFields: [],
  authFieldMap: {
    none: [],
    bearer_token: [
      {
        key: 'token',
        label: 'Bearer Token',
        secret: true,
        required: true,
        placeholder: 'token',
        description: 'Optional bearer token for the local LLM endpoint.',
      },
    ],
    custom_header: [
      {
        key: 'headerName',
        label: 'Header Name',
        secret: false,
        required: true,
        placeholder: 'x-api-key',
        description: 'Optional custom header name for the local LLM endpoint.',
      },
      {
        key: 'headerValue',
        label: 'Header Value',
        secret: true,
        required: true,
        placeholder: 'secret',
        description: 'Optional custom header value for the local LLM endpoint.',
      },
    ],
  },
  configFields: [],
  routeFields: [],
  metadataFields: [],
  healthCheckDescription: 'GET /models on a localhost-only OpenAI-compatible API.',
} as const;

interface LocalhostChatCompletionPayload {
  error?: { message?: string };
  choices?: Array<{ message?: { content?: string } }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

function assertCapabilities(capabilities: ProviderCapabilities, context: ProviderRunContext): void {
  if (context.requireStructuredJson && !capabilities.structuredJson) {
    throw new Error('FAIL_CLOSED: Localhost LLM connector does not support structured JSON mode');
  }
  if (context.requireToolCalling) {
    throw new Error('FAIL_CLOSED: Localhost LLM connector is bounded and does not support tool calling');
  }
  if (context.allowImageInput) {
    throw new Error('FAIL_CLOSED: Localhost LLM connector does not support image input');
  }
  if (context.allowStreaming) {
    throw new Error('FAIL_CLOSED: Localhost LLM connector does not support streaming');
  }
}

function joinUrl(baseUrl: string, path: string): string {
  return new URL(path, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString();
}

function buildHeaders(connector: Parameters<ProviderModule['createAdapter']>[0]): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (connector.authType === 'bearer_token' && connector.auth.token) {
    headers.Authorization = `Bearer ${connector.auth.token}`;
  }
  if (connector.authType === 'custom_header' && connector.auth.headerName && connector.auth.headerValue) {
    headers[connector.auth.headerName] = connector.auth.headerValue;
  }
  return headers;
}

function buildPrompt(request: DecisionRequest, framework: string, contextBlock: string): string {
  const valueNote = request.declaredValue
    ? `\nDeclared Value: $${request.declaredValue.toLocaleString()}`
    : '';
  const inputs = request.structuredInputs
    ? `\nStructured Inputs: ${JSON.stringify(request.structuredInputs, null, 2)}`
    : '';
  const mode = request.governanceMode ?? 'standard';
  const contextSection = contextBlock ? `\n\n${contextBlock}\n` : '';
  const responseLanguage = request.preferredLanguage ?? request.language ?? 'en';

  return `GOVERNANCE DECISION REQUEST
Framework: ${framework}
Governance Mode: ${mode}${valueNote}
Response Language: ${responseLanguage}
Query: ${request.query}${inputs}${contextSection}
Return structured JSON matching this schema exactly:
${REASONING_SCHEMA}

Critical requirements:
- This connector is bounded. Do not use tools, web search, or hidden assumptions.
- Use only Response Language for human-readable JSON string values. Keep schema keys, enum values, identifiers, URLs, and source titles unchanged.
- If the uploaded or enriched context is insufficient, say so plainly in the summary and reasoning trace.
- Return ONLY the JSON object.`;
}

function parseProviderResponse(raw: string, model: string, providerLabel: string, fallbackFramework: string): ProviderReasoningResult {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(`FAIL_CLOSED: Localhost LLM returned invalid JSON: ${raw.slice(0, 200)}`);
  }

  const verdicts = ['APPROVED', 'CONDITIONS', 'ESCALATED', 'BLOCKED'];
  if (!verdicts.includes(parsed.verdict as string)) {
    throw new Error(`FAIL_CLOSED: Localhost LLM returned invalid verdict: ${parsed.verdict}`);
  }
  if (typeof parsed.confidence !== 'number' || parsed.confidence < 0 || parsed.confidence > 1) {
    throw new Error(`FAIL_CLOSED: Localhost LLM returned invalid confidence: ${parsed.confidence}`);
  }
  if (!Array.isArray(parsed.reasoningTrace) || parsed.reasoningTrace.length < 1) {
    throw new Error('FAIL_CLOSED: Localhost LLM returned empty reasoningTrace');
  }
  if (!Array.isArray(parsed.nextSteps)) {
    throw new Error('FAIL_CLOSED: Localhost LLM returned no nextSteps');
  }

  return {
    framework: (parsed.framework as string) || fallbackFramework,
    confidence: parsed.confidence as number,
    confidenceDrivers: Array.isArray(parsed.confidenceDrivers)
      ? parsed.confidenceDrivers as string[]
      : [`Confidence assessed by ${providerLabel}`],
    verdict: parsed.verdict as Verdict,
    providerDisplayName: providerLabel,
    executiveSummary: typeof parsed.executiveSummary === 'string' ? parsed.executiveSummary : '',
    nextSteps: parsed.nextSteps as string[],
    keyRisks: Array.isArray(parsed.keyRisks) ? parsed.keyRisks as string[] : [],
    changeMindFactors: Array.isArray(parsed.changeMindFactors) ? parsed.changeMindFactors as string[] : [],
    reasoningTrace: parsed.reasoningTrace as any[],
    rawModel: model,
  };
}

class LocalhostLlmAdapter implements ProviderAdapter {
  constructor(
    public connector: Parameters<ProviderModule['createAdapter']>[0],
    public descriptor: ProviderModule['descriptor'],
  ) {}

  supportsCapability(capability: ConnectorCapability): boolean {
    return this.connector.capabilities.includes(capability);
  }

  async isAvailable() {
    if (!this.connector.baseUrl) {
      return {
        connectorId: this.connector.id,
        adapterType: this.connector.type,
        connectorType: this.connector.connectorType,
        connectorLabel: this.connector.label,
        providerId: this.connector.id,
        providerType: this.connector.type,
        providerLabel: this.connector.label,
        state: 'DEGRADED' as const,
        checkedAt: new Date().toISOString(),
        message: 'Localhost LLM base URL is not configured',
      };
    }
    if (!isLocalhostUrl(this.connector.baseUrl)) {
      return {
        connectorId: this.connector.id,
        adapterType: this.connector.type,
        connectorType: this.connector.connectorType,
        connectorLabel: this.connector.label,
        providerId: this.connector.id,
        providerType: this.connector.type,
        providerLabel: this.connector.label,
        state: 'FAILED' as const,
        checkedAt: new Date().toISOString(),
        message: 'Localhost LLM base URL must point to localhost only',
      };
    }

    const start = Date.now();
    try {
      const response = await fetch(joinUrl(this.connector.baseUrl, 'models'), {
        method: 'GET',
        headers: buildHeaders(this.connector),
      });
      return {
        connectorId: this.connector.id,
        adapterType: this.connector.type,
        connectorType: this.connector.connectorType,
        connectorLabel: this.connector.label,
        providerId: this.connector.id,
        providerType: this.connector.type,
        providerLabel: this.connector.label,
        state: response.ok ? 'ACTIVE' as const : 'OFFLINE' as const,
        checkedAt: new Date().toISOString(),
        message: response.ok
          ? 'Localhost LLM connector reachable'
          : `Localhost LLM health probe returned ${response.status}`,
        latencyMs: Date.now() - start,
      };
    } catch (error) {
      logger.warn('provider-localhost-llm', 'Health check failed', error);
      return {
        connectorId: this.connector.id,
        adapterType: this.connector.type,
        connectorType: this.connector.connectorType,
        connectorLabel: this.connector.label,
        providerId: this.connector.id,
        providerType: this.connector.type,
        providerLabel: this.connector.label,
        state: 'OFFLINE' as const,
        checkedAt: new Date().toISOString(),
        message: error instanceof Error ? error.message : String(error),
        latencyMs: Date.now() - start,
      };
    }
  }

  async execute(context: ProviderRunContext) {
    assertCapabilities(this.descriptor.capabilities, context);
    if (!context.request) {
      throw new Error('FAIL_CLOSED: Localhost LLM connector execution requires a decision request');
    }
    if (!this.connector.baseUrl || !isLocalhostUrl(this.connector.baseUrl)) {
      throw new Error('FAIL_CLOSED: Localhost LLM connector requires a localhost-only base URL');
    }

    const framework = inferDomain(context.request.query, context.request.framework ?? context.request.domain);
    const contextBlock = context.enrichedContext && hasMeaningfulContext(context.enrichedContext)
      ? formatEnrichedContext(context.enrichedContext)
      : '';
    const start = Date.now();

    try {
      const response = await fetch(joinUrl(this.connector.baseUrl, 'chat/completions'), {
        method: 'POST',
        headers: buildHeaders(this.connector),
        body: JSON.stringify({
          model: this.connector.model,
          response_format: { type: 'json_object' },
          max_tokens: 1500,
          messages: [
            {
              role: 'system',
              content: 'You are a bounded localhost reasoning model assisting Solomon. Return valid JSON only and never call tools or external services.',
            },
            {
              role: 'user',
              content: buildPrompt(context.request, framework, contextBlock),
            },
          ],
        }),
      });
      const payload = await response.json().catch(async (): Promise<LocalhostChatCompletionPayload> => ({
        error: { message: await response.text().catch(() => 'Invalid JSON response') },
      })) as LocalhostChatCompletionPayload;
      if (!response.ok) {
        throw new Error(payload?.error?.message ?? `Localhost LLM returned ${response.status}`);
      }

      const raw = payload?.choices?.[0]?.message?.content;
      if (typeof raw !== 'string' || raw.trim().length === 0) {
        throw buildProviderFailure('localhost_llm_invalid_response', 'Localhost LLM returned no text content');
      }

      const usage: ProviderUsageMetadata = {
        inputTokens: payload?.usage?.prompt_tokens,
        outputTokens: payload?.usage?.completion_tokens,
        totalTokens: payload?.usage?.total_tokens,
        latencyMs: Date.now() - start,
        httpStatus: response.status,
      };

      const parsed = parseProviderResponse(raw, this.connector.model, this.connector.label, framework);
      return {
        connectorId: this.connector.id,
        connectorType: this.connector.type,
        connectorRuntimeType: this.connector.connectorType,
        connectorLabel: this.connector.label,
        providerLabel: this.connector.label,
        capabilities: this.descriptor.capabilities,
        capabilityUsed: context.capability,
        usage,
        normalized: {
          sourceConnectorId: this.connector.id,
          sourceConnectorType: this.connector.type,
          sourceConnectorRuntimeType: this.connector.connectorType,
          sourceConnectorLabel: this.connector.label,
          capabilityUsed: context.capability,
          payloadKind: 'reasoning',
          normalizedPayload: parsed,
          confidence: parsed.confidence,
          integrityFlags: ['LOCALHOST_ONLY_CONNECTOR', 'NO_EXTERNAL_NETWORK'],
          executionMetadata: usage,
        },
        result: {
          ...parsed,
          providerDisplayName: this.connector.label,
          rawModel: this.connector.model,
        },
      };
    } catch (error) {
      const normalized = normalizeProviderError(error, 'localhost_llm_request_failed', true);
      logger.error('provider-localhost-llm', 'Structured reasoning failed', normalized);
      throw new Error(`FAIL_CLOSED: ${normalized.message}`);
    }
  }
}

export const connectorModule: ProviderModule = {
  descriptor,
  createAdapter(connector) {
    return new LocalhostLlmAdapter(connector, descriptor);
  },
};

export const providerModule = connectorModule;
