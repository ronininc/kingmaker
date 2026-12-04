/**
 * Diagnostic Engine — problem analysis and root-cause investigation.
 * Called when intent = DIAGNOSTIC. Never outputs APPROVED.
 * Severity-aware: magnitude detection (20% churn → HIGH/CRITICAL).
 * Option detection and ranking: identifies and evaluates user-supplied options.
 */

import type { DecisionRequest, ReasoningTrace, Verdict } from '../../../contracts/types.js';
import type { IntentClassification } from './intent-classifier.js';
import { parseStructuredOptions, hasStructuredOptions } from './option-parser.js';

export type DiagnosticSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type OptionCategory =
  | 'RETENTION_INVEST'
  | 'PRICE_CUT'
  | 'ACQUISITION_FIRST'
  | 'IGNORE'
  | 'PRODUCT_FIX'
  | 'OTHER';

export interface DetectedOption {
  text:           string;
  category:       OptionCategory;
  recommendation: 'RECOMMEND' | 'DEFER' | 'REJECT';
  rationale:      string;
  rank:           number;
}

export interface DiagnosticResult {
  framework:            string;
  confidence:           number;
  confidenceDrivers:    string[];
  verdict:              Extract<Verdict, 'ESCALATED' | 'BLOCKED'>;  // Never APPROVED or CONDITIONS
  providerDisplayName:  string;
  executiveSummary:     string;
  nextSteps:            string[];
  keyRisks:             string[];
  changeMindFactors:    string[];
  reasoningTrace:       ReasoningTrace[];
  rawModel:             string;
  intentType:           'DIAGNOSTIC';
  severity:             DiagnosticSeverity;
  systemAssessment:     string;
  recommendedDirection: string;          // REQUIRED — committed direction shown first
  optionRanking?:       DetectedOption[];
}

// ── Metric type detection ────────────────────────────────────────────────────
type MetricType =
  | 'CHURN'
  | 'REVENUE'
  | 'CONVERSION'
  | 'RETENTION'
  | 'SALES'
  | 'PRODUCT_ENGAGEMENT'
  | 'CUSTOMER_ACQUISITION'
  | 'GENERAL';

function detectMetric(q: string): MetricType {
  const lower = q.toLowerCase();
  if (/\bchurn\b/.test(lower))                                                           return 'CHURN';
  if (/\brevenue\b/.test(lower))                                                         return 'REVENUE';
  if (/\bconversion\b/.test(lower))                                                      return 'CONVERSION';
  if (/\bretention\b/.test(lower))                                                       return 'RETENTION';
  if (/\b(?:sales?|deals?|pipeline|close\s+rate|win\s+rate)\b/.test(lower))             return 'SALES';
  if (/\b(?:engagement|dau|mau|active\s+users?|session|usage|stickiness)\b/.test(lower)) return 'PRODUCT_ENGAGEMENT';
  if (/\b(?:cac|acquisition|signup|lead|traffic)\b/.test(lower))                        return 'CUSTOMER_ACQUISITION';
  return 'GENERAL';
}

// ── Magnitude extraction and severity mapping ────────────────────────────────
function extractMagnitude(q: string): number | null {
  // Match "20%", "20.5%"
  const pctSymbol = q.match(/(\d+(?:\.\d+)?)\s*%/);
  if (pctSymbol) return parseFloat(pctSymbol[1]);
  // Match "20 percent", "20 per cent"
  const pctWord = q.match(/(\d+(?:\.\d+)?)\s+(?:percent|per\s+cent)\b/i);
  if (pctWord) return parseFloat(pctWord[1]);
  // Match "by 20", "of 20", "about 20", etc.
  const contextual = q.match(/(?:by|of|about|around|roughly|approximately)\s+(\d+(?:\.\d+)?)/i);
  if (contextual) return parseFloat(contextual[1]);
  return null;
}

function severityFromMagnitude(metric: MetricType, magnitude: number | null): DiagnosticSeverity {
  if (magnitude === null) return 'MEDIUM'; // Unknown magnitude → assume medium

  switch (metric) {
    case 'CHURN':
      // Annual churn: <5% LOW, 5-15% MEDIUM, 15-30% HIGH, >30% CRITICAL
      // Monthly churn: halve the thresholds
      if (magnitude >= 30) return 'CRITICAL';
      if (magnitude >= 15) return 'HIGH';
      if (magnitude >= 5)  return 'MEDIUM';
      return 'LOW';

    case 'REVENUE':
      if (magnitude >= 30) return 'CRITICAL';
      if (magnitude >= 15) return 'HIGH';
      if (magnitude >= 5)  return 'MEDIUM';
      return 'LOW';

    case 'CONVERSION':
      // Conversion drops are impactful even at small percentages
      if (magnitude >= 50) return 'CRITICAL';
      if (magnitude >= 20) return 'HIGH';
      if (magnitude >= 10) return 'MEDIUM';
      return 'LOW';

    default:
      if (magnitude >= 30) return 'CRITICAL';
      if (magnitude >= 20) return 'HIGH';
      if (magnitude >= 10) return 'MEDIUM';
      return 'LOW';
  }
}

function verdictFromSeverity(severity: DiagnosticSeverity): Extract<Verdict, 'ESCALATED' | 'BLOCKED'> {
  return severity === 'CRITICAL' || severity === 'HIGH' ? 'BLOCKED' : 'ESCALATED';
}

// ── Option detection and ranking ─────────────────────────────────────────────

/**
 * Returns true when the query contains structural signals indicating the user
 * has presented a discrete set of options for evaluation.
 */
function hasOptionSignals(lower: string): boolean {
  return (
    // Structured list detection (numbered/bulleted) — works on lowercased strings
    hasStructuredOptions(lower) ||
    /\b(?:two|three|four|five|\d+)\s+options?\b/.test(lower) ||
    /\boptions?:/i.test(lower) ||
    /\bconsidering\b.*?\bor\b/.test(lower) ||
    /\bbest move\b/.test(lower) ||
    (/\bshould\s+(?:i|we)\b/.test(lower) && /\bor\b/.test(lower) && /\bor\s+ignore\b/.test(lower))
  );
}

/**
 * Extracts raw option fragments from the query text.
 *
 * Extraction order (first match wins):
 *   1. Structured list (numbered or bulleted items, multi-line or guarded inline)
 *   2. Inline trigger-phrase parsing ("options: X, Y, Z" / "considering X or Y")
 *
 * Each returned string is a clean, independent option with prefix artifacts removed.
 */
function extractOptionFragments(query: string): string[] {
  // ── 1. Structured list (numbered / bulleted) ───────────────────────────────
  const structured = parseStructuredOptions(query);
  if (structured.length >= 2) return structured;

  // ── 2. Inline trigger-phrase parsing (original fallback) ──────────────────
  const lower = query.toLowerCase();

  // Look for an explicit list region introduced by "options:", "considering:", or
  // the pattern "three options: X, Y, or Z"
  const listRegion =
    query.match(/options?\s*:\s*(.+?)(?:\.\s|$)/is) ||
    query.match(/(?:three|two|four|five|\d+)\s+options?\s*:\s*(.+?)(?:\.\s|$)/is) ||
    query.match(/considering\s+(?:three|two|four|five|\d+)\s+options?\s*:\s*(.+?)(?:\.\s|$)/is) ||
    query.match(/considering\s*:\s*(.+?)(?:\.\s|$)/is);

  let rawList = listRegion ? listRegion[1].trim() : '';

  // Fallback: look for "considering X, Y, or Z" without a colon
  if (!rawList) {
    const consideringMatch = query.match(/\bconsidering\b\s+(.+?)(?:\.\s|[?]|$)/is);
    if (consideringMatch) rawList = consideringMatch[1].trim();
  }

  if (!rawList) return [];

  // Split on comma, semicolon, or "or" (with optional comma before "or")
  const parts = rawList
    .split(/,?\s+or\s+|[,;]\s*/i)
    .map(s => s.replace(/^(?:and|or)\s+/i, '').trim())
    .filter(s => s.length > 2);

  return parts;
}

/**
 * Classifies a single option fragment into an OptionCategory.
 */
function classifyOptionFragment(fragment: string): OptionCategory {
  const f = fragment.toLowerCase();

  // IGNORE: explicitly deferring action, focusing elsewhere instead
  if (
    /\bignore\b/.test(f) ||
    /\bignore\s+it\b/.test(f) ||
    /\bskip\b/.test(f) ||
    /\bdon[''']?t\s+address\b/.test(f) ||
    /\bfocus\s+on\s+acqui/.test(f) ||
    /\bnew\s+users?\s+instead\b/.test(f) ||
    /\bdelay\s+action\b/.test(f) ||
    /\btemporarily\b/.test(f)
  ) return 'IGNORE';

  // PRICE_CUT: any reduction in pricing
  if (
    /\bcut\s+pric/.test(f) ||
    /\bprice\s+cut\b/.test(f) ||
    /\breduce\s+price/.test(f) ||
    /\blower\s+price/.test(f) ||
    /\bdiscount\b/.test(f) ||
    /\bpric(?:ing|e)\b.*\bimmediately\b/.test(f) ||
    /\bimmediately\b.*\bpric(?:ing|e)\b/.test(f)
  ) return 'PRICE_CUT';

  // RETENTION_INVEST: onboarding, customer success, root cause investigation
  if (
    /\bonboarding\b/.test(f) ||
    /\bretention\s+improvement/.test(f) ||
    /\bcustomer\s+success\b/.test(f) ||
    /\binvestigate\b/.test(f) ||
    /\broot\s+cause\b/.test(f) ||
    /\binvest\s+in\s+(?:onboarding|retention|customer)/.test(f) ||
    /\bretention\b.*\bimprovement/.test(f) ||
    /\bimprove\s+(?:onboarding|retention)/.test(f)
  ) return 'RETENTION_INVEST';

  // ACQUISITION_FIRST: prioritising new user growth over fixing existing problems
  if (
    /\bacquir(?:e|ing|ition)\b/.test(f) ||
    /\bnew\s+users?\b/.test(f) ||
    /\bgrowth\s+hacking\b/.test(f) ||
    /\btop[\s-]of[\s-]funnel\b/.test(f)
  ) return 'ACQUISITION_FIRST';

  // PRODUCT_FIX: investing in product improvements directly
  if (
    /\bproduct\s+fix\b/.test(f) ||
    /\bfix\s+(?:the\s+)?product\b/.test(f) ||
    /\bfeature\b/.test(f) ||
    /\bug\s+fix/.test(f) ||
    /\bimprove\s+(?:the\s+)?product\b/.test(f)
  ) return 'PRODUCT_FIX';

  return 'OTHER';
}

/**
 * Checks whether the query provides explicit evidence that pricing is the
 * confirmed or demonstrated cause of churn (needed to RECOMMEND a price cut).
 */
function hasPricingCauseEvidence(query: string): boolean {
  const lower = query.toLowerCase();
  return (
    /pric(?:ing|e)\s+(?:is|was|has\s+been)\s+(?:the|a)\s+(?:main|primary|key|confirmed|proven|evidenced|demonstrated)\s+(?:reason|cause|driver|factor)/.test(lower) ||
    /customers?\s+(?:are\s+)?(?:leaving|churning)\s+(?:because\s+of|due\s+to)\s+(?:high\s+)?pric/.test(lower) ||
    /pric(?:ing|e)\s+(?:mismatch|issue|problem|complaint)/.test(lower) ||
    /(?:exit\s+interviews?|feedback|data|evidence|surveys?)\s+(?:show|indicate|confirm|reveal).*?pric/.test(lower) ||
    /proven\s+.*?pric/.test(lower) ||
    /evidenced?\s+.*?pric/.test(lower)
  );
}

/**
 * Assigns a recommendation and rationale to a classified option.
 * Takes pricing cause evidence into account for PRICE_CUT deferrals.
 */
function recommendOption(
  category: OptionCategory,
  fragment: string,
  pricingCauseEvidenced: boolean,
): { recommendation: 'RECOMMEND' | 'DEFER' | 'REJECT'; rationale: string } {
  switch (category) {
    case 'IGNORE':
      return {
        recommendation: 'REJECT',
        rationale:
          'Ignoring elevated churn while redirecting resources to acquisition accelerates ' +
          'revenue leakage — you are filling a leaking bucket. Unaddressed churn compounds: ' +
          'each month without intervention expands the at-risk cohort, degrades NPS, and ' +
          'increases the acquisition spend required to maintain flat revenue. This option ' +
          'is rejected as it worsens the underlying problem.',
      };

    case 'ACQUISITION_FIRST':
      return {
        recommendation: 'REJECT',
        rationale:
          'Prioritising new user acquisition before diagnosing and fixing elevated churn ' +
          'is strategically unsound. New customers will churn at the same rate as existing ' +
          'ones if the root cause is unresolved, resulting in escalating CAC with no net ' +
          'retention gain. This option is rejected until the churn cause is identified and addressed.',
      };

    case 'PRICE_CUT':
      if (pricingCauseEvidenced) {
        return {
          recommendation: 'RECOMMEND',
          rationale:
            'Pricing has been identified as a confirmed driver of churn in this query. ' +
            'A targeted pricing adjustment may be appropriate, but must be scoped to the ' +
            'affected segment and validated against margin impact before broad rollout.',
        };
      }
      return {
        recommendation: 'DEFER',
        rationale:
          'No evidence in this query that pricing is the cause of churn. Cutting prices ' +
          'without a diagnosed pricing-to-value mismatch permanently reduces margin without ' +
          'addressing the actual attrition driver. Pricing adjustments should be deferred ' +
          'until exit interview data or customer feedback confirms pricing as a root cause.',
      };

    case 'RETENTION_INVEST':
      return {
        recommendation: 'RECOMMEND',
        rationale:
          'Investing in onboarding and retention improvements directly addresses the most ' +
          'probable drivers of elevated churn: activation failure, value realisation gaps, ' +
          'and customer success coverage. This is an evidence-based, reversible investment ' +
          'that reduces attrition while root cause investigation is conducted in parallel. ' +
          'This option is recommended as the highest-priority immediate action.',
      };

    case 'PRODUCT_FIX':
      return {
        recommendation: 'DEFER',
        rationale:
          'Product fixes may be appropriate but should be driven by root cause findings ' +
          'from exit interviews and usage analysis. Investing in product changes without ' +
          'first confirming the specific feature or experience gap risks building the wrong fix. ' +
          'Defer until investigation data indicates the specific product issue causing churn.',
      };

    case 'OTHER':
    default:
      return {
        recommendation: 'DEFER',
        rationale:
          'This option requires further investigation before a recommendation can be made. ' +
          'Conduct root cause analysis first to determine whether this approach addresses ' +
          'the specific cause of churn identified in the investigation.',
      };
  }
}

/**
 * Assigns a numeric rank (1 = highest priority) to a recommendation/category pair.
 * RECOMMEND options rank highest, then DEFER, then REJECT.
 * Within each tier, RETENTION_INVEST ranks above PRODUCT_FIX, PRICE_CUT above ACQUISITION_FIRST.
 */
function rankOption(category: OptionCategory, recommendation: 'RECOMMEND' | 'DEFER' | 'REJECT'): number {
  if (recommendation === 'RECOMMEND') {
    if (category === 'RETENTION_INVEST') return 1;
    if (category === 'PRODUCT_FIX')      return 2;
    return 3;
  }
  if (recommendation === 'DEFER') {
    if (category === 'PRODUCT_FIX') return 4;
    if (category === 'PRICE_CUT')   return 5;
    if (category === 'OTHER')       return 6;
    return 7;
  }
  // REJECT
  if (category === 'ACQUISITION_FIRST') return 8;
  if (category === 'IGNORE')            return 9;
  return 10;
}

/**
 * Detects and ranks discrete options in a query.
 * Returns null when no options are present.
 */
export function detectOptions(query: string): DetectedOption[] | null {
  const lower = query.toLowerCase();
  if (!hasOptionSignals(lower)) return null;

  const fragments = extractOptionFragments(query);
  if (fragments.length === 0) return null;

  const pricingEvidenced = hasPricingCauseEvidence(query);

  const options: DetectedOption[] = fragments.map(fragment => {
    const category = classifyOptionFragment(fragment);
    const { recommendation, rationale } = recommendOption(category, fragment, pricingEvidenced);
    return {
      text: fragment,
      category,
      recommendation,
      rationale,
      rank: rankOption(category, recommendation),
    };
  });

  // Sort by rank ascending (rank 1 = best)
  options.sort((a, b) => a.rank - b.rank);

  return options;
}

// ── Timeframe conflict detection ─────────────────────────────────────────────
//
// Fires when a query contains BOTH a short-term spike signal AND a long-term
// stability signal. This pattern means the user has conflicting timeframe data
// and the correct response is "investigate before acting", not "act immediately".
//
// Short-term signals: "this week", "spiked", "suddenly", "recent spike", etc.
// Long-term stability signals: "monthly trend", "90-day", "historically stable", etc.

const SHORT_TERM_SIGNALS: RegExp[] = [
  /\bthis\s+week\b/i,
  /\bspiked?\b/i,
  /\bsuddenly\b/i,
  /\brecent(?:ly)?\s+spike\b/i,
  /\babrupt(?:ly)?\b/i,
  /\bovernight\b/i,
  /\bjust\s+(?:saw|noticed|observed)\b/i,
  /\bpast\s+(?:few\s+)?days?\b/i,
  /\blast\s+(?:24\s+hours?|48\s+hours?|few\s+days?)\b/i,
  /\bshort[\s-]term\s+spike\b/i,
];

const LONG_TERM_STABILITY_SIGNALS: RegExp[] = [
  /\bmonthly\s+trend\b/i,
  /\b90[\s-]day\b/i,
  /\bhistorical(?:ly)?\b/i,
  /\bstable?\b/i,
  /\bsteady\b/i,
  /\bconsistent(?:ly)?\b/i,
  /\blong[\s-]term\b/i,
  /\btrend\s+(?:has\s+been|is)\s+(?:stable|steady|flat)\b/i,
  /\bmonths?\s+of\s+data\b/i,
  /\btrending\s+(?:flat|stable|steady)\b/i,
  /\bno\s+(?:long[\s-]term\s+)?(?:trend|pattern|change)\b/i,
];

/**
 * Returns true when the query contains BOTH a short-term spike signal AND a
 * long-term stability signal. This indicates conflicting timeframe data where
 * immediate broad action is inappropriate — scoped investigation is required first.
 */
function detectTimeframeConflict(query: string): boolean {
  const hasShortTerm        = SHORT_TERM_SIGNALS.some((re) => re.test(query));
  const hasLongTermStability = LONG_TERM_STABILITY_SIGNALS.some((re) => re.test(query));
  return hasShortTerm && hasLongTermStability;
}

/**
 * Builds a diagnostic content block for timeframe-conflict situations.
 * Primary directive: validate signal before acting. Never "act immediately."
 */
function buildTimeframeConflictDiagnostic(
  metric:    MetricType,
  magnitude: number | null,
  severity:  DiagnosticSeverity,
): DiagnosticContent {
  const metricLabel = metric.replace(/_/g, ' ').toLowerCase();
  const magStr      = magnitude !== null ? `${magnitude}% ` : '';
  return {
    assessment:
      `A ${magStr}short-term spike in ${metricLabel} exists alongside a stable long-term trend. ` +
      `This pattern indicates signal ambiguity — the short-term movement may be noise, ` +
      `a one-time event, a measurement artifact, or an early leading indicator of a real shift. ` +
      `Committing to immediate broad intervention before the signal is validated risks acting on ` +
      `a non-repeating anomaly. Scoped investigation must come before any broad action.`,
    causes: [
      'Measurement or attribution anomaly — short-term data may be incomplete or incorrectly recorded',
      'One-time external event (campaign, outage, holiday, data pipeline flush) not representative of trend',
      'Early leading indicator of a genuine emerging shift — not yet confirmed as sustained',
      `Cohort or segment skew — a single segment ${metricLabel} spike masking stable aggregate performance`,
      'Seasonal variance within an otherwise stable long-term pattern',
      'Reporting lag or data pipeline delay creating an apparent spike that self-resolves on next refresh',
    ],
    immediateActions: [
      `Validate the short-term data first: confirm the measurement is correct before treating the spike as real`,
      `Check ${metricLabel} from 4 weeks ago and 8 weeks ago — was a similar transient spike present before?`,
      `Segment the spike by cohort, channel, acquisition date, and product area to isolate its source`,
      `Identify correlated events in the same window: product releases, marketing campaigns, outages, reporting changes`,
      `Do not launch broad intervention until the spike is confirmed in at least a second consecutive measurement period`,
    ],
    strategicFixes: [
      `If the spike is confirmed over 2+ consecutive periods: escalate to a full ${metricLabel} root-cause investigation`,
      'Build automated anomaly detection on key metrics to distinguish transient spikes from trend shifts more quickly',
      'Set threshold-based escalation rules: only trigger intervention if the short-term rate persists for N consecutive periods',
      'Document investigation outcomes to build institutional knowledge for faster triage of future spikes',
    ],
    changeMind: [
      'If the spike recurs in the next measurement period without an external explanation, treat it as real and escalate',
      'If the spike is isolated to a single data point or reporting window, close the investigation after confirming measurement integrity',
      'If corroborating signals exist (support ticket volume spike, NPS drop, customer complaints), treat as real and act immediately',
      'If the long-term trend also begins to shift over the following 2 weeks, the spike may have been an early warning — escalate then',
    ],
  };
}

// ── Per-metric diagnostic content ────────────────────────────────────────────
interface DiagnosticContent {
  assessment:       string;
  causes:           string[];
  immediateActions: string[];
  strategicFixes:   string[];
  changeMind:       string[];
}

function buildChurnDiagnostic(magnitude: number | null, severity: DiagnosticSeverity): DiagnosticContent {
  const magStr = magnitude !== null ? `${magnitude}%` : 'elevated';
  return {
    assessment:
      `${magStr} churn increase is a ${severity} severity signal. ` +
      `This level of attrition indicates systemic issues in product value delivery, ` +
      `customer success coverage, competitive positioning, or onboarding effectiveness. ` +
      `Root cause investigation is required before committing to any specific intervention.`,
    causes: [
      'Product-market fit degradation — customers not finding sufficient ongoing value',
      'Competitive displacement — alternative solutions gaining traction in your segment',
      'Onboarding failure — customers never reaching the activation milestone ("aha moment")',
      'Customer success coverage gaps — at-risk accounts not identified or worked in time',
      'Pricing-to-value mismatch — customers not perceiving ROI relative to cost',
      'Product quality or reliability issues eroding trust',
    ],
    immediateActions: [
      'Exit interview all churned customers from the past 30 days — target 30%+ response rate',
      'Analyze churn timing cohort: day 30 / day 60 / day 90 / day 180+ to identify when customers leave',
      'Identify shared product usage patterns in churned cohort vs. retained cohort',
      'Check NPS trend for the past 6 months — is satisfaction declining before churn?',
      `Flag all accounts at ${magnitude !== null ? `similar risk level to churned cohort` : 'elevated risk'} for immediate outreach`,
    ],
    strategicFixes: [
      'Build a leading-indicator model: identify in-product behaviors that predict churn 30 days ahead',
      'Redesign onboarding to explicitly target the activation milestone — measure activation rate separately',
      'Implement a structured customer health score tracking engagement, support tickets, and login frequency',
      'Build a churn intervention playbook with stage-specific actions (90-day risk, 30-day risk, at-cancellation)',
      'If churn is concentrated in a specific tier or segment, address pricing or positioning for that segment specifically',
    ],
    changeMind: [
      'If churn is concentrated in one acquisition channel or cohort, it may indicate a positioning mismatch rather than a product failure',
      'If churn began after a specific product change, rollback or fix of that change is the priority over broad retention programs',
      'If churned customers cite competitor features consistently, a targeted product response may be more effective than retention spend',
    ],
  };
}

function buildRevenueDiagnostic(magnitude: number | null, severity: DiagnosticSeverity): DiagnosticContent {
  const magStr = magnitude !== null ? `${magnitude}%` : 'significant';
  return {
    assessment:
      `${magStr} revenue decline is a ${severity} severity issue requiring immediate diagnosis. ` +
      `Revenue drops can originate from multiple distinct causes — pipeline slowdown, ` +
      `increased churn, pricing changes, or external market conditions — each requiring a different response. ` +
      `Do not apply interventions before identifying the specific cause.`,
    causes: [
      'New sales pipeline has slowed or deal velocity has decreased',
      'Existing customer expansion (upsell/cross-sell) has dried up',
      'Churn rate has increased, reducing retained revenue',
      'Pricing changes reduced average contract value',
      'Seasonality or market conditions affecting buying behavior',
      'Sales team capacity or performance issues',
    ],
    immediateActions: [
      'Decompose revenue change: new business vs. expansion vs. churn vs. contraction — which driver has changed?',
      'Pull pipeline report: has the volume or conversion rate of qualified opportunities changed?',
      'Check average contract value trend — is revenue declining because of smaller deals or fewer deals?',
      'Talk to the 5 most recent churned or contracted customers directly',
      'Review sales cycle length trend — are deals taking longer to close?',
    ],
    strategicFixes: [
      'Fix the highest-impact driver first — do not address all causes simultaneously',
      'If pipeline volume is down: diagnose top-of-funnel (content, outreach, ICP targeting)',
      'If conversion rate is down: diagnose sales process, competitive positioning, or pricing',
      'If churn is driving revenue loss: escalate to retention program (separate workstream)',
      'Implement weekly revenue cadence reporting to catch early warning signals faster',
    ],
    changeMind: [
      'If the decline is entirely explained by one lost account or one segment, a targeted response is more appropriate than a systemic fix',
      'If market-wide data shows industry-level decline, competitive benchmarking may reveal whether this is relative underperformance or market context',
    ],
  };
}

function buildConversionDiagnostic(magnitude: number | null, severity: DiagnosticSeverity): DiagnosticContent {
  const magStr = magnitude !== null ? `${magnitude}%` : 'measurable';
  return {
    assessment:
      `${magStr} conversion drop is a ${severity} severity signal. ` +
      `Conversion declines can occur at any funnel stage and require stage-level decomposition ` +
      `before intervention. Applying broad fixes without identifying the specific stage is ineffective.`,
    causes: [
      'Top-of-funnel quality degradation — traffic volume has increased but intent quality has declined',
      'Landing page or onboarding friction introduced (recent product change?)',
      'Competitive alternatives have become more visible or appealing',
      'Pricing page or trial-to-paid conversion specifically has dropped',
      'Target ICP has shifted — messaging no longer resonates',
      'Technical issues (page load, checkout errors, mobile experience) affecting specific segments',
    ],
    immediateActions: [
      'Map the full funnel with stage-by-stage conversion rates — find the specific stage where drop occurred',
      'Check for any product, copy, or technical changes deployed in the time window when conversion dropped',
      'Segment conversion by traffic source — is the drop uniform or concentrated in one channel?',
      'Run session recordings on the drop-off page/step to identify friction',
      'Interview 5+ recent non-converting prospects: why did they not proceed?',
    ],
    strategicFixes: [
      'Focus optimization on the single funnel stage with the largest absolute drop-off first',
      'A/B test a specific hypothesis on that stage before making permanent changes',
      'Validate that the fix has statistical significance before rolling out broadly',
      'Do not optimize multiple funnel stages simultaneously — attribution becomes impossible',
    ],
    changeMind: [
      'If the drop is isolated to one traffic channel, the fix is channel-level (audience, copy, targeting) not product-level',
      'If conversion dropped after a pricing change, pricing A/B testing may be the highest-leverage intervention',
    ],
  };
}

function buildGeneralDiagnostic(metric: MetricType, magnitude: number | null, severity: DiagnosticSeverity): DiagnosticContent {
  const metricLabel = metric.replace(/_/g, ' ').toLowerCase();
  const magStr = magnitude !== null ? `${magnitude}% change in ` : 'change in ';
  return {
    assessment:
      `${magStr}${metricLabel} represents a ${severity} severity signal requiring structured investigation. ` +
      `Before selecting an intervention, establish the precise cause through data decomposition and customer input. ` +
      `Applying solutions before diagnosing the root cause risks addressing symptoms rather than causes.`,
    causes: [
      `Direct product or experience change affecting ${metricLabel}`,
      `External market or competitive shift impacting this metric`,
      `Measurement or attribution change creating apparent decline`,
      `Seasonal or cyclical pattern not previously observed`,
      `Customer mix shift changing the composition of the metric`,
    ],
    immediateActions: [
      `Decompose the ${metricLabel} change by segment, channel, cohort, and time period`,
      'Rule out measurement or attribution changes before investigating operational causes',
      'Identify the exact time window when the change began — correlate with any product or process changes',
      'Talk directly to customers in the affected segment',
    ],
    strategicFixes: [
      'Build a root-cause hypothesis based on decomposition, then test the highest-signal hypothesis first',
      'Set up monitoring alerts to detect future changes in this metric earlier',
      'Document the investigation process and findings to build institutional knowledge',
    ],
    changeMind: [
      'If the change is within normal statistical variance, investigation may not be warranted',
      'If external data confirms an industry-wide trend, context changes the appropriate response',
    ],
  };
}

// ── Recommended Direction builder ────────────────────────────────────────────

/**
 * Builds the committed "Recommended Direction" block.
 * Always includes: primary action + immediate steps + investigation.
 * Never returns "investigate only" — always combines both.
 * When options are present, includes explicit rankings (RECOMMEND / DEFER / REJECT).
 *
 * TIME CONFLICT RULE: when timeframeConflict=true, the direction MUST NOT say
 * "Act immediately" regardless of severity. Signal ambiguity requires validation
 * before any intervention commitment.
 */
function buildRecommendedDirection(
  metric:           MetricType,
  severity:         DiagnosticSeverity,
  content:          DiagnosticContent,
  options:          DetectedOption[] | null,
  timeframeConflict: boolean = false,
): string {
  const lines: string[] = [];

  if (options && options.length > 0) {
    // ── Options-present path: committed ranking + direction ────────────────
    const recommended = options.filter(o => o.recommendation === 'RECOMMEND');
    const deferred    = options.filter(o => o.recommendation === 'DEFER');
    const rejected    = options.filter(o => o.recommendation === 'REJECT');

    // Primary action from top-ranked recommended option
    const primaryOption = recommended[0];
    const primaryLabel  = primaryOption
      ? primaryOption.text
      : `Immediate root-cause investigation + ${metric.replace(/_/g, ' ').toLowerCase()} intervention`;

    lines.push(`COMMITTED DIRECTION: ${primaryLabel}`);
    lines.push('');
    lines.push('OPTIONS EVALUATED:');

    for (const opt of [...recommended, ...deferred, ...rejected]) {
      const symbol =
        opt.recommendation === 'RECOMMEND' ? '✓ RECOMMENDED' :
        opt.recommendation === 'DEFER'     ? '⊘ DEFERRED'    :
                                             '✗ REJECTED';
      lines.push(`  ${symbol}: "${opt.text}"`);
      // Include first sentence of rationale
      lines.push(`    → ${opt.rationale.split('.')[0]}.`);
    }

    lines.push('');
    if (timeframeConflict) {
      lines.push('IMMEDIATE ACTION: Validate the signal before committing to any option. Do not act on a short-term spike until it is confirmed in a second consecutive measurement period.');
    } else {
      lines.push('IMMEDIATE ACTION: Begin recommended option now. Do not wait for full investigation before acting on retention.');
    }
    // Add first two immediate actions as concrete immediate steps
    if (content.immediateActions.length > 0) {
      lines.push(`FIRST STEPS: (1) ${content.immediateActions[0]}`);
      if (content.immediateActions.length > 1) {
        lines.push(`             (2) ${content.immediateActions[1]}`);
      }
    }

  } else {
    // ── No-options path: committed direction without option evaluation ─────
    const metricLabel = metric.replace(/_/g, ' ').toLowerCase();

    // TIME CONFLICT RULE: when short-term spike conflicts with long-term stability,
    // the signal is AMBIGUOUS — severity-based "Act immediately" is INVALID.
    // The direction must prioritize validation over intervention.
    const severityLabel = timeframeConflict
      ? 'AMBIGUOUS SIGNAL — validate before acting'
      : (severity === 'CRITICAL' || severity === 'HIGH'
        ? 'Act immediately'
        : 'Investigate and act');

    lines.push(`COMMITTED DIRECTION: ${severityLabel} — launch root-cause investigation while activating ${metricLabel} interventions in parallel.`);
    lines.push('');
    if (timeframeConflict) {
      lines.push('Do not commit to broad interventions until the signal is validated. The short-term spike may be noise — confirm in a second consecutive period before acting.');
    } else {
      lines.push('Do not wait for investigation results before beginning retention actions. Both must run concurrently.');
    }
    lines.push('');

    // Immediate actions (concrete, not just investigation)
    if (content.immediateActions.length >= 2) {
      lines.push(`IMMEDIATE (start today):`);
      lines.push(`  (1) ${content.immediateActions[0]}`);
      lines.push(`  (2) ${content.immediateActions[1]}`);
    }

    lines.push('');
    // First strategic fix as parallel action
    if (content.strategicFixes.length > 0) {
      lines.push(`IN PARALLEL: ${content.strategicFixes[0]}`);
    }

    lines.push('');
    lines.push(`CAUTION: Do not apply broad interventions (pricing cuts, discounts, feature builds) before root cause is confirmed through data.`);
  }

  return lines.join('\n');
}

function buildOptionChangeMindEntries(options: DetectedOption[]): string[] {
  return options.map(opt => {
    const badge =
      opt.recommendation === 'RECOMMEND' ? 'RECOMMENDED' :
      opt.recommendation === 'DEFER'     ? 'DEFERRED'    :
                                           'REJECTED';
    return `Option ${badge} — "${opt.text}": ${opt.rationale}`;
  });
}

// ── Main export ───────────────────────────────────────────────────────────────

export function buildDiagnosticResult(
  request: DecisionRequest,
  classification: IntentClassification,
): DiagnosticResult {
  const metric    = detectMetric(request.query);
  const magnitude = extractMagnitude(request.query);
  const severity  = severityFromMagnitude(metric, magnitude);
  const verdict   = verdictFromSeverity(severity);
  const options   = detectOptions(request.query);

  let content: DiagnosticContent;

  // ── Timeframe conflict override ────────────────────────────────────────────
  // When the query contains BOTH a short-term spike signal AND a long-term
  // stability signal (e.g. "churn spiked this week but our monthly trend is
  // stable"), the correct response is signal-ambiguity investigation, NOT
  // immediate broad action. The timeframe conflict diagnostic overrides the
  // per-metric content regardless of severity to prevent premature intervention.
  if (detectTimeframeConflict(request.query)) {
    content = buildTimeframeConflictDiagnostic(metric, magnitude, severity);
  } else {
    switch (metric) {
      case 'CHURN':      content = buildChurnDiagnostic(magnitude, severity); break;
      case 'REVENUE':    content = buildRevenueDiagnostic(magnitude, severity); break;
      case 'CONVERSION': content = buildConversionDiagnostic(magnitude, severity); break;
      default:           content = buildGeneralDiagnostic(metric, magnitude, severity); break;
    }
  }

  const timeframeConflict = detectTimeframeConflict(request.query);

  const reasoningTrace: ReasoningTrace[] = [
    {
      step:       'Intent Classification',
      reasoning:  `Query classified as DIAGNOSTIC. Signals: ${classification.signals.join(', ')}.`,
      confidence: classification.confidence,
    },
    {
      step:       'Metric Identification',
      reasoning:  `Primary metric under investigation: ${metric}. ` +
                  (magnitude !== null ? `Magnitude detected: ${magnitude}%.` : 'No explicit magnitude found — defaulting to MEDIUM severity.'),
      confidence: 0.85,
    },
    {
      step:       'Severity Assessment',
      reasoning:  `Severity classified as ${severity} based on metric type (${metric}) and magnitude (${magnitude ?? 'unknown'}%). ` +
                  `Verdict set to ${verdict} — this is a problem requiring investigation, not an approval decision.`,
      confidence: 0.88,
    },
    ...(timeframeConflict ? [{
      step:       'Timeframe Conflict Detected',
      reasoning:  'Query contains BOTH a short-term spike signal AND a long-term stability signal. ' +
                  'This indicates conflicting timeframe data — the spike may be noise, a one-time event, ' +
                  'or an early leading indicator. Broad immediate intervention is inappropriate until the ' +
                  'signal is validated. Response overridden to signal-ambiguity investigation mode.',
      confidence: 0.90,
    }] : []),
    {
      step:       'Root Cause Analysis',
      reasoning:  timeframeConflict
        ? `Timeframe conflict override applied. Generated ${content.causes.length} probable explanations for the short-term spike. ` +
          'Primary directive: validate signal before any intervention commitment.'
        : `Generated ${content.causes.length} probable causes ranked by commonality for ${metric.replace(/_/g, ' ').toLowerCase()} issues. ` +
          `Immediate actions target data collection before intervention commitment.`,
      confidence: 0.75,
    },
  ];

  // Inject option ranking trace step when options are detected
  if (options && options.length > 0) {
    const recommended = options.filter(o => o.recommendation === 'RECOMMEND').map(o => `"${o.text}"`).join(', ') || 'none';
    const deferred    = options.filter(o => o.recommendation === 'DEFER').map(o => `"${o.text}"`).join(', ')    || 'none';
    const rejected    = options.filter(o => o.recommendation === 'REJECT').map(o => `"${o.text}"`).join(', ')   || 'none';
    reasoningTrace.push({
      step:       'Option Ranking',
      reasoning:  `Detected ${options.length} discrete options in query. ` +
                  `RECOMMENDED: ${recommended}. ` +
                  `DEFERRED: ${deferred}. ` +
                  `REJECTED: ${rejected}. ` +
                  `Rankings are based on evidence alignment, reversibility, and causal validity.`,
      confidence: 0.90,
    });
  }

  reasoningTrace.push({
    step:       'Output Guard',
    reasoning:  'Non-DECISION intent — APPROVED verdict is explicitly blocked. ' +
                'This is a SYSTEM ASSESSMENT, not a governance approval.',
    confidence: 1.0,
  });

  const drivers: string[] = [
    `Metric: ${metric.replace(/_/g, ' ').toLowerCase()}`,
    `Severity: ${severity}`,
    magnitude !== null ? `Magnitude: ${magnitude}%` : 'Magnitude: not specified',
  ];

  // recommendedDirection is the committed first section — always built, never neutral
  // timeframeConflict is passed so the direction never says "Act immediately" for ambiguous signals
  const recommendedDirection = buildRecommendedDirection(metric, severity, content, options, timeframeConflict);

  // executiveSummary is the pure assessment (no option ranking mixed in)
  const executiveSummary = content.assessment;

  // changeMindFactors: base content + option ranking entries when present
  const changeMindFactors: string[] = [...content.changeMind];
  if (options && options.length > 0) {
    changeMindFactors.push(...buildOptionChangeMindEntries(options));
  }

  return {
    framework:            `diagnostic-${metric.toLowerCase().replace(/_/g, '-')}`,
    confidence:           severity === 'CRITICAL' ? 0.72 : severity === 'HIGH' ? 0.76 : 0.68,
    confidenceDrivers:    drivers,
    verdict,
    providerDisplayName:  'Solomon Diagnostic Engine',
    executiveSummary,
    nextSteps:            [...content.immediateActions, ...content.strategicFixes],
    keyRisks:             content.causes,
    changeMindFactors,
    reasoningTrace,
    rawModel:             'solomon-diagnostic-v1',
    intentType:           'DIAGNOSTIC',
    severity,
    systemAssessment:     content.assessment,
    recommendedDirection,
    ...(options && options.length > 0 ? { optionRanking: options } : {}),
  };
}

