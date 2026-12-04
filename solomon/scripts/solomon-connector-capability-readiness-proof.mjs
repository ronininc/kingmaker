// Connector capability readiness proof.
//
// Behaviour-backed (not marker-only): this proof RUNS the real state-machine +
// route test and requires it to pass, then scans the source for the required
// 11 states and the false-positive guards. A marker scan alone would report PASS
// on the presence of an identifier even if the runtime were broken, so the
// executable test is the primary evidence.

import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const assert = (c, m) => { if (!c) throw new Error(m); };

const files = [
  'server/src/connectors/capability-readiness.ts',
  'server/src/routes/connector-capability-readiness.ts',
  'server/src/index.ts',
  'tests/connector-capability-readiness/run.ts',
  'package.json',
];
for (const f of files) assert(existsSync(f), `missing ${f}`);

// 1. PRIMARY EVIDENCE — run the executable test and require a real pass.
const run = spawnSync(
  'node',
  ['--experimental-sqlite', './server/node_modules/tsx/dist/cli.mjs', 'tests/connector-capability-readiness/run.ts'],
  { encoding: 'utf8' },
);
const out = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
assert(run.status === 0, `capability-readiness test failed (exit ${run.status}):\n${out}`);
assert(out.includes('connector-capability-readiness test passed'), `test did not report pass:\n${out}`);
assert(out.includes('all 11 states + invariants passed'), 'unit state-machine coverage marker missing from test output');

// 2. Source markers — all 11 North Star states are modelled.
const module = readFileSync('server/src/connectors/capability-readiness.ts', 'utf8');
for (const state of [
  'NOT_CONFIGURED', 'CONFIGURED_UNVERIFIED', 'VERIFYING', 'VERIFIED_READ',
  'WRITE_GATED_UNPROVEN', 'VERIFIED_WRITE_GATED', 'STALE', 'DEGRADED',
  'BLOCKED', 'ERROR', 'DEMO_FIXTURE',
]) assert(module.includes(`'${state}'`), `missing state ${state}`);

const all = files.map((f) => readFileSync(f, 'utf8')).join('\n');
for (const marker of [
  'deriveCapabilityReadiness', 'probeCapabilityReadiness', 'applyStaleness',
  'LIVE_VERIFIED_STATES', 'correlationId', 'adapterVersion', 'writeProven',
  "kind: CapabilityKind", 'ttlMs', 'ProbeDimension',
  '/api/connector-capability-readiness', 'connectorCapabilityReadinessRouter',
  'solomon:connector-capability-readiness-proof', 'test:connector-capability-readiness',
]) assert(all.includes(marker), `missing marker ${marker}`);

// 3. Negative guards — the state machine must NOT contain a path that lets a
// mock lane or a merely-configured capability report a live-verified state.
assert(
  /if \(d\.lane === 'mock'\)[\s\S]{0,220}DEMO_FIXTURE/.test(module),
  'mock lane must short-circuit to DEMO_FIXTURE before any verified state',
);
assert(
  /if \(!probe\)[\s\S]{0,160}CONFIGURED_UNVERIFIED/.test(module),
  'configured-but-unprobed must resolve to CONFIGURED_UNVERIFIED',
);
for (const unsafe of [
  "lane === 'mock' ? 'VERIFIED_READ'",
  'configured ? \'VERIFIED_READ\'',
  'return snap(\'VERIFIED_READ\', \'configured',
]) assert(!module.includes(unsafe), `unsafe path present: ${unsafe}`);

console.log('CONNECTOR_CAPABILITY_READINESS_PROOF PASS');
