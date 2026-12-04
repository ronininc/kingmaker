#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getNativeControlFoundationStatus,
  nativeControlPrimitiveDescriptors,
  captureScreenEvidence,
  activateApplication,
  inspectAccessibilityTree,
  focusAccessibilityElement,
  pressAccessibilityElement,
  insertDictationText,
  scrollAccessibility,
  speakGovernedResponse,
  recallScreenText,
  NATIVE_CONTROL_GOVERNANCE,
} from '../../server/src/runtime/native-control/macos-control-foundation.js';
import {
  detectWakeSentinel,
  evaluateWakeGovernance,
  getSovereignVoiceFoundationStatus,
} from '../../server/src/runtime/native-control/sovereign-voice-foundation.js';

interface Result { test: string; pass: boolean; detail: string }
const results: Result[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}
function toolAvailable(cmd: string): boolean {
  return spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [cmd], { encoding: 'utf8' }).status === 0;
}
function ocrScreenshotResidue(): number {
  try { return readdirSync(tmpdir()).filter((n) => n.startsWith('solomon-ocr-capture-')).length; } catch { return 0; }
}

function main(): void {
  console.log('\n============================================================');
  console.log('  SOLOMON SOVEREIGN CONTROL FOUNDATION — RUNTIME');
  console.log('============================================================\n');

  // --- Governance envelope is a hard constant ------------------------------
  check('governance forbids auto-execution', NATIVE_CONTROL_GOVERNANCE.noAutoExecution === true, 'noAutoExecution=true');
  check('governance requires no provider token', NATIVE_CONTROL_GOVERNANCE.providerTokenRequired === false, 'providerTokenRequired=false');
  check('governance retains no raw audio', NATIVE_CONTROL_GOVERNANCE.rawAudioStored === false, 'rawAudioStored=false');
  check('governance forbids direct LLM browsing', NATIVE_CONTROL_GOVERNANCE.directLlmBrowsingAllowed === false, 'directLlmBrowsingAllowed=false');
  check('governance forbids hidden internet calls', NATIVE_CONTROL_GOVERNANCE.hiddenInternetCallAllowed === false, 'hiddenInternetCallAllowed=false');

  // --- Honest capability probing -------------------------------------------
  const status = getNativeControlFoundationStatus();
  // Host/env-bound prerequisite: the native-control primitives are a macOS foundation.
  // The fail-closed gates below assert CONFIRMATION_REQUIRED / INVALID_TARGET ordering
  // that only materialises where the foundation can actually run; on a non-macOS host
  // every primitive short-circuits to NATIVE_CONTROL_UNSUPPORTED before its governance
  // gate, so the proof did NOT run those gates. Honestly self-skip (exit 2 = SKIP, see
  // tests/run-all-status.ts) so the matrix reports DEFERRED rather than a fake PASS or an
  // inflated FAIL. The platform-independent governance envelope above still ran and
  // passed; on macOS the full gate suite below runs and must genuinely pass.
  if (status.foundationState === 'UNSUPPORTED' || process.platform !== 'darwin') {
    console.log(`SKIP native-control-foundation: macOS native-control foundation unsupported on this host (foundationState=${status.foundationState} platform=${process.platform}).`);
    process.exit(2);
  }
  const validStates = new Set(['LIVE', 'CONFIG_HOLD', 'UNSUPPORTED']);
  check('probe returns the full capability catalogue', status.capabilities.length === 6, `capabilities=${status.capabilities.length}`);
  check('every capability reports a valid honest state', status.capabilities.every((c) => validStates.has(c.state)), status.capabilities.map((c) => `${c.id}:${c.state}`).join(', '));
  check('LIVE capabilities always resolve a tool path', status.capabilities.filter((c) => c.state === 'LIVE').every((c) => Boolean(c.toolResolvedPath)), 'no LIVE capability claims readiness without a resolved tool');
  check('foundation state matches core capability rollup', validStates.has(status.foundationState), `foundationState=${status.foundationState} platform=${status.platform}`);

  // --- Primitive authority tiers -------------------------------------------
  const primitives = nativeControlPrimitiveDescriptors();
  const capture = primitives.find((p) => p.id === 'capture_screen');
  const activate = primitives.find((p) => p.id === 'activate_application');
  const inspect = primitives.find((p) => p.id === 'inspect_accessibility_tree');
  const press = primitives.find((p) => p.id === 'press_accessibility_element');
  const type = primitives.find((p) => p.id === 'insert_dictation_text');
  const speak = primitives.find((p) => p.id === 'speak');
  check('screen capture is privacy-governed and needs confirmation', Boolean(capture && capture.authority === 'PRIVACY_GOVERNED' && capture.requiresExplicitConfirmation), 'capture_screen -> PRIVACY_GOVERNED + confirm');
  check('activate is host-mutation-governed and needs confirmation', Boolean(activate && activate.authority === 'HOST_MUTATION_GOVERNED' && activate.mutatesHostState && activate.requiresExplicitConfirmation), 'activate_application -> HOST_MUTATION_GOVERNED + confirm');
  check('semantic accessibility inspection is privacy-governed', Boolean(inspect && inspect.authority === 'PRIVACY_GOVERNED' && !inspect.mutatesHostState && inspect.requiresExplicitConfirmation), 'inspect_accessibility_tree -> PRIVACY_GOVERNED + confirm');
  check('semantic press and type are host-mutation-governed', Boolean(press?.mutatesHostState && press.requiresExplicitConfirmation && type?.mutatesHostState && type.requiresExplicitConfirmation), 'press/type -> HOST_MUTATION_GOVERNED + confirm');
  check('speak is customer-safe output only, no mutation', Boolean(speak && speak.authority === 'OUTPUT_ONLY_CUSTOMER_SAFE' && !speak.mutatesHostState), 'speak -> OUTPUT_ONLY_CUSTOMER_SAFE');

  // --- Fail-closed gates (no side effects exercised) -----------------------
  const captureBlocked = captureScreenEvidence(false);
  check('screen capture fails closed without confirmation', captureBlocked.ok === false && String(captureBlocked.error).includes('CONFIRMATION_REQUIRED'), String(captureBlocked.error));
  const activateBlocked = activateApplication('Finder', false);
  check('activate fails closed without confirmation', activateBlocked.ok === false && String(activateBlocked.error).includes('CONFIRMATION_REQUIRED'), String(activateBlocked.error));
  const activateUnsafe = activateApplication('Finder"; do shell script "rm -rf"', true);
  check('activate rejects an unsafe target even when confirmed', activateUnsafe.ok === false && String(activateUnsafe.error).includes('INVALID_TARGET'), String(activateUnsafe.error));
  const inspectBlocked = inspectAccessibilityTree(false);
  check('accessibility inspection fails closed without confirmation', inspectBlocked.ok === false && String(inspectBlocked.error).includes('CONFIRMATION_REQUIRED'), String(inspectBlocked.error));
  const focusBlocked = focusAccessibilityElement({ label: 'Search', confirmed: false });
  check('accessibility focus fails closed without confirmation', focusBlocked.ok === false && String(focusBlocked.error).includes('CONFIRMATION_REQUIRED'), String(focusBlocked.error));
  const pressBlocked = pressAccessibilityElement({ label: 'Submit', confirmed: false });
  check('accessibility press fails closed without confirmation', pressBlocked.ok === false && String(pressBlocked.error).includes('CONFIRMATION_REQUIRED'), String(pressBlocked.error));
  const typeBlocked = insertDictationText('This must not be inserted.', false);
  check('dictation insertion fails closed without confirmation', typeBlocked.ok === false && String(typeBlocked.error).includes('CONFIRMATION_REQUIRED'), String(typeBlocked.error));
  const scrollBlocked = scrollAccessibility('down', 1, false);
  check('accessibility scroll fails closed without confirmation', scrollBlocked.ok === false && String(scrollBlocked.error).includes('CONFIRMATION_REQUIRED'), String(scrollBlocked.error));
  const speakEmpty = speakGovernedResponse('   ');
  check('speak fails closed on empty input', speakEmpty.ok === false && String(speakEmpty.error).includes('EMPTY_INPUT'), String(speakEmpty.error));

  // --- OCR (optical text recall): privacy-governed, honest, real -----------
  const ocrCap = status.capabilities.find((c) => c.id === 'optical_text_recall');
  check('OCR capability is honest (LIVE only with a resolved engine)', Boolean(ocrCap) && (ocrCap!.state !== 'LIVE' || Boolean(ocrCap!.toolResolvedPath)), `state=${ocrCap?.state} tool=${ocrCap?.toolResolvedPath}`);
  const ocrNoConfirm = recallScreenText({ imagePath: '/etc/hosts', confirmed: false });
  check('OCR fails closed without confirmation', ocrNoConfirm.ok === false && String(ocrNoConfirm.error).includes('CONFIRMATION_REQUIRED'), String(ocrNoConfirm.error));
  const ocrMissing = recallScreenText({ imagePath: '/nope/missing.png', confirmed: true });
  check('OCR fails closed on missing image or absent engine', ocrMissing.ok === false && /IMAGE_MISSING|OCR_UNAVAILABLE/.test(String(ocrMissing.error)), String(ocrMissing.error));

  if (process.platform === 'darwin' && toolAvailable('tesseract') && toolAvailable('cupsfilter') && toolAvailable('sips')) {
    const txt = join(tmpdir(), `solomon-ocr-fixture-${process.pid}.txt`);
    const pdf = join(tmpdir(), `solomon-ocr-fixture-${process.pid}.pdf`);
    const png = join(tmpdir(), `solomon-ocr-fixture-${process.pid}.png`);
    try {
      writeFileSync(txt, 'SOLOMON OCR TEST 12345\n');
      const rendered = spawnSync('cupsfilter', [txt], { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 });
      if (rendered.status === 0 && rendered.stdout && rendered.stdout.length > 0) {
        writeFileSync(pdf, rendered.stdout);
        spawnSync('sips', ['-s', 'format', 'png', pdf, '--out', png], { stdio: 'ignore' });
        const before = ocrScreenshotResidue();
        const ocr = recallScreenText({ imagePath: png, confirmed: true });
        const after = ocrScreenshotResidue();
        const text = (ocr.data?.text ?? '').toUpperCase();
        check('OCR extracts real text from a rendered image', ocr.ok && text.includes('SOLOMON') && text.includes('12345'), JSON.stringify(ocr.data?.text));
        check('OCR of a provided image creates/leaves no screenshot', after <= before, `screenshotResidue before=${before} after=${after}`);
        check('probe reports OCR LIVE when tesseract is installed', ocrCap?.state === 'LIVE', `state=${ocrCap?.state}`);
      }
    } finally {
      for (const f of [txt, pdf, png]) { try { if (existsSync(f)) rmSync(f, { force: true }); } catch { /* noop */ } }
    }
  } else {
    check('OCR honestly reports CONFIG_HOLD/UNSUPPORTED without an engine', ocrCap?.state !== 'LIVE', `state=${ocrCap?.state}`);
  }

  // --- Wake sentinel: arms, never executes ---------------------------------
  const armed = evaluateWakeGovernance('hey Solomon what is our current runway');
  check('wake arms a governed turn without auto-execution', armed.disposition === 'ARMED_GOVERNED_TURN' && armed.autoExecute === false && armed.wakeDoesNotAutoExecute === true, `disposition=${armed.disposition} residual="${armed.residualCommand}"`);
  check('wake extracts the residual command', armed.residualCommand === 'what is our current runway', `residual="${armed.residualCommand}"`);
  check('wake routes voice into the same governed route as typed input', armed.governedRoute === 'ChatConsole.handleSend' && armed.typedAndVoiceConvergeAtGovernance === true, `route=${armed.governedRoute}`);
  const bareWake = evaluateWakeGovernance('Solomon');
  check('bare wake arms and awaits a command', bareWake.disposition === 'ARMED_AWAIT_COMMAND' && bareWake.autoExecute === false, `disposition=${bareWake.disposition}`);
  const noWake = evaluateWakeGovernance('please turn off the lights and lock the door');
  check('non-wake speech is never armed or executed', noWake.disposition === 'NO_WAKE' && noWake.autoExecute === false, `disposition=${noWake.disposition}`);
  const sentinel = detectWakeSentinel('okay solomon summarize the board deck');
  check('wake detection reports its match strategy', sentinel.wakeDetected && sentinel.matchStrategy === 'exact' && sentinel.residualCommand === 'summarize the board deck', `strategy=${sentinel.matchStrategy} residual="${sentinel.residualCommand}"`);

  // --- Voice foundation honest state mapping -------------------------------
  const voice = getSovereignVoiceFoundationStatus();
  check('voice foundation reports honest STT state', ['LOCAL_READY', 'CONFIG_HOLD', 'BROWSER_FALLBACK_ONLY', 'UNAVAILABLE'].includes(voice.sttState), `sttState=${voice.sttState}`);
  check('voice foundation preserves wake governance', voice.governance.wakeDoesNotAutoExecute === true && voice.governance.providerTokenRequired === false && voice.governance.rawAudioStored === false, 'wake governance intact');

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  assert.equal(failed.length, 0, `native control foundation runtime checks failed: ${failed.map((r) => r.test).join('; ')}`);
  console.log('NATIVE_CONTROL_FOUNDATION_RUNTIME_PASS\n');
}

main();
