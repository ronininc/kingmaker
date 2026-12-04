
// SOLOMON_EXTERNAL_PROVIDER_READINESS_PATCH_V1
function solomonExternalProviderReadinessPatch() {
  return getExternalProviderReadiness();
}

import { getExternalProviderReadiness } from './external-provider-readiness.js';
import type {
  CrmCoreSnapshot,
  MerchantDashboardPayload,
  MerchantInsightCard,
  MerchantProfile,
  MerchantReadinessCheck,
} from '../../../contracts/types.js';
import { getCrmCoreSnapshot } from './crm-core.js';
import { getFirstRunState } from '../storage/first-run.js';
import { getMerchantAssetSummary } from '../storage/merchant-assets.js';
import { getMerchantProfile, merchantProfileReady } from '../storage/merchant-profile.js';
import { verifyGovernanceIntegrity } from './integrity-verifier.js';
import { buildMerchantDependencySummary } from './merchant-setup-acceleration.js';
import { resolveRuntimeSurface } from './runtime-surface.js';
import { resolveRuntimeSystemState } from './system-state.js';
import { buildMerchantTwin } from './merchant-twin.js';

const SUPPORT_URL = 'https://www.ronininc.org';

function card(
  id: string,
  title: string,
  insight: string,
  action: string,
  expectedImpactEstimate: string,
  confidenceFraming: string,
): MerchantInsightCard {
  return { id, title, insight, action, expectedImpactEstimate, confidenceFraming };
}

function readinessChecks(
  profileReady: boolean,
  firstRunComplete: boolean,
  runtimeState: Awaited<ReturnType<typeof resolveRuntimeSystemState>>,
  integrity: ReturnType<typeof verifyGovernanceIntegrity>,
): MerchantReadinessCheck[] {
  return [
    {
      id: 'activation',
      label: 'Activation',
      state: runtimeState.licenseActivation.activationState === 'ACTIVE' ? 'ready' : 'attention',
      detail: runtimeState.licenseActivation.summaryPlain,
    },
    {
      id: 'providers',
      label: 'Provider readiness',
      state: runtimeState.connectorSummary.externalConnectorReady || runtimeState.connectorReadiness === 'LOCAL_ONLY'
        ? 'ready'
        : 'attention',
      detail: runtimeState.connectorSummary.readinessPlain,
    },
    {
      id: 'integrity',
      label: 'Integrity',
      state: integrity.ok ? 'ready' : 'blocked',
      detail: integrity.ok
        ? 'Audit, license, update, key, and sealed-storage checks are passing.'
        : 'A hardening check failed and needs operator review before merchant rollout.',
    },
    {
      id: 'profile',
      label: 'Business profile',
      state: profileReady && firstRunComplete ? 'ready' : 'attention',
      detail: profileReady
        ? 'Business basics are saved for merchant-facing insights.'
        : 'Add basic business info so I can shape merchant-ready insight cards.',
    },
  ];
}

function revenueSignals(profile: MerchantProfile): MerchantInsightCard[] {
  if (profile.monthlyRevenue !== null && profile.activeCustomers && profile.activeCustomers > 0) {
    const revenuePerCustomer = profile.monthlyRevenue / profile.activeCustomers;
    return [
      card(
        'revenue-per-customer',
        'Revenue base',
        `Average revenue per active customer is about $${revenuePerCustomer.toFixed(2)} per month.`,
        'Focus next on the customer segments with the highest repeat value before expanding spend broadly.',
        'Better prioritization can protect the revenue already on the table and reduce waste.',
        'Medium confidence because this uses only the business facts saved in Solomon.',
      ),
    ];
  }

  if (profile.monthlyRevenue !== null) {
    return [
      card(
        'revenue-partial',
        'Revenue visibility',
        'Monthly revenue is saved, but active customer count is still missing.',
        'Add active customer count so I can estimate revenue quality and customer value more accurately.',
        'This will sharpen later revenue and retention guidance.',
        'High confidence because this is a direct data completeness check.',
      ),
    ];
  }

  return [
    card(
      'revenue-missing',
      'Revenue visibility',
      'Revenue signals are still limited because monthly revenue has not been saved yet.',
      'Add a simple monthly revenue estimate to unlock stronger merchant guidance.',
      'This will let Solomon turn setup data into more useful growth and retention signals.',
      'High confidence because this is based on missing business inputs, not a forecast.',
    ),
  ];
}

function retentionPatterns(profile: MerchantProfile): MerchantInsightCard[] {
  if (profile.monthlyChurnRate !== null) {
    if (profile.monthlyChurnRate >= 5) {
      return [
        card(
          'retention-high-churn',
          'Retention pressure',
          `Monthly churn is ${profile.monthlyChurnRate.toFixed(1)}%, which is a real retention warning.`,
          'Treat retention as the next operating priority and review where customers drop off before adding more acquisition spend.',
          'Reducing churn by even a small amount can protect future revenue without needing new customer spend.',
          'Medium confidence because the signal is clear, but the exact fix still depends on your offer and customer journey.',
        ),
      ];
    }
    return [
      card(
        'retention-steady',
        'Retention stability',
        `Monthly churn is ${profile.monthlyChurnRate.toFixed(1)}%, which looks more stable than a high-risk retention pattern.`,
        'Keep watching retention while pairing it with repeat purchase or usage signals so growth decisions stay grounded.',
        'Stable churn makes growth decisions easier to trust when revenue is rising too.',
        'Medium confidence because this is based on one saved retention measure, not the full customer journey.',
      ),
    ];
  }

  if (profile.repeatPurchaseRate !== null) {
    return [
      card(
        'retention-repeat-rate',
        'Repeat behavior',
        `Repeat purchase rate is ${profile.repeatPurchaseRate.toFixed(1)}%.`,
        'Track this beside churn so I can tell whether repeat behavior is offsetting customer loss or masking it.',
        'This improves retention clarity without adding a heavy setup burden.',
        'Medium confidence because repeat behavior helps, but it is not the same as full retention tracking.',
      ),
    ];
  }

  return [
    card(
      'retention-missing',
      'Retention visibility',
      'Retention patterns are still limited because churn or repeat rate has not been saved yet.',
      'Add either monthly churn or repeat purchase rate to unlock clearer merchant retention guidance.',
      'This will make later action recommendations more specific and credible.',
      'High confidence because this is a direct setup completeness check.',
    ),
  ];
}

function actionRecommendations(
  profile: MerchantProfile,
  checks: MerchantReadinessCheck[],
): MerchantInsightCard[] {
  const blockedChecks = checks.filter((check) => check.state !== 'ready');
  if (blockedChecks.some((check) => check.id === 'activation')) {
    return [
      card(
        'action-activation',
        'Activation first',
        'Outside connector work will stay limited until this install is activated.',
        'Finish activation before expecting outside-provider validation or live connector use.',
        'This clears the cleanest path to a full merchant rollout.',
        'High confidence because it follows Solomon’s enforced license posture.',
      ),
    ];
  }

  if (profile.topGoal) {
    return [
      card(
        'action-goal',
        'Next operating move',
        `Your top goal is "${profile.topGoal}". I will keep shaping output toward that outcome.`,
        'Use the merchant dashboard as the short list, then expand into governed insights once your inputs are current.',
        'This keeps setup lightweight while still giving you credible next actions.',
        'Medium confidence because the goal is user-declared and intentionally broad at this stage.',
      ),
    ];
  }

  return [
    card(
      'action-setup',
      'Finish basic setup',
      'I can already run in merchant mode, but it still needs your business goal to tighten the output.',
      'Add your top goal so the dashboard can prioritize the most relevant merchant actions.',
      'This turns general setup into faster business-facing guidance.',
      'High confidence because this is a direct setup dependency.',
    ),
  ];
}

export async function buildMerchantDashboard(tenantId: string): Promise<MerchantDashboardPayload> {
  const runtimeSurface = resolveRuntimeSurface();
  const profile = getMerchantProfile();
  const firstRun = getFirstRunState();
  const runtimeState = await resolveRuntimeSystemState();
  const integrity = verifyGovernanceIntegrity();
  const setupAssetSummary = getMerchantAssetSummary(tenantId);
  const dependencySummary = buildMerchantDependencySummary();
  const crm = getCrmCoreSnapshot(tenantId);
  const profileReady = merchantProfileReady(profile);
  const checks = readinessChecks(profileReady, !firstRun.locked, runtimeState, integrity);

  return {
    runtimeSurface,
    profile,
    profileReady,
    checks,
    revenueSignals: revenueSignals(profile),
    retentionPatterns: retentionPatterns(profile),
    actionRecommendations: actionRecommendations(profile, checks),
    crm,
    setupAssetSummary,
    dependencySummary,
    supportUrl: SUPPORT_URL,
    surfaceSummaryPlain: 'This merchant view keeps Solomon focused on business signals, action recommendations, and clear setup posture.',
    nextStepPlain: profileReady
      ? setupAssetSummary.totalAssets > 0
        ? 'Review the checks at the top, then use the cards below as your merchant-facing action list.'
        : 'Review the checks at the top, then add approved setup materials later if you want Solomon to index more business context.'
      : 'Add basic business info to unlock sharper merchant-facing insights.',
    merchantTwin: buildMerchantTwin(tenantId),
  };
}
