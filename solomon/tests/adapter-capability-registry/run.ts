#!/usr/bin/env tsx
import {
  ADAPTER_CAPABILITY_REGISTRY,
  getAdapterCapability,
  isAdapterCapabilityAllowedForAugust2,
  listAdapterCapabilitiesByClass,
  type AdapterCapabilityClass,
} from '../../server/src/runtime/adapter-capability-registry.js';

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

function idsFor(capabilityClass: AdapterCapabilityClass): string[] {
  return listAdapterCapabilitiesByClass(capabilityClass).map((capability) => capability.id);
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON ADAPTER CAPABILITY REGISTRY PROOF');
  console.log('============================================================\n');

  const requiredSafeNow = [
    'voice.capture',
    'voice.transcript_input',
    'voice.transcription',
    'voice.browser_fallback',
    'voice.local_asr',
    'voice.speech_output',
    'voice.wake_phrase_activation',
    'desktop.folder_picker',
    'files.upload_drag_drop',
    'evidence.card_enlargement',
    'demo.prompt_staging',
  ];
  const requiredGoverned = [
    'email.send',
    'calendar.edit',
    'shell.command',
    'browser.automation',
    'files.modify',
    'external.mutation',
  ];
  const requiredDeferred = [
    'desktop.full_control',
    'desktop.global_shortcuts',
    'voice.wake_word',
    'voice.local_asr_tts_runtime',
    'mobile.notifications',
    'agents.background',
  ];
  const requiredUnsafe = [
    'execution.ungoverned',
    'filesystem.destructive_without_confirmation',
    'evidence.external_validation_authority',
    'audit.bypass',
  ];

  check(
    'ACR-01 SAFE_NOW contains only release-safe presentation/bootstrap adapters',
    requiredSafeNow.every((id) => idsFor('SAFE_NOW').includes(id))
      && requiredSafeNow.every((id) => isAdapterCapabilityAllowedForAugust2(id)),
    'voice transcript, speech output, wake phrase activation, folder picker, upload, evidence enlargement, and demo staging are allowed adapters',
  );

  check(
    'ACR-02 mutating external actions require Solomon-governed confirmation',
    requiredGoverned.every((id) => idsFor('GOVERNED_CONFIRMATION_REQUIRED').includes(id))
      && requiredGoverned.every((id) => getAdapterCapability(id)?.userConfirmationRequired === true)
      && requiredGoverned.every((id) => getAdapterCapability(id)?.auditRequired === true),
    'email, calendar, shell, browser, file modification, and external mutation are confirmation-gated and audited',
  );

  check(
    'ACR-03 broad Hermes-style runtime dependencies are deferred after August 2',
    requiredDeferred.every((id) => idsFor('DEFERRED_AFTER_AUGUST_2').includes(id))
      && requiredDeferred.every((id) => getAdapterCapability(id)?.august2Use === 'deferred'),
    'full desktop control, global shortcuts, full wake-word engine, local ASR/TTS runtime, notifications, and background agents are deferred',
  );

  check(
    'ACR-04 unsafe authority bypasses are forbidden',
    requiredUnsafe.every((id) => idsFor('UNSAFE').includes(id))
      && requiredUnsafe.every((id) => getAdapterCapability(id)?.authorityBoundary === 'FORBIDDEN')
      && requiredUnsafe.every((id) => getAdapterCapability(id)?.august2Use === 'forbidden'),
    'ungoverned execution, destructive unconfirmed action, external evidence authority, and audit bypass are forbidden',
  );

  check(
    'ACR-05 adapters never remove Solomon core ownership',
    ADAPTER_CAPABILITY_REGISTRY.every((capability) => capability.solomonMustOwn.includes('governance'))
      && ADAPTER_CAPABILITY_REGISTRY.every((capability) => capability.solomonMustOwn.includes('audit authority')),
    'every capability preserves Solomon governance and audit authority',
  );

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  ADAPTER CAPABILITY REGISTRY: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
