/**
 * CODEGEN FLAGSHIP FUNCTIONAL SUITE
 *
 * The block that used to sit here read app/src/dashboard/codegenFlagshipWorkflow.ts
 * and asserted that ten substrings appeared in it. That file is a one-line literal
 * which SolomonDashboardContent.tsx imports and discards (`void CODEGEN_FLAGSHIP_WORKFLOW;`),
 * so the check could not fail for any reason connected to CodeGen working. It has
 * been removed rather than kept alongside the real assertions, because a marker
 * scan sitting next to genuine coverage lends the marker scan credibility it has
 * not earned. Everything below drives runGovernedCodeGeneration for real.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { probePlaywrightChromium } from '../_support/playwright-chromium.js';

// Resolve repo files from THIS test's location, not the spawn cwd — run-all spawns suites from
// server/, where a bare 'app/src/...' path (process.cwd()) does not exist. Anchoring here also
// means the read works from the repo root, from server/, and from a packaged runtime.
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-codegen-flagship-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

const previewStatusValues = ['GENERATED', 'PREVIEW_RUNNING', 'VALIDATED', 'FAILED', 'NOT_DEPLOYED'];
const BROWSER_CHECKS = ['browser_site_opens', 'browser_mobile_menu', 'browser_contact_form_validation'];

type StaticSiteOutcome = {
  outputTruth: string;
  previewStatus?: string;
  completionBlockedUntilPreview?: boolean;
  validationChecks: Array<{ name: string; passed: boolean; detail: string }>;
};

/**
 * Without a launchable Chromium the static site cannot be browser-verified, so the runtime must
 * refuse to promote it: PARTIALLY_VALIDATED, each browser check failed with the launch reason,
 * every non-browser check still passed, and no preview exposed as ready.
 */
function assertStaticSiteFailsClosedWithoutChromium(result: StaticSiteOutcome, label: string): void {
  assert.equal(result.outputTruth, 'PARTIALLY_VALIDATED', `${label} must not be promoted to TESTED without a browser check`);
  const browserChecks = result.validationChecks.filter((entry) => BROWSER_CHECKS.includes(entry.name));
  assert.equal(browserChecks.length, BROWSER_CHECKS.length, `${label} must still report every required browser check`);
  assert(browserChecks.every((entry) => !entry.passed && entry.detail.startsWith('Browser verification failed')), `${label} browser checks must fail with the launch reason`);
  const otherChecks = result.validationChecks.filter((entry) => !BROWSER_CHECKS.includes(entry.name));
  assert(otherChecks.length > 0 && otherChecks.every((entry) => entry.passed), `${label} non-browser checks must all pass: ${otherChecks.filter((entry) => !entry.passed).map((entry) => entry.name).join(',')}`);
  assert.equal(result.previewStatus, 'FAILED', `${label} must not expose a ready preview without browser verification`);
  assert.equal(result.completionBlockedUntilPreview, true, `${label} completion must stay blocked until the preview is browser-verified`);
}

async function main(): Promise<void> {
  const [{ initDb }, { createTenant }, { runGovernedCodeGeneration, resolveGovernedCodegenPreviewFile }] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/codegen-core.js'),
  ]);

  initDb();
  const browserProbe = await probePlaywrightChromium();
  if (!browserProbe.available) console.log(`NOTE: ${browserProbe.reason} — the static_site Chromium proof will be SKIPPED; its fail-closed behavior is asserted instead.`);
  createTenant('primary', 'Primary Flagship Tenant');
  createTenant('secondary', 'Secondary Flagship Tenant');

  const site = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: 'Build a website landing page called Flagship Atlas for a precision manufacturing studio.',
    projectName: 'Flagship Atlas',
    promptOrigin: 'typed',
    surfaceOrigin: 'codegen',
  });
  assert(site.project, 'static_site generation must return a project');
  assert(site.project.projectType === 'static_site', `expected static_site, got ${site.project.projectType}`);
  assert(site.project.filePaths.length > 0, 'static_site project must list files');
  const requiredPremiumFiles = ['brand-mark.svg', 'content/site-brief.json', 'experience/walkthrough.json', 'design-system.md', 'tools/preview-smoke.mjs'];
  assert(requiredPremiumFiles.every((file) => site.project?.filePaths.includes(file)), 'static_site must include the premium handoff and cinematic contract files');
  for (const rel of site.project.filePaths) {
    assert(existsSync(join(site.project.rootPath, rel)), `static_site file missing on disk: ${rel}`);
  }
  assert(site.validationChecks.some((entry) => entry.name === 'premium_static_quality_test' && entry.passed), 'static_site must execute the premium quality contract');
  assert(site.validationChecks.some((entry) => entry.name === 'controlled_local_preview' && entry.passed), 'static_site must execute the bounded HTTP preview');
  if (browserProbe.available) {
    assert(site.validationChecks.length > 0 && site.validationChecks.every((entry) => entry.passed), 'static_site validation checks must all pass');
    assert(site.outputTruth === 'TESTED', `static_site truth must derive from its executed quality and preview tests, got ${site.outputTruth}`);
    assert(site.validationChecks.some((entry) => entry.name === 'browser_site_opens' && entry.passed), 'static_site must open successfully in isolated Chromium');
    assert(site.validationChecks.some((entry) => entry.name === 'browser_mobile_menu' && entry.passed), 'static_site must prove its mobile menu interaction in Chromium');
    assert(site.validationChecks.some((entry) => entry.name === 'browser_contact_form_validation' && entry.passed), 'static_site must reject invalid form input and accept valid local input without outbound requests');
    assert.equal(site.previewStatus, 'PREVIEW_RUNNING', 'static_site must only expose a ready preview after required browser checks pass');
    assert.equal(site.completionBlockedUntilPreview, false, 'static_site completion must be unblocked only after preview behavior is verified');
  } else {
    assertStaticSiteFailsClosedWithoutChromium(site, 'static_site');
  }
  const siteHtml = readFileSync(join(site.project.rootPath, 'index.html'), 'utf8');
  assert(siteHtml.includes('data-premium-static-site="true"'), 'static_site HTML must carry the premium artifact marker');
  assert(/data-cinematic-experience[^>]+hidden/i.test(siteHtml), 'cinematic experience must remain hidden before verified media activation');
  const walkthrough = JSON.parse(readFileSync(join(site.project.rootPath, 'experience', 'walkthrough.json'), 'utf8')) as Record<string, any>;
  assert.deepEqual(walkthrough.output, { width: 3840, height: 2160, fps: 24, format: 'mp4' }, 'walkthrough peak contract must target 4K video');
  assert.equal(walkthrough.status, 'ASSET_REQUIRED', 'walkthrough must not claim an unrendered artifact is active');
  assert(typeof site.proofManifestPath === 'string' && existsSync(site.proofManifestPath), 'static_site proof manifest must exist');
  assert(typeof site.contentHash === 'string' && site.contentHash.length > 0, 'static_site content hash must exist');
  assert(typeof site.previewStatus === 'string' && previewStatusValues.includes(site.previewStatus), `static_site previewStatus out of contract: ${site.previewStatus}`);
  console.log(browserProbe.available ? 'CodeGen flagship static_site PASS' : 'CodeGen flagship static_site fail-closed PASS (Chromium proof SKIPPED)');

  const cli = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: 'Create a node command line tool called Flagship Reporter that prints a governed nightly summary.',
    promptOrigin: 'typed',
    surfaceOrigin: 'advanced_workspace',
  });
  assert(cli.project, 'node_cli generation must return a project');
  assert(cli.project.projectType === 'node_cli', `expected node_cli, got ${cli.project.projectType}`);
  assert(cli.project.filePaths.length > 0, 'node_cli project must list files');
  for (const rel of cli.project.filePaths) {
    assert(existsSync(join(cli.project.rootPath, rel)), `node_cli file missing on disk: ${rel}`);
  }
  assert(cli.outputTruth === 'PARTIALLY_VALIDATED', 'generic prompt-echo fallback must not be promoted to TESTED');
  assert(cli.validationChecks.some((entry) => entry.name === 'generated_execution_containment' && entry.passed), 'node_cli must prove filesystem, child-process, worker, and inherited-secret containment (and report the measured network status)');
  assert(cli.validationChecks.some((entry) => entry.name === 'generated_execution_containment' && /network (?:denied|NOT restricted|restriction UNVERIFIED)/.test(entry.detail)), 'node_cli containment must report the MEASURED network status, never assume it');
  assert(cli.validationChecks.some((entry) => entry.name === 'request_not_prompt_echo' && !entry.passed), 'generic fallback must disclose that it did not implement the requested behavior');
  assert(cli.blockedReasonCodes?.includes('CODEGEN_REQUEST_IMPLEMENTATION_UNAVAILABLE'), 'generic fallback must carry a machine-readable implementation hold');
  assert(typeof cli.proofManifestPath === 'string' && existsSync(cli.proofManifestPath), 'node_cli proof manifest must exist');
  assert(typeof cli.contentHash === 'string' && cli.contentHash.length > 0, 'node_cli content hash must exist');
  assert(typeof cli.previewStatus === 'string' && previewStatusValues.includes(cli.previewStatus), `node_cli previewStatus out of contract: ${cli.previewStatus}`);
  console.log('CodeGen flagship node_cli PASS');

  const random = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: 'Create a cryptographically secure random number generator between 10 and 999.',
    projectName: 'Flagship Secure Random',
    promptOrigin: 'voice',
    surfaceOrigin: 'codegen',
  });
  assert(random.project?.projectType === 'node_cli', 'random generator must be a governed Node CLI project');
  const randomSource = readFileSync(join(random.project.rootPath, 'src', 'index.js'), 'utf8');
  assert(randomSource.includes("from 'node:crypto'") && randomSource.includes('randomInt('), 'random generator must use Node cryptographic randomness');
  assert(!randomSource.includes('Math.random'), 'random generator must not silently use Math.random');
  const initialSamples = Array.from({ length: 64 }, () => Number(execFileSync(process.execPath, [join(random.project!.rootPath, 'src', 'index.js')], { encoding: 'utf8' }).trim()));
  assert(initialSamples.every((value) => Number.isSafeInteger(value) && value >= 10 && value <= 999), 'random generator samples must honor the requested inclusive range');
  assert(new Set(initialSamples).size > 1, 'random generator must not be a constant placeholder');
  const revisedRandom = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: 'Interrupt the prior plan and update the random number generator to use the inclusive range between 1000 and 2000 while preserving cryptographic randomness.',
    projectId: random.project.projectId,
    promptOrigin: 'voice',
    surfaceOrigin: 'codegen',
  });
  const revisedSamples = Array.from({ length: 32 }, () => Number(execFileSync(process.execPath, [join(random.project!.rootPath, 'src', 'index.js')], { encoding: 'utf8' }).trim()));
  assert(revisedSamples.every((value) => value >= 1000 && value <= 2000), 'interrupted RNG revision must honor the new requested range');
  assert(revisedRandom.contentHash !== random.contentHash, 'RNG revision must produce a different verified content hash');
  console.log('CodeGen flagship secure RNG create / interrupt / revise PASS');

  const fullStack = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: 'Build a complete full-stack web application called Flagship Operations with a browser UI, CRUD API, and persistent local data store.',
    projectName: 'Flagship Operations',
    promptOrigin: 'typed',
    surfaceOrigin: 'codegen',
  });
  assert(fullStack.project, 'full_stack_app generation must return a project');
  assert(fullStack.project.projectType === 'full_stack_app', `expected full_stack_app, got ${fullStack.project.projectType}`);
  const requiredFullStackFiles = [
    'src/domain.js',
    'src/store.js',
    'src/app.js',
    'src/server.js',
    'public/index.html',
    'public/app.js',
    'test/domain.test.js',
    'test/http.test.js',
  ];
  assert(requiredFullStackFiles.every((file) => fullStack.project?.filePaths.includes(file)), 'full_stack_app must include UI, API, persistence, domain, and test modules');
  assert(fullStack.outputTruth === 'TESTED', `full_stack_app truth must derive from tests, got ${fullStack.outputTruth}`);
  assert(fullStack.validationChecks.some((entry) => entry.name === 'full_stack_tests' && entry.passed), 'full_stack_app must pass unit and HTTP integration tests');
  assert(fullStack.validationChecks.some((entry) => entry.name === 'controlled_local_run' && entry.passed), 'full_stack_app must pass the controlled HTTP launch probe');
  assert(fullStack.launcherProof?.launcherExecuted === true, 'full_stack_app launch proof must be executed');
  assert(fullStack.launcherProof?.launcherExecutionDetail.includes('health plus CRUD HTTP probes'), 'full_stack_app launch proof must describe the HTTP contract exercised');
  assert(!fullStack.project.filePaths.includes('node_modules'), 'full_stack_app must not install dependencies during generation');
  console.log('CodeGen flagship full_stack_app PASS');

  const modified = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: 'Update Flagship Reporter to mention the overnight readiness score.',
    projectId: cli.project.projectId,
    promptOrigin: 'voice',
    surfaceOrigin: 'codegen',
  });
  assert(modified.requestMode === 'MODIFY', `expected MODIFY, got ${modified.requestMode}`);
  assert(modified.project?.projectId === cli.project.projectId, 'MODIFY must update the existing project');
  console.log('CodeGen flagship MODIFY PASS');

  const modifiedSite = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: 'Interrupt the prior website direction, change the accent color to amber, and add a case studies section without inventing any client claims.',
    projectId: site.project.projectId,
    promptOrigin: 'voice',
    surfaceOrigin: 'codegen',
  });
  const modifiedSiteHtml = readFileSync(join(site.project.rootPath, 'index.html'), 'utf8');
  const modifiedSiteCss = readFileSync(join(site.project.rootPath, 'styles.css'), 'utf8');
  assert(modifiedSiteHtml.includes('id="case-studies"'), 'website revision must add the requested case-studies section');
  assert(modifiedSiteHtml.includes('Evidence required before publishing claims'), 'new section must retain its evidence boundary');
  assert(/--accent\s*:\s*#e6b65c/i.test(modifiedSiteCss), 'website revision must apply the requested amber accent token');
  assert(modifiedSite.contentHash !== site.contentHash, 'website revision must produce a different verified content hash');
  if (browserProbe.available) {
    assert.equal(modifiedSite.outputTruth, 'TESTED', 'website revision must restore its verified checkpoint before retry/fallback and finish fully tested');
  } else {
    assertStaticSiteFailsClosedWithoutChromium(modifiedSite, 'website revision');
  }
  assert.equal(modifiedSite.project?.projectName, site.project.projectName, 'website revision must preserve its identity unless the operator explicitly renames it');
  console.log(browserProbe.available ? 'CodeGen flagship website interrupt / targeted revise PASS' : 'CodeGen flagship website interrupt / targeted revise PASS (fail-closed without Chromium; Chromium proof SKIPPED)');

  const modifiedFullStack = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: 'Update Flagship Operations to track active and completed operational work while preserving the existing API and persistence boundaries.',
    projectId: fullStack.project.projectId,
    promptOrigin: 'voice',
    surfaceOrigin: 'codegen',
  });
  assert(modifiedFullStack.requestMode === 'MODIFY', `expected full-stack MODIFY, got ${modifiedFullStack.requestMode}`);
  assert(modifiedFullStack.project?.projectId === fullStack.project.projectId, 'full-stack MODIFY must preserve project identity');
  assert(modifiedFullStack.outputTruth === 'TESTED', 'full-stack MODIFY must rerun and pass the test/launch loop');
  assert(modifiedFullStack.contentHash !== fullStack.contentHash, 'full-stack MODIFY must produce a new content hash');
  console.log('CodeGen flagship full_stack_app MODIFY PASS');

  const previewFile = resolveGovernedCodegenPreviewFile({
    tenantId: 'primary',
    userId: 'builder-a',
    projectId: site.project.projectId,
    requestedPath: 'index.html',
  });
  assert(existsSync(previewFile), 'preview resolution must return an existing file');
  const nestedPreviewFile = resolveGovernedCodegenPreviewFile({
    tenantId: 'primary',
    userId: 'builder-a',
    projectId: site.project.projectId,
    requestedPath: 'experience/walkthrough.json',
  });
  assert(existsSync(nestedPreviewFile), 'preview resolution must support governed nested artifact inspection');
  const fullStackPreviewFile = resolveGovernedCodegenPreviewFile({
    tenantId: 'primary',
    userId: 'builder-a',
    projectId: fullStack.project.projectId,
    requestedPath: 'public/index.html',
  });
  assert(existsSync(fullStackPreviewFile), 'full-stack browser entrypoint must resolve through the governed preview boundary');

  assert.throws(
    () => resolveGovernedCodegenPreviewFile({
      tenantId: 'secondary',
      userId: 'builder-a',
      projectId: site.project!.projectId,
    }),
    'preview resolution must reject cross-tenant access',
  );
  assert.throws(
    () => resolveGovernedCodegenPreviewFile({
      tenantId: 'primary',
      userId: 'builder-b',
      projectId: site.project!.projectId,
    }),
    'preview resolution must reject cross-user access',
  );
  assert.throws(
    () => resolveGovernedCodegenPreviewFile({
      tenantId: 'primary',
      userId: 'builder-a',
      projectId: site.project!.projectId,
      requestedPath: '../../../../etc/passwd',
    }),
    'preview resolution must reject path traversal',
  );
  console.log('CodeGen flagship preview boundary PASS');

  const codegenSurface = readFileSync(join(REPO_ROOT, 'app', 'src', 'components', 'CodegenTwinSurface.tsx'), 'utf8');
  assert(codegenSurface.includes('codegen-live-website-preview') && codegenSurface.includes('srcDoc={previewHtml}'), 'CodeGen must render the actual generated website inside Solomon');
  assert(codegenSurface.includes("['desktop', 'tablet', 'mobile'] as const"), 'CodeGen website preview must expose responsive viewport choices');
  // The UNTRUSTED captured original (_original.html) must render under an effective default-src 'none'
  // CSP so its raw markup + injected <base> cannot make the renderer fetch trackers or private targets
  // (SSRF) — the trusted generated preview is unaffected.
  assert(codegenSurface.includes('withRestrictiveCsp(originalHtml)') && codegenSurface.includes("default-src 'none'"),
    'the captured original must render under an effective default-src none CSP (no network subresource loads), not raw');
  console.log('CodeGen flagship graphical preview PASS');

  // commitDisabledUnlessConfirmed / pushDisabledUnlessConfirmed / autoRunDisabled,
  // asserted against the artifact on disk instead of against a UI literal: an
  // unconfirmed generation must leave no repository behind to have committed to,
  // and no install/build residue from a command the operator never approved.
  for (const project of [site.project, cli.project, fullStack.project]) {
    assert(!existsSync(join(project.rootPath, '.git')), `generation must not initialize a repository: ${project.rootPath}`);
    assert(!existsSync(join(project.rootPath, 'node_modules')), `generation must not auto-install dependencies: ${project.rootPath}`);
  }
  console.log('CodeGen flagship no-auto-commit / no-auto-run PASS');

  // "Generated code is never represented as deployed software" needs no separate
  // check here: CodegenPreviewStatus has no deployed member at all, and the
  // previewStatus assertions above already pin each result inside that union. A
  // `previewStatus !== 'DEPLOYED'` guard would be a tautology the compiler rejects
  // — the same kind of unfailable assertion this suite was rewritten to remove.

  // MODEL-LANE SCOPE. This suite exercises the deterministic TEMPLATE lanes (no
  // local coding model is configured here), so it proves the template lanes only.
  // Pin that explicitly: a flagship PASS must NEVER be read as "model generation
  // proven". If a model artifact were ever mislabelled here, this would fail.
  for (const created of [site, cli, random, fullStack]) {
    assert.equal(
      created.generationProvenance?.modelGenerated,
      false,
      `flagship exercises the template lane; ${created.project?.projectType} must not report model-generated provenance`,
    );
  }
  console.log('CodeGen flagship TEMPLATE-lane scope PASS (model generation is proven separately, not by this suite)');

  if (!browserProbe.available) {
    // Exit 2 = SKIP: everything that ran passed, but the static site's Chromium proof (site opens,
    // mobile menu, contact form) could not run here, so this suite must not be counted as a PASS.
    console.log(`CodeGen flagship functional SKIPPED (not a PASS): the isolated-Chromium half of the static_site proof did not run — ${browserProbe.reason}. Every other assertion passed, and the site was proven to fail CLOSED (PARTIALLY_VALIDATED, preview FAILED) without it.`);
    process.exit(2);
  }
  console.log('CodeGen flagship functional PASS');
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
