import type { DecisionRequest, ProviderReasoningResult, Verdict } from '../../../../contracts/types.js';
import { assertResearchEgressClean, redactResearchQuery } from '../../runtime/egress-firewall.js';
import { assertFrontierEgressConsent, frontierEgressConsentStatus } from '../../runtime/frontier-egress-consent.js';
import {
  POE_CONSENT_CONNECTOR_ID,
  POE_DISCLOSURE,
  POE_FALLBACK_MODEL,
  assessPoeEgress,
  normalizePoeBaseUrl,
  poeChatCompletion,
} from '../../runtime/inference/poe-provider.js';
import { logger } from '../../utils/logging.js';
import { inferDomain } from '../../utils/validation.js';
import type {
  ConnectorCapability,
  ProviderAdapter,
  ProviderCapabilities,
  ProviderModule,
  ProviderRunContext,
} from '../contracts.js';

// Poe connector — an opt-in EXTERNAL model over Poe's official OpenAI-compatible API
// (https://api.poe.com/v1/chat/completions, Bearer key, `model` = a Poe bot name). It is its own
// connector type so it never hijacks the real OpenAI lane. Same structure and the SAME egress
// firewall as the Gemini/OpenAI adapters (customer/CRM context withheld; query PII-redacted;
// fail-closed backstop on the actual prompt that leaves), plus the shared Poe gate
// (runtime/inference/poe-provider.ts): network policy STANDARD + approved external-llm channel +
// external_llm consent for 'poe'. Any failure throws; fan-out records it and the local model answers.
//
// Health is CONFIG-ONLY (no request): a fan-out preflight must not spend the operator's Poe points on
// every turn. The live "Test connection" (one tiny request) runs only from the Poe settings card.

const SYSTEM_PROMPT = `You are Solomon's structured governance reasoning engine. You analyze decision requests and return ONLY valid JSON conforming exactly to the schema provided. Never include prose outside the JSON. Be specific, analytical, and case-grounded.`;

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

const authFields = [
  {
    key: 'apiKey',
    label: 'Poe API Key',
    secret: true,
    required: true,
    placeholder: 'from poe.com/api_key',
    description: 'Your Poe API key (poe.com/api_key). Usage spends your Poe points.',
  },
] as const;

const descriptor = {
  type: 'poe',
  connectorType: 'llm',
  label: 'Poe (external AI)',
  description: `Poe's OpenAI-compatible API — pick any Poe bot by name. ${POE_DISCLOSURE}`,
  defaultModel: POE_FALLBACK_MODEL,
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
    contextWindow: null,
  },
  defaultCapabilities: ['text_generation', 'structured_json'],
  supportedCapabilities: ['text_generation', 'structured_json'],
  authFields,
  authFieldMap: { api_key: authFields },
  configFields: [],
  routeFields: [],
  metadataFields: [],
  healthCheckDescription: 'Config + policy + consent check only (no request, no Poe points). Use the Poe card\'s Test connection for a live one-request check.',
} as const;

function assertCapabilities(capabilities: ProviderCapabilities, context: ProviderRunContext): void {
  if (context.requireToolCalling && !capabilities.toolCalling) {
    throw new Error('FAIL_CLOSED: Poe connector does not support tool calling');
  }
  if (context.allowImageInput && !capabilities.imageInput) {
    throw new Error('FAIL_CLOSED: Poe connector does not support image input');
  }
  if (context.allowStreaming && !capabilities.streaming) {
    throw new Error('FAIL_CLOSED: Poe connector does not support streaming');
  }
}

function buildPrompt(request: DecisionRequest, framework: string): string {
  const valueNote = request.declaredValue ? `\nDeclared Value: $${request.declaredValue.toLocaleString()}` : '';
  const tags = request.tags?.length ? `\nTags: ${request.tags.join(', ')}` : '';
  const mode = request.governanceMode ?? 'standard';
  const responseLanguage = request.preferredLanguage ?? request.language ?? 'en';
  // EGRESS FIREWALL: structuredInputs and CRM context withheld; query PII-redacted.
  const prompt = `GOVERNANCE DECISION REQUEST
Framework: ${framework}
Governance Mode: ${mode}${valueNote}${tags}
Response Language: ${responseLanguage}
Query: ${redactResearchQuery(request.query)}
Return structured JSON matching this schema exactly:
${REASONING_SCHEMA}

Critical requirements:
- confidence is a float 0.0-1.0 derived from data completeness, risk clarity, and policy alignment
- Use only Response Language for human-readable JSON string values. Keep schema keys and enum values unchanged.
- verdict must be analytically justified - not a safe middle-ground answer
- reasoningTrace must reference actual case specifics
- Return ONLY the JSON object, no markdown, no explanation`;
  assertResearchEgressClean('external-llm', prompt, { reason: 'poe adapter prompt' });
  return prompt;
}

function parseProviderResponse(raw: string, model: string, providerLabel: string, fallbackFramework: string): ProviderReasoningResult {
  // Chat bots sometimes wrap JSON in fences or prose — take the outermost object.
  let cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  const first = cleaned.indexOf('{');
  const last = cleaned.lastIndexOf('}');
  if (first > 0 && last > first) cleaned = cleaned.slice(first, last + 1);
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(`FAIL_CLOSED: Poe returned invalid JSON: ${raw.slice(0, 200)}`);
  }
  const verdicts = ['APPROVED', 'CONDITIONS', 'ESCALATED', 'BLOCKED'];
  if (!verdicts.includes(parsed.verdict as string)) throw new Error(`FAIL_CLOSED: Poe returned invalid verdict: ${parsed.verdict}`);
  if (typeof parsed.confidence !== 'number' || parsed.confidence < 0 || parsed.confidence > 1) throw new Error(`FAIL_CLOSED: Poe returned invalid confidence: ${parsed.confidence}`);
  if (!Array.isArray(parsed.reasoningTrace) || parsed.reasoningTrace.length < 1) throw new Error('FAIL_CLOSED: Poe returned empty reasoningTrace');
  if (!Array.isArray(parsed.nextSteps)) throw new Error('FAIL_CLOSED: Poe returned no nextSteps');
  return {
    framework: (parsed.framework as string) || fallbackFramework,
    confidence: parsed.confidence as number,
    confidenceDrivers: Array.isArray(parsed.confidenceDrivers) ? parsed.confidenceDrivers as string[] : [`Confidence assessed by ${providerLabel}`],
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

class PoeAdapter implements ProviderAdapter {
  constructor(
    public connector: Parameters<ProviderModule['createAdapter']>[0],
    public descriptor: ProviderModule['descriptor'],
  ) {}

  supportsCapability(capability: ConnectorCapability): boolean {
    return this.connector.capabilities.includes(capability);
  }

  private health(state: 'ACTIVE' | 'DEGRADED' | 'OFFLINE', message: string) {
    return {
      connectorId: this.connector.id,
      adapterType: this.connector.type,
      connectorType: this.connector.connectorType,
      connectorLabel: this.connector.label,
      providerId: this.connector.id,
      providerType: this.connector.type,
      providerLabel: this.connector.label,
      state,
      checkedAt: new Date().toISOString(),
      message,
    };
  }

  async isAvailable() {
    if (!this.connector.auth.apiKey) return this.health('DEGRADED', 'Poe API key is not set');
    const baseUrl = normalizePoeBaseUrl(this.connector.baseUrl);
    try {
      const url = new URL(baseUrl);
      if (!['http:', 'https:'].includes(url.protocol)) return this.health('DEGRADED', 'Poe endpoint must use https');
    } catch {
      return this.health('DEGRADED', 'Poe endpoint is not a valid URL');
    }
    const consent = frontierEgressConsentStatus({ connectorId: POE_CONSENT_CONNECTOR_ID });
    if (consent.enforced && !consent.granted) {
      return this.health('DEGRADED', `Poe needs your external-AI consent before prompts can leave this machine (status: ${consent.status})`);
    }
    return this.health('ACTIVE', 'Poe configured (no request sent — a live test spends Poe points and runs only from the Poe card)');
  }

  async execute(context: ProviderRunContext) {
    assertCapabilities(this.descriptor.capabilities, context);
    if (!context.request) throw new Error('FAIL_CLOSED: Poe connector execution requires a decision request');
    // CONSENT GATE + NETWORK GATE (defense in depth — the registry also filters by network policy).
    assertFrontierEgressConsent({ tenantId: context.request.tenantId, connectorId: POE_CONSENT_CONNECTOR_ID });
    const baseUrl = normalizePoeBaseUrl(this.connector.baseUrl);
    const gate = assessPoeEgress({ baseUrl, tenantId: context.request.tenantId });
    if (!gate.allowed) throw new Error(`FAIL_CLOSED: ${gate.reason}`);
    const apiKey = this.connector.auth.apiKey;
    if (!apiKey) throw new Error('FAIL_CLOSED: Poe connector is missing an API key');

    const framework = inferDomain(context.request.query, context.request.framework ?? context.request.domain);
    const crmSources = context.enrichedContext?.sources.filter((s) => s.success).map((s) => s.name) ?? [];
    const prompt = buildPrompt(context.request, framework);

    const res = await poeChatCompletion({
      baseUrl,
      apiKey,
      model: this.connector.model,
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: prompt }],
      maxTokens: 1500,
      temperature: 0,
      timeoutMs: this.connector.timeoutMs,
    });
    if (!res.ok) {
      logger.warn('provider-poe', 'Poe call failed; local fallback applies', { code: res.code, status: res.status });
      throw new Error(`FAIL_CLOSED: ${res.error}`);
    }
    const parsed = parseProviderResponse(res.content, this.connector.model, this.connector.label, framework);
    const usage = { ...res.usage, latencyMs: res.latencyMs };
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
        payloadKind: 'reasoning' as const,
        normalizedPayload: parsed,
        confidence: parsed.confidence,
        integrityFlags: ['WEB_SEARCH_NOT_USED', 'CRM_CONTEXT_ABSENT', 'EXTERNAL_POE'],
        executionMetadata: usage,
      },
      result: {
        ...parsed,
        providerDisplayName: this.connector.label,
        webSearchUsed: false,
        crmDataInjected: false,
        crmSources: crmSources.length > 0 ? crmSources : undefined,
        rawModel: this.connector.model,
      },
    };
  }
}

export const connectorModule: ProviderModule = {
  descriptor,
  createAdapter(connector) {
    return new PoeAdapter(connector, descriptor);
  },
};

export const providerModule = connectorModule;
