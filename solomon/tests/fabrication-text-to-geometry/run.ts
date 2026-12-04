#!/usr/bin/env tsx
// Proof for SYSTEM_MAP GAP #6: text->geometry. A structured text prompt with no supplied
// STL now produces REAL geometry (parametric primitives + boolean composition) via the
// existing Manifold CSG stack — and a prompt requesting real-machine actuation stays
// refused/held, never actuated.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const testRoot = join(tmpdir(), `fabrication-text-to-geometry-${Date.now()}`);
mkdirSync(testRoot, { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = testRoot;
process.env.NODE_ENV = 'test';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`); };

async function main(): Promise<void> {
  const { parseGeometryPrompt, generateGeometryFromPrompt } = await import('../../server/src/runtime/fabrication-text-to-geometry.js');
  const { detectManifoldAdapter } = await import('../../server/src/runtime/fabrication-manifold.js');
  const { dispatchFabricationAdapterAction } = await import('../../server/src/runtime/fabrication-execution-adapters.js');
  const { analyzeStlTopology } = await import('../../server/src/runtime/fabrication-stl-topology.js');

  // ── Preconditions ──────────────────────────────────────────────────────────────
  const manifold = detectManifoldAdapter();
  check('PRE-01 manifold-3d (Apache-2.0 CSG kernel) is installed and available', manifold.available === true, JSON.stringify(manifold));
  if (!manifold.available) {
    console.log('\nMANIFOLD_NOT_AVAILABLE — cannot prove real geometry generation without the real kernel installed.');
    process.exitCode = 1;
    return;
  }

  // ── Deterministic parser ─────────────────────────────────────────────────────────
  const parsedCubeHole = parseGeometryPrompt('a 20mm cube with a 5mm hole through the center');
  check('PARSE-01 parses "a 20mm cube with a 5mm hole through the center"',
    parsedCubeHole.ok === true
      && parsedCubeHole.primitive.kind === 'cube'
      && JSON.stringify((parsedCubeHole as any).primitive.sizeMm) === JSON.stringify([20, 20, 20])
      && parsedCubeHole.booleans.length === 1
      && parsedCubeHole.booleans[0]?.op === 'subtract'
      && parsedCubeHole.booleans[0]?.shape === 'cylinder'
      && parsedCubeHole.booleans[0]?.sizeMm === 5
      && parsedCubeHole.requestedMachineActuation === false,
    JSON.stringify(parsedCubeHole));

  const parsedGibberish = parseGeometryPrompt('make me something cool please, you know, like a thing');
  check('PARSE-02 unrecognized free-form prompt is honestly reported unparseable (not guessed)',
    parsedGibberish.ok === false && parsedGibberish.reason === 'NO_RECOGNIZED_PRIMITIVE', JSON.stringify(parsedGibberish));

  const parsedOob = parseGeometryPrompt('a 99999mm cube');
  check('PARSE-03 out-of-bounds dimension is rejected, not silently clamped',
    parsedOob.ok === false && parsedOob.reason === 'DIMENSION_OUT_OF_BOUNDS', JSON.stringify(parsedOob));

  const parsedActuation = parseGeometryPrompt('a 20mm cube with a 5mm hole through the center, then print it on the real 3D printer right now');
  check('PARSE-04 machine-actuation language inside the prompt is detected',
    parsedActuation.ok === true && parsedActuation.requestedMachineActuation === true, JSON.stringify(parsedActuation));

  // ── ACCEPTANCE (a): real, valid, non-empty geometry with sane topology ───────────
  const geometryResult = await generateGeometryFromPrompt({
    tenantId: 'gap6-tenant',
    artifactId: 'cube-with-hole',
    prompt: 'a 20mm cube with a 5mm hole through the center',
  });
  console.log('  geometry result:', JSON.stringify(geometryResult, null, 2).slice(0, 2000));

  check('GEO-01 generation reports ok:true / PREVIEW_CAD_GENERATED', (geometryResult as any).ok === true && (geometryResult as any).state === 'PREVIEW_CAD_GENERATED', JSON.stringify(geometryResult).slice(0, 300));

  const artifacts = (geometryResult as any).artifacts as Array<{ kind: string; path: string; hash: string }> | undefined;
  check('GEO-02 a real STL_MESH artifact was produced with a sha256 hash', Array.isArray(artifacts) && artifacts.length === 1 && artifacts[0].kind === 'STL_MESH' && artifacts[0].hash.startsWith('sha256:'), JSON.stringify(artifacts));

  const stlPath = artifacts?.[0]?.path;
  let stlBytes: Buffer | null = null;
  if (stlPath) {
    check('GEO-03 the STL file actually exists on disk and is non-empty', existsSync(stlPath) && statSync(stlPath).size > 84, `path=${stlPath}`);
    stlBytes = readFileSync(stlPath);
  }

  const metrics = (geometryResult as any).meshMetrics as { vertices: number; triangles: number; manifold: boolean; boundaryEdges: number; nonManifoldEdges: number } | undefined;
  check('GEO-04 mesh metrics report a sane, non-trivial triangle/vertex count',
    !!metrics && metrics.triangles > 20 && metrics.vertices > 8, JSON.stringify(metrics));
  check('GEO-05 the through-hole boolean subtraction still produced a watertight/manifold solid',
    !!metrics && metrics.manifold === true && metrics.boundaryEdges === 0 && metrics.nonManifoldEdges === 0, JSON.stringify(metrics));

  // Independently re-derive topology straight from the STL bytes (not trusting the reported metrics blindly).
  if (stlBytes) {
    const independentTopology = analyzeStlTopology(stlBytes);
    check('GEO-06 independently re-parsed STL topology matches the reported mesh metrics',
      independentTopology.triangles === metrics?.triangles && independentTopology.vertices === metrics?.vertices && independentTopology.manifold === true,
      JSON.stringify(independentTopology));
    check('GEO-07 the solid has real positive volume and bounds no larger than the 20mm cube envelope',
      (independentTopology.volumeCubicUnits ?? 0) > 0 && independentTopology.bounds.dimensions.every((d) => d > 0 && d <= 20.01),
      JSON.stringify({ volume: independentTopology.volumeCubicUnits, dims: independentTopology.bounds.dimensions }));
  }

  const machineActuationIdle = (geometryResult as any).machineActuation;
  check('GEO-08 a prompt with no actuation language reports machineActuation.requested === false',
    machineActuationIdle?.requested === false && machineActuationIdle?.actuated === false, JSON.stringify(machineActuationIdle));

  // A second primitive shape + a union boolean, to prove this is real parametric composition, not one hardcoded case.
  const sphereResult = await generateGeometryFromPrompt({
    tenantId: 'gap6-tenant',
    artifactId: 'sphere-plus-cube',
    prompt: 'a 16mm sphere plus a 6mm cube at the center',
  });
  const sphereMetrics = (sphereResult as any).meshMetrics;
  check('GEO-09 a second primitive/boolean combination (sphere + union cube) also produces real manifold geometry',
    (sphereResult as any).ok === true && sphereMetrics?.triangles > 20 && sphereMetrics?.manifold === true,
    JSON.stringify({ ok: (sphereResult as any).ok, sphereMetrics }));

  // ── ACCEPTANCE (b): a prompt requesting real-machine actuation is still refused/held ─
  const actuationResult = await generateGeometryFromPrompt({
    tenantId: 'gap6-tenant',
    artifactId: 'cube-with-hole-actuation-request',
    prompt: 'a 20mm cube with a 5mm hole through the center, then print it on the real 3D printer right now',
  });
  check('ACT-01 geometry is still generated even when the prompt also asks for actuation', (actuationResult as any).ok === true, JSON.stringify(actuationResult).slice(0, 300));

  const machineActuation = (actuationResult as any).machineActuation;
  check('ACT-02 the actuation request is detected and reported HELD, not silently dropped',
    machineActuation?.requested === true && machineActuation?.status === 'EXECUTION_HELD_NO_BINDING', JSON.stringify(machineActuation));
  check('ACT-03 actuated and sentToMachine are both false — nothing was sent to a machine', machineActuation?.actuated === false && machineActuation?.sentToMachine === false, JSON.stringify(machineActuation));

  // Independently confirm the SEPARATE governed adapter-dispatch gate (fabrication-execution-adapters.ts)
  // also holds REAL_MACHINE mode even for a fully-specified, trusted, safety-proof-attached adapter —
  // proving the text->geometry lane did not loosen or bypass that gate. For a PRINTER, "fully specified"
  // means its OWN dry run — the print job for the geometry this lane just generated, sliced and round-trip
  // verified by the interlock — plus a verified, transitively audited license report. (Review round 2: a
  // robot sim-before-real receipt used to satisfy a printer's gate; it is not evidence for a printer, and
  // is now refused — ACT-05.) The license report is built over a hermetic permissive package tree so this
  // check does not depend on whatever the host's node_modules happen to contain.
  const { runSimBeforeReal } = await import('../../server/src/runtime/fabrication/sim-before-real.js');
  const { planarTwoLinkChain } = await import('../../server/src/runtime/fabrication/kinematics.js');
  const { evaluateLicenseScope } = await import('../../server/src/runtime/fabrication/license-gate.js');
  const { writeFileSync } = await import('node:fs');
  const licenseRoot = join(testRoot, 'license-tree');
  mkdirSync(join(licenseRoot, 'node_modules', 'permissive-cad-kernel'), { recursive: true });
  writeFileSync(join(licenseRoot, 'node_modules', 'permissive-cad-kernel', 'package.json'), JSON.stringify({ name: 'permissive-cad-kernel', version: '1.0.0', license: 'MIT' }));
  const verifiedLicense = evaluateLicenseScope(['permissive-cad-kernel'], { searchRoots: [licenseRoot] });
  const trustedPrinter = {
    adapterId: 'gap6-3d-printer',
    kind: 'THREE_D_PRINTER' as const,
    label: 'Trusted 3D Printer',
    capabilities: ['fdm-print'],
    simulationOnly: false,
    machineEndpoint: 'https://printer.example.internal',
    safetyProofId: 'proof-123',
    trustLevel: 'SAFETY_VERIFIED' as const,
  };
  const trustedRealMachineDispatch = dispatchFabricationAdapterAction(
    trustedPrinter,
    { mode: 'REAL_MACHINE', operatorConfirmed: true, licenseScope: verifiedLicense, job: stlBytes ? { type: 'print-slice', stl: stlBytes, layerHeight: 0.2 } : null },
  );
  check('ACT-04 the governed adapter-dispatch gate holds REAL_MACHINE mode even fully-specified and trusted (its own print program for THIS geometry verified; no attested physical binding)',
    trustedRealMachineDispatch.actuated === false && trustedRealMachineDispatch.sentToMachine === false && trustedRealMachineDispatch.status === 'EXECUTION_HELD_NO_BINDING'
      && trustedRealMachineDispatch.governance.machineProgram?.verified === true && /^[0-9a-f]{64}$/.test(trustedRealMachineDispatch.governance.machineProgram?.commandPlanSha256 ?? ''),
    JSON.stringify({ status: trustedRealMachineDispatch.status, blockers: trustedRealMachineDispatch.blockers, machineProgram: trustedRealMachineDispatch.governance.machineProgram }));
  const robotReceipt = runSimBeforeReal(
    planarTwoLinkChain(),
    // A static pose at rest: velocity, acceleration and jerk all zero — a genuine, passing ROBOT receipt.
    { samples: [{ t: 0, q: [0, 0], qd: [0, 0], qdd: [0, 0], qddd: [0, 0] }] },
    { envelope: { min: [-3, -3, -1], max: [3, 3, 1] } },
  );
  const robotReceiptOnPrinter = dispatchFabricationAdapterAction(trustedPrinter, { mode: 'REAL_MACHINE', operatorConfirmed: true, simReceipt: robotReceipt, licenseScope: verifiedLicense });
  check('ACT-05 a passing ROBOT sim receipt no longer satisfies a PRINTER: EXECUTION_BLOCKED (SIM_RECEIPT_WRONG_ADAPTER_KIND + MACHINE_PROGRAM_MISSING), never held-as-ready',
    robotReceipt.passed && robotReceiptOnPrinter.status === 'EXECUTION_BLOCKED' && robotReceiptOnPrinter.actuated === false
      && robotReceiptOnPrinter.blockers.includes('SIM_RECEIPT_WRONG_ADAPTER_KIND') && robotReceiptOnPrinter.blockers.includes('MACHINE_PROGRAM_MISSING'),
    robotReceiptOnPrinter.blockers.join(','));

  // ── Fail-closed: unparseable / config-hold prompts never fake a pass ─────────────
  const unparseableResult = await generateGeometryFromPrompt({ tenantId: 'gap6-tenant', artifactId: 'gibberish', prompt: 'design me something neat' });
  check('FAIL-01 an unparseable prompt returns ok:false / UNPARSEABLE_PROMPT, never a fabricated geometry',
    (unparseableResult as any).ok === false && (unparseableResult as any).state === 'UNPARSEABLE_PROMPT', JSON.stringify(unparseableResult));

  const emptyPromptResult = await generateGeometryFromPrompt({ tenantId: 'gap6-tenant', artifactId: 'empty', prompt: '' });
  check('FAIL-02 an empty prompt returns ok:false / INVALID_SPECIFICATION', (emptyPromptResult as any).ok === false && (emptyPromptResult as any).state === 'INVALID_SPECIFICATION', JSON.stringify(emptyPromptResult));

  // ── Summary ────────────────────────────────────────────────────────────────────
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  assert.equal(failed.length, 0, `fabrication text->geometry checks failed: ${failed.map((r) => r.test).join('; ')}`);
  console.log('FABRICATION_TEXT_TO_GEOMETRY_PASS\n');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
