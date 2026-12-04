import Anthropic from '@anthropic-ai/sdk';
import type { DecisionRequest, EnrichedContext, ProviderReasoningResult, Verdict } from '../../../contracts/types.js';
import { logger } from '../utils/logging.js';
import { inferDomain } from '../utils/validation.js';
import { formatEnrichedContext, hasMeaningfulContext } from '../enrichment/context-formatter.js';
import { assertResearchEgressClean, redactResearchQuery } from '../runtime/egress-firewall.js';

const SYSTEM_PROMPT = `You are Solomon's structured governance reasoning engine. You analyze decision requests and return ONLY valid JSON conforming exactly to the schema provided. Never include prose outside the JSON. Be specific, analytical, and case-grounded — reference actual values, entities, and risk factors from the request. Avoid generic filler language.`;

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

export class AnthropicProvider {
  name = 'anthropic' as const;
  private client: Anthropic;

  constructor() {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error('FAIL_CLOSED: ANTHROPIC_API_KEY is not set');
    this.client = new Anthropic({ apiKey });
  }

  async isAvailable(): Promise<boolean> {
    try {
      await this.client.messages.create({
        model: process.env.ANTHROPIC_MODEL ?? 'claude-haiku-4-5-20251001',
        max_tokens: 5,
        messages: [{ role: 'user', content: 'ping' }],
      });
      return true;
    } catch (err) {
      logger.warn('anthropic', 'Availability check failed', err);
      return false;
    }
  }

  async runStructuredReasoning(request: DecisionRequest, context?: EnrichedContext): Promise<ProviderReasoningResult> {
    const framework = inferDomain(request.query, request.framework ?? request.domain);
    const model = process.env.ANTHROPIC_MODEL ?? 'claude-haiku-4-5-20251001';
    const webSearchEnabled = process.env.SOLOMON_WEB_SEARCH_ENABLED === 'true';

    // EGRESS FIREWALL: customer/CRM context must NEVER leave on the external-LLM research
    // lane — customer-context reasoning stays on the local model. The enriched context is
    // deliberately WITHHELD from the third-party prompt; only the operator's question +
    // framework reach Anthropic. (buildPrompt also runs the fail-closed backstop.)
    const crmBlock = '';
    const crmSources = context?.sources.filter((s) => s.success).map((s) => s.name) ?? [];

    logger.info('anthropic', 'Calling structured reasoning', { framework, model, webSearch: webSearchEnabled, crmInjected: false, crmWithheldFromExternal: !!(context && hasMeaningfulContext(context)) });

    let raw: string;
    let webSearchUsed = false;
    const webSearchQueries: string[] = [];

    try {
      if (webSearchEnabled) {
        // Web search path — multi-turn tool-use cycle
        const result = await this.runWithWebSearch(request, framework, model, crmBlock, webSearchQueries);
        raw = result.raw;
        webSearchUsed = result.webSearchUsed;
      } else {
        // Standard single-turn path
        const userPrompt = buildPrompt(request, framework, crmBlock);
        const response = await this.client.messages.create({
          model,
          max_tokens: 1500,
          system: SYSTEM_PROMPT,
          messages: [{ role: 'user', content: userPrompt }],
        });
        const block = response.content[0];
        if (block.type !== 'text') throw new Error('Unexpected content block type');
        raw = block.text.trim();
      }
    } catch (err) {
      logger.error('anthropic', 'Provider call failed', err);
      throw new Error(`FAIL_CLOSED: Anthropic provider failed: ${(err as Error).message}`);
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
    request: DecisionRequest,
    framework: string,
    model: string,
    crmBlock: string,
    webSearchQueries: string[],
  ): Promise<{ raw: string; webSearchUsed: boolean }> {
    const userPrompt = buildPrompt(request, framework, crmBlock);

    // Build tool definition for web search
    const tools: Anthropic.Tool[] = [
      {
        name: 'web_search',
        description: 'Search the web for current information relevant to the decision request.',
        input_schema: {
          type: 'object' as const,
          properties: {
            query: { type: 'string', description: 'The search query' },
          },
          required: ['query'],
        },
      },
    ];

    const messages: Anthropic.MessageParam[] = [
      { role: 'user', content: userPrompt },
    ];

    let webSearchUsed = false;
    const MAX_ROUNDS = 3;

    for (let round = 0; round < MAX_ROUNDS; round++) {
      const response = await this.client.messages.create({
        model,
        max_tokens: 2000,
        system: SYSTEM_PROMPT,
        tools,
        messages,
      });

      if (response.stop_reason === 'tool_use') {
        webSearchUsed = true;
        const toolResults: Anthropic.ToolResultBlockParam[] = [];

        for (const block of response.content) {
          if (block.type === 'tool_use' && block.name === 'web_search') {
            const input = block.input as { query?: string };
            const query = input.query ?? '';
            webSearchQueries.push(query);

            let searchContent = '';
            try {
              const { webSearch, formatSearchResults } = await import('../enrichment/search-api.js');
              const searchResult = await webSearch(query);
              searchContent = formatSearchResults(searchResult);
            } catch (err) {
              searchContent = `Search failed: ${(err as Error).message}`;
            }

            toolResults.push({
              type: 'tool_result',
              tool_use_id: block.id,
              content: searchContent,
            });
          }
        }

        messages.push({ role: 'assistant', content: response.content });
        messages.push({ role: 'user', content: toolResults });
        continue;
      }

      // stop_reason === 'end_turn' — extract text
      const textBlock = response.content.find((b) => b.type === 'text');
      if (!textBlock || textBlock.type !== 'text') {
        throw new Error('No text content in response');
      }
      return { raw: textBlock.text.trim(), webSearchUsed };
    }

    throw new Error('Web search loop exceeded max rounds without producing a response');
  }
}

function buildPrompt(request: DecisionRequest, framework: string, crmBlock: string): string {
  const valueNote = request.declaredValue
    ? `\nDeclared Value: $${request.declaredValue.toLocaleString()}`
    : '';
  // EGRESS FIREWALL: structuredInputs is operator/customer data (it rode around the
  // crmBlock withholding) — WITHHELD from the external prompt entirely. Only the
  // PII-redacted question + framework leave; customer-context reasoning stays local.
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
- confidence is a float 0.0–1.0 derived from data completeness, risk clarity, and policy alignment — not an arbitrary number
- Use only Response Language for human-readable JSON string values. Keep schema keys, enum values, identifiers, URLs, and source titles unchanged.
- confidenceDrivers must explain WHY confidence is at this level (specific factors, not labels)
- verdict must be analytically justified — not a safe middle-ground answer
- executiveSummary must reference specific values, entities, and risks from this request
- nextSteps must be tactical (what to test, what threshold to validate) — not bureaucratic (check with stakeholders)
- keyRisks must be specific to this case — not generic corporate risks
- changeMindFactors must be measurable and specific (e.g. "CAC below $X" not "better data")
- reasoningTrace must reference actual case specifics — not generic process labels
- If CRM business context was provided above, incorporate those figures into your analysis
- Return ONLY the JSON object, no markdown, no explanation`;

  // Fail-closed backstop: nothing customer/operational may ride this external-LLM prompt.
  assertResearchEgressClean('external-llm', prompt, { reason: 'anthropic reasoning prompt' });
  return prompt;
}

function parseProviderResponse(raw: string, model: string, fallbackFramework: string): ProviderReasoningResult {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    throw new Error(`FAIL_CLOSED: Provider returned invalid JSON: ${raw.slice(0, 200)}`);
  }

  const verdicts = ['APPROVED', 'CONDITIONS', 'ESCALATED', 'BLOCKED'];
  if (!verdicts.includes(parsed.verdict as string)) {
    throw new Error(`FAIL_CLOSED: Provider returned invalid verdict: ${parsed.verdict}`);
  }
  if (typeof parsed.confidence !== 'number' || parsed.confidence < 0 || parsed.confidence > 1) {
    throw new Error(`FAIL_CLOSED: Provider returned invalid confidence: ${parsed.confidence}`);
  }
  if (!Array.isArray(parsed.reasoningTrace) || parsed.reasoningTrace.length < 1) {
    throw new Error('FAIL_CLOSED: Provider returned empty reasoningTrace');
  }
  if (!Array.isArray(parsed.nextSteps)) {
    throw new Error('FAIL_CLOSED: Provider returned no nextSteps');
  }

  return {
    framework: (parsed.framework as string) || fallbackFramework,
    confidence: parsed.confidence as number,
    confidenceDrivers: Array.isArray(parsed.confidenceDrivers) ? parsed.confidenceDrivers as string[] : [`Confidence ${((parsed.confidence as number) * 100).toFixed(0)}% assessed by Anthropic Runtime`],
    verdict: parsed.verdict as Verdict,
    providerDisplayName: 'Anthropic Runtime',
    executiveSummary: typeof parsed.executiveSummary === 'string' ? parsed.executiveSummary : '',
    nextSteps: parsed.nextSteps as string[],
    keyRisks: Array.isArray(parsed.keyRisks) ? parsed.keyRisks as string[] : [],
    changeMindFactors: Array.isArray(parsed.changeMindFactors) ? parsed.changeMindFactors as string[] : [],
    reasoningTrace: parsed.reasoningTrace as any[],
    rawModel: model,
  };
}
