#!/usr/bin/env tsx
// SOLOMON_APPS STEP 1 proof: the appendage registry discovers the Ronin apps from their committed
// appendage.json manifests, validates them fail-closed, and NEVER invokes anything (STEP 2's governed
// invoke is a gated posture change, absent here). Proves both apps register with loopback + sealed-secret
// manifests, and that dangerous/invalid manifests are refused (unavailable), not silently registered.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appsRoot = resolve(here, '../..', 'apps'); // tests/appendage-registry/ -> repo root -> apps

async function main(): Promise<void> {
  const { loadAppendages, validateAppendageManifest } = await import('../../server/src/apps/appendage-registry.js');

  // 1. Both real apps register with valid manifests.
  const { registered, unavailable } = loadAppendages(appsRoot);
  const ids = registered.map((r: any) => r.manifest.id).sort();
  assert.deepEqual(ids, ['ronin-app-forge', 'ronin-lead-engine'], `both apps register; got ${JSON.stringify(ids)} (unavailable: ${JSON.stringify(unavailable)})`);
  for (const r of registered as any[]) {
    assert.ok(r.validation.valid, `${r.manifest.id} manifest is valid`);
    assert.ok(r.manifest.functions.length >= 1, `${r.manifest.id} declares at least one function`);
    assert.match(r.manifest.transport.defaultBaseUrl, /127\.0\.0\.1|localhost/, `${r.manifest.id} transport is loopback`);
    assert.ok(String(r.manifest.auth.secretRef).startsWith('sealed:'), `${r.manifest.id} secret is a sealed reference`);
  }

  // 2. Validation is fail-closed on the dangerous shapes.
  const base: any = { schemaVersion: 'solomon-appendage-v1', id: 'x', name: 'X', category: 'c', tier: 't', description: 'd', transport: { kind: 'async-job-loopback', baseUrlEnv: 'X', defaultBaseUrl: 'http://127.0.0.1:9', healthPath: '/healthz' }, auth: { type: 'session-cookie', secretRef: 'sealed:x' }, standalone: true, functions: [{ functionId: 'f', summary: 's', method: 'POST', path: '/x', mode: 'write', risk: 'GOVERNED_CONFIRMATION_REQUIRED', input: {}, evidence: [] }] };
  assert.ok(validateAppendageManifest(base).validation.valid, 'a well-formed manifest validates');
  assert.ok(!validateAppendageManifest({ ...base, transport: { ...base.transport, defaultBaseUrl: 'https://evil.example.com' } }).validation.valid, 'a non-loopback baseUrl is a blocker (no public-URL appendage)');
  assert.ok(!validateAppendageManifest({ ...base, auth: { ...base.auth, secretRef: 'leadengine-secret' } }).validation.valid, 'a non-sealed secretRef is a blocker');
  assert.ok(!validateAppendageManifest({ ...base, functions: [] }).validation.valid, 'zero functions is a blocker');
  assert.ok(validateAppendageManifest({ ...base, functions: [{ ...base.functions[0], risk: 'SAFE_NOW' }] }).validation.warnings.length > 0, 'a write function without a governed risk warns');

  // 3. A present-but-invalid appendage.json is UNAVAILABLE, never silently registered.
  const tmp = mkdtempSync(join(tmpdir(), 'appendage-'));
  mkdirSync(join(tmp, 'broken'));
  writeFileSync(join(tmp, 'broken', 'appendage.json'), JSON.stringify({ schemaVersion: 'wrong' }));
  const bad = loadAppendages(tmp);
  assert.equal(bad.registered.length, 0, 'an invalid manifest does not register');
  assert.equal(bad.unavailable.length, 1, 'an invalid manifest is reported unavailable with a reason');

  // 4. No apps dir → empty, no crash (standalone Solomon / packaged build).
  assert.deepEqual(loadAppendages(join(tmp, 'nope')), { registered: [], unavailable: [] }, 'a missing apps dir yields no appendages, fail-closed');

  console.log('APPENDAGE_REGISTRY PASS · both Ronin apps register with valid loopback+sealed manifests; invalid/missing manifests fail closed (unavailable, never invoked)');
}

main().catch((error) => { console.error(error); process.exit(1); });
