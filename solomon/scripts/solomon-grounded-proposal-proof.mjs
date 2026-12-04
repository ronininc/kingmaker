// GroundedProposal proof.
//
// Behaviour-backed: runs the real proposal test (schema-constrained generation,
// executed:false invariant, fail-closed schema validation, honest readiness
// probe, live Ollama when available) then scans source for contract + guards.

import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const assert = (c, m) => { if (!c) throw new Error(m); };

const files = [
  'server/src/runtime/grounded-proposal.ts',
  'server/src/routes/grounded-proposal.ts',
  'server/src/runtime/ollama-local-provider.ts',
  'server/src/index.ts',
  'tests/grounded-proposal/run.ts',
  'package.json',
];
for (const f of files) assert(existsSync(f), `missing ${f}`);

// PRIMARY EVIDENCE — run the executable test.
const run = spawnSync(
  'node',
  ['--experimental-sqlite', './server/node_modules/tsx/dist/cli.mjs', 'tests/grounded-proposal/run.ts'],
  { encoding: 'utf8' },
);
const out = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
assert(run.status === 0, `grounded-proposal test failed (exit ${run.status}):\n${out}`);
assert(out.includes('grounded-proposal test passed'), `test did not pass:\n${out}`);
assert(out.includes('schema-valid => executed:false proposal'), 'executed:false invariant marker missing');
// Readiness must be genuinely generation-probed (never model-count-only).
assert(out.includes('generationProbed=true') || out.includes('LOCAL_REASONING_UNAVAILABLE'), 'readiness must run a real generation probe');

// Source contract markers.
const module = readFileSync('server/src/runtime/grounded-proposal.ts', 'utf8');
for (const marker of [
  'grounded-proposal-v1', 'executed: false', 'requiresApproval: true', 'requiresProofGate: true',
  'governanceAuthorityRetained: true', 'validateAgainstSchema', 'probeLocalReasoningReadiness',
  'LOCAL_REASONING_PROVEN', 'LOCAL_REASONING_CONFIGURED_UNVERIFIED', 'LOCAL_REASONING_UNAVAILABLE',
  'generationProbed', 'assertNotExecuted', 'toGovernedActionRequest', 'no silent',
]) assert(module.includes(marker), `missing marker ${marker}`);

const provider = readFileSync('server/src/runtime/ollama-local-provider.ts', 'utf8');
assert(provider.includes('runOllamaStructuredGeneration'), 'schema-constrained generation function missing');
assert(provider.includes('format: params.schema'), 'Ollama format(schema) constraint missing');

// Negative guards — the LLM layer must never fabricate readiness or execute.
for (const unsafe of [
  'executed: true',
  "state: 'LOCAL_REASONING_PROVEN' }; // model count",
  'autoExecute: true',
]) assert(!module.includes(unsafe), `unsafe marker present: ${unsafe}`);
// readiness PROVEN must be gated on `proven` (a real generation result).
assert(/state: proven \? 'LOCAL_REASONING_PROVEN'/.test(module), 'PROVEN must be gated on a real generation probe result');

console.log('GROUNDED_PROPOSAL_PROOF PASS');
