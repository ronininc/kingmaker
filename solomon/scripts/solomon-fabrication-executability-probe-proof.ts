#!/usr/bin/env tsx
/**
 * F1/F2 proof — the fabrication toolchain reports AVAILABLE only for a binary that
 * actually RUNS, and reports the distinct PRESENT_NOT_RUNNABLE for a present-but-hanging
 * or non-running binary. Proven with an INJECTED probe runner (fake "runs" / "hangs" /
 * "nonzero") so the test never depends on a real binary hanging the process.
 *
 * F2 note: on this host OpenSCAD 2021.01 (x86_64 Cocoa build, run under Rosetta) hangs on
 * every invocation — `--version` AND `-o out.stl` export — under all bounded headless env
 * combinations tried (QT_QPA_PLATFORM=offscreen, QT_OPENGL=software, LIBGL_ALWAYS_SOFTWARE,
 * GALLIUM_DRIVER=llvmpipe). Root cause: the macOS Cocoa build requires a window-server
 * (Aqua GUI) session for its startup, which a headless agent session does not provide, so
 * the process blocks on the window-server connection and must be killed. This is not fixable
 * from code on this host; F1 surfaces it honestly as PRESENT_NOT_RUNNABLE instead of a false
 * AVAILABLE. The harmless QT_QPA_PLATFORM=offscreen mitigation is still applied to every
 * OpenSCAD spawn for the benefit of hosts whose OpenSCAD is a Qt build.
 */
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = process.cwd();
const workDir = mkdtempSync(join(tmpdir(), 'solomon-fabrication-exec-probe-'));
process.env.SOLOMON_RUNTIME_ROOT = workDir;
process.env.SOLOMON_DATA_DIR = join(workDir, 'data');
process.env.NODE_ENV = 'test';

// Present-on-disk stubs so executable() resolves a path; the injected runner replaces the
// real spawn, so these files are never executed.
const fakeBin = (name: string): string => {
  const p = join(workDir, name);
  writeFileSync(p, '#!/bin/sh\necho stub\n', 'utf8');
  chmodSync(p, 0o755);
  return p;
};
process.env.SOLOMON_OPENSCAD_BIN = fakeBin('openscad-stub');
process.env.SOLOMON_BLENDER_BIN = fakeBin('blender-stub');
process.env.SOLOMON_FREECAD_BIN = fakeBin('freecad-stub');

const report = {
  status: 'FABRICATION_EXECUTABILITY_PROBE_PROOF_FAILED',
  startedAt: new Date().toISOString(),
  completedAt: null as string | null,
  checks: [] as Array<Record<string, unknown>>,
  blockers: [] as string[],
  f2RootCause: {
    tool: 'openscad',
    binary: '/Applications/OpenSCAD-2021.01.app/Contents/MacOS/OpenSCAD (x86_64, via /opt/homebrew/bin/openscad symlink)',
    symptom: 'Every invocation (--version and -o export) hangs and must be SIGKILLed.',
    boundedEnvTried: ['QT_QPA_PLATFORM=offscreen', 'QT_OPENGL=software', 'LIBGL_ALWAYS_SOFTWARE=1', 'GALLIUM_DRIVER=llvmpipe'],
    fixableFromCode: false,
    rootCause: 'macOS Cocoa build requires a window-server (Aqua) session absent in a headless agent; process blocks on window-server connection.',
    surfacedAs: 'PRESENT_NOT_RUNNABLE (never a false AVAILABLE); OpenSCAD spawns still carry QT_QPA_PLATFORM=offscreen for Qt-build hosts.',
  },
};

function check(name: string, passed: boolean, detail: string): void {
  report.checks.push({ name, status: passed ? 'PASS' : 'FAIL', detail });
  if (!passed) report.blockers.push(`${name}: ${detail}`);
}

function assertInsideWorkspace(targetPath: string): void {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(targetPath);
  if (!resolvedTarget.startsWith(`${resolvedRoot}/`) && resolvedTarget !== resolvedRoot) {
    throw new Error(`Refusing to write outside workspace: ${resolvedTarget}`);
  }
}

async function main(): Promise<void> {
  const {
    fabricationToolchainInventory,
    generateOpenScadEnclosure,
    __setFabricationProbeRunner,
  } = await import('../server/src/runtime/fabrication-toolchain.js');
  type Runner = Parameters<typeof __setFabricationProbeRunner>[0];

  // Phase 1 — one inventory call exercises all three states via injected outcomes:
  //   openscad → HANGS (timed out)      → PRESENT_NOT_RUNNABLE
  //   blender  → RUNS   (exit 0 + token) → AVAILABLE
  //   freecad  → exits non-zero          → PRESENT_NOT_RUNNABLE
  const phase1: Runner = (invocation) => {
    if (invocation.id === 'openscad') return { status: null, signal: 'SIGKILL', timedOut: true, output: '' };
    if (invocation.id === 'blender') return { status: 0, signal: null, timedOut: false, output: 'Blender 5.2.0 LTS' };
    return { status: 1, signal: null, timedOut: false, output: 'dyld: Library not loaded', errorMessage: 'nonzero' };
  };
  __setFabricationProbeRunner(phase1);
  const inv = fabricationToolchainInventory();
  const openscad = inv.find((e) => e.id === 'openscad')!;
  const blender = inv.find((e) => e.id === 'blender')!;
  const freecad = inv.find((e) => e.id === 'freecad')!;

  check(
    'A_HANGING_BINARY_IS_NOT_AVAILABLE',
    openscad.state === 'PRESENT_NOT_RUNNABLE' && openscad.executable != null && /TIMED_OUT/.test(openscad.reason ?? ''),
    `openscad.state=${openscad.state} reason=${openscad.reason ?? ''}`,
  );
  check(
    'A_RUNNING_BINARY_IS_AVAILABLE',
    blender.state === 'AVAILABLE' && blender.executable != null && blender.reason === undefined,
    `blender.state=${blender.state}`,
  );
  check(
    'A_NONZERO_EXIT_BINARY_IS_NOT_AVAILABLE',
    freecad.state === 'PRESENT_NOT_RUNNABLE' && /PROBE_FAILED/.test(freecad.reason ?? ''),
    `freecad.state=${freecad.state} reason=${freecad.reason ?? ''}`,
  );

  // Phase 2 — exit 0 alone is NOT enough: output must identify the tool, else NOT_RUNNABLE.
  const phase2: Runner = (invocation) => {
    if (invocation.id === 'blender') return { status: 0, signal: null, timedOut: false, output: 'not a real tool banner' };
    return { status: 0, signal: null, timedOut: false, output: `${invocation.id} 1.0` };
  };
  __setFabricationProbeRunner(phase2);
  const inv2 = fabricationToolchainInventory();
  const blender2 = inv2.find((e) => e.id === 'blender')!;
  const openscad2 = inv2.find((e) => e.id === 'openscad')!;
  check(
    'EXIT_ZERO_WITH_WRONG_BANNER_IS_NOT_AVAILABLE',
    blender2.state === 'PRESENT_NOT_RUNNABLE' && openscad2.state === 'AVAILABLE',
    `blender=${blender2.state} openscad=${openscad2.state}`,
  );

  // Phase 3 — a downstream adapter (generateOpenScadEnclosure) must fail closed FAST on a
  // hanging OpenSCAD instead of dead-waiting on the 60s export spawn.
  const phase3: Runner = () => ({ status: null, signal: 'SIGKILL', timedOut: true, output: '' });
  __setFabricationProbeRunner(phase3);
  const startedAt = Date.now();
  const enclosure = generateOpenScadEnclosure({
    tenantId: 'primary', artifactId: 'probe-enclosure', widthMm: 40, depthMm: 40, heightMm: 20, wallMm: 2,
  });
  const elapsedMs = Date.now() - startedAt;
  check(
    'OPENSCAD_ENCLOSURE_FAILS_CLOSED_ON_HANG',
    enclosure.ok === false && enclosure.state === 'PRESENT_NOT_RUNNABLE' && elapsedMs < 2000,
    `ok=${enclosure.ok} state=${enclosure.state} elapsedMs=${elapsedMs}`,
  );

  __setFabricationProbeRunner(null);
}

main()
  .catch((error) => {
    report.blockers.push(error instanceof Error ? error.message : String(error));
  })
  .finally(() => {
    report.completedAt = new Date().toISOString();
    report.status = report.blockers.length === 0
      ? 'FABRICATION_EXECUTABILITY_PROBE_PROOF_PASS'
      : 'FABRICATION_EXECUTABILITY_PROBE_PROOF_FAILED';
    const proofPath = join(root, '.test-runtime', 'proofs', 'fabrication-executability-probe-proof.json');
    assertInsideWorkspace(proofPath);
    mkdirSync(join(root, '.test-runtime', 'proofs'), { recursive: true });
    writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    if (report.status !== 'FABRICATION_EXECUTABILITY_PROBE_PROOF_PASS') {
      console.error(`${report.status}: ${report.blockers.join('; ')}`);
      process.exitCode = 1;
    } else {
      console.log(`FABRICATION_EXECUTABILITY_PROBE_PROOF_PASS: report=${proofPath}`);
    }
  });
