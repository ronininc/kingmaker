#!/usr/bin/env tsx
import { existsSync, mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { classifyModelLaneVerdict, type ModelLaneVerdict } from './model-lane-verdict.js';
import { probePlaywrightChromium } from '../_support/playwright-chromium.js';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-codegen-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];
const skipped: Result[] = [];
const configuredLiveProofModel = String(process.env.SOLOMON_LOCAL_CODING_MODEL ?? '').trim();

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

/**
 * A check that could not be exercised on this host. It is reported separately
 * and never counted as a pass — an unrun check is not a passing check.
 */
function skip(test: string, detail: string): void {
  skipped.push({ test, pass: false, detail });
  console.log(`  SKIP (UNVERIFIED ON THIS HOST) ${test}: ${detail}`);
}

/**
 * The model-generated lane needs a real local model. Resolve one from the live
 * Ollama tag list rather than assuming — if none is installed the check is
 * skipped, never faked.
 */
async function resolveLocalCodingModel(): Promise<string | null> {
  const url = process.env.SOLOMON_LOCAL_CODING_MODEL_URL ?? 'http://localhost:11434';
  let installed: string[];
  try {
    const response = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) return null;
    const body = (await response.json()) as { models?: Array<{ name?: string }> };
    installed = (body.models ?? []).map((entry) => String(entry.name ?? ''));
  } catch {
    return null;
  }
  const configured = configuredLiveProofModel;
  if (configured && installed.includes(configured)) return configured;
  // Exercise the coder PRODUCTION actually selects (RAM-fit + licence-gated), not a
  // general model: otherwise CDG-09 grades qwen3-general code and slanders the coder
  // lane it never ran. Production auto-discovery resolves this same selectedCodegenModel.
  try {
    const { getSovereignOllamaReadiness } = await import('../../server/src/runtime/sovereign-ollama-orchestrator.js');
    const coder = (await getSovereignOllamaReadiness()).selectedCodegenModel;
    if (coder && installed.includes(coder)) return coder;
  } catch { /* fall through to the last-resort general model */ }
  return installed.find((name) => name.startsWith('qwen3:')) ?? null;
}

async function main(): Promise<void> {
  // The first cases deliberately grade the deterministic fallback. An inherited
  // model setting previously changed MODIFY into model generation and failed
  // CDG-03 solely because its expected truth was PARTIALLY_VALIDATED. Preserve
  // the operator's selected model for the separate, explicit CDG-09 live case.
  delete process.env.SOLOMON_LOCAL_CODING_MODEL;
  console.log('\n============================================================');
  console.log('  SOLOMON CODE GENERATION VALIDATION');
  console.log('============================================================\n');

  const [{ initDb }, { createTenant }, { insertFileCatalog }, { runGovernedCodeGeneration, listGovernedCodegenProjects }] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/storage/file-catalog.js'),
    import('../../server/src/runtime/codegen-core.js'),
  ]);

  initDb();
  createTenant('primary', 'Primary Codegen Tenant');
  createTenant('secondary', 'Secondary Codegen Tenant');

  const siteResult = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: 'Build a website landing page called Atlas Workshop for a precision manufacturing studio.',
    projectName: 'Atlas Workshop',
    promptOrigin: 'typed',
    surfaceOrigin: 'codegen',
  });
  // The static site is only TESTED once it opens in isolated Chromium (site opens, mobile menu,
  // contact-form validation). Where Playwright's pinned Chromium is not installed, the runtime must
  // fail CLOSED — never promote the site — and the Chromium half of CDG-01 is SKIPPED, not faked.
  const browserProbe = await probePlaywrightChromium();
  const browserCheckNames = ['browser_site_opens', 'browser_mobile_menu', 'browser_contact_form_validation'];
  const siteArtifactPackage = siteResult.inquirySourcePath === 'LOCAL_ONLY'
    && siteResult.project?.filePaths.includes('index.html')
    && siteResult.project?.filePaths.includes('styles.css')
    && siteResult.project?.filePaths.includes('script.js')
    && siteResult.project?.filePaths.includes('launch.bat')
    && siteResult.project?.filePaths.includes('launch.ps1')
    && siteResult.project?.filePaths.includes('deploy/cloudflare-pages.md')
    && siteResult.projectTwin?.domain === 'codegen'
    && siteResult.projectTwin.buildTree.nodes.some((entry) => entry.id === 'validation')
    && typeof siteResult.projectTwin.auditLink.snapshotPath === 'string'
    && existsSync(siteResult.projectTwin.auditLink.snapshotPath)
    && siteResult.inquiryPipeline.stages.map((stage) => stage.stage).join('>') === 'INQUIRY_INTAKE>GOVERNANCE_PASS>UPLOADED_CONTEXT_VALIDATED>ANSWER_RETURNED';
  if (browserProbe.available) {
    check(
      'CDG-01 create project returns a governed tested artifact package with explicit untested boundaries',
      siteResult.outputTruth === 'TESTED' && Boolean(siteArtifactPackage),
      `truth=${siteResult.outputTruth} path=${siteResult.inquirySourcePath} twin=${siteResult.projectTwin?.twinId ?? 'missing'}`,
    );
  } else {
    const browserChecks = siteResult.validationChecks.filter((entry) => browserCheckNames.includes(entry.name));
    const otherChecks = siteResult.validationChecks.filter((entry) => !browserCheckNames.includes(entry.name));
    check(
      'CDG-01 without Chromium the site package is built but fails CLOSED (never promoted to TESTED, no preview exposed)',
      siteResult.outputTruth === 'PARTIALLY_VALIDATED'
        && Boolean(siteArtifactPackage)
        && browserChecks.length === browserCheckNames.length
        && browserChecks.every((entry) => !entry.passed && entry.detail.startsWith('Browser verification failed'))
        && otherChecks.length > 0 && otherChecks.every((entry) => entry.passed)
        && siteResult.previewStatus === 'FAILED'
        && siteResult.completionBlockedUntilPreview === true,
      `truth=${siteResult.outputTruth} preview=${siteResult.previewStatus} failedChecks=${siteResult.validationChecks.filter((entry) => !entry.passed).map((entry) => entry.name).join(',')}`,
    );
    skip('CDG-01 static site opens, menu and form verified in isolated Chromium (TESTED)', browserProbe.reason);
  }

  const cliResult = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: 'Create a node command line tool called Atlas Reporter that prints a governed nightly summary.',
    promptOrigin: 'typed',
    surfaceOrigin: 'advanced_workspace',
  });
  check(
    'CDG-02 generic prompt-echo fallback is never promoted to tested implementation',
    cliResult.outputTruth === 'PARTIALLY_VALIDATED'
      && cliResult.validationChecks.some((entry) => entry.name === 'node_tests' && entry.passed)
      && cliResult.validationChecks.some((entry) => entry.name === 'generated_execution_containment' && entry.passed)
      && cliResult.validationChecks.some((entry) => entry.name === 'request_not_prompt_echo' && !entry.passed)
      && cliResult.blockedReasonCodes?.includes('CODEGEN_REQUEST_IMPLEMENTATION_UNAVAILABLE')
      && cliResult.project?.filePaths.includes('test/basic.test.js'),
    `truth=${cliResult.outputTruth} checks=${cliResult.validationChecks.map((entry) => entry.name).join(',')}`,
  );

  const fullStackResult = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: 'Build a complete full-stack web application called Atlas Operations with a browser UI, CRUD API, and persistent local data store.',
    promptOrigin: 'typed',
    surfaceOrigin: 'codegen',
  });
  check(
    'CDG-02B full-stack generation produces and launches a tested multi-file program',
    fullStackResult.project?.projectType === 'full_stack_app'
      && fullStackResult.outputTruth === 'TESTED'
      && ['src/domain.js', 'src/store.js', 'src/app.js', 'src/server.js', 'public/index.html', 'public/app.js', 'test/domain.test.js', 'test/http.test.js']
        .every((filePath) => fullStackResult.project?.filePaths.includes(filePath))
      && fullStackResult.validationChecks.some((entry) => entry.name === 'full_stack_tests' && entry.passed)
      && fullStackResult.validationChecks.some((entry) => entry.name === 'controlled_local_run' && entry.passed)
      && fullStackResult.launcherProof?.launcherExecuted === true,
    `type=${fullStackResult.project?.projectType ?? 'missing'} truth=${fullStackResult.outputTruth} launch=${fullStackResult.launcherProof?.launcherExecutionStatus ?? 'missing'}`,
  );

  const modified = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: 'Update Atlas Reporter to mention the overnight readiness score.',
    projectId: cliResult.project?.projectId,
    promptOrigin: 'voice',
    surfaceOrigin: 'codegen',
  });
  check(
    'CDG-03 existing project modification stays inside the governed codegen path',
    modified.requestMode === 'MODIFY'
      && modified.project?.projectId === cliResult.project?.projectId
      && modified.outputTruth === 'PARTIALLY_VALIDATED',
    `mode=${modified.requestMode} project=${modified.project?.projectId ?? 'missing'}`,
  );

  let ownershipBlocked = false;
  try {
    await runGovernedCodeGeneration({
      tenantId: 'primary',
      userId: 'builder-b',
      prompt: 'Try to modify another user project without ownership.',
      projectId: cliResult.project?.projectId,
      promptOrigin: 'typed',
      surfaceOrigin: 'codegen',
    });
  } catch (error) {
    ownershipBlocked = error instanceof Error && error.message.includes('does not belong to user');
  }
  check(
    'CDG-04 code generation blocks cross-user project modification',
    ownershipBlocked,
    `blocked=${ownershipBlocked}`,
  );

  const uploadedAt = new Date().toISOString();
  insertFileCatalog({
    id: 'codegen-upload-1',
    tenantId: 'primary',
    userId: 'builder-a',
    filename: 'requirements.txt',
    storedPath: join(runtimeRoot, 'data', 'uploads', 'requirements.txt'),
    extension: '.txt',
    mimeType: 'text/plain',
    sizeBytes: 128,
    sha256: 'codegen-upload-1-sha',
    uploadedAt,
    updatedAt: uploadedAt,
    ingestionStatus: 'EXTRACTED',
    extractedText: 'Use a measurement dashboard layout with a validation checklist.',
    extractedSummary: 'UI and validation requirements',
    parseNotes: 'text extracted',
    parserVersion: 'test-codegen-v1',
    structuredMetadata: null,
    tags: ['codegen-test'],
  });
  const uploadBound = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: 'Use the uploaded file to build a website for Atlas QA Station.',
    promptOrigin: 'typed',
    surfaceOrigin: 'codegen',
  });
  check(
    'CDG-05 uploaded material influences code generation only through governed validated ingestion',
    uploadBound.inquirySourcePath === 'LOCAL_PLUS_UPLOAD'
      && uploadBound.usedUploadedContext === true
      && uploadBound.requirements.some((line) => line.includes('Respect validated uploaded context')),
    `path=${uploadBound.inquirySourcePath} used=${uploadBound.usedUploadedContext}`,
  );

  // CDG-06 verifies that governed online research fails closed when the network posture
  // does not allow outbound reach. Since the single-source-of-truth posture commit, the
  // empty-env default is STANDARD (internet-on owner build), so this check must set the
  // restrictive posture EXPLICITLY (the SOLOMON_SAFE_LOCAL opt-out) rather than relying on
  // a SAFE_LOCAL default that no longer exists, then prove the block, then restore.
  const priorSafeLocal = process.env.SOLOMON_SAFE_LOCAL;
  process.env.SOLOMON_SAFE_LOCAL = '1';
  let onlineBlocked = false;
  try {
    await runGovernedCodeGeneration({
      tenantId: 'primary',
      userId: 'builder-a',
      prompt: 'Build a node CLI from the latest docs and recent release notes for a package manager helper.',
      promptOrigin: 'typed',
      surfaceOrigin: 'codegen',
    });
  } catch (error) {
    onlineBlocked = error instanceof Error && error.message.includes('Governed online research is blocked');
  } finally {
    if (priorSafeLocal === undefined) delete process.env.SOLOMON_SAFE_LOCAL;
    else process.env.SOLOMON_SAFE_LOCAL = priorSafeLocal;
  }
  check(
    'CDG-06 governed online research blocks fail closed when internet mode does not allow it',
    onlineBlocked,
    `blocked=${onlineBlocked}`,
  );

  const primaryProjects = listGovernedCodegenProjects('primary', 'builder-a');
  const otherUserProjects = listGovernedCodegenProjects('primary', 'builder-b');
  const otherTenantProjects = listGovernedCodegenProjects('secondary', 'builder-a');
  check(
    'CDG-07 project listings stay scoped to the owning user and tenant',
    primaryProjects.length >= 3
      && otherUserProjects.length === 0
      && otherTenantProjects.length === 0,
    `primary=${primaryProjects.length} otherUser=${otherUserProjects.length} otherTenant=${otherTenantProjects.length}`,
  );

  // CDG-08 / CDG-09 exist because codegen used to have exactly one lane: a
  // hardcoded template that interpolated the prompt into buildMessage(). These
  // pin the two halves of the contract — the template survives as a labelled
  // fallback, and a configured local model actually writes the source.
  const fibonacciPrompt = 'Create a node command line tool called Fib Reporter that prints the first ten Fibonacci numbers.';

  delete process.env.SOLOMON_LOCAL_CODING_MODEL;
  const fallback = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: fibonacciPrompt,
    promptOrigin: 'typed',
    surfaceOrigin: 'codegen',
  });
  const fallbackSource = readFileSync(join(fallback.project!.rootPath, 'src', 'index.js'), 'utf8');
  check(
    'CDG-08 template output is labelled a fallback and never presented as model generation',
    fallback.generationProvenance?.modelGenerated === false
      && fallback.generationProvenance?.modelAttempted === false
      && fallback.generationProvenance?.providerId === 'codegen-builtin-template'
      && fallback.generationProvenance?.authority === 'DETERMINISTIC'
      && fallback.generationProvenance.reason.includes('NOT model-generated')
      && fallback.summary.includes('built-in template')
      && fallback.outputTruth === 'PARTIALLY_VALIDATED'
      && fallback.validationChecks.some((entry) => entry.name === 'request_not_prompt_echo' && !entry.passed)
      && fallback.blockedReasonCodes?.includes('CODEGEN_REQUEST_IMPLEMENTATION_UNAVAILABLE')
      && fallbackSource.includes('buildMessage'),
    `provenance=${fallback.generationProvenance?.providerId}/${fallback.generationProvenance?.modelGenerated} template=${fallbackSource.includes('buildMessage')}`,
  );

  // CDG-09 — the MODEL lane. Its verdict is a first-class, explicitly labelled
  // result kept SEPARATE from the template lane so a GREEN suite can never be
  // read as "model generation proven". On a model-capable host the lane is
  // exercised and its outcome asserted (PROVEN) or recorded as an explicit,
  // labelled DEFERRED/FAILED — it is never silently skipped.
  const localModel = await resolveLocalCodingModel();
  let modelLaneVerdict: ModelLaneVerdict = 'DEFERRED';
  let modelLaneProven = false;
  let modelLaneLabel = '';
  if (!localModel) {
    const classification = classifyModelLaneVerdict({ modelResolved: false });
    modelLaneVerdict = classification.verdict;
    modelLaneLabel = classification.label;
    console.log(`  MODEL LANE DEFERRED (NOT PROVEN) CDG-09: ${classification.label}`);
  } else {
    process.env.SOLOMON_LOCAL_CODING_MODEL = localModel;
    const previousModelTimeout = process.env.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS;
    const previousNumPredict = process.env.SOLOMON_LOCAL_CODING_NUM_PREDICT;
    // This is a model-conformance proof, not the interactive voice latency
    // path. A cold sovereign model can be slower after the aggregate suite has
    // exercised the render engines, so give the real model one bounded minute
    // and cap its output to the small CLI artifact this assertion needs.
    process.env.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS = '60000';
    process.env.SOLOMON_LOCAL_CODING_NUM_PREDICT = '768';
    let generated: Awaited<ReturnType<typeof runGovernedCodeGeneration>>;
    try {
      generated = await runGovernedCodeGeneration({
        tenantId: 'primary',
        userId: 'builder-a',
        prompt: fibonacciPrompt,
        promptOrigin: 'typed',
        surfaceOrigin: 'codegen',
      });
    } finally {
      delete process.env.SOLOMON_LOCAL_CODING_MODEL;
      if (previousModelTimeout === undefined) delete process.env.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS;
      else process.env.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS = previousModelTimeout;
      if (previousNumPredict === undefined) delete process.env.SOLOMON_LOCAL_CODING_NUM_PREDICT;
      else process.env.SOLOMON_LOCAL_CODING_NUM_PREDICT = previousNumPredict;
    }
    const generatedSource = readFileSync(join(generated.project!.rootPath, 'src', 'index.js'), 'utf8');
    const classification = classifyModelLaneVerdict({
      modelResolved: true,
      provenance: generated.generationProvenance,
      outputTruth: generated.outputTruth,
    });
    // A kept "model" artifact that still carries the template's prompt-echo marker
    // is a contract violation regardless of the provenance flags.
    const templateMarkerLeaked = generatedSource.includes('buildMessage') || generatedSource.includes(fibonacciPrompt);
    const verdict: ModelLaneVerdict = classification.verdict === 'PROVEN' && templateMarkerLeaked
      ? 'FAILED'
      : classification.verdict;
    modelLaneVerdict = verdict;
    modelLaneLabel = classification.label;
    const detail = `model=${localModel} provenance=${generated.generationProvenance?.providerId}/${generated.generationProvenance?.modelGenerated} truth=${generated.outputTruth} verdict=${verdict}`;
    if (verdict === 'PROVEN') {
      modelLaneProven = true;
      check('CDG-09 a configured local model writes the emitted source instead of the template', true, detail);
    } else if (verdict === 'FAILED') {
      check('CDG-09 model-lane contract violation', false, `${classification.label} | ${detail}`);
    } else {
      console.log(`  MODEL LANE DEFERRED (NOT PROVEN) CDG-09: ${classification.label} | ${detail}`);
    }
  }

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  CODE GENERATION: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED | ${skipped.length} SKIPPED (UNVERIFIED)`);
  console.log(`  TEMPLATE LANE: PROVEN (CDG-08)  |  MODEL LANE: ${modelLaneVerdict}`);
  console.log(
    modelLaneProven
      ? '  MODEL GENERATION PROVEN on this host (MODEL LANE: PROVEN).'
      : `  MODEL GENERATION NOT PROVEN by this suite — a GREEN result proves the TEMPLATE lane only (${modelLaneLabel}).`,
  );
  console.log('============================================================\n');
  if (failed > 0) process.exit(1);
  // Exit 2 = SKIP: every check that ran passed, but a prerequisite-dependent check could not be
  // exercised here, so the suite must not be counted as a full PASS.
  if (skipped.length > 0) {
    console.log(`  SKIPPED (not run on this host): ${skipped.map((entry) => `${entry.test} — ${entry.detail}`).join('; ')}`);
    process.exit(2);
  }
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
