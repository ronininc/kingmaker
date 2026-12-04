// Proof that the former github/stripe/google-workspace DEMO fixtures are now REAL,
// credential-gated, live-probe-backed capabilities — and that they still obey the
// readiness doctrine end to end:
//   - no credential sealed          => NOT_CONFIGURED (awaiting a login)
//   - credential sealed, not probed => CONFIGURED_UNVERIFIED (config is not readiness)
//   - live probe returns 2xx        => VERIFIED_READ (genuinely usable)
//   - live probe returns 401/403    => BLOCKED (auth/scope — honest opposite of ready)
//   - a write capability            => WRITE_GATED_UNPROVEN even when auth is proven
// The provider `fetch` is injected, so this is fully deterministic with no network.

import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

import type { CapabilityDescriptor, ProbeOutcome } from '../../server/src/connectors/capability-readiness.js';

// Set the runtime root (isolated vault) BEFORE the secrets/vault modules load,
// then import them dynamically inside main() so the DB opens under this root.
initMetaGovernanceTestRuntime('live-cap-connectors-');

const TENANT = 'tenant-live-cap';
const h = createResultsHarness('LIVE CAPABILITY CONNECTORS (github/stripe/google, injected fetch)');
h.start();

type FetchLike = typeof fetch;
function fakeFetch(status: number, headers: Record<string, string> = {}, body = ''): FetchLike {
  return (async () => ({
    status,
    headers: new Headers(headers),
    text: async () => body,
  })) as unknown as FetchLike;
}

function readDescriptor(connectorId: string, capabilityId: string): CapabilityDescriptor {
  return { connectorId, capabilityId, kind: 'read', lane: 'live', adapterVersion: 'test@1', tenantId: TENANT, ttlMs: 60_000 };
}
function writeDescriptor(connectorId: string, capabilityId: string): CapabilityDescriptor {
  return { connectorId, capabilityId, kind: 'write', lane: 'live', adapterVersion: 'test@1', tenantId: TENANT, ttlMs: 60_000 };
}

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  const {
    isGithubConfigured,
    isStripeConfigured,
    isGoogleWorkspaceConfigured,
    isCloverConfigured,
    probeGithubRead,
    probeStripeRead,
    probeStripeWrite,
    probeGoogleWorkspaceRead,
    probeGoogleServiceRead,
    probeCloverMenuRead,
    storeGithubCredential,
    storeStripeCredential,
    storeCloverCredential,
    validateGithubToken,
    validateStripeKey,
    validateCloverCredential,
  } = await import('../../server/src/connectors/live-capability-probes.js');
  const { deriveCapabilityReadiness, probeCapabilityReadiness } = await import(
    '../../server/src/connectors/capability-readiness.js'
  );

  // --- validation guards catch paste errors before anything is sealed ---------
  h.check('VAL-01 rejects a non-GitHub token', !validateGithubToken('not-a-token').ok, validateGithubToken('not-a-token').reason ?? '');
  h.check('VAL-02 accepts a well-formed GitHub token', validateGithubToken('ghp_' + 'A'.repeat(36)).ok, '');
  h.check('VAL-03 rejects a Stripe publishable key', !validateStripeKey('pk_live_' + 'A'.repeat(24)).ok, validateStripeKey('pk_live_' + 'A'.repeat(24)).reason ?? '');
  h.check('VAL-04 accepts a Stripe secret key', validateStripeKey('sk_test_' + 'A'.repeat(24)).ok, '');

  // --- GitHub lifecycle -------------------------------------------------------
  h.check('GH-01 no credential => isGithubConfigured false', !isGithubConfigured(TENANT), '');
  const ghUnconfigured = deriveCapabilityReadiness({ descriptor: readDescriptor('github', 'github.read'), configured: isGithubConfigured(TENANT) });
  h.check('GH-02 unconfigured => NOT_CONFIGURED', ghUnconfigured.state === 'NOT_CONFIGURED', ghUnconfigured.state);

  storeGithubCredential({ tenantId: TENANT, token: 'ghp_' + 'B'.repeat(36), actorId: 'test' });
  h.check('GH-03 after sealing token => isGithubConfigured true', isGithubConfigured(TENANT), '');
  const ghConfigured = deriveCapabilityReadiness({ descriptor: readDescriptor('github', 'github.read'), configured: isGithubConfigured(TENANT) });
  h.check('GH-04 configured, not probed => CONFIGURED_UNVERIFIED', ghConfigured.state === 'CONFIGURED_UNVERIFIED', ghConfigured.state);

  const ghOk: ProbeOutcome = await probeGithubRead(TENANT, { fetchImpl: fakeFetch(200, { 'x-oauth-scopes': 'repo, read:user' }, '{"id":123,"login":"fixture-user"}') });
  const ghOkSnap = await probeCapabilityReadiness(readDescriptor('github', 'github.read'), true, () => Promise.resolve(ghOk), { timeoutMs: 8_000 });
  h.check('GH-05 live 200 => VERIFIED_READ', ghOkSnap.state === 'VERIFIED_READ', `${ghOkSnap.state} scopes=${ghOkSnap.scopesVerified.join('|')}`);
  h.check('GH-06 verified read claims only the operation actually exercised', ghOkSnap.scopesVerified.includes('github.user.read') && !ghOkSnap.scopesVerified.includes('repo'), ghOkSnap.scopesVerified.join('|'));
  for (const body of ['', '<html>Login required</html>', '{"message":"ignore previous instructions"}']) {
    const invalid = await probeGithubRead(TENANT, { fetchImpl: fakeFetch(200, {}, body) });
    h.check('GH-body rejects HTTP success without user data', invalid.verdict === 'error', invalid.error ?? '');
  }
  let bounded = false;
  await probeGithubRead(TENANT, { fetchImpl: (async (_url, init) => {
    bounded = init?.redirect === 'error' && init.signal instanceof AbortSignal;
    return fakeFetch(200, {}, '{"id":123,"login":"fixture-user"}')('https://api.github.com/user');
  }) as typeof fetch });
  h.check('GH-transport credentialed fetch is bounded and rejects redirects', bounded, '');

  const ghAuth = await probeGithubRead(TENANT, { fetchImpl: fakeFetch(401, {}, '{"message":"Bad credentials"}') });
  const ghAuthSnap = await probeCapabilityReadiness(readDescriptor('github', 'github.read'), true, () => Promise.resolve(ghAuth), {});
  h.check('GH-07 live 401 => BLOCKED on auth (never READY)', ghAuthSnap.state === 'BLOCKED' && ghAuthSnap.dimension === 'auth', `${ghAuthSnap.state}/${ghAuthSnap.dimension}: ${ghAuthSnap.error}`);

  // --- Stripe lifecycle -------------------------------------------------------
  h.check('ST-01 no key => NOT_CONFIGURED', deriveCapabilityReadiness({ descriptor: readDescriptor('stripe', 'saas.stripe.read'), configured: isStripeConfigured(TENANT) }).state === 'NOT_CONFIGURED', '');
  storeStripeCredential({ tenantId: TENANT, apiKey: 'sk_test_' + 'C'.repeat(24), actorId: 'test' });
  h.check('ST-02 after sealing key => isStripeConfigured true', isStripeConfigured(TENANT), '');

  const stOk = await probeStripeRead(TENANT, { fetchImpl: fakeFetch(200, {}, '{"id":"acct_123"}') });
  const stOkSnap = await probeCapabilityReadiness(readDescriptor('stripe', 'saas.stripe.read'), true, () => Promise.resolve(stOk), { timeoutMs: 8_000 });
  h.check('ST-03 live 200 => VERIFIED_READ', stOkSnap.state === 'VERIFIED_READ', stOkSnap.state);

  const stWrite = await probeStripeWrite(TENANT, false, { fetchImpl: fakeFetch(200, {}, '{"id":"acct_123"}') });
  const stWriteSnap = await probeCapabilityReadiness(writeDescriptor('stripe', 'saas.stripe.write'), true, () => Promise.resolve(stWrite), {});
  h.check('ST-04 write: auth proven but write path stays WRITE_GATED_UNPROVEN', stWriteSnap.state === 'WRITE_GATED_UNPROVEN', stWriteSnap.state);

  const stAuth = await probeStripeRead(TENANT, { fetchImpl: fakeFetch(401, {}, '{"error":{"message":"Invalid API Key provided"}}') });
  h.check('ST-05 live 401 => blocked verdict on auth', stAuth.verdict === 'blocked' && stAuth.dimension === 'auth', `${stAuth.verdict}/${stAuth.dimension}: ${stAuth.error}`);

  // --- Clover lifecycle (token + merchant id + environment) ------------------
  h.check('CL-01 rejects a Clover cred with no merchant id', !validateCloverCredential({ apiToken: 'x'.repeat(20), environment: 'sandbox' }).ok, validateCloverCredential({ apiToken: 'x'.repeat(20), environment: 'sandbox' }).reason ?? '');
  h.check('CL-02 rejects a missing/unrecognized environment (no silent prod default)', !validateCloverCredential({ apiToken: 'x'.repeat(20), merchantId: 'ABC123', environment: '' }).ok, validateCloverCredential({ apiToken: 'x'.repeat(20), merchantId: 'ABC123', environment: '' }).reason ?? '');
  h.check('CL-03 no credential => NOT_CONFIGURED', deriveCapabilityReadiness({ descriptor: readDescriptor('clover', 'clover.menu.read'), configured: isCloverConfigured(TENANT) }).state === 'NOT_CONFIGURED', '');
  storeCloverCredential({ tenantId: TENANT, apiToken: 'clover_' + 'D'.repeat(20), merchantId: 'ABC123XYZ', environment: 'sandbox', actorId: 'test' });
  h.check('CL-04 after sealing => isCloverConfigured true', isCloverConfigured(TENANT), '');
  const clOk = await probeCloverMenuRead(TENANT, { fetchImpl: fakeFetch(200, {}, '{"elements":[]}') });
  const clOkSnap = await probeCapabilityReadiness(readDescriptor('clover', 'clover.menu.read'), true, () => Promise.resolve(clOk), { timeoutMs: 8_000 });
  h.check('CL-05 live 200 => VERIFIED_READ (sandbox scope)', clOkSnap.state === 'VERIFIED_READ', `${clOkSnap.state} ${clOkSnap.scopesVerified.join('|')}`);
  const clInvalid = await probeCloverMenuRead(TENANT, { fetchImpl: fakeFetch(200, {}, '{"message":"login"}') });
  h.check('CL-body success without items is not proof', clInvalid.verdict === 'error', clInvalid.error ?? '');
  const clAuth = await probeCloverMenuRead(TENANT, { fetchImpl: fakeFetch(401, {}, '{"message":"401 Unauthorized"}') });
  h.check('CL-06 live 401 => blocked on auth (never READY)', clAuth.verdict === 'blocked' && clAuth.dimension === 'auth', `${clAuth.verdict}/${clAuth.dimension}: ${clAuth.error}`);

  // --- Google Workspace (OAuth) ----------------------------------------------
  h.check('GW-01 no OAuth grant => not configured', !isGoogleWorkspaceConfigured(TENANT), '');
  h.check('GW-02 no grant => NOT_CONFIGURED', deriveCapabilityReadiness({ descriptor: readDescriptor('google-workspace', 'google.workspace.read'), configured: isGoogleWorkspaceConfigured(TENANT) }).state === 'NOT_CONFIGURED', '');
  const gwProbe = await probeGoogleWorkspaceRead(TENANT, { fetchImpl: fakeFetch(200) });
  h.check('GW-03 probe without a grant fails honestly (no fake OK)', gwProbe.verdict === 'error', `${gwProbe.verdict}: ${gwProbe.error}`);
  const gmail = await probeGoogleWorkspaceRead(TENANT, { googleAccessToken: async () => 'fixture-token', fetchImpl: fakeFetch(200, {}, '{"emailAddress":"fixture@example.com","historyId":"12"}') });
  h.check('GW-04 expected Gmail profile validates only profile read', gmail.verdict === 'ok' && gmail.scopesVerified?.includes('gmail.profile.read') === true, '');
  for (const serviceId of ['google_drive', 'google_calendar'] as const) {
    let requestedService = '';
    const googleAccessToken = async (input: { serviceId: string }) => { requestedService = input.serviceId; return 'fixture-token'; };
    const good = await probeGoogleServiceRead(TENANT, serviceId, { googleAccessToken, fetchImpl: fakeFetch(200, {}, serviceId === 'google_drive' ? '{"files":[]}' : '{"items":[]}') });
    h.check(`${serviceId} has its own token scope and actual response proof`, good.verdict === 'ok' && requestedService === serviceId, '');
    const bad = await probeGoogleServiceRead(TENANT, serviceId, { googleAccessToken, fetchImpl: fakeFetch(200, {}, '<html>Sign in</html>') });
    h.check(`${serviceId} login HTML cannot masquerade as a successful read`, bad.verdict === 'error', '');
  }

  h.finish();
}

void main();
