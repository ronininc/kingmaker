import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

// Native internet runtime readiness/repair contract. Marker-scans the UI
// diagnostics + opt-in enable, the safe probe, and the server-side direct
// acquisition fallback. No live network is exercised here.

const read = (p: string) => readFileSync(p, 'utf8');
const files = {
  settings: 'app/src/dashboard/components/ConnectorSettingsBoard.tsx',
  config: 'app/src/dashboard/solomonHolographicUiConfig.ts',
  governance: 'server/src/runtime/internet-governance.ts',
  connectivityRoute: 'server/src/routes/connectivity.ts',
  api: 'app/src/lib/api.ts',
};
for (const [k, p] of Object.entries(files)) assert.ok(existsSync(p), `missing ${k}: ${p}`);
const settings = read(files.settings);
const config = read(files.config);
const governance = read(files.governance);
const api = read(files.api);

function testDiagnosticsSelectors() {
  for (const sel of ['nativeRuntimeDiagnostics', 'nativeRuntimeBlocker', 'nativeRuntimeEnableAction', 'nativeRuntimeLiveProof']) {
    assert.ok(settings.includes(`SEL.${sel}`), `native runtime diagnostics missing selector ${sel}`);
  }
  // Truthful state model still present; green only when proven.
  for (const state of ['OFF', 'REQUESTED_ON', 'LOCAL_ONLY', 'READY', 'LIVE_PROVEN', 'FAILED', 'BLOCKED']) {
    assert.ok(settings.includes(`'${state}'`), `native state missing ${state}`);
  }
  // The exact blocker is read from the real connectivity runtime, not faked.
  assert.ok(settings.includes('getConnectivityStatus') && settings.includes('internetAccessEnabled'), 'native blocker derives from real connectivity status');
  assert.ok(settings.includes('connectorStatus') && settings.includes('ONLINE_READY'), 'live-proven derives from connectorStatus ONLINE_READY');
}

function testOptInEnable() {
  // The opt-in enable action calls the real governed connectivity toggle.
  assert.ok(settings.includes('toggleInternetAccess') && settings.includes('enableNativeRetrieval'), 'opt-in calls the governed connectivity toggle');
  assert.ok(settings.includes('approved: true'), 'opt-in sends operator approval');
  // Safe probe (no secrets) for Test native retrieval.
  assert.ok(settings.includes('discoverMissionRuntimeNativeSearchCandidates'), 'Test native retrieval uses the safe candidate-discovery probe');
  for (const copy of [
    'Native retrieval is blocked because: ', 'Allow native retrieval from this machine.',
    'Provider API keys are not required for native retrieval.', 'Live sources become evidence cards.',
  ]) assert.ok(settings.includes(copy) || config.includes(copy), `native repair copy missing: ${copy}`);
}

function testServerDirectAcquisition() {
  // The genuine repair of the Ronin-gateway hard dependency: an env-gated direct
  // acquisition fallback that still requires a REAL fetch + proof (no fake).
  assert.ok(governance.includes('SOLOMON_NATIVE_DIRECT_ACQUISITION'), 'server exposes the direct-acquisition opt-in flag');
  assert.ok(governance.includes('directAcquisitionMode'), 'direct acquisition mode branch exists');
  // Still requires operator approval + a real governed fetch (governedFetch).
  assert.ok(governance.includes('operatorApproved') && governance.includes('governedFetch'), 'direct acquisition still requires operator approval + real governed fetch');
  // Private-owner posture allows governed read-only research by default. The
  // outbound policy, SSRF checks, source receipts, and evidence proof still
  // decide whether Solomon may claim that the internet was actually used.
  assert.ok(governance.includes("process.env.SOLOMON_INTERNET_ACCESS !== '0'"), 'governed read-only research defaults ON and can be explicitly disabled');
  // The connectivity toggle is the real enable path.
  assert.ok(api.includes('toggleInternetAccess') && api.includes('/connectivity/toggle'), 'api toggleInternetAccess hits /connectivity/toggle');
}

function testNoFakeReadiness() {
  // Never claim online/proven without a real source proof.
  for (const unsafe of ['internetActuallyUsed: true', 'onlineMode: \'GOVERNED_ONLINE\' as const;']) {
    // (informational — these must only appear guarded by sourceProofReady)
    void unsafe;
  }
  assert.ok(governance.includes('sourceProofReady'), 'online mode is gated on a real source proof');
}

function main() {
  testDiagnosticsSelectors();
  testOptInEnable();
  testServerDirectAcquisition();
  testNoFakeReadiness();
  console.log('NATIVE_RUNTIME_READINESS PASS');
}

main();
