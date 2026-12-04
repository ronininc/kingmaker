#!/usr/bin/env tsx
// Proof: the OpenSCAD CAD lane is REAL, ADMITTED and HANG-SAFE.
//   - every OpenSCAD render/export runs inside ONE heavy-job admission lease (the 8GB door) and the
//     lease is released; a refused admission spawns NOTHING (a fake binary logs every render call);
//   - a render that hangs is SIGKILLed with its whole process group at the bound (a grandchild too),
//     reported TIMED_OUT/hangDetected — never a partial mesh;
//   - a hanging --version probe fails fast as PRESENT_NOT_RUNNABLE (no render attempted);
//   - with the real OpenSCAD on this host the exported STL is RE-MEASURED (manifold, the analytic
//     open-box volume, bounds) and a PNG is only claimed when a valid PNG exists (virtual display when
//     the host has none) — never a zero-byte file;
//   - the synchronous entry no longer renders unadmitted (ADMISSION_REQUIRED);
//   - a ROUTED enclosure turn with Manifold forced unavailable, then failing, degrades to the admitted
//     OpenSCAD render end to end and still produces a real mesh (OSC-14/15; OSC-12 is the static twin).
// Real-binary checks SKIP honestly when OpenSCAD is not installed; the hermetic checks always run.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-fabrication-openscad-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.NODE_ENV = 'test';
process.env.SOLOMON_CAD_ADMISSION_WAIT_MS = '20000';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const skips: string[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`); };
const skip = (test: string, why: string) => { skips.push(test); console.log(`  SKIP ${test}: ${why}`); };

/** Running (not merely an unreaped zombie — a container's PID 1 may reap orphans late). */
const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return true; }
};

async function main(): Promise<void> {
  const toolchain = await import('../../server/src/runtime/fabrication-toolchain.js');
  const { generateOpenScadEnclosure, generateOpenScadEnclosureAdmitted, verifyEnclosureMesh, fabricationToolchainInventory, __setFabricationProbeRunner } = toolchain;
  const { heavyJobAdmissionState, __setHeavyJobAdmissionDepsForTests } = await import('../../server/src/runtime/heavy-job-admission.js');
  const spec = { tenantId: 'osc-tenant', artifactId: 'osc-box', widthMm: 40, depthMm: 30, heightMm: 20, wallMm: 2 };

  // ── A fake OpenSCAD that logs every RENDER invocation and hangs with a grandchild ──
  const fakeDir = mkdtempSync(join(tmpdir(), 'solomon-fake-openscad-'));
  const log = join(fakeDir, 'invocations.log');
  const fake = join(fakeDir, 'openscad');
  writeFileSync(fake, [
    '#!/bin/sh',
    'if [ "$1" = "--version" ]; then echo "OpenSCAD version 2021.01"; exit 0; fi',
    `echo "render $$" >> "${log}"`,
    'sleep 600 &',
    `echo "grandchild $!" >> "${log}"`,
    'wait',
    '',
  ].join('\n'));
  chmodSync(fake, 0o755);
  const logLines = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []);
  process.env.SOLOMON_OPENSCAD_BIN = fake;
  __setFabricationProbeRunner(null);

  // OSC-01 hang → process-group SIGKILL at the bound, honest TIMED_OUT.
  const before = heavyJobAdmissionState().stats.admitted;
  const started = Date.now();
  const hung = await generateOpenScadEnclosureAdmitted(spec, { timeoutMs: 2000 }) as Record<string, any>;
  const elapsed = Date.now() - started;
  const pids = logLines().map((line) => Number(line.split(' ')[1])).filter((pid) => pid > 0);
  for (let waited = 0; waited < 3000 && pids.some(alive); waited += 100) await new Promise((resolve) => setTimeout(resolve, 100));
  check('OSC-01 a hanging render is killed at the 2 s bound and reported TIMED_OUT / hangDetected, with no mesh returned',
    hung.ok === false && hung.state === 'TIMED_OUT' && hung.hangDetected === true && /HUNG_KILLED_AFTER_2000MS/.test(String(hung.reason))
      && elapsed < 10_000 && !(hung.artifacts as Array<{ kind: string }>).some((a) => a.kind === 'STL_MESH'),
    `state=${hung.state} elapsed=${elapsed}ms`);
  check('OSC-02 the WHOLE process group died: the hung render and its sleeping grandchild are gone (nothing leaks past the timeout)',
    pids.length === 2 && pids.every((pid) => !alive(pid)), `pids=${pids.join(',')} alive=${pids.filter(alive).join(',') || 'none'}`);
  const afterHang = heavyJobAdmissionState();
  check('OSC-03 the render ran under exactly one admitted heavy-job lease, released after the kill',
    afterHang.stats.admitted === before + 1 && afterHang.admitted.length === 0, `admitted +${afterHang.stats.admitted - before}, open leases=${afterHang.admitted.length}`);

  // OSC-04 admission refused → nothing spawned.
  __setHeavyJobAdmissionDepsForTests({ budget: () => ({ totalMb: 1024, osFloorMb: 1000, electronMb: 0 }) });
  const renderCallsBefore = logLines().filter((line) => line.startsWith('render')).length;
  const refused = await generateOpenScadEnclosureAdmitted(spec, { timeoutMs: 2000 }) as Record<string, any>;
  __setHeavyJobAdmissionDepsForTests(null);
  check('OSC-04 a refused admission (budget can never fit: CONFIG_HOLD) spawns NOTHING and says why',
    refused.ok === false && refused.state === 'ADMISSION_REFUSED' && refused.admission?.state === 'CONFIG_HOLD'
      && logLines().filter((line) => line.startsWith('render')).length === renderCallsBefore,
    `state=${refused.state} admission=${refused.admission?.state}`);

  // OSC-05 the synchronous entry never renders unadmitted.
  const syncResult = generateOpenScadEnclosure(spec) as Record<string, any>;
  check('OSC-05 the sync generateOpenScadEnclosure writes the .scad and returns ADMISSION_REQUIRED without spawning a render',
    syncResult.ok === false && syncResult.state === 'ADMISSION_REQUIRED' && existsSync(syncResult.artifacts[0].path)
      && logLines().filter((line) => line.startsWith('render')).length === renderCallsBefore, String(syncResult.state));

  // OSC-06 a hanging --version probe fails fast (injected runner, hermetic).
  __setFabricationProbeRunner(() => ({ status: null, signal: 'SIGKILL', timedOut: true, output: '' }));
  const probeStart = Date.now();
  const deadProbe = await generateOpenScadEnclosureAdmitted(spec) as Record<string, any>;
  __setFabricationProbeRunner(null);
  check('OSC-06 an OpenSCAD whose --version hangs is PRESENT_NOT_RUNNABLE immediately — no render, no admission spent',
    deadProbe.ok === false && deadProbe.state === 'PRESENT_NOT_RUNNABLE' && Date.now() - probeStart < 2000
      && logLines().filter((line) => line.startsWith('render')).length === renderCallsBefore, String(deadProbe.state));

  // OSC-07 the STL verifier is not a rubber stamp: a SOLID box of the outer dimensions is refused.
  const solid = (() => {
    const [w, d, h] = [40, 30, 20];
    const v = (i: number) => [(i & 1) ? w / 2 : -w / 2, (i & 2) ? d / 2 : -d / 2, (i & 4) ? h / 2 : -h / 2];
    const faces = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    const out = ['solid s'];
    for (const [a, b, c, e] of faces) for (const tri of [[a, b, c], [a, c, e]]) { out.push('facet normal 0 0 0', 'outer loop'); for (const i of tri) out.push(`vertex ${v(i).join(' ')}`); out.push('endloop', 'endfacet'); }
    out.push('endsolid s');
    return Buffer.from(out.join('\n'));
  })();
  const wrong = verifyEnclosureMesh(solid, { width: 40, depth: 30, height: 20, wall: 2 });
  check('OSC-07 verifyEnclosureMesh rejects a solid box of the right size (volume 24000 ≠ open-box 7152 mm³)',
    !wrong.passed && wrong.issues.includes('STL_VOLUME_DOES_NOT_MATCH_THE_SCAD_GEOMETRY') && wrong.dimensionsMatch && Math.abs(wrong.expectedVolumeMm3 - (40 * 30 * 20 - 36 * 26 * 18)) < 1e-9,
    `expected=${wrong.expectedVolumeMm3} got=${wrong.topology.volumeCubicUnits}`);

  // ── The REAL OpenSCAD on this host ──────────────────────────────────────────────
  delete process.env.SOLOMON_OPENSCAD_BIN;
  __setFabricationProbeRunner(null);
  const real = fabricationToolchainInventory().find((entry) => entry.id === 'openscad');
  if (real?.state !== 'AVAILABLE') {
    for (const id of ['OSC-08', 'OSC-09', 'OSC-10', 'OSC-11', 'OSC-14', 'OSC-15']) skip(id, `OpenSCAD not operational on this host (state=${real?.state ?? 'ABSENT'}); the hermetic checks above still ran`);
  } else {
    const admittedBefore = heavyJobAdmissionState().stats.admitted;
    const made = await generateOpenScadEnclosureAdmitted({ ...spec, artifactId: 'osc-real' }) as Record<string, any>;
    const artifacts = (made.artifacts ?? []) as Array<{ kind: string; path: string; hash: string }>;
    const stlArtifact = artifacts.find((a) => a.kind === 'STL_MESH');
    check('OSC-08 real OpenSCAD exports the enclosure; the STL re-measures manifold, at the analytic open-box volume and the requested bounds',
      made.ok === true && !!stlArtifact && made.meshVerification?.passed === true && made.meshVerification.topology.manifold === true
        && (made.meshVerification.relativeVolumeError ?? 1) < 1e-3,
      `state=${made.state} volume=${made.meshVerification?.topology?.volumeCubicUnits} expected=${made.meshVerification?.expectedVolumeMm3} ${made.reason ?? ''}`);
    const afterReal = heavyJobAdmissionState();
    check('OSC-09 the real render (mesh + preview) ran under ONE admitted lease that was released', afterReal.stats.admitted === admittedBefore + 1 && afterReal.admitted.length === 0 && made.admitted === true);
    const pngArtifact = artifacts.find((a) => a.kind === 'PNG_PREVIEW');
    const pngHonest = made.state === 'PREVIEW_RENDER_GENERATED'
      ? !!pngArtifact && statSync(pngArtifact.path).size > 8 && readFileSync(pngArtifact.path).subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && made.preview?.state === 'RENDERED'
      : !pngArtifact && made.preview?.state === 'NOT_RENDERED' && typeof made.preview?.reason === 'string';
    check('OSC-10 a PNG is claimed only when a VALID PNG exists (never a zero-byte file); otherwise the reason is reported',
      made.ok === true && pngHonest, `state=${made.state} preview=${JSON.stringify(made.preview)}`);

    // HTTP: /cad-preview with engine:'openscad' goes through the admitted lane.
    const express = (await import('../../server/node_modules/express/index.js')).default;
    const [{ initDb }, { createTenant }, { fabricationRouter }] = await Promise.all([
      import('../../server/src/storage/db.js'),
      import('../../server/src/storage/tenants.js'),
      import('../../server/src/routes/fabrication.js'),
    ]);
    initDb();
    createTenant('primary', 'OpenSCAD lane proof tenant');
    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use('/api/fabrication', fabricationRouter);
    const server = await new Promise<import('node:http').Server>((resolveServer) => { const s = app.listen(0, () => resolveServer(s)); });
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/fabrication/cad-preview`;
      const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tenant-id': 'primary' }, body: JSON.stringify({ engine: 'openscad', artifactId: 'osc-http', widthMm: 60, depthMm: 40, heightMm: 25, wallMm: 3 }) });
      const body = await response.json() as Record<string, any>;
      check('OSC-11 POST /cad-preview {engine:"openscad"} → 200 with a re-measured mesh from the admitted lane',
        response.status === 200 && body.ok === true && body.admitted === true && body.meshVerification?.passed === true && body.backend === 'openscad-bounded-enclosure-v2-admitted',
        `status=${response.status} state=${body.state}`);
    } finally {
      server.close();
    }

    // ROUTED enclosure turn, end to end. Manifold renders on most hosts, so without forcing it the fallback
    // branch is never reached: drive the governed fabrication route with Manifold UNAVAILABLE, then FAILING,
    // and prove the turn degrades to the ADMITTED OpenSCAD render and still produces a real mesh.
    const [dispatch, substrate, manifold, paths] = await Promise.all([
      import('../../server/src/runtime/route-dispatch.js'),
      import('../../server/src/storage/artifact-substrate.js'),
      import('../../server/src/runtime/fabrication-manifold.js'),
      import('../../server/src/utils/runtime-paths.js'),
    ]);
    const tenantPreviews = join(paths.getFabricationPreviewDir(), paths.safeTenantSegment('primary', 'default', 80));
    const stlCount = (): number => (existsSync(tenantPreviews)
      ? readdirSync(tenantPreviews, { recursive: true }).filter((entry) => String(entry).endsWith('enclosure.stl')).length
      : 0);
    const routedTurn = async (conversationId: string) => {
      const stlsBefore = stlCount();
      const admittedBefore = heavyJobAdmissionState().stats.admitted;
      const plan = await dispatch.planRoute('fabrication', { tenantId: 'primary', userId: 'operator', conversationId, transcript: 'build an enclosure 90 x 60 x 30 mm with 2 mm walls' });
      if (plan.kind !== 'READY') return { ok: false, detail: `plan=${plan.kind}` };
      const exec = await plan.execute();
      const output = (exec.artifactId ? substrate.getArtifact<{ output?: Record<string, any> }>(exec.artifactId, 'primary')?.payload?.output : null) ?? {};
      const after = heavyJobAdmissionState();
      const ok = exec.executed === true && output.backend === 'openscad-bounded-enclosure-v2-admitted'
        && output.widthMm === 90 && output.depthMm === 60 && output.heightMm === 30 && output.wallMm === 2
        && stlCount() === stlsBefore + 1 && after.stats.admitted === admittedBefore + 1 && after.admitted.length === 0;
      return { ok, detail: `executed=${exec.executed} backend=${output.backend} newStl=${stlCount() - stlsBefore} admitted+${after.stats.admitted - admittedBefore} leasesAfter=${after.admitted.length} spoken="${exec.spoken.slice(0, 120)}"` };
    };
    try {
      dispatch.__setManifoldEnclosureLaneForTest({ detect: () => ({ ...manifold.detectManifoldAdapter(), available: false, packagePath: null, state: 'CONFIG_HOLD', reason: 'FORCED_UNAVAILABLE_BY_TEST' }) });
      const unavailable = await routedTurn('osc-route-manifold-unavailable');
      check('OSC-14 routed enclosure turn, Manifold UNAVAILABLE: renders through ONE admitted OpenSCAD lease and produces a real mesh', unavailable.ok, unavailable.detail);

      let manifoldCalls = 0;
      dispatch.__setManifoldEnclosureLaneForTest({
        detect: () => ({ ...manifold.detectManifoldAdapter(), available: true, state: 'AVAILABLE' }),
        generate: async () => { manifoldCalls += 1; return { ok: false, state: 'FAILED', reason: 'FORCED_FAILURE_BY_TEST' }; },
      });
      const failing = await routedTurn('osc-route-manifold-failing');
      check('OSC-15 routed enclosure turn, Manifold FAILING: degrades to the admitted OpenSCAD render and still produces a real mesh', manifoldCalls === 1 && failing.ok, `manifoldCalls=${manifoldCalls} ${failing.detail}`);
    } finally {
      dispatch.__setManifoldEnclosureLaneForTest(null);
    }
  }

  // Integration guard: the governed voice/route-dispatch enclosure lane must degrade to the ADMITTED
  // OpenSCAD render, never the sync entry (which now returns ADMISSION_REQUIRED and renders nothing).
  // Static because Manifold is usually installed, so the fallback branch is not reached dynamically here.
  const dispatchSrc = readFileSync(new URL('../../server/src/runtime/route-dispatch.ts', import.meta.url), 'utf8');
  const syncCalls = dispatchSrc.match(/\bgenerateOpenScadEnclosure\s*\(/g) ?? [];
  const admittedCalls = dispatchSrc.match(/\bawait\s+generateOpenScadEnclosureAdmitted\s*\(/g) ?? [];
  check('OSC-12 route-dispatch produceEnclosure falls back to the admitted OpenSCAD render (no sync-entry calls left)',
    syncCalls.length === 0 && admittedCalls.length >= 1, `sync=${syncCalls.length} admitted=${admittedCalls.length}`);

  // The spoken reply on a failed enclosure turn is truthful about WHY: "install OpenSCAD or Manifold" only when the
  // toolchain is really absent — never when OpenSCAD is installed and admission refused or the render failed.
  const { enclosureNotProducedSpoken } = await import('../../server/src/runtime/route-dispatch.js');
  const spokenAbsent = enclosureNotProducedSpoken('Enclosure', { state: 'CONFIG_HOLD', reason: 'OPENSCAD_NOT_AVAILABLE' });
  const spokenNoResult = enclosureNotProducedSpoken('Enclosure', null);
  const spokenRefused = enclosureNotProducedSpoken('Enclosure', { state: 'ADMISSION_REFUSED', reason: 'MEMORY_PRESSURE' });
  const spokenTimedOut = enclosureNotProducedSpoken('Enclosure', { state: 'TIMED_OUT' });
  check('OSC-13 route-dispatch enclosure reply advises installing OpenSCAD/Manifold only when the toolchain is absent; an admission refusal or a failed/timed-out render with OpenSCAD installed says so instead',
    /Install OpenSCAD/.test(spokenAbsent) && /Install OpenSCAD/.test(spokenNoResult)
      && !/Install/.test(spokenRefused) && /ADMISSION_REFUSED/.test(spokenRefused) && /not started/.test(spokenRefused)
      && !/Install/.test(spokenTimedOut) && /TIMED_OUT/.test(spokenTimedOut) && /installed but this render did not complete/.test(spokenTimedOut),
    JSON.stringify({ spokenAbsent, spokenRefused, spokenTimedOut }));

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed${skips.length ? `, ${skips.length} skipped (${skips.join(', ')})` : ''}.`);
  assert.equal(failed.length, 0, `fabrication openscad lane checks failed: ${failed.map((r) => r.test).join('; ')}`);
  console.log('FABRICATION_OPENSCAD_LANE_PASS\n');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
