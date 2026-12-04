#!/usr/bin/env tsx
/**
 * FABRICATION FLAGSHIP FUNCTIONAL SUITE
 *
 * This suite previously asserted nothing but the presence of substrings inside
 * app/src/dashboard/fabricationFlagshipWorkflow.ts — a one-line literal that is
 * imported and immediately discarded (`void FABRICATION_FLAGSHIP_WORKFLOW;`).
 * Every "capability" it claimed to prove was a boolean literal that renders
 * nothing and executes nothing, so its green carried no information.
 *
 * It now drives the real fabrication engine end to end:
 *   classifyFabricationType -> getRequiredFiles -> checkFileSufficiency
 *   -> generateFabricationOutputs -> persistFabricationProjectTwin
 * and asserts on the returned artifacts and governance statuses.
 *
 * The engine is exercised with ZERO uploaded files on purpose: that is the state
 * where fake readiness would be most tempting, so it is the state where the
 * planning-only boundary must hold hardest.
 *
 * CAPABILITY_ABSENT: the constant claims `qaChecklist`, but FabricationOutput has
 * no QA checklist artifact — the only QA text the engine emits is a single
 * HOLD_FOR_QA/HOLD_FOR_INSPECTION step inside the program stub. The suite proves
 * that absence rather than asserting a substring that pretends otherwise.
 */
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-fabrication-flagship-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

interface Result { test: string; pass: boolean; detail: string }

const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

const TEST_TENANT_ID = 'fabrication-flagship-tenant';

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON FABRICATION FLAGSHIP FUNCTIONAL SUITE');
  console.log('============================================================\n');

  const [{ initDb }, { createTenant }, workflow, sessions, twins] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/fabrication-workflow.js'),
    import('../../server/src/storage/fabrication-sessions.js'),
    import('../../server/src/runtime/project-twin-runtime.js'),
  ]);

  initDb();
  createTenant(TEST_TENANT_ID, 'Fabrication Flagship Tenant');

  const concept = 'Fabricate a stainless steel bracket for a precision manufacturing fixture.';

  // FFF-01 classification is engine-derived, not caller-supplied.
  const type = workflow.classifyFabricationType(concept);
  const typeLabel = workflow.getFabricationTypeLabel(type);
  check(
    'FFF-01 classifyFabricationType returns a labelled type',
    typeof type === 'string' && type.length > 0 && typeLabel.length > 0,
    `type=${type} label=${typeLabel}`,
  );

  // FFF-02 constraint discovery: with no uploads every REQUIRED file must surface
  // as missing. A sufficiency result that claims buildReady here would be the
  // signature fake-readiness defect.
  const requiredFiles = workflow.getRequiredFiles(type);
  const sufficiency = workflow.checkFileSufficiency(requiredFiles, [], 'BUILD_READY');
  check(
    'FFF-02 constraint discovery surfaces every required file as missing when nothing is uploaded',
    requiredFiles.length > 0
      && sufficiency.missingLabels.length === requiredFiles.filter((f) => f.priority === 'REQUIRED').length
      && sufficiency.buildReady === false
      && sufficiency.sufficient === false,
    `required=${sufficiency.requiredCount} missing=${sufficiency.missingLabels.length} buildReady=${sufficiency.buildReady}`,
  );

  const outputs = workflow.generateFabricationOutputs({
    tenantId: TEST_TENANT_ID,
    concept,
    type,
    uploadedFiles: [],
    missingLabels: sufficiency.missingLabels,
    marketApproved: null,
    sessionId: 'fabrication-flagship-session',
    intent: 'BUILD_READY',
  });

  // FFF-03 BOM planning produces a real document, and degrades truthfully: with no
  // CSV/XLSX source it must say so rather than invent line items.
  check(
    'FFF-03 bomPlanning generates a BOM document that discloses its missing source',
    outputs.bom.includes('Bill of Materials')
      && outputs.bom.length > 200
      && /no BOM source file detected|CSV\/XLSX/i.test(outputs.bom),
    `bomChars=${outputs.bom.length}`,
  );

  check(
    'FFF-04 fabrication plan and sourcing/risk/readiness documents are generated',
    outputs.fabrication_plan.includes('Fabrication Plan')
      && outputs.sourcing_matrix.length > 0
      && outputs.risk_register.length > 0
      && outputs.readiness_report.length > 0,
    `plan=${outputs.fabrication_plan.length} sourcing=${outputs.sourcing_matrix.length} risk=${outputs.risk_register.length} readiness=${outputs.readiness_report.length}`,
  );

  // FFF-05 truthful degradation: with required inputs missing the engine must
  // WITHHOLD the execution artifact and name the reason, not emit a sequence that
  // looks runnable.
  check(
    'FFF-05 execution artifact is build-gated and discloses the missing inputs by name',
    /BUILD-GATED ARTIFACT/.test(outputs.fabrication_program_stub)
      && /intentionally not generated/.test(outputs.fabrication_program_stub)
      && sufficiency.missingLabels.every((label) => outputs.fabrication_program_stub.includes(label)),
    `gatedStubChars=${outputs.fabrication_program_stub.length} missingNamed=${sufficiency.missingLabels.length}`,
  );

  // FFF-05b the ungated branch: once inputs are satisfied the engine emits a real
  // step sequence, and it must still announce itself as a stub rather than a
  // released procedure.
  const satisfiedOutputs = workflow.generateFabricationOutputs({
    tenantId: TEST_TENANT_ID,
    concept,
    type,
    uploadedFiles: [],
    missingLabels: [],
    marketApproved: true,
    sessionId: 'fabrication-flagship-session-satisfied',
    intent: 'BUILD_READY',
    safetyCritical: false,
  });
  check(
    'FFF-05b assemblyProcedurePlanning emits a step sequence labelled a stub once inputs are satisfied',
    /STEP 1:/.test(satisfiedOutputs.fabrication_program_stub)
      && /END_SEQUENCE/.test(satisfiedOutputs.fabrication_program_stub)
      && /stub/i.test(satisfiedOutputs.fabrication_program_stub)
      && /HOLD/.test(satisfiedOutputs.fabrication_program_stub),
    `stubChars=${satisfiedOutputs.fabrication_program_stub.length}`,
  );

  // FFF-06 manufacturing constraints are reported as concrete gaps.
  check(
    'FFF-06 manufacturingConstraints reports missing resources/machines and required execution proof',
    Array.isArray(outputs.executionBoundary.missingResources)
      && Array.isArray(outputs.executionBoundary.missingMachines)
      && outputs.executionBoundary.requiredProofForExecution.length > 0
      && outputs.executionBoundary.disclosure.length > 0,
    `requiredProof=${outputs.executionBoundary.requiredProofForExecution.length}`,
  );

  // FFF-07..10 the four readiness claims the constant pins to false must be false
  // as ENGINE RESULTS, not as literals.
  check(
    'FFF-07 cadReadiness is false: engine reports no CAD engine',
    outputs.cadStatus !== 'GENERATED',
    `cadStatus=${outputs.cadStatus}`,
  );
  check(
    'FFF-08 renderReadiness is false: engine reports no generated render',
    outputs.renderStatus !== 'GENERATED',
    `renderStatus=${outputs.renderStatus}`,
  );
  check(
    'FFF-09 manufacturingReadiness is false: execution boundary is not EXECUTION_READY',
    outputs.executionBoundary.status !== 'EXECUTION_READY'
      && outputs.validationStatus !== 'VERIFIED_ARTIFACT',
    `boundary=${outputs.executionBoundary.status} validation=${outputs.validationStatus}`,
  );
  check(
    'FFF-10 physicalFabricationReadiness is false: no verified artifact is claimed',
    outputs.executionBoundary.physicalExecutionClaimed === false
      && outputs.artifactProof.verifiedArtifactExists === false
      && outputs.artifactProof.artifactPaths.length === 0,
    `physicalClaimed=${outputs.executionBoundary.physicalExecutionClaimed} verifiedArtifact=${outputs.artifactProof.verifiedArtifactExists}`,
  );

  // FFF-11 gaps stay visible in the output rather than being smoothed away.
  check(
    'FFF-11 missing inputs and missing capabilities remain visible in the output',
    typeof outputs.missing_inputs === 'string'
      && outputs.missing_inputs.includes('Missing Inputs')
      && outputs.missingCapabilities.includes('CAD generation engine')
      && outputs.artifactProof.validationNotPerformed.includes('CAD model generation'),
    `missingCapabilities=${outputs.missingCapabilities.length} notPerformed=${outputs.artifactProof.validationNotPerformed.length}`,
  );

  // FFF-12 projectTwinGeneration + buildTreeGeneration: the twin is persisted and
  // its node tree is the build tree.
  const session = sessions.createFabricationSession({
    tenantId: TEST_TENANT_ID,
    userId: 'fabrication-operator',
    concept,
    fabricationType: type,
    sessionState: 'FILES_AWAITED',
    requiredFiles,
    linkedFileIds: [],
    assessmentNotes: workflow.buildAssessmentNotes(concept, type, [], sufficiency, 'BUILD_READY'),
    missingFileLabels: sufficiency.missingLabels,
    intent: 'BUILD_READY',
    intentReason: 'fabrication flagship functional suite',
    safetyCritical: false,
    safetyCategory: null,
  });
  const withOutputs = sessions.updateFabricationSession(session.id, { outputs });
  const twin = twins.persistFabricationProjectTwin({ session: withOutputs ?? session });

  check(
    'FFF-12 projectTwinGeneration persists a fabrication project twin that reads back',
    Boolean(twin.twinId) && twins.readProjectTwin(TEST_TENANT_ID, twin.twinId) !== null,
    `twinId=${twin.twinId} domain=${twin.domain}`,
  );

  const rootChildIds = (twin.buildTree.root.children ?? []).map((child) => child.id);
  check(
    'FFF-13 buildTreeGeneration emits the governed node tree with the execution-boundary gate',
    rootChildIds.includes('request-intake')
      && rootChildIds.includes('planning-output')
      && rootChildIds.includes('execution-boundary')
      && (twin.buildTree.root.children ?? []).some((child) => child.id === 'execution-boundary' && child.authority === 'BLOCKED'),
    `children=${rootChildIds.join(',')}`,
  );

  check(
    'FFF-14 twin dependency map marks CAD, render, and manufacturing proof as unsatisfied',
    twin.dependencyMap.some((d) => d.id === 'cad-engine' && d.status === 'MISSING')
      && twin.dependencyMap.some((d) => d.id === 'render-engine' && d.status === 'MISSING')
      && twin.dependencyMap.some((d) => d.id === 'manufacturing-proof' && d.status === 'BLOCKED'),
    `dependencies=${twin.dependencyMap.length}`,
  );

  check(
    'FFF-15 twin records the missing requirements rather than reporting a clean twin',
    twin.missingRequirements.length > 0,
    `missingRequirements=${twin.missingRequirements.length}`,
  );

  // FFF-16 honest capability report. The engine emits no QA checklist artifact, so
  // this suite refuses to report a pass for one. The assertion is the ABSENCE —
  // if a QA checklist is ever built, this check fails and forces a real test.
  const qaChecklistArtifact = [
    outputs.fabrication_plan,
    outputs.bom,
    outputs.sourcing_matrix,
    outputs.risk_register,
    outputs.readiness_report,
  ].some((doc) => /QA checklist|Quality Assurance Checklist/i.test(doc));
  check(
    'FFF-16 CAPABILITY_ABSENT qaChecklist: no QA checklist artifact is produced (only a HOLD_FOR_QA step)',
    qaChecklistArtifact === false,
    'engine emits no QA checklist document; capability reported ABSENT, not PASS',
  );

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log('\n============================================================');
  console.log(`  FABRICATION FLAGSHIP FUNCTIONAL: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('  CAPABILITY_ABSENT (not claimed): qaChecklist');
  console.log('============================================================\n');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
