import type { DecisionRequest, ProviderReasoningResult, ReasoningTrace, Verdict } from '../../../../contracts/types.js';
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
} from '../contracts.js';
import { normalizeProviderError } from '../contracts.js';
import {
  loadClaudeCodeRunner,
  resolveClaudeCodeAuth,
  type ClaudeCodeRunner,
} from '../claude-code-runtime.js';

// Claude Code / Claude Agent SDK connector — the agentic Claude leg. Unlike the single-completion
// adapters, this drives Claude Code's tool-using agent loop (via the injected/lazy-loaded runner).
// It applies the SAME egress firewall on the outbound prompt, and its output — including the agent's
// reasoning and any tools it invoked — rides the SAME hostile-inbound inspection at the fan-out
// boundary as every other external provider. Auth resolves to a sealed subscription OAuth token
// first (from `claude setup-token`), then an API key; absent SDK or auth ⇒ honest UNAVAILABLE.

const SYSTEM_PROMPT = `You are Solomon's structured governance reasoning engine. You analyze decision requests and return ONLY valid JSON conforming exactly to the schema provided. Never include prose outside the JSON. Be specific, analytical, and case-grounded - reference actual values, entities, and risk factors from the request. Avoid generic filler language.`;

const REASONING_SCHEMA = `{
  "framework": "string - the identified domain/framework",
  "confidence": number_0_to_1,
  "confidenceDrivers": ["array of specific factors that determine confidence level"],
  "verdict": "APPROVED | CONDITIONS | ESCALATED | BLOCKED",
  "executiveSummary": "2-4 sentence operator-grade summary referencing specific case details",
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
    label: 'API Key (optional with subscription OAuth)',
    secret: true,
    required: false,
    placeholder: 'sk-ant-api03-...',
    description: 'Anthropic API key. Optional — leave blank to use a Claude Code subscription token stored via `claude setup-token`.',
  },
] as const;

const descriptor = {
  type: 'claude-code',
  connectorType: 'llm',
  label: 'Claude Code Runtime',
  description: 'Agentic Claude leg via the Claude Agent SDK. Subscription OAuth (claude setup-token) or API key.',
  defaultModel: 'claude-sonnet-5',
  supportsModel: true,
  supportsEndpoint: false,
  supportsBaseUrl: false,
  defaultAuthType: 'api_key',
  allowedAuthTypes: ['api_key'],
  capabilities: {
    declared: ['text_generation', 'structured_json', 'tool_calling'],
    textGeneration: true,
    structuredJson: true,
    toolCalling: true,
    imageInput: false,
    streaming: false,
    contextWindow: 200_000,
  },
  defaultCapabilities: ['text_generation', 'structured_json'],
  supportedCapabilities: ['text_generation', 'structured_json', 'tool_calling'],
  authFields,
  authFieldMap: { api_key: authFields },
  configFields: [],
  routeFields: [],
  metadataFields: [],
  healthCheckDescription: 'Presence gate: Agent SDK installed AND auth (subscription OAuth or API key) resolvable.',
} as const;

function assertCapabilities(capabilities: ProviderCapabilities, context: ProviderRunContext): void {
  if (context.requireStructuredJson && !capabilities.structuredJson) {
    throw new Error('FAIL_CLOSED: Claude Code connector does not support structured JSON mode');
  }
  if (context.allowImageInput && !capabilities.imageInput) {
    throw new Error('FAIL_CLOSED: Claude Code connector does not support image input');
  }
  if (context.allowStreaming && !capabilities.streaming) {
    throw new Error('FAIL_CLOSED: Claude Code connector does not support streaming');
  }
}

function buildPrompt(request: DecisionRequest, framework: string): string {
  const valueNote = request.declaredValue ? `\nDeclared Value: $${request.declaredValue.toLocaleString()}` : '';
  const tags = request.tags?.length ? `\nTags: ${request.tags.join(', ')}` : '';
  const mode = request.governanceMode ?? 'standard';
  const responseLanguage = request.preferredLanguage ?? request.language ?? 'en';

  const prompt = `GOVERNANCE DECISION REQUEST
Framework: ${framework}
Governance Mode: ${mode}${valueNote}${tags}
Response Language: ${responseLanguage}
Query: ${redactResearchQuery(request.query)}
Return structured JSON matching this schema exactly:
${REASONING_SCHEMA}

Critical requirements:
- confidence is a float 0.0-1.0 derived from data completeness, risk clarity, and policy alignment - not an arbitrary number
- Use only Response Language for human-readable JSON string values. Keep schema keys, enum values, identifiers, URLs, and source titles unchanged.
- confidenceDrivers must explain WHY confidence is at this level (specific factors, not labels)
- verdict must be analytically justified - not a safe middle-ground answer
- executiveSummary must reference specific values, entities, and risks from this request
- nextSteps must be tactical (what to test, what threshold to validate) - not bureaucratic
- keyRisks must be specific to this case - not generic corporate risks
- changeMindFactors must be measurable and specific
- reasoningTrace must reference actual case specifics - not generic process labels
- Return ONLY the JSON object, no markdown, no explanation`;

  // Fail-closed backstop on the ACTUAL prompt that leaves (not a reconstruction).
  assertResearchEgressClean('external-llm', prompt, { reason: 'claude-code adapter prompt' });
  return prompt;
}

function parseProviderResponse(raw: string, model: string, providerLabel: string, fallbackFramework: string): ProviderReasoningResult {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(`FAIL_CLOSED: Claude Code returned invalid JSON: ${raw.slice(0, 200)}`);
  }

  const verdicts = ['APPROVED', 'CONDITIONS', 'ESCALATED', 'BLOCKED'];
  if (!verdicts.includes(parsed.verdict as string)) {
    throw new Error(`FAIL_CLOSED: Claude Code returned invalid verdict: ${parsed.verdict}`);
  }
  if (typeof parsed.confidence !== 'number' || parsed.confidence < 0 || parsed.confidence > 1) {
    throw new Error(`FAIL_CLOSED: Claude Code returned invalid confidence: ${parsed.confidence}`);
  }
  if (!Array.isArray(parsed.reasoningTrace) || parsed.reasoningTrace.length < 1) {
    throw new Error('FAIL_CLOSED: Claude Code returned empty reasoningTrace');
  }
  if (!Array.isArray(parsed.nextSteps)) {
    throw new Error('FAIL_CLOSED: Claude Code returned no nextSteps');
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
    reasoningTrace: parsed.reasoningTrace as ReasoningTrace[],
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

export class ClaudeCodeAdapter implements ProviderAdapter {
  constructor(
    public connector: Parameters<ProviderModule['createAdapter']>[0],
    public descriptor: ProviderModule['descriptor'],
    private runnerLoader: () => Promise<ClaudeCodeRunner | null> = loadClaudeCodeRunner,
  ) {}

  supportsCapability(capability: ConnectorCapability): boolean {
    return this.connector.capabilities.includes(capability);
  }

  async isAvailable() {
    const runner = await this.runnerLoader();
    if (!runner) {
      return buildUnavailableHealth(this.connector, 'Claude Code Agent SDK not installed (npm i @anthropic-ai/claude-agent-sdk)');
    }
    const auth = resolveClaudeCodeAuth(this.connector.auth.apiKey);
    if (auth.source === 'none') {
      return buildUnavailableHealth(this.connector, 'No Claude Code auth: run `claude setup-token` (subscription) or set an API key');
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
      message: `Claude Code ready (auth: ${auth.source})`,
    };
  }

  async execute(context: ProviderRunContext) {
    assertCapabilities(this.descriptor.capabilities, context);
    if (!context.request) {
      throw new Error('FAIL_CLOSED: Claude Code connector execution requires a decision request');
    }
    // CONSENT GATE: reaching an external brain is egress — requires an approved external_llm grant.
    assertFrontierEgressConsent({ tenantId: context.request.tenantId, connectorId: this.connector.type });

    const framework = inferDomain(context.request.query, context.request.framework ?? context.request.domain);
    const prompt = buildPrompt(context.request, framework); // egress firewall runs here

    const runner = await this.runnerLoader();
    if (!runner) {
      throw new Error('FAIL_CLOSED: Claude Code Agent SDK is not installed');
    }
    const auth = resolveClaudeCodeAuth(this.connector.auth.apiKey);
    if (auth.source === 'none') {
      throw new Error('FAIL_CLOSED: Claude Code has no resolvable auth (subscription OAuth token or API key)');
    }

    const start = Date.now();
    let out;
    try {
      out = await runner.run({ prompt, system: SYSTEM_PROMPT, model: this.connector.model }, auth);
    } catch (error) {
      const normalized = normalizeProviderError(error, 'claude_code_request_failed', true);
      logger.error('provider-claude-code', 'Agentic reasoning failed', normalized);
      throw new Error(`FAIL_CLOSED: ${normalized.message}`);
    }

    const parsed = parseProviderResponse(out.text, this.connector.model, this.connector.label, framework);
    const latencyMs = Date.now() - start;

    // Surface the AGENT's own reasoning + invoked tools into the reasoning trace so (a) they are
    // captured for the governed distillation loop and (b) the hostile-inbound inspection scans them
    // (an agent's tool invocations are a bigger hostile surface than a chat completion).
    const agentTrace: ReasoningTrace[] = [
      ...(out.reasoning ?? []).map((reasoning, index) => ({ step: `agent-reasoning-${index + 1}`, reasoning, confidence: parsed.confidence })),
      ...(out.toolCalls && out.toolCalls.length > 0
        ? [{ step: 'agent-tool-calls', reasoning: `tools invoked: ${out.toolCalls.join(', ')}`, confidence: parsed.confidence }]
        : []),
    ];
    const reasoningTrace = [...parsed.reasoningTrace, ...agentTrace];

    return {
      connectorId: this.connector.id,
      connectorType: this.connector.type,
      connectorRuntimeType: this.connector.connectorType,
      connectorLabel: this.connector.label,
      providerLabel: this.connector.label,
      capabilities: this.descriptor.capabilities,
      capabilityUsed: context.capability,
      usage: { ...out.usage, latencyMs },
      normalized: {
        sourceConnectorId: this.connector.id,
        sourceConnectorType: this.connector.type,
        sourceConnectorRuntimeType: this.connector.connectorType,
        sourceConnectorLabel: this.connector.label,
        capabilityUsed: context.capability,
        payloadKind: 'reasoning',
        normalizedPayload: { ...parsed, reasoningTrace },
        confidence: parsed.confidence,
        integrityFlags: [
          `CLAUDE_CODE_AUTH_${auth.source.toUpperCase()}`,
          out.toolCalls && out.toolCalls.length > 0 ? 'AGENT_TOOLS_USED' : 'AGENT_TOOLS_NOT_USED',
        ],
        executionMetadata: { ...out.usage, latencyMs },
      },
      result: {
        ...parsed,
        reasoningTrace,
        providerDisplayName: this.connector.label,
        webSearchUsed: !!(out.toolCalls && out.toolCalls.length > 0),
        rawModel: this.connector.model,
      },
    };
  }
}

/** Factory that allows injecting a runner loader (used by tests); production uses the lazy SDK loader. */
export function createClaudeCodeAdapter(
  connector: Parameters<ProviderModule['createAdapter']>[0],
  runnerLoader?: () => Promise<ClaudeCodeRunner | null>,
): ClaudeCodeAdapter {
  return new ClaudeCodeAdapter(connector, descriptor, runnerLoader);
}

export const connectorModule: ProviderModule = {
  descriptor,
  createAdapter(connector) {
    return new ClaudeCodeAdapter(connector, descriptor);
  },
};

export const providerModule = connectorModule;
