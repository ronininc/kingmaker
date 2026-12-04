import { existsSync, readFileSync } from 'node:fs';

// Marker-scan proof for governed local-device fallback orchestration. An
// unsupported connector channel fails closed, then Solomon may offer allowlisted
// local-device alternatives — proposal-only, user-approved, audited. No
// background sending; no silent recipient substitution; no hidden app control.
const assert = (c, m) => { if (!c) throw new Error(m); };

const files = [
  'server/src/runtime/local-device-fallback-orchestration.ts',
  'server/src/routes/local-device-fallback-orchestration.ts',
  'server/src/index.ts',
  'app/src/dashboard/localDeviceFallbackOrchestration.ts',
  'app/src/dashboard/components/LocalDeviceFallbackPanel.tsx',
  'app/src/dashboard/solomonHolographicUiConfig.ts',
  'app/src/lib/api.ts',
  'tests/local-device-fallback-orchestration/run.ts',
  'package.json',
  'docs/SOLOMON_LOCAL_DEVICE_FALLBACK_ORCHESTRATION.md',
  'README.md',
];
for (const f of files) assert(existsSync(f), `missing ${f}`);
const all = files.map((f) => readFileSync(f, 'utf8')).join('\n');

for (const marker of [
  // runtime + contract
  'LocalDeviceFallbackRuntime', 'LOCAL_DEVICE_FALLBACK_CONTRACT', 'LOCAL_DEVICE_FALLBACK_TRUTH_BOUNDARIES',
  'sharedLocalDeviceFallbackRuntime', 'requestedChannelIsUnsupported', 'matchDemoContact',
  // route states
  'UNSUPPORTED_CHANNEL', 'LOCAL_DEVICE_FALLBACK_AVAILABLE', 'LOCAL_DEVICE_FALLBACK_PROPOSED',
  'LOCAL_DEVICE_FALLBACK_REQUIRES_CONFIRMATION', 'LOCAL_DEVICE_FALLBACK_UNAVAILABLE',
  // contact states
  'CONTACT_MATCH_REQUIRED', 'CONTACT_MATCH_CONFIRMED', 'CONTACT_MATCH_AMBIGUOUS', 'CONTACT_MATCH_UNAVAILABLE',
  // candidate labels
  'DEMO_LOCAL_DEVICE_CANDIDATE', 'OBSERVED_LOCAL_APP_CANDIDATE', 'DEMO_CONTACT_MATCH',
  // truth boundaries
  'localDeviceFallbackDoesNotBypassConnectors', 'userMustApproveAlternativeChannel', 'noSilentRecipientSubstitution',
  'noHiddenAppControl', 'noBackgroundSendWithoutConfirmation', 'allowlistedAppsOnly', 'adapterProven',
  // route
  'localDeviceFallbackOrchestrationRouter', '/discover', '/proposals', '/approve', '/execute', '/readiness', '/audits',
  "requireRoles(['ROOT'])", 'rootOnly',
  // index mount + api helpers
  '/api/local-device-fallback-orchestration',
  'discoverLocalDeviceFallback', 'createLocalDeviceFallbackProposal', 'approveLocalDeviceFallbackProposal',
  'executeLocalDeviceFallbackProposal', 'getLocalDeviceFallbackReadiness',
  // app model
  'isUnsupportedRequestedChannel', 'fallbackActionPhrase', 'LOCAL_DEVICE_FALLBACK_COPY',
  // UI selectors
  'local-device-fallback-panel', 'local-device-fallback-candidates', 'local-device-contact-match',
  'local-device-channel-choice', 'local-device-fallback-proposal', 'local-device-fallback-confirmation', 'local-device-fallback-audit',
  // required copy
  'The requested connector is unavailable.', 'I can look for approved local-device alternatives.',
  'Local-device fallback still requires confirmation and audit.', 'No background sending.',
  // npm scripts
  'solomon:local-device-fallback-proof', 'test:local-device-fallback-orchestration',
]) assert(all.includes(marker), `missing marker ${marker}`);

// Route must be auth-mounted; send-path endpoints ROOT-gated.
const indexSrc = readFileSync('server/src/index.ts', 'utf8');
assert(/app\.use\('\/api\/local-device-fallback-orchestration', authSessionMiddleware/.test(indexSrc), 'local-device fallback route must require an authenticated session');
const routeSrc = readFileSync('server/src/routes/local-device-fallback-orchestration.ts', 'utf8');
assert(/\/proposals', rootOnly/.test(routeSrc) && /\/approve', rootOnly/.test(routeSrc) && /\/execute', rootOnly/.test(routeSrc), 'send-path endpoints must be ROOT-gated');

// No governance-bypassing markers may leak in.
for (const unsafe of [
  'noBackgroundSend: false', 'noBackgroundSendWithoutConfirmation: false', 'allowlistedAppsOnly: false',
  'userMustApproveAlternativeChannel: false', 'noSilentRecipientSubstitution: false', 'noHiddenAppControl: false',
  'adapterProven: true', 'auditRequired: false',
]) assert(!all.includes(unsafe), `unsafe marker present: ${unsafe}`);
// Word-boundary so "consent: true" (an unrelated field) is not a false positive.
assert(!/\bsent: true/.test(all), 'unsafe marker present: sent: true (no background send may claim sent: true)');

console.log('LOCAL_DEVICE_FALLBACK_PROOF PASS');
