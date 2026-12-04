type DecisionRequest = { query: string; tenantId?: string; userId?: string };

type IntentClassification = {
  signals?: string[];
  confidence: number;
};

type ReasoningTrace = {
  step: string;
  reasoning: string;
  confidence: number;
};

type InformationalResult = {
  framework: string;
  confidence: number;
  confidenceDrivers: string[];
  verdict: "CONDITIONS" | "ESCALATED" | "BLOCKED";
  providerDisplayName: string;
  executiveSummary: string;
  nextSteps: string[];
  keyRisks: string[];
  changeMindFactors: string[];
  reasoningTrace: ReasoningTrace[];
  rawModel: string;
  intentType: string;
  topicLabel: string;
  sources?: Array<{ url: string; title: string; relevantPassage?: string }>;
  /** TRUE when the grounding was SUMMARIES ONLY (snippet fallback, no page body read). Propagated
   *  from GroundedAnswer.belowStrictFloor so the turn service can mark the answer's evidence as a
   *  shallow read rather than a full deep-read ONLINE_PROVEN. */
  belowStrictFloor?: boolean;
  /** Deterministic provenance result that must survive optional model phrasing. */
  historicalCheckSummary?: string;
  /** Set when the research came back off-topic or empty: what was searched and what would settle it. */
  researchMiss?: ResearchMiss;
};

const TOPIC_CONTENT: Record<string, {
  topicLabel: string;
  definition: string;
  howToUse: string[];
  benchmarks: string[];
  relatedTerms: string[];
}> = {
  PROFIT_MARGIN: {
    topicLabel: "Profit Margin",
    definition:
      "Profit margin = profit / revenue. Gross margin measures revenue after direct cost of goods or services. Net margin measures revenue after all operating costs. A margin improvement plan should separate pricing, cost control, product mix, labor efficiency, waste reduction, vendor leverage, and repeat revenue instead of giving generic business advice.",
    howToUse: [
      "Start with the current margin baseline, then calculate the dollar gap between current profit and the target profit.",
      "Pricing: test controlled price increases where demand is least sensitive and value is clearly visible.",
      "Cost reduction: target the top 3 cost drivers first, usually labor, COGS, vendor cost, overhead, rework, waste, or carrying cost.",
      "Labor efficiency: increase revenue per labor hour without cutting staff or degrading customer experience.",
      "Product mix: shift attention toward higher-margin products, services, bundles, upgrades, and add-ons.",
      "Repeat revenue: increase returning customers because acquisition cost is already paid.",
    ],
    benchmarks: [
      "Raising prices incorrectly can reduce volume and hurt total profit.",
      "Cutting the wrong costs can damage customer experience.",
      "Ignoring cost structure differences between business types leads to bad strategy.",
      "Without baseline margin data, improvements cannot be precisely calculated.",
    ],
    relatedTerms: ["Pricing", "Cost Reduction", "Revenue Growth", "Unit Economics"],
  },

  PRICING: {
    topicLabel: "Pricing",
    definition:
      "Pricing is the process of setting what customers pay relative to value, cost, competition, and demand sensitivity. Better pricing improves profit when the customer sees enough value to accept the price and when churn, close rate, and repeat purchase behavior stay healthy.",
    howToUse: [
      "Pricing: a 5-10% price increase can flow heavily to margin if churn and conversion stay flat.",
      "Test price increases on new deals first, then grandfather or gradually migrate existing customers.",
      "Segment customers by price sensitivity before changing prices.",
      "Use bundles, add-ons, premium options, and value framing to raise average ticket without making the base offer feel overpriced.",
      "Track close rate, churn, repeat purchase rate, complaint rate, refund rate, and average transaction value after pricing changes.",
      "Keep pricing competitive by improving perceived value before raising the visible base price.",
    ],
    benchmarks: [
      "Small price increases can create large margin gains if volume remains stable.",
      "Bad pricing can reduce demand faster than it improves margin.",
      "A pricing change is not safe until close rate, churn, and repeat purchase behavior are watched after the test.",
      "Pricing must be compared against competitors and customer value perception.",
    ],
    relatedTerms: ["Profit Margin", "Average Ticket", "Price Elasticity", "Churn"],
  },

  COST_REDUCTION: {
    topicLabel: "Cost Reduction",
    definition:
      "Cost reduction improves profit by lowering waste, vendor cost, rework, overhead, carrying cost, or inefficient labor use. The best cuts remove leakage without harming the customer experience.",
    howToUse: [
      "Rank cost categories from largest to smallest before cutting anything.",
      "Renegotiate recurring vendor costs and compare alternate suppliers.",
      "Reduce waste, spoilage, rework, refunds, returns, idle labor time, and unnecessary manual admin.",
      "Cut process leakage before cutting people.",
      "Track customer experience metrics after every cost reduction.",
    ],
    benchmarks: [
      "Cutting a large cost category by 5-10% usually matters more than cutting small categories aggressively.",
      "Customer-facing quality cuts can reduce revenue later.",
      "Cost reduction should be tracked against service quality.",
    ],
    relatedTerms: ["Profit Margin", "Vendor Cost", "Operating Expense", "Waste"],
  },

  REVENUE_GROWTH: {
    topicLabel: "Revenue Growth",
    definition:
      "Revenue growth increases sales volume, average transaction value, repeat purchases, or conversion rate. Healthy growth improves profit only when the new revenue is not more expensive to acquire and deliver than the margin it creates.",
    howToUse: [
      "Increase repeat purchase and follow-up before spending heavily on new acquisition.",
      "Raise average ticket with bundles, upgrades, add-ons, and premium options.",
      "Focus sales attention on high-margin offers instead of only top-line revenue.",
      "Measure revenue growth alongside gross margin, net margin, acquisition cost, and cash flow.",
      "Prioritize the channel that produces buyers, not just leads.",
    ],
    benchmarks: [
      "Growth without margin discipline can make the business busier but weaker.",
      "Repeat revenue usually has better economics than first-time customer revenue.",
      "Average transaction value and conversion rate are core growth levers.",
    ],
    relatedTerms: ["Profit Margin", "Retention", "Average Ticket", "Conversion Rate"],
  },

  CASH_FLOW: {
    topicLabel: "Cash Flow",
    definition:
      "Cash flow is the cash that moves in and out of the business over a period — distinct from profit, because the TIMING of collections, payables, inventory, and debt service determines whether the business can actually meet its obligations. Runway = cash on hand divided by net monthly burn. A cash-flow plan should separate collections timing, payables timing, inventory carrying, and fixed obligations instead of treating it as the same problem as profit.",
    howToUse: [
      "Build a rolling 13-week cash forecast so shortfalls are seen before they arrive, not after.",
      "Shorten collections: invoice immediately, take deposits, tighten terms, and follow up on overdue receivables.",
      "Lengthen payables where it costs nothing — take the full agreed terms without triggering late penalties.",
      "Match inventory and pre-spend to real demand so cash is not trapped in stock that sells slowly.",
      "Hold a minimum cash buffer and fund fixed obligations first, before discretionary spend.",
    ],
    benchmarks: [
      "A profitable business can still fail when cash timing breaks — profit is not liquidity.",
      "Runway is only meaningful measured against real net burn, not a hoped-for burn.",
      "Discounting to pull cash forward can destroy margin faster than it helps.",
      "Without a baseline forecast, a shortfall is discovered too late to prevent.",
    ],
    relatedTerms: ["Runway", "Working Capital", "Collections", "Profit Margin"],
  },

  CUSTOMER_RETENTION: {
    topicLabel: "Customer Retention",
    definition:
      "Retention measures the share of customers, or of revenue, kept over a period; churn is its inverse. Because acquisition cost is already paid, keeping an existing customer is usually cheaper than winning a new one, and small retention gains compound into large lifetime-value and revenue effects. A retention plan should separate onboarding, ongoing value, service recovery, and win-back rather than treating every lost customer the same.",
    howToUse: [
      "Measure the churn baseline and find WHERE in the lifecycle customers leave before choosing a fix.",
      "Fix onboarding so new customers reach their first real value quickly — early drop-off is often an onboarding failure.",
      "Flag at-risk accounts early from usage, engagement, or payment signals and reach them before they lapse.",
      "Recover service failures fast; an unresolved complaint is a leading cause of avoidable churn.",
      "Build repeat, subscription, or loyalty mechanics, and win back recently-lost customers before spending on cold acquisition.",
    ],
    benchmarks: [
      "Retaining a customer is usually cheaper than acquiring a new one.",
      "Churn measured without a defined period is not comparable across months.",
      "Separate involuntary churn (payment failure, moved away) from avoidable churn — only one is fixable by service.",
      "A small retention improvement compounds over the whole customer lifetime.",
    ],
    relatedTerms: ["Churn", "Lifetime Value", "Repeat Purchase", "Revenue Growth"],
  },

  MARKETING: {
    topicLabel: "Marketing & Customer Acquisition",
    definition:
      "Marketing attracts prospects and converts them into customers through channel, message, and offer. Acquisition is only healthy when the cost to acquire a customer (CAC) sits comfortably below the margin that customer produces over their lifetime. A marketing plan should separate audience, channel, message, offer, and measurement instead of buying visibility that never produces buyers.",
    howToUse: [
      "Define the target customer and the problem the offer solves before choosing any channel.",
      "Pick the few channels where the target customer already is, rather than spreading spend across every channel at once.",
      "Measure cost per acquired CUSTOMER — not per lead, click, or impression — and track it against gross margin.",
      "Test message and offer at small spend before scaling; the winning variant is found, not assumed.",
      "Watch payback period and CAC-to-lifetime-value: a channel that works small can break when scaled.",
    ],
    benchmarks: [
      "Leads, clicks, and impressions are not customers — measure through to the sale.",
      "Running many channels at once hides which one actually produces buyers.",
      "Acquisition that costs more than a customer's lifetime margin loses money faster the more it scales.",
      "A channel's performance at small spend does not guarantee the same economics at large spend.",
    ],
    relatedTerms: ["Customer Acquisition Cost", "Conversion Rate", "Lifetime Value", "Revenue Growth"],
  },

  HIRING: {
    topicLabel: "Hiring & Staffing",
    definition:
      "Hiring adds labor capacity to meet demand, and labor is usually a business's largest controllable cost, so each role should be justified by the revenue or capacity it unlocks. A staffing plan should separate the role's outcome, its true fully-loaded cost, the timing against demand, and onboarding — instead of hiring reactively only once the team is already overwhelmed.",
    howToUse: [
      "Define the role's outcome and the work it removes from the current bottleneck before writing a job post.",
      "Calculate the fully-loaded cost — wage plus taxes, benefits, tools, and ramp time — not just the headline wage.",
      "Hire against sustained demand, not a temporary spike that a permanent hire would outlast.",
      "Structure onboarding so a new hire reaches productive output quickly; the ramp period is already paid for.",
      "Measure revenue or output per labor hour after the hire to confirm the role paid for itself.",
    ],
    benchmarks: [
      "A hire is a recurring commitment, not a one-time expense — labor is often the largest controllable cost.",
      "Hiring into a temporary spike creates permanent cost after the spike passes.",
      "A slow or absent onboarding wastes the ramp period you already paid for.",
      "The wrong hire can cost more than leaving the seat empty.",
    ],
    relatedTerms: ["Labor Efficiency", "Fully-Loaded Cost", "Onboarding", "Cost Reduction"],
  },

  GENERAL: {
    topicLabel: "Business Concept",
    definition:
      "Solomon answers business-advice questions directly with practical levers, tradeoffs, and missing inputs. Strong business guidance starts by finding the biggest constraint, then sequencing action by impact, speed, and risk.",
    howToUse: [
      "Identify the largest constraint first: revenue, margin, retention, cost, fulfillment, or cash flow.",
      "Rank available levers by impact and speed.",
      "Measure the baseline before changing the system.",
      "Avoid adding complexity while fundamentals are leaking.",
      "Ask for the missing numbers needed to make the answer precise.",
    ],
    benchmarks: [
      "A useful plan needs baseline numbers.",
      "The fastest improvement usually comes from fixing a known leak.",
      "Strategy should separate revenue, cost, margin, retention, and cash-flow effects.",
    ],
    relatedTerms: ["Profit Margin", "Pricing", "Cost Reduction", "Revenue Growth"],
  },
};

function detectTopic(query: string): string {
  const q = query.toLowerCase();

  if (
    q.includes("pricing") ||
    q.includes("price") ||
    q.includes("raise prices") ||
    q.includes("charge more")
  ) {
    return "PRICING";
  }

  if (
    q.includes("cost") ||
    q.includes("cut costs") ||
    q.includes("reduce costs") ||
    q.includes("expenses") ||
    q.includes("overhead") ||
    q.includes("vendor") ||
    q.includes("waste")
  ) {
    return "COST_REDUCTION";
  }

  if (
    q.includes("revenue") ||
    q.includes("grow sales") ||
    q.includes("increase sales") ||
    q.includes("more customers") ||
    q.includes("growth")
  ) {
    return "REVENUE_GROWTH";
  }

  if (
    q.includes("margin") ||
    q.includes("profit") ||
    q.includes("profitability") ||
    q.includes("make more money") ||
    q.includes("increase margins") ||
    q.includes("increase profit") ||
    q.includes("improve margins") ||
    q.includes("improve profit") ||
    q.includes("grow profit") ||
    q.includes("raise margins") ||
    q.includes("net income") ||
    q.includes("gross margin")
  ) {
    return "PROFIT_MARGIN";
  }

  // The four checks above are the original P&L-lever topics and keep their exact precedence. The
  // topics below are common business-operations questions that previously collapsed to GENERAL — they
  // are checked AFTER the P&L levers so a query that names a lever ("cut costs", "grow revenue") still
  // routes to the lever, and only a query that is genuinely about cash timing, retention, marketing, or
  // staffing lands here.
  if (
    q.includes("cash flow") ||
    q.includes("cashflow") ||
    q.includes("cash-flow") ||
    q.includes("runway") ||
    q.includes("working capital") ||
    q.includes("liquidity") ||
    q.includes("cash crunch") ||
    q.includes("run out of cash")
  ) {
    return "CASH_FLOW";
  }

  if (
    q.includes("retention") ||
    q.includes("retain") ||
    q.includes("churn") ||
    q.includes("loyalty") ||
    q.includes("repeat customer") ||
    q.includes("repeat purchase") ||
    q.includes("win back") ||
    q.includes("win-back") ||
    q.includes("keep customers") ||
    q.includes("customers leaving") ||
    q.includes("cancellation")
  ) {
    return "CUSTOMER_RETENTION";
  }

  if (
    q.includes("marketing") ||
    q.includes("advertis") ||
    q.includes("ad campaign") ||
    q.includes("campaign") ||
    q.includes("social media") ||
    q.includes("seo") ||
    q.includes("lead gen") ||
    q.includes("generate leads") ||
    q.includes("get more leads") ||
    q.includes("brand awareness")
  ) {
    return "MARKETING";
  }

  if (
    q.includes("hiring") ||
    q.includes("hire") ||
    q.includes("recruit") ||
    q.includes("staffing") ||
    q.includes("understaffed") ||
    q.includes("overstaffed") ||
    q.includes("headcount") ||
    q.includes("new employee") ||
    q.includes("onboard new")
  ) {
    return "HIRING";
  }

  return "GENERAL";
}

import { resolveDeterministicAnswer } from "./deterministic-answers.js";
import { groundAnswer, renderGroundedAnswer, isRecentNewsRequest, newsSubjectTerms, stripRequestFraming, queryTerms, termCoverage, type GroundingResult, type GroundedAnswer } from "./grounded-answer.js";
import { isOpinionOrSuggestion } from "./opinion-ask.js";
import { parseLatestEpisodeAsk } from "./latest-episode.js";
import { shouldReasonUngroundedEstimate, factualEstimatePrompt, frameFactualEstimate, namesTheAssistant } from "./ungrounded-estimate.js";
import type { ResearchMiss } from "./answer-contract.js";
import { isInternetAccessEnabled } from "../runtime/internet-governance.js";
export { isOpinionOrSuggestion };
import { researchCorpusFirst, substantiveTerms } from "../runtime/corpus-first-research.js";
import { compareCurrentClaimsToHistory } from './historical-fact-check.js';
import { reason, renderReasoning, composeExtractiveAnswer } from "./reasoning-scaffold.js";
import { checkUtterance } from "./interaction-model.js";
import { recordLadderStep } from "./ladder-metrics.js";
import { observeAnswer } from "./ladder-learning.js";
import { tryDeterministicLookup } from "./deterministic-lookup.js";
import { extractFigures } from "./reasoning-scaffold.js";
import { recordGovernedMemory, retrieveRelevantMemories } from "../storage/memory.js";
import { persistEngineKnowledgeContext } from "../runtime/sovereign-knowledge-base.js";
import { isCacheable } from './evidence-cache.js';
import { resolveAssistantIdentity, DEFAULT_NAME as DEFAULT_ASSISTANT_NAME } from '../runtime/assistant-identity.js';
import { runReasoningWithFallback, type ReasoningOptions, type ReasoningResult } from "../runtime/inference/reasoning-router.js";
import { displaySurfaceAttached } from '../runtime/turn-feed.js';

/** The pointer to the board and its voice commands, said only where a window can show them (turn-feed.ts
 *  displaySurfaceAttached). A headless Solomon has no board, and "read source 2" / "explain why" are the console's. */
function boardPointer(reasoning: string): string {
  return displaySurfaceAttached() ? ` The pages are on the board — say "read source 2" to hear one, or "explain why" for ${reasoning}.` : '';
}

const SEARCH_STOPWORDS = new Set(['a','an','and','are','as','at','be','by','can','do','does','for','from','how','i','in','is','it','me','of','on','or','that','the','this','to','was','what','when','where','which','who','why','will','with','you']);
function searchKeywords(question: string): string[] {
  return [...new Set(String(question || '').toLowerCase().match(/[a-z0-9]+/g) ?? [])]
    .filter((token) => token.length > 1 && !SEARCH_STOPWORDS.has(token)).slice(0, 18);
}

function learnedAnswerFromMemory(request: DecisionRequest): InformationalResult | null {
  const tenantId = String(request.tenantId || '').trim();
  const query = String(request.query || '').trim();
  if (!tenantId || !query || !isCacheable(query).cacheable) return null;
  const requestedKeywords = searchKeywords(query);
  const requestedTopic = detectTopic(query);
  let candidates;
  try {
    candidates = retrieveRelevantMemories({ tenantId, query, limit: 6 });
  } catch {
    return null;
  }
  const hit = candidates.find((candidate) => {
    const content = candidate.memory.content;
    const ageMs = Date.now() - Date.parse(candidate.memory.updatedAt);
    const sources = Array.isArray(content.sources) ? content.sources : [];
    const retainedKeywords = Array.isArray(content.keywords)
      ? content.keywords.map(String).map((value) => value.toLowerCase())
      : searchKeywords(String(content.question ?? ''));
    const overlap = requestedKeywords.filter((keyword) => retainedKeywords.includes(keyword));
    const requestCoverage = overlap.length / Math.max(1, requestedKeywords.length);
    const retainedTopic = detectTopic(String(content.question ?? ''));
    const topicCompatible = requestedTopic === 'GENERAL'
      ? retainedTopic === 'GENERAL'
      : retainedTopic === requestedTopic;
    return candidate.memory.type === 'source_memory'
      && candidate.memory.provenance === 'GOVERNED_WEB_QUESTION_CONTEXT'
      && candidate.memory.stale === false
      && !candidate.conflictWarning
      && candidate.score >= 0.35
      && candidate.matchedTerms.length >= 2
      // Two generic shared words are not enough to reuse an answer. Bind the
      // retained venture to both the current topic and most of the operator's
      // meaningful keywords so accepted mistakes cannot reinforce themselves.
      && requestCoverage >= 0.6
      && topicCompatible
      && Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= 30 * 86_400_000
      && typeof content.answerSummary === 'string' && content.answerSummary.trim().length >= 20
      // A snippet-only answer stored before the weak-grounding rule must not be re-served either.
      && !/search-result summaries only|full article bodies were not read/i.test(content.answerSummary)
      && sources.length > 0;
  });
  if (!hit) return null;
  const content = hit.memory.content;
  const sources = (content.sources as Array<Record<string, unknown>>).slice(0, 12).map((source) => ({
    title: String(source.title || source.url || 'Retained source'),
    url: String(source.url || ''),
    snippet: typeof source.snippet === 'string' ? source.snippet : undefined,
  })).filter((source) => /^https?:\/\//i.test(source.url));
  if (sources.length === 0) return null;
  return {
    framework: 'informational-learned-source-memory',
    confidence: Math.min(0.58, Math.max(0.25, hit.memory.confidence * 0.72)),
    confidenceDrivers: [
      `Reused ${sources.length} locally retained source receipt(s)`,
      `Matched remembered context on ${hit.matchedTerms.length} query term(s)`,
      'No model and no network request were needed for this stable question',
      'Current or volatile questions are never served from this rung',
    ],
    verdict: 'CONDITIONS',
    providerDisplayName: 'Solomon Learned Source Memory',
    executiveSummary: String(content.answerSummary).trim(),
    nextSteps: [],
    keyRisks: ['This is retained research, not a fresh web check. Ask for the latest or current state to force live research.'],
    changeMindFactors: ['A newer source, contradiction, or operator correction changes this retained answer.'],
    reasoningTrace: [{
      step: 'Learned retrieval',
      reasoning: `Retrieved tenant-scoped memory ${hit.memory.memoryId}; matched ${hit.matchedTerms.join(', ')}.`,
      confidence: Math.min(0.8, hit.score),
    }],
    rawModel: 'learned:governed-source-memory',
    intentType: 'INFORMATIONAL',
    topicLabel: 'Retained grounded research',
    sources,
  };
}

/**
 * The GROUNDED informational path: go and read, then answer from what was read.
 *
 * Order matters. Deterministic tools settle a question exactly and cost nothing,
 * so they come first. Only then do we reach out. The static topic table is LAST
 * and is explicitly labelled as ungrounded when it is used — silently returning
 * template text at high confidence is the defect this replaces.
 */
/**
 * THE LIBRARY FIRST. Ground an answer on the on-disk knowledge base when it CONFIDENTLY covers the
 * question — offline, instant, and the answer stands on passages the operator can see rendered live in
 * the evidence box. Shaped as a GroundedAnswer so it flows through the exact same composition + evidence
 * mapping as a web result; the corpus:… source ids trigger the LOCAL_PROVEN live-local render downstream.
 * Returns null (→ fall through to live web research) unless coverage is FULL, so it never shadows the web
 * for a question the library only glancingly matches — the corpus-first "coverage fails toward searching".
 */
// PRECISION GATE. researchCorpusFirst's coverage is RECALL, not relevance: at ~1M chunks the dictionary
// (language/Wiktionary) field alone keyword-matches almost any English word, so "should I raise prices"
// reports FULL exactly like a real classics question — and grounding on that would shadow the web with
// irrelevant chunks (fake-success). Genuine coverage = STRONG passages (≥2 matched terms) from
// NON-dictionary fields, across ≥2 distinct documents, collectively covering ≥60% of the query's
// substantive terms. A lexical question (etymology/definition) legitimately uses the dictionary, so it
// falls back to the library's own FULL signal.
const LEXICAL_QUERY = /\b(etymolog|meaning|defin|\bmean\b|\bword\b|spell|pronounc|translat|synonym|antonym)/i;
// Advice/decision/current-events questions are NOT reference lookups — they need reasoning or fresh web,
// and the static corpus only spuriously matches their common words ("raise prices restaurant"). The
// library answers FACTS about the world, not "should I …" or "… today". Refuse those outright.
// It ALSO matches conversational / opinion / wisdom framings ("what do you think", "your take",
// "brainstorm", "let's discuss"): those are asking for Solomon's REASONED judgement, so they must route
// to the reasoning lane, never to verbatim library or web extraction stitched from low-relevance spans.
const ADVICE_OR_CURRENT = /\b(should\s+(i|we|it)|is it worth|worth it|how (do|should|can|would)\s+(i|we)|what should|recommend|advice|right now|today|tonight|this (week|month|year)|yesterday|\blatest\b|\bcurrent\b|near me|for my \w+|my (business|restaurant|store|shop|company|prices)|what\s+(do|would)\s+you\s+think|do you think|your\s+(take|opinion|thoughts|view)|thoughts on|tell me about|brainstorm|let'?s\s+(talk|discuss)|\bdiscuss\b|what\s+wise|what would (?:you|a wise))\b/i;

/** TRUE when the query is a conversational / advice / opinion / current-events request — the kind that
 *  wants Solomon's reasoned judgement, not verbatim extraction of low-relevance source spans. */
export function isConversationalOrAdvice(query: string): boolean {
  const q = String(query ?? '');
  return ADVICE_OR_CURRENT.test(q) || isOpinionOrSuggestion(q);
}

// SPECIFIC-FACT lookups — a named RESULT/winner/holder, or a concrete MEASUREMENT/VALUE/DATE. The static
// reference corpus keyword-matches the SUBJECT ("2022 world cup") on pages that never state the ANSWER
// (a qualification table, a dictionary entry for "global", a 1977 diplomatic cable), so its lexical
// "coverage" is FALSE and it must NOT preempt the live web — which reliably holds specific result/current
// facts. Verified live on an 8GB M3: "who won the 2022 FIFA World Cup" and "how tall is Everest" were both
// answered from irrelevant local corpus shards because term-overlap hit the 0.6 bar on generic tokens.
// Deliberately NARROW: conceptual/definitional questions ("what is photosynthesis", "who is Aristotle",
// "how does X work", "the philosophy of the stoics") are NOT here — a reference corpus genuinely answers
// those, so they still use the library.
const SPECIFIC_FACT_QUERY = /\b(who\s+(won|win|wins|leads?|led|holds?|scored|beat|defeated|coaches?|manages?)|which\s+\w+\s+won|what\s+(is|was|are)\s+the\s+(score|result|winner|record|capital|population|height|weight|length|width|depth|distance|price|cost|ranking|latest|current)\b|(what|which|who)\s+(is|was|are|were)\s+the\s+(tallest|highest|largest|biggest|longest|oldest|youngest|smallest|deepest|fastest|richest|busiest|most|least|first|last)\b|how\s+(many|much|tall|old|far|long|high|deep|wide|fast|big|heavy)\b|when\s+(did|was|were)\b)\b/i;

/** TRUE for a specific-result / measurement / current-holder lookup whose ANSWER a static reference
 *  corpus keyword-matches the SUBJECT of without actually stating — those defer to the web. Exported
 *  for the library-precision proof. */
export function isSpecificFactLookup(query: string): boolean {
  return SPECIFIC_FACT_QUERY.test(String(query ?? ''));
}
// Generic scaffolding words carry no topic — they must not count toward coverage, or "explain the concept
// of X" / "tell me about X" wrongly sink below the bar even when X is fully covered. Stripping them lifts
// recall without touching precision: an uncovered query still can't match its real SUBJECT terms.
const GENERIC_FILLER = new Set(['explain', 'concept', 'idea', 'ideas', 'tell', 'about', 'thing', 'things', 'stuff', 'information', 'info', 'overview', 'summary', 'summarize', 'describe', 'description', 'details', 'detail', 'know', 'learn', 'understand', 'give']);
function fieldOfSource(sourceId: string): string { return String(sourceId).split(':')[1] ?? ''; }
export function genuinelyCoveredByLibrary(query: string, passages: Array<{ document: { sourceId: string }; matchedTerms: string[] }>, coverage: string, subjectTerms: string[] = []): boolean {
  // Reference coverage cannot establish freshness. Use the same policy as retained answers.
  if (!isCacheable(query).cacheable) return false;
  const terms = substantiveTerms(query);
  if (terms.length === 0 || passages.length === 0) return false;
  if (isConversationalOrAdvice(query)) return false;
  // A specific-result / measurement / current-holder lookup ("who won...", "how tall...", "what is the
  // capital of...") must not be preempted by the library's unreliable subject-keyword match — defer to
  // the web, which actually holds the answer. Conceptual/definitional questions are unaffected.
  if (SPECIFIC_FACT_QUERY.test(query)) return false;
  // The library's own verdict comes first. researchCorpusFirst's FULL now means most of the question per
  // passage, counted by article, with a title-anchored passage; anything short of it has already decided
  // the web must be asked. The union below could otherwise rebuild coverage from fragments — "Mountain"
  // (tallest, mountain) plus a FRUS volume (mountain, arizona) read as 100% of "tallest mountain in Arizona".
  if (coverage !== 'FULL') return false;
  if (LEXICAL_QUERY.test(query)) return true; // a definition/etymology may legitimately be dictionary-only
  const strong = passages.filter((p) => p.matchedTerms.length >= 2 && fieldOfSource(p.document.sourceId) !== 'language');
  if (new Set(strong.map((p) => p.document.sourceId)).size < 2) return false;
  const covered = new Set<string>();
  for (const p of strong) for (const t of p.matchedTerms) covered.add(t.toLowerCase());
  // Score over CONTENT terms (subject), not filler. "golden ratio in architecture" still fails here —
  // its subject terms golden/ratio aren't in the corpus — so precision holds; but "the philosophy of the
  // Stoics" now scores on philosophy/stoics instead of being dragged down by "the/of".
  // When the library has named the subject (>=2 rare terms), score over those: "happens" and "end" in
  // "what happens to Hector at the end of the Iliad" are not what the passages need to be about.
  const content = subjectTerms.length >= 2 ? subjectTerms : terms.filter((t) => !GENERIC_FILLER.has(t.toLowerCase()));
  const scored = content.length > 0 ? content : terms;
  return scored.filter((t) => covered.has(t.toLowerCase())).length / scored.length >= 0.6;
}

async function groundFromKnowledgeLibrary(query: string, tenantId: string, options: { webFailed?: boolean } = {}): Promise<GroundingResult | null> {
  if (!query.trim() || !tenantId) return null;
  // Decline before scanning shards, so a live question does not spend its web budget locally.
  if (!isCacheable(query).cacheable) return null;
  let local;
  try { local = await researchCorpusFirst({ query, tenantId }); }
  catch { return null; }
  // The dictionary (language shard) answers WORD questions only. For anything else a Wiktionary entry
  // that happens to contain the subject words ("stonk: a stock, especially a bullish one") is not an
  // answer, and it led the evidence board for a stock question (2026-09-27 04:33).
  if (!LEXICAL_QUERY.test(query)) {
    local = { ...local, passages: local.passages.filter((p) => fieldOfSource(p.document.sourceId) !== 'language') };
    if (!local.passages.length) return null;
  }
  const subject = local.subjectTerms ?? [];
  let usable = genuinelyCoveredByLibrary(query, local.passages, local.coverage, subject);
  // The web came back empty. The library's PARTIAL verdict means "ask the web as well", not "wrong": when
  // the web has nothing, passages that carry every subject term (at least two) beat "I could not ground
  // this" — the same subject rule that anchors untitled passages, and never for advice or specific facts.
  // Ground only on passages that carry the whole subject when the library has named one: a FULL verdict
  // is earned by those passages, and a Blender-manual chunk that merely mentions "Hector" is not about
  // the Iliad. Without a named subject, every passage stays eligible as before.
  const whole = subject.length >= 2 ? local.passages.filter((p) => subject.every((t) => p.matchedTerms.includes(t))) : [];
  let onSubject = whole.length ? whole : local.passages;
  if (!usable && options.webFailed && local.coverage === 'PARTIAL' && subject.length >= 2
    && !isConversationalOrAdvice(query) && !SPECIFIC_FACT_QUERY.test(query)) {
    onSubject = local.passages.filter((p) => subject.every((t) => p.matchedTerms.includes(t)));
    usable = onSubject.length > 0;
  }
  if (!usable) return null;
  const passages = onSubject.slice(0, 8).map((p) => ({
    text: p.extract,
    url: p.document.sourceId,                       // corpus:field:id#chunk (or a path) → LOCAL detection downstream
    title: p.document.title || 'Knowledge library',
    score: p.matchedTerms.length,
  }));
  const seen = new Set<string>();
  const sources = passages.filter((p) => (seen.has(p.url) ? false : seen.add(p.url))).map((p) => ({ url: p.url, title: p.title }));
  return {
    grounded: true,
    query,
    passages,
    sources,
    injectionWarnings: [],
    unread: [],
    searchProvider: 'local-knowledge-library',
    compiledSearchQuery: query,
    searchKeywords: substantiveTerms(query),
    counterQueries: [],
    counterHitsRejected: 0,
    sourceMix: options.webFailed && local.coverage !== 'FULL'
      ? `${sources.length} verified passage(s) from your local knowledge library (the web returned nothing usable)`
      : `${sources.length} verified passage(s) from your local knowledge library`,
    searchedForCounterEvidence: false,
  };
}

// The real-web grounder, as a stable reference so corpus-first applies ONLY to it. A caller that injects
// its own grounder (a test fixture, a router that already chose a lane) wants exactly that lane — the
// library must not silently shadow an explicitly supplied grounder.
const defaultWebGrounder = (query: string): Promise<GroundingResult> => groundAnswer(query);

// ── RELEVANCE FLOOR for conversational / advice answers ──────────────────────────────────────────
//
// The failure this guards: "should we raise prices 10 percent this quarter" grounded to
// budgetlab.yale.edu and shipped VERBATIM tariff / consumer-price text as the answer, because
// composeExtractiveAnswer stitches the highest-ranked accepted spans regardless of whether they are
// ABOUT the question. For a conversational / advice question that is doubly wrong: the operator wanted
// a reasoned decision, and got an off-topic quote. So for those questions we measure how much of the
// question the grounded evidence actually covers, and below a floor we DO NOT ship the extractive
// answer — we compose an on-topic reasoned answer via the governed reasoning lane instead.
const RELEVANCE_FLOOR = 0.6;

/** A haystack TOKEN matches a query TERM when equal, or the token is the term plus a ≤2-char
 *  inflection (price→prices, raise→raised). Asymmetric on purpose — a shorter word never matches a
 *  longer term — mirroring corpus-first's tokenMatchesTerm so relevance scoring is consistent. */
function tokenMatchesTermLocal(token: string, term: string): boolean {
  if (token === term) return true;
  if (term.length >= 3 && token.startsWith(term) && token.length - term.length <= 2) return true;
  return false;
}

/** Fraction (0..1) of the query's substantive terms that appear in the grounded passages. This is a
 *  RELEVANCE signal, not a quality score: it answers "is this evidence even about the question". */
export function groundingRelevance(query: string, passages: Array<{ text?: string }>): number {
  // A latest-episode ask is measured on the SHOW and the episode — its typos, possessive ("pbds") and WHEN
  // word ("latest") are in no page, and held every page about the right show under the floor (latest-episode.ts).
  const episode = parseLatestEpisodeAsk(query);
  // A freshness word asks WHEN, not WHAT ("latest" is in no page), the same rule missingSubjectTerms applies.
  const terms = episode?.terms ?? substantiveTerms(stripRequestFraming(query)).filter((t) => !FRESHNESS_TERMS.has(t));
  if (terms.length === 0) return 1; // nothing substantive to match on — do not suppress
  const haystackTokens = new Set(
    passages.flatMap((p) => String(p?.text ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? []),
  );
  const hit = (term: string): boolean => {
    for (const token of haystackTokens) if (tokenMatchesTermLocal(token, term)) return true;
    return false;
  };
  // The NAMES the question capitalises are its subject and weigh double against its generic words: live
  // 2026-10-07, "what's the latest on Cloudflare moving people from Pages to Workers" threw out Cloudflare's own
  // migration pages because they say "migrate", not "moving people". An all-lowercase question weighs every
  // term alike, exactly as before.
  // And a page that never names the subject is not about it, however many generic words it shares: the score is
  // scaled by the share of named subjects present ("Workers are moving to new pages of employment law" is not
  // about Cloudflare).
  const named = episode ? new Set<string>() : namedSubjectTerms(query);
  const namedTerms = terms.filter((t) => named.has(t));
  let total = 0;
  let covered = 0;
  for (const term of terms) {
    const weight = named.has(term) ? 2 : 1;
    total += weight;
    if (hit(term)) covered += weight;
  }
  const namedShare = namedTerms.length ? namedTerms.filter(hit).length / namedTerms.length : 1;
  return (covered / total) * namedShare;
}

/** Words the asker capitalised mid-sentence (Cloudflare, Pages, Workers, CEO): the names the question is about.
 *  A sentence's first word and "I" are capitalised by grammar, not by meaning. */
export function namedSubjectTerms(query: string): Set<string> {
  const out = new Set<string>();
  for (const sentence of String(query ?? '').split(/[.!?]+\s+/)) {
    const words = sentence.trim().split(/\s+/);
    words.forEach((word, i) => {
      const w = word.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '').replace(/['’]s$/, '');
      if (i > 0 && w !== 'I' && /^[A-Z][A-Za-z0-9]+$/.test(w)) out.add(w.toLowerCase());
    });
  }
  return out;
}

// Freshness words ask WHEN, not WHAT: a page stating Phoenix's population need not say "current".
const FRESHNESS_TERMS = new Set(['current', 'currently', 'latest', 'today', 'now', 'recent', 'recently', 'still', 'right', 'exactly', 'approximately', 'roughly', 'actually',
  // The DIMENSION asked about is not the subject: a page states "length 2,737 m" or "highest point in
  // Arizona" without the words "long" or "tallest". The subject ("golden gate bridge", "arizona") is
  // what must be present; the answer's shape is checked by the composer.
  'tall', 'long', 'high', 'far', 'deep', 'wide', 'big', 'heavy', 'old', 'many', 'much', 'large',
  'tallest', 'highest', 'longest', 'largest', 'biggest', 'deepest', 'widest', 'oldest', 'youngest', 'smallest', 'fastest', 'first', 'last']);

/** The question's subject words that the BEST single source leaves out (same word-boundary rule as
 *  groundingRelevance). Measured per source page — its title plus every passage kept from it — never as a
 *  union across pages: "tallest mountain" from a Solar System list plus "Arizona" from a list of Arizona
 *  buildings is not one piece of evidence about the tallest mountain in Arizona. Empty when some source
 *  covers every subject word. */
export function missingSubjectTerms(query: string, passages: Array<{ text?: string; title?: string; url?: string }>): string[] {
  const terms = substantiveTerms(query).filter((t) => !FRESHNESS_TERMS.has(t));
  if (terms.length === 0) return [];
  const pages = new Map<string, Set<string>>();
  for (const p of passages) {
    const key = String(p?.url ?? p?.title ?? '');
    const tokens = pages.get(key) ?? new Set<string>();
    for (const token of `${p?.title ?? ''} ${p?.text ?? ''}`.toLowerCase().match(/[a-z0-9]+/g) ?? []) tokens.add(token);
    pages.set(key, tokens);
  }
  let best: string[] = terms;
  for (const tokens of pages.values()) {
    const missing = terms.filter((term) => {
      for (const token of tokens) if (tokenMatchesTermLocal(token, term)) return false;
      return true;
    });
    if (missing.length < best.length) best = missing;
  }
  return best;
}

// Substantive tokens of the ask, for the digest's relevance triage. Deliberately simple and
// deterministic: lowercase word tokens ≥3 chars minus function words — no model, no fabrication.
const DIGEST_STOPWORDS = new Set(['the', 'and', 'for', 'that', 'this', 'with', 'from', 'about', 'what', 'whats', 'latest', 'current', 'recent', 'news', 'research', 'tell', 'show', 'give', 'find', 'me', 'my', 'our', 'your', 'a', 'an', 'of', 'to', 'in', 'on', 'is', 'are', 'was', 'how', 'app', 'application', 'uses', 'using', 'data', 'today', 'now', 'happening', 'update', 'updates']);
function digestQueryTerms(query: string): string[] {
  return Array.from(new Set((query.toLowerCase().match(/[a-z0-9$][a-z0-9$'-]{2,}/g) ?? [])
    .filter((t) => !DIGEST_STOPWORDS.has(t))));
}

// Named subjects (companies, orgs, tickers) that MULTIPLE source titles share — the deterministic
// "overlapping companies" synthesis. Extraction is purely typographic (capitalized runs + $TICKERs);
// counting is per-source presence, so one title repeating a name never inflates the overlap.
const ENTITY_NOISE = new Set([
  'The', 'A', 'An', 'This', 'These', 'Those', 'What', 'Why', 'How', 'When', 'Is', 'Are', 'It', 'Its',
  'Here', 'Top', 'Best', 'New', 'Now', 'After', 'Before', 'Buy', 'Sell', 'Stocks', 'Stock', 'Shares',
  'Market', 'Markets', 'Analysts', 'Analyst', 'Investors', 'Traders', 'Report', 'Study', 'Q1', 'Q2',
  'Q3', 'Q4', 'Bullish', 'Bearish', 'View', 'Views', 'Says', 'Say', 'Said', 'Drop', 'Drops', 'Rise',
  'Fall', 'Growth', 'Earnings', 'Favorites', 'Wall', 'Street', 'And', 'Or', 'For', 'To', 'On', 'In',
  'Of', 'With', 'At', 'By', 'From', 'You', 'Your', 'Will', 'Can', 'Could', 'Should',
  'News', 'Daily', 'Weekly', 'Monthly', 'Today', 'Live', 'Latest', 'Breaking', 'Analysis',
  'Commentary', 'Outlook', 'Update', 'Updates', 'Recap', 'Watch', 'Preview', 'Review',
  'Industry', 'Technology', 'Product', 'Products', 'Suite', 'Survey', 'Launches', 'Launch',
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Sept', 'Oct', 'Nov', 'Dec',
  'January', 'February', 'March', 'April', 'June', 'July', 'August', 'September', 'October', 'November', 'December',
  'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday',
]);
export function overlappingTitleEntities(titles: string[], excludeWords: string[] = []): Array<{ name: string; count: number }> {
  // The ask's OWN subject is not a finding: "research small business lending" converging on
  // "Small Business (5 sources)" tells the operator nothing. An entity every word of which
  // appears in the query is excluded from the overlap report.
  // Stem both sides (plural-blind): "restaurant technology" must also exclude "Restaurants".
  const stem = (word: string) => word.toLowerCase().replace(/s$/, '');
  const excluded = new Set(excludeWords.map(stem));
  // Headlines are Title Case, so capitalized RUNS glue unrelated words ("JPMorgan Traders Drop
  // Bullish"). Count WORD and adjacent-PAIR presence per source instead; a pair shared by ≥2
  // sources beats its words ("Booking Holdings" over "Booking"). Publisher tails ("— Bloomberg")
  // are stripped first — the outlet is attribution, never the overlapping subject.
  const tokenRe = /\$?[A-Z][A-Za-z&.'0-9]*/g;
  const perSourceWords: Array<Set<string>> = [];
  const perSourcePairs: Array<Set<string>> = [];
  for (const title of titles) {
    const untailed = String(title ?? '').replace(/\s+[-–—|]\s+[^-–—|]{2,40}$/, '');
    const raw = untailed.match(tokenRe) ?? [];
    const keep = (w: string) => !ENTITY_NOISE.has(w) && w.length >= 2 && !/^\d+$/.test(w);
    perSourceWords.push(new Set(raw.filter(keep)));
    const pairs = new Set<string>();
    for (let i = 0; i + 1 < raw.length; i += 1) {
      if (keep(raw[i]) && keep(raw[i + 1])) pairs.add(`${raw[i]} ${raw[i + 1]}`);
    }
    perSourcePairs.push(pairs);
  }
  const tally = (sets: Array<Set<string>>) => {
    const counts = new Map<string, number>();
    for (const set of sets) for (const name of set) counts.set(name, (counts.get(name) ?? 0) + 1);
    return Array.from(counts.entries()).filter(([, count]) => count >= 2)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  };
  const isQueryEcho = (name: string) => name.split(' ').every((word) => excluded.has(stem(word)));
  const picked: Array<{ name: string; count: number }> = [];
  const claimed = new Set<string>();
  for (const [name, count] of tally(perSourcePairs)) {
    if (isQueryEcho(name)) continue;
    picked.push({ name, count });
    for (const word of name.split(' ')) claimed.add(word);
  }
  for (const [name, count] of tally(perSourceWords)) {
    if (!claimed.has(name) && !isQueryEcho(name)) picked.push({ name, count });
  }
  return picked.sort((a, b) => b.count - a.count).slice(0, 4);
}

/** What would settle a research miss, as the operator would act on it. */
function missNextStep(query: string): string {
  return parseLatestEpisodeAsk(query)
    ? "give me the episode title or a link and I'll read it"
    : "give me a link or a more specific name and I'll search again";
}

// The governed reasoning lane, as an injectable seam so tests exercise the suppression path with no
// Ollama / NIM / network. Default is the real local-first router (qwen3:0.6b by default → NIM only if
// local genuinely fails and the egress guard clears the prompt as non-sensitive).
export type GovernedReasoner = (prompt: string, options?: ReasoningOptions) => Promise<ReasoningResult>;
const defaultGovernedReasoner: GovernedReasoner = (prompt, options) => runReasoningWithFallback(prompt, options);

// Asks answered BY THEIR SOURCES (a digest of what each read page says), not by one passage covering every word:
// news/research asks, and report/outlook asks — "give me a report on which stocks are most likely to be bullish or
// to fall over the next few months" scored every market-outlook page off-topic (live 2026-10-07): an outlook is
// written in "rally", "downgrade", "rotation", never in the asker's words.
const DIGEST_ASK = /\b(research|news|headlines?|what'?s (new|happening)|report|rundown|breakdown|overview|analysis|outlook|forecasts?|predictions?|bullish|bearish)\b|\b(latest|current|recent)\s+(news|headlines?|stories|developments|coverage|updates?|articles?)\b|\b(?:which|what)\s+(?:stocks|shares|companies|coins|cryptos?|sectors|tickers)\b/i;
/** Pure: is this an ask a digest of its sources answers? */
export function isDigestAsk(query: string): boolean { return DIGEST_ASK.test(String(query ?? '')); }
// Markets: the digest reports what the sources say, never a recommendation.
const MARKET_ASK = /\b(stocks?|shares|equit(?:y|ies)|market|crypto|coins?|bullish|bearish|invest(?:ing|ment)?|portfolio|tickers?|s&p|nasdaq|dow)\b/i;

/**
 * Compose an ON-TOPIC answer for a conversational / advice question whose grounded evidence was
 * off-topic or below the relevance floor. NEVER emits the verbatim web spans. Order:
 *   1. Governed reasoning lane (local-first) — a reasoned, on-topic answer.
 *   2. If reasoning is unavailable/too short — the honest on-topic local framework, which states the
 *      decision levers and asks for the specific inputs needed. Either way: on-topic, never off-topic quotes.
 */
// A REPORT'S LEAD IS WHAT ITS SOURCES SAY (live 2026-10-08, Sol Ghost): "give me a report on which stocks are most
// likely to be bullish or to fall" read Kiplinger, U.S. News, IBD and U.S. Bank, then led with one U.S. News sentence
// about a single company. A report ask leads with each source's own point, attributed, in its own words: the passage
// of that page that covers the ask best (figure-bearing breaks a tie), one per publisher, at most four.
const SNIPPET_DATE = /^(?:(?:[A-Z][a-z]{2}\s+\d{1,2},\s+\d{4}|\d+\s+(?:minutes?|hours?|days?|weeks?)\s+ago)\s*)?(?:\.{3}|…)\s*/;
function publisherOf(source: { url: string; title?: string | null }): string {
  const parts = String(source.title ?? '').split(/\s+[|–—]\s+|\s+-\s+/).map((p) => p.trim()).filter(Boolean);
  const last = parts.length > 1 ? parts[parts.length - 1]! : '';
  if (last && last.length <= 40 && !/^(?:home|news|investing|markets?|blog)$/i.test(last)) return last;
  try { return new URL(source.url).hostname.replace(/^www\./, ''); } catch { return 'a source'; }
}
/**
 * Pure: the names several source titles share, kept only when they are NAMES. Headlines capitalise every word
 * ("Up-and-Coming Stocks", "Is a Market Correction Coming?" made "They converge on Coming", live 2026-10-08), so a
 * shared word counts only where a source's prose writes it capitalised mid-sentence, or it is a ticker.
 */
export function namedTitleOverlap(titles: string[], exclude: string[], passages: Array<string | null | undefined>): Array<{ name: string; count: number }> {
  const prose = passages.map((p) => String(p ?? '')).join(' \n ');
  return overlappingTitleEntities(titles, exclude).filter((e) => /^[A-Z]{1,5}$/.test(e.name)
    || new RegExp(`[a-z0-9,;:)]\\s+${e.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(prose));
}

/** Pure: the attributed per-source lead for a report ask, or null with fewer than two sources that say something. */
export function sourceDigestLead(query: string, grounding: { sources: Array<{ url: string; title?: string | null }>; passages: Array<{ url: string; text: string }>; namedTickers?: Array<{ name: string; ticker: string; sources: number }> }, max = 4): string | null {
  const terms = queryTerms(stripRequestFraming(query));
  const seen = new Set<string>();
  const points: Array<{ publisher: string; point: string }> = [];
  for (const source of grounding.sources) {
    const publisher = publisherOf(source);
    if (seen.has(publisher.toLowerCase())) continue;
    const best = grounding.passages
      .filter((p) => p.url === source.url)
      .map((p) => String(p.text ?? '').replace(/^Current indexed (?:summary|headline):\s*/i, '').replace(SNIPPET_DATE, '').replace(/\s+/g, ' ').trim())
      .filter((t) => t.split(' ').length >= 6)
      .map((t) => ({ t, rank: termCoverage(t, terms) + (/\d/.test(t) ? 0.2 : 0) }))
      .sort((a, b) => b.rank - a.rank)[0];
    if (!best) continue;
    seen.add(publisher.toLowerCase());
    const words = best.t.split(' ');
    const point = words.length > 40 ? `${words.slice(0, 40).join(' ').replace(/[,;:]$/, '')}…` : best.t;
    points.push({ publisher, point: /[.!?…"”')]$/.test(point) ? point : `${point}.` });
    if (points.length >= max) break;
  }
  if (points.length < 2) return null;
  const overlap = namedTitleOverlap(grounding.sources.map((s) => s.title ?? ''), digestQueryTerms(query), grounding.passages.map((p) => p.text));
  const converge = overlap.length > 0 ? ` They converge on ${overlap.map((e) => `${e.name} (${e.count} sources)`).join(', ')}.` : '';
  const marketNote = MARKET_ASK.test(query) ? " These are the sources' views, not financial advice." : '';
  // "Which stocks …" is answered by the names the pages pick, most-named first (live 2026-10-08: the report summarised
  // the list pages and never said a single company).
  const tickers = MARKET_ASK.test(query) ? (grounding.namedTickers ?? []).slice(0, 6) : [];
  const named = tickers.length
    ? ` The stocks they name: ${tickers.map((t) => `${t.name} (${t.ticker}${t.sources > 1 ? `, ${t.sources} sources` : ''})`).join(', ')}.`
    : '';
  return `Here's what ${points.length} sources say.${named} ${points.map((p) => `${p.publisher}: ${p.point}`).join(' ')}${converge}${marketNote}`;
}

async function composeReasonedAdviceResult(
  request: DecisionRequest,
  classification: IntentClassification,
  grounding: GroundedAnswer,
  relevance: number,
  reasoner: GovernedReasoner,
  signal?: AbortSignal,
  /** Why the reach-out came back empty — set only by the ungrounded judgement-ask path. */
  ungroundedReason?: string,
): Promise<InformationalResult> {
  const query = String(request.query ?? '').trim();
  const local = buildInformationalResult(request, classification); // on-topic framework for the detected topic
  // A show's latest episode is a LOOKUP only a source can answer: no source digest of off-topic pages and no
  // reasoned "decision framework" for it — an off-topic read is said as the miss it is (latest-episode.ts).
  const episodeAsk = parseLatestEpisodeAsk(query);

  // NEWS/RESEARCH DIGEST — construction-first for ANSWERS. A "research the latest news about X" ask
  // is answered BY ITS SOURCES: five live articles that each cover an aspect will always score below
  // a single-question relevance floor, but discarding them and asking a 0.6b model to author advice
  // instead produced scaffold-echo garbage ("Key Trade-offs… Keep under 180 words") — the exact
  // "boilerplate instead of my sources" failure. For a research/news ask with accepted sources, the
  // deterministic digest of what was actually read IS the answer: grounded, attributed, no model.
  // Narrow to EXPLICIT news/research intent. Bare adjectives (latest/current/recent/update) fire on
  // ordinary advice questions ("what's the current margin sweet spot?") — and this branch runs when
  // grounded evidence is BELOW the relevance floor, so a broad trigger quoted off-topic sources back
  // verbatim: the exact defect the floor exists to stop. Adjectives count only when they modify a
  // news noun ("latest developments", "recent coverage").
  const suggestionPrompt = (withMaterial: boolean): string =>
    `You are ${resolveAssistantIdentity().name}. The operator asked: "${query}".\n` +
    // The 0.6b model read "a name for our food truck" as "suggest food" and listed menu items, live.
    (/\bnames?\b/i.test(query) ? `They want NAMES: what to call it, not things to put in it or do with it.\n` : '') +
    (withMaterial && material.length
      ? `Here is what pages about this say. Use it as material; a page title is never itself a suggestion:\n` +
        material.map((m) => `- ${m}`).join('\n') + `\n`
      : '') +
    `This asks for your judgement, not a looked-up fact. Give 3 to 5 concrete suggestions, each with a short reason, ` +
    `then say which one you would pick and why. Stay strictly on the subject asked. Keep it under 120 words.`;
  const newsResearchAsk = !episodeAsk && isDigestAsk(query);
  if (newsResearchAsk && grounding.sources.length > 0) {
    // THE REPORT IS THE CONCLUSION, NOT THE READING (operator directive): the default answer states
    // only the synthesized conclusion — what the kept sources CONVERGE on — plus the confidence the
    // pipeline already voices. The per-source reading and the throw-out reasons ride behind the
    // [[WHY]] marker: stripped from the spoken/displayed answer, surfaced only on "explain why".
    const terms = digestQueryTerms(query);
    const enriched = grounding.sources.slice(0, 8).map((source) => {
      const domain = (() => { try { return new URL(source.url).hostname.replace(/^www\./, ''); } catch { return source.url; } })();
      const rawPassage = grounding.passages.find((p) => p.url === source.url)?.text?.trim() ?? '';
      // A headline-index passage restates the title — carrying it would double every why-line.
      const deprefixed = rawPassage.replace(/^Current indexed headline:\s*/i, '').replace(/\.$/, '');
      const passage = deprefixed === String(source.title ?? '').trim() ? '' : rawPassage;
      const hay = `${source.title ?? ''} ${rawPassage}`.toLowerCase();
      const hits = terms.filter((t) => hay.includes(t));
      return { source, domain, passage, hits };
    });
    // Relevance triage: a source whose title+passage share NOTHING with the ask is thrown out of the
    // answer (kept only in the why-record). Fail-open — if the filter would discard everything (a
    // broad ask with no strong tokens), keep the full set rather than answer from nothing.
    let kept = enriched.filter((e) => e.hits.length > 0);
    let discarded = enriched.filter((e) => e.hits.length === 0);
    if (kept.length === 0) { kept = enriched; discarded = []; }
    kept = kept.slice(0, 6);
    // Deterministic overlap synthesis: the named subjects (companies, orgs, tickers) that appear
    // across MULTIPLE kept sources — the "overlapping companies" list, counted, never invented.
    const overlap = namedTitleOverlap(kept.map((e) => e.source.title ?? ''), terms, kept.map((e) => e.passage));
    const conclusion = overlap.length > 0
      ? `${kept.length} relevant source${kept.length === 1 ? '' : 's'} converge on ${overlap.map((e) => `${e.name} (${e.count} sources)`).join(', ')}.`
      : `${kept.length} relevant source${kept.length === 1 ? '' : 's'} found; no single company or subject overlaps across them yet.`;
    const marketNote = MARKET_ASK.test(query) ? " These are the sources' views, not financial advice." : '';
    const whyLines = [
      ...kept.map((e) => `• KEPT — ${e.source.title || e.domain} (${e.domain}): matched ${e.hits.length ? `"${e.hits.slice(0, 4).join('", "')}"` : 'the full set (broad ask)'} from your ask.${e.passage ? ` It says: ${e.passage.slice(0, 180)}${e.passage.length > 180 ? '…' : ''}` : ''}`),
      ...discarded.map((e) => `• THREW OUT — ${e.source.title || e.domain} (${e.domain}): shares nothing with your ask (looked for ${terms.slice(0, 5).join(', ')}).`),
      overlap.length > 0 ? `Overlap synthesis: ${overlap.map((e) => `${e.name} appears in ${e.count} of ${kept.length}`).join('; ')} — convergence across independent sources is the conclusion's basis.` : 'No cross-source overlap — each source covers a different subject, so the conclusion stays at the survey level.',
    ];
    return {
      ...local,
      framework: 'informational-news-digest',
      providerDisplayName: 'Solomon Live Source Digest',
      confidence: Math.min(0.7, 0.35 + 0.07 * kept.length),
      // THE SOURCES RIDE THE RESULT — kept ones only: an off-topic source neither clutters the
      // board nor gets read; its existence and the throw-out reason live in the [[WHY]] record.
      sources: kept.map((e) => ({
        url: e.source.url,
        title: e.source.title,
        relevantPassage: e.passage ? e.passage.slice(0, 400) : undefined,
      })),
      verdict: 'CONDITIONS',
      executiveSummary:
        `Here's what I found: ${conclusion}${marketNote}${boardPointer('the reasoning')}` +
        `\n\n[[WHY]]\n${whyLines.join('\n')}`,
      keyRisks: [
        'This is a digest of live reporting, attributed per source — headlines change; re-run for the current picture.',
        ...local.keyRisks,
      ],
      confidenceDrivers: [
        `${kept.length} live source(s) read this turn${discarded.length ? `; ${discarded.length} off-topic result(s) thrown out` : ''}; the conclusion synthesizes only what they actually said`,
      ],
    };
  }

  const suggestionAsk = isOpinionOrSuggestion(query);
  const noSources = grounding.sources.length === 0;
  // For a suggestion ask the pages are MATERIAL (names, ideas people actually use) — handed to the
  // reasoner, attached as sources, and never called off-topic.
  // Only ON-TOPIC pages are material: live, "suggest a name for our food truck" searched Wikipedia and
  // fed "Truck driver" / "Self-driving truck" into the prompt, and the answer drifted to menu items.
  const material = suggestionAsk && !noSources && relevance >= RELEVANCE_FLOOR
    ? (grounding.passages ?? []).slice(0, 4)
        .map((p) => String(p.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 240))
        .filter(Boolean)
    : [];
  const offTopicNote = noSources
    ? `I reached out for this, but no usable live source came back (${String(ungroundedReason || 'nothing relevant found').trim()}). It's a judgement call, so this is reasoning rather than a lookup.`
    : suggestionAsk
    ? `I read ${grounding.sources.length} live page(s) on this and used what they said as material; the pick is Solomon's judgement, not a quote.`
    : `I reached ${grounding.sources.length} live source(s) for this, but what came back was off-topic for your question ` +
      `(it covered only ${Math.round(relevance * 100)}% of what you asked), so I will NOT quote it back to you as the answer.`;

  let reasonedText = '';
  let reasoningTier = '';
  // Suggestion answers must actually LIST options (numbered/bulleted lines, bold/quoted items, or a
  // run of capitalised names). Live: fed only name-list INTROS as material, the small model echoed
  // them — "the top 350+ names are available" — and named nothing.
  const listsOptions = (text: string): boolean =>
    (text.match(/^\s*(?:\d+[.)]|[-*•])\s+\S/gm) ?? []).length >= 2
    || (text.match(/(?:^|\s)\d+[.)]\s+\S/g) ?? []).length >= 2  // inline "1. Maple … 2. Sunny …"
    || (text.match(/\*\*[^*\n]{2,40}\*\*|"[^"\n]{2,40}"/g) ?? []).length >= 3
    || /\b[A-Z][a-z]+(?:,\s+(?:or\s+|and\s+)?[A-Z][a-z]+){2,}/.test(text);
  if (!signal?.aborted && !episodeAsk) {
    // A suggestion ask ("a good name for a puppy") must not get the business-pricing scaffold below —
    // the small model dutifully answered pet names with margins and elasticity.
    const prompt = suggestionAsk
      ? suggestionPrompt(true)
      : `You are ${resolveAssistantIdentity().name}, a governed business-operations advisor. The operator asked: "${query}".\n` +
      `Answer ON-TOPIC and directly. Give a concise decision framework: the key trade-offs, what to check first, ` +
      `and the specific numbers you would need (current margin, price sensitivity / demand elasticity, competitor pricing, ` +
      `churn and repeat-purchase rate) to make the call with confidence. Do NOT discuss tariffs, macroeconomics, or any ` +
      `topic the operator did not ask about. If you are missing inputs, say which ones. Keep it under 180 words.`;
    try {
      const result = await reasoner(prompt, { purpose: 'informational-advice-ontopic', minAcceptableChars: 40 });
      if (result?.ok && typeof result.response === 'string' && result.response.trim().length >= 40) {
        reasonedText = result.response.trim();
        reasoningTier = result.tier === 'nim' ? 'cloud-assisted (NIM)' : 'local';
        // SCAFFOLD-ECHO GUARD (the answer-lane twin of codegen's request_not_prompt_echo): a small
        // model sometimes parrots the prompt's own instructions back as the "answer" — "Keep it under
        // 180 words", "Ensure all inputs are considered". Instruction text that exists ONLY in the
        // scaffold proves the output is an echo, not reasoning; discard it and fall through to the
        // honest local framework instead of presenting the template as an answer.
        // Echo evidence, ANY of: the scaffold's own instruction text; a word-count report
        // ("Word Count: 179" — the model bragging it obeyed the length rule); a bare
        // "Decision Framework" template header; or the prompt's example lever list parroted
        // more than once ("current margin" appearing 2+ times is the template regurgitated,
        // observed live as three identical bullet lists).
        if (/keep (it )?under (180|120) words|ensure all inputs are considered|if you are missing inputs, say which|this asks for your judgement|word count\W{0,3}\d+|^\s*\*{0,2}decision framework/im.test(reasonedText)
          || (reasonedText.match(/current margin/gi) ?? []).length >= 2) {
          reasonedText = '';
          reasoningTier = '';
        }
      }
    } catch {
      // Reasoning lane unavailable — fall through to the honest on-topic framework below.
    }
  }
  // A suggestion answer that names nothing is not an answer. If page material was in the prompt, it is
  // the likely cause (name-list intros with no names) — retry once on judgement alone.
  if (suggestionAsk && reasonedText && !listsOptions(reasonedText)) {
    reasonedText = '';
    reasoningTier = '';
    if (material.length && !signal?.aborted) {
      try {
        const retry = await reasoner(suggestionPrompt(false), { purpose: 'informational-suggestion-retry', minAcceptableChars: 40 });
        const text = retry?.ok && typeof retry.response === 'string' ? retry.response.trim() : '';
        if (text.length >= 40 && listsOptions(text) && !/this asks for your judgement|keep (it )?under 120 words/i.test(text)) {
          reasonedText = text;
          reasoningTier = retry.tier === 'nim' ? 'cloud-assisted (NIM)' : 'local';
        }
      } catch {
        // Honest fallback below.
      }
    }
  }

  // COLLOQUIAL + GET-TO-THE-POINT (operator doctrine): the visible/spoken answer is short plain
  // talk that pushes the operator toward what would actually settle the question. The off-topic
  // receipt and the full framework ride behind [[WHY]] — "explain why" surfaces them; they are
  // never dumped as the answer (the "long winded broken explanation" failure, observed live).
  // A business question's framework names the inputs that would settle it. Any other question is settled by a
  // better source, never by a revenue/margin checklist (live 2026-10-07: a Cloudflare migration question was told
  // to "identify the largest constraint first: revenue, margin, retention").
  const businessTopic = detectTopic(query) !== 'GENERAL';
  const neededInputs = businessTopic ? local.nextSteps.slice(0, 3).join('; ') : '';
  // SAY WHAT WAS SEARCHED. The off-topic verdict used to live only behind [[WHY]] and on the evidence
  // panel's intercept; the answer line said "I could not ground this" and nothing else (live 2026-10-05).
  const searched = grounding.searchQueries?.[0] || grounding.compiledSearchQuery || query;
  const missNext = missNextStep(query);
  const researchMiss: ResearchMiss | undefined = suggestionAsk ? undefined : {
    searched,
    sourcesRead: grounding.sources.length,
    outcome: noSources ? 'nothing' : 'off-topic',
    next: reasonedText ? 'this answer is my own reasoning, not a sourced fact' : missNext,
  };
  const executiveSummary = reasonedText
    ? `${reasonedText}\n\n[[WHY]]\n${offTopicNote} This answer is Solomon's own reasoning — ${reasoningTier} — not a web quote.`
    : suggestionAsk
    // No business template for a non-business judgement call, and no "0 off-topic sources" nonsense.
    ? `I don't have a good answer for that right now — nothing usable came back from the web and my reasoning lane didn't respond. Ask me again in a moment, or give me a bit more to go on.\n\n[[WHY]]\n${offTopicNote}`
    : episodeAsk
    ? `I can't call this one straight yet — I searched "${searched}" and the ${grounding.sources.length} live source${grounding.sources.length === 1 ? '' : 's'} that came back ${grounding.sources.length === 1 ? 'was' : 'were'} off-topic (${Math.round(relevance * 100)}% coverage), and I won't fake it. To settle it, ${missNext}.\n\n[[WHY]]\n${offTopicNote}`
    : `I can't call this one straight yet — I searched "${searched}" and the ${grounding.sources.length} live source${grounding.sources.length === 1 ? '' : 's'} that came back were off-topic (${Math.round(relevance * 100)}% coverage), and I won't fake it.${neededInputs ? ` What would settle it: ${neededInputs}. Bring me those and I'll run it for real.` : ` What would settle it: ${missNext}.`}\n\n[[WHY]]\n${offTopicNote}${businessTopic ? `\n\n${local.executiveSummary}` : ''}`;

  return {
    ...local,
    framework: reasonedText ? 'informational-reasoned-ontopic' : 'informational-ontopic-framework',
    // A suggestion answer shows the pages it reasoned over (off-topic pages elsewhere stay withheld).
    ...(material.length ? {
      sources: grounding.sources.slice(0, 6).map((source) => ({
        url: source.url,
        title: source.title,
        relevantPassage: grounding.passages.find((passage) => passage.url === source.url)?.text?.slice(0, 400),
      })),
    } : {}),
    providerDisplayName: reasonedText ? 'Solomon Governed Reasoning' : 'Solomon On-Topic Framework',
    confidence: Math.min(local.confidence, reasonedText ? 0.5 : 0.35),
    verdict: 'CONDITIONS',
    executiveSummary,
    keyRisks: [
      noSources
        ? 'No usable live source came back — this is Solomon\'s reasoned judgement, not a sourced fact.'
        : suggestionAsk
        ? 'A judgement call: the pages read were used as material; the suggestions and the pick are Solomon\'s reasoning.'
        : 'The live sources reached for this were off-topic and were NOT used as the answer — this is reasoned, on-topic guidance.',
      ...local.keyRisks,
    ],
    confidenceDrivers: [
      noSources
        ? 'No live source was read — a judgement ask answered by reasoning'
        : suggestionAsk
        ? `${grounding.sources.length} live page(s) read and reasoned over — a judgement ask, not extracted`
        : `Grounded evidence covered only ${Math.round(relevance * 100)}% of the question — below the ${Math.round(RELEVANCE_FLOOR * 100)}% relevance floor`,
      reasonedText ? `On-topic answer composed via the governed reasoning lane (${reasoningTier})` : 'On-topic answer composed from the local framework (reasoning lane unavailable)',
      'Off-topic verbatim web text was withheld, never shipped as the answer',
    ],
    reasoningTrace: [
      { step: 'Relevance gate', reasoning: `Conversational/advice query; grounded relevance ${relevance.toFixed(2)} < floor ${RELEVANCE_FLOOR}. Suppressed extractive answer.`, confidence: 0.9 },
      { step: reasonedText ? 'Governed reasoning' : 'On-topic framework', reasoning: reasonedText ? `Composed an on-topic answer via the ${reasoningTier} reasoning lane.` : 'Reasoning lane unavailable; answered from the on-topic local framework with missing-input asks.', confidence: reasonedText ? 0.7 : 0.5 },
    ],
    rawModel: reasonedText ? `reasoned:${reasoningTier}` : 'ontopic-framework',
    intentType: 'INFORMATIONAL',
    topicLabel: `${local.topicLabel} · on-topic reasoned`,
    ...(researchMiss ? { researchMiss } : {}),
  };
}

// ── MEM-PALACE ENRICHMENT SEAM ───────────────────────────────────────────────
// The compose path pulls relevant STORED knowledge from the operator's memory palace on the SMALLEST
// compute (lexical SQLite recall, semantic OFF) to enrich a category answer BEFORE spending any model —
// this is the operator's compute-efficiency architecture, not bigger hardware, supplying the depth.
// Injectable so tests can prove the recall is invoked AND its result is actually woven into the answer
// with no DB/LanceDB. Default is the real governed lexical recall, fail-closed to empty on any error.
export interface PalaceEnrichmentEntry { text: string; memoryId: string }
export interface PalaceEnrichment {
  entries: PalaceEnrichmentEntry[];
  invoked: boolean;
  /** How many distinct candidate passages the recall CONSIDERED before ranking down to `entries`. */
  candidatesConsidered?: number;
  /** Which of the category's defined variables the recalled facts collectively COVER — the depth signal. */
  variablesCovered?: string[];
}
export type PalaceRecall = (input: { tenantId: string; query: string; topic: string }) => Promise<PalaceEnrichment>;

// ── DEPTH: the category's DEFINED VARIABLES ──────────────────────────────────
// A category answer is COMPLETE when it covers the levers the category is defined by, not just the
// words the operator happened to type. TOPIC_CONTENT.relatedTerms + the topic label ARE that defined
// variable set (Pricing → profit margin, average ticket, price elasticity, churn). Recall broadens over
// these so it surfaces stored facts about the WHOLE category, and coverage over them is the depth score.
export function categoryVariableTerms(topic: string): string[] {
  const content = TOPIC_CONTENT[topic] || TOPIC_CONTENT.GENERAL;
  const terms = new Set<string>();
  const add = (value: string): void => {
    for (const word of String(value).toLowerCase().match(/[a-z]+/g) ?? []) {
      if (word.length > 2 && !GENERIC_FILLER.has(word) && !SEARCH_STOPWORDS.has(word)) terms.add(word);
    }
  };
  content.relatedTerms.forEach(add);
  add(content.topicLabel);
  return [...terms];
}

export interface RankedPalace { entries: PalaceEnrichmentEntry[]; variablesCovered: string[] }
/**
 * RANK recalled candidates for DEPTH, not just recall. Each candidate is scored by how many of the
 * operator's OWN query terms it contains (weighted double — direct relevance) plus how many of the
 * category's defined variables it touches (breadth). Near-duplicate passages are collapsed so the answer
 * cites DISTINCT facts. Returns the top `limit` entries and the union of category variables they cover.
 * Pure and deterministic — no DB, no model — so the ranking is unit-testable on its own.
 */
export function rankPalaceEntries(
  candidates: PalaceEnrichmentEntry[],
  query: string,
  topic: string,
  limit = 6,
): RankedPalace {
  const qTerms = new Set(substantiveTerms(query).map((t) => t.toLowerCase()));
  const vTerms = new Set(categoryVariableTerms(topic).map((t) => t.toLowerCase()));
  const seen = new Set<string>();
  const scored: Array<PalaceEnrichmentEntry & { score: number; coveredVars: string[] }> = [];
  for (const candidate of candidates) {
    const text = String(candidate.text ?? '').trim();
    if (!text) continue;
    const norm = text.toLowerCase().replace(/\s+/g, ' ').trim();
    const key = norm.slice(0, 160);
    if (seen.has(key)) continue; // collapse near-duplicate recalled passages → DISTINCT facts only
    seen.add(key);
    const tokens = new Set(norm.match(/[a-z0-9]+/g) ?? []);
    let q = 0;
    const coveredVars: string[] = [];
    for (const token of tokens) if (qTerms.has(token)) q += 1;
    for (const v of vTerms) if (tokens.has(v)) coveredVars.push(v);
    // Query terms weigh double (direct relevance); category-variable breadth is the depth bonus.
    const score = q * 2 + coveredVars.length;
    scored.push({ text, memoryId: candidate.memoryId, score, coveredVars });
  }
  scored.sort((a, b) => b.score - a.score || b.coveredVars.length - a.coveredVars.length);
  const top = scored.slice(0, Math.max(1, limit));
  const entries = top.map(({ text, memoryId }) => ({ text, memoryId }));
  const variablesCovered = [...new Set(top.flatMap((s) => s.coveredVars))];
  return { entries, variablesCovered };
}

// The candidate pool pulled from SQLite before ranking. Larger than the old flat cap of 4 so the ranker
// has MORE, more-relevant passages to choose from — recall does the work, cheaply (lexical, no vectors).
const PALACE_CANDIDATE_POOL = 16;
const PALACE_MAX_ENTRIES = 6;

export const recallInformationalPalace: PalaceRecall = async ({ tenantId, query, topic }) => {
  const wing = String(tenantId ?? '').trim();
  const q = String(query ?? '').trim();
  if (!wing || !q) return { entries: [], invoked: false, candidatesConsidered: 0, variablesCovered: [] };
  try {
    const { recallFromPalace } = await import('../runtime/mempalace-solomon-adapter.js');
    // The 'evidence' drawer is the grounded-research knowledge diary; 'domain:informational' is the
    // informational working room. Semantic recall is OFF — lexical SQLite recall is the cheapest retrieval
    // and needs no vector-index warm-up, matching compute-efficient retrieval on small hardware.
    //
    // DEPTH: broaden the retrieval query with the category's DEFINED VARIABLES so lexical recall surfaces
    // stored facts covering the WHOLE category — churn/elasticity/average-ticket knowledge is pulled for a
    // pricing question even when the operator's exact words don't repeat those terms. The broadened query
    // only widens RECALL; rankPalaceEntries then restores PRECISION by weighting the operator's own terms.
    const varTerms = categoryVariableTerms(topic);
    const broadenedQuery = [q, ...varTerms].join(' ').slice(0, 3900);
    const recalled = await recallFromPalace({
      tenantId: wing, room: 'domain:informational', drawer: 'evidence',
      query: broadenedQuery, limit: PALACE_CANDIDATE_POOL, semantic: false,
    });
    const candidates = recalled.entries
      .map((entry) => ({ text: String(entry.verbatim ?? '').trim(), memoryId: entry.memoryId }))
      .filter((entry) => entry.text.length > 0);
    const ranked = rankPalaceEntries(candidates, q, topic, PALACE_MAX_ENTRIES);
    return {
      entries: ranked.entries,
      invoked: true,
      candidatesConsidered: candidates.length,
      variablesCovered: ranked.variablesCovered,
    };
  } catch {
    return { entries: [], invoked: false, candidatesConsidered: 0, variablesCovered: [] };
  }
};

// Kept as the injectable default under the original name for existing call sites and tests.
const defaultPalaceRecall: PalaceRecall = recallInformationalPalace;

function truncateExtract(text: string, max: number): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

/** Pull the concrete VARIABLES an operator put in the query so the category framework is FILLED with
 *  their specifics rather than left generic — the magnitude under consideration and the timeframe. */
export function extractQueryVariables(query: string): { magnitude: string | null; timeframe: string | null } {
  const q = String(query ?? '');
  const figures = extractFigures(q);
  const first = figures[0];
  const magnitude = first
    ? (first.unit === 'USD' ? `$${first.value}` : first.unit === '%' ? `${first.value}%` : `${first.value} ${first.unit}`)
    : null;
  const tf = q.match(/\b(?:this|next|last)\s+(?:quarter|month|year|week)\b/i) || q.match(/\b(?:today|tonight|q[1-4])\b/i);
  const timeframe = tf ? tf[0] : null;
  return { magnitude, timeframe };
}

export interface GroundedCitation { n: number; title: string; extract: string; url: string }
/** Turn captured live sources into STRUCTURED citations (title + extract + url) — evidence shown AS
 *  citations, never stitched verbatim into the answer prose. The extract is the first captured passage
 *  for that source, trimmed; a source with no captured passage still cites its title + url. */
export function buildGroundedCitations(
  grounding: { sources: Array<{ url: string; title: string }>; passages: Array<{ url: string; text: string }> },
  maxCitations = 5,
): GroundedCitation[] {
  const out: GroundedCitation[] = [];
  for (const source of grounding.sources.slice(0, maxCitations)) {
    const passage = grounding.passages.find((p) => p.url === source.url);
    const extract = passage ? truncateExtract(passage.text, 260) : '';
    out.push({ n: out.length + 1, title: String(source.title || source.url || 'source'), extract, url: String(source.url || '') });
  }
  return out;
}

function renderCitationBlock(citations: GroundedCitation[]): string {
  if (citations.length === 0) return '';
  const lines = citations.map((c) => `  [${c.n}] ${c.title}${c.extract ? ` — “${c.extract}”` : ''} (${c.url})`);
  return `\n\nGrounded in live sources (cited, not quoted as the answer):\n${lines.join('\n')}`;
}

/**
 * COMPOSE a complete, on-topic category answer from the operator's compute-efficient retrieval
 * architecture — NOT verbatim extractive stitching. Substance comes from three cheap sources: (1) the
 * category TOPIC_CONTENT with its defined variables filled from the query, (2) stored knowledge recalled
 * from the memory palace, and (3) captured live sources integrated as structured citations. The small
 * local model is used ONLY to PHRASE — it is handed the already-complete brief and told to add no facts;
 * the structural answer stands on its own if the phraser is absent or fails.
 */
export async function composeCategoryAnswer(input: {
  query: string;
  topic: string;
  vars: { magnitude: string | null; timeframe: string | null };
  citations: GroundedCitation[];
  palace: PalaceEnrichment;
  phraser?: GovernedReasoner;
  signal?: AbortSignal;
}): Promise<{ text: string; phrasedByModel: boolean }> {
  const content = TOPIC_CONTENT[input.topic] || TOPIC_CONTENT.GENERAL;
  const varClause = [
    input.vars.magnitude ? `the ${input.vars.magnitude} move you're weighing` : null,
    input.vars.timeframe ? `over ${input.vars.timeframe}` : null,
  ].filter(Boolean).join(' ');
  const opener = varClause
    ? `On ${content.topicLabel.toLowerCase()} — specifically ${varClause} — here is the decision framework. ${content.definition}`
    : `On ${content.topicLabel.toLowerCase()}: ${content.definition}`;
  const levers = content.howToUse.slice(0, 4).map((lever, i) => `  ${i + 1}. ${lever}`).join('\n');
  const palaceLines = input.palace.entries.length > 0
    ? `\n\nFrom your saved knowledge (memory palace):\n${input.palace.entries.map((e) => `  • ${truncateExtract(e.text, 200)}`).join('\n')}`
    : '';
  // The PROSE the model may rephrase — opener, levers, recalled knowledge. Citations are kept OUT of it
  // so the exact source list is appended once, machine-checkable, even if a model dropped a marker.
  const structuralProse = `${opener}\n\nWhat to do:\n${levers}${palaceLines}`;
  const citationBlock = renderCitationBlock(input.citations);

  let phrasedByModel = false;
  let phrased = '';
  if (input.phraser && !input.signal?.aborted) {
    try {
      const prompt =
        `You are ${resolveAssistantIdentity().name}, a governed business-operations advisor. Rephrase the decision brief below into a tight, ` +
        `on-topic answer to the operator's question: "${input.query}". Do NOT add facts, numbers, or claims beyond ` +
        `what the brief already contains — only improve clarity and flow. Keep it under 180 words.\n\n---\n${structuralProse}`;
      const result = await input.phraser(prompt, { purpose: 'informational-category-phrasing', minAcceptableChars: 60 });
      if (result?.ok && typeof result.response === 'string' && result.response.trim().length >= 60) {
        phrased = result.response.trim();
        phrasedByModel = true;
      }
    } catch {
      // Reasoning lane unavailable — the structural brief is already complete and stands on its own.
    }
  }
  const proseBody = phrasedByModel ? phrased : structuralProse;
  return { text: `${proseBody}${citationBlock}`, phrasedByModel };
}

export async function buildGroundedInformationalResult(
  request: DecisionRequest,
  classification: IntentClassification,
  grounder: (query: string) => Promise<GroundingResult> = defaultWebGrounder,
  options: { signal?: AbortSignal; forceRefresh?: boolean; reasoner?: GovernedReasoner; palaceRecall?: PalaceRecall; phrase?: boolean; internetAccessEnabled?: boolean; historyCorpus?: typeof researchCorpusFirst } = {},
): Promise<InformationalResult> {
  // 1. A local tool answers exactly — never spend a network round trip on it.
  const startedAt = Date.now();

  // Rung 1, widened: exact arithmetic, unit conversion and date maths. Declines
  // readily — a missed cheap answer costs milliseconds, a wrong one costs trust.
  const computed = tryDeterministicLookup(request.query ?? '');
  if (computed.answered) {
    recordLadderStep({ step: 'DETERMINISTIC', durationMs: Date.now() - startedAt, modelInvoked: false });
    return {
      framework: `deterministic-${computed.kind.toLowerCase().replace(/_/g, '-')}`,
      confidence: 1,
      confidenceDrivers: ['Computed exactly', 'No model, no network', computed.working],
      verdict: 'CONDITIONS',
      providerDisplayName: 'Solomon Deterministic Tool',
      executiveSummary: `${computed.answer}\n\n${computed.working}`,
      nextSteps: [],
      keyRisks: [],
      changeMindFactors: [],
      reasoningTrace: [{ step: 'Exact calculation', reasoning: computed.working, confidence: 1 }],
      rawModel: `deterministic:${computed.kind.toLowerCase()}`,
      intentType: 'DETERMINISTIC',
      topicLabel: 'Exact calculation',
    };
  }

  const deterministic = resolveDeterministicAnswer(request.query);
  if (deterministic) {
    recordLadderStep({ step: 'DETERMINISTIC', durationMs: Date.now() - startedAt, modelInvoked: false });
    return buildInformationalResult(request, classification);
  }

  // 2. Reuse durable, tenant-scoped research for stable questions. This is the
  // rung that makes yesterday's successful internet venture improve tomorrow's
  // answer after a restart. Fresh/current intent bypasses it and searches live.
  // A force-refresh turn ("that's wrong, forget it" / "get the latest") MUST skip this
  // rung too: forgetAnswer already clears the durable groundAnswer caches for such a turn,
  // but this learned source-memory rung is a SEPARATE cache and would otherwise re-serve the
  // same retained answer before the fresh grounder ever runs — the exact re-read the operator
  // asked for. Bypassing it is self-healing: the live grounder below re-records the memory.
  // A judgement / suggestion ask never reuses a learned answer: that memory re-serves EXTRACTED source
  // sentences, and "a good name for a puppy" answered with a pile of quotes from name-list intros was
  // the live result once the pages had been learned. The reasoner re-reads them as material below.
  const learned = options.forceRefresh || isOpinionOrSuggestion(request.query ?? '') ? null : learnedAnswerFromMemory(request);
  if (learned) {
    recordLadderStep({ step: 'CACHE', durationMs: Date.now() - startedAt, modelInvoked: false });
    return learned;
  }

  // 3. THE LIBRARY, THEN THE WEB. If the local knowledge base confidently covers this (FULL coverage of
  // verified passages), ground on it — offline, instant, and it renders the passage live in the box. A
  // force-refresh turn ("get the latest") skips it. Anything the library doesn't fully cover — current
  // events, prices, news — falls through to live web research exactly as before.
  let grounding: GroundingResult | null = null;
  // The precision gate (genuinelyCoveredByLibrary) makes this safe on EVERY lane, including the live /turn
  // route that injects its own web grounder — library-first fires only when the library genuinely covers
  // the question, so it no longer needs to be restricted to the default grounder.
  if (!options.forceRefresh && !options.signal?.aborted) {
    grounding = await groundFromKnowledgeLibrary(request.query ?? '', request.tenantId ?? '');
  }
  if (!grounding) {
    try {
      grounding = options.signal?.aborted
        ? { grounded: false, query: request.query ?? '', reason: 'The owning turn cancelled research.', unread: [] }
        : await grounder(request.query ?? '');
    } catch (error) {
        grounding = {
        grounded: false,
        query: request.query ?? '',
        reason: `The grounding attempt failed: ${error instanceof Error ? error.message : String(error)}`,
        unread: [],
      };
    }
    // Web empty: the verified library is the fallback before "I could not ground this". Current-events
    // questions are excluded (isCacheable inside), and a forced refresh wanted the live web only.
    if (!grounding.grounded && !options.forceRefresh && !options.signal?.aborted && !isRecentNewsRequest(request.query ?? '')) {
      const fallback = await groundFromKnowledgeLibrary(request.query ?? '', request.tenantId ?? '', { webFailed: true });
      if (fallback) grounding = fallback;
    }
  }

  // A current-events question asks what happened. It must never fall into the business-advice
  // recovery prompt, nor require one article to repeat every word of a broad weekly briefing.
  if (isRecentNewsRequest(request.query ?? '')) {
    const readPassages = grounding.grounded ? grounding.passages : [];
    // RECENCY IS ENFORCED, not hoped for: "tell me what the news was" read out a 2020 hurricane live-blog among
    // 2026-10-09 headlines (live Kingmaker). Dated items outside the window are dropped; undated ones are never
    // presented as today's news; an empty window is said plainly instead of padded with old items.
    const recency = grounding.grounded
      ? partitionNewsByRecency(grounding.sources.map(source => ({
        ...source,
        publishedAt: source.publishedAt ?? readPassages.find(p => p.url === source.url)?.publishedAt,
        relevantPassage: readPassages.find(p => p.url === source.url)?.text ?? source.title,
      })), request.query ?? '')
      : { fresh: [], stale: [], undated: [], windowHours: newsWindowHours(request.query ?? '') };
    const currentSources = recency.fresh.slice(0, 6);
    let historical = compareCurrentClaimsToHistory({query:request.query??'',current:[],knowledge:[]});
    let historicalSources: Array<{url:string;title:string;relevantPassage:string}> = [];
    // A general digest ("what happened in the news cycle this week") has NO subject, so there is nothing for
    // local records to be the history OF. Looking them up by the question's leftover words is what attached
    // off-subject records (bicycle rides, for "news cycle") as extra "sources" and lifted the spoken
    // confidence on a digest that was not about them. Only a topic digest gets the historical cross-check.
    const digestSubject = newsSubjectTerms(request.query ?? '');
    if (digestSubject.length === 0) historical = { ...historical, summary: 'General digest with no single subject, so no local-record cross-check was run.' };
    if (grounding.grounded && request.tenantId && digestSubject.length > 0 && !options.signal?.aborted) {
      try {
        // Current intent must not be ANSWERED from the static corpus, but the
        // subject-only form can still retrieve verified records for comparison.
        const subject=digestSubject.join(' ');
        const local=await (options.historyCorpus ?? researchCorpusFirst)({query:subject,tenantId:request.tenantId});
        const knowledge=local.passages.slice(0,12).map(p=>({title:p.document.title,url:p.document.sourceId,text:p.extract,origin:'KNOWLEDGE_BASE' as const}));
        historical=compareCurrentClaimsToHistory({
          query:request.query??'',
          current:grounding.passages.map(p=>({title:p.title,url:p.url,text:p.text,publishedAt:p.publishedAt,origin:'CURRENT' as const})),
          knowledge,
        });
        const matched=new Set(historical.overlaps.map(item=>item.knowledgeUrl));
        historicalSources=knowledge.filter(item=>matched.has(item.url)).slice(0,4).map(item=>({url:item.url,title:item.title,relevantPassage:item.text}));
      } catch {
        // History comparison is additive. Live reporting remains usable when a
        // local shard is absent or its verification ledger cannot be read.
      }
    }
    const sources=[...currentSources,...historicalSources];
    const shallow = grounding.grounded && grounding.belowStrictFloor === true;
    const findings = currentSources.map(s => s.relevantPassage.replace(/^Current indexed (?:headline|summary):\s*/i, '').trim());
    const answer = currentSources.length
      ? `${shallow ? 'Recent indexed reporting I found' : 'Recent reporting I read'}: ${findings.join(' ')}${shallow ? ' This is summary-level evidence; I did not verify the full articles.' : ''}\n\nHistorical cross-check: ${historical.summary}`
      : recency.stale.length || recency.undated.length
        ? `I found nothing published in the last ${describeWindow(recency.windowHours)} — ${[recency.stale.length ? `${recency.stale.length} older item${recency.stale.length === 1 ? '' : 's'}` : '', recency.undated.length ? `${recency.undated.length} undated item${recency.undated.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ')} came back, and I won't pass ${recency.stale.length + recency.undated.length === 1 ? 'it' : 'them'} off as current news.`
        : 'I could not retrieve dated, relevant reporting for that period. I cannot reliably tell you what happened from the sources available right now.';
    recordLadderStep({ step: 'SCAFFOLD', durationMs: Date.now() - startedAt, modelInvoked: false, pagesFetched: 0 });
    return {
      framework: sources.length ? 'informational-news-digest' : 'informational-news-unavailable',
      confidence: sources.length ? Math.min(shallow ? 0.6 : 0.8, 0.3 + sources.length * 0.06) : 0,
      confidenceDrivers: [currentSources.length ? `${currentSources.length} relevant reports; ${shallow ? 'discovery summaries only' : 'publisher passages attached'}` : 'No current evidence available', `Historical policy: ${historical.policy}`],
      verdict: currentSources.length ? 'CONDITIONS' : 'ESCALATED', providerDisplayName: 'Solomon Current News + Historical Check',
      executiveSummary: answer, nextSteps: [], keyRisks: [
        ...(shallow?['Discovery summaries do not establish the details or causes of an event.']:[]),
        ...(historical.status==='POTENTIAL_CONFLICT'?['A contradiction signal requires human or deeper semantic review before calling an account false or deliberately misleading.']:[]),
      ],
      changeMindFactors: ['A newly discovered earlier primary record can change the provenance anchor.', ...(historical.policy==='REPRODUCIBLE_EVIDENCE_CAN_SUPERSEDE'?['Later reproducible evidence can supersede an older scientific or technical conclusion.']:[])],
      reasoningTrace: [{step:'Historical provenance comparison',reasoning:historical.summary,confidence:historical.status==='NO_OVERLAP'?0.3:0.65}], rawModel: 'source-digest+historical-provenance', intentType: 'INFORMATIONAL', topicLabel: 'Current events',
      sources, belowStrictFloor: shallow,
      historicalCheckSummary: historical.summary,
    };
  }

  // SUBJECT GATE (specific-fact lookups). "What is the tallest mountain in Arizona" read pages about a
  // trans-Neptunian object's 25 km peak; every figure in the phrased answer was on those pages, so the
  // specifics check admitted it, and it shipped as "the tallest mountain in Arizona is 25 km tall". A
  // fraction-of-terms floor passes that too (tallest + mountain = 67%). For a specific fact, every
  // subject word of the question has to appear in the evidence — the one that is missing is usually the
  // constraint that makes it THIS question. When one is missing, say so instead of answering.
  if (grounding.grounded && isSpecificFactLookup(request.query ?? '')) {
    const missing = missingSubjectTerms(request.query ?? '', grounding.passages ?? []);
    if (missing.length > 0) {
      grounding = {
        grounded: false,
        query: grounding.query,
        reason: `The pages I read never mention ${missing.map((t) => `"${t}"`).join(' or ')}, so they cannot answer this — I will not stitch an answer from a different subject.`,
        unread: grounding.unread ?? [],
        searchQueries: grounding.searchQueries ?? [grounding.compiledSearchQuery],
        candidates: grounding.sources.length,
      } as GroundingResult;
    }
  }

  if (grounding.grounded) {
    // A judgement / suggestion ask is REASONED over what the pages say, never extracted from them: a
    // names page often yields only its title ("Top Golden Retriever Dog Names") once the host blocks the
    // full read, and extractive synthesis turned that title into the suggestion "Golden Retriever".
    if (isOpinionOrSuggestion(request.query ?? '')) {
      recordLadderStep({ step: 'SCAFFOLD', durationMs: Date.now() - startedAt, modelInvoked: true });
      return composeReasonedAdviceResult(
        request,
        classification,
        grounding,
        groundingRelevance(request.query ?? '', grounding.passages ?? []),
        options.reasoner ?? defaultGovernedReasoner,
        options.signal,
      );
    }
    // RELEVANCE FLOOR (conversational / advice only). Before composing a verbatim extractive answer,
    // check whether the grounded evidence is even ABOUT the question. For an advice/opinion/current
    // question whose evidence falls below the floor, ship an ON-TOPIC reasoned answer instead of an
    // off-topic quote — the exact defect where "should we raise prices 10%" returned tariff text.
    if (isConversationalOrAdvice(request.query ?? '')) {
      const relevance = groundingRelevance(request.query ?? '', grounding.passages ?? []);
      if (relevance < RELEVANCE_FLOOR) {
        recordLadderStep({ step: 'SCAFFOLD', durationMs: Date.now() - startedAt, modelInvoked: true });
        return composeReasonedAdviceResult(
          request,
          classification,
          grounding,
          relevance,
          options.reasoner ?? defaultGovernedReasoner,
          options.signal,
        );
      }
    }
    // CACHE and RETRIEVAL are distinguished by what actually happened, not by
    // the shape of the answer: a cached result carries the age of its evidence.
    recordLadderStep({
      step: grounding.servedFromCache ? 'CACHE' : 'SCAFFOLD',
      durationMs: Date.now() - startedAt,
      modelInvoked: false,
      pagesFetched: grounding.sources.length,
    });
    const sourceList = grounding.sources.map((s) => s.url);
    // Record what this answer was made of. The work already happened; observing
    // it is free, and it is what lets a repeatedly-confirmed answer eventually
    // become an instant one.
    const figures = grounding.passages.flatMap((p) => extractFigures(p.text));
    observeAnswer(request.query ?? '', {
      low: figures.length > 0 ? Math.min(...figures.map((f) => f.value)) : undefined,
      high: figures.length > 0 ? Math.max(...figures.map((f) => f.value)) : undefined,
      unit: figures[0]?.unit,
      sources: sourceList,
      domains: [],
    });
    // Run the evidence through the method. This is what turns a list of quotes
    // into an answer: it surfaces where sources DISAGREE, states what would
    // change the conclusion, and names what is still unknown. No model involved.
    const reasoned = reason(request.query ?? '', grounding);
    // The RECEIPT (quotes + what-would-settle-it) is kept for the audit trail below (style lint,
    // stored context), but it no longer LEADS the answer. The old lead stitched the highest-ranked
    // verbatim spans as the answer regardless of whether they were ABOUT the category — the weak
    // "0.2 fragment" defect. It is replaced by composeCategoryAnswer below.
    const answerText = renderReasoning(reasoned);

    // ── COMPOSE, don't stitch ──────────────────────────────────────────────────────────────────
    // Depth comes from the operator's compute-efficient retrieval architecture, not bigger hardware:
    //   (1) the detected CATEGORY's TOPIC_CONTENT, with its defined variables filled from the query,
    //   (2) relevant STORED knowledge recalled cheaply (lexical) from the memory palace, and
    //   (3) the captured live sources integrated as STRUCTURED CITATIONS (title+extract+url).
    // The small local model, when enabled, only PHRASES this already-complete brief.
    const composeTopic = detectTopic(request.query ?? '');
    const palace = await (options.palaceRecall ?? defaultPalaceRecall)({
      tenantId: request.tenantId ?? '', query: request.query ?? '', topic: composeTopic,
    });
    const citations = buildGroundedCitations(grounding);
    const composedAnswer = await composeCategoryAnswer({
      query: request.query ?? '',
      topic: composeTopic,
      vars: extractQueryVariables(request.query ?? ''),
      citations,
      palace,
      phraser: options.phrase ? (options.reasoner ?? defaultGovernedReasoner) : undefined,
      signal: options.signal,
    });
    // GENERAL = detectTopic() matched NO business category. The business-advice scaffold
    // ("On business concept: Solomon answers business-advice questions...") is the wrong shape
    // for a general-knowledge question, and it BURIED the grounded answer under a blurb —
    // observed live on an 8GB M3: "who won the 2022 World Cup", "capital of Japan", "how tall
    // is Everest" all came back as the identical business template + citations. For GENERAL,
    // lead with the answer COMPOSED FROM THE SOURCES just read (the reasoned extractive answer
    // + the same structured citation block). A recognized business topic keeps its
    // category-framework composition completely unchanged.
    // ANSWER-FIRST for GENERAL: lead with the direct, source-bound answer ("Argentina won the
    // 2022 FIFA World Cup…") composed from the accepted passages, THEN the search receipt
    // (renderReasoning's "I read N page(s)…"), THEN the structured citations. composeExtractiveAnswer
    // is extractive + citation-bound — every sentence is a VERBATIM span from a passage the reasoner
    // already accepted, promotional wording filtered, figure-bearing plain first — so this is NOT the
    // old "0.2 fragment" stitch; it returns null when there is nothing to compose, in which case the
    // receipt leads exactly as before. The receipt is preserved BELOW the answer, so the honest
    // "here is what I actually read" is never dropped, just no longer the headline.
    const extractive = composeTopic === 'GENERAL' ? composeExtractiveAnswer(reasoned) : null;
    // THE REPORT IS THE CONCLUSION (operator contract): the receipt + citations stay complete and
    // honest, but ride behind the [[WHY]] marker — stripped from the default report and the voice
    // line, surfaced whole by "explain why". A headline-index read (google-news-rss) has no prose
    // to extract, so its conclusion is the deterministic overlap synthesis of what the titles
    // actually converge on — never an enumeration of every headline.
    const headlineIndex = grounding.searchProvider === 'google-news-rss';
    const overlapLead = headlineIndex ? overlappingTitleEntities(grounding.sources.map((s) => s.title ?? ''), digestQueryTerms(request.query ?? '')) : [];
    const conclusionLead = headlineIndex
      ? `Here's what I found: ${grounding.sources.length} live source${grounding.sources.length === 1 ? '' : 's'}; ${overlapLead.length > 0
          ? `they converge on ${overlapLead.map((e) => `${e.name} (${e.count} sources)`).join(', ')}.`
          : 'each covers a different subject — no cross-source convergence yet.'}${boardPointer('the full reasoning')}`
      : (isDigestAsk(request.query ?? '') ? sourceDigestLead(request.query ?? '', grounding) : null) ?? extractive?.answer ?? null;
    const composedBody = composeTopic === 'GENERAL'
      ? (conclusionLead
          ? `${conclusionLead}\n\n[[WHY]]\n${answerText}${renderCitationBlock(citations)}`
          : `${answerText}${renderCitationBlock(citations)}`)
      : composedAnswer.text;
    // The research did not run through the operator's Chrome as his setting asks (not connected, too old, or it
    // came back empty): say so ABOVE the fold, so it is part of the answer and not buried in the reasoning.
    const answerBody = grounding.searchNote
      ? (composedBody.includes('\n\n[[WHY]]')
          ? composedBody.replace('\n\n[[WHY]]', `\n\n${grounding.searchNote}\n\n[[WHY]]`)
          : `${composedBody}\n\n${grounding.searchNote}`)
      : composedBody;
    // The stored context IS the composed answer (so a later matching request served from the learned
    // rung keeps the direct, on-topic answer), with the receipt appended for depth.
    const composedLead = `${answerBody}\n\n`;
    // A successful web question is a durable acquisition event. Persist the
    // compact, source-linked context under the same keywords that triggered the
    // search so the next related venture can retrieve it before semantic routing.
    // The full pages are never stored here: only selected passages, URLs, time,
    // provider and contradictions/unknowns. Governed memory writes an audit entry
    // and remains tenant isolated.
    try {
      const keywords = searchKeywords(request.query ?? '');
      if (!request.tenantId?.trim() || !request.userId?.trim()) throw new Error('MEMORY_AUTHORITY_REQUIRED');
      // A snippet-only grounding (no page body read) is shown once, flagged, but is never LEARNED: the
      // learned rung would otherwise re-serve that fragment for 30 days ahead of any fresh research
      // (sbench sb-muhhkyrb-cjbv: a model question kept returning one search snippet after every fix).
      if ((grounding as { belowStrictFloor?: boolean }).belowStrictFloor === true) throw new Error('WEAK_GROUNDING_NOT_LEARNED');
      recordGovernedMemory({
        tenantId: request.tenantId,
        userId: request.userId,
        projectId: 'default',
        type: 'source_memory',
        source: `web-question:${keywords.join('-').slice(0, 160) || 'general'}:${Date.now()}`,
        confidence: Math.min(0.8, 0.35 + reasoned.receipt.distinctDomains * 0.1),
        provenance: 'GOVERNED_WEB_QUESTION_CONTEXT',
        tags: ['web-question', 'keyword-context', ...keywords],
        content: {
          question: String(request.query ?? '').slice(0, 1000), keywords,
          compiledSearchQuery: grounding.compiledSearchQuery,
          searchKeywords: grounding.searchKeywords,
          // Persist the composed citation-bound lead WITH the receipt (the same body shown live), so a
          // later matching request served from this learned rung keeps the direct answer, not just the receipt.
          answerSummary: `${composedLead}${answerText}`.slice(0, 4000), searchProvider: grounding.searchProvider,
          searchedAt: new Date().toISOString(), refreshRequiredForCurrentClaims: true,
          sources: grounding.sources.slice(0, 12),
          selectedPassages: grounding.passages.slice(0, 12).map((passage) => ({
            text: passage.text.slice(0, 1200), url: passage.url, title: passage.title,
            score: passage.score, fromCounterSearch: passage.fromCounterSearch === true,
          })),
          unknowns: reasoned.unknowns.slice(0, 20),
          numericConflicts: reasoned.numericConflicts.slice(0, 20),
        },
      });
    } catch {
      // Memory enrichment must never suppress an otherwise grounded answer.
    }
    // Vectorization and shard writes are deliberately background work: they make
    // the next related turn smarter without extending the current spoken answer.
    // Native LanceDB activation is not actually background work when invoked in
    // the coordinator process: its startup blocks the event loop before the HTTP
    // response can flush. Durable governed source memory above remains active;
    // vector indexing is reserved for the dedicated/opt-in worker path.
    if (request.tenantId?.trim() && process.env.SOLOMON_BACKGROUND_VECTOR_LEARNING === '1') {
      void persistEngineKnowledgeContext({
        tenantId: request.tenantId, engineId: 'evidence', title: `Web context: ${String(request.query ?? '').slice(0, 120)}`,
        question: String(request.query ?? ''), compiledQuery: grounding.compiledSearchQuery,
        keywords: grounding.searchKeywords, answer: answerText, sources: grounding.sources,
      }).catch(() => undefined);
    }
    const styleViolations = checkUtterance(answerText).filter((v) =>
      // Quoted source material may legitimately contain marketing or urgency
      // language; only Solomon's OWN framing is held to the rule.
      v.kind !== 'MANUFACTURED_URGENCY' && v.kind !== 'CONFIRMSHAMING');
    const localFramework = buildInformationalResult(request, classification);
    // CONFIDENCE reflects COVERAGE — grounding breadth PLUS category coverage PLUS how much stored
    // knowledge the memory palace contributed. A composed answer standing on the category framework AND
    // enriched retrieval is genuinely better-covered than a bare single-source read, so it earns more than
    // the old flat "count the domains" cap — while a single uncovered source still lands low.
    const categoryCovered = composeTopic !== 'GENERAL';
    // DEPTH raises confidence: a richer recall (more DISTINCT stored facts) AND broader coverage of the
    // category's defined variables is genuinely better-covered than a single bare read. Both are rewarded,
    // capped so a lucky single source never masquerades as a deeply-covered answer.
    const distinctFacts = palace.entries.length;
    const variablesCovered = palace.variablesCovered?.length ?? 0;
    const palaceBoost = Math.min(0.3, distinctFacts * 0.05 + variablesCovered * 0.04);
    const groundedConfidence = Math.min(
      0.9,
      0.2 + reasoned.receipt.distinctDomains * 0.1 + palaceBoost + (categoryCovered ? 0.1 : 0),
    );
    return {
      framework: 'informational-grounded',
      confidence: groundedConfidence,
      confidenceDrivers: [
        `Answered from ${grounding.sources.length} source(s) read just now`,
        composeTopic === 'GENERAL'
          ? 'Composed from the sources read just now (no business category matched — the business-advice framework was NOT used)'
          : `Composed from the ${localFramework.topicLabel} category framework, filled with your specifics — not a stitched verbatim fragment`,
        palace.entries.length > 0
          ? `Enriched with ${palace.entries.length} distinct stored fact${palace.entries.length === 1 ? '' : 's'} recalled from the memory palace`
            + (typeof palace.candidatesConsidered === 'number' && palace.candidatesConsidered > palace.entries.length
              ? ` (ranked from ${palace.candidatesConsidered} candidate passages)` : '')
            + ((palace.variablesCovered?.length ?? 0) > 0
              ? `, covering ${palace.variablesCovered!.length} of the category's defined variables (${palace.variablesCovered!.join(', ')})` : '')
          : 'No stored memory-palace knowledge matched — answered from category + live sources alone',
        `${citations.length} live source(s) integrated as structured citations (title+extract+url), not quoted verbatim as the answer`,
        `${reasoned.receipt.distinctDomains} distinct site(s), not ${reasoned.receipt.pagesFetched} pages — pages on one site are one source`,
        reasoned.numericConflicts.length > 0
          ? `${reasoned.numericConflicts.length} pair(s) of sources give different FIGURES — that is the finding`
          : 'No two sources gave conflicting figures',
        reasoned.receipt.searchedForCounterEvidence
          ? 'Counter-evidence was searched for'
          : 'NOT searched for counter-evidence — absence of disagreement means nothing',
        composedAnswer.phrasedByModel
          ? 'Phrased by the local model (structure + retrieval supplied the substance; the model added no facts)'
          : 'Composed structurally (no model phrasing this turn)',
        `Found via ${grounding.searchProvider}`,
      ],
      verdict: 'CONDITIONS',
      providerDisplayName: 'Solomon Grounded Research',
      executiveSummary: answerBody,
      // What the operator can actually DO to settle it, rather than an empty list.
      nextSteps: [...reasoned.wouldSettleIt, ...localFramework.nextSteps],
      keyRisks: [
        ...reasoned.unknowns,
        ...localFramework.keyRisks,
        ...styleViolations.map((v) => `Style rule violated in my own wording (${v.kind}): "${v.matched}". ${v.instead}`),
        ...(grounding.injectionWarnings.length > 0
          ? [`A source page contained text trying to issue instructions. It was quoted as data, never acted on: ${grounding.injectionWarnings[0]}`]
          : []),
      ],
      changeMindFactors: reasoned.wouldChangeIt,
      reasoningTrace: [
        { step: 'Search', reasoning: `Searched via ${grounding.searchProvider}.`, confidence: 0.9 },
        { step: 'Retrieval', reasoning: `Read ${grounding.sources.length} page(s): ${sourceList.join(', ')}.`, confidence: 0.9 },
        { step: 'Passage Selection', reasoning: `Kept ${grounding.passages.length} passage(s) that matched the question; discarded ${grounding.unread.length} page(s) that did not.`, confidence: 0.85 },
        { step: 'Composition', reasoning: `Composed a ${localFramework.topicLabel} answer from the category framework${palace.entries.length > 0 ? `, enriched with ${palace.entries.length} memory-palace entr${palace.entries.length === 1 ? 'y' : 'ies'}` : ''}, with ${citations.length} live source(s) as structured citations${composedAnswer.phrasedByModel ? ', phrased by the local model' : ''}.`, confidence: 0.85 },
        { step: 'Method (hypothesis)', reasoning: reasoned.hypothesis, confidence: 0.8 },
        { step: 'Method (receipt)', reasoning: reasoned.standing, confidence: 0.5 },
      ],
      rawModel: `grounded:${grounding.searchProvider}`,
      intentType: 'INFORMATIONAL',
      topicLabel: `${localFramework.topicLabel} · grounded research`,
      // Carry the shallow-read signal through so the evidence layer can tier it below a deep read.
      belowStrictFloor: grounding.belowStrictFloor === true,
      sources: grounding.sources.map((source) => ({
        ...source,
        relevantPassage: grounding.passages.find((passage) => passage.url === source.url)?.text,
      })),
    };
  }

  // 3. NOT grounded. A judgement / suggestion ask still gets an answer: the reach-out happened (doctrine),
  // found nothing citable, and "a good name for a puppy" is Solomon's call to make — reasoned, labelled,
  // capped at 0.5. Fact lookups keep the honest fail-forward disclosure below.
  if (isOpinionOrSuggestion(request.query ?? '')) {
    recordLadderStep({ step: 'SCAFFOLD', durationMs: Date.now() - startedAt, modelInvoked: true });
    return composeReasonedAdviceResult(
      request,
      classification,
      { ...grounding, sources: [], passages: [] } as unknown as GroundedAnswer,
      0,
      options.reasoner ?? defaultGovernedReasoner,
      options.signal,
      grounding.reason,
    );
  }

  // Otherwise fall back to the reference table, but say so — the operator
  // must be able to tell a read answer from a canned one. (The UNANSWERED ladder step is recorded only
  // AFTER the reasoned-estimate branch below falls through, so a successful estimate — which records its own
  // SCAFFOLD step — does not also count as an UNANSWERED/model-free outcome for the same turn.)
  const fallback = buildInformationalResult(request, classification);
  const failureReason = String(grounding.reason || 'No usable source was acquired.').trim();

  // NOT GROUNDED. No live source was read. Honesty is preserved two ways: (1) the disclosure
  // below states plainly that nothing was grounded and how to get a grounded answer, and (2) the
  // confidence is capped and the drivers name the ungrounded state. But for a RECOGNISED business
  // topic (Profit Margin / Pricing / Cost Reduction / Revenue Growth) the operator is still owed the
  // real decision framework — the margin formula, the pricing/cost/growth levers — labelled as a
  // generic starting framework rather than a grounded finding. Suppressing that content entirely made
  // Solomon answer a straightforward "how do I raise margins" question with nothing but a status
  // update. For the unrecognised GENERAL branch we do NOT invent a topical framework — we keep the
  // pure fail-forward disclosure so an unrelated question is never answered with a business template.
  // The recovery advice depends on the REAL Online Mode state: web research is ON by default (C10), and
  // telling the operator to "turn on internet access" when it already is on sends them hunting for a
  // switch that is already flipped. With it on, the honest next step is a named source, a retry, or a connector.
  const internetOn = options.internetAccessEnabled ?? internetAccessOnSafely();
  const disclosurePrefix = internetOn
    ? `I couldn't ground that with a live source yet — ${failureReason} I won't fill the gap with a canned answer as if it were read. Web research is on, but the sources I tried didn't give me something I can cite. To get you a grounded, cited answer: name a source or paste a link and I'll read it; or rephrase and ask again; or if it's about your own data, tell me which connector holds it and I'll pull it.`
    : `I couldn't ground that with a live source yet — ${failureReason} I won't fill the gap with a canned answer as if it were read. To get you a grounded, cited answer: turn on internet access so I can reach out and cite sources; or name a source or paste a link and I'll read it; or if it's about your own data, tell me which connector holds it and I'll pull it.`;
  const recognisedTopic = fallback.topicLabel !== 'Business Concept' && fallback.intentType === 'INFORMATIONAL';
  // A miss AFTER a real search is said plainly on the answer line: what was searched, and what would settle it.
  const missed = grounding as { searchQueries?: string[]; candidates?: number };
  const researchMiss: ResearchMiss | undefined = missed.searchQueries?.[0]
    ? {
      searched: missed.searchQueries[0],
      sourcesRead: missed.candidates ?? 0,
      outcome: (missed.candidates ?? 0) > 0 ? 'off-topic' : 'nothing',
      next: missNextStep(request.query ?? ''),
    }
    : undefined;

  // UNGROUNDED REASONED ESTIMATE (TSS-native mirror of the Kingmaker search fallback, held to doctrine).
  // For a STABLE general-knowledge factual question whose search came back empty/off-topic, answer with the
  // model's best estimate — explicitly LABELLED ungrounded, capped low — instead of only the honest miss.
  // Volatile/current and own-data asks are excluded (they keep the honest disclosure). Fully fail-safe: any
  // reasoner error or thin reply falls through to the unchanged disclosure below.
  // Skip the estimate ladder when the turn was already cancelled (its research deadline aborted the signal) —
  // otherwise this branch would start a fresh reasoning run on a turn the caller has abandoned.
  if (!recognisedTopic && !options.signal?.aborted && shouldReasonUngroundedEstimate(request.query ?? '')) {
    try {
      const reasoner = options.reasoner ?? defaultGovernedReasoner;
      const reasonerCall = reasoner(
        factualEstimatePrompt(request.query ?? '', resolveAssistantIdentity().name),
        // LOCAL-ONLY: an ungrounded estimate is an arbitrary, unclassified operator query (it can carry a
        // name, a medical detail, anything). The narrow egress backstop won't catch all of that, so this
        // never leaves the machine — containsSensitiveData pins it to the local reasoner, no Kimi/Poe/NIM.
        { purpose: 'ungrounded-factual-estimate', containsSensitiveData: true, allowEscalation: false, minAcceptableChars: 12, timeoutMs: 8_000 },
      );
      // Cancellation DURING the call: if the turn's research deadline aborts the signal while the reasoner
      // runs, stop awaiting and fall through to the honest disclosure rather than speaking an estimate for an
      // abandoned turn. (The signal is also checked before the call in the branch condition above.)
      const estimate = options.signal
        ? await Promise.race([
            reasonerCall,
            new Promise<never>((_, reject) => {
              const s = options.signal!;
              if (s.aborted) reject(new Error('ESTIMATE_ABORTED'));
              else s.addEventListener('abort', () => reject(new Error('ESTIMATE_ABORTED')), { once: true });
            }),
          ])
        : await reasonerCall;
      const raw = estimate.ok && !options.signal?.aborted ? estimate.response.trim() : '';
      // The model answering with WHO IT IS is not an estimate: "Solomon founded Microsoft." (live, 2026-10-18). Its
      // current name and the names the engine has shipped under; dropped, so the honest miss below is said instead.
      const identity = resolveAssistantIdentity();
      const selfNamed = raw.length > 0 && namesTheAssistant(raw, request.query ?? '', [identity.name, DEFAULT_ASSISTANT_NAME, 'Kingmaker']);
      const text = selfNamed ? '' : raw;
      if (text.length >= 12) {
        recordLadderStep({ step: 'SCAFFOLD', durationMs: Date.now() - startedAt, modelInvoked: true });
        return {
          ...fallback,
          // Clear the GENERAL business-template metadata — an estimate for "who wrote Hamlet" must not carry
          // the "Business Concept" topic, revenue/margin/churn risks, or the canned provider provenance.
          topicLabel: 'General knowledge',
          keyRisks: [],
          changeMindFactors: [],
          rawModel: estimate.model || 'local-reasoner',
          executiveSummary: `${frameFactualEstimate(text)}\n\n${disclosurePrefix}`,
          providerDisplayName: 'Solomon Research (reasoned estimate — no live source)',
          framework: 'informational-reasoned-estimate',
          confidence: Math.min(fallback.confidence, 0.4),
          nextSteps: [
            'This is an estimate from general knowledge — name a source or paste a link and I\'ll ground + cite it',
            internetOn ? 'Or ask again — web research is on, the sources tried had nothing citable' : 'Or enable internet access so I can reach out and cite sources',
          ],
          confidenceDrivers: [
            'NOT GROUNDED — reasoned estimate from general knowledge, labelled as such, not a cited finding',
            grounding.reason,
          ],
          reasoningTrace: [
            { step: 'Grounding Attempt', reasoning: grounding.reason, confidence: 0.2 },
            { step: 'Reasoned estimate', reasoning: 'No live source — answered a stable factual question from general knowledge, explicitly labelled an ungrounded estimate.', confidence: 0.4 },
          ],
          ...(researchMiss ? { researchMiss } : {}),
        };
      }
    } catch { /* fall through to the honest disclosure below — never worse than today */ }
  }

  // The estimate path did not claim the turn — NOW this is a genuine UNANSWERED (model-free) outcome.
  recordLadderStep({ step: 'UNANSWERED', durationMs: Date.now() - startedAt, modelInvoked: false });

  if (recognisedTopic) {
    return {
      ...fallback,
      executiveSummary: `${disclosurePrefix}\n\nWhile that's pending, here is Solomon's generic ${fallback.topicLabel} decision framework (not grounded in a live source — a starting point, not a verified answer):\n\n${fallback.executiveSummary}`,
      providerDisplayName: 'Solomon Research (source acquisition failed — generic framework shown)',
      framework: fallback.framework,
      confidence: Math.min(fallback.confidence, 0.35),
      // nextSteps carries the substantive levers (mapped to keyPoints by the router). The recovery
      // guidance is already stated in the disclosure prefix above, so the levers lead here.
      nextSteps: fallback.nextSteps,
      confidenceDrivers: [
        'NOT GROUNDED — no live source was read for this',
        'Generic reference content shown as a starting framework, not a grounded finding',
        grounding.reason,
      ],
      reasoningTrace: [
        { step: 'Grounding Attempt', reasoning: grounding.reason, confidence: 0.2 },
        { step: 'Fail-forward', reasoning: 'No source acquired — disclosed the ungrounded state and surfaced the generic topic framework as an explicitly-labelled starting point.', confidence: 0.5 },
      ],
      ...(researchMiss ? { researchMiss } : {}),
    };
  }

  return {
    ...fallback,
    // Never answer an unrelated question with the GENERAL business template.
    // A failed internet venture is an explicit, recoverable runtime state—not
    // permission to fill the silence with canned prose.
    // FAIL FORWARD, don't recite status. A failed grounding used to dump a generic "local operating
    // framework" — the canned status-update the operator sees when Solomon "couldn't do it". Instead,
    // name the failure honestly and hand over concrete NEXT STEPS to actually get a grounded answer.
    executiveSummary: disclosurePrefix,
    providerDisplayName: 'Solomon Research (source acquisition failed)',
    framework: fallback.framework,
    confidence: Math.min(fallback.confidence, 0.35),
    nextSteps: [
      internetOn
        ? 'Rephrase or ask again — web research is on, but the sources tried had nothing citable'
        : 'Enable internet access (Settings) so Solomon can reach out and cite sources',
      'Or name a source / paste a link and Solomon will read it',
      'Or point Solomon at the connector that holds the data',
    ],
    confidenceDrivers: [
      'NOT GROUNDED — no live source was read for this',
      grounding.reason,
      'Next steps offered instead of a canned framework',
    ],
    reasoningTrace: [
      { step: 'Grounding Attempt', reasoning: grounding.reason, confidence: 0.2 },
      { step: 'Fail-forward', reasoning: 'No source acquired — surfaced concrete next steps rather than reciting a generic status framework.', confidence: 0.5 },
    ],
    ...(researchMiss ? { researchMiss } : {}),
  };
}

export function buildInformationalResult(
  request: DecisionRequest,
  classification: IntentClassification
): InformationalResult {
  // DETERMINISTIC FIRST — a local tool settles this exactly (the clock is a fixed variable).
  // Never let such a question fall through to a business topic template.
  const deterministic = resolveDeterministicAnswer(request.query);
  if (deterministic) {
    return {
      framework: `deterministic-${deterministic.kind}`,
      confidence: 1,
      confidenceDrivers: [`${deterministic.sourceLabel} reading`, "Deterministic local tool", "No model inference used"],
      verdict: "CONDITIONS",
      providerDisplayName: "Solomon Deterministic Tool",
      executiveSummary: deterministic.answer,
      nextSteps: [],
      keyRisks: [],
      changeMindFactors: [],
      reasoningTrace: [
        { step: "Deterministic Resolution", reasoning: `${deterministic.sourceLabel}: ${deterministic.reading}. ${deterministic.detail}.`, confidence: 1 },
      ],
      rawModel: `deterministic:${deterministic.sourceLabel.toLowerCase().replace(/\s+/g, "-")}`,
      intentType: "DETERMINISTIC",
      topicLabel: deterministic.sourceLabel,
    };
  }

  const topic = detectTopic(request.query);
  const content = TOPIC_CONTENT[topic] || TOPIC_CONTENT.GENERAL;
  const signals = Array.isArray(classification.signals) ? classification.signals : [];

  const reasoningTrace: ReasoningTrace[] = [
    {
      step: "Intent Classification",
      reasoning: `Query classified as INFORMATIONAL. Signals: ${signals.join(", ")}.`,
      confidence: classification.confidence,
    },
    {
      step: "Topic Detection",
      reasoning: `Primary topic identified: ${content.topicLabel}.`,
      confidence: 0.9,
    },
    {
      step: "Content Assembly",
      reasoning: `Generated definition, ${content.howToUse.length} practical levers, ${content.benchmarks.length} caveats, and ${content.relatedTerms.length} related terms.`,
      confidence: 0.92,
    },
  ];

  // GENERAL is the NO-MATCH branch — detectTopic() fell through every known topic. It used to
  // report 0.9 and call its own output "Deterministic reference content", which meant Solomon
  // sounded most certain exactly when it had recognised nothing. Confidence here now reflects
  // whether a topic was actually identified, and the drivers say plainly which case this is.
  // (The evaluation funnel additionally caps this by evidence — see confidenceSupportedByEvidence.)
  const recognised = topic !== "GENERAL";
  return {
    framework: `informational-${topic.toLowerCase().replace(/_/g, "-")}`,
    confidence: recognised ? 0.92 : 0.3,
    confidenceDrivers: recognised
      ? [
        `Topic: ${content.topicLabel}`,
        "Matched a known reference topic",
        "Placeholder guard preserved",
      ]
      : [
        "No known topic matched this query",
        "Generic reference content — not specific to what was asked",
        "Treat as a starting point, not an answer",
      ],
    verdict: "CONDITIONS",
    providerDisplayName: "Solomon Knowledge Base",
    executiveSummary: content.definition,
    nextSteps: content.howToUse,
    keyRisks: [
      ...content.benchmarks,
      "For a sharper, personalized plan, share: current revenue (monthly or annual), current margin %, major cost categories, headcount, churn rate, and cash runway.",
    ],
    changeMindFactors: [
      ...content.relatedTerms.map((t: string) => `Related: ${t}`),
      "Current revenue",
      "Current margin %",
      "Top cost categories",
      "Customer price sensitivity",
      "Headcount and labor cost",
      "Churn or repeat purchase rate",
    ],
    reasoningTrace,
    rawModel: "solomon-informational-v1",
    intentType: "INFORMATIONAL",
    topicLabel: content.topicLabel,
  };
}

export function resolveInformationalIntent(input: string): string {
  return detectTopic(input);
}

/** The operator's Online Mode state; unreadable state is treated as OFF (the conservative advice). */
function internetAccessOnSafely(): boolean {
  try { return isInternetAccessEnabled(); } catch { return false; }
}

/** The freshness window a news ask implies, in hours: "today" 36, "this week" 7 days, "this month" 31 days, else 72. */
export function newsWindowHours(query: string): number {
  const q = String(query || '').toLowerCase();
  if (/\b(?:this|past|last)\s+month\b|\bmonthly\b/.test(q)) return 31 * 24;
  if (/\b(?:this|past|last)\s+week\b|\bweekly\b|\bweek'?s\b/.test(q)) return 7 * 24;
  if (/\b(?:today|tonight|this\s+morning|this\s+afternoon|this\s+evening)\b/.test(q)) return 36;
  return 72;
}
function describeWindow(hours: number): string {
  return hours % 24 === 0 && hours >= 48 ? `${hours / 24} days` : `${hours} hours`;
}
/**
 * Pure: split news items into in-window, stale (dated before the window, or naming only a past year), and undated.
 * An item with no publish date is not today's news, whatever its headline says.
 */
export function partitionNewsByRecency<T extends { title?: string; publishedAt?: string; relevantPassage?: string }>(
  items: T[], query: string, now: Date = new Date(),
): { fresh: T[]; stale: T[]; undated: T[]; windowHours: number } {
  const windowHours = newsWindowHours(query);
  const cutoff = now.getTime() - windowHours * 3_600_000;
  const year = now.getUTCFullYear();
  const fresh: T[] = []; const stale: T[] = []; const undated: T[] = [];
  for (const item of items) {
    const at = item.publishedAt ? Date.parse(item.publishedAt) : NaN;
    if (Number.isFinite(at)) {
      // A future date beyond a day's clock skew is not trustworthy either.
      if (at < cutoff || at > now.getTime() + 86_400_000) stale.push(item); else fresh.push(item);
      continue;
    }
    const years = [...`${item.title ?? ''} ${item.relevantPassage ?? ''}`.matchAll(/\b(19[5-9]\d|20\d\d)\b/g)].map(m => Number(m[1]));
    if (years.length && Math.max(...years) < year) stale.push(item); else undated.push(item);
  }
  return { fresh, stale, undated, windowHours };
}
