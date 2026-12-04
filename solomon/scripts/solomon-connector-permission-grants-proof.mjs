import { existsSync, readFileSync } from 'node:fs';

// Marker-scan proof for the voice-authenticated connector permission grant
// runtime. Verifies the governance contract is present in source and that no
// unsafe (governance-bypassing) marker leaked in.
const assert = (c, m) => { if (!c) throw new Error(m); };

const files = [
  'server/src/runtime/connector-permission-grants.ts',
  'server/src/routes/connector-permission-grants.ts',
  'server/src/index.ts',
  'app/src/dashboard/voicePermissionGrantRuntime.ts',
  'app/src/dashboard/components/VoicePermissionConsole.tsx',
  'app/src/dashboard/solomonHolographicUiConfig.ts',
  'app/src/lib/api.ts',
  'tests/connector-permission-grants/run.ts',
  'package.json',
  'docs/SOLOMON_CONNECTOR_PERMISSION_GRANTS.md',
  'README.md',
];
for (const f of files) assert(existsSync(f), `missing ${f}`);
const all = files.map((f) => readFileSync(f, 'utf8')).join('\n');

// Runtime model + governance contract.
for (const marker of [
  'ConnectorPermissionGrantRuntime', 'CONNECTOR_PERMISSION_GRANT_CONTRACT', 'sharedConnectorPermissionGrantRuntime',
  'PermissionGrant', 'PermissionGrantScope', 'PermissionGrantDuration', 'PermissionGrantStatus', 'PermissionVoiceIntent',
  'classifyPermissionVoiceResponse', 'resolveReadinessState', 'PERMISSION_GRANT_TRUTH_BOUNDARIES',
  // scopes
  'connector_read', 'connector_write', 'draft_create', 'send_message', 'calendar_read', 'calendar_write',
  'terminal_diagnostics', 'terminal_command', 'clover_read', 'clover_apply', 'evidence_fetch', 'browser_capture',
  // durations
  'once', 'session', 'persistent_until_revoked', 'expires_at',
  // statuses
  'pending_voice_confirmation', 'granted', 'denied', 'revoked', 'expired', 'config_required', 'blocked', 'clarification_required',
  // readiness states
  'CONFIG_REQUIRED', 'PERMISSION_REQUIRED', 'READY_FOR_READ', 'READY_FOR_DRAFT', 'READY_FOR_WRITE_CONFIRMATION', 'BLOCKED', 'UNSUPPORTED_CHANNEL',
  // truth boundaries
  'voiceGrantDoesNotBypassGovernance', 'persistentAccessIsRevocable', 'connectorWritesRequireScope',
  'noRawAudioStored', 'noSilentPermissionGrant', 'noPermissionFromUnreviewedTranscript', 'permissionGrantDoesNotExecuteAction',
  'actionStillRequiresConfirmation', 'rawAudioStored: false', 'rawTranscriptStoredByDefault: false', 'operatorCanRevoke: true',
  // route
  'connectorPermissionGrantsRouter', '/request', '/voice-confirm', '/revoke', '/revoke-by-connector', '/check', 'connector-readiness',
  // index mount (ROOT-gated) + api helpers
  '/api/connector-permission-grants',
  'listConnectorPermissionGrants', 'getConnectorPermissionGrant', 'requestConnectorPermissionGrant',
  'confirmConnectorPermissionGrantByVoice', 'revokeConnectorPermissionGrant', 'revokeConnectorPermissionGrantByConnector',
  'checkConnectorPermissionGrant', 'permissionRequired: true',
  // UI selectors
  'voice-permission-gate', 'permission-request-card', 'permission-duration-options', 'permission-voice-confirmation',
  'permission-grant-status', 'permission-revoke-control', 'active-permissions-panel',
  // npm scripts
  'solomon:connector-permission-grants-proof', 'test:connector-permission-grants',
  // persistence honesty
  'SESSION_ONLY_IN_MEMORY', 'persistenceMode',
]) assert(all.includes(marker), `missing marker ${marker}`);

// The route must be mounted behind an authenticated ROOT session.
const indexSrc = readFileSync('server/src/index.ts', 'utf8');
assert(/app\.use\('\/api\/connector-permission-grants', authSessionMiddleware, requireRoles\(\['ROOT'\]\)/.test(indexSrc), 'connector-permission-grants must be ROOT-gated in index.ts');

// No governance-bypassing markers may leak in.
for (const unsafe of [
  'rawAudioStored: true', 'permissionGrantDoesNotExecuteAction: false', 'voiceGrantDoesNotBypassGovernance: false',
  'noRawAudioStored: false', 'connectorWritesRequireScope: false', 'persistentAccessIsRevocable: false',
  'noPermissionFromUnreviewedTranscript: false', 'noSilentPermissionGrant: false',
  'persistentGrantsSurviveRestart: true', 'autoExecuted: true', 'operatorConfirmationRequired: false',
]) assert(!all.includes(unsafe), `unsafe marker present: ${unsafe}`);

console.log('CONNECTOR_PERMISSION_GRANTS_PROOF PASS');
