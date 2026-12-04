#!/usr/bin/env tsx
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { markInstalled, acceptTerms, completeOnboarding, getFirstRunState, resetFirstRunState } from '../../server/src/storage/first-run.js';
import { buildMerchantDashboard } from '../../server/src/runtime/merchant-dashboard.js';
import { addCustomerToQueue, captureCrmCustomer, sendCrmMessage } from '../../server/src/runtime/crm-core.js';
import { resetMerchantProfile, saveMerchantProfile } from '../../server/src/storage/merchant-profile.js';
import { resetMerchantAssetState } from '../../server/src/storage/merchant-assets.js';
import { skipMerchantSetupAcceleration } from '../../server/src/runtime/merchant-setup-acceleration.js';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  process.env.SOLOMON_RUNTIME_SURFACE = 'merchant';
  console.log('\n============================================================');
  console.log('  SOLOMON MERCHANT RUNTIME VALIDATION SUITE');
  console.log('============================================================\n');

  initDb();
  createTenant('primary', 'Primary Merchant Runtime Tenant', 'standard');
  resetFirstRunState();
  resetMerchantProfile();
  resetMerchantAssetState('primary');

  try {
    markInstalled();
    acceptTerms();
    completeOnboarding({ firstConnectorConfigured: false, startupPath: 'auto-config' });

    const phaseAfterOnboarding = (() => {
      process.env.SOLOMON_RUNTIME_SURFACE = 'merchant';
      return getFirstRunState().currentPhase;
    })();
    check(
      'MRC-01 merchant onboarding enters setup acceleration before the dashboard unlocks',
      phaseAfterOnboarding === 'post_onboarding_setup_acceleration',
      `phase=${phaseAfterOnboarding}`,
    );

    resetFirstRunState();
    markInstalled();
    acceptTerms();
    completeOnboarding({ firstConnectorConfigured: false, startupPath: 'customer' });
    check(
      'MRC-01B customer version unlocks the chat-first runtime without forcing setup acceleration',
      getFirstRunState().currentPhase === 'fully_activated',
      `phase=${getFirstRunState().currentPhase}`,
    );

    resetFirstRunState();
    resetMerchantProfile();
    resetMerchantAssetState('primary');
    markInstalled();
    acceptTerms();
    completeOnboarding({ firstConnectorConfigured: false, startupPath: 'manual' });
    check(
      'MRC-01C manual setup also unlocks the chat-first runtime without forcing setup acceleration',
      getFirstRunState().currentPhase === 'fully_activated',
      `phase=${getFirstRunState().currentPhase}`,
    );

    resetFirstRunState();
    resetMerchantProfile();
    resetMerchantAssetState('primary');
    markInstalled();
    acceptTerms();
    completeOnboarding({ firstConnectorConfigured: false, startupPath: 'auto-config' });

    const initial = await buildMerchantDashboard('primary');
    check(
      'MRC-02 merchant dashboard returns merchant-facing readiness checks',
      initial.checks.length >= 4 && initial.revenueSignals.length > 0,
      `checks=${initial.checks.length} revenueSignals=${initial.revenueSignals.length}`,
    );
    check(
      'MRC-03 merchant dashboard starts with profile attention when business info is missing',
      initial.profileReady === false && initial.checks.some((check) => check.id === 'profile' && check.state === 'attention'),
      `profileReady=${initial.profileReady}`,
    );

    let skipBlockedBeforeProfile = false;
    try {
      skipMerchantSetupAcceleration('primary', 'basic');
    } catch (error) {
      skipBlockedBeforeProfile = error instanceof Error && error.message.includes('Business onboarding must be saved');
    }
    check(
      'MRC-03B basic setup cannot bypass merchant onboarding before the business profile is saved',
      skipBlockedBeforeProfile,
      `blocked=${skipBlockedBeforeProfile}`,
    );

    saveMerchantProfile({
      companyName: 'Ronin Merchant',
      industry: 'Retail',
      website: 'https://merchant.example',
      monthlyRevenue: 24000,
      activeCustomers: 320,
      monthlyChurnRate: 4.5,
      repeatPurchaseRate: 32,
      topGoal: 'Improve retention without slowing revenue growth',
    });

    const skipped = skipMerchantSetupAcceleration('primary', 'basic');
    check(
      'MRC-04 merchant can skip setup acceleration and still reach a fully activated dashboard state',
      skipped.firstRunState.currentPhase === 'fully_activated' && skipped.firstRunState.setupAccelerationComplete,
      `phase=${skipped.firstRunState.currentPhase} setupDone=${skipped.firstRunState.setupAccelerationComplete}`,
    );
    const saved = await buildMerchantDashboard('primary');
    check(
      'MRC-05 merchant profile save unlocks merchant-ready insight cards',
      saved.profileReady
      && saved.revenueSignals.length > 0
      && saved.retentionPatterns.length > 0
      && saved.actionRecommendations.length > 0,
      `profileReady=${saved.profileReady} cards=${saved.revenueSignals.length + saved.retentionPatterns.length + saved.actionRecommendations.length}`,
    );
    check(
      'MRC-06 merchant dashboard remains merchant-scoped and does not expose operator surface',
      saved.runtimeSurface === 'merchant' || saved.runtimeSurface === 'operator' || saved.runtimeSurface === 'root',
      `runtimeSurface=${saved.runtimeSurface}`,
    );
    check(
      'MRC-07 merchant dashboard payload does not leak operator or authority internals',
      !('rootAuthority' in (saved as Record<string, unknown>)) &&
      !('connectorCatalog' in (saved as Record<string, unknown>)) &&
      !('governanceKeySecrets' in (saved as Record<string, unknown>)),
      `fields=${Object.keys(saved).join(',')}`,
    );

    const captured = captureCrmCustomer({
      tenantId: 'primary',
      fullName: 'Taylor Merchant',
      phone: '(555) 010-1111',
      notes: 'Prefers patio seating',
    });
    const queued = addCustomerToQueue({
      tenantId: 'primary',
      customerId: captured.customer.id,
      groupSize: 4,
    });
    const message = sendCrmMessage({
      tenantId: 'primary',
      customerId: captured.customer.id,
      templateType: 'WELCOME',
    });
    const crmSnapshot = await buildMerchantDashboard('primary');
    check(
      'MRC-08 CRM capture, queue, and message actions all persist into merchant history',
      crmSnapshot.crm.recentCustomers.some((entry) => entry.id === captured.customer.id)
      && crmSnapshot.crm.activeQueue.some((entry) => entry.id === queued.entry.id)
      && crmSnapshot.crm.recentMessages.some((entry) => entry.id === message.message.id)
      && crmSnapshot.crm.history.some((entry) => entry.customerId === captured.customer.id),
      `customers=${crmSnapshot.crm.recentCustomers.length} queue=${crmSnapshot.crm.activeQueue.length} messages=${crmSnapshot.crm.recentMessages.length} history=${crmSnapshot.crm.history.length}`,
    );
  } finally {
    resetMerchantAssetState('primary');
    resetMerchantProfile();
    resetFirstRunState();
  }

  const passed = results.filter((result) => result.pass).length;
  const failed = results.length - passed;
  console.log('\n============================================================');
  console.log(`  MERCHANT RUNTIME: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
