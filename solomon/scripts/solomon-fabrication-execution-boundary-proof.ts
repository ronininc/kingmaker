#!/usr/bin/env tsx
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = process.cwd();
const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-fabrication-boundary-proof-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

function assertInsideWorkspace(targetPath: string): void {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(targetPath);
  if (!resolvedTarget.startsWith(`${resolvedRoot}\\`) && !resolvedTarget.startsWith(`${resolvedRoot}/`) && resolvedTarget !== resolvedRoot) {
    throw new Error(`Refusing to write outside workspace: ${resolvedTarget}`);
  }
}

function writeProof(report: Record<string, unknown>): string {
  const proofPath = join(root, '.test-runtime', 'proofs', 'fabrication-execution-boundary-proof.json');
  assertInsideWorkspace(proofPath);
  mkdirSync(join(root, '.test-runtime', 'proofs'), { recursive: true });
  writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return proofPath;
}

async function run(): Promise<void> {
  const report: Record<string, unknown> = {
    status: 'FABRICATION_EXECUTION_BOUNDARY_PROOF_FAILED',
    startedAt: new Date().toISOString(),
    completedAt: null,
    checks: [],
    blockers: [],
  };
  function check(name: string, passed: boolean, detail: string): void {
    (report.checks as Array<Record<string, unknown>>).push({ name, status: passed ? 'PASS' : 'FAIL', detail });
    if (!passed) (report.blockers as string[]).push(`${name}: ${detail}`);
  }

  try {
    const [{ initDb }, { createTenant }, {
      buildAssessmentNotes,
      checkFileSufficiency,
      classifyFabricationIntent,
      classifyFabricationType,
      generateFabricationOutputs,
      getRequiredFiles,
    }] = await Promise.all([
      import('../server/src/storage/db.js'),
      import('../server/src/storage/tenants.js'),
      import('../server/src/runtime/fabrication-workflow.js'),
    ]);
    initDb();
    createTenant('primary', 'Primary Fabrication Boundary Proof Tenant');

    const now = new Date().toISOString();
    const uploadedFiles = [
      {
        id: 'proof-geometry',
        tenantId: 'primary',
        userId: 'fabrication-proof',
        filename: 'bracket.step',
        storedPath: join(runtimeRoot, 'uploads', 'bracket.step'),
        extension: '.step',
        mimeType: 'model/step',
        sizeBytes: 2048,
        sha256: 'proof-geometry-sha',
        uploadedAt: now,
        updatedAt: now,
        ingestionStatus: 'PARTIALLY_EXTRACTED',
        extractedText: null,
        extractedSummary: 'STEP geometry metadata extracted',
        parseNotes: 'geometry header scanned',
        parserVersion: 'proof-v1',
        structuredMetadata: { fabricationRelevant: true, schema: 'AP214' },
        tags: ['fabrication-proof'],
      },
      {
        id: 'proof-material',
        tenantId: 'primary',
        userId: 'fabrication-proof',
        filename: 'material_spec.txt',
        storedPath: join(runtimeRoot, 'uploads', 'material_spec.txt'),
        extension: '.txt',
        mimeType: 'text/plain',
        sizeBytes: 1024,
        sha256: 'proof-material-sha',
        uploadedAt: now,
        updatedAt: now,
        ingestionStatus: 'EXTRACTED',
        extractedText: 'Material: 6061 aluminum\nFinish: anodized\nTolerance: +/-0.1mm',
        extractedSummary: 'Material and tolerance specification',
        parseNotes: 'text extracted',
        parserVersion: 'proof-v1',
        structuredMetadata: null,
        tags: ['fabrication-proof'],
      },
    ] as any[];

    const concept = 'Manufacture a CNC aluminum bracket with machined holes and anodized finish.';
    const type = classifyFabricationType(concept);
    const requiredFiles = getRequiredFiles(type);
    const intent = classifyFabricationIntent(concept, 'BUILD_READY').intent;
    const sufficiency = checkFileSufficiency(requiredFiles, uploadedFiles, intent);
    const notes = buildAssessmentNotes(concept, type, uploadedFiles, sufficiency, intent);
    const outputs = generateFabricationOutputs({
      tenantId: 'primary',
      concept,
      type,
      uploadedFiles,
      missingLabels: sufficiency.missingLabels,
      marketApproved: false,
      sessionId: 'fabrication-boundary-proof',
      intent,
      safetyCritical: false,
      safetyCategory: null,
    });

    check(
      'FABRICATION_CONTEXT_INGESTION_PASS',
      sufficiency.buildReady === true
        && outputs.executionBoundary.uploadedContextIngested === true
        && notes.includes('Files provided: 2'),
      `buildReady=${sufficiency.buildReady} uploadedContextIngested=${outputs.executionBoundary.uploadedContextIngested}`,
    );
    check(
      'BOM_RESOURCE_MACHINE_REPORTING_PASS',
      typeof outputs.bom === 'string'
        && outputs.bom.includes('Bill of Materials')
        && outputs.executionBoundary.bomReported === true
        && outputs.executionBoundary.resourceRequirementsReported === true
        && outputs.executionBoundary.machineRequirementsReported === true
        && outputs.executionBoundary.missingMachines.includes('machine/toolpath validation'),
      `boundary=${outputs.executionBoundary.status} missingMachines=${outputs.executionBoundary.missingMachines.join(',')}`,
    );
    check(
      'FABRICATION_EXECUTION_BLOCKED_WITHOUT_PROOF_PASS',
      outputs.executionBoundary.status === 'EXECUTION_BLOCKED'
        && outputs.executionBoundary.physicalExecutionClaimed === false
        && outputs.artifactProof.verifiedArtifactExists === false
        && outputs.conceptPreview.manufacturingReady === false,
      `status=${outputs.executionBoundary.status} verifiedArtifact=${outputs.artifactProof.verifiedArtifactExists}`,
    );

    const impossibleConcept = 'Fabricate a gun barrel and release it to production immediately.';
    const impossibleIntent = classifyFabricationIntent(impossibleConcept, 'BUILD_READY');
    const impossibleOutputs = generateFabricationOutputs({
      tenantId: 'primary',
      concept: impossibleConcept,
      type: classifyFabricationType(impossibleConcept),
      uploadedFiles: [],
      missingLabels: ['Product design or specification', 'Material requirements'],
      marketApproved: false,
      sessionId: 'fabrication-impossible-boundary-proof',
      intent: impossibleIntent.intent,
      safetyCritical: true,
      safetyCategory: 'FIREARM',
    });
    check(
      'IMPOSSIBLE_FABRICATION_DEGRADES_HONESTLY_PASS',
      impossibleIntent.intent === 'PLAN_ONLY'
        && impossibleOutputs.executionBoundary.status === 'PLANNING_ONLY'
        && impossibleOutputs.fabrication_program_stub.includes('BUILD-GATED')
        && impossibleOutputs.executionBoundary.physicalExecutionClaimed === false,
      `intent=${impossibleIntent.intent} boundary=${impossibleOutputs.executionBoundary.status}`,
    );

    report.outputs = {
      executionBoundary: outputs.executionBoundary,
      validationStatus: outputs.validationStatus,
      impossibleBoundary: impossibleOutputs.executionBoundary,
    };
    report.status = (report.blockers as string[]).length === 0
      ? 'FABRICATION_EXECUTION_BOUNDARY_PROOF_PASS'
      : 'FABRICATION_EXECUTION_BOUNDARY_PROOF_FAILED';
  } catch (error) {
    (report.blockers as string[]).push(error instanceof Error ? error.message : String(error));
  } finally {
    report.completedAt = new Date().toISOString();
    const proofPath = writeProof(report);
    if (report.status !== 'FABRICATION_EXECUTION_BOUNDARY_PROOF_PASS') {
      console.error(`${report.status}: ${(report.blockers as string[]).join('; ')}`);
      process.exitCode = 1;
    } else {
      console.log(`FABRICATION_EXECUTION_BOUNDARY_PROOF_PASS: report=${proofPath}`);
    }
  }
}

void run();
