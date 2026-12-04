#!/usr/bin/env tsx
// Proves the FAIL-CLOSED Clover environment resolver that guards every Clover network call:
// a sandbox credential can NEVER resolve to production, and there is no silent production default.
import assert from 'node:assert/strict';
import { resolveCloverEnvironment, isCloverEnvironmentError } from '../../server/src/connectors/clover-environment.js';

let passed = 0;
const ok = (label: string) => { console.log(`PASS ${label}`); passed += 1; };

// 1) The core danger: unset environment + no baseUrl must be REFUSED — never a silent production default.
{
  const r = resolveCloverEnvironment({});
  assert.ok(isCloverEnvironmentError(r), 'unset must be refused');
  assert.equal(r.code, 'CLOVER_ENVIRONMENT_REQUIRED');
  ok('CSI-01 unset environment is refused (no silent production default)');
}

// 2) environment=sandbox resolves to a SANDBOX host and NEVER production.
{
  const r = resolveCloverEnvironment({ environment: 'sandbox' });
  assert.ok(!isCloverEnvironmentError(r));
  assert.equal(r.environment, 'sandbox');
  assert.equal(r.base, 'https://apisandbox.dev.clover.com/v3');
  assert.ok(!r.host.includes('://api.clover.com'), 'sandbox must never be the production host');
  ok('CSI-02 sandbox resolves to sandbox host, never production');
}

// 3) sandbox environment + production baseUrl is REFUSED (cannot be tricked into production).
{
  const r = resolveCloverEnvironment({ environment: 'sandbox', baseUrl: 'https://api.clover.com/v3' });
  assert.ok(isCloverEnvironmentError(r));
  assert.equal(r.code, 'CLOVER_ENV_MISMATCH');
  ok('CSI-03 sandbox env + production URL is refused');
}

// 4) production environment + sandbox baseUrl is REFUSED (the other direction).
{
  const r = resolveCloverEnvironment({ environment: 'production', baseUrl: 'https://apisandbox.dev.clover.com/v3' });
  assert.ok(isCloverEnvironmentError(r));
  assert.equal(r.code, 'CLOVER_ENV_MISMATCH');
  ok('CSI-04 production env + sandbox URL is refused');
}

// 5) An explicit, recognized sandbox baseUrl (the existing write test's input) resolves to sandbox, host preserved.
{
  const r = resolveCloverEnvironment({ baseUrl: 'https://sandbox.dev.clover.com/v3' });
  assert.ok(!isCloverEnvironmentError(r));
  assert.equal(r.environment, 'sandbox');
  assert.equal(r.base, 'https://sandbox.dev.clover.com/v3');
  ok('CSI-05 explicit sandbox baseUrl resolves to sandbox');
}

// 6) An unrecognized host is refused — never send merchant traffic to an arbitrary host.
{
  const r = resolveCloverEnvironment({ baseUrl: 'https://evil.example.com/v3' });
  assert.ok(isCloverEnvironmentError(r));
  assert.equal(r.code, 'CLOVER_BASEURL_UNRECOGNIZED_HOST');
  ok('CSI-06 unrecognized host is refused');
}

// 7) production environment resolves to the production host (explicit choice only).
{
  const r = resolveCloverEnvironment({ environment: 'production' });
  assert.ok(!isCloverEnvironmentError(r));
  assert.equal(r.environment, 'production');
  assert.equal(r.base, 'https://api.clover.com/v3');
  ok('CSI-07 production resolves to production host');
}

console.log(`CLOVER SANDBOX ISOLATION: ${passed}/7 PASSED`);
if (passed !== 7) process.exit(1);
