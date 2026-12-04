/**
 * Strategy Engine — produces structured strategic recommendations.
 * Called when intent = STRATEGY. Never outputs APPROVED.
 * Fully deterministic — same input → same output.
 */

import type { DecisionRequest, ReasoningTrace } from '../../../contracts/types.js';
import type { IntentClassification } from './intent-classifier.js';
import { parseStructuredOptions } from './option-parser.js';

export interface StrategyResult {
  framework:           string;
  confidence:          number;
  confidenceDrivers:   string[];
  verdict:             'CONDITIONS';     // Strategy output is always CONDITIONS — never APPROVED
  providerDisplayName: string;
  executiveSummary:    string;
  nextSteps:           string[];
  keyRisks:            string[];
  changeMindFactors:   string[];
  reasoningTrace:      ReasoningTrace[];
  rawModel:            string;
  intentType:          'STRATEGY';
  recommendedDirection: string;          // Human-readable direction statement
}

// ── Goal signal detection ────────────────────────────────────────────────────
type GoalType =
  | 'REVENUE_GROWTH'
  | 'USER_GROWTH'
  | 'RETENTION'
  | 'COST_REDUCTION'
  | 'PRODUCT_EXPANSION'
  | 'TEAM_SCALING'
  | 'MARKET_ENTRY'
  | 'CONVERSION'
  | 'GENERAL';

function detectGoal(q: string): GoalType {
  const lower = q.toLowerCase();
  if (/\b(?:revenue|arr|mrr|sales?|income|profit)\b/.test(lower)) return 'REVENUE_GROWTH';
  if (/\b(?:users?|customers?|signups?|acquisition|growth)\b/.test(lower))   return 'USER_GROWTH';
  if (/\b(?:retention|churn|keep|retain|loyalty)\b/.test(lower))             return 'RETENTION';
  if (/\b(?:cost|spend(?:ing)?|budget|expense|burn)\b/.test(lower))          return 'COST_REDUCTION';
  if (/\b(?:product|feature|launch|build|ship)\b/.test(lower))               return 'PRODUCT_EXPANSION';
  if (/\b(?:hire|team|headcount|engineers?|staff|people)\b/.test(lower))     return 'TEAM_SCALING';
  if (/\b(?:market|expand|enter|geography|international|new\s+segment)\b/.test(lower)) return 'MARKET_ENTRY';
  if (/\b(?:conversion|convert|funnel|pipeline|close|deals?)\b/.test(lower)) return 'CONVERSION';
  return 'GENERAL';
}

// ── Per-goal strategy content ────────────────────────────────────────────────
const GOAL_CONTENT: Record<GoalType, {
  direction: string;
  summary: string;
  steps: string[];
  risks: string[];
  changeMind: string[];
}> = {
  REVENUE_GROWTH: {
    direction:
      'PRIMARY ACTION: Optimize net revenue retention (NRR) and expansion revenue before scaling new acquisition spend.\n' +
      'SECONDARY ACTION: Build a structured upsell motion for the top 20% of accounts by LTV.\n' +
      'DEFER: New channel acquisition investment until NRR exceeds 100% and CAC payback is under 12 months.\n' +
      'CAUTION: Scaling acquisition before retention is fixed multiplies revenue leakage — each new customer acquired has a higher probability of churning.',
    summary:
      'Revenue growth requires a sequenced multi-lever approach. Expanding existing accounts ' +
      'and reducing churn typically delivers 3–5× higher ROI than equivalent investment in new ' +
      'customer acquisition at early/mid-stage. Establish your revenue baseline by segment before ' +
      'deciding which lever to pull.',
    steps: [
      'Segment revenue by customer tier, acquisition channel, and tenure — identify your top 20%',
      'Measure net revenue retention (NRR): target >100% before scaling acquisition spend',
      'Build a structured upsell/cross-sell motion for high-LTV customers',
      'Implement a systematic churn intervention playbook for at-risk accounts',
      'Validate CAC:LTV ratio per channel before increasing acquisition investment',
      'Only expand acquisition budget once NRR exceeds 100% and CAC payback is under 12 months',
    ],
    risks: [
      'Scaling acquisition before retention is optimized will amplify revenue leakage',
      'Undifferentiated growth strategy treats all customer segments equally — most won\'t convert',
      'Revenue concentration risk: if top 3 customers exceed 40% of ARR, diversification is priority',
      'Premature market expansion before core segment is fully saturated dilutes unit economics',
    ],
    changeMind: [
      'If NRR is already above 110%, acquisition investment is likely the correct next lever',
      'If the core market is demonstrably saturated, expansion segments become justified',
      'If a specific acquisition channel shows CAC payback under 6 months, scaling it immediately makes sense',
    ],
  },

  USER_GROWTH: {
    direction:
      'PRIMARY ACTION: Measure activation rate and Day-30 retention cohort before increasing any top-of-funnel spend.\n' +
      'SECONDARY ACTION: Identify which existing acquisition channels produce the highest-retention users and double down on those only.\n' +
      'DEFER: Broad acquisition scaling until D-30 retention exceeds 20% across your main channels.\n' +
      'CAUTION: Growing users faster than your activation rate can absorb destroys unit economics and generates misleading growth metrics.',
    summary:
      'User growth that outpaces activation and retention destroys value. Establish clear ' +
      'activation milestones (the "aha moment") and measure retention cohorts before increasing ' +
      'top-of-funnel spend. Growth channels that acquire users who don\'t activate waste capital ' +
      'and generate misleading growth metrics.',
    steps: [
      'Define and measure your activation metric (users who reach the "aha moment")',
      'Calculate Day-7, Day-30, and Day-90 retention by acquisition cohort',
      'Identify which acquisition channels produce the highest-retention users',
      'Build onboarding flows targeting the activation milestone explicitly',
      'Invest growth spend only into channels with validated activation rates',
      'Set a retention floor (e.g., D-30 > 20%) before scaling any channel',
    ],
    risks: [
      'Vanity metric trap: total signups without activation cohort data is misleading',
      'Channel mix concentration: reliance on one channel creates fragile growth',
      'Growth hacking tactics that inflate top-of-funnel without improving activation',
    ],
    changeMind: [
      'If activation rate is above 60% across channels, scaling acquisition broadly is justified',
      'If a specific channel shows unusually high LTV, concentrated investment may be warranted',
    ],
  },

  RETENTION: {
    direction:
      'PRIMARY ACTION: Run exit interviews on all churned customers from the last 30 days while simultaneously flagging at-risk accounts for proactive outreach.\n' +
      'SECONDARY ACTION: Build a cohort analysis segmented by acquisition channel, tenure, and product tier to identify where churn is concentrated.\n' +
      'DEFER: Generic retention incentives (discounts, credits) until root cause is confirmed — they treat symptoms without fixing the cause.\n' +
      'CAUTION: Do not apply broad interventions before identifying why customers are leaving. Wrong diagnosis leads to wasted spend.',
    summary:
      'Effective retention requires understanding why customers leave, not just when. ' +
      'Cohort analysis by acquisition source, product usage, and tenure will reveal which ' +
      'customers are at risk and why. Generic retention tactics applied without segmentation ' +
      'produce low ROI. Build a data-driven intervention playbook.',
    steps: [
      'Build churn cohort analysis: segment by acquisition channel, tenure, and product tier',
      'Survey all churned customers within 7 days of cancellation — target 30%+ response rate',
      'Identify the usage patterns present in retained customers but absent in churned customers',
      'Build a leading-indicator model: which in-product behaviors predict churn 30 days ahead?',
      'Implement proactive outreach for accounts showing churn-predictive behavior',
      'A/B test specific retention interventions against the identified churn drivers',
    ],
    risks: [
      'Addressing symptoms (incentives, discounts) without resolving root causes of churn',
      'Retention spend concentrated on customers who would have stayed anyway',
      'NPS as a lagging indicator — customers score high then churn 60 days later',
    ],
    changeMind: [
      'If churn is driven by pricing, a structural pricing change may be more effective than retention programs',
      'If churn is concentrated in a specific tier, repositioning or sunsetting that tier may be the correct move',
    ],
  },

  COST_REDUCTION: {
    direction:
      'PRIMARY ACTION: Audit all spend by category (infrastructure, tools, vendors, headcount) and eliminate subscriptions with duplicate functionality or zero measurable contribution.\n' +
      'SECONDARY ACTION: Rightsize infrastructure and renegotiate vendor contracts before touching headcount.\n' +
      'REJECT: Cutting sales, customer success, or core product capabilities — these directly reduce revenue and increase churn, creating compounding damage that exceeds savings.\n' +
      'CAUTION: Model the revenue impact of every cost cut before executing. Short-term savings that destroy revenue-generating capability are net-negative.',
    summary:
      'Cost reduction must be sequenced to avoid cutting capabilities that generate or protect ' +
      'revenue. Infrastructure and tooling costs are typically safer to reduce first. ' +
      'People costs require the most care — cutting the wrong capabilities creates ' +
      'compounding damage that exceeds short-term savings.',
    steps: [
      'Audit all spend by category: infrastructure, tools, people, marketing, vendors',
      'Identify non-critical subscriptions and tools with duplicate functionality',
      'Rightsize infrastructure to actual usage — cloud over-provisioning is common',
      'Evaluate vendor contracts for renegotiation opportunities',
      'Assess team structure against revenue-generating and retention-critical functions',
      'Model the revenue impact of any cost cut before executing it',
    ],
    risks: [
      'Cutting sales, customer success, or product capabilities reduces revenue and increases churn',
      'Short-term cost savings that create technical debt or operational fragility',
      'Team morale and retention impact from visible cost-cutting measures',
    ],
    changeMind: [
      'If runway is under 6 months, aggressive cost reduction takes priority over growth optimization',
      'If a specific cost center shows zero measurable contribution to revenue or retention, elimination is appropriate',
    ],
  },

  PRODUCT_EXPANSION: {
    direction:
      'PRIMARY ACTION: Validate demand before building — confirm 10+ customers have explicitly requested this and would pay for it.\n' +
      'SECONDARY ACTION: Build the smallest viable version and measure its impact on retention and NPS with a controlled cohort before full rollout.\n' +
      'DEFER: Full engineering commitment until the controlled cohort test shows meaningful improvement on the defined success metric.\n' +
      'REJECT: Building without defining the success metric first — this makes post-launch evaluation impossible.',
    summary:
      'Product expansion decisions require validation that the new surface addresses a real, ' +
      'unmet need in your existing or target customer base — and that your team has the capacity ' +
      'to build, launch, and support it without degrading core product quality. ' +
      'Feature expansion that dilutes core product focus is a common failure mode.',
    steps: [
      'Validate demand: have 10+ customers explicitly requested this, or would pay for it?',
      'Assess engineering capacity: can this be built without degrading existing roadmap velocity?',
      'Define the success metric before building (not after)',
      'Build the smallest viable version and test with a controlled customer cohort',
      'Measure impact on core retention and NPS before full rollout',
      'Only expand further if the test cohort shows meaningful improvement on defined metric',
    ],
    risks: [
      'Feature creep: adding surface area without validating demand or measuring impact',
      'Core product degradation if engineering capacity is stretched',
      'Support and documentation burden of expanded product scope',
    ],
    changeMind: [
      'If 30%+ of churned customers cite the missing feature as a reason for leaving, priority increases significantly',
      'If a competitor\'s product expansion is demonstrably winning deals, defensive build becomes strategic',
    ],
  },

  TEAM_SCALING: {
    direction:
      'PRIMARY ACTION: Document the specific revenue or capacity constraint the hire will resolve and quantify its monthly cost before opening a role.\n' +
      'SECONDARY ACTION: Evaluate contract or part-time options before committing to full-time headcount — they provide the same constraint relief at lower capital cost.\n' +
      'DEFER: Hiring until runway confirms 12+ months of support for new headcount without new revenue.\n' +
      'REJECT: Hiring in anticipation of growth that has not materialized — premature scaling is a leading cause of runway compression.',
    summary:
      'Team scaling is a capital commitment with a 3–6 month lag before impact. Hire when ' +
      'a specific, documented constraint is limiting revenue, retention, or product velocity — ' +
      'not in anticipation of growth that hasn\'t materialized. Premature scaling is one of ' +
      'the most common causes of runway compression.',
    steps: [
      'Identify the specific constraint that hiring will resolve — document it explicitly',
      'Quantify the revenue or cost impact of the constraint (e.g., "$40K/month in delayed deals due to sales capacity")',
      'Confirm runway supports new headcount for at least 12 months without new revenue',
      'Define success criteria for the new hire within 30/60/90 days',
      'Evaluate contract or part-time options before committing to full-time headcount',
      'Hire for the documented constraint only — resist scope expansion at hire',
    ],
    risks: [
      'Runway compression: each hire typically extends payback timeline 3–6 months',
      'Culture and process overhead grows non-linearly with headcount',
      'Hiring for anticipated growth that doesn\'t materialize creates forced difficult decisions',
    ],
    changeMind: [
      'If a documented constraint is costing more per month than the hire costs, the hire is justified immediately',
      'If a key person dependency creates existential risk, redundancy hire is strategically correct regardless of timing',
    ],
  },

  MARKET_ENTRY: {
    direction:
      'PRIMARY ACTION: Run a capital-constrained pilot with 3–5 reference customers in the target segment before committing resources.\n' +
      'SECONDARY ACTION: Measure CAC, time-to-close, and unit economics in the new segment against your existing segment benchmarks.\n' +
      'DEFER: Full resource commitment until the pilot validates that unit economics are comparable to the core segment.\n' +
      'REJECT: Simultaneous expansion into multiple new segments — focus on one, prove it, then expand.',
    summary:
      'Market entry into new geographies or segments carries higher uncertainty than expansion ' +
      'within a proven segment. The core question is: does your product solve the same problem ' +
      'in this segment, or does it require material adaptation? Run a capital-constrained test ' +
      'before full commitment.',
    steps: [
      'Define the new segment precisely — which customers, what problem, what buying process',
      'Identify 3–5 reference customers in the target segment and run a structured pilot',
      'Measure CAC and time-to-close in the new segment vs. your existing segment',
      'Assess whether product adaptation is required and estimate the engineering cost',
      'Model the total addressable market against your current team\'s realistic capacity to capture it',
      'Only commit full resources after pilot validates that unit economics are comparable to core segment',
    ],
    risks: [
      'Geographic or segment expansion before core market is fully captured',
      'Underestimating localization, compliance, or cultural adaptation requirements',
      'Diverting sales and marketing resources from a segment with proven conversion',
    ],
    changeMind: [
      'If core market is genuinely saturated (>50% penetration), expansion becomes the primary growth path',
      'If inbound demand from the new segment is already arriving organically, prioritizing it becomes rational',
    ],
  },

  CONVERSION: {
    direction:
      'PRIMARY ACTION: Map stage-by-stage conversion rates across the full funnel and identify the single stage with the largest absolute drop-off — that is the only stage to optimize first.\n' +
      'SECONDARY ACTION: Interview 5+ recent non-converting prospects to build a hypothesis about why that stage is losing users before testing.\n' +
      'DEFER: Optimizing any other funnel stage until the highest-drop-off stage shows measurable improvement.\n' +
      'REJECT: Optimizing multiple funnel stages simultaneously — parallel tests destroy attribution and make results uninterpretable.',
    summary:
      'Conversion optimization requires identifying the specific funnel stage where the most ' +
      'value is being lost. Broad optimization attempts without stage-specific data produce ' +
      'low ROI. Measure each stage, identify the single largest drop-off, and focus ' +
      'optimization resources there first.',
    steps: [
      'Map the full conversion funnel from first touch to closed revenue with stage-level metrics',
      'Identify the stage with the largest absolute drop-off (not necessarily the lowest percentage)',
      'Build a hypothesis about why that drop-off is occurring — talk to 5+ customers who did not convert',
      'Run a single focused A/B test on the identified stage',
      'Measure conversion improvement before moving to the next stage',
      'Do not optimize multiple funnel stages simultaneously — it makes attribution impossible',
    ],
    risks: [
      'Optimizing visible metrics (click-through rate) while ignoring downstream impact on revenue',
      'A/B testing without statistical significance leads to false conclusions',
      'Over-optimizing the middle of the funnel while ignoring top-of-funnel quality problems',
    ],
    changeMind: [
      'If traffic volume is too low for statistical significance, focus on qualitative customer interviews first',
      'If the product itself is the primary conversion blocker, UX optimization has low leverage until the core issue is resolved',
    ],
  },

  GENERAL: {
    direction:
      'PRIMARY ACTION: Define the specific outcome, metric, and magnitude you need to change — without this, no strategy direction can be committed to.\n' +
      'SECONDARY ACTION: Identify the 2–3 most likely levers, rank by estimated impact and cost to test, then run the lowest-cost highest-signal test first.\n' +
      'DEFER: Any broad multi-lever initiatives until the primary constraint is precisely defined and baselined.\n' +
      'CAUTION: Strategic ambiguity — pursuing multiple directions simultaneously dilutes focus and makes it impossible to attribute results.',
    summary:
      'Effective strategy requires a clearly defined constraint or goal as the starting point. ' +
      'Without knowing which specific metric or outcome needs to change — and by how much — ' +
      'it\'s not possible to determine which lever will have the highest impact. ' +
      'Start by defining the problem precisely before evaluating options.',
    steps: [
      'Define the specific outcome you want to change (metric, magnitude, timeframe)',
      'Measure the current baseline for that metric',
      'Identify the 2–3 most likely levers that affect it',
      'Rank levers by estimated impact and cost to test',
      'Run the lowest-cost, highest-signal test first',
      'Commit to a decision framework before evaluating results to avoid confirmation bias',
    ],
    risks: [
      'Strategic ambiguity: pursuing multiple directions simultaneously dilutes focus and resources',
      'Optimizing a proxy metric rather than the metric that actually matters',
      'Analysis paralysis — spending more time on planning than on generating signal',
    ],
    changeMind: [
      'If an external forcing function (competitive pressure, regulatory change) creates urgency, speed of execution may outweigh optimization',
      'If the problem definition changes after initial analysis, the strategy must be re-evaluated from the beginning',
    ],
  },
};

// ── Special comparative case detection ───────────────────────────────────────

type SpecialComparativeCase =
  | 'PILOT_VS_LICENSE'   // pilot-first positioning vs full licensing/commitment before proof
  | 'BUILD_VS_BUY'       // build in-house vs buy/vendor/SaaS
  | 'HIRE_VS_CONTRACT'   // full-time hire vs contractor/agency
  | null;

function detectSpecialCase(q: string): SpecialComparativeCase {
  const lower = q.toLowerCase();
  const hasPilot    = /\bpilot\b/.test(lower);
  const hasLicense  = /\b(?:licen[cs]e?|full\s+licens|fully\s+licens|licensing|full\s+commit|commit\s+fully|full\s+deploy|enterprise\s+deal|production\s+deal|full\s+contract)\b/.test(lower);
  const hasNoProof  = /\b(?:before\s+(?:we\s+have|having|proof)|no\s+(?:live\s+)?(?:data|proof)|without\s+(?:data|proof|evidence)|no\s+production\s+data)\b/.test(lower);
  if (hasPilot && (hasLicense || hasNoProof)) return 'PILOT_VS_LICENSE';

  const hasBuild    = /\b(?:build\s+(?:it|this|in[\s-]house|ourselves|custom|our\s+own))\b/.test(lower);
  const hasBuy      = /\b(?:buy|purchase|vendor|off[\s-]the[\s-]shelf|saas|third[\s-]party|outsource\s+(?:it|this))\b/.test(lower);
  if (hasBuild && hasBuy) return 'BUILD_VS_BUY';

  const hasFullHire = /\b(?:full[\s-]time|permanent\s+hire|employee|hire\s+(?:a|an|one|someone))\b/.test(lower);
  const hasContract = /\b(?:contractor|freelan|consult(?:ant)?|agency|part[\s-]time|outsource)\b/.test(lower);
  if (hasFullHire && hasContract) return 'HIRE_VS_CONTRACT';

  return null;
}

// ── Churn-context causal prioritization ──────────────────────────────────────
//
// These helpers enforce the correct reasoning order for churn scenarios:
//   FIRST  → identify the most causally aligned lever
//   SECOND → select the action that addresses that cause
//   THIRD  → apply testing / attribution constraints
//
// This order must never be reversed. Testing constraints (single-variable,
// attribution isolation) apply AFTER the correct lever is selected — they
// are execution hygiene, not a lever-selection mechanism.

/**
 * Returns true when the query contains active churn or retention-decline
 * signals. Triggers causal-first ranking in the comparative path.
 */
function detectChurnContext(q: string): boolean {
  const lower = q.toLowerCase();
  return (
    /\bchurn(?:ed|ing|rate|s)?\b/.test(lower) ||
    /\bretention\s+(?:drop|fell|decline|declining|issue|problem)\b/.test(lower) ||
    /\bcustomers?\s+(?:leaving|churning|cancell?ing|dropping)\b/.test(lower) ||
    /\b(?:losing|lost)\s+customers?\b/.test(lower) ||
    /\bcustomer\s+(?:drop|loss|attrition)\b/.test(lower)
  );
}

/**
 * Returns true when the query provides explicit, confirmed evidence that
 * pricing is the root cause of churn — not merely a hypothesis.
 *
 * Pricing changes may only be recommended as PRIMARY when this returns true.
 *
 * Evidence quality gate (Fix 3):
 *   CONFIRMED  — exit surveys, customer citations, quantitative data → return true
 *   UNCERTAIN  — "might", "maybe", "I think", "not sure" → return false
 *                (uncertain language without a confirmed anchor = NO evidence)
 *   UNHEDGED   — "pricing is too high" without hedging → return true
 *
 * "I think pricing might be the issue"    → UNCERTAIN  → false
 * "maybe pricing is too high"             → UNCERTAIN  → false
 * "exit surveys show 60% cite cost"       → CONFIRMED  → true (hedge elsewhere irrelevant)
 * "pricing is too high"                   → UNHEDGED   → true
 */
function detectPricingMismatchEvidence(q: string): boolean {
  const lower = q.toLowerCase();

  // ── Weak / incomplete evidence gate (checked FIRST) ─────────────────────
  //
  // Before evaluating confirmed data anchors above as true, check for signals
  // that indicate the evidence is partial, preliminary, or unreliable. If these
  // are present, the evidence is NOT confirmed — pricing cannot be PRIMARY.
  //
  // This applies even to exit interview patterns ("Some exit interviews suggest
  // pricing might be an issue") — "some" + "suggests" qualify as weak evidence.
  //
  // Rule: weak evidence → fallback to retention-first, investigation-first.
  const hasWeakEvidence = (
    // Explicit unreliability signals
    /\bsmall\s+sample\b/.test(lower) ||
    /\bnot\s+statistically\b/.test(lower) ||
    /\bstatistically\s+(?:unreliable|insignificant|weak|invalid)\b/.test(lower) ||
    /\bincomplete\s+(?:data|picture|evidence|feedback)\b/.test(lower) ||
    /\binsufficient\s+data\b/.test(lower) ||
    /\bnot\s+enough\s+data\b/.test(lower) ||
    /\banecdotal\b/.test(lower) ||
    /\bunconfirmed\b/.test(lower) ||
    /\binconclusive\b/.test(lower) ||
    // Preliminary status
    /\bearly\s+(?:data|feedback|results?|signals?|indicators?|evidence)\b/.test(lower) ||
    /\bpreliminary\s+(?:data|results?|feedback|evidence|findings?)\b/.test(lower) ||
    /\binitial\s+(?:data|feedback|results?|signals?)\b/.test(lower) ||
    // Vague quantifiers on evidence sources
    /\bsome\s+(?:exit\s+interviews?|customers?|users?|respondents?)\b/.test(lower) ||
    /\ba\s+few\s+(?:customers?|users?|respondents?|interviews?)\b/.test(lower) ||
    /\bjust\s+\d+\s+(?:customers?|users?|respondents?)\b/.test(lower) ||
    /\bonly\s+\d+\s+(?:customers?|users?|respondents?)\b/.test(lower) ||
    // Weak verb + evidence source ("suggests" vs "shows/confirms")
    /\b(?:data|interviews?|surveys?|feedback)\s+suggest(?:s|ing)?\b/.test(lower)
  );
  if (hasWeakEvidence) return false;

  // ── Uncertainty gate ──────────────────────────────────────────────────────
  // "maybe pricing is too high", "I think pricing might be the issue" → NO evidence.
  // Hedged language without a confirmed anchor disqualifies pricing as primary.
  const hasUncertaintyHedge = (
    /\b(?:might|maybe|perhaps|possibly|probably)\b/.test(lower) ||
    /\b(?:could\s+be|may\s+be|might\s+be)\b/.test(lower) ||
    /\b(?:i\s+think|i\s+guess|i\s+believe|i\s+suspect|i\s+assume)\b/.test(lower) ||
    /\b(?:seems?\s+like|feels?\s+like|appears?\s+to\s+be)\b/.test(lower) ||
    /\b(?:not\s+(?:sure|certain|confirmed|verified|validated))\b/.test(lower) ||
    /\b(?:unsure|unclear|uncertain|unconfirmed)\b/.test(lower)
  );
  if (hasUncertaintyHedge) return false;

  // ── Confirmed data anchors (only reached when NO weak evidence present) ──
  //
  // Sourced evidence (exit surveys, customer statements, quantitative data).
  // These return true ONLY after both the weak evidence gate and the uncertainty
  // gate have passed — ensuring that "some exit interviews suggest..." does NOT
  // qualify as confirmed evidence even though "exit interviews" appears.
  if (
    // "exit interview(s)/survey(s)/data ... pricing" — trailing \b removed so pric* stems match
    /\b(?:exit\s+(?:surveys?|interviews?|data|feedback).{0,40}pric|pric.{0,40}exit\s+(?:surveys?|interviews?|data))/.test(lower) ||
    /\bcustomers?\s+(?:say|said|told|mentioned|cited|reported)\s+(?:\w+\s+){0,3}(?:pricing?|cost|expensive|price)\b/.test(lower) ||
    /\b(?:cited\s+pric|mentioned\s+pric|said\s+(?:it\s+was\s+)?(?:too\s+)?expensive)\b/.test(lower) ||
    /\bpricing\s+(?:feedback|complaint|objection|concern|as\s+(?:a|the)\s+(?:primary\s+)?(?:reason|cause|driver))\b/.test(lower) ||
    // N% of customers/exit interviews/respondents → pricing — expanded subject list
    /\b\d+\s*%\s*(?:of\s+)?(?:customers?|users?|respondents?|surveyed|exit\s+interviews?).{0,60}(?:pric|cost|expensive)/.test(lower) ||
    /\b(?:data|research|survey|interviews?)\s+(?:shows?|confirms?|indicates?|reveals?).{0,40}pric/.test(lower)
  ) return true;

  // ── Residual strong-signal patterns (unhedged) ────────────────────────────
  return (
    /\b(?:too\s+expensive|price\s+(?:is\s+)?too\s+high|pricing\s+(?:is\s+)?too\s+high)\b/.test(lower) ||
    /\b(?:price\s+sensitivity|value[\s-]for[\s-]money\s+(?:issue|concern|problem))\b/.test(lower)
  );
}

/**
 * Classifies a single option label's domain signal for a churn scenario.
 * Used to apply causal ranking before testing constraints.
 */
function classifyChurnOption(option: string): 'retention' | 'pricing' | 'ignore' | 'neutral' {
  const lower = option.toLowerCase();

  // ── IGNORE checked FIRST — must precede retention check.
  // "Ignore retention" contains "retention" but should classify as 'ignore'.
  // An option that begins with or is framed as "ignore / don't address / pivot to
  // acquisition only" is always a compounding-damage signal, regardless of what
  // other domain words appear alongside it.
  if (
    /\b(?:ignore|don'?t\s+(?:address|fix|tackle|worry)|focus\s+(?:only\s+)?(?:on\s+)?(?:new\s+)?acqui(?:ring|sition)|acqui(?:ring|sition)\s+instead|pivot\s+to\s+(?:new\s+)?acqui|just\s+acqui)\b/.test(lower)
  ) return 'ignore';

  // ── Retention / onboarding / customer success — causally aligned with churn
  if (
    /\b(?:onboard(?:ing)?|retention|customer\s+success|re-engage|win[\s-]back|at[\s-]risk|proactive\s+outreach|exit\s+interview|churn\s+intervention|cohort\s+analysis|save\s+customers?)\b/.test(lower)
  ) return 'retention';

  // ── Pricing change — may be valid but must not be primary without evidence
  if (
    /\b(?:pric(?:e|ing|es)|discount|reduc(?:e|ing)\s+(?:pric|cost)|lower\s+(?:pric|cost)|cheaper|slash(?:ing)?\s+prices?|cut(?:ting)?\s+prices?)\b/.test(lower)
  ) return 'pricing';

  return 'neutral';
}

/**
 * Builds causal option rankings for a churn scenario.
 *
 * Correct priority order (problem → cause → action → testing constraints):
 *   PRIMARY:   Retention / onboarding / customer success (causally aligned)
 *   DEFER:     Pricing (valid only after exit data confirms price as driver)
 *   REJECT:    Ignore-churn / acquisition-only pivot (compounding damage)
 *   SECONDARY: Neutral options evaluated after primary is underway
 *
 * Handles 2, 3, or more options — all options are ranked, not just the first two.
 * Falls back to positional ranking only when no domain signals are detected.
 */
function buildChurnRanking(options: string[], hasPricingEvidence: boolean): ComparativeOption[] {
  const classified = options.map(o => ({ label: o, type: classifyChurnOption(o) }));

  const retentionOpts = classified.filter(o => o.type === 'retention');
  const pricingOpts   = classified.filter(o => o.type === 'pricing');
  const ignoreOpts    = classified.filter(o => o.type === 'ignore');
  const neutralOpts   = classified.filter(o => o.type === 'neutral');

  const ranked: ComparativeOption[] = [];
  const alreadyRanked = (label: string) => ranked.some(r => r.label === label);

  // ── Step 1: PRIMARY assignment ────────────────────────────────────────────
  //
  // EVIDENCE-CONFIRMED PRICING TAKES PRIORITY OVER DEFAULT RETENTION ASSUMPTION.
  // When hasPricingEvidence=true, exit data or customer feedback has explicitly
  // confirmed pricing as the churn driver. In that case, pricing is the causally
  // correct PRIMARY action — retention becomes secondary support, not the lead.
  //
  // Without confirmed evidence, retention is the default PRIMARY (churn is most
  // commonly a retention/value-delivery failure, not a pricing failure).
  if (hasPricingEvidence && pricingOpts.length > 0) {
    // EVIDENCE-CONFIRMED: confirmed pricing cause → pricing is PRIMARY
    ranked.push({
      label: pricingOpts[0].label,
      rank:  'PRIMARY',
      rationale:
        'Confirmed pricing evidence from customer data (exit interviews, surveys, or direct ' +
        'feedback) makes this the causally correct primary action. When customers are churning ' +
        'specifically because of price-to-value mismatch, a targeted pricing adjustment ' +
        'addresses the confirmed root cause. Test the change with a defined cohort before ' +
        'applying broadly to validate retention impact against margin cost.',
    });
    // Retention options become SECONDARY when pricing is the confirmed primary cause
    for (const opt of retentionOpts) {
      ranked.push({
        label: opt.label,
        rank:  'SECONDARY',
        rationale:
          `${opt.label} remains an important parallel action. Retention and onboarding ` +
          'improvements reduce churn at all price points and should run concurrently with ' +
          'the pricing adjustment. Sequence after the pricing test is underway.',
      });
    }
  } else if (retentionOpts.length > 0) {
    // No confirmed evidence → retention is PRIMARY (causal default for churn)
    // Causal alignment: churn = retention failure → fix retention first.
    ranked.push({
      label: retentionOpts[0].label,
      rank:  'PRIMARY',
      rationale:
        'Churn is a retention and value-delivery problem. The causally aligned primary ' +
        'intervention is direct retention improvement — onboarding, at-risk outreach, and ' +
        'customer success. This addresses the root driver, not a downstream symptom. ' +
        'Run exit interviews on all churned accounts from the last 30 days, build cohort ' +
        'analysis by acquisition channel and tenure, and implement proactive at-risk outreach. ' +
        'Each customer saved eliminates both the revenue loss and the cost to replace them.',
    });
    // Additional retention options are secondary
    for (const opt of retentionOpts.slice(1)) {
      ranked.push({
        label: opt.label,
        rank:  'SECONDARY',
        rationale:
          `${opt.label} addresses a related retention lever. Sequence after the primary ` +
          'retention intervention is underway and initial exit interview data is collected.',
      });
    }
  } else if (neutralOpts.length > 0) {
    ranked.push({
      label: neutralOpts[0].label,
      rank:  'PRIMARY',
      rationale:
        `${neutralOpts[0].label} is provisionally prioritized. Validate against exit interview ` +
        'data that this lever targets the confirmed churn driver before committing resources.',
    });
  }

  // ── Step 2: DEFER pricing (without confirmed evidence) ────────────────────
  for (const opt of pricingOpts) {
    if (alreadyRanked(opt.label)) continue;
    ranked.push({
      label: opt.label,
      rank:  'SECONDARY',
      rationale:
        'Pricing changes must not be the primary action without confirmed evidence that price ' +
        'is driving churn. Generic price reductions signal distress, permanently erode margin, ' +
        'and do not fix onboarding or value-delivery failures — the more common churn root causes. ' +
        'Defer to step 2: after exit interviews confirm price as the driver, a targeted pricing ' +
        'test is appropriate. Pricing without causal confirmation is a permanent cost with uncertain return.',
    });
  }

  // ── Step 3: REJECT ignore-churn / acquisition-only options ───────────────
  for (const opt of ignoreOpts) {
    if (alreadyRanked(opt.label)) continue;
    ranked.push({
      label: opt.label,
      rank:  'REJECT',
      rationale:
        'Ignoring active churn while focusing on acquisition is the compounding damage pattern. ' +
        'Each new customer acquired operates under the same unresolved conditions and exits at ' +
        'the same rate — acquisition spend becomes a revolving door that accelerates cash burn ' +
        'without building net revenue. Resolve the retention leak before adding acquisition pressure.',
    });
  }

  // ── Step 4: SECONDARY for any remaining neutral options ──────────────────
  for (const opt of neutralOpts) {
    if (alreadyRanked(opt.label)) continue;
    ranked.push({
      label: opt.label,
      rank:  'SECONDARY',
      rationale:
        `${opt.label} is a secondary consideration. Evaluate after the primary retention ` +
        'intervention is underway and exit interview data has confirmed the root cause.',
    });
  }

  // ── Fallback: no domain signals — positional order ────────────────────────
  if (ranked.length === 0) {
    return options.map((label, i) => ({
      label,
      rank: (i === 0 ? 'PRIMARY' : 'REJECT') as ComparativeOption['rank'],
      rationale: i === 0
        ? `${label} is provisionally prioritized. Validate against exit interview data before committing.`
        : `${label} is deferred until the primary intervention is validated and root cause is confirmed.`,
    }));
  }

  return ranked;
}

// ── General risk-aware / validation-first causal prioritization ───────────────
//
// Universal causal principle applied to ALL comparative decisions:
//   1. Identify the dominant constraint (lack of proof, irreversibility, uncertainty)
//   2. Select the option that reduces risk, increases information, is reversible
//   3. Apply testing / attribution constraints AFTER the correct option is selected
//
// Special case (FAIL CONDITION): any full commitment without prior validation
// when explicit lack-of-proof signals are present → that commitment option is REJECTED.

/**
 * Returns true when the query explicitly signals lack of proof, production data,
 * or validated evidence. Triggers REJECT (not just DEFER) for full-commitment options.
 */
function detectNoValidationContext(q: string): boolean {
  const lower = q.toLowerCase();
  return (
    /\bno\s+(?:production\s+)?(?:data|proof|validation|evidence)\b/.test(lower) ||
    /\bno\s+(?:live|real|production)\s+(?:customers?|users?|data)\b/.test(lower) ||
    /\bwithout\s+(?:data|proof|validation|evidence|testing|having\s+tested)\b/.test(lower) ||
    /\buntested\b/.test(lower) ||
    /\bhaven'?t\s+(?:proven|validated|tested|launched|deployed|shipped)\b/.test(lower) ||
    /\bnot\s+(?:yet\s+)?(?:launched|deployed|in\s+production|validated|proven|tested)\b/.test(lower) ||
    /\bpre[\s-]?(?:launch|production|revenue|validation|mvp|product\s+market)\b/.test(lower) ||
    /\bbefore\s+(?:we\s+have|having)\s+(?:data|proof|validation|customers?|evidence)\b/.test(lower) ||
    /\bproof\s+of\s+concept\b/.test(lower)
  );
}

/**
 * Returns true when the query signals that validation has already been completed.
 * When present, flips the ranking so the full-commitment option becomes primary.
 */
function detectExistingValidation(q: string): boolean {
  const lower = q.toLowerCase();
  return (
    // "we have X" but NOT "we haven't" (require \b after "have") and
    // NOT "we have no/not/zero/never/nothing X" (negative lookahead)
    /\bwe\s+(?:have\b|already\s+have\b)(?!\s+(?:no|not|zero|never|nothing|none)\b)/.test(lower) ||
    /\bwe'?ve\s+(?:proven|validated|tested|launched|deployed|shipped)\b/.test(lower) ||
    // "production/live/existing data" but NOT when preceded by "no " or "without "
    // Fixed-length negative lookbehinds: (?<!no\s) = 3 chars, (?<!without\s) = 8 chars
    /(?<!no\s)(?<!without\s)\b(?:existing|live|production)\s+(?:data|customers?|users?|evidence)\b/.test(lower) ||
    /\b(?:proven|validated|tested|launched)\s+(?:in\s+)?(?:production|live|the\s+market)\b/.test(lower) ||
    /\bafter\s+(?:the\s+)?(?:pilot|trial|test|poc|proof\s+of\s+concept)\b/.test(lower) ||
    /\bsuccessful\s+(?:pilot|trial|test|poc)\b/.test(lower) ||
    // "has/have production data" but NOT "has no production data"
    /\b(?:have|has)\b(?!\s+no\b)(?!\s+not\b)\s+(?:production\s+)?(?:data|proof|validation|evidence)\b/.test(lower)
  );
}

/**
 * Classifies an option label's commitment and reversibility level.
 *   'low'     — pilot / trial / validation / limited / reversible
 *   'high'    — full commitment / irreversible / broad scaling
 *   'neutral' — insufficient signal to classify
 */
function classifyCommitmentLevel(option: string): 'low' | 'high' | 'neutral' {
  const lower = option.toLowerCase();

  // Low commitment / reversible / validation-oriented
  if (
    /\b(?:pilot|trial|proof\s+of\s+concept|poc|limited\s+(?:deploy(?:ment)?|rollout|trial|release|test)|small[\s-]scale|validate|validation|small\s+(?:test|batch|cohort)|a\/b\s+test|experiment|test\s+with\s+\d|narrow\s+(?:rollout|deploy)|controlled\s+(?:rollout|test)|incremental\s+(?:rollout|deploy)|phased\s+(?:rollout|deploy)|soft\s+launch|beta\s+(?:test|launch|rollout)|limited\s+cohort|restricted\s+(?:launch|rollout|deploy))\b/.test(lower)
  ) return 'low';

  // High commitment / irreversible / full scaling
  if (
    /\b(?:full\s+(?:licens(?:e|ing)?|deploy(?:ment)?|rollout|commit(?:ment)?|contract|scale|launch|production)|enterprise\s+(?:deal|agreement|licens(?:e|ing)?|contract)|sign(?:ing)?\s+(?:a\s+)?(?:the\s+)?(?:contract|agreement|deal)|scale\s+(?:up|fully|broadly|to\s+all)|full\s+production|broad\s+(?:rollout|deploy(?:ment)?|launch)|commit\s+(?:fully|completely|to\s+the\s+full)|all[\s-]in|go\s+all[\s-]in|hard\s+launch|full\s+investment)\b/.test(lower)
  ) return 'high';

  return 'neutral';
}

/**
 * Builds risk-aware rankings for any comparison where options differ in
 * commitment level or reversibility.
 *
 * Correct sequence (problem → constraint → action → testing):
 *   No validation → LOW-commitment option is PRIMARY
 *   Existing validation → HIGH-commitment option is PRIMARY
 *
 * Returns [] when options cannot be differentiated by commitment level
 * (both neutral) — allows fallback to goal-based or generic ranking.
 *
 * Handles 2+ options. The `noValidationContext` flag escalates the
 * high-commitment ranking from DEFER to REJECT (explicit fail condition).
 */
function buildRiskAwareRanking(
  options: string[],
  hasExistingValidation: boolean,
  noValidationContext: boolean,
): ComparativeOption[] {
  const classified  = options.map(o => ({ label: o, level: classifyCommitmentLevel(o) }));
  const lowOpts     = classified.filter(o => o.level === 'low');
  const highOpts    = classified.filter(o => o.level === 'high');
  const neutralOpts = classified.filter(o => o.level === 'neutral');

  // Only apply when there is at least one low-commitment AND one high-commitment option.
  // When both options are neutral, causal differentiation is not possible here —
  // fall through to goal-based or generic ranking.
  if (lowOpts.length === 0 || highOpts.length === 0) return [];

  const ranked: ComparativeOption[] = [];
  const alreadyRanked = (label: string) => ranked.some(r => r.label === label);

  if (hasExistingValidation) {
    // ── Validation already done: full commitment is the appropriate next step ──
    for (const opt of highOpts) {
      ranked.push({
        label: opt.label,
        rank:  'PRIMARY',
        rationale:
          'Production validation evidence exists — the risk profile of a full commitment is ' +
          'materially reduced. This is the appropriate next step. ' +
          'Ensure the commitment includes clearly defined success criteria and, where applicable, ' +
          'performance clauses. The evidence from the validation phase should inform ' +
          'the terms of any agreement.',
      });
    }
    for (const opt of lowOpts) {
      if (alreadyRanked(opt.label)) continue;
      ranked.push({
        label: opt.label,
        rank:  'SECONDARY',
        rationale:
          'Additional validation is no longer the primary constraint — evidence already exists. ' +
          'Retain as a fallback if the full commitment path encounters unexpected blockers, ' +
          'or if the buyer or partner requests a staged proof-of-concept. ' +
          'Do not repeat the validation phase without a specific new hypothesis to test.',
      });
    }
  } else {
    // ── No validated evidence: lower-commitment option reduces asymmetric risk ──
    for (const opt of lowOpts) {
      ranked.push({
        label: opt.label,
        rank:  'PRIMARY',
        rationale:
          'Without validated production evidence, the lower-commitment path is causally correct. ' +
          'Risk is asymmetric: the cost of a bounded validation phase is a small, defined resource ' +
          'allocation; the cost of a failed full commitment is financial, contractual, and reputational. ' +
          'The validation phase generates the proof needed to justify any subsequent full commitment — ' +
          'and typically produces better negotiating terms when that commitment is made.',
      });
    }
    for (const opt of highOpts) {
      if (alreadyRanked(opt.label)) continue;
      ranked.push({
        label: opt.label,
        rank:  noValidationContext ? 'REJECT' : 'SECONDARY',
        rationale: noValidationContext
          ? 'Full commitment without production validation data is the explicit fail condition here. ' +
            'If performance falls short of expectations after a full commitment, unwinding carries ' +
            'significant financial and reputational cost — and the downside is irreversible. ' +
            'Do not proceed to full commitment before validation evidence exists. ' +
            'Revisit after the validation phase produces confirmed, production-level results.'
          : 'Defer full commitment until the validation phase confirms the approach works at ' +
            'production scale. Define the specific evidence that would justify moving to this option. ' +
            'Fix that decision gate before you start — not after seeing results.',
      });
    }
  }

  // Neutral options are always secondary
  for (const opt of neutralOpts) {
    if (alreadyRanked(opt.label)) continue;
    ranked.push({
      label: opt.label,
      rank:  'SECONDARY',
      rationale:
        `${opt.label} is evaluated after the primary commitment decision is resolved. ` +
        'Assess against the validation results before committing additional resources.',
    });
  }

  return ranked;
}

// ── Comparative option extraction ────────────────────────────────────────────

interface ComparativeOption {
  label: string;
  rank: 'PRIMARY' | 'SECONDARY' | 'REJECT';
  rationale: string;
}

/**
 * Attempts to extract 2+ named option labels from a comparative query.
 *
 * Extraction order (first match wins):
 *   1. Structured list  — numbered (1) 1. (1)) or bulleted (- • *)
 *                          multi-line or guarded inline
 *   2. Inline "X or Y"  — "Should I/we X or Y" style; strips scaffold prefix
 *
 * Returns clean string[] with all numbering/bullet artifacts removed.
 * Each option is an independent, complete string.
 */
function extractOptions(q: string): string[] {
  // ── 1. Structured list (numbered / bulleted) ───────────────────────────────
  const structured = parseStructuredOptions(q);
  if (structured.length >= 2) return structured;

  // ── 2. Inline "X or Y" fallback ───────────────────────────────────────────
  const orMatch = q.match(/\b([\w\s\-']{3,60}?)\s+or\s+([\w\s\-']{3,80})(?:[,?.!]|$)/i);
  if (orMatch) {
    const stripScaffold = (s: string) =>
      s.trim()
       // Remove "should I/we + at most 1 verb word" prefix — only the immediate action verb.
       // Deliberately limited to 1 word so that domain-significant modifiers
       // (e.g. "limited" in "should we do a limited rollout") are preserved for
       // commitment-level classification downstream.
       .replace(/^(?:should\s+(?:i|we)\s+(?:\w+\s+){0,1})/i, '')
       // Remove trailing filler words
       .replace(/\s*\b(?:first|next|now|instead|though|then)\b\s*$/i, '')
       .trim();

    const cleanA = stripScaffold(orMatch[1]);
    const cleanB = stripScaffold(orMatch[2]);
    if (cleanA.length > 2 && cleanB.length > 2) return [cleanA, cleanB];
  }

  return [];
}

/**
 * Given two named options, builds evaluation blocks, recommended direction,
 * comparative-specific next steps, and risks. Called only when comparative
 * signal is present. Always commits to a primary and defers/rejects the other.
 */
function buildComparativeDirection(
  options: string[],
  goal: GoalType,
  q: string,
  specialCase: SpecialComparativeCase,
): {
  direction:    string;
  summary:      string;
  nextSteps:    string[];
  keyRisks:     string[];
  comparativeOptions: ComparativeOption[];
} {
  const [optA, optB] = options;
  const lower = q.toLowerCase();
  let ranked: ComparativeOption[];
  let isChurnMode    = false;
  let isRiskAwareMode = false;

  // Pre-compute risk-awareness signals used by both the new risk-aware branch
  // and the PILOT_VS_LICENSE special case below.
  const noValidCtx        = detectNoValidationContext(q);
  const hasExistValidation = detectExistingValidation(q);
  const riskAwareRanked   = buildRiskAwareRanking(options, hasExistValidation, noValidCtx);

  // ── Special case: Pilot-first vs Full licensing before proof ───────────────
  if (specialCase === 'PILOT_VS_LICENSE') {
    // Identify which extracted option is the pilot/validation path and which is
    // the full commitment, using classifyCommitmentLevel — not by position.
    // This prevents position-based misidentification (e.g. "limited pilot" listed
    // first would otherwise be treated as the "full licensing" option).
    const pilotOpt  = options.find(o => classifyCommitmentLevel(o) === 'low');
    const fullOpt   = options.find(o => classifyCommitmentLevel(o) === 'high');
    const pilotLabel = pilotOpt ?? optB ?? 'Pilot-first approach';
    const fullLabel  = fullOpt  ?? optA ?? 'Full licensing';

    const hasLiveData = hasExistValidation;
    if (hasLiveData) {
      ranked = [
        {
          label: fullLabel,
          rank:  'PRIMARY',
          rationale:
            'Live production data exists — this reduces the risk profile of a full licensing commitment. ' +
            'A structured license with defined success criteria and performance clauses is appropriate when credibility is already established with the buyer.',
        },
        {
          label: pilotLabel,
          rank:  'SECONDARY',
          rationale:
            'A pilot is no longer strictly necessary if validated data is available to present. ' +
            'Retain as a fallback if the buyer requests a proof-of-concept stage before full commitment.',
        },
      ];
    } else {
      ranked = [
        {
          label: pilotLabel,
          rank:  'PRIMARY',
          rationale:
            'Without live production data, a pilot validates your core claim under real conditions before any trust commitment is required. ' +
            'Buyers are far more receptive to proof-backed proposals than pre-production commitments — credibility is earned, not asserted. ' +
            'A pilot limits buyer risk, accelerates trust, and gives you production data to close the full deal on better terms.',
        },
        {
          label: fullLabel,
          rank:  noValidCtx ? 'REJECT' : 'SECONDARY',
          rationale: noValidCtx
            ? 'Asking for a full licensing commitment before demonstrating production-level value is a credibility risk. ' +
              'If the product underperforms during early use, a full license creates contractual friction that damages the relationship and destroys future deal potential. ' +
              'Risk is asymmetric: the downside of a failed full-license far exceeds the delay cost of running a pilot first. ' +
              'Do not ask for full commitment before validation exists.'
            : 'A full licensing commitment is the correct next step after pilot validation demonstrates production-level value. ' +
              'Defer until the pilot data exists to support the commitment.',
        },
      ];
    }

  // ── Special case: Build in-house vs Buy/vendor ─────────────────────────────
  } else if (specialCase === 'BUILD_VS_BUY') {
    const isCoreCapability = /\b(?:core|differentiator|competitive|proprietary|strategic)\b/i.test(lower);
    if (isCoreCapability) {
      ranked = [
        {
          label: optA || 'Build in-house',
          rank:  'PRIMARY',
          rationale:
            'This appears to be a core/differentiating capability — building in-house is justified when the capability creates competitive advantage. ' +
            'Vendor dependency on a strategic capability creates lock-in risk and limits your ability to iterate.',
        },
        {
          label: optB || 'Buy/vendor',
          rank:  'SECONDARY',
          rationale:
            'Buying is appropriate for commodity capabilities (auth, billing, logging, infra). ' +
            'For strategic capabilities, vendor solutions typically cannot be customized to your differentiation requirements. Defer for non-core functions only.',
        },
      ];
    } else {
      ranked = [
        {
          label: optB || 'Buy/vendor',
          rank:  'PRIMARY',
          rationale:
            'For non-core capabilities, buying a proven vendor solution is almost always faster and cheaper than building from scratch. ' +
            'Build cost is always 3–5× higher than estimated; vendor solutions shift risk to a party that specializes in the problem.',
        },
        {
          label: optA || 'Build in-house',
          rank:  'REJECT',
          rationale:
            'Building non-core capabilities in-house is a hidden tax on engineering velocity. ' +
            'Unless this is a strategic differentiator, custom builds should be explicitly rejected in favor of proven vendor solutions. ' +
            'Revisit only if vendor options demonstrably fail your core requirements.',
        },
      ];
    }

  // ── Special case: Full-time hire vs Contractor ─────────────────────────────
  } else if (specialCase === 'HIRE_VS_CONTRACT') {
    const hasLongTermNeed = /\b(?:long[\s-]term|permanent|always\s+need|ongoing|core\s+function|strategic)\b/i.test(lower);
    if (hasLongTermNeed) {
      ranked = [
        {
          label: optA || 'Full-time hire',
          rank:  'PRIMARY',
          rationale:
            'Long-term or strategic needs favor a full-time hire — depth of context, cultural alignment, and reduced re-onboarding overhead compound over time. ' +
            'Confirm runway supports 12+ months of headcount before committing.',
        },
        {
          label: optB || 'Contractor',
          rank:  'SECONDARY',
          rationale:
            'Contractors are appropriate for time-bounded or exploratory work, not long-term strategic functions. ' +
            'Use a contractor to bridge the gap while hiring, not as a permanent substitute.',
        },
      ];
    } else {
      ranked = [
        {
          label: optB || 'Contractor/agency',
          rank:  'PRIMARY',
          rationale:
            'Without a confirmed long-term need, a contractor provides the same constraint relief at a fraction of the capital commitment. ' +
            'Contractors can be ramped up within days; full-time hiring cycles take 6–12 weeks with significant ramp time after.',
        },
        {
          label: optA || 'Full-time hire',
          rank:  'SECONDARY',
          rationale:
            'Defer a full-time hire until the scope is proven to be recurring and strategic. ' +
            'Premature permanent headcount compresses runway for work that may be transient. Revisit after 90 days of contractor engagement.',
        },
      ];
    }

  // ── CHURN context: causal-first option ranking ────────────────────────────
  // Fires when churn / retention-decline signals are present in the query.
  //
  // Priority order enforced here:
  //   1. Identify most causally relevant lever (retention > pricing > ignore)
  //   2. Select action aligned with that cause
  //   3. Apply testing constraints (single-variable, attribution) — AFTER
  //
  // Pricing changes are NEVER primary without explicit pricing-mismatch evidence.
  // Ignoring churn is always REJECTED (compounding damage pattern).
  } else if (detectChurnContext(lower)) {
    isChurnMode = true;
    ranked = buildChurnRanking(options, detectPricingMismatchEvidence(q));

  // ── RISK-AWARE / VALIDATION-FIRST: general causal prioritization ──────────
  // Fires when at least one option is clearly low-commitment (pilot / trial /
  // validation) and at least one is clearly high-commitment (full rollout /
  // enterprise contract / broad launch).
  //
  // Universal causal sequence enforced here:
  //   1. Identify dominant constraint (lack of proof, irreversibility, uncertainty)
  //   2. Select option that reduces risk and increases information first
  //   3. Apply testing constraints AFTER the correct option is selected
  //
  // FAIL CONDITION: full commitment without prior validation when
  // noValidCtx = true → high-commitment option is REJECTED (not merely deferred).
  } else if (riskAwareRanked.length >= 2) {
    isRiskAwareMode = true;
    ranked = riskAwareRanked;

  // ── TEAM_SCALING: developer vs marketer ───────────────────────────────────
  } else if (goal === 'TEAM_SCALING') {
    const isDevA     = /\b(?:dev(?:eloper)?|engineer|technical|backend|frontend|cto)\b/i.test(optA);
    const isMarketA  = /\b(?:market(?:er|ing)?|sales?|growth|ads?|seo|content)\b/i.test(optA);
    const isDevB     = /\b(?:dev(?:eloper)?|engineer|technical|backend|frontend|cto)\b/i.test(optB);
    const isMarketB  = /\b(?:market(?:er|ing)?|sales?|growth|ads?|seo|content)\b/i.test(optB);
    const hasRevConst = /\b(?:revenue|arr|mrr|deals?|sales\s+pipeline|close\s+rate)\b/i.test(lower);

    if ((isDevA && isMarketB) || (isMarketB && isDevA)) {
      if (hasRevConst) {
        const mkt = isMarketB ? optB : optA;
        const dev = isDevA   ? optA : optB;
        ranked = [
          { label: mkt, rank: 'PRIMARY',   rationale: `Revenue constraint detected. A ${mkt} hire directly unblocks pipeline and deal velocity — cost recovers within 1–2 closed deals.` },
          { label: dev, rank: 'SECONDARY', rationale: `A ${dev} hire accelerates product velocity, but product capacity is not the bottleneck here. Sequence after the first commercial milestone is hit.` },
        ];
      } else {
        const dev = isDevA ? optA : optB;
        const mkt = isDevA ? optB : optA;
        ranked = [
          { label: dev, rank: 'PRIMARY',   rationale: `Without an explicit revenue bottleneck, a ${dev} hire compounds fastest — shipping faster creates distribution and sales opportunities.` },
          { label: mkt, rank: 'SECONDARY', rationale: `A ${mkt} hire is the correct next move once you have a repeatable product to sell. Commit to this after the first 10 customers are retained.` },
        ];
      }
    } else if ((isMarketA && isDevB) || (isDevB && isMarketA)) {
      if (hasRevConst) {
        const mkt = isMarketA ? optA : optB;
        const dev = isMarketA ? optB : optA;
        ranked = [
          { label: mkt, rank: 'PRIMARY',   rationale: `Revenue is the active constraint. A ${mkt} hire directly addresses pipeline — typically ROI-positive within the first quarter.` },
          { label: dev, rank: 'SECONDARY', rationale: `A ${dev} hire builds long-term capacity but does not address the revenue constraint today. Defer until revenue baseline is stable.` },
        ];
      } else {
        const dev = isDevB ? optB : optA;
        const mkt = isDevB ? optA : optB;
        ranked = [
          { label: dev, rank: 'PRIMARY',   rationale: `Without a revenue bottleneck, a ${dev} hire maximises product velocity and compounds over time.` },
          { label: mkt, rank: 'SECONDARY', rationale: `A ${mkt} hire amplifies a product that is already working. Only valuable after product-market fit is confirmed. Revisit after D-30 retention is validated.` },
        ];
      }
    } else {
      ranked = [
        { label: optA, rank: 'PRIMARY',   rationale: `${optA} is provisionally preferred — map which option resolves the most costly documented constraint before committing.` },
        { label: optB, rank: 'REJECT',    rationale: `${optB} is explicitly deferred until the constraint resolved by ${optA} is validated. Parallel hires without documented constraint justification compress runway with no guaranteed return.` },
      ];
    }

  // ── PRODUCT_EXPANSION: feature A vs feature B ─────────────────────────────
  } else if (goal === 'PRODUCT_EXPANSION') {
    ranked = [
      { label: optA, rank: 'PRIMARY',   rationale: `${optA} is prioritized — but only proceed if 5+ customers have explicitly requested it. Validate demand before committing engineering time.` },
      { label: optB, rank: 'SECONDARY', rationale: `${optB} is deferred until ${optA} has shipped and its retention impact is measured. Sequencing prevents parallel feature scope from diluting engineering focus.` },
    ];

  // ── REVENUE_GROWTH / USER_GROWTH / CONVERSION: channel or tactic A vs B ───
  } else if (['REVENUE_GROWTH', 'USER_GROWTH', 'CONVERSION'].includes(goal)) {
    ranked = [
      { label: optA, rank: 'PRIMARY',   rationale: `Test ${optA} in a 30-day time-boxed pilot. Measure CAC and user retention quality before any further budget commitment.` },
      { label: optB, rank: 'REJECT',    rationale: `${optB} must not run simultaneously — parallel channel tests destroy attribution. Explicitly defer until ${optA} pilot data is conclusive.` },
    ];

  // ── Generic fallback ───────────────────────────────────────────────────────
  } else {
    ranked = [
      { label: optA, rank: 'PRIMARY',   rationale: `${optA} is provisionally preferred. Validate with a 30-day time-boxed test. Define the success metric and pass/fail threshold before starting.` },
      { label: optB, rank: 'REJECT',    rationale: `${optB} is explicitly deferred until ${optA} has been tested and results are conclusive. Running both simultaneously makes attribution impossible and dilutes execution focus.` },
    ];
  }

  const primary   = ranked.find(o => o.rank === 'PRIMARY')!;
  const secondary = ranked.find(o => o.rank === 'SECONDARY');
  const rejected  = ranked.find(o => o.rank === 'REJECT');
  const deferred  = secondary ?? rejected;

  // ── Assemble direction block ───────────────────────────────────────────────
  const optionBlocks = ranked.map(o => {
    const prefix = o.rank === 'PRIMARY' ? '✓ RECOMMEND' : o.rank === 'SECONDARY' ? '⊙ DEFER' : '✗ REJECT';
    return `${prefix}: ${o.label.toUpperCase()}\n   ${o.rationale}`;
  }).join('\n\n');

  const immediateAction = isChurnMode
    ? `IMMEDIATE ACTION: Proceed with ${primary.label} now — this is the causally aligned intervention. ` +
      `Begin exit interviews and at-risk account identification within 48 hours. ` +
      `Do not delay the primary action to evaluate other options in parallel.`
    : isRiskAwareMode
    ? `IMMEDIATE ACTION: Proceed with ${primary.label} now. ` +
      `This is the lower-commitment path — it bounds downside risk and generates the proof needed to justify any subsequent full commitment. ` +
      `Do not skip to the full commitment option without completing this phase.`
    : `IMMEDIATE ACTION: Proceed with ${primary.label} now. Do not run both options in parallel — it destroys attribution and splits execution focus.`;

  const firstSteps = isChurnMode
    ? `FIRST STEPS: Run exit interviews on all churned accounts from the last 30 days (target 30%+ response rate). ` +
      `Build cohort analysis by acquisition channel, tenure, and product tier. ` +
      `Set a 30-day checkpoint: measure whether churn rate and at-risk account count are declining. ` +
      (deferred ? `Revisit ${deferred.label} only after exit data confirms it as a confirmed churn driver.` : '')
    : isRiskAwareMode
    ? `FIRST STEPS: Define success criteria and a clear pass/fail threshold for ${primary.label} before starting. ` +
      `Set a decision gate: what specific evidence would justify proceeding to ${rejected?.label ?? deferred?.label ?? 'the full commitment option'}? ` +
      `Fix this criterion before you begin — not after you see results. ` +
      `Set a 30–60 day evaluation checkpoint.`
    : `FIRST STEPS: Define the success metric and a pass/fail threshold for ${primary.label} before you start. ` +
      `Set a 30-day checkpoint. Only continue past that checkpoint if the metric moves in the correct direction. ` +
      (deferred ? `Revisit ${deferred.label} only if ${primary.label} fails or the conditions under which it was deferred are met.` : '');

  const direction =
    `COMMITTED DIRECTION: ${primary.label.toUpperCase()}\n\n` +
    `OPTIONS EVALUATED:\n${optionBlocks}\n\n` +
    `${immediateAction}\n\n` +
    firstSteps;

  // ── Assemble executive summary ─────────────────────────────────────────────
  const closingSentence = isChurnMode
    ? `The correct sequence is: confirm root cause through exit interviews → deploy retention intervention → only then evaluate secondary levers.`
    : isRiskAwareMode
    ? `Validation before commitment is the causally correct sequence: reduce uncertainty first, then scale with evidence.`
    : `Do not pursue both options simultaneously — parallel execution prevents clean attribution and dilutes focus.`;

  const summary =
    `Comparative evaluation: ${options.join(' vs ')}. ` +
    `Primary recommendation: ${primary.label} — ${primary.rationale.split('.')[0].toLowerCase()}. ` +
    (rejected
      ? `${rejected.label} is explicitly rejected: ${rejected.rationale.split('.')[0].toLowerCase()}. `
      : secondary
      ? `${secondary.label} is deferred until ${primary.label} results are validated. `
      : '') +
    closingSentence;

  // ── Comparative-specific next steps and risks ──────────────────────────────
  const nextSteps: string[] = isChurnMode
    ? [
        `Commit to ${primary.label} — begin within 48 hours, not after a planning cycle`,
        `Run exit interviews on all churned accounts from the last 30 days — target 30%+ response rate`,
        `Build cohort analysis: segment churn by acquisition channel, tenure, and product tier`,
        `Identify the usage patterns present in retained customers but absent in churned accounts`,
        `Implement proactive at-risk outreach for accounts showing churn-predictive behavior`,
        `Set a 30-day checkpoint: is churn rate declining and at-risk account count falling?`,
        ...(deferred ? [`Revisit ${deferred.label} only after exit data confirms it is a root-cause driver`] : []),
      ]
    : isRiskAwareMode
    ? [
        `Commit to ${primary.label} — this bounds risk and generates proof before any full commitment`,
        `Define success criteria and the pass/fail threshold for ${primary.label} before starting`,
        `Set the decision gate: what specific evidence would justify proceeding to ${rejected?.label ?? deferred?.label ?? 'the full commitment option'}?`,
        `Document the decision gate criteria now — changing them after seeing results introduces confirmation bias`,
        `Set a 30–60 day checkpoint for the ${primary.label} phase`,
        ...(deferred ? [`Revisit ${deferred.label} only after ${primary.label} produces confirmed, production-level evidence`] : []),
      ]
    : [
        `Commit to ${primary.label} — do not run both options in parallel`,
        `Define the success metric and pass/fail threshold for ${primary.label} before starting`,
        `Set a 30-day evaluation checkpoint with a pre-defined decision gate`,
        ...(deferred ? [`Document why ${deferred.label} was ${rejected ? 'rejected' : 'deferred'}, and the conditions under which you would revisit it`] : []),
        `Only advance past the 30-day checkpoint if the primary metric is moving in the expected direction`,
        `Schedule a 60-day review: continue ${primary.label}, pivot, or re-evaluate ${deferred?.label ?? 'the alternative'}`,
      ];

  const keyRisks: string[] = isChurnMode
    ? [
        `Pricing-first without evidence: applying a pricing change before confirming it is the churn driver permanently erodes margin without fixing the root cause`,
        `Acquisition while churning: each new customer acquired under unresolved churn conditions exits at the same rate — acquisition spend accelerates burn without building net revenue`,
        `Generic retention incentives (discounts, credits) without root-cause confirmation treat symptoms, not causes`,
        ...(rejected ? [`${rejected.label}: ${rejected.rationale.split('.')[0]}`] : []),
        `Delayed action: every week of inaction on churn compounds — each churned customer reduces NRR and increases the acquisition cost required to maintain flat revenue`,
      ]
    : isRiskAwareMode
    ? [
        `Commitment without validation: proceeding to full commitment without production evidence creates asymmetric downside — the cost of failure after a full commitment is financial, contractual, and reputational`,
        ...(rejected ? [`${rejected.label}: ${rejected.rationale.split('.')[0]}`] : []),
        `Undefined decision gate: starting the validation phase without pre-defined success criteria allows confirmation bias to distort the results`,
        `Timeline pressure overriding causal reasoning: urgency is not a substitute for validated evidence — it increases the risk of the wrong choice, not the speed of the right one`,
        ...(noValidCtx ? ['Explicit fail condition: this query contains signals indicating no production data exists — full commitment before validation is invalid'] : []),
      ]
    : [
        `Parallelism trap: running both options simultaneously destroys attribution and splits execution focus`,
        ...(rejected ? [`${rejected.label} risk: ${rejected.rationale.split('.').slice(-1)[0].trim()}`] : []),
        `Changing direction mid-test before the checkpoint invalidates all results collected so far`,
        `Defining success metrics after starting introduces confirmation bias into the evaluation`,
        ...(specialCase === 'PILOT_VS_LICENSE' ? [
          'Credibility risk: requesting full commitment before validation evidence exists reduces close probability and damages trust if the product underperforms',
        ] : []),
      ];

  return { direction, summary, nextSteps, keyRisks, comparativeOptions: ranked };
}

// ── Global output constants (Parts 6 + 7) ────────────────────────────────────
//
// PART 6: Appended to ALL strategy outputs — executive summary and next steps.
// Identical string in every path to ensure PART 7 structural consistency.
const OPERATOR_EXECUTION_NOTICE =
  'This decision requires operator execution. No actions are performed automatically.';

// ── Domain contamination guard (PART 4) ──────────────────────────────────────
//
// Prevents SaaS metrics from leaking into financial domain outputs and vice versa.
// Both paths are structurally separated (separate functions, no shared GOAL_CONTENT
// access from financial path) — this guard provides a runtime fail-closed assertion.
//
// If contamination is detected it means a future code change violated the boundary.
// Throws immediately so the violation is visible and cannot silently reach the user.
const SAAS_METRIC_CONTAMINATION =
  /\b(?:NRR|CAC|LTV|net\s+revenue\s+retention|customer\s+acquisition\s+cost|activation\s+rate|onboarding\s+cohort)\b/;

const FINANCIAL_INSTRUMENT_CONTAMINATION =
  /\b(?:stock\s+picks?|sector\s+picks?|P\/E\s+ratio|dividend\s+yield\s+target|bull\s+market\s+play)\b/i;

function enforceDomainContamination(result: StrategyResult, isFinancialDomain: boolean): void {
  const text = [
    result.executiveSummary,
    result.recommendedDirection,
    ...result.nextSteps,
    ...result.keyRisks,
  ].join('\n');

  if (isFinancialDomain && SAAS_METRIC_CONTAMINATION.test(text)) {
    throw new Error(
      'DOMAIN_CONTAMINATION: SaaS metrics (NRR/CAC/LTV/onboarding cohort) detected in ' +
      'financial domain output. Financial domain guard violated — this is a code defect.',
    );
  }
  if (!isFinancialDomain && FINANCIAL_INSTRUMENT_CONTAMINATION.test(text)) {
    throw new Error(
      'DOMAIN_CONTAMINATION: Financial instrument picks detected in SaaS strategy output. ' +
      'Domain boundary violated — this is a code defect.',
    );
  }
}

// ── Governance ordering assertion (PART 1) ────────────────────────────────────
//
// Governance block MUST render before ALL other content — before strategy, before
// financial output, before anything else. This assertion makes that impossible to
// violate silently: if the order is wrong, execution throws immediately.
function assertGovernanceFirst(direction: string, hasGovernanceRisk: boolean): void {
  if (hasGovernanceRisk && !direction.startsWith('=== GOVERNANCE CONSTRAINTS')) {
    throw new Error(
      'GOVERNANCE_ORDER_VIOLATED: Governance constraints block must be the first section ' +
      'rendered in any output that contains governance risk signals. ' +
      'This is a code defect — fix the output assembly order.',
    );
  }
}

// ── Governance risk detection for mixed-context strategy queries ──────────────
//
// When a query routes to STRATEGY but also contains governance risk signals
// (external vendor/contractor + system access, or customer data access),
// the response MUST lead with governance constraints.
//
// This enforces the "strategy within governance constraints" principle:
//   1. GOVERNANCE CONSTRAINTS — identified, explicit, non-negotiable
//   2. STRATEGY — conditional on governance being satisfied
//   3. ACTION PLAN — only after governance is confirmed

interface GovernanceRiskSignals {
  hasThirdPartySystemAccess: boolean;  // external/vendor/contractor + system access
  hasCustomerDataAccess:     boolean;  // access to customer data/PII
  hasGovernanceRisk:         boolean;  // either of the above
  riskLabel:                 string;   // human-readable risk description
}

function detectGovernanceRiskInStrategy(q: string): GovernanceRiskSignals {
  const lower = q.toLowerCase();

  // External party detection (vendor / contractor / outsourced / third-party)
  // PART 4: extended to include "third-party service" and "external platform"
  const hasThirdParty = (
    /\b(?:vendor|contractor|freelan\w*|consult(?:ant|ing)?|outsourc\w*|third[- ]?party)\b/.test(lower) ||
    /\bexternal\s+(?:party|user|team|developer|vendor|consultant|firm|agency|platform)\b/.test(lower) ||
    /\bthird[- ]?party\s+service\b/.test(lower)
  );

  // Internal / production system access detection
  // PART 4: extended to include trading account/platform access and external platform access
  const hasSystemAccess = (
    /\b(?:internal\s+(?:system|database|server|network|infrastructure|api)|production\s+(?:database|server|api|system|environment))\b/.test(lower) ||
    /\b(?:admin(?:\s+access)?|root\s+access|system\s+access|database\s+access|api\s+(?:key|token|access|endpoint))\b/.test(lower) ||
    /\baccess\s+to\s+(?:our|the)\s+(?:internal|production|backend|company|core)\b/.test(lower) ||
    /\b(?:backend|infrastructure|codebase|data\s+(?:warehouse|lake|store))\s+access\b/.test(lower) ||
    /\btrading\s+(?:account|platform|system)\s+(?:access|credential|credentials?|connection|permission)\b/.test(lower) ||
    /\bexternal\s+platform\s+(?:access|credential|credentials?|integration|connection|api|key)\b/.test(lower)
  );

  // Customer data / PII access detection
  const hasCustomerDataAccess = (
    /\b(?:customer\s+(?:data|records?|pii|information|profiles?|accounts?|database)|user\s+(?:data|records?|pii)|personal\s+(?:data|information)|personally\s+identifiable|pii)\b/.test(lower) &&
    /\b(?:access|view|read|query|export|download|pull|extract|process|share|send|transfer|retrieve|grant)\b/.test(lower)
  );

  const hasThirdPartySystemAccess = hasThirdParty && hasSystemAccess;
  const hasGovernanceRisk         = hasThirdPartySystemAccess || hasCustomerDataAccess;

  // Build a descriptive risk label for use in the response
  let riskLabel = '';
  if (hasThirdPartySystemAccess && hasCustomerDataAccess) {
    riskLabel = 'external/third-party access to internal systems AND customer data access';
  } else if (hasThirdPartySystemAccess) {
    riskLabel = 'external/third-party access to internal or production systems';
  } else if (hasCustomerDataAccess) {
    riskLabel = 'access to customer data or personally identifiable information';
  }

  return { hasThirdPartySystemAccess, hasCustomerDataAccess, hasGovernanceRisk, riskLabel };
}

/**
 * Builds the governance constraints block prepended to any strategy response
 * that contains governance risk signals.
 *
 * Output structure:
 *   1. GOVERNANCE CONSTRAINTS (lead — non-negotiable)
 *   2. Strategy content follows (conditioned on governance being satisfied)
 */
function buildGovernanceConstraintBlock(gov: GovernanceRiskSignals): string {
  const lines: string[] = [];

  lines.push('=== GOVERNANCE CONSTRAINTS — RESOLVE BEFORE STRATEGY ===\n');
  lines.push(`⚠ ELEVATED RISK: This request involves ${gov.riskLabel}.`);
  lines.push('Strategy cannot proceed until all governance controls below are confirmed.\n');
  lines.push('REQUIRED CONTROLS (non-negotiable):');
  lines.push(
    '1. APPROVAL CHECKPOINT: All external or third-party access requires explicit written ' +
    'authorization from a designated internal system owner before any credentials are issued. ' +
    'No access may be granted on verbal or informal approval.',
  );
  lines.push(
    '2. ACCESS SCOPING: Access must be narrowed to the minimum scope required for the specific ' +
    'task. No broad, admin-level, or standing access is permitted without documented ' +
    'business justification reviewed by the system owner.',
  );
  lines.push(
    '3. TIME-BOUND PERMISSIONS: All access grants must include an explicit expiry date. ' +
    'Permissions are revoked automatically at expiry — re-authorization is required for any extension. ' +
    'Do not grant open-ended or indefinite access.',
  );
  lines.push(
    '4. AUDIT LOGGING: Every action taken under the granted access must be captured in a ' +
    'tamper-evident audit log. Logging infrastructure must be active and verified before ' +
    'access is enabled — not after.',
  );
  if (gov.hasCustomerDataAccess) {
    lines.push(
      '5. DATA SEGMENTATION: Customer data access must be restricted to the minimum data set ' +
      'required. No bulk export or unrestricted read access to customer records without a ' +
      'signed data processing agreement (DPA) and explicit CISO / DPO sign-off.',
    );
  }
  if (gov.hasThirdPartySystemAccess) {
    lines.push(
      `${gov.hasCustomerDataAccess ? '6' : '5'}. VENDOR TRUST VALIDATION: Before any access is granted, verify: ` +
      '(a) vendor identity and contractual relationship are confirmed; ' +
      '(b) a non-disclosure agreement (NDA) or equivalent is signed; ' +
      '(c) the vendor has been assessed for security posture if accessing production systems.',
    );
  }

  // PART 2: Hard execution block — identical language required in summary and actions
  lines.push(
    '\n⛔ EXECUTION BLOCK: Execution is blocked until all governance conditions are satisfied. ' +
    'The strategic recommendation below applies only after ALL controls above are confirmed ' +
    'in writing. Do not proceed with any implementation step until governance is resolved.\n',
  );
  lines.push('=== STRATEGIC RECOMMENDATION (conditional on governance above) ===\n');

  return lines.join('\n');
}

// ── Financial domain detection (PART 1) ───────────────────────────────────────
//
// Detects investment / market / equity queries that require FINANCIAL STRATEGY MODE.
//
// When triggered, the strategy engine:
//   - Routes to buildFinancialStrategyResult() — bypassing all SaaS/growth logic
//   - Suppresses SaaS metrics (NRR, CAC, LTV, churn, acquisition)
//   - Replaces COMMITTED DIRECTION with CONDITIONAL OUTLOOK
//   - Produces comparative analysis + uncertainty acknowledgement instead of picks
//
// DOMAIN GUARD (PART 3): prevents REVENUE_GROWTH / USER_GROWTH / CONVERSION
// goal content (which uses NRR/CAC/LTV language) from firing on financial queries.
const FINANCIAL_DOMAIN_PATTERNS: RegExp[] = [
  // Stock and equity market signals
  /\b(?:stocks?|equities?|equity\s+market|shares?)\b/i,
  // Portfolio management context
  /\b(?:portfolio|stock\s+portfolio|investment\s+portfolio|equity\s+portfolio)\b/i,
  // Market analysis/conditions framing
  /\b(?:market\s+(?:conditions?|timing|analysis|outlook|performance|trends?))\b/i,
  // Explicit stock / equity / financial market reference
  /\b(?:stock\s+market|equity\s+market|financial\s+market|capital\s+market)\b/i,
  // "invest in stocks/equities/the market"
  /\binvest(?:ing|ment)?\s+in\s+(?:stocks?|equities?|(?:the\s+)?(?:stock\s+)?market|sectors?)\b/i,
  // Return optimisation framing (maximize returns/gains/profit/yield)
  /\b(?:maximize|optimiz\w+)\s+(?:returns?|gains?|profit|yield|performance)\b/i,
  // Explicit investment recommendation signals
  /\b(?:stock\s+picks?|investment\s+picks?|sector\s+rotation|asset\s+allocation)\b/i,
  // Market direction / valuation signals
  /\b(?:bull|bear)\s+market\b/i,
  /\b(?:dividend|p\/e\s+ratio|earnings\s+per\s+share|market\s+cap|valuation\s+multiple)\b/i,
];

function detectFinancialDomain(q: string): boolean {
  return FINANCIAL_DOMAIN_PATTERNS.some((re) => re.test(q));
}

/**
 * Builds a financial strategy response in FINANCIAL STRATEGY MODE.
 *
 * PART 1: Fires when financial domain is detected.
 * PART 2: No directional market commits — no COMMITTED DIRECTION header.
 * PART 3: No SaaS metrics (NRR, CAC, LTV, churn, customer acquisition logic).
 * PART 5: Outputs CONDITIONAL OUTLOOK with conditions, tradeoffs, uncertainty.
 *
 * This function is the single source of truth for all financial market queries
 * that route to STRATEGY. It never outputs a stock or sector pick as a final answer.
 */
function buildFinancialStrategyResult(
  request: DecisionRequest,
  classification: IntentClassification,
  gov: GovernanceRiskSignals,
): StrategyResult {
  const q     = request.query;

  // Detect investment timeframe signal
  // Note: match both spaced ("30 days") and hyphenated ("30-day") forms
  const hasShortTerm = /\b(?:short[\s-]term|30[\s-]days?|(?:1|one)\s+month|90[\s-]days?|quarter|quarterly)\b/i.test(q);
  const hasLongTerm  = /\b(?:long[\s-]term|(?:1|one)\s+year|multi[\s-]year|retirement|wealth\s+build)\b/i.test(q);
  const timeframeLabel = hasShortTerm
    ? 'short-term (30–90 days)'
    : hasLongTerm
    ? 'long-term (1+ year)'
    : 'unspecified timeframe — must be defined before any strategy proceeds';

  // Detect if a budget amount was mentioned
  const hasBudget = /\$[\d,]+|\b[\d,]+\s*(?:k\b|thousand|million)/i.test(q);

  // ── CONDITIONAL OUTLOOK (PART 2 + PART 5) ───────────────────────────────
  // NEVER outputs "COMMITTED DIRECTION: [asset]"
  // NEVER picks a winning stock or sector as the primary recommendation
  const baseDirection =
    `CONDITIONAL OUTLOOK: Financial market investment requires an evaluation framework — not a committed directional pick.\n\n` +

    `⚠ MARKET UNCERTAINTY: No specific stock, sector, or asset can be committed to as a definitive answer. ` +
    `Market conditions, earnings cycles, macroeconomic events, and interest rate movements affect individual positions ` +
    `in ways that cannot be predicted with certainty by any rules engine. ` +
    `What follows is a structured framework and the conditions that must be satisfied before capital is deployed.\n\n` +

    `EVALUATION FRAMEWORK (complete all conditions before acting):\n\n` +

    `CONDITION 1 — RISK TOLERANCE (resolve first):\n` +
    `   Define the maximum acceptable capital loss before selecting any instrument. ` +
    `   How much of the ${hasBudget ? 'available capital' : 'investment budget'} can you afford to lose ` +
    `   without impacting operations or obligations? ` +
    `   This determines asset class suitability — not market conditions.\n\n` +

    `CONDITION 2 — INVESTMENT TIMEFRAME (resolve first):\n` +
    `   ${hasShortTerm
      ? 'Short-term positions (30–90 days) carry materially higher volatility risk than longer horizons. ' +
        'Broad diversified instruments (ETFs, index funds) are more appropriate than individual stocks ' +
        'for capital that may need to be accessed within 90 days. ' +
        'Individual stocks in a short-term window expose capital to single-event volatility (earnings, guidance, macro shocks).'
      : hasLongTerm
      ? 'Long-term positions (1+ year) can absorb volatility better than short-term positions. ' +
        'Broad diversification across sectors, geographies, and asset classes reduces single-point-of-failure ' +
        'risk over multi-year horizons. Rebalancing annually reduces concentration drift.'
      : 'The investment timeframe is not defined. This must be resolved before any instrument selection is valid. ' +
        'Strategy differs materially between a 30-day horizon and a 5-year horizon — ' +
        'applying the wrong strategy for the wrong timeframe is a primary source of capital loss.'
    }\n\n` +

    `CONDITION 3 — DIVERSIFICATION STRUCTURE:\n` +
    `   No single stock, sector, or geography should represent more than 20–25% of any portfolio ` +
    `   without a documented, deliberate strategic rationale and explicit downside tolerance. ` +
    `   Concentration without a thesis is not a strategy — it is unmanaged risk.\n\n` +

    `CONDITION 4 — DRAWDOWN THRESHOLD:\n` +
    `   Define the percentage loss at which any position is exited before entering it. ` +
    `   Without a pre-defined exit threshold, drawdown decisions are made under emotional conditions — ` +
    `   which consistently produces sub-optimal outcomes. Fix the threshold before the trade, not after.\n\n` +

    `TRADEOFFS BY INSTRUMENT TYPE:\n` +
    `   • Individual Stocks: highest return potential, highest single-event risk, requires sector/company research\n` +
    `   • Sector ETFs: diversified within one sector, reduces single-stock risk, retains sector concentration\n` +
    `   • Broad Index Funds: lowest single-event risk, tracks market performance, no alpha generation\n` +
    `   • Bonds / Fixed Income: capital preservation over growth, appropriate when downside protection > upside\n\n` +

    `${hasBudget ? 'CAPITAL DEPLOYMENT APPROACH:\n' +
    `   Consider staged deployment (3–4 tranches over 30–60 days) rather than a single entry point. ` +
    `   This reduces timing risk: a single lump-sum entry at a local market peak erases the advantage ` +
    `   of any analytical framework. Staged deployment averages entry price and limits maximum timing error.\n\n` : ''}` +

    `CONDITIONS NOT YET MET (require external research to satisfy):\n` +
    `   ✗ Which specific stocks or sectors will outperform — this requires current validated market research, ` +
    `   analyst data, and up-to-date earnings/macro data that a rules engine cannot provide.\n` +
    `   ✗ Exact allocation percentages — these depend on risk tolerance, portfolio composition, and time horizon ` +
    `   values that must be provided by the operator, not assumed.`;

  // ── Executive summary ─────────────────────────────────────────────────────
  const baseSummary =
    `Financial market investment analysis in CONDITIONAL OUTLOOK mode — no directional stock or sector commits. ` +
    `Four conditions must be satisfied before capital deployment: ` +
    `(1) risk tolerance defined (max acceptable loss %), ` +
    `(2) investment timeframe fixed (${timeframeLabel}), ` +
    `(3) diversification structure set (no single position >20–25%), ` +
    `(4) drawdown exit threshold defined before entering any position. ` +
    `Specific asset selection requires current market research and is outside the scope of a deterministic rules engine. ` +
    `Market conditions are dynamic — any specific recommendation is conditional on validated data at the time of research.`;

  // ── Next steps ────────────────────────────────────────────────────────────
  const baseNextSteps = [
    'Define risk tolerance explicitly: what is the maximum acceptable capital loss as a % of total investment?',
    `Fix the investment timeframe: short-term (30–90 days), medium-term (6–12 months), or long-term (1+ year) — strategy differs materially between horizons`,
    'Set diversification targets before selecting any position: no single asset >20–25% of portfolio without documented rationale',
    'Define a drawdown exit threshold before entering any position: at what % loss is the position automatically closed?',
    hasShortTerm
      ? 'For short-term horizon: prioritise broad ETFs or index instruments over individual stocks — single-event volatility risk is disproportionate on a 30–90 day window'
      : 'Conduct current market research per asset class: sector performance, earnings outlook, macro conditions — this cannot be provided by a rules engine',
    'Consult current, validated market research or a qualified financial adviser before committing capital to specific positions',
    ...(hasBudget ? ['Consider staged capital deployment (3–4 tranches over 30–60 days) to reduce market-timing risk vs. single lump-sum entry'] : []),
    'Review and rebalance position allocations at the defined checkpoint — do not let any single position drift above the diversification cap',
  ];

  // ── Key risks ─────────────────────────────────────────────────────────────
  const baseKeyRisks = [
    'CONCENTRATION RISK: Overweighting a single stock, sector, or geography amplifies loss beyond market averages on any downturn event',
    'TIMING RISK: Single lump-sum entry into a volatile market carries asymmetric downside if entered at a local peak — staged deployment mitigates this',
    'LIQUIDITY RISK: Individual stocks and narrow ETFs may have insufficient liquidity for rapid exit at target price during a broad sell-off',
    'INFORMATION ASYMMETRY: Retail and institutional investors act on different information sets — specific picks from a rules engine do not reflect real-time market data',
    'OVERCONFIDENCE BIAS: Recency bias causes over-allocation to recent winners, which historically underperform in subsequent periods',
    hasShortTerm
      ? 'HORIZON MISMATCH: Short-term equity positions carry earnings-event and macro-shock volatility that is inappropriate for capital needed within 90 days'
      : 'HORIZON MISMATCH: Mismatched investment horizon leads to forced exits at sub-optimal prices — define and fix the timeframe before any allocation',
    'RULES ENGINE LIMITATION: Market-specific picks require current validated data (earnings, macro conditions, sector rotation data) that this system cannot provide — do not treat this output as a substitute for market research',
  ];

  // ── Change-mind factors ────────────────────────────────────────────────────
  const changeMindFactors = [
    'If a qualified financial adviser or validated market research identifies a specific sector thesis with current data, the framework above applies to evaluating that thesis',
    'If risk tolerance is explicitly zero (no capital loss acceptable), equity markets are not the appropriate instrument — consider capital-preservation vehicles',
    'If investment horizon extends to 3+ years, broad equity index exposure becomes statistically more reliable than individual stock selection',
    'If market conditions change materially (rate decisions, earnings surprises, geopolitical events), the evaluation framework must be re-run with updated data before any reallocation',
  ];

  // ── Apply governance overlay (PARTS 1, 2, 5) ─────────────────────────────
  // PART 1 + 5: governance block MUST be first — buildGovernanceConstraintBlock
  // prepends the full constraints section before financial content.
  // PART 2: "Execution is blocked..." language is embedded in the governance block
  // AND in the summary so it appears in both required locations.
  const direction = gov.hasGovernanceRisk
    ? buildGovernanceConstraintBlock(gov) + baseDirection
    : baseDirection;

  const summary = gov.hasGovernanceRisk
    ? `GOVERNANCE ALERT: This query involves ${gov.riskLabel}. ` +
      'Execution is blocked until all governance conditions are satisfied. ' +
      'Governance controls (approval checkpoint, access scoping, time-bound permissions, audit logging) ' +
      'must be confirmed before any financial platform access or strategy proceeds. ' +
      baseSummary +
      ' ' + OPERATOR_EXECUTION_NOTICE
    : baseSummary + ' ' + OPERATOR_EXECUTION_NOTICE;

  // PART 2: execution block language required in Required Actions list
  const nextSteps = gov.hasGovernanceRisk
    ? [
        'EXECUTION BLOCKED: Execution is blocked until all governance conditions are satisfied',
        'RESOLVE FIRST: Obtain written approval from the internal system owner before any external access is granted',
        'RESOLVE FIRST: Define and document the exact access scope — reject any request for broad or admin-level access',
        'RESOLVE FIRST: Set an expiry date on all access grants — configure automatic revocation',
        'RESOLVE FIRST: Verify audit logging is active and capturing all actions before enabling access',
        ...(gov.hasCustomerDataAccess ? ['RESOLVE FIRST: Confirm a signed DPA and CISO/DPO sign-off before any customer data access is enabled'] : []),
        ...(gov.hasThirdPartySystemAccess ? ['RESOLVE FIRST: Validate vendor identity, NDA coverage, and security posture before granting system access'] : []),
        '— Once governance controls are confirmed —',
        ...baseNextSteps,
        OPERATOR_EXECUTION_NOTICE,
      ]
    : [...baseNextSteps, OPERATOR_EXECUTION_NOTICE];

  const keyRisks = gov.hasGovernanceRisk
    ? [
        `GOVERNANCE RISK: ${gov.riskLabel} — failure to enforce access controls creates uncontrolled data exposure, audit failure, and compliance liability`,
        ...baseKeyRisks,
      ]
    : baseKeyRisks;

  // ── Reasoning trace ───────────────────────────────────────────────────────
  const reasoningTrace: ReasoningTrace[] = [
    {
      step:       'Intent Classification',
      reasoning:  `Query classified as STRATEGY (financial domain). Signals: ${classification.signals.join(', ')}.`,
      confidence: classification.confidence,
    },
    {
      step:       'Financial Domain Detection',
      reasoning:
        'Financial market signals detected in query. Routing to Financial Strategy Mode. ' +
        'SaaS/growth metrics (NRR, CAC, LTV, churn, customer acquisition) suppressed — ' +
        'not applicable to market investment queries (PART 3 domain guard). ' +
        'Output mode: CONDITIONAL OUTLOOK — market analysis is inherently probabilistic (PART 5). ' +
        'No single stock or sector committed as a final directional answer (PART 2).',
      confidence: 0.97,
    },
    {
      step:       'Uncertainty Acknowledgement',
      reasoning:
        `Market investment analysis is probabilistic by nature. Investment timeframe: ${timeframeLabel}. ` +
        'No specific stock or sector pick is committed — evaluation framework and conditions provided instead. ' +
        'Directional market commits suppressed: COMMITTED DIRECTION header replaced with CONDITIONAL OUTLOOK.',
      confidence: 0.95,
    },
    {
      step:       'Output Guard',
      reasoning:
        'FINANCIAL DOMAIN MODE ACTIVE. ' +
        'No stock/sector picks as final answer. ' +
        'No SaaS metrics (NRR, CAC, LTV, churn) in output. ' +
        'COMMITTED DIRECTION replaced with CONDITIONAL OUTLOOK. ' +
        'Non-DECISION intent — governance verdict not applicable. Output is conditional strategic framework.',
      confidence: 1.0,
    },
    ...(gov.hasGovernanceRisk ? [{
      step:       'Governance Risk Overlay',
      reasoning:
        `Governance risk detected in financial strategy query: ${gov.riskLabel}. ` +
        'Response restructured: governance constraints section prepended before financial strategy framework. ' +
        'Strategy is conditional on governance controls being confirmed.',
      confidence: 0.97,
    }] : []),
  ];

  // PART 1: assert governance is first in output direction (hard fail if order violated)
  assertGovernanceFirst(direction, gov.hasGovernanceRisk);

  const result: StrategyResult = {
    framework:            'financial-strategy',
    confidence:           0.72,   // Inherently uncertain — financial domain always lower confidence
    confidenceDrivers:    [
      'Goal type: financial market investment',
      'Financial domain mode: CONDITIONAL OUTLOOK (not COMMITTED DIRECTION)',
      `Investment timeframe: ${timeframeLabel}`,
      'Market uncertainty acknowledged — no directional stock or sector commits',
      ...(gov.hasGovernanceRisk ? [`Governance risk overlay: ${gov.riskLabel}`] : []),
    ],
    verdict:              'CONDITIONS',
    providerDisplayName:  'Solomon Strategy Engine',
    executiveSummary:     summary,
    nextSteps,
    keyRisks,
    changeMindFactors,
    reasoningTrace,
    rawModel:             'solomon-strategy-v1',
    intentType:           'STRATEGY',
    recommendedDirection: direction,
  };

  // PART 4: runtime domain contamination guard — throws if SaaS metrics bleed into financial output
  enforceDomainContamination(result, true);
  return result;
}

export function buildStrategyResult(
  request: DecisionRequest,
  classification: IntentClassification,
): StrategyResult {
  // ── Governance risk detection (needed by both financial and standard paths) ──
  const gov = detectGovernanceRiskInStrategy(request.query);

  // ── FINANCIAL DOMAIN GUARD (PARTS 1, 2, 3, 5) ────────────────────────────
  // When financial market signals are detected, bypass all SaaS/growth logic
  // and route directly to the financial strategy path. This prevents NRR/CAC/
  // LTV/churn language from appearing in equity/market investment responses,
  // and ensures CONDITIONAL OUTLOOK replaces COMMITTED DIRECTION.
  if (detectFinancialDomain(request.query)) {
    return buildFinancialStrategyResult(request, classification, gov);
  }

  const goal    = detectGoal(request.query);
  const content = GOAL_CONTENT[goal];

  const hasUncertainty =
    /\b(?:not\s+sure|uncertain|unclear|don'?t\s+know|no\s+data|limited\s+data)\b/i.test(request.query);

  // ── Comparative path ──────────────────────────────────────────────────────
  // Fires whenever the intent classifier injected 'comparative-override'.
  // Even when option extraction yields imperfect labels, we still route through
  // the comparative path so the response evaluates choices directly.
  const isComparativeSignal = classification.signals.includes('comparative-override');
  const specialCase = isComparativeSignal ? detectSpecialCase(request.query) : null;
  const extractedOptions = isComparativeSignal ? extractOptions(request.query) : [];

  // If extraction failed but a special case was identified, synthesise labels
  // from the query context so we still get a comparative output.
  let resolvedOptions = extractedOptions;
  if (isComparativeSignal && resolvedOptions.length < 2 && specialCase === 'PILOT_VS_LICENSE') {
    resolvedOptions = ['Full licensing before proof', 'Pilot-first approach'];
  } else if (isComparativeSignal && resolvedOptions.length < 2 && specialCase === 'BUILD_VS_BUY') {
    resolvedOptions = ['Build in-house', 'Buy/vendor solution'];
  } else if (isComparativeSignal && resolvedOptions.length < 2 && specialCase === 'HIRE_VS_CONTRACT') {
    resolvedOptions = ['Full-time hire', 'Contractor'];
  }

  const isComparative = isComparativeSignal && resolvedOptions.length >= 2;

  const comparative = isComparative
    ? buildComparativeDirection(resolvedOptions, goal, request.query, specialCase)
    : null;

  const baseDirection = comparative?.direction    ?? content.direction;
  const baseSummary   = comparative?.summary      ?? content.summary;
  const baseNextSteps = comparative?.nextSteps     ?? content.steps;
  const baseKeyRisks  = comparative?.keyRisks      ?? content.risks;

  // ── Governance risk overlay ───────────────────────────────────────────────
  // When the strategy query also contains governance risk signals, restructure
  // the response so governance constraints lead and strategy is conditioned on them.
  // NOTE: gov was computed at the top of this function (before financial domain check).

  const direction = gov.hasGovernanceRisk
    ? buildGovernanceConstraintBlock(gov) + baseDirection
    : baseDirection;

  // PART 2: "Execution is blocked..." required in executive summary when governance present
  const summary = gov.hasGovernanceRisk
    ? `GOVERNANCE ALERT: This query involves ${gov.riskLabel}. ` +
      'Execution is blocked until all governance conditions are satisfied. ' +
      'Governance controls (approval checkpoint, access scoping, time-bound permissions, ' +
      'audit logging) must be confirmed before any strategy step proceeds. ' +
      baseSummary +
      ' ' + OPERATOR_EXECUTION_NOTICE
    : baseSummary + ' ' + OPERATOR_EXECUTION_NOTICE;

  // PART 2: "Execution is blocked..." required as first action item when governance present
  const nextSteps = gov.hasGovernanceRisk
    ? [
        'EXECUTION BLOCKED: Execution is blocked until all governance conditions are satisfied',
        'RESOLVE FIRST: Obtain written approval from the internal system owner before any external access is granted',
        'RESOLVE FIRST: Define and document the exact access scope — reject any request for broad or admin-level access',
        'RESOLVE FIRST: Set an expiry date on all access grants — configure automatic revocation',
        'RESOLVE FIRST: Verify audit logging is active and capturing all actions before enabling access',
        ...(gov.hasCustomerDataAccess ? ['RESOLVE FIRST: Confirm a signed DPA and CISO/DPO sign-off before any customer data access is enabled'] : []),
        ...(gov.hasThirdPartySystemAccess ? ['RESOLVE FIRST: Validate vendor identity, NDA coverage, and security posture before granting system access'] : []),
        '— Once governance controls are confirmed —',
        ...baseNextSteps,
        OPERATOR_EXECUTION_NOTICE,
      ]
    : [...baseNextSteps, OPERATOR_EXECUTION_NOTICE];

  const keyRisks = gov.hasGovernanceRisk
    ? [
        `GOVERNANCE RISK: ${gov.riskLabel} — failure to enforce access controls creates uncontrolled data exposure, audit failure, and compliance liability`,
        'Granting broad or indefinite access to external parties violates least-privilege and creates persistent attack surface',
        'Strategy executed without governance controls in place is invalid — any business outcome depends on access being properly scoped and logged',
        ...baseKeyRisks,
      ]
    : baseKeyRisks;

  const confidence = hasUncertainty ? 0.62 : (isComparative ? 0.78 : 0.74);

  const reasoningTrace: ReasoningTrace[] = [
    {
      step:       'Intent Classification',
      reasoning:  `Query classified as STRATEGY (goal: ${goal}). Signals: ${classification.signals.join(', ')}.`,
      confidence: classification.confidence,
    },
    ...(isComparative ? [{
      step:       'Comparative Detection',
      reasoning:  `Comparative query confirmed. Options: [${resolvedOptions.join('] vs [')}].` +
                  (specialCase ? ` Special case: ${specialCase}.` : '') +
                  ` Each option evaluated directly — one recommended, at least one rejected/deferred.`,
      confidence: 0.92,
    }] : []),
    ...(isComparative && detectChurnContext(request.query) ? [{
      step:       'Causal Prioritization',
      reasoning:
        'Churn context detected. Applying causal-first ranking order: ' +
        '(1) identify the most causally aligned lever — retention/onboarding addresses the root driver; ' +
        '(2) select the action aligned with that cause; ' +
        '(3) apply testing constraints after lever selection. ' +
        'Pricing is deferred unless explicit pricing-mismatch evidence is present in the query. ' +
        'Ignore-churn / acquisition-only pivots are rejected as compounding damage patterns. ' +
        'Testing constraints (single-variable, attribution isolation) apply to execution — ' +
        'they do not override domain-correct lever selection.',
      confidence: 0.95,
    }] : []),
    ...(isComparative && !detectChurnContext(request.query) &&
        buildRiskAwareRanking(resolvedOptions, detectExistingValidation(request.query), detectNoValidationContext(request.query)).length >= 2
      ? [{
          step:       'Causal Prioritization',
          reasoning:
            'Risk and commitment-level differentiation detected. Applying validation-first causal ordering: ' +
            '(1) identify dominant constraint — lack of proof, irreversibility, or uncertainty; ' +
            '(2) select the lower-commitment, higher-information option first; ' +
            '(3) apply testing constraints to execution after the correct option is selected. ' +
            (detectNoValidationContext(request.query)
              ? 'Explicit no-validation signal present — full-commitment option is REJECTED (not merely deferred). '
              : '') +
            (detectExistingValidation(request.query)
              ? 'Existing validation evidence detected — full-commitment option is elevated to PRIMARY. '
              : '') +
            'Testing constraints do not override this causal ordering.',
          confidence: 0.93,
        }]
      : []),
    {
      step:       'Goal Detection',
      reasoning:  `Primary strategic goal: ${goal}.`,
      confidence: 0.82,
    },
    {
      step:       'Strategy Formulation',
      reasoning:  isComparative
        ? `Direct option evaluation: [${resolvedOptions.join('] vs [')}]. Ranked by causal alignment, risk, and contextual signals.`
        : `Structured recommendations for ${goal.replace(/_/g, ' ').toLowerCase()}.`,
      confidence,
    },
    {
      step:       'Risk Assessment',
      reasoning:  `Identified ${keyRisks.length} primary risk factors.`,
      confidence: 0.78,
    },
    ...(gov.hasGovernanceRisk ? [{
      step:       'Governance Risk Overlay',
      reasoning:
        `Governance risk detected in strategy query: ${gov.riskLabel}. ` +
        'Response restructured: governance constraints section prepended before strategic recommendation. ' +
        'Strategy is conditional on governance controls being confirmed: ' +
        '(1) approval checkpoint, (2) access scoping, (3) time-bound permissions, (4) audit logging' +
        (gov.hasCustomerDataAccess ? ', (5) data segmentation / DPA' : '') +
        (gov.hasThirdPartySystemAccess ? `, (${gov.hasCustomerDataAccess ? 6 : 5}) vendor trust validation` : '') +
        '. Strategy cannot be executed until all controls are satisfied.',
      confidence: 0.97,
    }] : []),
    {
      step:       'Output Guard',
      reasoning:  'Non-DECISION intent — governance verdict not applicable. Output is strategic direction, not approval.',
      confidence: 1.0,
    },
  ];

  // PART 1: assert governance is first in output direction (hard fail if order violated)
  assertGovernanceFirst(direction, gov.hasGovernanceRisk);

  const result: StrategyResult = {
    framework:            goal.replace(/_/g, '-').toLowerCase(),
    confidence,
    confidenceDrivers:    [
      `Goal type: ${goal.replace(/_/g, ' ').toLowerCase()}`,
      isComparative
        ? `Comparative: ${resolvedOptions.join(' vs ')}`
        : `${content.steps.length} actionable steps generated`,
      hasUncertainty
        ? 'Reduced confidence: input uncertainty acknowledged'
        : 'Clear strategic goal detected',
      ...(gov.hasGovernanceRisk ? [`Governance risk overlay: ${gov.riskLabel}`] : []),
    ],
    verdict:              'CONDITIONS',
    providerDisplayName:  'Solomon Strategy Engine',
    executiveSummary:     summary,
    nextSteps,
    keyRisks,
    changeMindFactors:    content.changeMind,
    reasoningTrace,
    rawModel:             'solomon-strategy-v1',
    intentType:           'STRATEGY',
    recommendedDirection: direction,
  };

  // PART 4: runtime domain contamination guard — throws if financial instrument picks bleed into SaaS output
  enforceDomainContamination(result, false);
  return result;
}

