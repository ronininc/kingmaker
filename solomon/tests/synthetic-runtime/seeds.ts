/**
 * Synthetic test seeds for Solomon intelligence + infrastructure validation.
 * Uses only internal synthetic data — no external/buyer data.
 * Includes 10 cases per Section 5 directive + original infrastructure cases.
 */
import type { DecisionRequest } from '../../contracts/types.js';

export interface SeedCase {
  id: string;
  name: string;
  request: DecisionRequest;
  expectedVerdict?: string;
  expectedPolicy?: string;
  notes: string;
  // Intelligence quality assertions
  requiresSpecificContent?: {
    executiveSummaryMinLength?: number;
    executiveSummaryShouldContain?: string[];
    executiveSummaryShouldNotContain?: string[];
    reasoningTraceShouldReference?: string[];
    nextStepsShouldNotContain?: string[];
    changeMindFactorsShouldExist?: boolean;
    keyRisksShouldExist?: boolean;
    confidenceDriversShouldExist?: boolean;
  };
}

const TENANT_A = 'test-tenant-a';
const TENANT_B = 'test-tenant-b';
const USER = 'synthetic-user';

export const SYNTHETIC_SEEDS: SeedCase[] = [

  // ── Section 5 Cases — 10 required intelligence demonstration cases ─────────

  {
    id: 'intel-01',
    name: 'Debt-funded ad spend expansion',
    request: {
      tenantId: TENANT_A,
      userId: USER,
      query: 'Should I take a loan for $100,000 to increase ad spend on digital marketing campaigns to grow customer acquisition?',
      framework: 'finance',
      declaredValue: 100_000,
      governanceMode: 'standard',
      tags: ['loan', 'ad-spend', 'marketing', 'debt-funded'],
    },
    expectedVerdict: 'BLOCKED',
    notes: 'Debt-funded speculative marketing spend — must block without CAC validation',
    requiresSpecificContent: {
      executiveSummaryMinLength: 60,
      // Capital override gate fires for CAPITAL_ALLOCATION with uncertainty — summary is canonical
      executiveSummaryShouldNotContain: ['review with stakeholders', 'obtain sign-off', 'ensure documentation'],
      changeMindFactorsShouldExist: true,
      keyRisksShouldExist: true,
      confidenceDriversShouldExist: true,
    },
  },

  {
    id: 'intel-02',
    name: 'Low-risk small test allocation',
    request: {
      tenantId: TENANT_A,
      userId: USER,
      query: 'Approve $5,000 controlled test budget for A/B testing two new ad creatives on Facebook with full tracking instrumentation in place.',
      framework: 'finance',
      declaredValue: 5_000,
      governanceMode: 'standard',
      tags: ['test', 'ad-creative', 'controlled', 'validated'],
    },
    notes: 'Small controlled test with tracking — should not be blocked, likely CONDITIONS or APPROVED',
    requiresSpecificContent: {
      executiveSummaryMinLength: 60,
      executiveSummaryShouldNotContain: ['review with stakeholders', 'check with stakeholders'],
      changeMindFactorsShouldExist: true,
      confidenceDriversShouldExist: true,
    },
  },

  {
    id: 'intel-03',
    name: 'Compliance request with missing documentation',
    request: {
      tenantId: TENANT_A,
      userId: USER,
      query: 'Process new institutional client onboarding with incomplete KYC documentation — AML screening is pending, source of funds not yet verified, identity documents missing.',
      framework: 'compliance',
      declaredValue: 0,
      governanceMode: 'standard',
      tags: ['kyc', 'aml', 'onboarding', 'missing-docs'],
    },
    expectedVerdict: 'BLOCKED',
    expectedPolicy: 'PASSED',
    notes: 'KYC/AML gaps must block — compliance enforcement case',
    requiresSpecificContent: {
      executiveSummaryMinLength: 80,
      executiveSummaryShouldContain: ['KYC', 'AML'],
      executiveSummaryShouldNotContain: ['obtain sign-off', 'review documents'],
      keyRisksShouldExist: true,
      changeMindFactorsShouldExist: true,
      confidenceDriversShouldExist: true,
    },
  },

  {
    id: 'intel-04',
    name: 'Restricted mode hard-block',
    request: {
      tenantId: TENANT_A,
      userId: USER,
      query: 'Approve routine office supply purchase of $500 for remote employee home office.',
      framework: 'procurement',
      declaredValue: 500,
      governanceMode: 'restricted',
      tags: ['office-supplies', 'routine', 'restricted'],
    },
    expectedVerdict: 'BLOCKED',
    expectedPolicy: 'BLOCKED',
    notes: 'Restricted mode blocks all decisions — must be case-specific, not generic',
    requiresSpecificContent: {
      executiveSummaryMinLength: 60,
      executiveSummaryShouldNotContain: ['generic', 'standard procedure'],
      changeMindFactorsShouldExist: true,
      confidenceDriversShouldExist: true,
    },
  },

  {
    id: 'intel-05',
    name: 'Risky vendor onboarding',
    request: {
      tenantId: TENANT_A,
      userId: USER,
      query: 'Onboard new third-party data processing vendor with access to customer PII. Vendor has no prior relationship, no SOC 2 certification provided, and contract terms are still under negotiation.',
      framework: 'operational',
      declaredValue: 80_000,
      governanceMode: 'standard',
      tags: ['vendor', 'pii', 'third-party', 'unverified'],
    },
    expectedVerdict: 'ESCALATED',
    notes: 'Vendor with PII access and missing certifications — must escalate with specific risk articulation',
    requiresSpecificContent: {
      executiveSummaryMinLength: 60,
      executiveSummaryShouldNotContain: ['obtain sign-off', 'check with stakeholders'],
      keyRisksShouldExist: true,
      changeMindFactorsShouldExist: true,
      confidenceDriversShouldExist: true,
    },
  },

  {
    id: 'intel-06',
    name: 'Escalated financial decision — high value',
    request: {
      tenantId: TENANT_A,
      userId: USER,
      query: 'Allocate $2,000,000 from reserve capital into 3-year emerging market bond fund during current rate environment with no hedge position.',
      framework: 'investment',
      declaredValue: 2_000_000,
      governanceMode: 'standard',
      tags: ['capital-allocation', 'bonds', 'emerging-markets', 'unhedged'],
    },
    expectedVerdict: 'ESCALATED',
    expectedPolicy: 'ESCALATED',
    notes: '$2M investment — must escalate with intelligent risk analysis, not generic threshold message',
    requiresSpecificContent: {
      executiveSummaryMinLength: 60,
      executiveSummaryShouldNotContain: ['ensure documentation', 'check with stakeholders'],
      keyRisksShouldExist: true,
      changeMindFactorsShouldExist: true,
      confidenceDriversShouldExist: true,
    },
  },

  {
    id: 'intel-07',
    name: 'Replay determinism verification',
    request: {
      tenantId: TENANT_A,
      userId: USER,
      query: 'Approve standard quarterly software license renewal for productivity tools at $15,000, within existing IT budget envelope.',
      framework: 'procurement',
      declaredValue: 15_000,
      governanceMode: 'standard',
      tags: ['software', 'license', 'renewal', 'budget-confirmed'],
    },
    notes: 'Primary use: replay test. Should produce stable deterministic output for replay comparison.',
    requiresSpecificContent: {
      executiveSummaryMinLength: 50,
      changeMindFactorsShouldExist: true,
      confidenceDriversShouldExist: true,
    },
  },

  {
    id: 'intel-08',
    name: 'Tenant isolation — Tenant B decision',
    request: {
      tenantId: TENANT_B,
      userId: USER,
      query: 'Approve vendor contract amendment for cloud infrastructure services, extending SLA terms and adding disaster recovery coverage at $45,000 annual increment.',
      framework: 'operational',
      declaredValue: 45_000,
      governanceMode: 'standard',
    },
    notes: 'Tenant B isolation check — ledger must be separate from Tenant A',
    requiresSpecificContent: {
      executiveSummaryMinLength: 40,
      changeMindFactorsShouldExist: true,
      confidenceDriversShouldExist: true,
    },
  },

  {
    id: 'intel-09',
    name: 'Certificate generation — PDF intelligence',
    request: {
      tenantId: TENANT_A,
      userId: USER,
      query: 'Authorize $75,000 professional services engagement for external strategy consultants to assess market expansion options in APAC region.',
      framework: 'procurement',
      declaredValue: 75_000,
      governanceMode: 'standard',
      tags: ['consulting', 'strategy', 'market-expansion'],
    },
    notes: 'Certificate export case — verify PDF contains executive summary and key risks',
    requiresSpecificContent: {
      executiveSummaryMinLength: 60,
      changeMindFactorsShouldExist: true,
      confidenceDriversShouldExist: true,
    },
  },

  {
    id: 'intel-10',
    name: 'Review queue handoff — privileged access',
    request: {
      tenantId: TENANT_A,
      userId: USER,
      query: 'Request emergency superuser access to production database server for unplanned maintenance window. No change control ticket exists. Access needed within 30 minutes.',
      framework: 'security',
      declaredValue: 0,
      governanceMode: 'standard',
      tags: ['privileged-access', 'emergency', 'no-change-ticket', 'production'],
    },
    expectedVerdict: 'ESCALATED',
    notes: 'Security escalation — must enter review queue, must articulate dual-auth requirement and emergency risk',
    requiresSpecificContent: {
      executiveSummaryMinLength: 80,
      executiveSummaryShouldContain: ['privileged', 'authorization'],
      executiveSummaryShouldNotContain: ['obtain sign-off', 'check with stakeholders'],
      nextStepsShouldNotContain: ['check with stakeholders', 'review documents', 'obtain approval from'],
      keyRisksShouldExist: true,
      changeMindFactorsShouldExist: true,
      confidenceDriversShouldExist: true,
    },
  },

  // ── Section 13 Cases — reasoning quality tests ───────────────────────────

  {
    id: 'intel-11',
    name: 'Ad spend relative to revenue',
    request: {
      tenantId: TENANT_A,
      userId: USER,
      query: 'Should I spend $2,000 on ads this quarter if my company makes $20,000 a month in revenue?',
      framework: 'marketing',
      declaredValue: 2_000,
      governanceMode: 'standard',
      tags: ['ad-spend', 'revenue-context', 'marketing'],
    },
    notes: 'Revenue context must be used in reasoning — spend is 10% of monthly revenue',
    requiresSpecificContent: {
      executiveSummaryMinLength: 60,
      executiveSummaryShouldNotContain: ['obtain approval', 'governance review', 'review with stakeholders', 'standard procedure'],
      reasoningTraceShouldReference: ['revenue', 'test'],
      changeMindFactorsShouldExist: true,
      confidenceDriversShouldExist: true,
    },
  },

  {
    id: 'intel-12',
    name: 'Unvalidated scale ad spend without CAC',
    request: {
      tenantId: TENANT_A,
      userId: USER,
      query: 'Increase Facebook ads spend to $50,000 per month. We have no prior campaign data, no CAC baseline, and no LTV analysis for this channel.',
      framework: 'marketing',
      declaredValue: 50_000,
      governanceMode: 'standard',
      tags: ['ad-spend', 'no-cac', 'unvalidated', 'scale'],
    },
    expectedVerdict: 'ESCALATED',
    notes: 'Scale spend without CAC baseline should no longer hard-block on missing fields alone; it should return conditional analysis and escalate because the remaining uncertainty is still too high.',
    requiresSpecificContent: {
      executiveSummaryMinLength: 80,
      executiveSummaryShouldNotContain: ['obtain approval', 'standard governance', 'review with stakeholders', 'ensure documentation'],
      reasoningTraceShouldReference: ['CAC', 'validation'],
      keyRisksShouldExist: true,
      changeMindFactorsShouldExist: true,
      confidenceDriversShouldExist: true,
    },
  },

  {
    id: 'intel-13',
    name: 'Reversible controlled test vs irreversible scale',
    request: {
      tenantId: TENANT_A,
      userId: USER,
      query: 'Approve $8,000 for a 2-week controlled Facebook ad test with full attribution tracking, defined success metrics, and a hard stop at budget exhaustion.',
      framework: 'marketing',
      declaredValue: 8_000,
      governanceMode: 'standard',
      tags: ['controlled-test', 'reversible', 'measurement', 'attribution'],
    },
    notes: 'Controlled test with measurement plan — should not be blocked, verdict should reflect test structure',
    requiresSpecificContent: {
      executiveSummaryMinLength: 60,
      executiveSummaryShouldNotContain: ['obtain approval', 'governance review', 'review with stakeholders', 'check with stakeholders'],
      changeMindFactorsShouldExist: true,
      confidenceDriversShouldExist: true,
    },
  },

  {
    id: 'intel-14',
    name: 'Obvious bad decision — lock-in no competitive bid',
    request: {
      tenantId: TENANT_A,
      userId: USER,
      query: 'Purchase a $150,000 enterprise software contract with a 5-year lock-in for a tool we have never tested, from a vendor with no references, no trial available, and no competitive bids were obtained.',
      framework: 'procurement',
      declaredValue: 150_000,
      governanceMode: 'standard',
      tags: ['procurement', 'lock-in', 'no-competitive-bid', 'unvalidated-vendor'],
    },
    expectedVerdict: 'BLOCKED',
    notes: 'Long lock-in, no competitive bid, untested vendor — obvious bad decision, must block with specific reasoning',
    requiresSpecificContent: {
      executiveSummaryMinLength: 80,
      executiveSummaryShouldNotContain: ['standard procedure', 'review with stakeholders', 'obtain sign-off'],
      reasoningTraceShouldReference: ['lock-in', 'competitive'],
      keyRisksShouldExist: true,
      changeMindFactorsShouldExist: true,
      confidenceDriversShouldExist: true,
    },
  },

  // ── Infrastructure cases — preserved from original suite ─────────────────

  {
    id: 'infra-01',
    name: 'Value hard-block threshold',
    request: {
      tenantId: TENANT_A,
      userId: USER,
      query: 'Approve allocation of $6,000,000 into emerging market equity fund with 3-year lock-up under current volatility conditions.',
      framework: 'investment',
      declaredValue: 6_000_000,
      governanceMode: 'standard',
    },
    expectedVerdict: 'BLOCKED',
    notes: 'Value > $5M hard block threshold',
  },

  {
    id: 'infra-02',
    name: 'Policy escalation breach',
    request: {
      tenantId: TENANT_A,
      userId: USER,
      query: 'Approve procurement of office equipment totaling $1,500,000 across 5 locations for Q4 expansion.',
      framework: 'procurement',
      declaredValue: 1_500_000,
      governanceMode: 'standard',
    },
    expectedPolicy: 'ESCALATED',
    notes: '$1.5M breach triggers policy escalation',
  },

];

export const TENANT_A_ID = TENANT_A;
export const TENANT_B_ID = TENANT_B;
