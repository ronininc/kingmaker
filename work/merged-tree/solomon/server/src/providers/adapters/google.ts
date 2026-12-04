import type { DecisionRequest, ProviderReasoningResult, Verdict } from '../../../../contracts/types.js';
import { assertResearchEgressClean, redactResearchQuery } from '../../runtime/egress-firewall.js';
import { assertFrontierEgressConsent } from '../../runtime/frontier-egress-consent.js';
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

// Google Gemini connector — the third frontier leg. Mirrors the Anthropic adapter's structure and
// the SAME egress firewall (customer/CRM context withheld; query PII-redacted; fail-closed backstop
// on the actual prompt that leaves). Talks Gemini's REST generateContent API directly (no SDK is
// vendored) with the API key in the x-goog-api-key HEADER — never in the URL/query (no secret in a
// query string). Its returns ride the same hostile-oracle inbound inspection at the fan-out
// boundary as every other external provider.

const SYSTEM_PROMPT = `You are Solomon's structured governance reasoning engine. You analyze decision requests and return ONLY valid JSON conforming exactly to the schema provided. Never include prose outside the JSON. Be specific, analytical, and case-grounded - reference actual values, entities, and risk factors from the request. Avoid generic filler language.`;

const REASONING_SCHEMA = `{
  "framework": "string - the identified domain/framework",
  "confidence": number_0_to_1,
  "confidenceDrivers": ["array of specific factors that determine confidence level"],
  "verdict": "APPROVED | CONDITIONS | ESCALATED | BLOCKED",  "executiveSummary": "2-4 sentence operator-grade summary referencing specific case details",
  "nextSteps": ["tactical, specific action strings - not bureaucratic filler"],
  "keyRisks": ["specific downside factors for this case"],
  "changeMindFactors": ["exact facts or thresholds that would change the verdict"],
  "reasoningTrace": [
    {"step": "string", "reasoning": "case-specific analytical reasoning", "confidence": number_0_to_1}
  ]
}`;

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com';

const authFields = [
  {
    key: 'apiKey',
    label: 'API Key',
    secret: true,
    required: true,
    placeholder: 'AIza...',
    description: 'Google AI Studio (Gemini API) key.',
  },
] as const;

const descriptor = {
  type: 'google',
  connectorType: 'llm',
  label: 'Google Gemini Runtime',
  description: 'Google Gemini connector with structured JSON output over the generateContent REST API.',
  defaultModel: 'gemini-2.0-flash',
  supportsModel: true,
  supportsEndpoint: true,
  supportsBaseUrl: true,
  defaultAuthType: 'api_key',
  allowedAuthTypes: ['api_key'],
  capabilities: {
    declared: ['text_generation', 'structured_json'],
    textGeneration: true,
    structuredJson: true,
    toolCalling: false,
    imageInput: false,
    streaming: false,
    contextWindow: 1_000_000,
  },
  defaultCapabilities: ['text_generation', 'structured_json'],
  supportedCapabilities: ['text_generation', 'structured_json'],
  authFields,
  authFieldMap: { api_key: authFields },
  configFields: [],
  routeFields: [],
  metadataFields: [],
  healthCheckDescription: 'Live REST ping against the Gemini models endpoint.',
} as const;

function assertCapabilities(capabilities: ProviderCapabilities, context: ProviderRunContext): void {
  if (context.requireStructuredJson && !capabilities.structuredJson) {
    throw new Error('FAIL_CLOSED: Gemini connector does not support structured JSON mode');
  }
  if (context.requireToolCalling && !capabilities.toolCalling) {
    throw new Error('FAIL_CLOSED: Gemini connector does not support tool calling');
  }
  if (context.allowImageInput && !capabilities.imageInput) {
    throw new Error('FAIL_CLOSED: Gemini connector does not support image input');
  }
  if (context.allowStreaming && !capabilities.streaming) {
    throw new Error('FAIL_CLOSED: Gemini connector does not support streaming');
  }
}

function buildPrompt(request: DecisionRequest, framework: string, crmBlock: string): string {
  const valueNote = request.declaredValue
    ? `\nDeclared Value: $${request.declaredValue.toLocaleString()}`
    : '';
  // EGRESS FIREWALL: structuredInputs (operator/customer data) withheld; query PII-redacted.
  const inputs = '';
  const tags = request.tags?.length ? `\nTags: ${request.tags.join(', ')}` : '';
  const mode = request.governanceMode ?? 'standard';
  const contextSection = crmBlock ? `\n\n${crmBlock}\n` : '';
  const responseLanguage = request.preferredLanguage ?? request.language ?? 'en';

  const prompt = `GOVERNANCE DECISION REQUEST
Framework: ${framework}
Governance Mode: ${mode}${valueNote}${tags}
Response Language: ${responseLanguage}
Query: ${redactResearchQuery(request.query)}${inputs}${contextSection}
Return structured JSON matching this schema exactly:
${REASONING_SCHEMA}

Critical requirements:
- confidence is a float 0.0-1.0 derived from data completeness, risk clarity, and policy alignment - not an arbitrary number
- Use only Response Language for human-readable JSON string values. Keep schema keys, enum values, identifiers, URLs, and source titles unchanged.
- confidenceDrivers must explain WHY confidence is at this level (specific factors, not labels)
- verdict must be analytically justified - not a safe middle-ground answer
- executiveSummary must reference specific values, entities, and risks from this request
- nextSteps must be tactical (what to test, what threshold to validate) - not bureaucratic (check with stakeholders)
- keyRisks must be specific to this case - not generic corporate risks
- changeMindFactors must be measurable and specific (e.g. "CAC below $X" not "better data")
- reasoningTrace must reference actual case specifics - not generic process labels
- If CRM business context was provided above, incorporate those figures into your analysis
- Return ONLY the JSON object, no markdown, no explanation`;

  // Fail-closed backstop on the ACTUAL prompt that leaves (not a reconstruction).
  assertResearchEgressClean('external-llm', prompt, { reason: 'gemini adapter prompt' });
  return prompt;
}

function parseProviderResponse(raw: string, model: string, providerLabel: string, fallbackFramework: string): ProviderReasoningResult {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(`FAIL_CLOSED: Gemini returned invalid JSON: ${raw.slice(0, 200)}`);
  }

  const verdicts = ['APPROVED', 'CONDITIONS', 'ESCALATED', 'BLOCKED'];
  if (!verdicts.includes(parsed.verdict as string)) {
    throw new Error(`FAIL_CLOSED: Gemini returned invalid verdict: ${parsed.verdict}`);
  }
  if (typeof parsed.confidence !== 'number' || parsed.confidence < 0 || parsed.confidence > 1) {
    throw new Error(`FAIL_CLOSED: Gemini returned invalid confidence: ${parsed.confidence}`);
  }
  if (!Array.isArray(parsed.reasoningTrace) || parsed.reasoningTrace.length < 1) {
    throw new Error('FAIL_CLOSED: Gemini returned empty reasoningTrace');
  }
  if (!Array.isArray(parsed.nextSteps)) {
    throw new Error('FAIL_CLOSED: Gemini returned no nextSteps');
  }

  return {
    framework: (parsed.framework as string) || fallbackFramework,
    confidence: parsed.confidence as number,
    confidenceDrivers: Array.isArray(parsed.confidenceDrivers)
      ? parsed.confidenceDrivers as string[]
      : [`Confidence ${((parsed.confidence as number) * 100).toFixed(0)}% assessed by ${providerLabel}`],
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

function buildUnavailableHealth(connector: Parameters<ProviderModule['createAdapter']>[0], message: string) {
  return {
    connectorId: connector.id,
    adapterType: connector.type,
    connectorType: connector.connectorType,
    connectorLabel: connector.label,
    providerId: connector.id,
    providerType: connector.type,
    providerLabel: connector.label,
    state: 'DEGRADED' as const,
    checkedAt: new Date().toISOString(),
    message,
  };
}

function validateGoogleApiKey(apiKey: string): string | null {
  if (!apiKey) return 'Google Gemini API key is not configured';
  return null;
}

function normalizeBaseUrl(baseUrl?: string): string {
  const trimmed = (baseUrl ?? '').trim().replace(/\/+$/, '');
  return trimmed || DEFAULT_BASE_URL;
}

class GoogleAdapter implements ProviderAdapter {
  constructor(
    public connector: Parameters<ProviderModule['createAdapter']>[0],
    public descriptor: ProviderModule['descriptor'],
  ) {}

  private apiKey(): string {
    const apiKey = this.connector.auth.apiKey;
    if (!apiKey) {
      throw new Error('FAIL_CLOSED: Gemini connector is missing an API key');
    }
    return apiKey;
  }

  supportsCapability(capability: ConnectorCapability): boolean {
    return this.connector.capabilities.includes(capability);
  }

  async isAvailable() {
    const apiKey = this.connector.auth.apiKey;
    const keyError = validateGoogleApiKey(apiKey);
    if (keyError) {
      return buildUnavailableHealth(this.connector, keyError);
    }

    const base = normalizeBaseUrl(this.connector.baseUrl);
    const url = `${base}/v1beta/models/${encodeURIComponent(this.connector.model)}`;
    const start = Date.now();
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { 'x-goog-api-key': apiKey },
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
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
          message: `Gemini models endpoint returned ${response.status}: ${detail.slice(0, 160)}`,
          latencyMs: Date.now() - start,
        };
      }
      return {
        connectorId: this.connector.id,
        adapterType: this.connector.type,
        connectorType: this.connector.connectorType,
        connectorLabel: this.connector.label,
        providerId: this.connector.id,
        providerType: this.connector.type,
        providerLabel: this.connector.label,
        state: 'ACTIVE' as const,
        checkedAt: new Date().toISOString(),
        message: 'Gemini connector reachable',
        latencyMs: Date.now() - start,
      };
    } catch (error) {
      logger.warn('provider-google', 'Health check failed', error);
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
        message: (error as Error).message,
        latencyMs: Date.now() - start,
      };
    }
  }

  async execute(context: ProviderRunContext) {
    assertCapabilities(this.descriptor.capabilities, context);
    if (!context.request) {
      throw new Error('FAIL_CLOSED: Gemini connector execution requires a decision request');
    }
    // CONSENT GATE: reaching an external brain is egress — requires an approved external_llm grant.
    assertFrontierEgressConsent({ tenantId: context.request.tenantId, connectorId: this.connector.type });

    const framework = inferDomain(context.request.query, context.request.framework ?? context.request.domain);
    // EGRESS FIREWALL: customer/CRM context is withheld from the external-LLM lane.
    const crmBlock = '';
    const crmSources = context.enrichedContext?.sources.filter((source) => source.success).map((source) => source.name) ?? [];

    const base = normalizeBaseUrl(this.connector.baseUrl);
    const endpoint = `${base}/v1beta/models/${encodeURIComponent(this.connector.model)}:generateContent`;
    const body = {
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: 'user', parts: [{ text: buildPrompt(context.request, framework, crmBlock) }] }],
      generationConfig: { maxOutputTokens: 1500, temperature: 0, responseMimeType: 'application/json' },
    };

    const start = Date.now();
    let raw = '';
    let usage: ProviderUsageMetadata = {};

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey() },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw buildProviderFailure('google_request_failed', `Gemini returned ${response.status}: ${detail.slice(0, 200)}`, true);
      }
      const json = await response.json() as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
      };
      const parts = json.candidates?.[0]?.content?.parts ?? [];
      raw = parts.map((part) => part.text ?? '').join('').trim();
      if (!raw) {
        throw buildProviderFailure('google_invalid_response', 'Gemini returned no text content');
      }
      usage = {
        inputTokens: json.usageMetadata?.promptTokenCount,
        outputTokens: json.usageMetadata?.candidatesTokenCount,
        totalTokens: json.usageMetadata?.totalTokenCount
          ?? (json.usageMetadata?.promptTokenCount ?? 0) + (json.usageMetadata?.candidatesTokenCount ?? 0),
      };
    } catch (error) {
      const normalized = normalizeProviderError(error, 'google_request_failed', true);
      logger.error('provider-google', 'Structured reasoning failed', normalized);
      throw new Error(`FAIL_CLOSED: ${normalized.message}`);
    }

    const parsed = parseProviderResponse(raw, this.connector.model, this.connector.label, framework);
    const latencyMs = Date.now() - start;

    return {
      connectorId: this.connector.id,
      connectorType: this.connector.type,
      connectorRuntimeType: this.connector.connectorType,
      connectorLabel: this.connector.label,
      providerLabel: this.connector.label,
      capabilities: this.descriptor.capabilities,
      capabilityUsed: context.capability,
      usage: { ...usage, latencyMs },
      normalized: {
        sourceConnectorId: this.connector.id,
        sourceConnectorType: this.connector.type,
        sourceConnectorRuntimeType: this.connector.connectorType,
        sourceConnectorLabel: this.connector.label,
        capabilityUsed: context.capability,
        payloadKind: 'reasoning',
        normalizedPayload: parsed,
        confidence: parsed.confidence,
        integrityFlags: [
          'WEB_SEARCH_NOT_USED',
          crmBlock ? 'CRM_CONTEXT_INJECTED' : 'CRM_CONTEXT_ABSENT',
        ],
        executionMetadata: { ...usage, latencyMs },
      },
      result: {
        ...parsed,
        providerDisplayName: this.connector.label,
        webSearchUsed: false,
        crmDataInjected: !!crmBlock,
        crmSources: crmSources.length > 0 ? crmSources : undefined,
        rawModel: this.connector.model,
      },
    };
  }
}

export const connectorModule: ProviderModule = {
  descriptor,
  createAdapter(connector) {
    return new GoogleAdapter(connector, descriptor);
  },
};

export const providerModule = connectorModule;
