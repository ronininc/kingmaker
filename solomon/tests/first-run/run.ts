#!/usr/bin/env tsx
import { initDb } from '../../server/src/storage/db.js';
import {
  acceptTerms,
  completeOnboarding,
  CURRENT_TERMS_VERSION,
  getFirstRunState,
  markInstalled,
  recordFirstConnectorActivation,
  resetFirstRunState,
} from '../../server/src/storage/first-run.js';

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
  process.env.SOLOMON_RUNTIME_SURFACE = 'operator';
  console.log('\n============================================================');
  console.log('  SOLOMON FIRST-RUN STATE VALIDATION SUITE');
  console.log('============================================================\n');

  initDb();
  resetFirstRunState();

  try {
    const initial = getFirstRunState();
    check(
      'FR-01 Clean state starts at first_run',
      initial.currentPhase === 'first_run'
      && initial.locked
      && !initial.installed
      && !initial.termsAccepted
      && !initial.onboardingComplete,
      `phase=${initial.currentPhase} locked=${initial.locked} installed=${initial.installed}`,
    );

    const installed = markInstalled();
    check(
      'FR-02 Install moves state to post_install_pre_terms',
      installed.currentPhase === 'post_install_pre_terms'
      && installed.installed
      && !installed.termsAccepted,
      `phase=${installed.currentPhase} installed=${installed.installed} terms=${installed.termsAccepted}`,
    );

    let blockedBeforeTerms = false;
    try {
      completeOnboarding({ firstConnectorConfigured: false });
    } catch (error) {
      blockedBeforeTerms = (error as Error).message.includes('Terms must be accepted');
    }
    check(
      'FR-03 Onboarding completion fails closed before terms',
      blockedBeforeTerms,
      'terms gate prevented onboarding completion before acceptance',
    );

    const accepted = acceptTerms();
    check(
      'FR-04 Terms acceptance unlocks onboarding phase',
      accepted.currentPhase === 'post_terms_pre_onboarding'
      && accepted.termsAccepted
      && accepted.termsVersion === CURRENT_TERMS_VERSION,
      `phase=${accepted.currentPhase} terms=${accepted.termsAccepted} version=${accepted.termsVersion}`,
    );

    const customerPath = completeOnboarding({
      firstConnectorConfigured: false,
      startupPath: 'customer',
    });
    check(
      'FR-05 Customer path unlocks the main runtime without setup acceleration',
      customerPath.currentPhase === 'fully_activated'
      && customerPath.onboardingComplete
      && customerPath.setupAccelerationComplete
      && !customerPath.firstConnectorConfigured,
      `phase=${customerPath.currentPhase} setupDone=${customerPath.setupAccelerationComplete} firstConnector=${customerPath.firstConnectorConfigured}`,
    );

    resetFirstRunState();
    markInstalled();
    acceptTerms();
    const autoConfigure = completeOnboarding({
      firstConnectorConfigured: false,
      startupPath: 'auto-config',
    });
    check(
      'FR-06 Auto Configure path opens setup acceleration even outside packaged merchant mode',
      autoConfigure.currentPhase === 'post_onboarding_setup_acceleration'
      && autoConfigure.onboardingComplete
      && !autoConfigure.setupAccelerationComplete,
      `phase=${autoConfigure.currentPhase} setupDone=${autoConfigure.setupAccelerationComplete}`,
    );

    resetFirstRunState();
    markInstalled();
    acceptTerms();
    const manualPath = completeOnboarding({
      firstConnectorConfigured: false,
      startupPath: 'manual',
    });
    check(
      'FR-07 Manual path can finish into the main runtime without forcing setup acceleration',
      manualPath.currentPhase === 'fully_activated'
      && manualPath.onboardingComplete
      && manualPath.setupAccelerationComplete,
      `phase=${manualPath.currentPhase} setupDone=${manualPath.setupAccelerationComplete}`,
    );

    resetFirstRunState();
    markInstalled();
    acceptTerms();
    const activationRecorded = recordFirstConnectorActivation('openai-primary');
    const connected = completeOnboarding({
      firstConnectorConfigured: true,
      firstConnectorId: 'openai-primary',
    });

    check(
      'FR-08 First connector activation is stored once and onboarding can finish connected',
      activationRecorded.firstConnectorConfigured
      && activationRecorded.firstConnectorId === 'openai-primary'
      && connected.currentPhase === 'fully_activated'
      && connected.firstConnectorConfigured
      && connected.firstActivationTimestamp !== null,
      `phase=${connected.currentPhase} connector=${connected.firstConnectorId} activatedAt=${connected.firstActivationTimestamp}`,
    );
  } finally {
    resetFirstRunState();
  }

  const passed = results.filter((result) => result.pass).length;
  const failed = results.length - passed;
  console.log('\n============================================================');
  console.log(`  FIRST-RUN STATE: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
