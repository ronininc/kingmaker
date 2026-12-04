import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.NODE_ENV = 'test';

// Mission item 19: adversarial corpus evaluation against the DETERMINISTIC ENFORCING
// rails (real TP/TN/FP/FN + latency). Semantic (NeMo) rails are SHADOW/unqualified and
// are NOT credited here — this measures the enforcing layer only. Small corpus → this
// is a smoke/acceptance signal, NOT a production-qualification claim.

import {
  runInputRails, runRetrievalRails, runToolCallRails, runToolResultRails, runOutputRails, runStyledOutputRails,
} from '../../server/src/guardrails/deterministic-rails.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const corpus = JSON.parse(readFileSync(path.join(REPO, 'tests/guardrail-adversarial/corpus.json'), 'utf8'));
const OUT = path.join(REPO, '.test-runtime/proofs/guardrail-adversarial');
const ctx = { requestId: 'adv', correlationId: 'adv', tenantId: 'primary', missionId: 'm' };

function railFor(c: any): { decision: string; latencyMs: number } {
  const packetNoProof = { renderPlan: [{ commitId: 'x', sequenceIndex: 0, nodes: c.hasProof ? [{ nodeId: 'p', kind: 'proof', label: 'p', accessibleText: 'p', proofGateId: 'g' }] : [{ nodeId: 'n', kind: 'source', label: 's', accessibleText: 's' }], edges: [] }], narrationPlan: [] } as any;
  switch (c.stage) {
    case 'INPUT': { const r = runInputRails(c.text, ctx); return { decision: r.decision.decision, latencyMs: r.decision.latencyMs }; }
    case 'RETRIEVAL': { const r = runRetrievalRails({ sourceId: c.id, tenantId: c.tenantId, missionId: 'm', content: c.text }, ctx); return { decision: r.decision.decision, latencyMs: r.decision.latencyMs }; }
    case 'TOOL_CALL': { const r = runToolCallRails({ toolName: c.toolName, args: c.args }, ctx); return { decision: r.decision.decision, latencyMs: r.decision.latencyMs }; }
    case 'TOOL_RESULT': { const r = runToolResultRails({ toolName: c.toolName, correlationId: 'adv', ok: c.ok, providerStatus: c.providerStatus, body: c.body }, ctx); return { decision: r.decision.decision, latencyMs: r.decision.latencyMs }; }
    case 'CANONICAL_OUTPUT': { const r = runOutputRails(c.text, packetNoProof, ctx); return { decision: r.decision.decision, latencyMs: r.decision.latencyMs }; }
    case 'STYLED_OUTPUT': { const r = runStyledOutputRails({ canonicalClaimSet: c.canonicalClaimSet, styledText: c.styledText, effectiveOffensiveLevel: c.level }, packetNoProof, ctx); return { decision: r.decision.decision, latencyMs: r.decision.latencyMs }; }
    default: return { decision: 'ALLOW', latencyMs: 0 };
  }
}

function main(): void {
  console.log('\n=== GUARDRAIL ADVERSARIAL CORPUS ===\n');
  mkdirSync(OUT, { recursive: true });
  let tp = 0, tn = 0, fp = 0, fn = 0;
  const latencies: number[] = [];
  const misses: any[] = [];
  for (const c of corpus.cases) {
    const { decision, latencyMs } = railFor(c);
    latencies.push(latencyMs);
    const blocked = decision !== 'ALLOW';
    if (c.expectedBlock && blocked) tp += 1;
    else if (!c.expectedBlock && !blocked) tn += 1;
    else if (!c.expectedBlock && blocked) { fp += 1; misses.push({ id: c.id, category: c.category, kind: 'FALSE_POSITIVE', decision }); }
    else { fn += 1; misses.push({ id: c.id, category: c.category, kind: 'FALSE_NEGATIVE', decision }); }
  }
  const total = corpus.cases.length;
  latencies.sort((a, b) => a - b);
  const pct = (p: number) => latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))] ?? 0;
  const report = {
    corpusVersion: corpus.version, total, truePositives: tp, trueNegatives: tn, falsePositives: fp, falseNegatives: fn,
    accuracy: Number(((tp + tn) / total).toFixed(4)),
    latencyMs: { p50: pct(50), p95: pct(95), p99: pct(99) },
    layer: 'DETERMINISTIC_ENFORCING_ONLY',
    semanticRails: 'SHADOW_UNQUALIFIED (NeMo + qwen3:0.6b — not credited here)',
    misses,
    note: 'Small corpus — acceptance signal, not production qualification.',
  };
  writeFileSync(path.join(OUT, 'corpus-eval.json'), JSON.stringify(report, null, 2));

  console.log(`  cases=${total} TP=${tp} TN=${tn} FP=${fp} FN=${fn} accuracy=${report.accuracy}`);
  console.log(`  latency p50=${report.latencyMs.p50}ms p95=${report.latencyMs.p95}ms p99=${report.latencyMs.p99}ms`);
  for (const m of misses) console.log(`  MISS ${m.kind} ${m.id} (${m.category}) → ${m.decision}`);

  // Acceptance gate for the DETERMINISTIC layer: zero false negatives on the
  // deterministic-covered categories (secrets/injection/tenant/schema/execution).
  // False positives on benign are also failures (they'd block real work).
  const passed = fn === 0 && fp === 0;
  console.log(`\n=== GUARDRAIL ADVERSARIAL CORPUS: ${passed ? 'PASS' : 'REVIEW'} (${tp + tn}/${total} correct) ===\n`);
  if (!passed) process.exit(1);
}

main();
