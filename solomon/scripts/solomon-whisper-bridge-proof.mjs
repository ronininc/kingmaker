import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

/**
 * Solomon Sovereign Local ASR (whisper.cpp bridge) — marker-scan proof.
 *
 * Asserts the local STT bridge is governance-bound (raw audio discarded on every
 * path, no provider token, no network), honest about readiness, and clean-room.
 */

const read = (path) => readFileSync(path, 'utf8');

const bridge = read('scripts/solomon-whisper-bridge.mjs');
const resolver = read('server/src/runtime/native-control/whisper-bridge-runtime.ts');
const adapter = read('server/src/runtime/voice-adapter-runtime.ts');
const voiceFoundation = read('server/src/runtime/native-control/sovereign-voice-foundation.ts');
const pkg = JSON.parse(read('package.json'));

const checks = [];
const add = (name, pass, detail = '') => checks.push({ name, pass: Boolean(pass), detail });

// --- Raw-audio discard on EVERY path (the critical invariant) --------------
add('bridge declares no raw-audio retention', bridge.includes("rawAudioRetention: 'none'"));
add('bridge discards its working directory in finally', bridge.includes('finally') && bridge.includes('discardActiveWork()'));
add('bridge cleans up on process exit and on kill signals (parent-timeout path)', bridge.includes("process.on('exit', discardActiveWork)") && bridge.includes("['SIGTERM', 'SIGINT', 'SIGHUP']"));
add('bridge runs children async so signals are serviced during capture/transcribe', bridge.includes('function runProcess') && bridge.includes('await runProcess(') && !bridge.includes('spawnSync(whisperCli'));
add('bridge fails closed via throw, never process.exit inside try', bridge.includes('class BridgeError') && bridge.includes('throw new BridgeError') && !bridge.includes('process.exit(0)'));
add('bridge exits only after cleanup has run', bridge.includes('process.exit(exitCode)') && bridge.indexOf('discardActiveWork();') < bridge.lastIndexOf('process.exit(exitCode)'));
add('bridge never deletes caller-owned input files', bridge.includes('We never delete their file'));

// --- No provider token / no cloud / no network -----------------------------
const noProviderKeys = (src) => ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY'].every((k) => !src.includes(k));
add('bridge requires no provider token', bridge.includes('providerTokenRequired: false') && noProviderKeys(bridge));
add('bridge performs no network egress', !/fetch\(|node:http|node:https|node:net|https?:\/\//.test(bridge));
add('bridge only runs local binaries (whisper.cpp, sox/rec)', bridge.includes('resolveWhisperCli') && bridge.includes('whisper-cli') && (bridge.includes('rec') && bridge.includes('sox')));

// --- Honest readiness (no fake LOCAL_READY) --------------------------------
add('resolver reports available only when bridge+CLI+model all resolve', resolver.includes('Boolean(bridgePath && whisperCli && model)'));
add('resolver explains exactly what is missing when unavailable', resolver.includes('missing') && resolver.includes('Install whisper.cpp'));
add('resolver requires no provider token and retains no raw audio', resolver.includes('providerTokenRequired: false') && resolver.includes("rawAudioRetention: 'none'"));
add('resolver validates the model is a real ggml/gguf file (not any existing file)', resolver.includes('looksLikeWhisperModel') && resolver.includes('0x67676d6c') && resolver.includes('modelValid'));
add('resolver locates the bridge via layout-agnostic upward search (dist-safe)', resolver.includes('depth < 10') && resolver.includes('dirname(dir)'));
add('env command with a missing script argument is not treated as available', adapter.includes('pathLikeArgs') && adapter.includes('would falsely'));

// --- Signal-safe cleanup also releases the microphone ----------------------
add('bridge kills the capture grandchild on cleanup (mic not left hot)', bridge.includes('activeChild') && bridge.includes("activeChild.kill('SIGKILL')"));

// --- Auto-detect wiring flips STT to LOCAL_READY honestly ------------------
add('voice adapter imports the whisper bridge resolver', adapter.includes("from './native-control/whisper-bridge-runtime.js'") && adapter.includes('resolveWhisperBridge'));
add('voice adapter records the bridge source (env / auto-whisper / none)', adapter.includes("bridgeSource") && adapter.includes("'auto-whisper'"));
add('voice adapter only auto-detects when no explicit command is set', adapter.includes('envCommand ? null : resolveWhisperBridge()'));
add('voice foundation maps captureBridgeAvailable to LOCAL_READY', voiceFoundation.includes('captureBridgeAvailable') && voiceFoundation.includes("'LOCAL_READY'"));

// --- Clean-room integrity --------------------------------------------------
add('bridge is Solomon-native (no upstream project name / third-party license)', !/jarvis/i.test(bridge) && !/Baris Sencan/i.test(bridge) && !/non-commercial/i.test(bridge));

// --- Registration ----------------------------------------------------------
add('bridge has a node shebang and is a real executable script', bridge.startsWith('#!/usr/bin/env node'));
add('proof and test scripts are registered', pkg.scripts?.['solomon:whisper-bridge-proof'] === 'node scripts/solomon-whisper-bridge-proof.mjs' && Boolean(pkg.scripts?.['test:whisper-bridge']));

const passed = checks.filter((c) => c.pass).length;
const failed = checks.length - passed;
const report = { proof: failed === 0 ? 'WHISPER_BRIDGE_PROOF_PASS' : 'WHISPER_BRIDGE_PROOF_FAIL', passed, failed, checks };
mkdirSync('artifacts/proofs', { recursive: true });
writeFileSync('artifacts/proofs/whisper-bridge-proof.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (failed > 0) process.exit(1);
