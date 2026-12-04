// DOMAIN FRAMEWORKS — the questions an expert asks before answering.
//
// The founder's insight, and it is the sharpest one in this area: a business
// education is not worth much for its FACTS. It is worth something for knowing
// which question to ask first. A consultant who asks "what is your contribution
// margin per cover?" gets to a real answer faster than one who has memorised an
// encyclopaedia.
//
// That is a question SET, not a corpus. It is kilobytes rather than gigabytes,
// costs no inference, and is the highest value-per-byte knowledge available.
//
// ── WHY THIS IS WRITTEN RATHER THAN DOWNLOADED ───────────────────────────────
//
// It cannot be downloaded. Harvard's case library is copyrighted and sold, and
// most open business courseware — OpenStax business titles included — is
// CC BY-NC-SA, whose NonCommercial term disqualifies it for a commercial
// product. But frameworks themselves are not copyrightable: contribution margin,
// break-even and price elasticity are arithmetic and method. Only a particular
// textbook's WORDING is protected. So this expresses the methods directly, which
// is both legally clean and better tuned to the operator's actual businesses
// than any general curriculum would be.
//
// ── WHAT IT CHANGES ──────────────────────────────────────────────────────────
//
// The reasoning scaffold already tells the operator what would settle a
// question, but generically: "reported outcomes from operators who actually did
// it". With a domain matched, that becomes "your contribution margin per cover,
// and whether the cost increase is permanent or seasonal" — a question he can
// actually go and answer.
//
// Detection is regex over the question. No model, no embeddings, microseconds.

export interface KeyMetric {
  name: string;
  /** Stated as arithmetic so it can be computed, not just quoted. */
  formula: string;
  why: string;
}

export interface DomainFramework {
  domain: string;
  /** Cheap detection. Deliberately narrow — a wrong domain is worse than none. */
  matches: RegExp;
  /** What a practitioner establishes BEFORE offering an answer. Ordered. */
  diagnosticQuestions: string[];
  keyMetrics: KeyMetric[];
  /** Where operators most often go wrong. Stated as traps, not advice. */
  commonMistakes: string[];
  /** The levers that decide the question, each with its trade-off — method, never a fact about the
   *  operator's business. Spoken to the operator ("you"), short enough to hear. */
  levers?: string[];
  /** The operator's OWN numbers that would settle it — short noun phrases ("your cost per item"). */
  operatorInputs?: string[];
}

export const FRAMEWORKS: DomainFramework[] = [
  {
    domain: 'restaurant pricing',
    matches: /\b(?:restaurant|menu|cover|diner|kitchen|food cost|bar|cafe|caf[ée]|(?:food|taco)\s+(?:truck|cart|stand|trailer)s?|taquer\w*)\b.*\b(?:pric|margin|cost|profit|charg)\w*|\b(?:pric|margin)\w*\b.*\b(?:restaurant|menu|cover|kitchen|(?:food|taco)\s+(?:truck|cart|stand|trailer)s?|taquer\w*)\b/i,
    diagnosticQuestions: [
      'What is your food cost as a percentage of sales, per item and overall?',
      'What is your contribution margin per cover, not per dish?',
      'Which items are high-margin AND high-volume? Those carry the menu.',
      'Is the cost increase you are reacting to permanent, seasonal, or a one-off?',
      'What are your three nearest competitors actually charging for a comparable item?',
      'What is your capacity utilisation at peak? A full room and an empty room need opposite moves.',
    ],
    keyMetrics: [
      { name: 'Food cost %', formula: 'cost of ingredients / menu price', why: 'The single number most operators track; 28-35% is the usual working range, but yours is the one that matters.' },
      { name: 'Contribution margin', formula: 'menu price - variable cost per item', why: 'What each sale actually contributes to fixed costs. Percentage margin can rise while contribution falls.' },
      { name: 'Break-even covers', formula: 'fixed costs per period / average contribution margin per cover', why: 'How many people must walk in before you earn anything.' },
    ],
    commonMistakes: [
      'Raising every price by the same percentage instead of repricing item by item on margin.',
      'Pricing from food cost alone and ignoring labour, which often moved more than ingredients.',
      'Reacting to a competitor\'s price without knowing whether their cost base resembles yours.',
    ],
    levers: [
      'Food cost: if ingredients run above the usual 28-35% of your menu price, a raise repairs margin; if they are already inside it, look at volume or labour before price.',
      'Competitor prices: sitting just under comparable spots nearby protects volume; pricing above them needs a reason customers can see (portion, quality, speed).',
      'Test before you commit: raise one or two best-sellers by a small step (say $0.25) and watch unit volume for about two weeks before repricing the rest.',
      'Demand trade-off: a raise pays only if you lose less volume than it covers — you can afford to lose 1 − (old contribution ÷ new contribution) of your sales.',
    ],
    operatorInputs: [
      'your current prices on your top sellers',
      'your cost per item (ingredients plus packaging)',
      'your typical daily volume',
      'what the nearest comparable spots charge',
    ],
  },
  {
    domain: 'ecommerce and dropshipping margin',
    matches: /\b(?:dropship\w*|ecommerce|e-commerce|online store|storefront|shopify|fulfil?lment)\b|\b(?:margin|profit)\b.*\b(?:product|sku|shipping|supplier)\b/i,
    diagnosticQuestions: [
      'What is your LANDED cost — product plus shipping plus duty plus payment fees — not just the supplier price?',
      'What does a customer cost you to acquire, and how does that compare to contribution per order?',
      'What is your return and dispute rate? On thin margins those decide profitability, not price.',
      'Do you have repeat purchase, or is every sale a new acquisition cost?',
      'How exposed are you if the supplier raises prices or goes dark?',
    ],
    keyMetrics: [
      { name: 'Landed cost', formula: 'unit + shipping + duty + payment processing', why: 'Margin computed on supplier price alone is fiction. Fees and shipping routinely double it.' },
      { name: 'Contribution per order', formula: 'price - landed cost - acquisition cost', why: 'The only figure that says whether one more sale helps or hurts.' },
      { name: 'Payback period', formula: 'acquisition cost / contribution per order', why: 'Above one order, you are lending money to customers.' },
    ],
    commonMistakes: [
      'Quoting gross margin on product cost while ads, fees and returns consume all of it.',
      'Treating a supplier\'s listed price as the cost, ignoring shipping and payment processing.',
      'Scaling ad spend on a product whose contribution per order has never been calculated.',
    ],
    levers: [
      'Landed cost: margin on the supplier price alone is fiction — shipping, duty and payment fees decide it.',
      'Acquisition cost vs contribution per order: if a customer costs more to win than one order contributes, volume makes it worse.',
      'Returns and disputes: on thin margins they decide profitability more than price does.',
    ],
    operatorInputs: [
      'your landed cost per unit',
      'your selling price',
      'what a customer costs you to acquire',
      'your return and dispute rate',
    ],
  },
  {
    domain: 'pricing change',
    matches: /\b(?:raise|increase|lower|cut|drop|change|adjust)\s+(?:\w+\s+){0,3}?pric|price\s+(?:increase|rise|change|cut)/i,
    diagnosticQuestions: [
      'What problem is the price change solving — a cost increase, a margin target, or positioning?',
      'What is your current contribution margin, so the size of the change can be derived rather than guessed?',
      'How price-sensitive are your customers, and have you ever actually tested it?',
      'Can you change price on part of the range first and measure, rather than all at once?',
      'What would you do if volume dropped 10%? If you cannot absorb it, the increase needs to be smaller or staged.',
    ],
    keyMetrics: [
      { name: 'Break-even volume change', formula: 'old contribution / new contribution - 1', why: 'How much volume you can afford to lose before an increase costs you money. Usually far more than operators fear.' },
      { name: 'Required price change', formula: '(target margin - current margin) / (1 - target margin)', why: 'Derives the increase from the goal instead of picking a round number.' },
    ],
    commonMistakes: [
      'Choosing a round number instead of deriving it from the margin gap.',
      'Changing price and menu design and portion size at once, so the result cannot be attributed.',
      'Assuming customers notice every increase equally — a few reference items carry most of the perception.',
    ],
    levers: [
      'Why you are changing it: a cost increase, a margin target and positioning each size the change differently.',
      'Stage it: change price on part of the range first and measure, rather than everything at once.',
      'Break-even volume: you can afford to lose 1 − (old contribution ÷ new contribution) of your volume before a raise costs you money.',
    ],
    operatorInputs: [
      'your current prices',
      'your unit cost',
      'your current volume',
      'what changed (costs up, a margin target, or positioning)',
    ],
  },
  {
    domain: 'supplier and procurement',
    matches: /\b(?:supplier|vendor|wholesal\w+|procure\w*|sourcing|negotiat\w+|purchase order|moq)\b/i,
    diagnosticQuestions: [
      'What is your annual spend with this supplier? That is your actual leverage.',
      'What is your genuine alternative if this negotiation fails? Without one you are asking, not negotiating.',
      'Are you buying on price, on payment terms, on lead time, or on reliability? They trade against each other.',
      'What does switching actually cost — requalification, retraining, downtime?',
      'Is the price you are quoted their list price or their floor?',
    ],
    keyMetrics: [
      { name: 'Total cost of ownership', formula: 'unit price + freight + holding + defect/return cost + switching cost', why: 'A lower unit price with worse reliability frequently costs more.' },
      { name: 'Spend concentration', formula: 'spend with this supplier / total category spend', why: 'Both your leverage and your exposure, in one number.' },
    ],
    commonMistakes: [
      'Negotiating unit price while ignoring payment terms, which are often easier to move and worth more.',
      'Opening without a real alternative, which is a request rather than a negotiation.',
      'Concentrating spend for a discount and creating a single point of failure.',
    ],
    levers: [
      'Your real alternative: without one you are asking, not negotiating.',
      'Payment terms and lead time trade against unit price, and are often easier to move.',
      'Switching cost: a cheaper supplier that fails you costs more than the discount.',
    ],
    operatorInputs: [
      'your annual spend with this supplier',
      'your best alternative quote',
      'what switching would cost you',
    ],
  },
];

export interface DomainMatch {
  framework: DomainFramework;
  domain: string;
}

/**
 * Identify the domain of a question. Returns null rather than guessing — a
 * confidently wrong framework asks confidently wrong questions, which is worse
 * than asking generic ones.
 */
export function matchDomain(question: string): DomainMatch | null {
  const text = String(question ?? '');
  for (const framework of FRAMEWORKS) {
    if (framework.matches.test(text)) return { framework, domain: framework.domain };
  }
  return null;
}

/**
 * The diagnostic questions for a matched domain, as the things that would
 * actually settle the question. These replace the generic tests, because "your
 * contribution margin per cover" is answerable and "reported outcomes from
 * operators" is not.
 */
export function domainSettlementTests(question: string): string[] {
  const matched = matchDomain(question);
  if (!matched) return [];
  const { framework } = matched;
  return [
    ...framework.diagnosticQuestions,
    ...framework.keyMetrics.map((m) => `${m.name} = ${m.formula} — ${m.why}`),
  ];
}

/** Traps worth naming alongside an answer in this domain. */
export function domainPitfalls(question: string): string[] {
  return matchDomain(question)?.framework.commonMistakes ?? [];
}

/** Every framework that matches — a taco truck raising prices is BOTH restaurant pricing and a pricing change. */
export function matchDomains(question: string): DomainMatch[] {
  const text = String(question ?? '');
  return FRAMEWORKS.filter((f) => f.matches.test(text)).map((framework) => ({ framework, domain: framework.domain }));
}

export interface OperatorDecisionFrame {
  domains: string[];
  /** The levers that decide it, with trade-offs — most specific domain first, max 4. */
  levers: string[];
  /** The operator's own numbers that would settle it — from the most specific domain, max 4. */
  needs: string[];
}

// Levers that say the same thing across domains ("Demand trade-off" and "Break-even volume" are one
// idea), so a question matching both frameworks hears it once.
const SAME_LEVER: string[][] = [['demand trade-off', 'break-even volume'], ['test before you commit', 'stage it']];
const leverKey = (lever: string): string => {
  const lead = lever.split(':')[0]!.trim().toLowerCase();
  return SAME_LEVER.find((group) => group.includes(lead))?.[0] ?? lead;
};

/**
 * The deterministic frame for an operator's own business decision: what decides it and which of THEIR
 * numbers would settle it. Method only — it states nothing about the operator's business, so it can
 * never invent a fact. Null when no domain matches (a wrong frame is worse than none).
 */
export function operatorDecisionFrame(question: string): OperatorDecisionFrame | null {
  const matches = matchDomains(question);
  if (!matches.length) return null;
  const levers: string[] = [];
  const seen = new Set<string>();
  for (const { framework } of matches) {
    for (const lever of framework.levers ?? []) {
      const key = leverKey(lever);
      if (seen.has(key)) continue;
      seen.add(key);
      levers.push(lever);
    }
  }
  const needs = matches.find((m) => m.framework.operatorInputs?.length)?.framework.operatorInputs ?? [];
  return { domains: matches.map((m) => m.domain), levers: levers.slice(0, 4), needs: needs.slice(0, 4) };
}
