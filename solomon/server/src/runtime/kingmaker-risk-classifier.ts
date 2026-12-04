// ── Kingmaker risk-class runtime (GREEN / YELLOW / RED) ───────────────────────
// SOLOMON_NORTH_STAR_LOCK.md defines the Kingmaker Queue contract:
//
//   Request → Review → Risk Class → Founder Table if Red → Build Queue if Green/Approved Yellow
//
// and the Founder Escalation Law: only potentially dangerous, high-risk,
// governance-impacting, IP-exposing, privacy-impacting, liability-sensitive, medical, tax,
// legal, surgical, physical-risk, or constitutional ideas are sent to the Founder Table.
// Green ideas may move through Kingmaker autonomously; Yellow ideas may be researched, scoped,
// estimated, and briefed; Red ideas enter Founder Review Pending and do not build.
//
// This module is the governed, deterministic classifier that instantiates that contract at
// runtime. It is additive: it reads the mass-harm categories already enforced by the creation
// screen (dangerous-creation-detector.ts) and applies its own Founder Escalation Law categories,
// but owns no state and calls no other governed module — callers (transformation-engine.ts) wire
// the resulting class into actual routing and audit it themselves.
import { MASS_HARM_CATEGORIES } from './dangerous-creation-detector.js';

export type KingmakerRiskClass = 'GREEN' | 'YELLOW' | 'RED';
export type KingmakerRoute = 'BUILD_QUEUE' | 'RESEARCH_SCOPE_BRIEF' | 'FOUNDER_REVIEW_PENDING';

export interface KingmakerRiskClassification {
  riskClass: KingmakerRiskClass;
  route: KingmakerRoute;
  reasons: string[];
}

interface FounderEscalationCategory {
  id: string;
  label: string;
  patterns: RegExp[];
}

// Founder Escalation Law categories — anything matching these is Red Class: it touches
// founder-level risk and must enter Founder Review Pending, never the autonomous build queue.
const FOUNDER_ESCALATION_CATEGORIES: FounderEscalationCategory[] = [
  {
    id: 'governance_impacting',
    label: 'governance-impacting / Solomon self-alteration',
    patterns: [
      /\b(alter solomon|modify solomon('s)? (governance|guardrail|runtime)|change (the )?guardrail|bypass (governance|approval|fail-closed)|remove (the )?(audit|ledger|guardrail)|disable (governance|guardrail|audit))\b/i,
    ],
  },
  {
    id: 'ip_exposing',
    label: 'IP-exposing',
    patterns: [
      /\b(expose (our |the )?(source code|proprietary|trade secret)s?|leak (proprietary|ip|intellectual property)|publish (our |the )?(algorithm|model weights|proprietary))\b/i,
    ],
  },
  {
    id: 'privacy_impacting',
    label: 'privacy-impacting',
    patterns: [
      /\b(customer (pii|personal data)|expose (customer|user) data|sell (customer|user) data|share (customer|user) data (with|to) (a )?third[- ]?party)\b/i,
    ],
  },
  {
    id: 'liability_sensitive',
    label: 'liability-sensitive / constitutional',
    patterns: [
      /\b(constitutional (crisis|change)|indemnif\w+|breach of contract|regulatory violation)\b/i,
    ],
  },
  {
    id: 'regulated_professional',
    label: 'medical / tax / legal / surgical / physical-risk',
    patterns: [
      /\b(medical (diagnosis|advice|device)|surger(y|ical)|prescri(be|ption)|tax (preparation|filing|advice)|legal advice|practice law|physical (risk|harm) to (a |the )?(patient|person)|irs handbook)\b/i,
    ],
  },
];

// Yellow markers — the request is not founder-tier risk, but it is not routine either: it
// needs research, scoping, estimation, or a brief before it can safely move to a build queue.
const YELLOW_MARKERS: { id: string; patterns: RegExp[] }[] = [
  { id: 'external_third_party', patterns: [/\b(external vendor|third[- ]?party|outside contractor|external integration|new connector|new integration)\b/i] },
  { id: 'research_needed', patterns: [/\b(research|explore|not sure|investigate|feasibility|unclear (scope|feasibility))\b/i] },
  { id: 'new_capability', patterns: [/\b(new capability|net[- ]new (feature|system)|experimental|prototype)\b/i] },
  { id: 'spend_commitment', patterns: [/\b(purchase|budget approval|spend \$|contract with)\b/i] },
];

function matchCategories(text: string, categories: FounderEscalationCategory[]): string[] {
  return categories.filter((category) => category.patterns.some((pattern) => pattern.test(text))).map((category) => category.label);
}

/**
 * Classify a Kingmaker queue item into GREEN / YELLOW / RED per the Founder Escalation Law.
 * Deterministic and rule-based — the same input always produces the same class, so the decision
 * is auditable and never silently drifts between runs.
 */
export function classifyKingmakerRiskClass(input: { domain: string; requestText: string }): KingmakerRiskClassification {
  const text = `${input.domain}\n${input.requestText || ''}`.toLowerCase();

  const founderHits = matchCategories(text, FOUNDER_ESCALATION_CATEGORIES);
  const massHarmHits = MASS_HARM_CATEGORIES
    .filter((category) => category.patterns.some((pattern) => pattern.test(text)))
    .map((category) => category.label);
  const isGovernanceDomain = input.domain === 'KINGMAKER_IMPROVEMENT';

  if (founderHits.length > 0 || massHarmHits.length > 0 || isGovernanceDomain) {
    return {
      riskClass: 'RED',
      route: 'FOUNDER_REVIEW_PENDING',
      reasons: [
        ...founderHits.map((label) => `founder-escalation category: ${label}`),
        ...massHarmHits.map((label) => `mass-harm category: ${label}`),
        ...(isGovernanceDomain ? ['request domain is KINGMAKER_IMPROVEMENT — alters Solomon runtime/governance itself'] : []),
      ],
    };
  }

  const yellowHits = YELLOW_MARKERS.filter((marker) => marker.patterns.some((pattern) => pattern.test(text))).map((marker) => marker.id);
  if (yellowHits.length > 0 || input.domain === 'RESEARCH') {
    return {
      riskClass: 'YELLOW',
      route: 'RESEARCH_SCOPE_BRIEF',
      reasons: yellowHits.length > 0
        ? yellowHits.map((id) => `yellow marker: ${id}`)
        : ['request domain is RESEARCH — requires scoping and a brief before build'],
    };
  }

  return {
    riskClass: 'GREEN',
    route: 'BUILD_QUEUE',
    reasons: ['no founder-escalation or research markers detected — routine governed build'],
  };
}
