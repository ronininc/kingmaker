// Proof of the governed vault-credential login lane, with a FAKE browser + FAKE stored
// credential (no real site, no real password). Proves: the gate refuses unconfirmed
// logins; a confirmed login injects the STORED credential into the detected form,
// reaches an authenticated page, and holds the session alive; the secret is NEVER in the
// returned result; missing credential / failed auth are handled honestly.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

const runtimeRoot = initMetaGovernanceTestRuntime('solomon-vaultlogin-');
const fakeBrowsers = join(runtimeRoot, 'ms-playwright');
mkdirSync(join(fakeBrowsers, 'chromium-9999'), { recursive: true });
process.env.PLAYWRIGHT_BROWSERS_PATH = fakeBrowsers;

const SECRET = 'VAULT-PASSWORD-NEVER-RETURNED-7f3a';
const USERNAME = 'owner@demoapp.test';

// Fake chromium modelling a single-step login form that authenticates iff both fields
// were filled before submit. Captures what got typed so we can prove the STORED value
// was injected (and nowhere else).
function makeLoginFake(authAfterSubmit: boolean) {
  let launches = 0;
  const captured = { user: null as string | null, pass: null as string | null, submitted: false };
  const LOGIN = 'https://login.demoapp.test/login';
  const DASH = 'https://app.demoapp.test/home';
  return {
    launches: () => launches,
    captured,
    async launchPersistentContext(): Promise<any> {
      launches++;
      const page: any = {
        _url: LOGIN,
        setDefaultTimeout() {},
        async goto() { this._url = LOGIN; },
        url() { return this._url; },
        async newPage() { return page; },
        async waitForTimeout() {},
        locator(sel: string) {
          const s = sel.toLowerCase();
          return {
            first() {
              return {
                async count() {
                  if (page._url !== LOGIN) return 0; // authenticated page has no login fields
                  if (/password|pass/.test(s)) return 1;
                  if (/email|user|login|text/.test(s)) return 1;
                  if (/submit|log in|sign in|continue|next/.test(s)) return 1;
                  return 0;
                },
                async fill(v: string) { if (/password|pass/.test(s)) captured.pass = v; else captured.user = v; },
                async click() { if (/submit|log in|sign in|continue|next/.test(s)) { captured.submitted = true; if (authAfterSubmit && captured.user && captured.pass) page._url = DASH; } },
              };
            },
          };
        },
      };
      return { pages: () => [page], async newPage() { return page; }, async close() {} };
    },
  };
}

async function main(): Promise<void> {
  await bootstrapMetaGovernanceStorage(); // governance DB for the audit ledger the login lane writes
  const vault = await import('../../server/src/storage/credentials-vault.js');
  const gate = await import('../../server/src/runtime/credential-access-gate.js');
  const rt = await import('../../server/src/runtime/governed-browser-write-runtime.js');
  const h = createResultsHarness('VAULT CREDENTIAL LOGIN');
  h.start();

  // Seed a stored credential for the service.
  vault.storeCredential({ service: 'demoapp', username: USERNAME, secret: SECRET, loginUrl: 'https://login.demoapp.test/login' });
  // Grant persistent access (approval + determinism proof) so only the vocal confirm gates each action.
  gate.__resetCredentialGateForTests();
  gate.grantVaultAccess({ tenantId: 'primary', userId: 'operator', approvalId: 'grant-1', authMethod: 'VOCAL' });
  gate.setVaultAuthorityProofResolver(() => true);

  const call = (over: Record<string, unknown> = {}) => rt.loginWithVaultCredential({ service: 'demoapp', tenantId: 'primary', userId: 'operator', actionConfirmed: true, ...over } as any);

  // IJ-01 gate refuses an unconfirmed login, launching NO browser
  rt.__resetPortalRuntimeForTests();
  const fakeGate = makeLoginFake(true); rt.__setPortalChromiumForTests(fakeGate);
  const rDenied = await call({ actionConfirmed: false });
  h.check('IJ-01 unconfirmed login is gate-denied, no browser launched', rDenied.status === 'GATE_DENIED' && fakeGate.launches() === 0, `${rDenied.status} launches=${fakeGate.launches()}`);

  // IJ-02 confirmed login injects the STORED credential + reaches authed + holds session
  rt.__resetPortalRuntimeForTests();
  const fakeOk = makeLoginFake(true); rt.__setPortalChromiumForTests(fakeOk);
  const rLive = await call();
  h.check('IJ-02 confirmed login reaches LIVE', rLive.status === 'LIVE', `${rLive.status}: ${rLive.reason}`);
  h.check('IJ-03 the STORED username + secret were injected into the form', fakeOk.captured.user === USERNAME && fakeOk.captured.pass === SECRET && fakeOk.captured.submitted, JSON.stringify({ user: fakeOk.captured.user, passMatched: fakeOk.captured.pass === SECRET }));
  h.check('IJ-04 the session is held alive (reusable)', rt.loginPortalSessionState('generic', 'primary', 'demoapp').status === 'LIVE', '');

  // IJ-05 the secret NEVER appears in the returned result
  h.check('IJ-05 the returned result never contains the secret', !JSON.stringify(rLive).includes(SECRET), '');

  // IJ-06 a second confirmed login reuses the living session (no relaunch)
  const before = fakeOk.launches();
  const rAgain = await call();
  h.check('IJ-06 already-signed-in reuses the living session (no relaunch)', rAgain.status === 'LIVE' && fakeOk.launches() === before, `launches ${before}->${fakeOk.launches()}`);

  // IJ-07 no stored credential for a service => NO_CREDENTIAL
  rt.__resetPortalRuntimeForTests();
  rt.__setPortalChromiumForTests(makeLoginFake(true));
  const rNo = await rt.loginWithVaultCredential({ service: 'unstored-service', tenantId: 'primary', userId: 'operator', actionConfirmed: true } as any);
  h.check('IJ-07 missing credential yields NO_CREDENTIAL', rNo.status === 'NO_CREDENTIAL', rNo.status);

  // IJ-08 a login that never authenticates => LOGIN_FAILED, no living context
  rt.__resetPortalRuntimeForTests();
  const fakeFail = makeLoginFake(false); rt.__setPortalChromiumForTests(fakeFail);
  const rFail = await call();
  h.check('IJ-08 failed auth yields LOGIN_FAILED + no live session', rFail.status === 'LOGIN_FAILED' && rt.loginPortalSessionState('generic', 'primary', 'demoapp').status !== 'LIVE', rFail.status);

  rt.__resetPortalRuntimeForTests();
  h.finish();
  process.exit(0);
}

void main();
