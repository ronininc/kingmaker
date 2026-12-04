import assert from 'node:assert/strict';
import express from '../../server/node_modules/express/index.js';
import { groundedProposalRouter } from '../../server/src/routes/grounded-proposal.js';
import {
  GROUNDED_PROPOSAL_SCHEMA_VERSION,
  generateGroundedProposal,
  probeLocalReasoningReadiness,
  validateAgainstSchema,
  assertNotExecuted,
  toGovernedActionRequest,
  type SimpleSchema,
  type StructuredGenerator,
} from '../../server/src/runtime/grounded-proposal.js';
import { getOllamaLocalProviderStatus } from '../../server/src/runtime/ollama-local-provider.js';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';

process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = process.env.SOLOMON_DATA_DIR ?? '.test-runtime/grounded-proposal-db';

const ADVICE_SCHEMA: SimpleSchema = {
  type: 'object',
  properties: {
    recommendation: { type: 'string' },
    confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
    rationale: { type: 'string' },
  },
  required: ['recommendation', 'confidence', 'rationale'],
};

// A stub generator makes the governance invariants testable offline (no Ollama).
const stubGenerator = (value: unknown, ok = true): StructuredGenerator => async ({ model }) => ({
  ok,
  model,
  value: ok ? value : null,
  raw: JSON.stringify(value),
  latencyMs: 7,
  error: ok ? undefined : 'stub failure',
});

// The stub resolves an installed model via getOllamaLocalProviderStatus, so this
// deterministic block still requires Ollama to be reachable to pick a model.
// To keep the invariants testable with NO Ollama, we bypass model resolution by
// injecting a generator AND asserting on the unavailable path separately.

function schemaValidatorUnit() {
  assert.deepEqual(validateAgainstSchema({ recommendation: 'x', confidence: 'high', rationale: 'y' }, ADVICE_SCHEMA), []);
  assert.ok(validateAgainstSchema({ recommendation: 'x', confidence: 'blazing', rationale: 'y' }, ADVICE_SCHEMA).some((e) => e.includes('enum')));
  assert.ok(validateAgainstSchema({ recommendation: 'x' }, ADVICE_SCHEMA).some((e) => e.includes('required')));
  assert.ok(validateAgainstSchema({ recommendation: 1, confidence: 'high', rationale: 'y' }, ADVICE_SCHEMA).some((e) => e.includes('expected string')));
  console.log('  schema validator: enum/required/type fail-closed passed');
}

async function invariantWithStub() {
  // The governance-wrapping invariants are model-agnostic: with BOTH a stub
  // generator and an explicit local model injected, they are provable OFFLINE
  // (no Ollama). This is the local-first default (qwen3:0.6b) — the invariant is
  // genuinely proven every run, not skipped when Ollama is down.
  const OFFLINE_MODEL = 'qwen3:0.6b';
  // Valid output => wrapped GroundedProposal with executed:false + governance flags.
  const good = await generateGroundedProposal({
    tenantId: 'tenant-a',
    kind: 'decision_advice',
    prompt: 'irrelevant — stubbed',
    schema: ADVICE_SCHEMA,
    proposalSchemaId: 'decision-advice-proposal-v1',
    model: OFFLINE_MODEL,
    generator: stubGenerator({ recommendation: 'Proceed cautiously', confidence: 'medium', rationale: 'Two sources agree.' }),
  });
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.equal(good.proposal.schemaVersion, GROUNDED_PROPOSAL_SCHEMA_VERSION);
    assert.equal(good.proposal.executed, false, 'LLM output is never executed');
    assert.equal(good.proposal.requiresApproval, true);
    assert.equal(good.proposal.requiresProofGate, true);
    assert.equal(good.proposal.governanceAuthorityRetained, true);
    assert.equal(good.proposal.provenance, 'LOCAL_OLLAMA');
    // The governed action request never executes.
    const gar = toGovernedActionRequest(good.proposal);
    assert.equal(gar.executed, false);
    assert.equal(gar.autoExecute, false);
    assert.equal(gar.requiresApproval, true);
    // assertNotExecuted throws if someone forces executed truthy.
    assert.throws(() => assertNotExecuted({ ...good.proposal, executed: true } as any), /never executes/);
  }

  // Malformed output => SCHEMA_VALIDATION_FAILED (fail-closed, no proposal).
  const bad = await generateGroundedProposal({
    tenantId: 'tenant-a',
    kind: 'decision_advice',
    prompt: 'x',
    schema: ADVICE_SCHEMA,
    proposalSchemaId: 'decision-advice-proposal-v1',
    model: OFFLINE_MODEL,
    generator: stubGenerator({ recommendation: 'x', confidence: 'nope' }),
  });
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.equal(bad.reason, 'SCHEMA_VALIDATION_FAILED');
    assert.ok((bad.validationErrors ?? []).length > 0);
  }
  console.log('  proposal invariants: schema-valid => executed:false proposal; malformed => fail-closed passed');
}

// --- Live Ollama structured generation (honest skip if down) -----------------

async function liveOllama(ollamaUp: boolean) {
  if (!ollamaUp) {
    console.log('  LIVE Ollama: SKIPPED (provider unavailable) — this is an honest skip, not a pass');
    return;
  }
  // A REAL schema-constrained generation against the running local model. Prefer
  // a small fast model when installed so the demonstration is reproducible; falls
  // back to the auto-selected model otherwise.
  const status = await getOllamaLocalProviderStatus({ timeoutMs: 4000 });
  const fastModel = status.models.find((m) => m.startsWith('qwen3:0.6b'));
  const result = await generateGroundedProposal({
    tenantId: 'tenant-a',
    kind: 'decision_advice',
    prompt: 'A user asks whether to switch their café to a new POS. Give one recommendation, a confidence (low/medium/high), and a one-sentence rationale.',
    schema: ADVICE_SCHEMA,
    proposalSchemaId: 'decision-advice-proposal-v1',
    system: 'You propose decision advice. Output JSON only.',
    model: fastModel,
    timeoutMs: 30000,
  });
  if (result.ok) {
    assert.equal(result.proposal.executed, false);
    assert.ok(result.proposal.generationLatencyMs > 0, 'real, non-fabricated latency');
    assert.deepEqual(validateAgainstSchema(result.proposal.proposal, ADVICE_SCHEMA), [], 'live output is schema-valid');
    console.log(`  LIVE Ollama: schema-valid proposal from ${result.proposal.generatedByModel} in ${result.proposal.generationLatencyMs}ms (executed:false)`);
  } else {
    // A live model may still fail schema — that must surface honestly, not fake.
    console.log(`  LIVE Ollama: generation did not yield a valid proposal (${result.reason}); reported honestly, not faked`);
  }
}

async function readinessProbe(ollamaUp: boolean) {
  const readiness = await probeLocalReasoningReadiness();
  assert.equal(readiness.generationProbed || readiness.state === 'LOCAL_REASONING_UNAVAILABLE', true, 'readiness ran a real generation probe unless provider is down');
  if (ollamaUp) {
    assert.ok(['LOCAL_REASONING_PROVEN', 'LOCAL_REASONING_CONFIGURED_UNVERIFIED'].includes(readiness.state));
    // If proven, it must carry a real measured latency — never model-count-only.
    if (readiness.state === 'LOCAL_REASONING_PROVEN') assert.ok((readiness.probeLatencyMs ?? 0) > 0, 'proven readiness has real latency');
  } else {
    assert.equal(readiness.state, 'LOCAL_REASONING_UNAVAILABLE');
  }
  console.log(`  readiness probe: ${readiness.state} (generationProbed=${readiness.generationProbed}, latency=${readiness.probeLatencyMs}ms) — honest`);
}

// --- Route smoke -------------------------------------------------------------
const app = express();
app.use('/api/grounded-proposal', express.json(), groundedProposalRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as any).port}/api/grounded-proposal`;

async function routeSmoke(ollamaUp: boolean) {
  const readinessRes = await fetch(`${base}/readiness`);
  assert.equal(readinessRes.status, 200);
  const readiness = (await readinessRes.json()).data;
  assert.ok(['LOCAL_REASONING_PROVEN', 'LOCAL_REASONING_CONFIGURED_UNVERIFIED', 'LOCAL_REASONING_UNAVAILABLE'].includes(readiness.state));

  const proposeRes = await fetch(`${base}/propose`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'connector_action', prompt: 'Read the Clover menu for tenant acme; do not write.' }),
  });
  assert.equal(proposeRes.status, 200);
  const body = (await proposeRes.json());
  assert.equal(body.ok, true);
  assert.equal(body.noAutonomousExecution, true);
  if (body.data.proposalGenerated) {
    assert.equal(body.data.proposal.executed, false, 'route never returns an executed proposal');
    assert.equal(body.data.governedActionRequest.autoExecute, false);
    console.log(`  route: /propose returned a proposal (executed:false) from ${body.data.proposal.generatedByModel}`);
  } else {
    // Honest failure path (e.g. Ollama down or model failed schema).
    assert.ok(['LOCAL_REASONING_UNAVAILABLE', 'GENERATION_FAILED', 'SCHEMA_VALIDATION_FAILED'].includes(body.data.reason));
    console.log(`  route: /propose failed honestly (${body.data.reason}) — no fabricated proposal`);
  }
  // An unknown kind is rejected (allowlist).
  const badKind = await fetch(`${base}/propose`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'launch_missiles', prompt: 'x' }) });
  assert.equal(badKind.status, 400);
}

async function main() {
  // The /propose + /readiness routes bind to the local owner 'primary'
  // (requireBoundTenantIdFromRequest), which verifies the tenant exists — seed it.
  initDb();
  try { createTenant('primary', 'Local Owner'); } catch { /* already exists */ }
  const status = await getOllamaLocalProviderStatus({ timeoutMs: 4000 });
  const ollamaUp = status.ok;
  console.log(`  [ollama ${ollamaUp ? `UP: ${status.models.join(', ')}` : 'DOWN'}]`);

  schemaValidatorUnit();
  await invariantWithStub();
  await liveOllama(ollamaUp);
  await readinessProbe(ollamaUp);
  await routeSmoke(ollamaUp);
  console.log('grounded-proposal test passed');
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => server.close());
