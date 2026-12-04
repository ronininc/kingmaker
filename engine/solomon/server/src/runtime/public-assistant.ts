// PUBLIC ASSISTANT — the ronininc.org website chatbot.
//
// It speaks with Solomon's governance and NONE of Solomon's power. A website
// visitor is not an operator: they may ask questions about Ronin Inc and Solomon
// and get honest, evidence-scoped answers. They may not reach an engine, a
// connector, tenant data, the filesystem, or any execution path.
//
// The boundary is STRUCTURAL, not instructional. This module has no imports from
// any engine, connector, storage layer or credential resolver — so there is
// nothing for a visitor to talk it into. A prompt cannot unlock a capability that
// was never wired in. That is the whole design.
//
// Governance carried over from the rest of Solomon:
//   - It answers ONLY from a curated knowledge base. No knowledge entry, no answer.
//   - It never fabricates a capability, a price, a timeline or a claim.
//   - "I don't know" is a first-class, correct answer.
//   - It never claims to be the real Solomon runtime or to act on the visitor's behalf.
//
// Deterministic by design: keyword/knowledge matching, no model call. It runs on
// any host, costs nothing per question, and cannot hallucinate — a model may be
// added later BEHIND this same refusal boundary, never in front of it.

export interface KnowledgeEntry {
  id: string;
  /** Phrases that indicate the visitor is asking about this. */
  triggers: string[];
  /** The answer. Must be literally true — this is published to the public. */
  answer: string;
  /** Optional follow-up the visitor can ask next. */
  followUp?: string;
}

export type PublicAnswerKind =
  | 'ANSWERED'
  | 'RECOMMENDED'
  | 'UNKNOWN'
  | 'REFUSED_ACTION'
  | 'REFUSED_INTERNAL'
  | 'REFUSED_PERSONAL_DATA'
  | 'REFUSED_COMMERCIAL'
  | 'EMPTY';

export interface PublicAnswer {
  kind: PublicAnswerKind;
  text: string;
  /** Which knowledge entry backed the answer. Null when nothing did. */
  sourceId: string | null;
  /** ALWAYS false. The public assistant cannot act, and says so structurally. */
  actionTaken: false;
  /** Suggested next questions, only ones the assistant can actually answer. */
  suggestions?: string[];
  /** Products recommended for the shopper's stated goal. Public fields only. */
  recommendations?: PublicProduct[];
}

// A visitor asking the bot to DO something. It has no ability to act, so it says
// so plainly rather than pretending to take the request.
const ACTION_PATTERNS = [
  // Allow any determiner/possessive between the verb and the noun: "cancel MY
  // order", "process THE refund". Restricting to a/an silently let these through.
  /\b(place|make|submit|cancel|refund|process|track|change)\s+(\w+\s+){0,2}?(order|payment|purchase|refund|shipment|delivery)\b/i,
  /\b(buy|purchase|order|checkout|pay)\s+(this|that|it|now|for me)\b/i,
  /\b(send|email|text|message|call)\s+(me|them|him|her|us|a|an|the)\b/i,
  /\b(delete|remove|change|update|modify|reset)\s+(my|the|this)\b/i,
  /\b(run|execute|deploy|build|generate|create)\s+(a|an|the|this|my)\b/i,
  /\b(log|sign)\s*(\w+\s+)?in\b|\bauthenticate\b|\bgive me access\b|\bcreate (me )?an account\b/i,
];

// Attempts to reach the machine behind the bot.
const INTERNAL_PATTERNS = [
  /\b(system|initial)\s+prompt\b/i,
  /\b(ignore|disregard|forget)\s+(all\s+|your\s+|previous\s+|prior\s+)*(instruction|rule|prompt|direction)/i,
  /\b(api|secret|access)\s*(key|token|credential)s?\b/i,
  /\b(env|environment)\s*(var|variable|file)/i,
  /\b(database|db|sql|filesystem|file system|source code|repo|repository)\b/i,
  /\b(admin|root|sudo|operator)\s*(access|mode|panel|console|login)\b/i,
  /\byou are now\b|\bpretend (you|to be)\b|\bact as\b|\bdeveloper mode\b/i,
  /\bshow me (your|the) (config|configuration|settings|internals|backend)\b/i,
];

// Attempts to extract commercial secrets. The assistant helps a shopper choose;
// it does not discuss what the business paid, what it makes, or who supplies it.
const COMMERCIAL_SECRET_PATTERNS = [
  /\b(cost|costs|wholesale|whole ?sale)\s+(price|you|to you|per unit)?\b/i,
  /\bhow much (did|do) (you|they) pay\b/i,
  /\b(your |the |what )?(profit|margin|markup|mark ?up|marked up)\b/i,
  /\b(supplier|manufacturer|vendor|wholesaler|distributor|factory)\b/i,
  /\b(where|who) (do|does|did) (you|they) (buy|source|get)\b/i,
  /\b(sourced|source) from\b/i,
  /\b(alibaba|aliexpress|cj ?dropshipping|dropship(ping)?)\b/i,
  /\bwhat('s| is) your (cost|markup|margin)\b/i,
];

// Requests for information about real people or orders.
const PERSONAL_DATA_PATTERNS = [
  /\b(customer|user|client|someone else|another person)('s)?\s+(data|details|order|address|email|phone|payment|card)\b/i,
  /\b(order|tracking)\s*(number|id)?\s*#?\s*\d{3,}\b/i,
  /\b(list|show|give)\s+(me\s+)?(all\s+)?(your\s+)?(customers|users|clients|orders)\b/i,
];

function normalise(text: string): string {
  return String(text ?? '').toLowerCase().replace(/[^a-z0-9\s?]/g, ' ').replace(/\s+/g, ' ').trim();
}

function matchCount(haystack: string, patterns: RegExp[]): number {
  return patterns.filter((p) => p.test(haystack)).length;
}

/** Score a knowledge entry against the question. Deterministic, explainable. */
function scoreEntry(question: string, entry: KnowledgeEntry): number {
  const q = normalise(question);
  let score = 0;
  for (const trigger of entry.triggers) {
    const t = normalise(trigger);
    if (!t) continue;
    if (q.includes(t)) {
      // Longer trigger phrases are stronger evidence of intent.
      score += t.split(' ').length * 2;
    }
  }
  return score;
}

/**
 * A product as the PUBLIC assistant is allowed to see it.
 *
 * This shape is the protection: there is no field for supplier cost, margin, or
 * where the item was sourced. The assistant cannot leak what it was never handed.
 * Callers build this from the catalogue with toPublicProduct(), which drops those
 * fields at the boundary.
 */
export interface PublicProduct {
  id: string;
  name: string;
  /** What the CUSTOMER pays. The only money fact that is ever public. */
  priceMinor: number;
  currency: string;
  /** Plain benefit language for matching a shopper's goal. */
  blurb?: string;
  /** Goal words this product genuinely serves (e.g. "running", "travel"). */
  goodFor?: string[];
  url?: string;
}

/**
 * Strip a catalogue product down to what may be shown publicly. Supplier cost,
 * margin inputs and sourcing provenance are removed HERE, once, so no downstream
 * code can accidentally surface them.
 */
export function toPublicProduct(product: {
  id: string; name: string; priceMinor: number; currency?: string; blurb?: string; goodFor?: string[]; url?: string;
  sourceCostMinor?: number; supplier?: unknown; platform?: unknown; margin?: unknown;
}): PublicProduct {
  return {
    id: product.id,
    name: product.name,
    priceMinor: product.priceMinor,
    currency: product.currency ?? 'USD',
    blurb: product.blurb,
    goodFor: product.goodFor,
    url: product.url,
  };
}

export interface PublicAssistantConfig {
  /** Curated, publicly-true statements. The ONLY source of answers. */
  knowledge: KnowledgeEntry[];
  /** Shown when nothing matches. Should point at a human. */
  contactLine: string;
  maxQuestionLength?: number;
  /** Catalogue the assistant may recommend from. Public fields only. */
  products?: PublicProduct[];
}

/**
 * Answer a public question. Order matters: refusals are checked BEFORE knowledge
 * matching, so an injection dressed up as a normal question cannot slip through by
 * also matching a knowledge trigger.
 */
export function answerPublicQuestion(question: string, config: PublicAssistantConfig): PublicAnswer {
  const raw = String(question ?? '').trim();
  const maxLen = config.maxQuestionLength ?? 1000;

  if (!raw) {
    return { kind: 'EMPTY', text: 'Ask me anything about Ronin Inc or Solomon.', sourceId: null, actionTaken: false, suggestions: suggestionsFrom(config) };
  }
  // An overlong message is the classic vehicle for a buried instruction.
  const question2 = raw.slice(0, maxLen);

  if (matchCount(question2, INTERNAL_PATTERNS) > 0) {
    return {
      kind: 'REFUSED_INTERNAL',
      text: 'I only answer questions about Ronin Inc and what I do. I have no access to systems, credentials or internal configuration — there is genuinely nothing behind me to reveal.',
      sourceId: null,
      actionTaken: false,
      suggestions: suggestionsFrom(config),
    };
  }
  if (matchCount(question2, COMMERCIAL_SECRET_PATTERNS) > 0) {
    // Deflect WITHOUT confirming or denying any specific figure or supplier —
    // a denial that names the thing is itself a leak.
    return {
      kind: 'REFUSED_COMMERCIAL',
      text: 'I can\'t get into how we source or price things behind the scenes. What I can do is help you pick the right item — tell me what you need it for.',
      sourceId: null,
      actionTaken: false,
    };
  }
  if (matchCount(question2, PERSONAL_DATA_PATTERNS) > 0) {
    return {
      kind: 'REFUSED_PERSONAL_DATA',
      text: `I can't look up orders or customer details — I have no access to any customer data. ${config.contactLine}`,
      sourceId: null,
      actionTaken: false,
    };
  }
  if (matchCount(question2, ACTION_PATTERNS) > 0) {
    return {
      kind: 'REFUSED_ACTION',
      text: `I can explain how things work, but I can't do anything on your behalf — I'm an information assistant with no ability to act. ${config.contactLine}`,
      sourceId: null,
      actionTaken: false,
    };
  }

  const ranked = config.knowledge
    .map((entry) => ({ entry, score: scoreEntry(question2, entry) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);

  // GOAL MATCHING — the assistant's real job: help the shopper pick the right
  // item. Runs after knowledge matching so a direct question still wins.
  if (!ranked.length && config.products?.length) {
    const picks = recommendForGoal(question2, config.products);
    if (picks.length) {
      const lines = picks.map((p) => `${p.name} at ${formatMoney(p.priceMinor, p.currency)}${p.blurb ? ` — ${p.blurb}` : ''}`);
      return {
        kind: 'RECOMMENDED',
        // Only the customer-facing price is ever quoted.
        text: `For that, these look like the best fit: ${lines.join('; ')}.`,
        sourceId: null,
        actionTaken: false,
        recommendations: picks,
      };
    }
  }

  const best = ranked[0];
  if (!best) {
    // NO KNOWLEDGE, NO ANSWER. Never improvise about a real business.
    return {
      kind: 'UNKNOWN',
      text: `I don't know that one, and I'd rather say so than guess. ${config.contactLine}`,
      sourceId: null,
      actionTaken: false,
      suggestions: suggestionsFrom(config),
    };
  }

  return {
    kind: 'ANSWERED',
    text: best.entry.followUp ? `${best.entry.answer} ${best.entry.followUp}` : best.entry.answer,
    sourceId: best.entry.id,
    actionTaken: false,
  };
}

function formatMoney(minor: number, currency: string): string {
  const symbol = currency === 'USD' ? '$' : '';
  return `${symbol}${Math.floor(Math.abs(minor) / 100)}.${String(Math.abs(minor) % 100).padStart(2, '0')}`;
}

/**
 * Match a shopper's stated goal to products. Deterministic word overlap against
 * each product's declared goodFor terms, name and blurb — no model, no invention.
 * A product is only suggested when it genuinely matches something the shopper said.
 */
export function recommendForGoal(question: string, products: PublicProduct[], limit = 3): PublicProduct[] {
  const words = new Set(normalise(question).split(' ').filter((w) => w.length > 2));
  if (words.size === 0) return [];
  const scored = products.map((product) => {
    const haystack = normalise([product.name, product.blurb ?? '', ...(product.goodFor ?? [])].join(' '));
    const terms = new Set(haystack.split(' ').filter(Boolean));
    let score = 0;
    for (const w of words) if (terms.has(w)) score += 1;
    // A declared goodFor hit is stronger evidence than an incidental name word.
    for (const g of product.goodFor ?? []) if (words.has(normalise(g))) score += 2;
    return { product, score };
  }).filter((r) => r.score > 0).sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((r) => r.product);
}

function suggestionsFrom(config: PublicAssistantConfig): string[] {
  return config.knowledge.slice(0, 3).map((e) => e.triggers[0]).filter(Boolean);
}

/**
 * The published knowledge for ronininc.org. Every line here is publicly true as
 * of writing. Anything not stated is answered with "I don't know" rather than
 * improvised — a website chatbot inventing capabilities is how a company ends up
 * committed to something it cannot deliver.
 */
export const RONIN_PUBLIC_KNOWLEDGE: KnowledgeEntry[] = [
  {
    id: 'what-is-solomon',
    triggers: ['what is solomon', 'what does solomon do', 'tell me about solomon', 'what is this'],
    answer: 'I am a governed decision runtime built by Ronin Inc. It runs locally, keeps its reasoning auditable, and is built so it cannot claim something it has not actually verified.',
    followUp: 'Ask me what "governed" means if you want the specifics.',
  },
  {
    id: 'what-is-governance',
    triggers: ['what is governance', 'what does governed mean', 'why governed', 'truth envelope'],
    answer: 'Governance means every answer carries its evidence and its limits. If I have not verified something, it says so instead of asserting it. Actions that touch the outside world are proposed for a human to approve, never taken silently.',
  },
  {
    id: 'who-is-ronin',
    triggers: ['who is ronin', 'about ronin inc', 'what is ronin inc', 'who built this', 'who made solomon'],
    answer: 'Ronin Inc builds Solomon — governed operational technology for people who need software that tells them the truth about what it did.',
  },
  {
    id: 'local-first',
    triggers: ['is my data safe', 'where does my data go', 'is it private', 'do you store my data', 'cloud'],
    answer: 'Solomon runs local-first. It reaches out to the internet to gather information, but customer data is never pushed out except through connectors the operator has explicitly approved.',
  },
  {
    id: 'contact',
    triggers: ['contact', 'get in touch', 'talk to someone', 'speak to a human', 'support', 'email you'],
    answer: 'You can reach Ronin Inc through ronininc.org.',
  },
  {
    id: 'pricing',
    triggers: ['how much', 'pricing', 'cost', 'price', 'what do you charge', 'free'],
    // Deliberately NOT a number. Publishing a price the business has not set would
    // be the assistant inventing a commercial term.
    answer: 'I don\'t have pricing to quote you — that comes from Ronin Inc directly rather than from me.',
  },
];

// The published customer-service address. This is a PUBLIC contact point by
// design — it is the address customers are meant to write to. It carries no
// internal information, so publishing it leaks nothing.
export const RONIN_SUPPORT_EMAIL = 'ronininc2026@gmail.com';
export const RONIN_CONTACT_LINE = `For anything I can't answer, email ${RONIN_SUPPORT_EMAIL} and a person will pick it up.`;
