import { existsSync, readFileSync } from 'node:fs';

// Aggregate proof for the shared Evidence Square + native/voice runtime repair.
// Engines may retain internal adapters/editors, but no engine owns a separate
// result destination in the primary Solomon shell.
const assert = (c, m) => { if (!c) throw new Error(m); };

const files = [
  'app/src/dashboard/activeMissionStore.ts',
  'app/src/dashboard/components/ActiveMissionSurface.tsx',
  'app/src/dashboard/components/NodeProjectList.tsx',
  'app/src/dashboard/components/SolomonDashboardContent.tsx',
  'app/src/dashboard/components/ConnectorSettingsBoard.tsx',
  'app/src/dashboard/components/GlobalSolomonCommandComposer.tsx',
  'app/src/dashboard/components/DecisionConsoleOrbAnswer.tsx',
  'app/src/dashboard/orbModeStore.ts',
  'app/src/dashboard/globalVoiceUiCommand.ts',
  'app/src/dashboard/useSolomonVoiceCapture.ts',
  'app/src/dashboard/solomonHolographicUiConfig.ts',
  'app/src/App.tsx',
  'server/src/runtime/internet-governance.ts',
  'tests/decision-console-shapeshift/run.ts',
  'tests/native-runtime-readiness/run.ts',
  'tests/voice-runtime-capture/run.ts',
  'package.json',
];
for (const f of files) assert(existsSync(f), `missing ${f}`);
const all = files.map((f) => readFileSync(f, 'utf8')).join('\n');

// ── Required selectors ──
for (const selector of [
  'node-project-list', 'node-project-card', 'node-project-new-action', 'node-project-open-action',
  'decision-console-surface', 'persistent-evidence-orb', 'data-engine-result-surface', 'data-live-evidence-wall', 'data-live-evidence-pane', 'active-node-project-list',
  'single-command-environment-proof',
  'native-runtime-diagnostics', 'native-runtime-blocker', 'native-runtime-enable-action', 'native-runtime-live-proof',
  'voice-capture-diagnostics', 'mic-permission-state', 'speech-recognition-state', 'wake-runtime-state', 'push-to-talk-runtime-state', 'captured-transcript-review',
  'evidence-native-repair-action', 'evidence-live-source-card', 'evidence-retrieval-attempted',
]) assert(all.includes(selector), `missing selector ${selector}`);

// ── Active modes ──
for (const mode of ['idle', 'evidence_gathering', 'evidence_ready', 'codegen_workspace', 'titan_workspace', 'fabrication_workspace', 'connector_permission', 'connector_proposal', 'local_device_fallback', 'settings_activation']) {
  assert(all.includes(`'${mode}'`), `missing active mode ${mode}`);
}

// ── Voice states ──
for (const state of ['VOICE_OFF', 'MIC_PERMISSION_REQUIRED', 'SPEECH_RECOGNITION_UNAVAILABLE', 'PUSH_TO_TALK_READY', 'CAPTURING_COMMAND', 'TRANSCRIPT_REVIEW', 'LISTENING_FOR_WAKE', 'WAKE_DETECTED', 'WAKE_UNSUPPORTED', 'ELECTRON_MIC_PERMISSION_REQUIRED', 'TEXT_ONLY_FALLBACK']) {
  assert(all.includes(state), `missing voice state ${state}`);
}

// ── Native runtime repair markers ──
for (const marker of ['SOLOMON_NATIVE_DIRECT_ACQUISITION', 'directAcquisitionMode', 'toggleInternetAccess', 'enableNativeRetrieval', 'getConnectivityStatus', 'discoverMissionRuntimeNativeSearchCandidates', 'deriveActiveMode', 'getUserMedia', 'requestMic', 'wakeServiceBlockedRef', 'NodeProjectList']) {
  assert(all.includes(marker), `missing wiring marker ${marker}`);
}

// ── Required copy ──
for (const copy of [
  'Projects live here. Start new work from Solomon.',
  'Use the Decision Console to route a new mission.',
  'This node activates when Solomon routes work here.',
  'Native retrieval is blocked because: ',
  'Allow native retrieval from this machine.',
  'Provider API keys are not required for native retrieval.',
  'Live sources become evidence cards.',
  'Microphone permission is required for speech input.',
  'This browser/runtime does not support continuous wake listening; push-to-talk is available.',
  'Voice input is unavailable; typed fallback uses the same route.',
]) assert(all.includes(copy), `missing copy ${copy}`);

// ── Registered scripts ──
for (const script of ['solomon:decision-console-shapeshift-proof', 'test:decision-console-shapeshift', 'test:native-runtime-readiness', 'test:voice-runtime-capture']) {
  assert(all.includes(script), `missing npm script ${script}`);
}

// ── AskSolomonGlobal is not mounted as a second command environment ──
const appSrc = readFileSync('app/src/App.tsx', 'utf8');
assert(!/\n\s*<AskSolomonGlobal[\s\n]/.test(appSrc), 'AskSolomonGlobal must not be mounted');
assert(!appSrc.includes('DecisionConsoleShapeshiftShell') && !appSrc.includes('ActiveWorkspaceSurface'), 'duplicate workspace shell must not be mounted');
assert(!appSrc.includes('<SpatialWalkthrough'), 'Explore must not own Titan/spatial results');
assert(appSrc.includes("case 'explore':") && appSrc.includes("case 'titan': return 'chat'"), 'Titan/spatial routes must converge on the Decision Console');

// ── No fake-readiness / auto-execution markers introduced ──
for (const unsafe of ['gmailSent: true', 'smsSent: true', 'noAutoExecution: false', 'hiddenInternetAllowed: true']) {
  assert(!all.includes(unsafe), `unsafe marker ${unsafe}`);
}

console.log('DECISION_CONSOLE_SHAPESHIFT_PROOF PASS');
