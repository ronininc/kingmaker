// SELF-ASSESSMENT HONESTY — operator rule 2026-09-28: the self-assessment / self-repair is for when the
// operator ASKS ("what's broken", "capability list"), and it must be TRUE.
//   (a) voice is judged by the real record — voice-turns.jsonl completed turns + the armed state — so a
//       stale snapshot can never claim STARTING / NOT_TESTED / "no live voice turn recorded";
//   (b) facts that are not failures are INFO (never counted toward posture or the approval queue):
//       capability-scout verdicts, public-SaaS / PCI / signed-release blockers, optional add-ons (Tavily,
//       NIM, embeddings), the operator's security flags, separately-installed runtimes that are present;
//   (c) "N concrete fixes ready for your approval" holds REAL actionable failures only;
//   (d) the launch contract's not-working list holds real FAILED features only.
// Hermetic: isolated runtime root, injected Ollama/NIM/ledger stubs, no network.
// Run: node --experimental-sqlite server/node_modules/tsx/dist/cli.mjs tests/self-assessment-honesty/run.ts
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';
const RT = mkdtempSync(join(tmpdir(), 'self-assessment-honesty-'));
process.env.SOLOMON_RUNTIME_ROOT = RT;
process.env.SOLOMON_DATA_DIR = join(RT, 'data');
process.env.SOLOMON_ENV_PATH = join(RT, '.env');
process.env.SOLOMON_SECURE_ROOT = join(RT, 'secure');
process.env.SOLOMON_OLLAMA_ENDPOINT = 'http://127.0.0.1:9';

let pass = 0;
const ok = (name: string, cond: unknown, detail = '') => { assert.ok(cond, `${name} ${detail}`); pass += 1; console.log(`  PASS ${name}`); };

const ollamaUp = async () => ({ ok: true, endpoint: 'http://127.0.0.1:9', providerLane: 'LOCAL_PROVIDER_READY', modelCount: 2, models: ['qwen3:4b', 'granite-code:3b'], selectedModel: 'qwen3:4b' }) as never;
const ENV = { ...process.env, SOLOMON_SEARXNG_PORT: '8890', SOLOMON_TAVILY_API_KEY: '', NVIDIA_API_KEY: '', SOLOMON_NVIDIA_API_KEY: '', SOLOMON_STATIC_EMBEDDING_DIR: '/nonexistent/embeddings' };

// The operator's real ledger shape (voice-turns.jsonl lines, as the desktop recorder writes them).
const line = (outcome: string, i: number) => JSON.stringify({ turn: i, startedAtMs: 1790600000000 + i * 60_000, startedAt: new Date(1790600000000 + i * 60_000).toISOString(), outcome, reachedState: 'SPEAKING', reason: null });
const LEDGER = [...Array.from({ length: 27 }, (_, i) => line('completed', i)), ...Array.from({ length: 6 }, (_, i) => line('failed', 100 + i)), ...Array.from({ length: 40 }, (_, i) => line('aborted', 200 + i))].join('\n') + '\n{"turn":999,"outc';

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  const sa = await import('../../server/src/runtime/self-assessment-engine.js');
  const { runSelfRepair } = await import('../../server/src/runtime/self-repair-engine.js');
  const ledgerMod = await import('../../server/src/runtime/voice-turn-ledger.js');
  const cache = await import('../../server/src/runtime/desktop-health-cache.js');
  const LC = await import('../../desktop/launch-contract.mjs');

  // ── (a) VOICE TRUTH ──────────────────────────────────────────────────────────────────────────────
  console.log('(a) voice is judged by the real record');
  const tally = ledgerMod.tallyVoiceTurns(LEDGER, 'mem');
  ok('ledger tally: decisive window (aborted wakes never push completions out), torn last line tolerated', tally.completed === 27 && tally.failed === 6 && tally.aborted === 40 && tally.total === 33, JSON.stringify(tally));
  const ledgerPath = join(RT, 'voice-turns.jsonl');
  writeFileSync(ledgerPath, LEDGER);
  ok('ledger is read ONLY from SOLOMON_VOICE_TURNS_PATH (unset = not supplied, never "zero turns")', ledgerMod.readVoiceTurnTally({}) === null && ledgerMod.readVoiceTurnTally({ SOLOMON_VOICE_TURNS_PATH: ledgerPath })?.completed === 27);

  const staleSnapshot = { voice: { runtimePipeline: 'STARTING', physicalConversation: 'NOT_TESTED', liveCompleted: 0, liveFailed: 0, flags: ['electron-main-snapshot'] } };
  const stale = await sa.buildSelfAssessment({ tenantId: 'h', env: { ...ENV, SOLOMON_VOICE_TURNS_PATH: ledgerPath }, desktop: staleSnapshot as never, deps: { ollamaStatus: ollamaUp, nimConfigured: () => false }, useDesktopCache: false });
  const voiceRows = stale.weaknesses.filter((w) => w.layer === 'voice');
  ok('a STALE snapshot (STARTING / NOT_TESTED / 0 turns) + 27 completed turns in the ledger → no immaturity claim',
    !voiceRows.some((w) => ['STARTING', 'NOT_TESTED'].includes(w.status) || /no live voice turn/i.test(w.weakness)), JSON.stringify(voiceRows));
  ok('…and no voice WARN at all (6 failed < 27 completed is a fact, INFO)', voiceRows.every((w) => w.severity === 'INFO'), JSON.stringify(voiceRows.map((w) => [w.id, w.severity])));
  ok('descriptive snapshot flags are provenance, not weaknesses', !voiceRows.some((w) => w.id === 'voice:flag:electron-main-snapshot'));

  const armed = await sa.buildSelfAssessment({ tenantId: 'h', env: ENV, desktop: { voice: { runtimePipeline: 'READY', armed: true, physicalConversation: 'PROVEN', liveCompleted: 12, liveFailed: 0, flags: [] } } as never, deps: { ollamaStatus: ollamaUp, nimConfigured: () => false, voiceTurns: () => null }, useDesktopCache: false });
  ok('armed + proven voice (the fixed desktop producer) → nothing below INFO in the voice layer', armed.weaknesses.filter((w) => w.layer === 'voice').every((w) => w.severity === 'INFO') && !armed.weaknesses.some((w) => w.id === 'voice:runtime-pipeline'));

  const failing = await sa.buildSelfAssessment({ tenantId: 'h', env: ENV, desktop: staleSnapshot as never, deps: { ollamaStatus: ollamaUp, nimConfigured: () => false, voiceTurns: () => ({ ...tally, completed: 2, failed: 9 }) }, useDesktopCache: false });
  ok('voice failing more than succeeding IS a real problem (WARN)', failing.weaknesses.some((w) => w.id === 'voice:live-failures' && w.severity === 'WARN'));
  const degraded = await sa.buildSelfAssessment({ tenantId: 'h', env: ENV, desktop: { voice: { ...staleSnapshot.voice, runtimePipeline: 'DEGRADED' } } as never, deps: { ollamaStatus: ollamaUp, nimConfigured: () => false, voiceTurns: () => tally }, useDesktopCache: false });
  ok('a DEGRADED pipeline stays a real WARN even with good history', degraded.weaknesses.some((w) => w.id === 'voice:runtime-pipeline' && w.severity === 'WARN'));
  const fresh = await sa.buildSelfAssessment({ tenantId: 'h', env: ENV, desktop: staleSnapshot as never, deps: { ollamaStatus: ollamaUp, nimConfigured: () => false, voiceTurns: () => null }, useDesktopCache: false });
  ok('a genuinely never-used voice says so — as INFO, not a failure', fresh.weaknesses.some((w) => w.id === 'voice:no-live-turn' && w.severity === 'INFO'));

  cache.__resetDesktopHealthCache();
  cache.cacheDesktopLayers('cache-tenant', { voice: { runtimePipeline: 'READY', armed: true, physicalConversation: 'PROVEN', liveCompleted: 5, liveFailed: 0, flags: [] }, permissions: { microphone: 'granted', accessibility: 'granted', screen: 'granted' } } as never);
  const viaVoiceTurn = await sa.buildSelfAssessment({ tenantId: 'cache-tenant', env: ENV, deps: { ollamaStatus: ollamaUp, nimConfigured: () => false, voiceTurns: () => null } });
  ok('a voice "what\'s broken" turn (no posted snapshot) reads the fresh cached desktop truth — voice + permissions REPORTED',
    !viaVoiceTurn.layersUnknown.includes('voice') && !viaVoiceTurn.layersUnknown.includes('permissions'), viaVoiceTurn.layersUnknown.join(','));
  cache.__resetDesktopHealthCache();

  // ── (b) NOT FAILURES ─────────────────────────────────────────────────────────────────────────────
  console.log('(b) facts that are not failures are INFO');
  const nonActionable = [
    ...['REJECTED', 'SECURITY_REVIEW_REQUIRED', 'WORKER_REQUIRED', 'UNAVAILABLE'].map((s, i) => ({ layer: 'capabilities', id: `capabilities:scout:tool${i}`, status: s })),
    ...['PUBLIC_SAAS_READY_FALSE', 'PCI_EXTERNAL_VALIDATION_UNPROVEN', 'SIGNED_RELEASE_READY_FALSE', 'PAYMENT_DATA_BOUNDARY_UNPROVEN', 'LOCAL_CUSTOMER_RELEASE_PROOFS_INCOMPLETE'].map((s) => ({ layer: 'runtime-health', id: `runtime-health:release-blocker:${s}`, status: s })),
    { layer: 'grounding', id: 'grounding:thin-news-lane', status: 'no-tavily-key' },
    { layer: 'inference', id: 'inference:no-cloud-escalation', status: 'nim-unconfigured' },
    { layer: 'grounding', id: 'grounding:semantic-rerank-inert', status: 'no-embeddings' },
    { layer: 'runtime-health', id: 'runtime-health:safe-mode', status: 'SAFE_MODE' },
    ...['SAFE_MODE_LOCAL_ONLY', 'SOVEREIGN_LOCAL_OWNER', 'ACCOUNT_AUTH_ENFORCED'].map((s) => ({ layer: 'runtime-health', id: `runtime-health:flag:${s}`, status: s })),
  ] as const;
  for (const w of nonActionable) ok(`not a failure: ${w.id}`, sa.isNonActionableWeakness(w as never));
  for (const w of [{ layer: 'grounding', id: 'grounding:searxng-unconfigured', status: 'NOT_CONFIGURED' }, { layer: 'inference', id: 'inference:local-provider-unavailable', status: 'LOCAL_PROVIDER_UNAVAILABLE' }, { layer: 'permissions', id: 'permissions:microphone', status: 'denied' }, { layer: 'runtime-health', id: 'runtime-health:flag:CONNECTOR_PROBE_FAILED', status: 'CONNECTOR_PROBE_FAILED' }]) {
    ok(`still a real failure: ${w.id}`, !sa.isNonActionableWeakness(w as never));
  }
  const live = await sa.buildSelfAssessment({ tenantId: 'h', env: ENV, deps: { ollamaStatus: ollamaUp, nimConfigured: () => false, voiceTurns: () => null }, useDesktopCache: false,
    desktop: { foundation: [
      { id: 'reasoning.ollama', label: 'Ollama local reasoner', proof: 'EXTERNAL_RUNTIME_HEALTH_REQUIRED', wired: true, packaged: false, present: true },
      { id: 'release.xcode', label: 'Full Xcode release toolchain', proof: 'EXTERNAL_RUNTIME_HEALTH_REQUIRED', wired: true, packaged: false, present: true },
      { id: 'fabrication.cad', label: 'OpenSCAD / FreeCAD / Blender toolchain', proof: 'EXTERNAL_RUNTIME_HEALTH_REQUIRED', wired: true, packaged: false, present: false },
    ] } as never });
  const cadPresent = live.weaknesses.find((w) => w.id === 'capabilities:foundation:fabrication.cad');
  ok('present external runtimes (Ollama running, Xcode installed) are not reported', !live.weaknesses.some((w) => w.id === 'capabilities:foundation:reasoning.ollama' || w.id === 'capabilities:foundation:release.xcode'));
  ok('an external runtime is at most an INFO fact', !cadPresent || cadPresent.severity === 'INFO');
  ok('NIM missing is INFO in a real build', live.weaknesses.find((w) => w.id === 'inference:no-cloud-escalation')?.severity === 'INFO');
  const offenders = live.weaknesses.filter((w) => w.severity !== 'INFO' && sa.isNonActionableWeakness(w));
  ok('no non-actionable row is ever WARN/CRITICAL in a real build', offenders.length === 0, JSON.stringify(offenders.map((w) => w.id)));
  const onlyFacts = live.weaknesses.filter((w) => w.layer !== 'voice' && w.layer !== 'permissions').every((w) => w.severity === 'INFO');
  ok('with only facts present, posture is not dragged to BLOCKED by them', live.posture !== 'BLOCKED' && (!onlyFacts || live.weaknesses.every((w) => w.severity === 'INFO')));

  // ── (c) APPROVAL QUEUE = REAL FAILURES ONLY ─────────────────────────────────────────────────────
  console.log('(c) "fixes ready for your approval" = real, actionable failures only');
  const legacySeverity = (id: string, status: string, layer = 'capabilities', severity: 'WARN' | 'CRITICAL' | 'INFO' = 'WARN') => ({ layer, id, label: id, status, weakness: id, evidence: 'test', severity });
  const fakeAssessment = {
    generatedAt: new Date().toISOString(), posture: 'DEGRADED' as const, layersReported: [], layersUnknown: [], summaryText: '', deterministicSpoken: '',
    weaknesses: [
      // what an OLDER assessment emitted as WARN — the repair engine must still refuse to file them as fixes
      legacySeverity('capabilities:scout:blender', 'REJECTED'),
      legacySeverity('capabilities:scout:pipecat', 'SECURITY_REVIEW_REQUIRED'),
      legacySeverity('inference:no-cloud-escalation', 'nim-unconfigured', 'inference'),
      legacySeverity('runtime-health:safe-mode', 'SAFE_MODE', 'runtime-health'),
      legacySeverity('runtime-health:release-blocker:PCI_EXTERNAL_VALIDATION_UNPROVEN', 'PCI_EXTERNAL_VALIDATION_UNPROVEN', 'runtime-health'),
      legacySeverity('capabilities:foundation-manifest-unreported', 'unreported', 'capabilities', 'INFO'),
      // real failures
      legacySeverity('grounding:searxng-unconfigured', 'NOT_CONFIGURED', 'grounding'),
      legacySeverity('inference:local-provider-unavailable', 'LOCAL_PROVIDER_UNAVAILABLE', 'inference', 'CRITICAL'),
    ],
  };
  const repair = await runSelfRepair({}, { build: async () => fakeAssessment as never });
  const proposed = repair.proposals.map((p) => p.weaknessId).sort();
  ok('proposals = exactly the two real failures', JSON.stringify(proposed) === JSON.stringify(['grounding:searxng-unconfigured', 'inference:local-provider-unavailable']), JSON.stringify(proposed));
  ok('the foundation manifest (desktop-owned) routes to the desktop, never a server fix to approve', repair.crossProcess.some((r) => r.weaknessId === 'capabilities:foundation-manifest-unreported'));
  ok('the spoken summary counts 2 fixes, not 7', /2 concrete fixes ready for your approval/.test(repair.spoken), repair.spoken);

  // ── (d) LAUNCH CONTRACT: real FAILED only ────────────────────────────────────────────────────────
  console.log('(d) the launch not-working list = real FAILED features only');
  const list = LC.buildBrokenList({
    briefing: { blockingWarnings: [], hardBlockingWarnings: [] },
    selfAssessment: fakeAssessment,
    stages: { stt_ready: { state: 'done' }, tts_ready: { state: 'done' }, wake_armed: { state: 'done' } },
    healthKnown: true,
  });
  const ids = list.items.map((i: { id: string }) => i.id).sort();
  ok('not-working list = web search + the local provider (nothing else)', JSON.stringify(ids) === JSON.stringify(['inference:local-provider-unavailable', 'web-search']), JSON.stringify(ids));
  for (const w of fakeAssessment.weaknesses.slice(0, 5)) ok(`launch list skips ${w.id}`, LC.isNotAFailure(w));

  console.log(`\nSELF-ASSESSMENT-HONESTY: ${pass} checks passed.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
