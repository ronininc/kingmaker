import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Aggregate Decision Console UX proof. Marker-scan over the collapse surfaces:
// one global command composer, automatic routing + carryover mission store,
// voice-runtime states, visible evidence, connector toggle board + activation
// flow, native-online/provider-key copy, preview demotion, and scroll safety.
const assert = (c, m) => { if (!c) throw new Error(m); };

const files = [
  'app/src/dashboard/activeMissionStore.ts',
  'app/src/dashboard/useActiveMission.ts',
  'app/src/dashboard/components/GlobalSolomonCommandComposer.tsx',
  'app/src/dashboard/components/ActiveMissionSurface.tsx',
  'app/src/dashboard/components/ConnectorSettingsBoard.tsx',
  'app/src/dashboard/components/MissionIntakeFlow.tsx',
  'app/src/dashboard/components/SolomonDashboardContent.tsx',
  'app/src/dashboard/solomonHolographicUiConfig.ts',
  'app/src/components/SolomonDashboardFoundation.tsx',
  'app/src/App.tsx',
  'tests/decision-console-ux-routing/run.ts',
  'docs/SOLOMON_DECISION_CONSOLE_UX.md',
  'package.json',
];
for (const f of files) assert(existsSync(f), `missing ${f}`);
const all = files.map((f) => readFileSync(f, 'utf8')).join('\n');

// ── Required interface selectors ──
for (const selector of [
  'global-solomon-command-composer', 'scrollable-main-content', 'advanced-preview-collapsed',
  'active-mission-banner', 'mission-route-reason', 'active-workspace-surface', 'carried-user-command',
  'voice-runtime-state', 'wake-command-active', 'speech-capture-active', 'speech-transcript-output', 'transcript-send-to-decision-console',
  'visible-evidence-results', 'evidence-source-card', 'evidence-render-failure', 'evidence-local-only-state', 'evidence-demo-data-label', 'evidence-confidence', 'recommendation-after-evidence',
  'settings-toggle-board', 'connector-toggle-pill', 'connector-login-button', 'connector-state-pill', 'connector-last-proof', 'permission-revoke-button',
  'connector-activation-flow', 'connector-credential-required', 'connector-permission-required', 'connector-connected-state', 'connector-revoked-state',
  // PR #33 review corrections
  'native-retrieval-toggle', 'native-retrieval-status-pill', 'native-retrieval-proof', 'native-retrieval-blocked-reason', 'native-retrieval-test-button',
  'connector-mode-pill', 'connector-detection-state', 'connector-desired-state', 'connector-runtime-ready-state', 'connector-proof-action', 'connector-use-official-api-later',
  'evidence-native-requested-blocked', 'evidence-live-proof-state', 'evidence-blocked-reason',
  'node-autostart-active', 'node-standalone-input-demoted', 'node-carried-mission-started',
]) assert(all.includes(selector), `missing selector ${selector}`);

// ── Native retrieval truthful state model ──
for (const state of ['REQUESTED_ON', 'LOCAL_ONLY', 'LIVE_PROVEN', 'FAILED']) assert(all.includes(state), `missing native retrieval state ${state}`);
// ── Local-first connector modes ──
for (const mode of ['LOCAL_SIGNED_IN_APP', 'LOCAL_BROWSER_SESSION', 'LOCAL_DESKTOP_NOTIFICATION', 'OFFICIAL_OAUTH_API', 'MANUAL_EXPORT_IMPORT']) assert(all.includes(mode), `missing connector mode ${mode}`);
// ── True connector status vocabulary ──
for (const status of ['LOCAL_SESSION_NOT_DETECTED', 'LOCAL_CONTROL_REQUESTED', 'LOCAL_CONTROL_PROPOSAL_ONLY', 'OFFICIAL_API_READY', 'READY_FOR_DRAFT', 'READY_FOR_WRITE_CONFIRMATION']) assert(all.includes(status), `missing connector status ${status}`);
// ── New connector rows (local-first) ──
for (const row of ['Google Drive', 'SMS / MMS', 'Messages / iMessage', 'Push Notifications']) assert(all.includes(row), `missing connector row ${row}`);
// ── Safe native probe + runtime readiness (no secrets, no server reshape) ──
for (const marker of ['discoverMissionRuntimeNativeSearchCandidates', 'resolveEvidenceReadiness', 'officialCredentialFor', 'useNodeCarriedMission']) assert(all.includes(marker), `missing marker ${marker}`);

// ── Mission carryover contract fields ──
for (const field of ['missionId', 'originalUserCommand', 'classifiedIntent', 'targetWorkspace', 'routeReason', 'evidenceState', 'connectorState', 'permissionState', 'workTreeState', 'currentPhase']) {
  assert(all.includes(field), `missing mission field ${field}`);
}

// ── Voice runtime states ──
for (const state of ['IDLE', 'LISTENING_FOR_WAKE', 'WAKE_DETECTED', 'CAPTURING_COMMAND', 'TRANSCRIPT_REVIEW', 'ROUTING', 'SPEAKING', 'PUSH_TO_TALK_READY', 'TEXT_ONLY_FALLBACK', 'MIC_PERMISSION_REQUIRED', 'SPEECH_RECOGNITION_UNAVAILABLE']) {
  assert(all.includes(state), `missing voice state ${state}`);
}

// ── Connector toggle states ──
for (const state of ['OFF', 'ON', 'CONFIG_REQUIRED', 'PERMISSION_REQUIRED', 'READY', 'BLOCKED', 'UNAVAILABLE', 'PROPOSAL_ONLY']) {
  assert(all.includes(state), `missing connector state ${state}`);
}

// ── Required connectors present as pills ──
for (const label of ['Gmail', 'SMS / Twilio', 'Google Chat', 'Clover', 'Terminal Diagnostics', 'Google Calendar', 'Local Device Fallback', 'Browser Capture']) {
  assert(all.includes(label), `missing connector ${label}`);
}

// ── Required copy ──
for (const copy of [
  'Tell Solomon what you want. Solomon will route the work.',
  'One console. Many tools. Nothing executes without confirmation.',
  'Listening for ‘Hey Solomon’.', 'Wake detected.', 'Speak your command.',
  'I heard this. Review before routing.', 'Speech unavailable. Typed fallback uses the same route.',
  'Evidence appears before recommendation.', 'No live evidence rendered yet.',
  'Native retrieval failed or is unavailable.', 'Static examples are DEMO_DATA, not live evidence.',
  'Green means proven.', 'CONFIG_REQUIRED means credentials are missing.',
  'PERMISSION_REQUIRED means Solomon needs your approval.',
  'PROPOSAL_ONLY means I can prepare the action but cannot execute it yet.',
  'Provider API keys are optional reasoning adapters, not native internet access.',
  'Native retrieval does not require provider tokens.',
  'Connectors require their own login or credential setup.',
  'Credential archive not implemented; permission revoked and connector disabled for this session.',
  // Native retrieval truthful copy
  'Toggle ON means I am allowed to try. Green means proven.',
  'Native retrieval is requested, but not yet proven.',
  'Native retrieval is blocked: ', 'Native retrieval is ready.', 'Live retrieval proven at ', 'Turn off Local Only Mode.',
  // Local-first connector doctrine copy
  'Solomon uses your signed-in local apps first.',
  'Official API connectors are optional upgrades.',
  'Local app control still requires your permission.',
  'Solomon never reads or stores your passwords.',
  'Opening a logged-in app is not permission to send or change anything.',
  'Every write action still requires confirmation and audit.',
  // Node auto-start copy
  'Started from Solomon’s command.',
  'Use the main Decision Console to route a new mission.',
  // Evidence native-requested-blocked copy
  'Native retrieval requested but blocked',
]) assert(all.includes(copy), `missing copy ${copy}`);

// ── Wiring markers ──
for (const marker of [
  'GlobalSolomonCommandComposer', 'ConnectorSettingsBoard', 'DecisionConsoleEvidencePanel', 'ActiveMissionBanner',
  'routeActiveMission', 'setMissionEvidence', 'setMissionConnector', 'useActiveMission',
  'requestConnectorPermissionGrant', 'revokeConnectorPermissionGrantByConnector', 'confirmConnectorPermissionGrantByVoice',
  'solomon:decision-console-ux-proof', 'test:decision-console-ux-routing',
]) assert(all.includes(marker), `missing wiring marker ${marker}`);

// ── Exactly one global command composer is emitted across app/src ──
const NEEDLE = 'data-solomon-interface={SEL.globalCommandComposer}';
let composerEmitCount = 0;
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.(tsx?|jsx?)$/.test(entry.name)) composerEmitCount += readFileSync(full, 'utf8').split(NEEDLE).length - 1;
  }
};
walk('app/src');
assert(composerEmitCount === 1, `exactly one global command composer required, found ${composerEmitCount}`);

// ── No fake-readiness / auto-execution markers introduced ──
for (const unsafe of ['gmailSent: true', 'smsSent: true', 'cloverApplied: true', 'noAutoExecution: false', 'operatorConfirmationRequired: false', 'hiddenInternetAllowed: true', 'secretStored: true']) {
  assert(!all.includes(unsafe), `unsafe marker ${unsafe}`);
}

console.log('DECISION_CONSOLE_UX_PROOF PASS');
