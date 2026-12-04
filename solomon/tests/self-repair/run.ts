#!/usr/bin/env tsx
/**
 * SELF-REPAIR ENGINE SUITE
 * Proves the self-repair lane turns the read-only self-assessment into ACTION, honestly:
 *   (a) a transient (unreported) weakness that clears on a fresh read is AUTO_REVERIFIED (before->after)
 *   (b) an unreported weakness that persists on re-read is NOT claimed fixed — it becomes a PROPOSED fix
 *   (c) a WARN weakness with a known fix becomes a concrete PROPOSED step (never auto-applied)
 *   (d) voice/permissions weaknesses are CROSS_PROCESS (server cannot fix Electron-main truth)
 *   (e) INFO weaknesses are INFORMATIONAL, not defects to fix
 *   (f) the spoken report is never-silent and never dead-ends at "no solution"
 *   (g) a clean assessment yields nothing to repair
 *
 * Hermetic: injects a fake buildSelfAssessment via the deps.build seam — no network/Ollama/DB.
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/self-repair/run.ts
 */
import { runSelfRepair } from '../../server/src/runtime/self-repair-engine.js';
import type { SolomonSelfAssessment, Weakness } from '../../server/src/runtime/self-assessment-engine.js';

let passed = 0;
let failed = 0;
function check(test: string, condition: boolean, detail: string): void {
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
  if (condition) passed += 1; else failed += 1;
}

function assessmentOf(weaknesses: Weakness[], posture: SolomonSelfAssessment['posture']): SolomonSelfAssessment {
  return {
    generatedAt: '2026-08-15T00:00:00.000Z',
    posture,
    weaknesses,
    layersReported: [...new Set(weaknesses.map((w) => w.layer))],
    layersUnknown: [],
    summaryText: 'fake',
    deterministicSpoken: 'fake floor',
  };
}

const W = {
  transient: { layer: 'runtime-health', id: 'runtime-health:unreported', label: 'runtime-health layer unreported', status: 'unreported', weakness: 'could not read on first pass', evidence: 'resolveRuntimeSystemState() timed out', severity: 'INFO' } as Weakness,
  persistentUnreported: { layer: 'inference', id: 'inference:unreported', label: 'inference layer unreported', status: 'unreported', weakness: 'could not read', evidence: 'getOllamaLocalProviderStatus() threw', severity: 'INFO' } as Weakness,
  groundingWarn: { layer: 'grounding', id: 'grounding:searxng-unconfigured', label: 'local SearXNG search service', status: 'NOT_CONFIGURED', weakness: 'SearXNG is not configured', evidence: 'resolveLocalSearchService()', severity: 'WARN' } as Weakness,
  voice: { layer: 'voice', id: 'voice:runtime-pipeline', label: 'voice runtime pipeline', status: 'UNPROVEN', weakness: 'voice pipeline not proven', evidence: 'desktop.voice.runtimePipeline', severity: 'WARN' } as Weakness,
  info: { layer: 'capabilities', id: 'capabilities:scout:some-tool', label: 'capability scout · some-tool', status: 'CANDIDATE', weakness: 'a scouted acquisition target', evidence: 'getCapabilityScoutState()', severity: 'INFO' } as Weakness,
  // Desktop-owned layers report :unreported on the SERVER-ONLY path (no desktop snapshot supplied).
  voiceUnreported: { layer: 'voice', id: 'voice:unreported', label: 'voice layer unreported', status: 'unreported', weakness: 'no desktop snapshot supplied', evidence: 'server-only path: desktop.voice absent', severity: 'WARN' } as Weakness,
  permissionsUnreported: { layer: 'permissions', id: 'permissions:unreported', label: 'permissions layer unreported', status: 'unreported', weakness: 'no desktop snapshot supplied', evidence: 'server-only path: desktop.permissions absent', severity: 'WARN' } as Weakness,
};

async function main(): Promise<void> {
  // ── Mixed case: first read has the transient; second read (re-verify) drops it. ────────────────
  const all = [W.transient, W.persistentUnreported, W.groundingWarn, W.voice, W.info];
  const afterReverify = [W.persistentUnreported, W.groundingWarn, W.voice, W.info]; // transient cleared
  let call = 0;
  const build = async (): Promise<SolomonSelfAssessment> => {
    call += 1;
    return assessmentOf(call === 1 ? all : afterReverify, 'DEGRADED');
  };

  const rep = await runSelfRepair({}, { build });

  check('SR-01 re-verify ran (build called twice when there were unreported candidates)', call === 2, `build called ${call}x`);
  check('SR-02 transient weakness AUTO_REVERIFIED with before->after', rep.autoResolved.length === 1 && rep.autoResolved[0]?.weaknessId === 'runtime-health:unreported' && rep.autoResolved[0]?.applied === true && !!rep.autoResolved[0]?.before && !!rep.autoResolved[0]?.after, `autoResolved=${JSON.stringify(rep.autoResolved.map((r) => r.weaknessId))}`);
  const proposalIds = rep.proposals.map((p) => p.weaknessId);
  check('SR-03 persistent unreported is NOT claimed fixed — it becomes a proposal', proposalIds.includes('inference:unreported'), `proposals=${JSON.stringify(proposalIds)}`);
  check('SR-04 WARN grounding weakness proposes a concrete SearXNG step', rep.proposals.some((p) => p.weaknessId === 'grounding:searxng-unconfigured' && /SOLOMON_SEARXNG_PORT/.test(p.action) && p.requiresApproval === true), `grounding proposal action=${rep.proposals.find((p) => p.weaknessId === 'grounding:searxng-unconfigured')?.action ?? 'MISSING'}`);
  check('SR-05 voice weakness is CROSS_PROCESS (not fixed here)', rep.crossProcess.length === 1 && rep.crossProcess[0]?.weaknessId === 'voice:runtime-pipeline' && rep.crossProcess[0]?.applied === false, `crossProcess=${JSON.stringify(rep.crossProcess.map((r) => r.weaknessId))}`);
  check('SR-06 INFO weakness is INFORMATIONAL, not a proposal', rep.informational.length === 1 && rep.informational[0]?.weaknessId === 'capabilities:scout:some-tool' && !proposalIds.includes('capabilities:scout:some-tool'), `informational=${JSON.stringify(rep.informational.map((r) => r.weaknessId))}`);
  check('SR-07 nothing irreversible auto-applied — only re-verify sets applied=true', rep.proposals.every((p) => p.applied === false) && rep.crossProcess.every((p) => p.applied === false), 'all non-reverify remediations applied=false');
  check('SR-08 spoken is never-silent and never dead-ends at "no solution"', /posture/i.test(rep.spoken) && !/no solution/i.test(rep.spoken) && /cleared|re-verified|proposed|approval/i.test(rep.spoken), rep.spoken.slice(0, 120));
  check('SR-09 totals add up', rep.totalWeaknesses === 5 && (rep.autoResolved.length + rep.proposals.length + rep.crossProcess.length + rep.informational.length) === 5, `total=${rep.totalWeaknesses} sum=${rep.autoResolved.length + rep.proposals.length + rep.crossProcess.length + rep.informational.length}`);

  // ── Persistent case: an unreported weakness that stays on re-read must NOT be auto-resolved. ────
  let call2 = 0;
  const buildPersistent = async (): Promise<SolomonSelfAssessment> => { call2 += 1; return assessmentOf([W.persistentUnreported], 'DEGRADED'); };
  const rep2 = await runSelfRepair({}, { build: buildPersistent });
  check('SR-10 an unreported weakness present on BOTH reads is a proposal, not a fix', rep2.autoResolved.length === 0 && rep2.proposals.some((p) => p.weaknessId === 'inference:unreported'), `auto=${rep2.autoResolved.length} proposals=${JSON.stringify(rep2.proposals.map((p) => p.weaknessId))}`);

  // ── Desktop-owned :unreported (Codex 3827476922). A voice/permissions layer is :unreported on the
  // server-only path (no desktop snapshot). A server re-read can NEVER supply the snapshot, so it must be
  // flagged CROSS_PROCESS for the desktop — not filed as a server PROPOSAL the server cannot perform, and
  // not re-verified pointlessly. ──
  let call3 = 0;
  const buildDesktop = async (): Promise<SolomonSelfAssessment> => { call3 += 1; return assessmentOf([W.voiceUnreported, W.permissionsUnreported], 'DEGRADED'); };
  const rep4 = await runSelfRepair({}, { build: buildDesktop });
  check('SR-12 desktop :unreported layers are CROSS_PROCESS, not server proposals',
    rep4.crossProcess.map((r) => r.weaknessId).sort().join(',') === 'permissions:unreported,voice:unreported'
    && !rep4.proposals.some((p) => p.weaknessId === 'voice:unreported' || p.weaknessId === 'permissions:unreported'),
    `crossProcess=${JSON.stringify(rep4.crossProcess.map((r) => r.weaknessId))} proposals=${JSON.stringify(rep4.proposals.map((p) => p.weaknessId))}`);
  check('SR-13 desktop :unreported layers are NOT pointlessly re-verified (single build)', call3 === 1, `build called ${call3}x`);

  // ── Clean case: nothing to repair. ─────────────────────────────────────────────────────────────
  const buildClean = async (): Promise<SolomonSelfAssessment> => assessmentOf([], 'HEALTHY');
  const rep3 = await runSelfRepair({}, { build: buildClean });
  check('SR-11 a clean assessment yields nothing to repair and a healthy spoken line', rep3.totalWeaknesses === 0 && rep3.autoResolved.length === 0 && rep3.proposals.length === 0 && /healthy|nothing to repair/i.test(rep3.spoken), rep3.spoken.slice(0, 100));

  console.log(`\nself-repair ${passed}/${passed + failed}`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
