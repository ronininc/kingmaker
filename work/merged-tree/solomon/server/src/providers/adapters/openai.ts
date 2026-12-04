import type { DecisionRequest, ProviderReasoningResult, Verdict } from '../../../../contracts/types.js';
import { formatEnrichedContext, hasMeaningfulContext } from '../../enrichment/context-formatter.js';
import { assertResearchEgressClean, redactResearchQuery } from '../../runtime/egress-firewall.js';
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
import {
  SOLOMON_OPENAI_DEFAULT_MODEL,
  SOLOMON_OPENAI_DEFAULT_REASONING_EFFORT,
  isGpt56Model,
  resolveOpenAIReasoningEffort,
} from '../openai-intelligence-profile.js';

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
    placeholder: 'sk-proj-...',
    description: 'OpenAI API key.',
  },
] as const;

const descriptor = {
  type: 'openai',
  connectorType: 'llm',
  label: 'OpenAI Runtime',
  description: 'OpenAI connector with GPT-5.6 frontier reasoning, structured JSON, tool calling, and optional custom base URL.',
  defaultModel: SOLOMON_OPENAI_DEFAULT_MODEL,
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
    contextWindow: 128_000,
  },
  defaultCapabilities: ['text_generation', 'structured_json'],
  supportedCapabilities: ['text_generation', 'structured_json', 'tool_calling', 'image_input', 'streaming'],
  authFields,
  authFieldMap: { api_key: authFields },
  configFields: [
    {
      key: 'organization',
      label: 'Organization',
      type: 'text',
      required: false,
      description: 'Optional OpenAI organization override.',
    },
    {
      key: 'reasoningEffort',
      label: 'Reasoning effort',
      type: 'text',
      required: false,
      placeholder: SOLOMON_OPENAI_DEFAULT_REASONING_EFFORT,
      description: 'OpenAI reasoning effort: none, low, medium, high, xhigh, or max. Solomon defaults GPT-5.6 to xhigh.',
    },
  ],
  routeFields: [],
  metadataFields: [],
  healthCheckDescription: 'Live low-effort SDK ping against the configured OpenAI model.',
} as const;

function assertCapabilities(capabilities: ProviderCapabilities, context: ProviderRunContext): void {
  if (context.requireStructuredJson && !capabilities.structuredJson) {
    throw new Error('FAIL_CLOSED: OpenAI connector does not support structured JSON mode');
  }
  if (context.requireToolCalling && !capabilities.toolCalling) {
    throw new Error('FAIL_CLOSED: OpenAI connector does not support tool calling');
  }
  if (context.allowImageInput && !capabilities.imageInput) {
    throw new Error('FAIL_CLOSED: OpenAI connector does not support image input');
  }
  if (context.allowStreaming && !capabilities.streaming) {
    throw new Error('FAIL_CLOSED: OpenAI connector does not support streaming');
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
- confidence is a float 0.0-1.0 derived from data completeness, risk clarity, and policy alignment
- Use only Response Language for human-readable JSON string values. Keep schema keys, enum values, identifiers, URLs, and source titles unchanged.
- confidenceDrivers must explain WHY confidence is at this level (specific factors, not labels)
- verdict must be analytically justified - not a safe middle-ground answer
- executiveSummary must reference specific values, entities, and risks from this request
- nextSteps must be tactical - not bureaucratic
- keyRisks must be specific to this case
- changeMindFactors must be measurable and specific
- reasoningTrace must reference actual case specifics
- If CRM business context was provided above, incorporate those figures into your analysis
- Return ONLY the JSON object`;

  // Fail-closed backstop on the ACTUAL prompt that leaves.
  assertResearchEgressClean('external-llm', prompt, { reason: 'openai adapter prompt' });
  return prompt;
}

function parseProviderResponse(raw: string, model: string, providerLabel: string, fallbackFramework: string): ProviderReasoningResult {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(`FAIL_CLOSED: OpenAI returned invalid JSON: ${raw.slice(0, 200)}`);
  }

  const verdicts = ['APPROVED', 'CONDITIONS', 'ESCALATED', 'BLOCKED'];
  if (!verdicts.includes(parsed.verdict as string)) {
    throw new Error(`FAIL_CLOSED: OpenAI returned invalid verdict: ${parsed.verdict}`);
  }
  if (typeof parsed.confidence !== 'number' || parsed.confidence < 0 || parsed.confidence > 1) {
    throw new Error(`FAIL_CLOSED: OpenAI returned invalid confidence: ${parsed.confidence}`);
  }
  if (!Array.isArray(parsed.reasoningTrace) || parsed.reasoningTrace.length < 1) {
    throw new Error('FAIL_CLOSED: OpenAI returned empty reasoningTrace');
  }
  if (!Array.isArray(parsed.nextSteps)) {
    throw new Error('FAIL_CLOSED: OpenAI returned no nextSteps');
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

class OpenAIAdapter implements ProviderAdapter {
  private client: any | null = null;

  constructor(
    public connector: Parameters<ProviderModule['createAdapter']>[0],
    public descriptor: ProviderModule['descriptor'],
  ) {}

  private async getClient(): Promise<any> {
    const apiKey = this.connector.auth.apiKey;
    if (!apiKey) {
      throw new Error('FAIL_CLOSED: OpenAI connector is missing an API key');
    }
    if (!this.client) {
      let OpenAI: any;
      try {
        OpenAI = (await import('openai')).default;
      } catch {
        throw new Error('FAIL_CLOSED: openai package is not installed');
      }
      this.client = new OpenAI({
        apiKey,
        ...(this.connector.baseUrl ? { baseURL: this.connector.baseUrl } : {}),
        ...(typeof this.connector.config.organization === 'string' ? { organization: this.connector.config.organization } : {}),
      });
    }
    return this.client;
  }

  private usesOfficialGpt56Responses(): boolean {
    if (!isGpt56Model(this.connector.model)) return false;
    if (!this.connector.baseUrl) return true;
    try {
      const hostname = new URL(this.connector.baseUrl).hostname.toLowerCase();
      return hostname === 'api.openai.com' || hostname.endsWith('.openai.com');
    } catch {
      return false;
    }
  }

  private reasoningEffort() {
    return resolveOpenAIReasoningEffort(this.connector.config.reasoningEffort);
  }

  supportsCapability(capability: ConnectorCapability): boolean {
    return this.connector.capabilities.includes(capability);
  }

  async isAvailable() {
    const apiKey = this.connector.auth.apiKey;
    if (!apiKey) {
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
        message: 'OpenAI API key is not configured',
      };
    }
    if (!apiKey.startsWith('sk-')) {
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
        message: 'OpenAI API key format is invalid',
      };
    }
    if (this.connector.baseUrl) {
      try {
        const url = new URL(this.connector.baseUrl);
        if (!['http:', 'https:'].includes(url.protocol)) {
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
            message: 'OpenAI endpoint must use http or https',
          };
        }
      } catch {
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
          message: 'OpenAI endpoint is not a valid URL',
        };
      }
    }

    const start = Date.now();
    try {
      const client = await this.getClient();
      if (this.usesOfficialGpt56Responses()) {
        await client.responses.create({
          model: this.connector.model,
          reasoning: { effort: 'none' },
          store: false,
          max_output_tokens: 16,
          input: 'Reply with OK.',
        });
      } else {
        await client.chat.completions.create({
          model: this.connector.model,
          max_tokens: 5,
          messages: [{ role: 'user', content: 'ping' }],
        });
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
        message: 'OpenAI connector reachable',
        latencyMs: Date.now() - start,
      };
    } catch (error) {
      logger.warn('provider-openai', 'Health check failed', error);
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
      throw new Error('FAIL_CLOSED: OpenAI connector execution requires a decision request');
    }

    const framework = inferDomain(context.request.query, context.request.framework ?? context.request.domain);
    // EGRESS FIREWALL: customer/CRM context withheld from the external-LLM lane —
    // customer-context reasoning stays local. (buildPrompt runs the fail-closed backstop.)
    const crmBlock = '';
    const crmSources = context.enrichedContext?.sources.filter((source) => source.success).map((source) => source.name) ?? [];

    const start = Date.now();
    let raw = '';
    let usage: ProviderUsageMetadata = {};
    let webSearchUsed = false;
    const webSearchQueries: string[] = [];

    try {
      const client = await this.getClient();
      if (context.requireToolCalling) {
        const response = await this.runWithWebSearch(client, context.request, framework, crmBlock, webSearchQueries);
        raw = response.raw;
        usage = response.usage;
        webSearchUsed = response.webSearchUsed;
      } else if (this.usesOfficialGpt56Responses()) {
        const response = await client.responses.create({
          model: this.connector.model,
          reasoning: { effort: this.reasoningEffort() },
          store: false,
          max_output_tokens: 4_000,
          text: { format: { type: 'json_object' } },
          input: [
            {
              role: 'developer',
              content: 'You are Solomon\'s structured governance reasoning engine. Return ONLY valid JSON conforming exactly to the schema provided. Be specific, analytical, and case-grounded.',
            },
            { role: 'user', content: buildPrompt(context.request, framework, crmBlock) },
          ],
        });
        raw = String(response.output_text ?? '');
        usage = {
          inputTokens: response.usage?.input_tokens,
          outputTokens: response.usage?.output_tokens,
          totalTokens: response.usage?.total_tokens,
        };
      } else {
        const response = await client.chat.completions.create({
          model: this.connector.model,
          max_tokens: 1500,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content: 'You are Solomon\'s structured governance reasoning engine. Return ONLY valid JSON conforming exactly to the schema provided. Be specific, analytical, and case-grounded.',
            },
            { role: 'user', content: buildPrompt(context.request, framework, crmBlock) },
          ],
        });
        raw = response.choices[0]?.message?.content ?? '';
        usage = {
          inputTokens: response.usage?.prompt_tokens,
          outputTokens: response.usage?.completion_tokens,
          totalTokens: response.usage?.total_tokens,
        };
      }
    } catch (error) {
      const normalized = normalizeProviderError(error, 'openai_request_failed', true);
      logger.error('provider-openai', 'Structured reasoning failed', normalized);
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
    client: any,
    request: DecisionRequest,
    framework: string,
    crmBlock: string,
    webSearchQueries: string[],
  ): Promise<{ raw: string; usage: ProviderUsageMetadata; webSearchUsed: boolean }> {
    if (!this.usesOfficialGpt56Responses()) {
      return this.runWithChatWebSearch(client, request, framework, crmBlock, webSearchQueries);
    }

    const tools = [{
      type: 'function' as const,
      name: 'search_web',
      description: 'Search the web for current information relevant to the decision request.',
      strict: true,
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: 'The search query' } },
        required: ['query'],
        additionalProperties: false,
      },
    }];
    const input: any[] = [
      {
        role: 'developer',
        content: 'You are Solomon\'s structured governance reasoning engine. Use search only when current external facts are necessary. Return ONLY valid JSON conforming exactly to the provided schema.',
      },
      { role: 'user', content: buildPrompt(request, framework, crmBlock) },
    ];
    const usage: ProviderUsageMetadata = {};
    let webSearchUsed = false;
    const maxRounds = 3;

    for (let round = 0; round < maxRounds; round += 1) {
      const response = await client.responses.create({
        model: this.connector.model,
        reasoning: { effort: this.reasoningEffort() },
        store: false,
        max_output_tokens: 6_000,
        text: { format: { type: 'json_object' } },
        tools,
        tool_choice: 'auto',
        input,
      });
      usage.inputTokens = (usage.inputTokens ?? 0) + (response.usage?.input_tokens ?? 0);
      usage.outputTokens = (usage.outputTokens ?? 0) + (response.usage?.output_tokens ?? 0);
      usage.totalTokens = (usage.totalTokens ?? 0) + (response.usage?.total_tokens ?? 0);

      const calls = (response.output ?? []).filter((item: any) => item.type === 'function_call' && item.name === 'search_web');
      if (calls.length === 0) {
        return { raw: String(response.output_text ?? ''), usage, webSearchUsed };
      }

      webSearchUsed = true;
      input.push(...(response.output ?? []));
      for (const call of calls) {
        let args: { query?: string } = {};
        try { args = JSON.parse(String(call.arguments ?? '{}')); } catch { args = {}; }
        const query = String(args.query ?? '').trim();
        webSearchQueries.push(query);
        let searchContent = '';
        try {
          const { webSearch, formatSearchResults } = await import('../../enrichment/search-api.js');
          searchContent = formatSearchResults(await webSearch(query));
        } catch (error) {
          const normalized = normalizeProviderError(error, 'openai_search_failed', true);
          searchContent = `Search failed: ${normalized.message}`;
        }
        input.push({
          type: 'function_call_output',
          call_id: call.call_id,
          output: searchContent,
        });
      }
    }

    throw buildProviderFailure('openai_tool_loop_exceeded', 'OpenAI exceeded the maximum Responses API tool rounds', true);
  }

  private async runWithChatWebSearch(
    client: any,
    request: DecisionRequest,
    framework: string,
    crmBlock: string,
    webSearchQueries: string[],
  ): Promise<{ raw: string; usage: ProviderUsageMetadata; webSearchUsed: boolean }> {
    const tools = [
      {
        type: 'function' as const,
        function: {
          name: 'search_web',
          description: 'Search the web for current information relevant to the decision request.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: 'The search query' },
            },
            required: ['query'],
          },
        },
      },
    ];

    const messages: any[] = [
      {
        role: 'system',
        content: 'You are Solomon\'s structured governance reasoning engine. Return ONLY valid JSON conforming exactly to the schema provided. Be specific, analytical, and case-grounded.',
      },
      { role: 'user', content: buildPrompt(request, framework, crmBlock) },
    ];

    const usage: ProviderUsageMetadata = {};
    let webSearchUsed = false;
    const maxRounds = 3;

    for (let round = 0; round < maxRounds; round++) {
      const response = await client.chat.completions.create({
        model: this.connector.model,
        max_tokens: 2000,
        tools,
        tool_choice: 'auto',
        messages,
      });

      usage.inputTokens = (usage.inputTokens ?? 0) + (response.usage?.prompt_tokens ?? 0);
      usage.outputTokens = (usage.outputTokens ?? 0) + (response.usage?.completion_tokens ?? 0);
      usage.totalTokens = (usage.totalTokens ?? 0) + (response.usage?.total_tokens ?? 0);

      const choice = response.choices[0];
      const message = choice.message;

      if (choice.finish_reason === 'tool_calls' && message.tool_calls?.length) {
        webSearchUsed = true;
        messages.push(message);

        for (const toolCall of message.tool_calls) {
          if (toolCall.function.name !== 'search_web') continue;

          let args: { query?: string } = {};
          try {
            args = JSON.parse(toolCall.function.arguments);
          } catch {
            args = {};
          }

          const query = args.query ?? '';
          webSearchQueries.push(query);

          let searchContent = '';
          try {
            const { webSearch, formatSearchResults } = await import('../../enrichment/search-api.js');
            const searchResult = await webSearch(query);
            searchContent = formatSearchResults(searchResult);
          } catch (error) {
            const normalized = normalizeProviderError(error, 'openai_search_failed', true);
            searchContent = `Search failed: ${normalized.message}`;
          }

          messages.push({
            role: 'tool',
            tool_call_id: toolCall.id,
            content: searchContent,
          });
        }
        continue;
      }

      const raw = message.content ?? '';
      return { raw, usage, webSearchUsed };
    }

    throw buildProviderFailure('openai_tool_loop_exceeded', 'OpenAI exceeded the maximum tool rounds', true);
  }
}

export const connectorModule: ProviderModule = {
  descriptor,
  createAdapter(connector) {
    return new OpenAIAdapter(connector, descriptor);
  },
};

export const providerModule = connectorModule;
