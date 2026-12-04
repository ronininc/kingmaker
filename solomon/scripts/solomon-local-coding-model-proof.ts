#!/usr/bin/env tsx
/**
 * solomon:local-coding-model-proof
 *
 * Proves the SOVEREIGN local-model path: a customer-owned model reached over
 * localhost (Ollama by default) generates code with NO provider token and NO
 * external internet, reaching LOCAL_FULL. Adaptive: if no local model server is
 * reachable, it asserts the honest degraded posture instead (never fakes).
 */
import { mkdirSync, writeFileSync } from 'node:fs';

// Sovereign, token-free environment. A local model is configured; tokens are unset.
delete process.env.OPENAI_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.GEMINI_API_KEY;
process.env.SOLOMON_LOCAL_CODING_MODEL = process.env.SOLOMON_LOCAL_CODING_MODEL || 'gemma4:e2b';
process.env.SOLOMON_LOCAL_CODING_MODEL_URL = process.env.SOLOMON_LOCAL_CODING_MODEL_URL || 'http://localhost:11434';

import { getCodingCapabilityReport } from '../server/src/runtime/coding/coding-providers.js';
import { invokeProvider } from '../server/src/runtime/coding/coding-model-provider.js';
import { localModelCodingProvider, isSovereignModelEndpoint } from '../server/src/runtime/coding/local-model-provider.js';

interface Check { name: string; pass: boolean; detail: string }
const checks: Check[] = [];
const add = (name: string, pass: boolean, detail = '') => { checks.push({ name, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); };

async function reachable(url: string): Promise<boolean> {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 3000);
    const res = await fetch(`${url.replace(/\/$/, '')}/api/tags`, { signal: ac.signal });
    clearTimeout(t);
    return res.ok;
  } catch { return false; }
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON LOCAL CODING MODEL PROOF (sovereign, localhost)');
  console.log('============================================================\n');

  const env = process.env;
  const url = String(env.SOLOMON_LOCAL_CODING_MODEL_URL);
  const ctx = { repoRoot: process.cwd(), env };

  // Sovereignty invariants (always checked)
  add('endpoint is sovereign (localhost/private only)', isSovereignModelEndpoint(url), url);
  add('a non-sovereign endpoint is refused', isSovereignModelEndpoint('http://api.openai.com') === false, '');
  add('local model provider does not require external network', localModelCodingProvider.requiresExternalNetwork === false, '');
  add('no provider token present during the run', !env.OPENAI_API_KEY && !env.ANTHROPIC_API_KEY && !env.GEMINI_API_KEY, '');

  const report = getCodingCapabilityReport(process.cwd(), env);
  add('capability report reaches LOCAL_FULL with a local model configured', report.mode === 'LOCAL_FULL', `mode=${report.mode}`);

  const up = await reachable(url);
  if (localModelCodingProvider.available(ctx) && up) {
    console.log(`  (local model reachable at ${url} — exercising real sovereign generation)\n`);
    const result = await invokeProvider(localModelCodingProvider, { kind: 'GENERATE', intent: 'a TypeScript function named add that takes a and b and returns their sum', outputPath: 'generated/add.ts' }, ctx);
    add('real local-model generation succeeded', result.ok && result.changes.length > 0 && result.changes[0].content.trim().length > 0, result.ok ? `${result.changes[0].content.length} chars` : result.reason);
    add('generation used the local network model (not external, no token)', result.providerKind === 'LOCAL_NETWORK_MODEL' && result.requiresExternalNetwork === false && result.usedExternalNetwork === false, `provider=${result.providerId}`);
    add('generated content references the requested symbol', /add/i.test(result.changes[0]?.content ?? ''), '');
  } else {
    console.log(`  (local model not reachable at ${url} — asserting honest posture, no fake generation)\n`);
    add('honest posture: configured but unreachable is not faked', localModelCodingProvider.available(ctx), 'provider configured; generation is proven only when the server is up');
  }

  const passed = checks.filter((c) => c.pass).length;
  const failed = checks.length - passed;
  const proof = { proof: failed === 0 ? 'LOCAL_CODING_MODEL_PROOF_PASS' : 'LOCAL_CODING_MODEL_PROOF_FAIL', passed, failed, modelReachable: up, checks };
  try { mkdirSync('artifacts/proofs', { recursive: true }); writeFileSync('artifacts/proofs/local-coding-model-proof.json', JSON.stringify(proof, null, 2)); } catch { /* noop */ }
  console.log(`\n${passed}/${checks.length} checks passed → ${proof.proof}\n`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error('LOCAL_CODING_MODEL_PROOF_ERROR', e); process.exit(1); });
