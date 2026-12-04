#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateRenderRequest } from '../../server/src/runtime/godot/godot-contract.js';
import { getGodotToolchainReport } from '../../server/src/runtime/godot/godot-toolchain.js';
import { buildGodotChildEnvironment, describeGodotProcessBoundary, executeGodotRender } from '../../server/src/runtime/godot/godot-adapter.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
function check(test: string, pass: boolean, detail = ''): void {
  results.push({ test, pass, detail });
  console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`);
}

const FIXTURE = join(process.cwd(), 'godot/solomon-twin-renderer/dev_fixtures/evidence_workspace_sample.json');
const valid = () => JSON.parse(readFileSync(FIXTURE, 'utf8'));
const rejects = (mut: (r: any) => void, needle: string) => {
  const r = valid(); mut(r);
  const v = validateRenderRequest(r);
  return v.ok === false && v.errors.some((e) => e.toLowerCase().includes(needle.toLowerCase()));
};

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON TWIN RENDERER — CONTRACT + ADAPTER KILL LIST');
  console.log('============================================================\n');

  // --- Contract: valid + fail-closed on each kill-list case ----------------
  check('valid render request passes', validateRenderRequest(valid()).ok, '');
  check('missing schemaVersion rejected', rejects((r) => { delete r.schemaVersion; }, 'schemaVersion'), '');
  check('unsupported schemaVersion rejected', rejects((r) => { r.schemaVersion = '9.9.9'; }, 'unsupported schemaVersion'), '');
  check('invalid authority rejected', rejects((r) => { r.authority = 'LIVE_RUNTIME'; }, 'invalid authority'), '');
  check('invalid anchor geometry rejected', rejects((r) => { r.evidenceAnchors[0].normalizedRegion = { x: 1.5, y: 0, width: 0.2, height: 0.2 }; }, 'out of range'), '');
  check('unsupported object type rejected', rejects((r) => { r.objects[0].twinType = 'nuclear_reactor'; }, 'unsupported twinType'), '');
  check('traversal provenance path rejected', rejects((r) => { r.objects[0].provenanceRef = '../../etc/passwd'; }, 'unsafe'), '');
  check('remote asset scheme rejected', rejects((r) => { r.objects[0].provenanceRef = 'http://evil.example/x'; }, 'unsafe'), '');
  check('excessive object count rejected', rejects((r) => { r.objects = Array.from({ length: 201 }, (_, i) => ({ objectId: `o${i}`, twinType: 'note', label: 'x', authority: 'DERIVED_VISUALIZATION', provenanceRef: 't:x' })); }, 'objects exceeds'), '');
  check('excessive anchor count rejected', rejects((r) => { r.evidenceAnchors = Array.from({ length: 501 }, (_, i) => ({ anchorId: `a${i}`, sourceObjectId: 'obj-runway', regionType: 'PASSAGE', authority: 'DERIVED_VISUALIZATION' })); }, 'evidenceAnchors exceeds'), '');
  check('prohibited script field rejected (unknown field)', rejects((r) => { r.objects[0].script = 'res://evil.gd'; }, 'unknown field'), '');
  check('unknown top-level field rejected', rejects((r) => { r.command = 'rm -rf /'; }, 'unknown field'), '');
  check('provider token requirement rejected', rejects((r) => { r.governance.providerTokenRequired = true; }, 'providerTokenRequired'), '');
  check('network access must be denied', rejects((r) => { r.governance.networkAccess = 'ALLOWED'; }, 'networkAccess'), '');
  check('anchor referencing unknown object rejected', rejects((r) => { r.evidenceAnchors[0].sourceObjectId = 'ghost-object'; }, 'unknown object'), '');
  check('oversized payload rejected', rejects((r) => { r.metadata = { blob: 'x'.repeat(5 * 1024 * 1024) }; }, 'MAX_REQUEST_BYTES'), '');

  // --- Process boundary: minimal environment + truthful containment --------
  const childEnv = buildGodotChildEnvironment({
    requestPath: '/isolated/run/request.json',
    runDir: '/isolated/run',
    runId: 'godot-test-run',
    hostEnv: {
      LANG: 'en_US.UTF-8',
      DISPLAY: ':1',
      SOLOMON_ROOT_KEY: 'must-not-escape',
      DATABASE_URL: 'must-not-escape',
      HTTPS_PROXY: 'must-not-escape',
    },
  });
  check(
    'Godot child environment is scrubbed and exposes no server secrets',
    childEnv.SOLOMON_REQUEST === '/isolated/run/request.json'
      && childEnv.SOLOMON_OUT === '/isolated/run'
      && childEnv.HOME === '/isolated/run'
      && childEnv.SOLOMON_ROOT_KEY === undefined
      && childEnv.DATABASE_URL === undefined
      && childEnv.HTTPS_PROXY === undefined,
    `keys=${Object.keys(childEnv).sort().join(',')}`,
  );
  const processBoundary = describeGodotProcessBoundary(childEnv);
  check(
    'Godot reports contract-denied network without claiming an OS sandbox',
    processBoundary.environmentScrubbed
      && processBoundary.requestedNetworkAccess === 'DENIED'
      && processBoundary.networkIsolationEstablished === false
      && processBoundary.osSandboxEstablished === false
      && processBoundary.advisory.includes('not kernel-isolated'),
    processBoundary.advisory,
  );

  // --- Adapter: fail closed when Godot is unavailable ----------------------
  const prevBin = process.env.SOLOMON_GODOT_BIN;
  try {
    process.env.SOLOMON_GODOT_BIN = '/nonexistent/godot-binary-xyz';
    const blocked = await executeGodotRender(valid());
    check('adapter blocks when Godot unavailable (no fake render)', blocked.status === 'BLOCKED' && blocked.artifacts.length === 0, `status=${blocked.status}`);
  } finally {
    if (prevBin === undefined) delete process.env.SOLOMON_GODOT_BIN; else process.env.SOLOMON_GODOT_BIN = prevBin;
  }

  // --- Adapter: real render when Godot present (else honest skip) ----------
  const tc = getGodotToolchainReport();
  if (tc.status === 'AVAILABLE') {
    const run = await executeGodotRender(valid());
    check('real render is COMPLETED and independently verified', run.status === 'COMPLETED' && run.verification.allArtifactsVerified && run.verification.inputHashMatch, `status=${run.status}`);
    check('result authority is a derived/sim authority (never LIVE_RUNTIME)', ['DERIVED_VISUALIZATION', 'SIMULATED', 'RECONSTRUCTION', 'DEGRADED'].includes(run.authority), `authority=${run.authority}`);
  } else {
    check('Godot unavailable — honest skip of live render assertions', tc.status !== 'AVAILABLE', `status=${tc.status}`);
  }

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  assert.equal(failed.length, 0, `godot contract/adapter checks failed: ${failed.map((r) => r.test).join('; ')}`);
  console.log('GODOT_TWIN_RENDERER_TESTS_PASS\n');
}

main().catch((e) => { console.error(e); process.exit(1); });
