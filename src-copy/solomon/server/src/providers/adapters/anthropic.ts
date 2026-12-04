import Anthropic from '@anthropic-ai/sdk';
import type { DecisionRequest, ProviderReasoningResult, Verdict } from '../../../../contracts/types.js';
import { formatEnrichedContext, hasMeaningfulContext } from '../../enrichment/context-formatter.js';
import { assertResearchEgressClean, redactResearchQuery } from '../../runtime/egress-firewall.js';
import { logger } from '../../utils/logging.js';
import { inferDomain } from '../../utils/validation.js';
import type {
  ConnectorCapability,
  ProviderAdapter,
  ProviderCapabilities,
  ProviderFailureShape,
  ProviderModule,
  ProviderRunContext,
  ProviderUsageMetadata,
} from '../contracts.js';
import { buildProviderFailure, normalizeProviderError } from '../contracts.js';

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

const authFields = [
  {
    key: 'apiKey',
    label: 'API Key',
    secret: true,
    required: true,
    placeholder: 'sk-ant-api03-...',
    description: 'Anthropic API key.',
  },
] as const;

const descriptor = {
  type: 'anthropic',
  connectorType: 'llm',
  label: 'Anthropic Runtime',
  description: 'Anthropic connector with structured JSON output and optional tool-based web search.',
  defaultModel: 'claude-haiku-4-5-20251001',
  supportsModel: true,
  supportsEndpoint: true,
  supportsBaseUrl: true,
  defaultAuthType: 'api_key',
  allowedAuthTypes: ['api_key'],
  capabilities: {
    declared: ['text_generation', 'structured_json', 'tool_calling', 'image_input', 'streaming'],
    textGeneration: true,
    structuredJson: true,
    toolCalling: true,
    imageInput: true,
    streaming: true,
    contextWindow: 200_000,
  },
  defaultCapabilities: ['text_generation', 'structured_json'],
  supportedCapabilities: ['text_generation', 'structured_json', 'tool_calling', 'image_input', 'streaming'],
  authFields,
  authFieldMap: { api_key: authFields },
  configFields: [],
  routeFields: [],
  metadataFields: [],
  healthCheckDescription: 'Live SDK ping against Anthropic messages.',
} as const;

function assertCapabilities(capabilities: ProviderCapabilities, context: ProviderRunContext): void {
  if (context.requireStructuredJson && !capabilities.structuredJson) {
    throw new Error('FAIL_CLOSED: Anthropic connector does not support structured JSON mode');
  }
  if (context.requireToolCalling && !capabilities.toolCalling) {
    throw new Error('FAIL_CLOSED: Anthropic connector does not support tool calling');
  }
  if (context.allowImageInput && !capabilities.imageInput) {
    throw new Error('FAIL_CLOSED: Anthropic connector does not support image input');
  }
  if (context.allowStreaming && !capabilities.streaming) {
    throw new Error('FAIL_CLOSED: Anthropic connector does not support streaming');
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
  assertResearchEgressClean('external-llm', prompt, { reason: 'anthropic adapter prompt' });
  return prompt;
}

function parseProviderResponse(raw: string, model: string, providerLabel: string, fallbackFramework: string): ProviderReasoningResult {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(`FAIL_CLOSED: Anthropic returned invalid JSON: ${raw.slice(0, 200)}`);
  }

  const verdicts = ['APPROVED', 'CONDITIONS', 'ESCALATED', 'BLOCKED'];
  if (!verdicts.includes(parsed.verdict as string)) {
    throw new Error(`FAIL_CLOSED: Anthropic returned invalid verdict: ${parsed.verdict}`);
  }
  if (typeof parsed.confidence !== 'number' || parsed.confidence < 0 || parsed.confidence > 1) {
    throw new Error(`FAIL_CLOSED: Anthropic returned invalid confidence: ${parsed.confidence}`);
  }
  if (!Array.isArray(parsed.reasoningTrace) || parsed.reasoningTrace.length < 1) {
    throw new Error('FAIL_CLOSED: Anthropic returned empty reasoningTrace');
  }
  if (!Array.isArray(parsed.nextSteps)) {
    throw new Error('FAIL_CLOSED: Anthropic returned no nextSteps');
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

function validateAnthropicApiKey(apiKey: string): string | null {
  if (!apiKey) return 'Anthropic API key is not configured';
  if (!apiKey.startsWith('sk-ant-')) return 'Anthropic API key format is invalid';
  return null;
}

function validateEndpoint(endpoint?: string): string | null {
  if (!endpoint) return null;
  try {
    const url = new URL(endpoint);
    if (!['http:', 'https:'].includes(url.protocol)) {
      return 'Anthropic endpoint must use http or https';
    }
    return null;
  } catch {
    return 'Anthropic endpoint is not a valid URL';
  }
}

class AnthropicAdapter implements ProviderAdapter {
  private client: Anthropic | null = null;

  constructor(
    public connector: Parameters<ProviderModule['createAdapter']>[0],
    public descriptor: ProviderModule['descriptor'],
  ) {}

  private getClient(): Anthropic {
    const apiKey = this.connector.auth.apiKey;
    if (!apiKey) {
      throw new Error('FAIL_CLOSED: Anthropic connector is missing an API key');
    }
    if (!this.client) {
      this.client = new Anthropic({
        apiKey,
        ...(this.connector.baseUrl ? { baseURL: this.connector.baseUrl } : {}),
      });
    }
    return this.client;
  }

  supportsCapability(capability: ConnectorCapability): boolean {
    return this.connector.capabilities.includes(capability);
  }

  async isAvailable() {
    const apiKey = this.connector.auth.apiKey;
    const keyError = validateAnthropicApiKey(apiKey);
    if (keyError) {
      return buildUnavailableHealth(this.connector, keyError);
    }

    const endpointError = validateEndpoint(this.connector.baseUrl);
    if (endpointError) {
      return buildUnavailableHealth(this.connector, endpointError);
    }

    const start = Date.now();
    try {
      const response = await this.getClient().messages.create({
        model: this.connector.model,
        max_tokens: 5,
        messages: [{ role: 'user', content: 'ping' }],
      });
      void response;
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
        message: 'Anthropic connector reachable',
        latencyMs: Date.now() - start,
      };
    } catch (error) {
      logger.warn('provider-anthropic', 'Health check failed', error);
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
      throw new Error('FAIL_CLOSED: Anthropic connector execution requires a decision request');
    }

    const framework = inferDomain(context.request.query, context.request.framework ?? context.request.domain);
    // EGRESS FIREWALL: customer/CRM context is withheld from the external-LLM lane —
    // customer-context reasoning stays local. (buildPrompt runs the fail-closed backstop.)
    const crmBlock = '';
    const crmSources = context.enrichedContext?.sources.filter((source) => source.success).map((source) => source.name) ?? [];

    const start = Date.now();
    let raw = '';
    let usage: ProviderUsageMetadata = {};
    let webSearchUsed = false;
    const webSearchQueries: string[] = [];

    try {
      if (context.requireToolCalling) {
        const response = await this.runWithWebSearch(context.request, framework, crmBlock, webSearchQueries);
        raw = response.raw;
        usage = response.usage;
        webSearchUsed = response.webSearchUsed;
      } else {
        const response = await this.getClient().messages.create({
          model: this.connector.model,
          max_tokens: 1500,
          system: SYSTEM_PROMPT,
          messages: [{ role: 'user', content: buildPrompt(context.request, framework, crmBlock) }],
        });
        const block = response.content[0];
        if (!block || block.type !== 'text') {
          throw buildProviderFailure('anthropic_invalid_response', 'Anthropic returned no text content');
        }
        raw = block.text.trim();
        usage = {
          inputTokens: response.usage?.input_tokens,
          outputTokens: response.usage?.output_tokens,
          totalTokens: (response.usage?.input_tokens ?? 0) + (response.usage?.output_tokens ?? 0),
        };
      }
    } catch (error) {
      const normalized = normalizeProviderError(error, 'anthropic_request_failed', true);
      logger.error('provider-anthropic', 'Structured reasoning failed', normalized);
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
          webSearchUsed ? 'WEB_SEARCH_USED' : 'WEB_SEARCH_NOT_USED',
          crmBlock ? 'CRM_CONTEXT_INJECTED' : 'CRM_CONTEXT_ABSENT',
        ],
        executionMetadata: { ...usage, latencyMs },
      },
      result: {
        ...parsed,
        providerDisplayName: this.connector.label,
        webSearchUsed,
        webSearchQueries: webSearchUsed ? webSearchQueries : undefined,
        crmDataInjected: !!crmBlock,
        crmSources: crmSources.length > 0 ? crmSources : undefined,
        rawModel: this.connector.model,
      },
    };
  }

  private async runWithWebSearch(
    request: DecisionRequest,
    framework: string,
    crmBlock: string,
    webSearchQueries: string[],
  ): Promise<{ raw: string; usage: ProviderUsageMetadata; webSearchUsed: boolean }> {
    const tools: Anthropic.Tool[] = [
      {
        name: 'web_search',
        description: 'Search the web for current information relevant to the decision request.',
        input_schema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'The search query' },
          },
          required: ['query'],
        },
      },
    ];

    const messages: Anthropic.MessageParam[] = [
      { role: 'user', content: buildPrompt(request, framework, crmBlock) },
    ];

    const usage: ProviderUsageMetadata = {};
    let webSearchUsed = false;
    const maxRounds = 3;

    for (let round = 0; round < maxRounds; round++) {
      const response = await this.getClient().messages.create({
        model: this.connector.model,
        max_tokens: 2000,
        system: SYSTEM_PROMPT,
        tools,
        messages,
      });

      usage.inputTokens = (usage.inputTokens ?? 0) + (response.usage?.input_tokens ?? 0);
      usage.outputTokens = (usage.outputTokens ?? 0) + (response.usage?.output_tokens ?? 0);

      if (response.stop_reason === 'tool_use') {
        webSearchUsed = true;
        const toolResults: Anthropic.ToolResultBlockParam[] = [];

        for (const block of response.content) {
          if (block.type !== 'tool_use' || block.name !== 'web_search') continue;

          const input = block.input as { query?: string };
          const query = input.query ?? '';
          webSearchQueries.push(query);

          let searchContent = '';
          try {
            const { webSearch, formatSearchResults } = await import('../../enrichment/search-api.js');
            const searchResult = await webSearch(query);
            searchContent = formatSearchResults(searchResult);
          } catch (error) {
            const normalized = normalizeProviderError(error, 'anthropic_search_failed', true);
            searchContent = `Search failed: ${normalized.message}`;
          }

          toolResults.push({
            type: 'tool_result',
            tool_use_id: block.id,
            content: searchContent,
          });
        }

        messages.push({ role: 'assistant', content: response.content });
        messages.push({ role: 'user', content: toolResults });
        continue;
      }

      const textBlock = response.content.find((block) => block.type === 'text');
      if (!textBlock || textBlock.type !== 'text') {
        throw buildProviderFailure('anthropic_invalid_response', 'Anthropic completed without returning text output');
      }

      usage.totalTokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
      return {
        raw: textBlock.text.trim(),
        usage,
        webSearchUsed,
      };
    }

    throw buildProviderFailure('anthropic_tool_loop_exceeded', 'Anthropic exceeded the maximum tool rounds', true);
  }
}

export const connectorModule: ProviderModule = {
  descriptor,
  createAdapter(connector) {
    return new AnthropicAdapter(connector, descriptor);
  },
};

export const providerModule = connectorModule;
