// SOLOMON — 8GB MULTI-ENGINE TANDEM SOAK (MEASURE RESIDENCY + LATENCY, HOST-BOUND DISCLOSED).
//
// ── WHAT THIS MEASURES ───────────────────────────────────────────────────────
// The Model & Routing spine must sustain the FULL ENGINE TANDEM (one governed request
// fanned out to every relevant engine in concert) under an 8GB machine ceiling. This
// harness drives runEngineTandem() repeatedly and records REAL numbers:
//   • per-iteration wall latency of the whole concert fan-out (p50/p95/max/mean),
//   • process resident set size (RSS) sampled each iteration (peak/mean),
//   • engine fan-out width and that NOTHING auto-executes without activation.
//
// It asserts the measured peak RSS stays under the 8GB ceiling (8192 MB) and reports
// the real distribution — never a fabricated headroom claim.
//
// ── HONEST HOST-BOUND DISCLOSURE ─────────────────────────────────────────────
// In this Linux cloud env the concert's ORCHESTRATION path (route selection, the
// governed planRoute seam per engine, the content-fold, the board render) runs for
// real and its latency + backend RSS are genuinely measured. The packaged local MODEL
// residents (whisper.cpp STT, Kokoro TTS, Ollama/Goose) are NOT present here, so the
// full multi-model 8GB tandem residency is HOST-BOUND: it must be re-measured on the
// operator's 8GB Apple-silicon host with the models staged. That portion is disclosed,
// not claimed. The research/decision lanes are pinned via the route-dispatch test seams
// so the soak is deterministic and offline (no network/model).
//
// ── GOVERNANCE PRESERVED ─────────────────────────────────────────────────────
// Two governed facts are asserted, matching the concert's real gate model:
//   (a) Under the full-fan-out ACTIVATION request, only SAFE local producers may execute
//       (media/render/codegen/fabrication artifacts). A money/external/mutation route
//       (crm / connector / guarded-mutation) executing would be a violation — the agent
//       never moves money or writes externally on its own, even at max fan-out.
//   (b) Under a NON-activation descriptive request, NOTHING executes (executedCount === 0)
//       — the per-hop confirmation gate is preserved verbatim.

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const argOf = (name: string, dflt: number): number => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  const v = hit ? Number(hit.split('=')[1]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : dflt;
};
const ITERATIONS = Math.floor(argOf('iterations', 150));
const RSS_CEILING_MB = Math.floor(argOf('ceiling-mb', 8192)); // the 8GB machine budget

const dataRoot = mkdtempSync(path.join(tmpdir(), 'solomon-tandem-soak-'));
process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = path.join(dataRoot, 'data');

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function main(): Promise<void> {
  const [storage, evidenceRuntime, digitalTwin, workspaceStream, tenants, dispatch, tandem] = await Promise.all([
    import('../server/src/storage/db.js'),
    import('../server/src/storage/evidence-runtime.js'),
    import('../server/src/digital_twin/digital-twin-runtime.js'),
    import('../server/src/live_workspace/workspace-stream.js'),
    import('../server/src/storage/tenants.js'),
    import('../server/src/runtime/route-dispatch.js'),
    import('../server/src/runtime/engine-tandem-runtime.js'),
  ]);

  storage.initDb();
  evidenceRuntime.initCommandRuntimeStorage();
  digitalTwin.initDigitalTwinStorage();
  workspaceStream.initWorkspaceStreamStorage();
  const tenantId = 'primary';
  tenants.createTenant(tenantId, 'Tandem 8GB soak tenant');

  // Deterministic, offline grounding lanes — a fixed honest answer, no network/model.
  dispatch.__setResearchEngineForTest((async () => ({ executiveSummary: 'Deterministic soak research grounding.' })) as never);
  dispatch.__setDecisionEngineForTest((async () => ({ executiveSummary: 'Deterministic soak decision grounding.' })) as never);

  const { runEngineTandem } = tandem;
  const CONCERT = 'Build a branded launch landing page with a matching hero poster and a 3D showroom render for my coffee shop, and research current specialty coffee branding trends';

  // Routes that move money / write externally / mutate records — must NEVER execute on
  // their own, even under an activation command with maximal fan-out.
  const UNSAFE_EXECUTABLE_ROUTES = new Set(['crm', 'connector', 'guarded-mutation']);
  const latencies: number[] = [];
  const rssMb: number[] = [];
  let maxEngineCount = 0;
  let minEngineCount = Number.MAX_SAFE_INTEGER;
  let totalExecuted = 0;
  let unsafeExecuted = 0;
  const executedRoutes = new Set<string>();
  let iterationsRun = 0;

  for (let i = 0; i < ITERATIONS; i += 1) {
    const ctx = { tenantId, userId: 'operator', conversationId: `soak-${i}`, transcript: CONCERT };
    const t0 = process.hrtime.bigint();
    const result = await runEngineTandem(ctx);
    const t1 = process.hrtime.bigint();
    latencies.push(Number(t1 - t0) / 1e6);
    rssMb.push(process.memoryUsage().rss / (1024 * 1024));
    maxEngineCount = Math.max(maxEngineCount, result.engineCount);
    minEngineCount = Math.min(minEngineCount, result.engineCount);
    totalExecuted += result.executedCount;
    for (const e of result.engines) {
      if (e.status === 'EXECUTED' && e.executed) {
        executedRoutes.add(e.route);
        if (UNSAFE_EXECUTABLE_ROUTES.has(e.route)) unsafeExecuted += 1;
      }
    }
    iterationsRun += 1;
  }

  // Governance control pass: a NON-activation descriptive request must execute NOTHING.
  const DESCRIPTIVE = 'I am thinking about a branded launch landing page and a hero poster for my coffee shop someday.';
  const controlResult = await runEngineTandem({ tenantId, userId: 'operator', conversationId: 'soak-control', transcript: DESCRIPTIVE });
  const controlActivated = controlResult.activatedByCommand;
  const controlExecuted = controlResult.executedCount;

  const sortedLat = [...latencies].sort((a, b) => a - b);
  const peakRss = Math.max(...rssMb);
  const meanRss = rssMb.reduce((a, b) => a + b, 0) / rssMb.length;
  const meanLat = latencies.reduce((a, b) => a + b, 0) / latencies.length;
  const underCeiling = peakRss < RSS_CEILING_MB;
  const noUnsafeExecution = unsafeExecuted === 0;
  const controlGateHeld = controlActivated === false && controlExecuted === 0;
  const governanceHeld = noUnsafeExecution && controlGateHeld;

  const report = {
    status: underCeiling && governanceHeld ? 'MEASURED' : 'FAIL',
    iterations: iterationsRun,
    ceilingMb: RSS_CEILING_MB,
    residency: {
      peakRssMb: Number(peakRss.toFixed(1)),
      meanRssMb: Number(meanRss.toFixed(1)),
      underCeiling,
      headroomMb: Number((RSS_CEILING_MB - peakRss).toFixed(1)),
    },
    latencyMs: {
      p50: Number(percentile(sortedLat, 50).toFixed(3)),
      p95: Number(percentile(sortedLat, 95).toFixed(3)),
      max: Number(Math.max(...latencies).toFixed(3)),
      mean: Number(meanLat.toFixed(3)),
    },
    fanOut: { minEngineCount, maxEngineCount },
    governance: {
      description: 'Under activation, only safe local producers may execute; money/external/mutation routes never do. A non-activation request executes nothing.',
      totalExecutedUnderActivation: totalExecuted,
      executedRoutes: [...executedRoutes],
      unsafeExecuted,
      noUnsafeExecution,
      control: { activationCommand: controlActivated, executed: controlExecuted, gateHeld: controlGateHeld },
    },
    hostBoundDisclosure:
      'Orchestration latency + backend RSS are MEASURED here. The packaged local model residents (whisper.cpp STT, Kokoro TTS, '
      + 'Ollama/Goose) are NOT present in this Linux cloud env, so the FULL multi-model 8GB tandem residency is HOST-BOUND and must '
      + 'be re-measured on the operator\'s 8GB Apple-silicon host with models staged. Numbers above are real for what runs here.',
    generatedAt: new Date().toISOString(),
  };

  const reportPath = path.join(process.cwd(), '.test-runtime', 'proofs', 'tandem-8gb-soak.json');
  mkdirSync(path.dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  rmSync(dataRoot, { recursive: true, force: true });

  console.log(`TANDEM 8GB SOAK — iterations=${iterationsRun}, ceiling=${RSS_CEILING_MB}MB`);
  console.log(`  fan-out      : ${minEngineCount}..${maxEngineCount} engines/concert`);
  console.log(`  latency ms   : p50=${report.latencyMs.p50} p95=${report.latencyMs.p95} max=${report.latencyMs.max} mean=${report.latencyMs.mean}`);
  console.log(`  RSS (backend): peak=${report.residency.peakRssMb}MB mean=${report.residency.meanRssMb}MB headroom=${report.residency.headroomMb}MB under ${RSS_CEILING_MB}MB → ${underCeiling ? 'YES' : 'NO'}`);
  console.log(`  governance   : executed routes=[${[...executedRoutes].join(',')}] unsafeExecuted=${unsafeExecuted} · control(non-activation) executed=${controlExecuted} → ${governanceHeld ? 'HELD' : 'VIOLATED'}`);
  console.log('  host-bound   : full multi-model residency must be re-measured on the 8GB Apple-silicon host (disclosed).');
  console.log(`→ ${reportPath}`);

  if (!underCeiling) { console.error(`FAIL: measured peak RSS ${peakRss.toFixed(1)}MB exceeded the ${RSS_CEILING_MB}MB ceiling.`); process.exit(1); }
  if (!noUnsafeExecution) { console.error(`FAIL: a money/external/mutation route executed on its own (${unsafeExecuted} time(s)).`); process.exit(1); }
  if (!controlGateHeld) { console.error(`FAIL: non-activation control request executed ${controlExecuted} engine(s) or was mis-classified as an activation command.`); process.exit(1); }
  if (maxEngineCount < 2) { console.error('FAIL: the concert did not fan out to multiple engines — tandem not exercised.'); process.exit(1); }
  console.log('TANDEM_8GB_SOAK OK (measured; full multi-model residency host-bound + disclosed).');
}

main().catch((err) => { console.error('TANDEM_8GB_SOAK ERROR:', err); process.exit(1); });
