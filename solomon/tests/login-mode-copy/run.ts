#!/usr/bin/env tsx
// LOGIN MODE COPY — the first-run screens used to contradict themselves in the default
// sovereign-loopback mode: the owner disclosure said "You sign in on this machine without a password"
// while the "Current Safety" line (operatorAuth.message) said "Solomon requires login for protected
// access". In login-required mode (SOLOMON_REQUIRE_LOGIN=1 / public-saas) the "without a password"
// line was simply false. All login copy now comes from ONE table keyed by ONE mode decision
// (resolveLoginMode, the same function the sovereign gate uses). This proves each mode shows only its
// own text and the UI holds no hard-coded sign-in claim. Hermetic: scratch data root, no server.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');

let passed = 0;
function pass(name: string): void { passed += 1; console.log(`  ok ${passed} - ${name}`); }

// Phrases that belong to exactly one mode. A mode's copy must never carry the other mode's claim.
const SOVEREIGN_ONLY = /without a password|signed in automatically/i;
const LOGIN_REQUIRED_ONLY = /requires login|requires a password|password sign-in|must create admin credentials/i;

async function main(): Promise<void> {
  const scratch = mkdtempSync(join(tmpdir(), 'login-copy-'));
  process.env.SOLOMON_RUNTIME_ROOT = scratch;
  process.env.SOLOMON_SECURE_ROOT = join(scratch, 'secure');
  delete process.env.SOLOMON_DATA_DIR;
  try {
    const { initDb } = await import('../../server/src/storage/db.js');
    initDb();
    const session = await import('../../server/src/runtime/sovereign-local-session.js');
    const auth = await import('../../server/src/runtime/operator-auth.js');

    const modes: Array<{ env: NodeJS.ProcessEnv; mode: 'sovereign-loopback' | 'login-required' }> = [
      { env: {}, mode: 'sovereign-loopback' },
      { env: { SOLOMON_REQUIRE_LOGIN: '1' }, mode: 'login-required' },
      { env: { SOLOMON_DEPLOYMENT_PROFILE: 'public-saas' }, mode: 'login-required' },
    ];

    for (const { env, mode } of modes) {
      assert.equal(session.resolveLoginMode(env), mode, JSON.stringify(env));
      assert.equal(session.markSovereignLocalRuntime(env), mode === 'sovereign-loopback', 'the gate and the copy read the same mode decision');
    }
    session.markSovereignLocalRuntime({ SOLOMON_REQUIRE_LOGIN: '1' }); // leave the process gate off
    pass('one mode decision: resolveLoginMode drives both the sovereign gate and the copy');

    for (const [mode, copy] of Object.entries(auth.LOGIN_MODE_COPY)) {
      const texts = [copy.accountReady, copy.accountMissing, copy.ownerSignIn];
      for (const t of texts) {
        if (mode === 'sovereign-loopback') assert.ok(!LOGIN_REQUIRED_ONLY.test(t), `sovereign copy must not demand a login: ${t}`);
        else assert.ok(!SOVEREIGN_ONLY.test(t), `login-required copy must not promise password-free access: ${t}`);
      }
    }
    assert.match(auth.LOGIN_MODE_COPY['sovereign-loopback'].ownerSignIn, SOVEREIGN_ONLY);
    assert.match(auth.LOGIN_MODE_COPY['login-required'].ownerSignIn, LOGIN_REQUIRED_ONLY);
    pass('each mode\'s copy carries only its own claim (no "requires login" in sovereign, no "without a password" in login-required)');

    for (const { env, mode } of modes) {
      const state = auth.resolveOperatorAuthState(env);
      assert.equal(state.loginMode, mode);
      const copy = auth.LOGIN_MODE_COPY[mode];
      assert.ok(state.message === copy.accountReady || state.message === copy.accountMissing, state.message);
      assert.equal(state.ownerSignInPlain, copy.ownerSignIn);
      const shown = `${state.message} ${state.ownerSignInPlain}`;
      assert.ok(!(SOVEREIGN_ONLY.test(shown) && LOGIN_REQUIRED_ONLY.test(shown)), `${mode}: the two first-run lines contradict: ${shown}`);
      if (mode === 'sovereign-loopback') assert.ok(!LOGIN_REQUIRED_ONLY.test(shown), shown);
      else assert.ok(!SOVEREIGN_ONLY.test(shown), shown);
    }
    pass('operatorAuth (what /api/onboarding/status serves) gives each mode only its own message + owner sign-in sentence');

    const fre = readFileSync(join(REPO, 'app', 'src', 'components', 'FirstRunExperience.tsx'), 'utf8');
    assert.ok(!/without a password|requires login/i.test(fre), 'the first-run UI holds no hard-coded sign-in claim');
    assert.match(fre, /ownerAccountDisclosure\(ownerAccount, status\.operatorAuth\?\.ownerSignInPlain\)/);
    assert.match(fre, /\(signInPlain \? `\$\{signInPlain\.trim\(\)\} ` : ''\)/, 'no server sentence → no sign-in claim at all');
    assert.match(fre, /\{status\.operatorAuth\.message\}/, 'the Current Safety line is the same source');
    pass('FirstRunExperience renders the server\'s mode-correct sentence in the owner disclosure and the Current Safety line');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  console.log(`LOGIN_MODE_COPY PASS · ${passed} checks`);
}

main().catch((error) => {
  console.error('LOGIN_MODE_COPY FAIL', error);
  process.exit(1);
});
