#!/usr/bin/env tsx
// Renaming changes how the machine is ADDRESSED and nothing else. The load-
// bearing test is AID-05: a governed decision must come out byte-identical under
// two different names, because "it only changes the name" is a claim that has to
// be checked rather than intended.

import assert from 'node:assert/strict';
import {
  resolveAssistantIdentity, nameFromWakePhrase, aliasesFor, addressed,
  MACHINE_KEY, DEFAULT_NAME,
} from '../../server/src/runtime/assistant-identity.js';

const asMia = { SOLOMON_WAKE_PHRASE: 'Hey Mia' } as NodeJS.ProcessEnv;

async function main(): Promise<void> {
  let passed = 0;

  // AID-01: the name comes out of the wake phrase, with the form of address
  // stripped — "hey" is how you address someone, not part of their name.
  assert.equal(nameFromWakePhrase('Hey Mia'), 'Mia');
  assert.equal(nameFromWakePhrase('ok mia'), 'Mia');
  assert.equal(nameFromWakePhrase('okay  ATHENA'), 'Athena');
  assert.equal(nameFromWakePhrase('mia'), 'Mia');
  assert.equal(nameFromWakePhrase('hey iron sight'), 'Iron Sight');
  assert.equal(nameFromWakePhrase(''), DEFAULT_NAME, 'an empty phrase must not yield an empty name');
  assert.equal(nameFromWakePhrase('hey'), 'Hey', 'a bare prefix is the name; there is nothing else to take');
  console.log('PASS AID-01 the name is derived from the wake phrase, with the form of address stripped');
  passed += 1;

  // AID-02: renaming genuinely renames. The old name must STOP working — still
  // answering to "solomon" would be an extra name, not a rename.
  const mia = resolveAssistantIdentity(asMia);
  assert.equal(mia.name, 'Mia');
  assert.equal(mia.renamed, true);
  assert.ok(mia.aliases.includes('mia') && mia.aliases.includes('hey mia') && mia.aliases.includes('ok mia'));
  assert.ok(!mia.aliases.some((a) => a.includes('solomon')), 'the previous name must not survive a rename');
  console.log(`PASS AID-02 renaming to Mia yields ${mia.aliases.length} aliases and drops the old name entirely`);
  passed += 1;

  // AID-03: THE SEPARATION. The machine key never moves, so nobody can rename
  // their way out of their own audit history.
  const solomon = resolveAssistantIdentity({} as NodeJS.ProcessEnv);
  assert.equal(solomon.name, DEFAULT_NAME);
  assert.equal(solomon.renamed, false);
  assert.equal(mia.machineKey, MACHINE_KEY);
  assert.equal(solomon.machineKey, MACHINE_KEY);
  assert.equal(mia.machineKey, solomon.machineKey, 'the accountable identity must not move when the label does');
  console.log('PASS AID-03 the machine key is unchanged by a rename — the audit trail stays attached');
  passed += 1;

  // AID-04: the identity object exposes NO behavioural field. The only reliable
  // way to keep "the name never changes behaviour" true is to leave nothing for
  // behavioural code to branch on.
  const keys = Object.keys(mia).sort();
  assert.deepEqual(keys, ['aliases', 'machineKey', 'name', 'renamed', 'wakePhrase']);
  for (const k of keys) {
    assert.ok(!/persona|mode|style|tone|behavio|capab|permission|role|voice|model/i.test(k),
      `"${k}" is a field behavioural code could branch on; identity must carry naming only`);
  }
  console.log('PASS AID-04 identity carries naming only — there is no field behaviour could branch on');
  passed += 1;

  // AID-05: THE ONE THAT MATTERS. A governed decision under two names must be
  // identical in every field except the words used to address the operator.
  const { evaluateWakeGovernance, resolveWakeSentinelConfig, detectWakeSentinel } =
    await import('../../server/src/runtime/native-control/sovereign-voice-foundation.js');

  const saved = process.env.SOLOMON_WAKE_PHRASE;
  try {
    delete process.env.SOLOMON_WAKE_PHRASE;
    const asSolomon = evaluateWakeGovernance('hey solomon open the shop dashboard');
    process.env.SOLOMON_WAKE_PHRASE = 'Hey Mia';
    const renamed = evaluateWakeGovernance('hey mia open the shop dashboard');

    assert.equal(renamed.disposition, asSolomon.disposition);
    assert.equal(renamed.residualCommand, asSolomon.residualCommand, 'the command extracted must not depend on the name');
    for (const field of ['autoExecute', 'wakeDoesNotAutoExecute', 'typedAndVoiceConvergeAtGovernance',
                         'governedRoute', 'providerTokenRequired', 'rawAudioStored',
                         'directLlmBrowsingAllowed', 'hiddenInternetCallAllowed'] as const) {
      assert.deepEqual(renamed[field], asSolomon[field], `governance field "${field}" changed with the name`);
    }
    // Everything that is not the operator-facing wording is identical.
    const strip = (d: Record<string, unknown>) => JSON.stringify({ ...d, operatorMessage: null, matchedPhrase: null });
    assert.equal(strip(renamed), strip(asSolomon), 'a governed decision differed under a different name');
    console.log('PASS AID-05 a governed decision is identical under both names — renaming changes wording, not governance');
    passed += 1;

    // AID-06: and the old wake word genuinely stops working after a rename.
    assert.equal(detectWakeSentinel('hey solomon open the dashboard', resolveWakeSentinelConfig()).wakeDetected, false,
      'the old name still woke it — that is an additional name, not a rename');
    assert.equal(detectWakeSentinel('hey mia open the dashboard', resolveWakeSentinelConfig()).wakeDetected, true);
    console.log('PASS AID-06 after a rename the old wake word no longer wakes it, and the new one does');
    passed += 1;

    // AID-07: the operator-facing wording actually uses the chosen name, rather
    // than a literal that would silently survive the rename.
    assert.ok(/\bMia\b/.test(evaluateWakeGovernance('hey mia').operatorMessage));
    assert.ok(!/solomon/i.test(evaluateWakeGovernance('hey mia').operatorMessage));
    console.log('PASS AID-07 operator-facing wording uses the chosen name, with no surviving literal');
    passed += 1;
  } finally {
    if (saved === undefined) delete process.env.SOLOMON_WAKE_PHRASE;
    else process.env.SOLOMON_WAKE_PHRASE = saved;
  }

  // AID-08: the template helper is how a string stays rename-safe.
  assert.equal(addressed('{name} is ready, {name}.', mia), 'Mia is ready, Mia.');
  assert.equal(addressed('no placeholder here', mia), 'no placeholder here');
  assert.deepEqual(aliasesFor(''), [], 'an empty name must not produce a wake alias that matches everything');
  console.log('PASS AID-08 templates substitute the current name, and an empty name yields no aliases');
  passed += 1;

  console.log(`assistant identity PASS (${passed}/8)`);
}

main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
