import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the Kimi‑K2 (Ollama Cloud) overflow booster across the DELEGATION spine + CODEGEN registry
// (the reasoning-ladder tier is covered by tests/inference-ladder). Hermetic: env toggles + an injected
// fetch, zero network. Confirms auto-delegations prefer Kimi when keyed (Claude last-resort), the brain
// runner routes 'kimi' over HTTP, availability reflects the key, the egress firewall still guards the
// cloud call, and the Kimi codegen provider is well-formed + gated OFF by default.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const S = (p: string) => join(root, 'server/src', p);
  const lane: any = await import(S('runtime/delegation-lane.ts'));
  const br: any = await import(S('providers/brain-runner.ts'));
  const kimi: any = await import(S('runtime/inference/kimi-provider.ts'));
  const coding: any = await import(S('runtime/coding/kimi-secure-coding-provider.ts'));

  const savedKey = process.env.OLLAMA_API_KEY;
  const savedKill = process.env.SOLOMON_KIMI_ENABLED;
  delete process.env.SOLOMON_KIMI_ENABLED;

  // ── 1) DELEGATION prefers Kimi when keyed; falls back to Claude when off (isKimiConfigured is read live) ──
  process.env.OLLAMA_API_KEY = 'test-key';
  const withKimi = lane.composeDelegationRequest('draft my emails to the new leads');
  assert.equal(withKimi.brain, 'kimi', 'an auto-delegation prefers Kimi when it is keyed');
  delete process.env.OLLAMA_API_KEY;
  const noKimi = lane.composeDelegationRequest('draft my emails to the new leads');
  assert.equal(noKimi.brain, 'claude', 'falls back to Claude (last-resort) when Kimi is off');
  // The kill-switch forces it off even with a key present.
  process.env.OLLAMA_API_KEY = 'test-key'; process.env.SOLOMON_KIMI_ENABLED = '0';
  assert.equal(lane.composeDelegationRequest('draft my emails to the new leads').brain, 'claude', 'kill-switch disables Kimi');
  delete process.env.SOLOMON_KIMI_ENABLED;

  // An explicit "ask claude ..." is untouched — Claude stays reachable on demand.
  const explicit = lane.composeExplicitHelperRequest('ask claude to explain this');
  assert.equal(explicit.brain, 'claude', 'explicitly naming Claude still routes to Claude');

  // ── 2) BRAIN RUNNER routes 'kimi' over HTTP; unknown brain is a hard error ──
  const packet = { taskId: 't1', goal: 'draft a note', acceptanceCriteria: ['under 150 words'], constraints: [], context: '', toolAllowlist: [], outputContract: 'plain text', escalation: 'ASK_OPERATOR' };
  const runner = br.makeBrainRunner({
    runClaude: async () => ({ brain: 'claude', output: 'C' }),
    runOpenai: async () => ({ brain: 'openai', output: 'O' }),
    runKimi: async () => ({ brain: 'kimi', output: 'K' }),
  });
  assert.equal((await runner({ packet, brain: 'kimi' })).output, 'K', 'runner routes kimi → runKimi');
  await assert.rejects(() => runner({ packet, brain: 'gemini' as any }), /UNKNOWN_BRAIN/, 'an unknown brain is refused, never silently answered');

  // ── 3) AVAILABILITY reflects the key ──
  process.env.OLLAMA_API_KEY = 'test-key';
  assert.equal(br.brainAvailability().kimi.configured, true, 'kimi shows configured when keyed');
  assert.equal(br.brainAvailability().anyConfigured, true, 'a Kimi key alone makes a brain reachable');

  // ── 4) runKimiBrain: unconfigured throws; egress firewall still guards; clean call returns output ──
  delete process.env.OLLAMA_API_KEY;
  await assert.rejects(() => br.runKimiBrain(packet), /KIMI_NOT_CONFIGURED/, 'no key → honest refusal, never a fake call');

  process.env.OLLAMA_API_KEY = 'test-key';
  // Customer/operational context must NEVER ride the cloud brain — the external-llm egress firewall fails closed.
  const dirty = { ...packet, goal: 'summarize this', context: 'customer context: annual revenue: 5000000 for this account' };
  await assert.rejects(() => br.runKimiBrain(dirty), /FAIL_CLOSED|egress|customer/i, 'customer data never egresses to Kimi');

  // Clean packet + injected fetch (no network) → real runKimiBrain path returns the model output.
  kimi.__setKimiFetchForTests(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'Here is the drafted note.' } }] }), { status: 200 }));
  const out = await br.runKimiBrain(packet);
  assert.equal(out.brain, 'kimi'); assert.match(out.output, /drafted note/);
  kimi.__setKimiFetchForTests(null);

  // ── 5) CODEGEN provider is well-formed + gated OFF by default (opt-in + key required) ──
  const kp = coding.kimiSecureCodingProvider;
  assert.equal(kp.id, 'kimi-secure'); assert.equal(kp.kind, 'EXTERNAL_OPTIONAL'); assert.equal(kp.requiresExternalNetwork, true);
  assert.equal(kp.available({ env: {} }), false, 'codegen Kimi lane is OFF without opt-in + key (never a hidden fallback)');
  assert.ok(kp.handles({ kind: 'GENERATE', intent: 'build a util' }) === true);

  if (savedKey === undefined) delete process.env.OLLAMA_API_KEY; else process.env.OLLAMA_API_KEY = savedKey;
  if (savedKill === undefined) delete process.env.SOLOMON_KIMI_ENABLED; else process.env.SOLOMON_KIMI_ENABLED = savedKill;

  console.log('PASS kimi-overflow-delegation — auto-delegations prefer Kimi when keyed (Claude last-resort, explicit ask-claude preserved), brain runner routes kimi over HTTP, availability reflects the key, egress firewall guards the cloud call, codegen Kimi lane well-formed + gated OFF');
  console.log('\nALL PASS — the Kimi booster reaches delegation + codegen, governed and off-by-default');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
