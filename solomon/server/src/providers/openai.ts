import type { DecisionRequest, EnrichedContext, ProviderReasoningResult, Verdict } from '../../../contracts/types.js';
import { logger } from '../utils/logging.js';
import { inferDomain } from '../utils/validation.js';
import { formatEnrichedContext, hasMeaningfulContext } from '../enrichment/context-formatter.js';
import { assertResearchEgressClean, redactResearchQuery } from '../runtime/egress-firewall.js';
import {
  SOLOMON_OPENAI_DEFAULT_MODEL,
  SOLOMON_OPENAI_DEFAULT_REASONING_EFFORT,
} from './openai-intelligence-profile.js';

const REASONING_SCHEMA = `{
  "framework": "string — the identified domain/framework",
  "confidence": number_0_to_1,
  "confidenceDrivers": ["array of specific factors that determine confidence level"],
  "verdict": "APPROVED | CONDITIONS | ESCALATED | BLOCKED",  "executiveSummary": "2-4 sentence operator-grade summary referencing specific case details",
  "nextSteps": ["tactical, specific action strings — not bureaucratic filler"],
  "keyRisks": ["specific downside factors for this case"],
  "changeMindFactors": ["exact facts or thresholds that would change the verdict"],
  "reasoningTrace": [
    {"step": "string", "reasoning": "case-specific analytical reasoning", "confidence": number_0_to_1}
  ]
}`;

/**
 * OpenAI provider implementation.
 * Requires OPENAI_API_KEY and OPENAI_MODEL env vars.
 * Architecture mirrors AnthropicProvider — swap without touching runtime.
 */
export class OpenAIProvider {
  name = 'openai' as const;

  constructor() {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error('FAIL_CLOSED: OPENAI_API_KEY is not set');
  }

  async isAvailable(): Promise<boolean> {
    try {
      const OpenAI = (await import('openai')).default;
      const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, baseURL: process.env.OPENAI_BASE_URL || undefined });
      await client.chat.completions.create({
        model: process.env.OPENAI_MODEL ?? SOLOMON_OPENAI_DEFAULT_MODEL,
        max_completion_tokens: 16,
        reasoning_effort: 'none',
        messages: [{ role: 'user', content: 'ping' }],
      } as any);
      return true;
    } catch (err) {
      logger.warn('openai', 'Availability check failed', err);
      return false;
    }
  }

  async runStructuredReasoning(request: DecisionRequest, context?: EnrichedContext): Promise<ProviderReasoningResult> {
    const framework = inferDomain(request.query, request.framework ?? request.domain);
    const model = process.env.OPENAI_MODEL ?? SOLOMON_OPENAI_DEFAULT_MODEL;
    const webSearchEnabled = process.env.SOLOMON_WEB_SEARCH_ENABLED === 'true';

    // EGRESS FIREWALL: customer/CRM context is WITHHELD from the external-LLM research
    // lane — customer-context reasoning stays local; only the operator's question reaches
    // OpenAI. (buildPrompt runs the fail-closed backstop.)
    const crmBlock = '';
    const crmSources = context?.sources.filter((s) => s.success).map((s) => s.name) ?? [];

    let OpenAI: any;
    try {
      OpenAI = (await import('openai')).default;
    } catch {
      throw new Error('FAIL_CLOSED: openai package not installed. Run: npm install openai');
    }

    const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, baseURL: process.env.OPENAI_BASE_URL || undefined });
    logger.info('openai', 'Calling structured reasoning', { framework, model, webSearch: webSearchEnabled, crmInjected: !!crmBlock });

    let raw: string;
    let webSearchUsed = false;
    const webSearchQueries: string[] = [];

    try {
      if (webSearchEnabled) {
        const result = await this.runWithWebSearch(client, request, framework, model, crmBlock, webSearchQueries);
        raw = result.raw;
        webSearchUsed = result.webSearchUsed;
      } else {
        const prompt = buildPrompt(request, framework, crmBlock);
        const response = await client.chat.completions.create({
          model,
          max_completion_tokens: 4_000,
          reasoning_effort: SOLOMON_OPENAI_DEFAULT_REASONING_EFFORT,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: 'You are Solomon\'s structured governance reasoning engine. Return ONLY valid JSON conforming exactly to the schema provided. Be specific, analytical, and case-grounded.' },
            { role: 'user', content: prompt },
          ],
        } as any);
        raw = response.choices[0]?.message?.content ?? '';
      }
    } catch (err) {
      logger.error('openai', 'Provider call failed', err);
      throw new Error(`FAIL_CLOSED: OpenAI provider failed: ${(err as Error).message}`);
    }

    const result = parseProviderResponse(raw, model, framework);
    return {
      ...result,
      webSearchUsed,
      webSearchQueries: webSearchUsed ? webSearchQueries : undefined,
      crmDataInjected: !!crmBlock,
      crmSources: crmSources.length > 0 ? crmSources : undefined,
    };
  }

  private async runWithWebSearch(
    client: any,
    request: DecisionRequest,
    framework: string,
    model: string,
    crmBlock: string,
    webSearchQueries: string[],
  ): Promise<{ raw: string; webSearchUsed: boolean }> {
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
      { role: 'system', content: 'You are Solomon\'s structured governance reasoning engine. Return ONLY valid JSON conforming exactly to the schema provided. Be specific, analytical, and case-grounded.' },
      { role: 'user', content: buildPrompt(request, framework, crmBlock) },
    ];

    let webSearchUsed = false;
    const MAX_ROUNDS = 3;

    for (let round = 0; round < MAX_ROUNDS; round++) {
      const response = await client.chat.completions.create({
        model,
        max_completion_tokens: 2_000,
        reasoning_effort: 'none',
        tools,
        tool_choice: 'auto',
        messages,
      } as any);

      const choice = response.choices[0];
      const msg = choice.message;

      if (choice.finish_reason === 'tool_calls' && msg.tool_calls?.length) {
        webSearchUsed = true;
        messages.push(msg);

        for (const tc of msg.tool_calls) {
          if (tc.function.name === 'search_web') {
            let args: { query?: string };
            try {
              args = JSON.parse(tc.function.arguments);
            } catch {
              args = {};
            }
            const query = args.query ?? '';
            webSearchQueries.push(query);

            let searchContent = '';
            try {
              const { webSearch, formatSearchResults } = await import('../enrichment/search-api.js');
              const searchResult = await webSearch(query);
              searchContent = formatSearchResults(searchResult);
            } catch (err) {
              searchContent = `Search failed: ${(err as Error).message}`;
            }

            messages.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: searchContent,
            });
          }
        }
        continue;
      }

      const raw = msg.content ?? '';
      return { raw, webSearchUsed };
    }

    throw new Error('Web search loop exceeded max rounds without producing a response');
  }
}

function buildPrompt(request: DecisionRequest, framework: string, crmBlock: string): string {
  const valueNote = request.declaredValue
    ? `\nDeclared Value: $${request.declaredValue.toLocaleString()}`
    : '';
  // EGRESS FIREWALL: structuredInputs (operator/customer data) withheld from the external
  // prompt; only the PII-redacted question + framework leave.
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
- confidence is a float 0.0–1.0 derived from data completeness, risk clarity, and policy alignment
- Use only Response Language for human-readable JSON string values. Keep schema keys, enum values, identifiers, URLs, and source titles unchanged.
- confidenceDrivers must explain WHY confidence is at this level (specific factors, not labels)
- verdict must be analytically justified — not a safe middle-ground answer
- executiveSummary must reference specific values, entities, and risks from this request
- nextSteps must be tactical — not bureaucratic
- keyRisks must be specific to this case
- changeMindFactors must be measurable and specific
- reasoningTrace must reference actual case specifics
- If CRM business context was provided above, incorporate those figures into your analysis
- Return ONLY the JSON object`;

  // Fail-closed backstop: nothing customer/operational may ride this external-LLM prompt.
  assertResearchEgressClean('external-llm', prompt, { reason: 'openai reasoning prompt' });
  return prompt;
}

function parseProviderResponse(raw: string, model: string, fallbackFramework: string): ProviderReasoningResult {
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
    confidenceDrivers: Array.isArray(parsed.confidenceDrivers) ? parsed.confidenceDrivers as string[] : ['Confidence assessed by OpenAI Runtime'],
    verdict: parsed.verdict as Verdict,
    providerDisplayName: 'OpenAI Runtime',
    executiveSummary: typeof parsed.executiveSummary === 'string' ? parsed.executiveSummary : '',
    nextSteps: parsed.nextSteps as string[],
    keyRisks: Array.isArray(parsed.keyRisks) ? parsed.keyRisks as string[] : [],
    changeMindFactors: Array.isArray(parsed.changeMindFactors) ? parsed.changeMindFactors as string[] : [],
    reasoningTrace: parsed.reasoningTrace as any[],
    rawModel: model,
  };
}
