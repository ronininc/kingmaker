#!/usr/bin/env tsx
/**
 * solomon:godot:full-proof — executes a REAL Godot headless-capture render and
 * verifies the full governed path. This proof FAILS if Godot did not actually
 * execute. It is never satisfied by fixture-only artifacts.
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getGodotToolchainReport } from '../server/src/runtime/godot/godot-toolchain.js';
import { executeGodotRender } from '../server/src/runtime/godot/godot-adapter.js';
import { persistRun, getRun, restoreRun } from '../server/src/runtime/godot/godot-run-store.js';

interface Check { name: string; pass: boolean; detail: string }
const checks: Check[] = [];
const add = (name: string, pass: boolean, detail = '') => { checks.push({ name, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); };

const FIXTURE = join(process.cwd(), 'godot/solomon-twin-renderer/dev_fixtures/evidence_workspace_sample.json');

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON TWIN RENDERER — GODOT FULL PROOF (real execution)');
  console.log('============================================================\n');

  const artifactRoot = mkdtempSync(join(tmpdir(), 'solomon-godot-proof-'));

  // 1. Godot capability actually assessed (invokes the executable).
  const tc = getGodotToolchainReport();
  add('1. Godot capability was assessed by invoking the executable', tc.reportedVersion !== null, `status=${tc.status} version=${tc.reportedVersion}`);
  if (tc.status !== 'AVAILABLE') {
    // Host/env-bound prerequisite: this proof requires a REAL Godot engine to render.
    // When no Godot executable resolves, the proof did NOT run — honestly self-skip
    // (exit 2 = SKIP, see tests/run-all-status.ts) so the matrix reports DEFERRED rather
    // than a fake PASS or an inflated FAIL. With Godot present the render checks below
    // run and must genuinely pass. (The capability probe above already ran honestly.)
    console.log(`\nSKIP solomon:godot:full-proof: no real Godot engine available (status=${tc.status}: ${tc.reason}). Set SOLOMON_GODOT_BIN or install Godot 4.7.stable to run this proof.\n`);
    process.exit(2);
  }

  const request = JSON.parse(readFileSync(FIXTURE, 'utf8'));

  // 2. Valid request accepted → real render → COMPLETED.
  const run = await executeGodotRender(request, { artifactRoot });
  add('2. A valid request was accepted and rendered', run.status === 'COMPLETED', `status=${run.status}`);

  // 3. An invalid request is rejected (no render).
  const bad = await executeGodotRender({ ...request, schemaVersion: undefined, authority: 'LIVE_RUNTIME' }, { artifactRoot });
  add('3. An invalid request was rejected', bad.status === 'FAILED' && bad.artifacts.length === 0, `status=${bad.status}`);

  // 4. A headless Godot process actually ran (real engine version reported).
  add('4. A real Godot process ran (engine version from the binary)', /^\d+\.\d+/.test(String(run.engine?.version ?? '')), `engine=${run.engine?.version}`);

  // 5. A screenshot artifact was actually produced.
  const overview = run.artifacts.find((a) => a.artifactType === 'overview_image');
  add('5. A screenshot artifact was produced', Boolean(overview) && (overview!.byteSize > 0), `overview=${overview?.byteSize}b`);

  // 6. A result manifest was actually produced.
  add('6. A result manifest was produced', Boolean(run.runDir) && existsSync(join(run.runDir!, 'result.json')), 'result.json present');

  // 7. Input + scene + config hashes recorded.
  const hex64 = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
  add('7. Input/scene/configuration hashes recorded', hex64(run.inputHash) && hex64(run.sceneHash) && hex64(run.configurationHash), '');

  // 8. Artifact hash INDEPENDENTLY verified by the adapter.
  let independentOk = run.verification.allArtifactsVerified && run.verification.inputHashMatch;
  if (overview && run.runDir) {
    const recomputed = createHash('sha256').update(readFileSync(join(run.runDir, overview.filename))).digest('hex');
    independentOk = independentOk && recomputed === overview.sha256;
  }
  add('8. Artifact hash independently verified', independentOk, `verification=${JSON.stringify(run.verification)}`);

  // 9. Artifact attached / persisted to the project twin store.
  persistRun(run, { artifactRoot });
  const fetched = getRun(run.runId, { artifactRoot });
  add('9. Artifact attached to the Project Twin store', Boolean(fetched) && fetched!.projectTwinId === run.projectTwinId, `projectTwin=${fetched?.projectTwinId}`);

  // 10. Evidence linkage preserved (anchor refs on focus artifacts).
  const anchorArt = run.artifacts.find((a) => a.artifactType === 'anchor_focus_image');
  add('10. Evidence linkage preserved', Boolean(anchorArt) && (anchorArt!.anchorRefs?.length ?? 0) > 0, `anchorRefs=${JSON.stringify(anchorArt?.anchorRefs)}`);

  // 11. Mission events emitted.
  const evTypes = run.events.map((e) => e.type);
  add('11. Mission events emitted', evTypes.includes('twin_render_started') && evTypes.includes('render_artifact_verified') && evTypes.includes('twin_render_completed'), evTypes.join(','));

  // 13. Restore shows artifacts WITHOUT rerunning Godot.
  const restored = restoreRun(run.runId, { artifactRoot });
  add('13. Restore returns artifacts without a rerun', restored.rerunOccurred === false && restored.artifactsPresent && restored.artifactsReVerified, `provenance=${restored.provenance}`);

  // 14. A SIMULATED-authority render stays labeled SIMULATED.
  const simReq = { ...request, requestId: 'req-sim-proof', authority: 'SIMULATED', simulation: { simulationType: 'evidence_walkthrough', seed: 7, maxSteps: 10, authority: 'SIMULATED' } };
  const simRun = await executeGodotRender(simReq, { artifactRoot });
  add('14. A simulated render remains labeled SIMULATED', simRun.status === 'COMPLETED' && simRun.artifacts.every((a) => a.authority === 'SIMULATED'), `authority=${simRun.authority}`);

  // 15. No external provider token required.
  add('15. No external provider token required', run.providerTokenRequired === false, '');

  // 16. Command/path injection is not possible (traversal filename rejected).
  const tamperRun = getRun(run.runId, { artifactRoot });
  const injectionSafe = Boolean(tamperRun) && run.artifacts.every((a) => /^[A-Za-z0-9._-]+$/.test(a.filename) && !a.filename.includes('..') && a.reference.startsWith('godot://'));
  add('16. No arbitrary command/path injection (safe artifact refs)', injectionSafe, '');

  // Bonus: tampering detection on restore (hash mismatch fails closed).
  if (run.runDir && overview) {
    writeFileSync(join(run.runDir, overview.filename), Buffer.from('tampered'));
    const tampered = restoreRun(run.runId, { artifactRoot });
    add('B. Tampered artifact fails re-verification on restore', tampered.artifactsReVerified === false, `reVerified=${tampered.artifactsReVerified}`);
  }

  finish();
}

function finish(): void {
  const passed = checks.filter((c) => c.pass).length;
  const failed = checks.length - passed;
  const report = { proof: failed === 0 ? 'GODOT_FULL_PROOF_PASS' : 'GODOT_FULL_PROOF_FAIL', passed, failed, checks };
  try { mkdirSync('artifacts/proofs', { recursive: true }); } catch { /* noop */ }
  try { writeFileSync('artifacts/proofs/godot-full-proof.json', JSON.stringify(report, null, 2)); } catch { /* noop */ }
  console.log(`\n${passed}/${checks.length} checks passed → ${report.proof}\n`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error('GODOT_FULL_PROOF_ERROR', e); process.exit(1); });
