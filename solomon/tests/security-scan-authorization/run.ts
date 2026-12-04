// THE LINE BETWEEN A SECURITY SERVICE AND A CRIME.
//
// Solomon can run Nuclei to tell a business what it has exposed — worth real money in the
// operator's vertical, and unauthorized access under the CFAA the instant it points at a host the
// operator has no right to test. The only thing separating the two is a recorded authorization
// for that exact target. These checks defend that gate harder than any feature in this codebase,
// because a false "authorized" here is not a bad answer — it is a federal offence.

import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import { initDb } from '../../server/src/storage/db.js';
initMetaGovernanceTestRuntime('solomon-scanauth-');
initDb(); // the governed ledger requires an explicit DB bootstrap

import {
  normalizeScanHost, authorizeHostMatch, isOwnedInfrastructure, authorizeOwnedHost,
  attestExternalTarget, revokeAttestation, liveAttestation, resolveScanAuthorization,
  isAuthorizationValidFor, looksLikeAttestation, parseOwnedInfra,
  __resetAttestations, __setAttestationClock, __resetOwnedHostsCache,
} from '../../server/src/runtime/security-scan-authorization.js';
import { runSecurityScan } from '../../server/src/runtime/security-scan-runner.js';

let pass = 0; let planned = 0;
function check(id: string, ok: boolean, detail: string): void {
  planned++; console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`); if (ok) pass++;
}

const OWNED_ENV = { SOLOMON_OWNED_INFRA: 'ronininc.org, orosolu24.workers.dev' } as any;

async function main(): Promise<void> {
  console.log('\n=== SECURITY SCAN AUTHORIZATION ===\n');
  __resetAttestations(); __resetOwnedHostsCache();

  // ── Host normalisation: the anti-smuggling core ─────────────────────────────
  check('SSA-01', normalizeScanHost('https://Example.com/admin?x=1') === 'example.com',
    'a scheme, path and query are stripped to the bare host');
  check('SSA-02', normalizeScanHost('user:pass@example.com:8443') === 'example.com',
    'credentials and port are stripped');
  check('SSA-03', normalizeScanHost('*.example.com') === null && normalizeScanHost('not a host') === null
    && normalizeScanHost('10.0.0.1/24') === null,
    'a wildcard, junk, or CIDR is not a scannable host');

  // ── The suffix-smuggling attack, refused ────────────────────────────────────
  check('SSA-04', authorizeHostMatch('example.com', 'example.com') === true
    && authorizeHostMatch('example.com', 'shop.example.com') === true,
    'a scope authorizes itself and its subdomains');
  check('SSA-05', authorizeHostMatch('example.com', 'example.com.evil.com') === false,
    'a scope does NOT authorize a look-alike suffix — example.com.evil.com is a different host');
  check('SSA-06', authorizeHostMatch('shop.example.com', 'example.com') === false,
    'authorizing a subdomain does NOT authorize its parent');
  check('SSA-07', authorizeHostMatch('example.com', 'notexample.com') === false,
    'a shared ending is not a subdomain match');

  // ── Owned infrastructure: ungated, but only for what is actually owned ──────
  check('SSA-08', isOwnedInfrastructure('ronininc.org', OWNED_ENV) === true
    && isOwnedInfrastructure('api.ronininc.org', OWNED_ENV) === true,
    'owned infra and its subdomains are recognised as owned');
  check('SSA-09', isOwnedInfrastructure('stripe.com', OWNED_ENV) === false,
    'a domain not in the owned set is not owned, however tempting');
  const ownedAuth = authorizeOwnedHost('ronininc.org', OWNED_ENV);
  check('SSA-10', ownedAuth?.basis === 'OWNED_INFRASTRUCTURE' && ownedAuth?.expiresAt === null,
    'owned infra mints an authorization that never expires');
  check('SSA-11', authorizeOwnedHost('stripe.com', OWNED_ENV) === null,
    'a non-owned host mints nothing from the owned lane');

  // ── External attestation: what it must actually SAY ─────────────────────────
  check('SSA-12', looksLikeAttestation('I have written permission to test this client') === true
    && looksLikeAttestation('we own and operate this domain') === true,
    'a real assertion of ownership/permission is recognised');
  check('SSA-13', looksLikeAttestation('') === false && looksLikeAttestation('sure go ahead') === false
    && looksLikeAttestation('scan it') === false,
    'a blank or throwaway string is NOT an attestation of authorization');

  const attest = attestExternalTarget({
    tenantId: 'primary', userId: 'operator', target: 'client-shop.com',
    attestationText: 'I am contracted to assess client-shop.com and have written permission to test it.',
    env: OWNED_ENV,
  });
  check('SSA-14', attest.ok && attest.attestation?.host === 'client-shop.com' && attest.attestation.revokedAt === null,
    'a proper attestation authorizes the external target');
  check('SSA-15', attestExternalTarget({ tenantId: 'primary', userId: 'operator', target: 'client-shop.com', attestationText: 'ok', env: OWNED_ENV }).ok === false,
    'an attestation that does not assert permission is refused');
  check('SSA-16', attestExternalTarget({ tenantId: 'primary', userId: 'operator', target: 'ronininc.org', attestationText: 'I own this', env: OWNED_ENV }).ok === false,
    'you cannot "attest" owned infra — it routes to the owned lane, not a redundant attestation');

  // ── Resolution: the one function the runner calls ───────────────────────────
  const rOwned = resolveScanAuthorization({ tenantId: 'primary', target: 'app.ronininc.org', env: OWNED_ENV });
  check('SSA-17', rOwned.authorization?.basis === 'OWNED_INFRASTRUCTURE',
    'owned infra resolves to an authorization with no attestation needed');
  const rAttested = resolveScanAuthorization({ tenantId: 'primary', target: 'client-shop.com', env: OWNED_ENV });
  check('SSA-18', rAttested.authorization?.basis === 'WRITTEN_ATTESTATION',
    'an attested external target resolves to an attestation-based authorization');
  const rNone = resolveScanAuthorization({ tenantId: 'primary', target: 'random-victim.com', env: OWNED_ENV });
  check('SSA-19', rNone.authorization === null && /no authorization/i.test(rNone.reason),
    'a target that is neither owned nor attested resolves to NOTHING — the default is refusal');

  // ── Revocation and expiry make an authorization stop authorizing ────────────
  let now = 1_000_000;
  __setAttestationClock(() => now);
  attestExternalTarget({ tenantId: 'primary', userId: 'operator', target: 'expiring.com', attestationText: 'we have written permission to test expiring.com', ttlMs: 10_000, env: OWNED_ENV });
  check('SSA-20', liveAttestation('primary', 'expiring.com') !== null, 'a fresh attestation is live');
  now += 20_000;
  check('SSA-21', liveAttestation('primary', 'expiring.com') === null
    && resolveScanAuthorization({ tenantId: 'primary', target: 'expiring.com', env: OWNED_ENV }).authorization === null,
    'an expired attestation no longer authorizes anything');
  now = 1_000_000;
  attestExternalTarget({ tenantId: 'primary', userId: 'operator', target: 'revoke-me.com', attestationText: 'I am authorized to test revoke-me.com in writing', env: OWNED_ENV });
  check('SSA-22', revokeAttestation('primary', 'revoke-me.com') === true
    && resolveScanAuthorization({ tenantId: 'primary', target: 'revoke-me.com', env: OWNED_ENV }).authorization === null,
    'a revoked attestation stops authorizing immediately');
  __setAttestationClock(() => Date.now());

  // ── Tenant isolation: one tenant's attestation is not another's ─────────────
  __resetAttestations();
  attestExternalTarget({ tenantId: 'tenant-a', userId: 'a', target: 'shared-name.com', attestationText: 'tenant A is authorized in writing to test shared-name.com', env: OWNED_ENV });
  check('SSA-23', resolveScanAuthorization({ tenantId: 'tenant-b', target: 'shared-name.com', env: OWNED_ENV }).authorization === null,
    'tenant B cannot scan on tenant A\'s attestation');

  // ── THE RUNNER REFUSES WITHOUT A VALID AUTHORIZATION ────────────────────────
  // The whole point: an authorization cannot be forged, and the runner re-checks it.
  const forged: any = { host: 'random-victim.com', basis: 'OWNED_INFRASTRUCTURE', authorizationId: 'x', authorizedAt: 'now', expiresAt: null, __verified: Symbol('fake') };
  check('SSA-24', isAuthorizationValidFor(forged, 'random-victim.com') === false,
    'a hand-built authorization object with a fake brand does not validate');
  let spawned = false;
  const refusedNoAuth = await runSecurityScan(
    { target: 'random-victim.com', authorization: null },
    { runner: (async () => { spawned = true; return { code: 0, stdout: '', stderr: '' }; }) as any },
  );
  check('SSA-25', refusedNoAuth.status === 'UNAUTHORIZED' && spawned === false,
    'the runner refuses a null authorization BEFORE spawning nuclei — no packet leaves the box');
  const refusedForged = await runSecurityScan(
    { target: 'random-victim.com', authorization: forged },
    { runner: (async () => { spawned = true; return { code: 0, stdout: '', stderr: '' }; }) as any },
  );
  check('SSA-26', refusedForged.status === 'UNAUTHORIZED' && spawned === false,
    'the runner refuses a forged authorization too — the brand is the gate');

  // An authorization for the WRONG host does not authorize this target.
  const wrongHost = authorizeOwnedHost('ronininc.org', OWNED_ENV);
  const refusedWrongHost = await runSecurityScan(
    { target: 'random-victim.com', authorization: wrongHost },
    { runner: (async () => { spawned = true; return { code: 0, stdout: '', stderr: '' }; }) as any },
  );
  check('SSA-27', refusedWrongHost.status === 'UNAUTHORIZED' && spawned === false,
    'a real authorization for ronininc.org does NOT let the runner scan random-victim.com');

  // ── parseOwnedInfra tolerance ───────────────────────────────────────────────
  const parsed = parseOwnedInfra('ronininc.org,  https://orosolu24.workers.dev/x , junk, *.wild.com');
  check('SSA-28', parsed.has('ronininc.org') && parsed.has('orosolu24.workers.dev') && !parsed.has('wild.com') && parsed.size === 2,
    'the owned list normalises entries and drops the unscannable ones');

  console.log(`\n=== SECURITY SCAN AUTHORIZATION: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
