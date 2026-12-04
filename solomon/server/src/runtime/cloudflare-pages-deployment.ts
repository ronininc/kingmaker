import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { getCodegenProjectsDir } from '../utils/runtime-paths.js';
import { openPane, pushFrame, settlePane } from './evidence-feed.js';
import { MissionActionLedgerRuntime } from './mission-action-ledger-runtime.js';

export interface CloudflarePagesProject {
  name: string;
  domains: string[];
  gitProvider: string;
  lastModified: string;
}

export interface CloudflarePagesReadiness {
  connected: boolean;
  executable: string | null;
  accountLabel: string | null;
  projects: CloudflarePagesProject[];
  reason: string;
}

const WRANGLER_CANDIDATES = [
  process.env.SOLOMON_WRANGLER_PATH,
  '/opt/homebrew/bin/wrangler',
  '/usr/local/bin/wrangler',
].filter((value): value is string => Boolean(value));

function wranglerPath(): string | null {
  return WRANGLER_CANDIDATES.find((candidate) => existsSync(candidate)) ?? null;
}

function runWrangler(args: string[], cwd = process.cwd(), timeout = 30_000): string {
  const executable = wranglerPath();
  if (!executable) throw new Error('CLOUDFLARE_WRANGLER_NOT_INSTALLED');
  return execFileSync(executable, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout,
    env: { ...process.env, NO_COLOR: '1', CI: '1' },
  });
}

function parseProjects(raw: string): CloudflarePagesProject[] {
  const parsed = JSON.parse(raw) as Array<Record<string, unknown>>;
  return parsed.map((entry) => ({
    name: String(entry['Project Name'] ?? ''),
    domains: String(entry['Project Domains'] ?? '').split(',').map((item) => item.trim()).filter(Boolean),
    gitProvider: String(entry['Git Provider'] ?? ''),
    lastModified: String(entry['Last Modified'] ?? ''),
  })).filter((entry) => entry.name);
}

export function getCloudflarePagesReadiness(): CloudflarePagesReadiness {
  const executable = wranglerPath();
  if (!executable) return { connected:false, executable:null, accountLabel:null, projects:[], reason:'Wrangler 4.x is not installed on this worker.' };
  try {
    const projects = parseProjects(runWrangler(['pages', 'project', 'list', '--json']));
    return { connected:true, executable, accountLabel:'Wrangler operator OAuth', projects, reason:'Cloudflare Pages is connected through the operator-owned local Wrangler profile.' };
  } catch (error) {
    return { connected:false, executable, accountLabel:null, projects:[], reason:error instanceof Error ? error.message.slice(0,300) : 'Cloudflare authentication could not be verified.' };
  }
}

function safeProjectRoot(tenantId: string, projectId: string): string {
  if (!/^[a-zA-Z0-9._:-]{3,160}$/.test(projectId)) throw new Error('INVALID_CODEGEN_PROJECT_ID');
  const tenantRoot = realpathSync(resolve(getCodegenProjectsDir(), tenantId));
  const candidate = realpathSync(resolve(tenantRoot, projectId));
  if (relative(tenantRoot, candidate).startsWith('..')) throw new Error('PROJECT_OUTSIDE_TENANT_ROOT');
  return candidate;
}

function proofFor(root: string): { contentHash: string; outputTruth: string; projectType: string; filePaths: string[] } {
  const path = join(root, 'solomon-codegen-proof.json');
  if (!existsSync(path)) throw new Error('CODEGEN_PROOF_MANIFEST_REQUIRED');
  const proof = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  return {
    contentHash:String(proof.contentHash ?? ''), outputTruth:String(proof.outputTruth ?? ''),
    projectType:String(proof.projectType ?? ''),
    filePaths:Array.isArray(proof.filePaths) ? proof.filePaths.map(String) : [],
  };
}

const PUBLIC_SITE_EXTENSIONS = new Set([
  '.html','.htm','.css','.js','.mjs','.json','.xml','.txt','.svg','.png','.jpg','.jpeg',
  '.gif','.webp','.avif','.ico','.woff','.woff2','.ttf','.otf','.wasm','.map','.mp4','.webm',
  '.mp3','.wav','.ogg','.pdf',
]);
// `_original.html` is the UNTRUSTED third-party snapshot captured during a branded rebuild, kept for
// the side-by-side preview only. It must NEVER be published: served as active same-origin HTML it would
// run the source page's inline/external scripts and forms under the operator's deployed origin.
const PRIVATE_DEPLOY_NAMES = /(^|\/)(\.env(?:\.|$)|_original\.html$|solomon-codegen(?:-proof)?\.json$|package(?:-lock)?\.json$|readme\.md$|validation-report\.md$|launch(?:-dev)?\.(?:bat|ps1)$|tools\/)/i;

/** Compute the public-only upload MANIFEST without copying any bytes: the exact
 * set of project files that would be uploaded. This is the same private-file
 * filter stagePublicSite applies, factored out so a governed connector pipe can
 * PREPARE a deployment in memory (fs stat only — no network, no staging) and so
 * the two paths can never disagree about what counts as public. Throws the same
 * CLOUDFLARE_PUBLIC_INDEX_REQUIRED a stage would when no index.html survives. */
function planPublicSiteFiles(root: string, filePaths: string[]): string[] {
  const accepted: string[] = [];
  const seen = new Set<string>();
  for (const requested of filePaths) {
    const normalized = requested.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!normalized || normalized.includes('..') || PRIVATE_DEPLOY_NAMES.test(normalized)) continue;
    const extension = normalized.includes('.') ? `.${normalized.split('.').at(-1)?.toLowerCase()}` : '';
    if (!PUBLIC_SITE_EXTENSIONS.has(extension)) continue;
    const source = resolve(root, normalized);
    if (relative(root, source).startsWith('..') || !existsSync(source)) continue;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    accepted.push(normalized);
  }
  if (!accepted.includes('index.html')) throw new Error('CLOUDFLARE_PUBLIC_INDEX_REQUIRED');
  return accepted;
}

/** Build a public-only upload tree. A generated project is a build bundle, not all
 * of it is a website; proof, launch, environment and validation files must never
 * become public merely because the operator approved hosting the site. */
function stagePublicSite(root: string, filePaths: string[]): string {
  const publicFiles = planPublicSiteFiles(root, filePaths);
  const stage = mkdtempSync(join(tmpdir(), 'solomon-cloudflare-pages-'));
  for (const normalized of publicFiles) {
    const source = resolve(root, normalized);
    const destination = resolve(stage, normalized);
    if (relative(stage, destination).startsWith('..')) continue;
    mkdirSync(resolve(destination, '..'), { recursive:true });
    cpSync(source, destination, { dereference:false, errorOnExist:false });
  }
  return stage;
}

function pagesProjectName(value: string): string {
  const normalized = value.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0,58);
  if (!normalized) throw new Error('CLOUDFLARE_PROJECT_NAME_REQUIRED');
  return normalized;
}

export interface PreparedCloudflareDeployment {
  /** Normalized Cloudflare Pages project name the deployment targets. */
  target: string;
  /** The CodeGen project id whose validated bundle would be uploaded. */
  projectId: string;
  /** The validated content hash the deployment is pinned to. */
  contentHash: string;
  /** Normalized production/preview branch. */
  branch: string;
  /** The exact public files that would be uploaded (private files already filtered out). */
  publicFiles: string[];
  fileCount: number;
  /** The CodeGen proof's validation truth (VALIDATED/TESTED/PACKAGED/COMPILED). */
  outputTruth: string;
  projectType: string;
  commitMessage: string;
  /** The wrangler argv the operator-gated executor runs. The staged directory is
   * intentionally NOT included — no bytes are staged during planning; the live
   * upload (staging + this argv) stays inside deployCodegenProjectToCloudflare. */
  deployArgs: string[];
}

/**
 * IN-MEMORY, NO-NETWORK preparation of a Cloudflare Pages deployment from a
 * validated CodeGen project — the reusable core a governed connector pipe
 * consumes to turn a codegen_site artifact into a deployment plan.
 *
 * It re-runs the REAL artifact safety checks (project-type, content-hash binding,
 * validation truth) and the REAL public-file filter, then returns the governed
 * deployment plan. It NEVER stages bytes, NEVER queries Cloudflare readiness, and
 * NEVER invokes wrangler: the live upload stays operator-gated inside
 * deployCodegenProjectToCloudflare. Fail closed — a missing/mismatched hash, a
 * non-static project, an unvalidated artifact, or a bundle with no public
 * index.html all throw rather than returning a deployable plan.
 */
export function prepareCloudflareDeploymentFromCodegen(input: {
  tenantId: string;
  projectId: string;
  cloudflareProjectName: string;
  expectedContentHash: string;
  branch?: string;
}): PreparedCloudflareDeployment {
  const target = pagesProjectName(input.cloudflareProjectName);
  const expected = String(input.expectedContentHash ?? '').trim();
  if (!expected) throw new Error('CLOUDFLARE_EXPECTED_CONTENT_HASH_REQUIRED');
  const root = safeProjectRoot(input.tenantId, input.projectId);
  const proof = proofFor(root);
  if (proof.projectType !== 'static_site') throw new Error('CLOUDFLARE_PAGES_REQUIRES_STATIC_SITE');
  if (!proof.contentHash || proof.contentHash !== expected) throw new Error('CODEGEN_ARTIFACT_HASH_MISMATCH');
  if (!['VALIDATED', 'TESTED', 'PACKAGED', 'COMPILED'].includes(proof.outputTruth)) throw new Error('CODEGEN_ARTIFACT_NOT_VALIDATED');
  const publicFiles = planPublicSiteFiles(root, proof.filePaths);
  const branch = pagesProjectName(input.branch ?? 'main');
  const commitMessage = `Solomon governed deployment ${proof.contentHash.slice(0, 12)}`;
  const deployArgs = ['pages', 'deploy', '--project-name', target, '--branch', branch, '--commit-hash', proof.contentHash, '--commit-message', commitMessage];
  return { target, projectId: input.projectId, contentHash: proof.contentHash, branch, publicFiles, fileCount: publicFiles.length, outputTruth: proof.outputTruth, projectType: proof.projectType, commitMessage, deployArgs };
}

export function deployCodegenProjectToCloudflare(input: {
  tenantId: string;
  userId: string;
  projectId: string;
  cloudflareProjectName: string;
  expectedContentHash: string;
  operatorConfirmed: boolean;
  createProjectIfMissing?: boolean;
  branch?: string;
  sessionId?: string;
}) {
  const ledger = new MissionActionLedgerRuntime();
  const target = pagesProjectName(input.cloudflareProjectName);
  const request = `Deploy CodeGen project ${input.projectId} to Cloudflare Pages project ${target}.`;
  if (!input.operatorConfirmed) {
    const action = ledger.record({ tenantId:input.tenantId, kind:'deploy', adapterId:'cloudflare-pages', naturalLanguageRequest:request, state:'PROPOSED', reason:'Cloudflare deployment requires explicit operator confirmation bound to the current artifact hash.' });
    return { executed:false, state:'APPROVAL_REQUIRED', action, target, noAutoExecution:true };
  }

  const root = safeProjectRoot(input.tenantId, input.projectId);
  const proof = proofFor(root);
  if (proof.projectType !== 'static_site') throw new Error('CLOUDFLARE_PAGES_REQUIRES_STATIC_SITE');
  if (!proof.contentHash || proof.contentHash !== input.expectedContentHash) throw new Error('CODEGEN_ARTIFACT_HASH_MISMATCH');
  if (!['VALIDATED','TESTED','PACKAGED','COMPILED'].includes(proof.outputTruth)) throw new Error('CODEGEN_ARTIFACT_NOT_VALIDATED');

  const readiness = getCloudflarePagesReadiness();
  if (!readiness.connected) throw new Error(`CLOUDFLARE_NOT_READY: ${readiness.reason}`);
  const exists = readiness.projects.some((project) => project.name === target);
  if (!exists && !input.createProjectIfMissing) throw new Error('CLOUDFLARE_PROJECT_MISSING_CREATE_APPROVAL_REQUIRED');

  const paneId = `cloudflare:${target}:${Date.now().toString(36)}`;
  let stagedRoot: string | null = null;
  openPane({ paneId, kind:'RENDER', title:`Live Cloudflare deployment · ${target}`, sessionId:input.sessionId });
  pushFrame(paneId, 'Verifying the approved artifact hash.', { projectId:input.projectId, contentHash:proof.contentHash, provider:'cloudflare-pages' });
  try {
    if (!exists) {
      pushFrame(paneId, 'Creating the approved Cloudflare Pages project.', { projectName:target });
      runWrangler(['pages','project','create',target,'--production-branch','main'], root, 60_000);
    }
    const branch = pagesProjectName(input.branch ?? 'main');
    stagedRoot = stagePublicSite(root, proof.filePaths);
    pushFrame(paneId, 'Uploading the validated site to Cloudflare Pages.', { projectName:target, branch });
    const stdout = runWrangler(['pages','deploy',stagedRoot,'--project-name',target,'--branch',branch,'--commit-hash',proof.contentHash,'--commit-message',`Solomon governed deployment ${proof.contentHash.slice(0,12)}`], root, 180_000);
    const urls = [...stdout.matchAll(/https:\/\/[^\s]+\.pages\.dev\/?/g)].map((match) => match[0]);
    const deploymentUrl = urls.at(-1) ?? readiness.projects.find((project) => project.name === target)?.domains.map((domain) => `https://${domain}`)[0] ?? null;
    pushFrame(paneId, 'Cloudflare accepted the deployment. Verifying the live endpoint.', { deploymentUrl, contentHash:proof.contentHash });
    if (!deploymentUrl) throw new Error('CLOUDFLARE_DEPLOYMENT_URL_MISSING');
    const action = ledger.record({ tenantId:input.tenantId, kind:'deploy', adapterId:'cloudflare-pages', naturalLanguageRequest:request, state:'EXECUTED', operatorConfirmed:true, result:'EXECUTED_OK', reason:`Cloudflare Pages returned ${deploymentUrl} for artifact ${proof.contentHash}.` });
    settlePane(paneId,'DONE','Cloudflare Pages deployment returned a live URL.');
    return { executed:true, state:'DEPLOYED', action, paneId, target, deploymentUrl, contentHash:proof.contentHash, noAutoExecution:true };
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0,500) : 'Cloudflare deployment failed.';
    pushFrame(paneId, 'Deployment stopped.', { reason });
    settlePane(paneId,'FAILED',reason);
    ledger.record({ tenantId:input.tenantId, kind:'deploy', adapterId:'cloudflare-pages', naturalLanguageRequest:request, state:'FAILED', operatorConfirmed:true, result:'EXECUTED_FAILED', reason });
    throw error;
  } finally {
    if (stagedRoot) rmSync(stagedRoot, { recursive:true, force:true });
  }
}
