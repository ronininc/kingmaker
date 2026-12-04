// SOLOMON × KNOWLEDGE-BASE INTEGRATION BENCHMARK.
//
// Measures the ONE thing that matters after wiring the KB into the live answer path: does Solomon
// reference its LOCAL media when (and only when) the library genuinely covers a question — and does it
// FAIL FORWARD (next steps) rather than recite status when it can't. Runs a labeled question set through
// the REAL grounding pipeline (buildGroundedInformationalResult) with the web grounder stubbed to
// ungrounded, so the result is deterministic and isolates the KB integration (local vs not-local).
//
// Re-run after each fix to watch the deltas: `npm run solomon:kb-benchmark`.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGroundedInformationalResult } from '../../server/src/intelligence/informational-engine.js';

interface Case { q: string; expect: 'local' | 'web' }

// expect:'local' = the library SHOULD answer it (a reference lookup it covers).
// expect:'web'   = it should NOT ground local (advice / decision / current-events / uncovered).
const CASES: Case[] = [
  { q: 'what does Vitruvius say about the symmetry and proportion of a temple', expect: 'local' },
  { q: 'what is the etymology of the word algorithm', expect: 'local' },
  { q: 'what is the meaning of the word philosophy', expect: 'local' },
  { q: 'what does Plato say about the theory of forms', expect: 'local' },
  { q: 'who was Marcus Aurelius and what did he believe', expect: 'local' },
  { q: 'what does the book of Genesis say about the creation of the world', expect: 'local' },
  { q: 'explain the concept of the golden ratio in classical architecture', expect: 'local' }, // now covered — the encyclopedia field (Simple English Wikipedia) added golden-ratio content
  { q: 'tell me about the philosophy of the Stoics', expect: 'local' }, // filler-heavy yet genuinely covered — exercises the filler-strip
  { q: 'should I raise prices at my restaurant', expect: 'web' },
  { q: 'what is the weather in phoenix today', expect: 'web' },
  { q: 'how do I grow my instagram following', expect: 'web' },
  { q: 'what is the current price of bitcoin', expect: 'web' },
  { q: 'recommend a marketing strategy for my coffee shop', expect: 'web' },
  { q: 'is it worth buying a new laptop right now', expect: 'web' },
  { q: 'what are the latest ai news this week', expect: 'web' },
];

(async () => {
  const rows: Array<{ q: string; expect: string; got: string; ok: boolean; ms: number; failForward: boolean }> = [];
  for (const c of CASES) {
    const stub = async () => ({ grounded: false as const, query: c.q, reason: 'web stub (benchmark)', unread: [] });
    const t0 = Date.now();
    const r = await buildGroundedInformationalResult({ query: c.q, tenantId: 'primary' } as never, { intentType: 'INFORMATIONAL' } as never, stub);
    const ms = Date.now() - t0;
    const got = String(r.rawModel || '').includes('local-knowledge-library') ? 'local' : 'web';
    const failForward = got === 'web' && /turn on internet|name a source|paste a link|connector/i.test(String(r.executiveSummary || ''));
    rows.push({ q: c.q, expect: c.expect, got, ok: got === c.expect, ms, failForward });
  }

  const covered = rows.filter((r) => r.expect === 'local');
  const uncovered = rows.filter((r) => r.expect === 'web');
  const groundedLocal = rows.filter((r) => r.got === 'local');
  const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);
  const recall = pct(covered.filter((r) => r.got === 'local').length, covered.length);        // covered Qs actually grounded local
  const precision = pct(groundedLocal.filter((r) => r.expect === 'local').length, groundedLocal.length); // local grounds that were correct
  const accuracy = pct(rows.filter((r) => r.ok).length, rows.length);
  const localRate = pct(groundedLocal.length, rows.length);
  const failFwd = pct(uncovered.filter((r) => r.failForward).length, uncovered.length);
  const localMs = groundedLocal.map((r) => r.ms);
  const avgLocalMs = localMs.length ? Math.round(localMs.reduce((a, b) => a + b, 0) / localMs.length) : 0;

  const report = { generatedAt: new Date().toISOString(), total: rows.length, accuracyPct: accuracy, precisionPct: precision, recallPct: recall, localGroundingRatePct: localRate, failForwardRatePct: failFwd, avgLocalLatencyMs: avgLocalMs, rows };
  writeFileSync(join(fileURLToPath(new URL('.', import.meta.url)), 'report.json'), JSON.stringify(report, null, 2));

  console.log('\n═══ SOLOMON × KB INTEGRATION BENCHMARK ═══');
  for (const r of rows) console.log(`  ${r.ok ? '✓' : '✗'} want ${r.expect.padEnd(5)} got ${r.got.padEnd(5)} ${String(r.ms).padStart(5)}ms  ${r.q.slice(0, 52)}`);
  console.log('  ─────────────────────────────────────────');
  console.log(`  accuracy ${accuracy}%  |  precision ${precision}%  |  recall ${recall}%`);
  console.log(`  local-grounding rate ${localRate}%  |  fail-forward rate ${failFwd}%  |  avg local latency ${avgLocalMs}ms`);
  console.log('  report → tests/kb-integration-benchmark/report.json\n');
})().catch((e) => { console.error('BENCHMARK ERROR:', e?.message ?? e); process.exit(1); });
