import type { DecisionRequest } from '../../../../contracts/types.js';
import { inferDomain } from '../../utils/validation.js';
import { assertResearchEgressClean, redactResearchQuery } from '../../runtime/egress-firewall.js';
import { logger } from '../../utils/logging.js';
import { withBudget, PROVIDER_CALL_BUDGET_MS } from '../../utils/budget.js';
import type { ProviderConnectorConfig, ProviderModule, ProviderRunContext, ProviderRunResult, ProviderUsageMetadata } from '../contracts.js';
import { buildProviderFailure } from '../contracts.js';
import { detectOperatorStake } from '../../intelligence/operator-stake.js';
import {
  buildPerplexityEnvelope,
  normalizePerplexityJson,
  postPerplexityEnvelope,
  type PerplexityRetrievalPayload,
} from './client.js';

const SYSTEM_PROMPT = [
  'You are Solomon subordinate retrieval.',
  'You do not make the final decision.',
  'Return only JSON with this exact shape:',
  '{"summary":"string","confidence":0.0,"keyDrivers":["..."],"uncertaintyStatement":"string","contradictions":["..."],"sources":[{"title":"string","url":"https://...","weight":0.0}]}',
  'Only include contradictions when sources materially conflict.',
  'Confidence must be between 0.0 and 1.0.',
].join(' ');

function buildRetrievalPrompt(request: DecisionRequest, framework: string, searchDomainHint: string | null): string {
  const valueLine = request.declaredValue !== undefined ? `Declared value: ${request.declaredValue}` : 'Declared value: none';
  const domainHint = searchDomainHint ? `Bound search domain: ${searchDomainHint}` : 'Bound search domain: none';
  const prompt = [
    'Gather external retrieval context for Solomon.',
    `Framework: ${framework}`,
    valueLine,
    domainHint,
    `Query: ${redactResearchQuery(request.query)}`,
    'Return only the JSON object.',
  ].join('\n');
  // Fail-closed backstop: no customer/operational data may ride the Perplexity research lane.
  assertResearchEgressClean('search', prompt, { reason: 'perplexity retrieval prompt' });
  return prompt;
}

function maxCitations(connector: ProviderConnectorConfig): number {
  const raw = Number(connector.config.maxCitations ?? 5);
  if (!Number.isFinite(raw) || raw <= 0) return 5;
  return Math.min(8, Math.max(1, Math.trunc(raw)));
}

export type PerplexityRoutingMode = 'disabled' | 'optional' | 'required';

export function resolvePerplexityRoutingMode(request: DecisionRequest): PerplexityRoutingMode {
  const query = request.query.toLowerCase();
  if (request.structuredInputs?.disableExternalRetrieval === true) return 'disabled';
  if (
    request.structuredInputs?.retrievalProvider === 'perplexity'
    || request.structuredInputs?.providerPreference === 'perplexity'
    || request.structuredInputs?.requireExternalRetrieval === true
    || request.structuredInputs?.retrievalPolicy === 'required'
    || request.tags?.includes('perplexity')
  ) {
    return 'required';
  }
  if (request.structuredInputs?.retrievalPolicy === 'optional') {
    return 'optional';
  }
  // Reach out for anything time-sensitive, factual, or current-events — grounded truth beats a
  // model guess (deterministic-truth doctrine). 'optional' fails gracefully to model-only when no
  // source is reachable, so broadening this only ever ADDS real evidence and never fabricates it.
  if (/\b(latest|current|currently|recent|happen\w*|today|tonight|now|this\s+(?:week|month|year)|news|update|outlook|forecast|weather|rain\w*|snow\w*|storm\w*|temperature|humid\w*|chance|likelihood|probability|crash|market|inflation|rates?|regulation|vendor|supplier|pric\w*|cost\w*|renewal|stock|score|schedule|hours|near\s+me|who\s+(?:is|are|won|makes)|what(?:'s|\s+is|\s+are|\s+was)\s+the|where\s+(?:is|can|are)|when\s+(?:is|did|does|will)|how\s+(?:much|many|do\s+i))\b/.test(query)) {
    return 'optional';
  }

  // A DECISION WITH THE OPERATOR'S MONEY AT STAKE IS WORTH LOOKING UP, even when
  // it uses none of the words above.
  //
  // This is the same failure as the inquiry pipeline's research-signal list, one
  // layer earlier, and it was found the same way — by measuring. "should I raise
  // prices on my lunch menu?" reached retrieval only because "prices" happens to
  // match pric\w*; "should I switch from Clover to Toast?" matched nothing and
  // returned 'disabled', so the approval step below was never even consulted. Two
  // questions of identical consequence, separated by whether the operator's own
  // vocabulary intersected a keyword list.
  //
  // 'optional' rather than 'required' deliberately: optional adds real evidence
  // when a source is reachable and falls back to model-only when none is, so this
  // can only ever ADD grounding and never fabricates or hard-fails a decision.
  if (detectOperatorStake(request.query ?? '').dominatesCasual) {
    return 'optional';
  }

  return 'disabled';
}

export function shouldUsePerplexityForRequest(request: DecisionRequest): boolean {
  return resolvePerplexityRoutingMode(request) !== 'disabled';
}

export async function executePerplexityRetrieval(
  connector: ProviderConnectorConfig,
  _descriptor: ProviderModule['descriptor'],
  context: ProviderRunContext,
): Promise<ProviderRunResult & { normalized: { normalizedPayload: PerplexityRetrievalPayload } }> {
  if (!context.request) {
    throw new Error('FAIL_CLOSED: Perplexity retrieval requires a decision request');
  }
  if (context.capability !== 'retrieval') {
    throw new Error('FAIL_CLOSED: Perplexity connector only supports retrieval');
  }

  const framework = inferDomain(context.request.query, context.request.framework ?? context.request.domain);
  const envelope = buildPerplexityEnvelope(connector, context.request, framework);
  logger.audit('provider-perplexity', 'Governed retrieval started', {
    connectorId: connector.id,
    queryHash: envelope.queryHash,
    retrievalIntent: envelope.retrievalIntent,
  });

  const response = await withBudget(PROVIDER_CALL_BUDGET_MS, 'perplexity-retrieval', async () => {
    return postPerplexityEnvelope(connector, {
      model: connector.model || 'sonar',
      temperature: 0,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildRetrievalPrompt(context.request!, framework, envelope.searchDomainHint) },
      ],
    });
  });

  const raw = response.json.choices?.[0]?.message?.content?.trim() ?? '';
  if (!raw) {
    throw buildProviderFailure('perplexity_empty_response', 'Perplexity returned no retrieval content');
  }

  const parsed = normalizePerplexityJson(raw, response.json.citations ?? [], maxCitations(connector));
  const usage: ProviderUsageMetadata = {
    latencyMs: response.latencyMs,
    inputTokens: response.json.usage?.prompt_tokens,
    outputTokens: response.json.usage?.completion_tokens,
    totalTokens: response.json.usage?.total_tokens,
  };

  logger.audit('provider-perplexity', 'Governed retrieval completed', {
    connectorId: connector.id,
    queryHash: envelope.queryHash,
    citations: parsed.sources.length,
    contradictions: parsed.contradictions.length,
    confidence: parsed.confidence,
  });

  return {
    connectorId: connector.id,
    connectorType: connector.type,
    connectorRuntimeType: connector.connectorType,
    connectorLabel: connector.label,
    providerLabel: connector.label,
    capabilities: {
      declared: ['retrieval'],
      textGeneration: false,
      structuredJson: true,
      toolCalling: false,
      imageInput: false,
      streaming: false,
      contextWindow: 32_000,
    },
    capabilityUsed: 'retrieval',
    usage,
    normalized: {
      sourceConnectorId: connector.id,
      sourceConnectorType: connector.type,
      sourceConnectorRuntimeType: connector.connectorType,
      sourceConnectorLabel: connector.label,
      capabilityUsed: 'retrieval',
      payloadKind: 'custom',
      normalizedPayload: parsed,
      confidence: parsed.confidence,
      integrityFlags: [
        'SUBORDINATE_RETRIEVAL_ONLY',
        'ADJUDICATION_REQUIRED',
      ],
      executionMetadata: usage,
    },
  };
}

