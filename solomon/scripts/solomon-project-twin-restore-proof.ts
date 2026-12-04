#!/usr/bin/env tsx
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';

const root = process.cwd();
const proofPath = join(root, '.test-runtime', 'proofs', 'project-twin-restore-proof.json');
const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-project-twin-restore-proof-'));

mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
mkdirSync(join(root, '.test-runtime', 'proofs'), { recursive: true });

process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.NODE_ENV = 'test';

interface ProofCheck {
  name: string;
  status: 'PASS' | 'FAIL';
  detail: string;
}

const checks: ProofCheck[] = [];

function addCheck(name: string, passed: boolean, detail: string): void {
  checks.push({ name, status: passed ? 'PASS' : 'FAIL', detail });
}

function persistedJson(pathValue: unknown): Record<string, unknown> | null {
  if (typeof pathValue !== 'string' || !pathValue.trim() || !existsSync(pathValue)) return null;
  return JSON.parse(readFileSync(pathValue, 'utf8')) as Record<string, unknown>;
}

function noExecutionClaim(snapshot: any): boolean {
  const text = JSON.stringify(snapshot);
  return /Autonomous execution was not performed|autonomousExecutionAllowed":false/i.test(text)
    && !/"autonomousExecutionAllowed":true/i.test(text)
    && !/physicalExecutionClaimed":true/i.test(text)
    && !/manufacturingReady":true/i.test(text)
    && !/realRenderClaimed":true/i.test(text)
    && !/videoClaimed":true/i.test(text);
}

async function main(): Promise<void> {
  const report = {
    status: 'PROJECT_TWIN_RESTORE_PROOF_FAILED',
    startedAt: new Date().toISOString(),
    completedAt: null as string | null,
    runtimeRoot,
    checks,
    blockers: [] as string[],
  };

  try {
    const [
      { initDb },
      { createTenant },
      { runGovernedCodeGeneration },
      { createFabricationSession },
      { classifyFabricationType, classifyFabricationIntent, detectSafetyCritical, getRequiredFiles },
      { persistFabricationProjectTwin, readProjectTwinForSource, listProjectTwins },
    ] = await Promise.all([
      import('../server/src/storage/db.js'),
      import('../server/src/storage/tenants.js'),
      import('../server/src/runtime/codegen-core.js'),
      import('../server/src/storage/fabrication-sessions.js'),
      import('../server/src/runtime/fabrication-workflow.js'),
      import('../server/src/runtime/project-twin-runtime.js'),
    ]);

    initDb();
    createTenant('primary', 'Project Twin Restore Proof Tenant');

    const codegen = await runGovernedCodeGeneration({
      tenantId: 'primary',
      userId: 'project-twin-proof',
      prompt: 'Build a local static merchant workflow proof page with a source-backed decision checklist.',
      projectName: 'Merchant Workflow Proof',
      promptOrigin: 'typed',
      surfaceOrigin: 'codegen',
    });

    const codegenTwin = codegen.projectTwin;
    const codegenRestored = codegen.project?.projectId
      ? readProjectTwinForSource('primary', 'codegen', codegen.project.projectId)
      : null;
    const codegenPersisted = persistedJson(codegenTwin?.auditLink?.snapshotPath);
    addCheck(
      'CodeGen Project Twin persists to disk',
      Boolean(codegenTwin && codegenPersisted && codegenPersisted.twinId === codegenTwin.twinId),
      `twin=${codegenTwin?.twinId ?? 'missing'} path=${codegenTwin?.auditLink?.snapshotPath ?? 'missing'}`,
    );
    addCheck(
      'CodeGen Project Twin restores by source id',
      Boolean(codegenRestored && codegenRestored.twinId === codegenTwin?.twinId && codegenRestored.snapshotHash === codegenTwin?.snapshotHash),
      `restored=${codegenRestored?.twinId ?? 'missing'} hash=${codegenRestored?.snapshotHash ?? 'missing'}`,
    );
    addCheck(
      'CodeGen Build Tree and audit linkage persist',
      Boolean(
        codegenRestored?.buildTree?.nodes?.length
          && codegenRestored.auditLink?.projectTwinAuditHash
          && codegenRestored.auditLink?.sourceAuditHash
          && codegenRestored.dependencyMap?.length,
      ),
      `nodes=${codegenRestored?.buildTree?.nodes?.length ?? 0} audit=${codegenRestored?.auditLink?.projectTwinAuditHash ?? 'missing'}`,
    );
    addCheck(
      'CodeGen planning is not represented as deployment or autonomous execution',
      Boolean(codegenRestored && noExecutionClaim(codegenRestored)),
      `authority=${codegenRestored?.governanceState?.authority ?? 'missing'}`,
    );

    const concept = 'Plan a retail countertop product display stand with safe material and sourcing notes only.';
    const fabricationType = classifyFabricationType(concept);
    const intent = classifyFabricationIntent(concept);
    const safety = detectSafetyCritical(concept);
    const requiredFiles = getRequiredFiles(fabricationType);
    const fabricationSession = createFabricationSession({
      tenantId: 'primary',
      userId: 'project-twin-proof',
      concept,
      fabricationType,
      sessionState: 'FILES_AWAITED',
      requiredFiles,
      linkedFileIds: [],
      assessmentNotes: 'Project Twin restore proof session. Planning-only; no CAD, render, manufacturing, or machine execution proof exists.',
      missingFileLabels: requiredFiles.filter((file) => file.priority === 'REQUIRED').map((file) => file.label),
      intent: intent.intent,
      intentReason: intent.reason,
      safetyCritical: safety.safetyCritical,
      safetyCategory: safety.category,
    });
    const fabricationTwin = persistFabricationProjectTwin({
      session: fabricationSession,
      auditHash: 'project-twin-restore-fabrication-source-audit',
      auditEventId: 'project-twin-restore-fabrication-event',
      workflowId: 'project-twin-restore-proof',
      eventId: 'fabrication-start',
    });
    const fabricationRestored = readProjectTwinForSource('primary', 'fabrication', fabricationSession.id);
    const fabricationPersisted = persistedJson(fabricationTwin.auditLink.snapshotPath);
    addCheck(
      'Fabrication Project Twin persists to disk',
      Boolean(fabricationPersisted && fabricationPersisted.twinId === fabricationTwin.twinId),
      `twin=${fabricationTwin.twinId} path=${fabricationTwin.auditLink.snapshotPath}`,
    );
    addCheck(
      'Fabrication Project Twin restores by source id',
      Boolean(fabricationRestored && fabricationRestored.twinId === fabricationTwin.twinId && fabricationRestored.snapshotHash === fabricationTwin.snapshotHash),
      `restored=${fabricationRestored?.twinId ?? 'missing'} hash=${fabricationRestored?.snapshotHash ?? 'missing'}`,
    );
    addCheck(
      'Fabrication Build Tree, missing requirements, and audit linkage persist',
      Boolean(
        fabricationRestored?.buildTree?.nodes?.length
          && fabricationRestored.auditLink?.projectTwinAuditHash
          && fabricationRestored.missingRequirements?.length
          && fabricationRestored.dependencyMap?.some((entry: any) => entry.status === 'MISSING' || entry.status === 'BLOCKED'),
      ),
      `nodes=${fabricationRestored?.buildTree?.nodes?.length ?? 0} missing=${fabricationRestored?.missingRequirements?.length ?? 0}`,
    );
    addCheck(
      'Fabrication planning is never represented as CAD/render/manufacturing execution',
      Boolean(fabricationRestored && noExecutionClaim(fabricationRestored)),
      `authority=${fabricationRestored?.governanceState?.authority ?? 'missing'}`,
    );

    const listed = listProjectTwins('primary', 'project-twin-proof');
    addCheck(
      'Project Twin listing restores both domains',
      listed.some((entry: any) => entry.domain === 'codegen') && listed.some((entry: any) => entry.domain === 'fabrication'),
      `listed=${listed.map((entry: any) => entry.domain).join(',')}`,
    );

    report.blockers = checks
      .filter((check) => check.status !== 'PASS')
      .map((check) => `${check.name}: ${check.detail}`);
    report.status = report.blockers.length === 0
      ? 'PROJECT_TWIN_RESTORE_PROOF_PASS'
      : 'PROJECT_TWIN_RESTORE_PROOF_FAILED';
  } catch (error) {
    report.blockers.push(error instanceof Error ? error.message : String(error));
  } finally {
    report.completedAt = new Date().toISOString();
    writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  if (report.status !== 'PROJECT_TWIN_RESTORE_PROOF_PASS') {
    console.error(`${report.status}: ${report.blockers.join('; ')}`);
    process.exit(1);
  }
  console.log(`${report.status}: ${checks.length} checks passed; report=${proofPath}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
