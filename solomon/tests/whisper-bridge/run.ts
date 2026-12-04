#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveVoiceAdapterStatus, captureLocalAsrTranscript } from '../../server/src/runtime/voice-adapter-runtime.js';
import { resolveWhisperBridge, resolveBridgeScriptPath, looksLikeWhisperModel } from '../../server/src/runtime/native-control/whisper-bridge-runtime.js';
import { getSovereignVoiceFoundationStatus } from '../../server/src/runtime/native-control/sovereign-voice-foundation.js';

function sleep(ms: number): Promise<void> { return new Promise((r) => { setTimeout(r, ms); }); }
function asrResidueDirs(): string[] {
  try { return readdirSync(tmpdir()).filter((n) => n.startsWith('solomon-asr-')); } catch { return []; }
}

interface Result { test: string; pass: boolean; detail: string }
const results: Result[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function toolAvailable(cmd: string): boolean {
  return spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [cmd], { encoding: 'utf8' }).status === 0;
}
function asrResidueCount(): number {
  try {
    return readdirSync(tmpdir()).filter((n) => n.startsWith('solomon-asr-')).length;
  } catch { return 0; }
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON LOCAL ASR (whisper.cpp bridge) — RUNTIME');
  console.log('============================================================\n');

  const bridge = resolveWhisperBridge();

  // --- Always-true governance/shape assertions -----------------------------
  check('resolver requires no provider token', bridge.providerTokenRequired === false, `providerTokenRequired=${bridge.providerTokenRequired}`);
  check('resolver retains no raw audio', bridge.rawAudioRetention === 'none', `rawAudioRetention=${bridge.rawAudioRetention}`);
  check('resolver availability implies a concrete command', !bridge.available || Boolean(bridge.command && bridge.whisperCli && bridge.model), `available=${bridge.available}`);

  // --- Portability: bridge resolves from a deep (dist-layout) module dir ----
  // Simulate the real tsc output location server/dist/server/src/runtime/native-control.
  const repoRoot = process.cwd().endsWith('/server') ? join(process.cwd(), '..') : process.cwd();
  const simulatedDistDir = join(repoRoot, 'server/dist/server/src/runtime/native-control');
  const fromDist = resolveBridgeScriptPath(simulatedDistDir);
  check('bridge script resolves from a deep dist-layout module dir', fromDist !== null && fromDist.endsWith('scripts/solomon-whisper-bridge.mjs'), `fromDist=${fromDist}`);

  // --- Honesty: model magic-byte validation --------------------------------
  check('a non-model file is rejected as a whisper model', looksLikeWhisperModel('/etc/hosts') === false, 'looksLikeWhisperModel(/etc/hosts)=false');
  if (bridge.available && bridge.model) {
    check('the resolved model passes the ggml/gguf magic check', looksLikeWhisperModel(bridge.model) === true, `model=${bridge.model}`);
  }

  // --- No fake readiness via the SOLOMON_LOCAL_ASR_COMMAND env seam ---------
  const savedEnv = process.env.SOLOMON_LOCAL_ASR_COMMAND;
  try {
    process.env.SOLOMON_LOCAL_ASR_COMMAND = 'node /solomon-nonexistent-bridge-xyz.mjs';
    const status = resolveVoiceAdapterStatus();
    check('env command pointing at a missing script does NOT report the bridge available', status.localAsr.captureBridgeAvailable === false, `captureBridgeAvailable=${status.localAsr.captureBridgeAvailable}`);
    check('env command pointing at a missing script does NOT report LOCAL_READY', getSovereignVoiceFoundationStatus().sttState !== 'LOCAL_READY', `sttState=${getSovereignVoiceFoundationStatus().sttState}`);
  } finally {
    if (savedEnv === undefined) delete process.env.SOLOMON_LOCAL_ASR_COMMAND;
    else process.env.SOLOMON_LOCAL_ASR_COMMAND = savedEnv;
  }

  // --- Signal-safe raw-audio discard: SIGTERM the bridge mid-capture --------
  const bridgePath = resolveBridgeScriptPath();
  if (bridgePath && (toolAvailable('rec') || toolAvailable('sox'))) {
    const before = asrResidueDirs().length;
    const child = spawn('node', [bridgePath], { stdio: ['pipe', 'ignore', 'ignore'] });
    child.stdin.end(`${JSON.stringify({ captureSeconds: 12 })}\n`);
    let appeared = false;
    for (let i = 0; i < 40; i += 1) { await sleep(100); if (asrResidueDirs().length > before) { appeared = true; break; } }
    child.kill('SIGTERM');
    // Cleanup is async (signal handler → discardActiveWork). Poll for residue to
    // settle back to baseline rather than a fixed wait, so this stays robust
    // under heavy concurrent load (the earlier fixed 700ms could flake).
    let after = asrResidueDirs().length;
    for (let i = 0; i < 50 && after > before; i += 1) { await sleep(100); after = asrResidueDirs().length; }
    check('SIGTERM during capture discards the workdir (no raw-audio residue leaks)', after <= before, `capture-dir-appeared=${appeared} residueBefore=${before} residueAfter=${after}`);
  }

  const sayAvailable = process.platform === 'darwin' && toolAvailable('say');

  if (bridge.available && sayAvailable) {
    console.log('  (whisper.cpp + say resolved — exercising real local transcription)\n');
    // Clip name must NOT start with `solomon-asr-` (the bridge's temp-dir prefix)
    // so the raw-audio residue check does not count our own fixture.
    const clip = join(tmpdir(), `solomon-voice-clip-${process.pid}.wav`);
    spawnSync('say', ['-o', clip, '--data-format=LEI16@16000', 'hey solomon check the pipeline status'], { encoding: 'utf8' });
    assert.ok(existsSync(clip), 'expected say to produce a test clip');

    try {
      const residueBefore = asrResidueCount();
      const res = await captureLocalAsrTranscript({ audioPath: clip, wakePhrase: 'Hey Solomon' });
      const residueAfter = asrResidueCount();
      const lower = res.transcript.toLowerCase();

      check('real seam returns a non-empty local transcript', res.transcript.trim().length > 0, JSON.stringify(res.transcript));
      check('transcript recognizes the spoken content', lower.includes('solomon') && lower.includes('pipeline'), lower);
      check('wake phrase is detected in the transcript', res.wakePhraseDetected === true, `wakePhraseDetected=${res.wakePhraseDetected}`);
      check('seam reports no raw audio retention', res.rawAudioRetention === 'none', `rawAudioRetention=${res.rawAudioRetention}`);
      check('local provider is used (not cloud)', res.provider === 'local_asr', `provider=${res.provider}`);
      check('raw audio is discarded — no bridge temp residue left behind', residueAfter <= residueBefore, `before=${residueBefore} after=${residueAfter}`);

      const status = resolveVoiceAdapterStatus();
      check('voice adapter auto-detected the whisper bridge', status.localAsr.captureBridgeAvailable === true && status.localAsr.bridgeSource === 'auto-whisper', `bridgeSource=${status.localAsr.bridgeSource}`);
      check('STT foundation state flips to LOCAL_READY', getSovereignVoiceFoundationStatus().sttState === 'LOCAL_READY', 'sttState=LOCAL_READY');
    } finally {
      try { rmSync(clip, { force: true }); } catch { /* best effort */ }
    }
  } else {
    console.log('  (whisper.cpp or say not resolved — asserting honest degrade, no fake readiness)\n');
    const voice = getSovereignVoiceFoundationStatus();
    check('STT is not falsely reported LOCAL_READY without a local bridge', voice.sttState !== 'LOCAL_READY' || bridge.available, `sttState=${voice.sttState}`);
    check('resolver reason explains how to activate local STT', /whisper/i.test(bridge.reason), bridge.reason);
  }

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  assert.equal(failed.length, 0, `whisper bridge runtime checks failed: ${failed.map((r) => r.test).join('; ')}`);
  console.log('WHISPER_BRIDGE_RUNTIME_PASS\n');
}

main();
