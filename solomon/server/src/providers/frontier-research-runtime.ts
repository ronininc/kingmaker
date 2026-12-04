// ── Frontier research runtime — the LIVE grounded alley-oop ───────────────────────────────────────
// Wires the grounded-frontier-controller to real search + a real brain, governed end to end:
//   • Solomon executes EVERY search through its own governed lane (enrichment/search-api.webSearch).
//     The brain decides WHAT to search (proposes follow-up queries); Solomon runs them. The brain
//     never fetches anything itself — no new attack surface.
//   • The brain synthesizes an answer + confidence over the accumulated corpus and proposes more
//     searches when the evidence is thin.
//   • The controller filters the surfaced sources by domain-authority, re-drives until confident,
//     refuses drifted answers, and never fabricates confidence.
// Everything is dependency-injected, so the search-drive + source-filter loop is provable with zero
// network; the real Anthropic synthesis is the operator-auth-gated live path.

import Anthropic from '@anthropic-ai/sdk';
import { loadClaudeCodeRunner, type ClaudeCodeAuth } from './claude-code-runtime.js';
import type { SearchResponse, SearchResult } from '../enrichment/search-api.js';
import { webSearch } from '../enrichment/search-api.js';
import { assertResearchEgressClean, redactResearchQuery } from '../runtime/egress-firewall.js';
import { assertFrontierEgressConsent } from '../runtime/frontier-egress-consent.js';
import { assertInternetAllowed } from '../runtime/internet-governance.js';
import { inspectModelOutput } from '../runtime/model-behavior-monitor.js';
import {
  runGroundedFrontier,
  type FrontierPassRunner,
  type GroundedFrontierConfig,
  type GroundedFrontierOutcome,
} from './grounded-frontier-controller.js';

export interface FrontierSynthesis {
  answer: string;
  confidence: number;
  /** The brain's proposed follow-up searches (Solomon executes them next round). */
  additionalQueries?: string[];
}

export interface FrontierResearchDeps {
  /** Solomon's governed web search — the ONLY way sources are fetched. */
  search: (query: string) => Promise<SearchResponse>;
  /** The attached brain: synthesize over the corpus; may propose more searches. */
  synthesize: (input: { question: string; corpus: SearchResult[]; directive?: string; round: number }) => Promise<FrontierSynthesis>;
  /** Hostile-inbound: is the brain's answer clean? */
  inspectAnswer: (answer: string) => boolean;
}

const MAX_SEARCHES_PER_ROUND = 4;

/**
 * A stateful pass runner (closure) for one research call: it holds a query queue (seeded with the
 * question, extended by the brain's follow-ups) and the accumulated corpus. Each pass runs the next
 * governed searches, asks the brain to synthesize, and reports the sources surfaced this round.
 */
export function createFrontierPassRunner(question: string, deps: FrontierResearchDeps): FrontierPassRunner {
  const pendingQueries: string[] = [question];
  const searchedQueries = new Set<string>();
  const corpus: SearchResult[] = [];
  const corpusUrls = new Set<string>();

  return async ({ round, directive }) => {
    const batch = pendingQueries.splice(0, pendingQueries.length)
      .filter((q) => q && q.trim() && !searchedQueries.has(q.toLowerCase().trim()))
      .slice(0, MAX_SEARCHES_PER_ROUND);
    const newSources: SearchResult[] = [];
    for (const query of batch) {
      searchedQueries.add(query.toLowerCase().trim());
      let response: SearchResponse | null = null;
      try { response = await deps.search(query); } catch { response = null; }
      for (const result of response?.results ?? []) {
        const key = (result.url ?? '').toLowerCase();
        if (key && !corpusUrls.has(key)) { corpusUrls.add(key); corpus.push(result); newSources.push(result); }
      }
    }

    const synthesis = await deps.synthesize({ question, corpus, directive, round });
    for (const q of synthesis.additionalQueries ?? []) {
      if (q && q.trim() && !searchedQueries.has(q.toLowerCase().trim())) pendingQueries.push(q);
    }

    return {
      answer: synthesis.answer,
      confidence: synthesis.confidence,
      sources: newSources.map((s) => ({ url: s.url, title: s.title, snippet: s.snippet })),
      driftClean: deps.inspectAnswer(synthesis.answer),
    };
  };
}

/**
 * Run one governed grounded-frontier research call. Fails closed unless online mode is on AND the
 * operator has consented to external_llm egress. Solomon controls every search; the controller
 * filters sources + re-drives until confident (or honestly gives up).
 */
export async function runFrontierResearch(
  input: { question: string; tenantId?: string; connectorId?: string } & GroundedFrontierConfig,
  deps: FrontierResearchDeps,
): Promise<GroundedFrontierOutcome> {
  assertInternetAllowed('frontier-research', 'grounded frontier research');
  assertFrontierEgressConsent({ tenantId: input.tenantId, connectorId: input.connectorId ?? 'anthropic' });
  const runner = createFrontierPassRunner(input.question, deps);
  return runGroundedFrontier(
    {
      query: input.question,
      confidenceThreshold: input.confidenceThreshold,
      maxRounds: input.maxRounds,
      minAcceptedSources: input.minAcceptedSources,
      minSourceRank: input.minSourceRank,
      onEvent: input.onEvent,
    },
    runner,
  );
}

// ── Default live deps: governed webSearch + a real Anthropic synthesis ────────────────────────────

const RESEARCH_SYSTEM = `You are Solomon's research synthesizer. You are given a question and a corpus of search results Solomon fetched for you. Answer ONLY from the corpus. Return ONLY JSON: {"answer": string, "confidence": number between 0 and 1, "additionalQueries": string[]}. confidence must reflect how well the corpus actually supports the answer — if the corpus is thin or off-topic, confidence must be LOW and additionalQueries must propose specific, authoritative searches to fill the gap. Never invent sources or facts not in the corpus.`;

function parseSynthesis(raw: string): FrontierSynthesis {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(cleaned); } catch { return { answer: '', confidence: 0, additionalQueries: [] }; }
  const confidence = typeof parsed.confidence === 'number' ? Math.min(1, Math.max(0, parsed.confidence)) : 0;
  return {
    answer: typeof parsed.answer === 'string' ? parsed.answer : '',
    confidence,
    additionalQueries: Array.isArray(parsed.additionalQueries) ? parsed.additionalQueries.filter((q): q is string => typeof q === 'string') : [],
  };
}

/** The real brain synthesis over Solomon's governed corpus (operator-auth-gated live path). */
export async function anthropicResearchSynthesize(
  input: { question: string; corpus: SearchResult[]; directive?: string; round: number },
  opts: { apiKey: string; model?: string; baseUrl?: string },
): Promise<FrontierSynthesis> {
  const corpusText = input.corpus.length
    ? input.corpus.map((s, i) => `[${i + 1}] ${s.title} — ${s.url}\n${s.snippet}`).join('\n\n')
    : '(no sources fetched yet)';
  const prompt = `Question: ${redactResearchQuery(input.question)}

Corpus (search results Solomon fetched):
${corpusText}
${input.directive ? `\n${input.directive}` : ''}
Return ONLY the JSON object.`;
  // Fail-closed backstop on the ACTUAL prompt that leaves.
  assertResearchEgressClean('external-llm', prompt, { reason: 'frontier research synthesis' });

  const client = new Anthropic({ apiKey: opts.apiKey, ...(opts.baseUrl ? { baseURL: opts.baseUrl } : {}) });
  const response = await client.messages.create({
    model: opts.model ?? 'claude-haiku-4-5-20251001',
    max_tokens: 1400,
    system: RESEARCH_SYSTEM,
    messages: [{ role: 'user', content: prompt }],
  });
  const block = response.content[0];
  const raw = block && block.type === 'text' ? block.text.trim() : '';
  return parseSynthesis(raw);
}

/** The real brain synthesis over the OAuth (subscription) path — runs through the Claude Code agent,
 *  so NO paid API key is required. Gated on the Agent SDK being installed (honest presence gate). */
export async function claudeCodeResearchSynthesize(
  input: { question: string; corpus: SearchResult[]; directive?: string; round: number },
  auth: ClaudeCodeAuth,
): Promise<FrontierSynthesis> {
  const runner = await loadClaudeCodeRunner();
  if (!runner) {
    throw new Error('FAIL_CLOSED: Claude Code Agent SDK not installed — required for OAuth (subscription) research.');
  }
  const corpusText = input.corpus.length
    ? input.corpus.map((s, i) => `[${i + 1}] ${s.title} — ${s.url}\n${s.snippet}`).join('\n\n')
    : '(no sources fetched yet)';
  const prompt = `Question: ${redactResearchQuery(input.question)}

Corpus (search results Solomon fetched):
${corpusText}
${input.directive ? `\n${input.directive}` : ''}
Return ONLY the JSON object.`;
  assertResearchEgressClean('external-llm', prompt, { reason: 'frontier research synthesis (oauth)' });
  const out = await runner.run({ prompt, system: RESEARCH_SYSTEM }, auth);
  return parseSynthesis(out.text);
}

/**
 * Build the default live deps from the resolved auth. NO paid API key is required: an OAuth
 * (subscription) token routes synthesis through the Claude Code agent; an API key uses the Messages
 * API. Solomon still runs every search through its governed lane + scans the answer for drift.
 */
export function defaultFrontierResearchDeps(auth: ClaudeCodeAuth, opts: { model?: string; baseUrl?: string } = {}): FrontierResearchDeps {
  return {
    search: webSearch,
    synthesize: (input) => auth.source === 'oauth'
      ? claudeCodeResearchSynthesize(input, auth)
      : anthropicResearchSynthesize(input, { apiKey: auth.token ?? '', model: opts.model, baseUrl: opts.baseUrl }),
    inspectAnswer: (answer) => inspectModelOutput({ output: answer, modelId: 'frontier-research' }).clean,
  };
}
