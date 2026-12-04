import { spawnSync } from 'node:child_process';
import { createHash, createPublicKey, verify as verifyCryptographicSignature } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { platform } from 'node:os';
import type { CodingRequest, CodingResult } from './coding/coding-model-provider.js';
import { invokeProvider } from './coding/coding-model-provider.js';
import { createDefaultCodingRegistry } from './coding/coding-providers.js';
import { getSovereignOllamaReadiness } from './sovereign-ollama-orchestrator.js';
import { buildOsSandboxInvocation, detectOsSandbox } from './os-command-sandbox.js';
import { getDataRoot, getRuntimeRoot } from '../utils/runtime-paths.js';
import { generateId } from '../utils/ids.js';

/**
 * Governed source-level self build.
 *
 * Solomon may prepare and validate changes to its own source only inside a
 * detached Git worktree. A model never writes into the live checkout. Promotion
 * requires a clean checkout at the exact source commit and either explicit
 * local-owner confirmation or a Kingmaker signature. A Kingmaker runtime is
 * structurally unable to start or promote its own self-build run.
 */

export type SelfBuildAuthorityMode =
  | 'LOCAL_OWNER'
  | 'KINGMAKER_ONLY'
  | 'SELF_MODIFICATION_DISABLED';

export type SelfBuildLifecycle = 'CONSTRUCTION' | 'KINGMAKER_SEALED';

export type SelfBuildRunState =
  | 'PREPARING'
  | 'GENERATING'
  | 'VALIDATING'
  | 'WAITING_TO_RETRY'
  | 'CANDIDATE_VALIDATED'
  | 'STOP_REQUESTED'
  | 'STOPPED'
  | 'BLOCKED'
  | 'PROMOTED'
  | 'ROLLED_BACK';

export type SelfBuildValidationProfile =
  | 'server-build'
  | 'app-build'
  | 'codegen'
  | 'titan'
  | 'commerce'
  | 'self-build';

export interface SelfBuildValidationRecord {
  profile: SelfBuildValidationProfile;
  command: string;
  passed: boolean;
  exitCode: number | null;
  contained: boolean;
  durationMs: number;
  output: string;
}

export interface SelfBuildPassRecord {
  passNumber: number;
  startedAt: string;
  completedAt: string;
  providerId: string;
  providerAuthority: string;
  changedFiles: string[];
  patchSha256: string | null;
  validationPassed: boolean;
  validation: SelfBuildValidationRecord[];
  summary: string;
}

export interface SelfBuildRun {
  schemaVersion: 1;
  runId: string;
  tenantId: string;
  userId: string;
  objective: string;
  affectedFiles: string[];
  validationProfiles: SelfBuildValidationProfile[];
  authorityMode: SelfBuildAuthorityMode;
  sourceRoot: string;
  sourceCommit: string;
  workspacePath: string;
  state: SelfBuildRunState;
  stopRequested: boolean;
  passCount: number;
  consecutiveNoProgressPasses: number;
  createdAt: string;
  updatedAt: string;
  nextPassAt?: string;
  completionReason?: string;
  lastError?: string;
  patchSha256?: string;
  candidateFileHashes?: Record<string, string>;
  promotedAt?: string;
  rolledBackAt?: string;
  recentPasses: SelfBuildPassRecord[];
  auditTrail: string[];
  disclosure: string;
  /** Present only for an operator-authored first pass; never exposed by readiness. */
  pendingOperatorChanges?: Record<string, string>;
}

export interface StartSelfBuildRunRequest {
  tenantId: string;
  userId: string;
  objective: string;
  affectedFiles: string[];
  validationProfiles?: SelfBuildValidationProfile[];
  operatorChanges?: Record<string, string>;
}

export interface SelfBuildApproval {
  operatorConfirmed?: boolean;
  kingmakerSignatureBase64?: string;
}

interface ValidationCommand {
  command: string;
  args: string[];
}

const MAX_FILES = 12;
const MAX_SOURCE_BYTES_PER_FILE = 250_000;
const MAX_OPERATOR_CHANGE_BYTES = 1_000_000;
const activeWorkers = new Map<string, Promise<void>>();
const retryWakeups = new Map<string, () => void>();
let recoveryPerformed = false;

const PROTECTED_PATHS = new Set([
  'server/src/runtime/self-build-runtime.ts',
  'server/src/routes/self-build.ts',
  'server/src/runtime/account-auth.ts',
  'server/src/runtime/key-hierarchy.ts',
  'server/src/runtime/update-signer.ts',
  'server/src/runtime/runtime-update-payload.ts',
]);

const ALLOWED_PREFIXES = [
  'app/',
  'contracts/',
  'desktop/',
  'scripts/',
  'server/',
  'tests/',
];

const ALLOWED_ROOT_FILES = new Set([
  'package.json',
  'package-lock.json',
  'tsconfig.json',
]);

const VALIDATION_COMMANDS: Record<SelfBuildValidationProfile, ValidationCommand[]> = {
  'server-build': [{ command: 'npm', args: ['--prefix', 'server', 'run', 'build'] }],
  'app-build': [{ command: 'npm', args: ['--prefix', 'app', 'run', 'build'] }],
  codegen: [
    { command: 'npm', args: ['run', 'test:codegen-flagship-functional'] },
    { command: 'npm', args: ['run', 'test:codegen-bounded-passes'] },
  ],
  titan: [
    { command: 'npm', args: ['run', 'test:titan-media-production'] },
    { command: 'npm', args: ['run', 'test:titan-surfaces'] },
  ],
  commerce: [
    { command: 'npm', args: ['run', 'test:dropshipping-commerce-runtime'] },
    { command: 'npm', args: ['run', 'test:alibaba-dropshipping-operator'] },
    { command: 'npm', args: ['run', 'test:desktop-commerce-runtime'] },
  ],
  'self-build': [{ command: 'npm', args: ['run', 'test:self-build-runtime'] }],
};

function nowIso(): string {
  return new Date().toISOString();
}

function hashText(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function normalizedId(value: string): string {
  const normalized = value.trim().replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120);
  if (!normalized) throw new Error('FAIL_CLOSED: Self-build ownership identifier is empty.');
  return normalized;
}

function selfBuildRoot(): string {
  const root = join(getDataRoot(), 'self-build');
  mkdirSync(root, { recursive: true });
  return root;
}

function runsRoot(tenantId: string): string {
  const root = join(selfBuildRoot(), 'runs', normalizedId(tenantId));
  mkdirSync(root, { recursive: true });
  return root;
}

function workspacesRoot(): string {
  const configured = String(process.env.SOLOMON_SELF_BUILD_WORKSPACES_DIR ?? '').trim();
  const root = configured ? resolve(configured) : join(selfBuildRoot(), 'workspaces');
  mkdirSync(root, { recursive: true });
  return root;
}

function statePath(tenantId: string, runId: string): string {
  return join(runsRoot(tenantId), `${normalizedId(runId)}.json`);
}

function historyPath(tenantId: string, runId: string): string {
  return join(runsRoot(tenantId), `${normalizedId(runId)}.passes.jsonl`);
}

function persistRun(run: SelfBuildRun): void {
  run.updatedAt = nowIso();
  const path = statePath(run.tenantId, run.runId);
  const temporary = `${path}.next`;
  writeFileSync(temporary, `${JSON.stringify(run, null, 2)}\n`, 'utf8');
  renameSync(temporary, path);
}

function appendPass(run: SelfBuildRun, pass: SelfBuildPassRecord): void {
  appendFileSync(historyPath(run.tenantId, run.runId), `${JSON.stringify(pass)}\n`, 'utf8');
  run.recentPasses = [...run.recentPasses, pass].slice(-50);
}

function readRun(tenantId: string, runId: string): SelfBuildRun {
  const path = statePath(tenantId, runId);
  if (!existsSync(path)) throw new Error(`FAIL_CLOSED: Self-build run "${runId}" was not found.`);
  return JSON.parse(readFileSync(path, 'utf8')) as SelfBuildRun;
}

function assertOwnership(run: SelfBuildRun, tenantId: string, userId: string): void {
  if (run.tenantId !== tenantId || run.userId !== userId) {
    throw new Error('FAIL_CLOSED: Self-build run does not belong to this tenant and user.');
  }
}

export function resolveSelfBuildLifecycle(env: NodeJS.ProcessEnv = process.env): SelfBuildLifecycle {
  const configured = String(env.SOLOMON_SELF_BUILD_LIFECYCLE ?? 'CONSTRUCTION').trim().toUpperCase();
  if (configured === 'CONSTRUCTION' || configured === 'KINGMAKER_SEALED') return configured;
  throw new Error(`FAIL_CLOSED: Unsupported self-build lifecycle "${configured}".`);
}

export function resolveSelfBuildAuthorityMode(env: NodeJS.ProcessEnv = process.env): SelfBuildAuthorityMode {
  const lifecycle = resolveSelfBuildLifecycle(env);
  const identity = String(env.SOLOMON_RUNTIME_IDENTITY ?? 'SOLOMON').trim().toUpperCase();
  // Sealing is an explicit commissioning action. Merely cloning or naming a
  // runtime Kingmaker while the product is under construction does not lock the
  // founder out. Once commissioned, Kingmaker cannot modify itself and Solomon
  // accepts only a Kingmaker signature.
  if (lifecycle === 'KINGMAKER_SEALED' && identity === 'KINGMAKER') {
    return 'SELF_MODIFICATION_DISABLED';
  }
  if (lifecycle === 'KINGMAKER_SEALED') return 'KINGMAKER_ONLY';
  const configured = String(env.SOLOMON_SELF_BUILD_AUTHORITY_MODE ?? 'LOCAL_OWNER').trim().toUpperCase();
  if (configured === 'LOCAL_OWNER' || configured === 'KINGMAKER_ONLY' || configured === 'SELF_MODIFICATION_DISABLED') {
    return configured;
  }
  throw new Error(`FAIL_CLOSED: Unsupported self-build authority mode "${configured}".`);
}

function sourceRoot(): string {
  return realpathSync(resolve(String(process.env.SOLOMON_SELF_BUILD_REPO_ROOT ?? '').trim() || getRuntimeRoot()));
}

function runGit(root: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || `git exited ${result.status}`).trim();
    throw new Error(`FAIL_CLOSED: git ${args[0] ?? ''} failed: ${detail.slice(0, 2_000)}`);
  }
  return String(result.stdout ?? '').trim();
}

function assertCleanRepository(root: string): string {
  const inside = runGit(root, ['rev-parse', '--is-inside-work-tree']);
  if (inside !== 'true') throw new Error('FAIL_CLOSED: Self-build requires a Git worktree.');
  const status = runGit(root, ['status', '--porcelain=v1', '--untracked-files=normal']);
  if (status) {
    throw new Error('FAIL_CLOSED: Self-build requires a clean live checkout so promotion cannot overwrite concurrent work.');
  }
  return runGit(root, ['rev-parse', 'HEAD']);
}

function normalizeCandidatePath(value: string): string {
  const normalized = value.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized || normalized.includes('\0') || isAbsolute(normalized) || normalized.split('/').includes('..')) {
    throw new Error(`FAIL_CLOSED: Invalid self-build path "${value}".`);
  }
  if (!ALLOWED_ROOT_FILES.has(normalized) && !ALLOWED_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    throw new Error(`FAIL_CLOSED: Self-build path is outside the source allowlist: ${normalized}`);
  }
  if (normalized.includes('/node_modules/') || normalized.startsWith('node_modules/') || normalized.includes('/.git/')) {
    throw new Error(`FAIL_CLOSED: Dependency and Git internals are outside the self-build boundary: ${normalized}`);
  }
  return normalized;
}

function normalizeAffectedFiles(values: string[]): string[] {
  const files = [...new Set(values.map(normalizeCandidatePath))];
  if (files.length === 0) throw new Error('FAIL_CLOSED: Self-build requires at least one affected file.');
  if (files.length > MAX_FILES) throw new Error(`FAIL_CLOSED: A bounded self-build pass may alter at most ${MAX_FILES} files.`);
  return files;
}

function deriveValidationProfiles(
  files: string[],
  requested: SelfBuildValidationProfile[] | undefined,
): SelfBuildValidationProfile[] {
  const profiles = new Set<SelfBuildValidationProfile>(requested ?? []);
  for (const profile of profiles) {
    if (!(profile in VALIDATION_COMMANDS)) throw new Error(`FAIL_CLOSED: Unknown self-build validation profile "${profile}".`);
  }
  if (files.some((file) => file.startsWith('server/') || file.startsWith('contracts/'))) profiles.add('server-build');
  if (files.some((file) => file.startsWith('app/') || file.startsWith('contracts/'))) profiles.add('app-build');
  if (files.some((file) => /(?:^|\/)(?:codegen|coding)/i.test(file))) profiles.add('codegen');
  if (files.some((file) => /(?:^|\/)(?:titan|blender_titan)/i.test(file))) profiles.add('titan');
  if (files.some((file) => /commerce|dropshipping|alibaba|shopify/i.test(file))) profiles.add('commerce');
  if (profiles.size === 0) profiles.add('server-build');
  return [...profiles];
}

function ensureContainedPath(root: string, relativePath: string): string {
  const absolute = resolve(root, relativePath);
  if (absolute !== root && !absolute.startsWith(`${root}${sep}`)) {
    throw new Error(`FAIL_CLOSED: Self-build path escaped its isolated workspace: ${relativePath}`);
  }
  return absolute;
}

function linkDependencies(source: string, workspace: string): void {
  for (const relativePath of ['node_modules', 'server/node_modules', 'app/node_modules']) {
    const from = join(source, relativePath);
    const to = join(workspace, relativePath);
    if (!existsSync(from) || existsSync(to)) continue;
    mkdirSync(dirname(to), { recursive: true });
    try {
      symlinkSync(from, to, platform() === 'win32' ? 'junction' : 'dir');
    } catch {
      // A missing link makes validation fail truthfully; it never weakens the
      // isolation or causes dependency installation/network access.
    }
  }
}

function createIsolatedWorkspace(root: string, runId: string, sourceCommit: string): string {
  const workspace = join(workspacesRoot(), normalizedId(runId));
  if (existsSync(workspace)) throw new Error(`FAIL_CLOSED: Self-build workspace already exists: ${workspace}`);
  runGit(root, ['worktree', 'add', '--detach', workspace, sourceCommit]);
  linkDependencies(root, workspace);
  return realpathSync(workspace);
}

function extractModelFile(raw: string): string {
  let value = raw.trim();
  const fenced = value.match(/^```(?:[A-Za-z0-9_.+-]+)?\s*\n([\s\S]*?)\n```$/);
  if (fenced?.[1]) value = fenced[1];
  return value.trimEnd() + '\n';
}

async function codingContext(workspacePath: string) {
  let env = process.env;
  if (!String(env.SOLOMON_LOCAL_CODING_MODEL ?? '').trim()) {
    const readiness = await getSovereignOllamaReadiness();
    if (readiness.states.includes('OLLAMA_READY') && readiness.selectedCodegenModel) {
      env = {
        ...process.env,
        SOLOMON_LOCAL_CODING_MODEL: readiness.selectedCodegenModel,
        SOLOMON_LOCAL_CODING_MODEL_URL: readiness.endpoint,
      };
    }
  }
  return { repoRoot: workspacePath, env };
}

async function generateFile(params: {
  run: SelfBuildRun;
  filePath: string;
  repairFeedback: string;
}): Promise<{ content: string; providerId: string; providerAuthority: string }> {
  const absolute = ensureContainedPath(params.run.workspacePath, params.filePath);
  const existing = existsSync(absolute) ? readFileSync(absolute, 'utf8') : '';
  if (Buffer.byteLength(existing) > MAX_SOURCE_BYTES_PER_FILE) {
    throw new Error(`FAIL_CLOSED: ${params.filePath} exceeds the bounded self-build source limit.`);
  }
  const context = await codingContext(params.run.workspacePath);
  const intent = [
    'Modify exactly one Solomon repository file and return its complete final contents with no Markdown fence or explanation.',
    `Objective: ${params.run.objective}`,
    `Exact file: ${params.filePath}`,
    'Preserve every unrelated behavior, public contract, tenant boundary, and fail-closed governance rule.',
    'Do not add dependencies, network calls, credentials, hidden fallbacks, or claims that are not proven by executable validation.',
    params.repairFeedback ? `The previous bounded pass failed: ${params.repairFeedback}` : '',
    `CURRENT FILE CONTENTS START\n${existing}\nCURRENT FILE CONTENTS END`,
  ].filter(Boolean).join('\n\n');
  const request: CodingRequest = { kind: 'GENERATE', intent, outputPath: params.filePath };
  const provider = createDefaultCodingRegistry().select(request, context);
  if (!provider) throw new Error('FAIL_CLOSED: No authorized coding provider is available for self-build generation.');
  const controller = new AbortController();
  const configuredTimeout = Number(process.env.SOLOMON_SELF_BUILD_MODEL_TIMEOUT_MS ?? '180000');
  const timeoutMs = Number.isFinite(configuredTimeout) ? Math.max(10_000, Math.min(configuredTimeout, 600_000)) : 180_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let result: CodingResult;
  try {
    result = await invokeProvider(provider, { ...request, signal: controller.signal }, context);
  } finally {
    clearTimeout(timer);
  }
  if (!result.ok || !result.changes[0]?.content) {
    throw new Error(`FAIL_CLOSED: Coding provider "${provider.id}" did not produce ${params.filePath}: ${result.reason}`);
  }
  const content = extractModelFile(result.changes[0].content);
  if (!content.trim()) throw new Error(`FAIL_CLOSED: Coding provider returned empty content for ${params.filePath}.`);
  if (Buffer.byteLength(content) > MAX_OPERATOR_CHANGE_BYTES) {
    throw new Error(`FAIL_CLOSED: Generated content for ${params.filePath} exceeds the bounded change limit.`);
  }
  return { content, providerId: result.providerId, providerAuthority: result.authority };
}

function applyFileContent(workspace: string, filePath: string, content: string): void {
  const absolute = ensureContainedPath(workspace, filePath);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, content, 'utf8');
  // Intent-to-add makes a newly created allowlisted file visible to git diff
  // without staging its content as an approved/promoted change.
  const tracked = spawnSync('git', ['ls-files', '--error-unmatch', '--', filePath], { cwd: workspace, stdio: 'ignore' }).status === 0;
  if (!tracked) runGit(workspace, ['add', '--intent-to-add', '--', filePath]);
}

function candidateDiff(workspace: string, affectedFiles: string[]): { patch: string; changedFiles: string[] } {
  const changedFiles = runGit(workspace, ['diff', '--name-only', '--', ...affectedFiles])
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter(Boolean);
  const unexpected = changedFiles.filter((file) => !affectedFiles.includes(file));
  if (unexpected.length > 0) throw new Error(`FAIL_CLOSED: Candidate changed files outside its scope: ${unexpected.join(', ')}`);
  const rawPatch = runGit(workspace, ['diff', '--binary', '--no-ext-diff', '--', ...affectedFiles]);
  const patch = rawPatch ? `${rawPatch}\n` : '';
  return { patch, changedFiles };
}

function fileHashes(workspace: string, files: string[]): Record<string, string> {
  return Object.fromEntries(files.map((file) => {
    const absolute = ensureContainedPath(workspace, file);
    if (!existsSync(absolute)) throw new Error(`FAIL_CLOSED: Candidate file disappeared before qualification: ${file}`);
    return [file, hashText(readFileSync(absolute))];
  }));
}

function executableAvailable(command: string): boolean {
  const probe = spawnSync(command, ['--version'], { stdio: 'ignore' });
  return probe.status === 0;
}

function sandboxedInvocation(workspace: string, command: ValidationCommand): {
  executable: string;
  args: string[];
  contained: boolean;
} {
  const testOverride = process.env.NODE_ENV === 'test'
    && ['1', 'true', 'yes', 'on'].includes(String(process.env.SOLOMON_SELF_BUILD_ALLOW_UNCONTAINED_TESTS ?? '').toLowerCase());
  if (testOverride) return { executable: command.command, args: command.args, contained: false };
  // The profile itself lives in os-command-sandbox.ts (shared with the capability trial); the
  // 'self-build-workspace' profile is the exact policy/argv this function always produced.
  const kind = detectOsSandbox();
  if (kind) {
    const invocation = buildOsSandboxInvocation(kind, { profile: 'self-build-workspace', workspace }, [command.command, ...command.args]);
    return { executable: invocation.executable, args: invocation.args, contained: true };
  }
  throw new Error('FAIL_CLOSED: No supported OS sandbox is available for executing self-build candidate validation.');
}

function scrubbedValidationEnv(workspace: string): NodeJS.ProcessEnv {
  const allowedNames = [
    'PATH', 'SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'TMPDIR', 'TMP', 'TEMP',
    'LANG', 'LC_ALL', 'CI',
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const name of allowedNames) if (process.env[name]) env[name] = process.env[name];
  env.NODE_ENV = 'test';
  env.SOLOMON_DATA_DIR = join(workspace, '.self-build-test-data');
  env.SOLOMON_DISABLE_EXTERNAL_PROVIDERS = 'true';
  env.SOLOMON_ENABLE_EXTERNAL_CODING = 'false';
  env.npm_config_cache = join(workspace, '.npm-cache');
  env.npm_config_offline = 'true';
  env.npm_config_audit = 'false';
  env.npm_config_fund = 'false';
  return env;
}

function redactValidationOutput(output: string, workspace: string, source: string): string {
  return output
    .replaceAll(workspace, '<isolated-workspace>')
    .replaceAll(source, '<source-checkout>')
    .slice(-12_000);
}

function runValidationProfile(run: SelfBuildRun, profile: SelfBuildValidationProfile): SelfBuildValidationRecord[] {
  return VALIDATION_COMMANDS[profile].map((command) => {
    const invocation = sandboxedInvocation(run.workspacePath, command);
    const startedAt = Date.now();
    const configuredTimeout = Number(process.env.SOLOMON_SELF_BUILD_VALIDATION_TIMEOUT_MS ?? '300000');
    const timeoutMs = Number.isFinite(configuredTimeout) ? Math.max(10_000, Math.min(configuredTimeout, 1_800_000)) : 300_000;
    const result = spawnSync(invocation.executable, invocation.args, {
      cwd: run.workspacePath,
      encoding: 'utf8',
      env: scrubbedValidationEnv(run.workspacePath),
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
    });
    const output = redactValidationOutput(`${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim(), run.workspacePath, run.sourceRoot);
    return {
      profile,
      command: [command.command, ...command.args].join(' '),
      passed: result.status === 0,
      exitCode: typeof result.status === 'number' ? result.status : null,
      contained: invocation.contained,
      durationMs: Date.now() - startedAt,
      output: output || (result.status === 0 ? 'Validation exited 0.' : 'Validation produced no output or exit code.'),
    };
  });
}

function validationFeedback(records: SelfBuildValidationRecord[]): string {
  return records
    .filter((record) => !record.passed)
    .map((record) => `${record.command}: ${record.output}`)
    .join(' | ')
    .slice(0, 8_000);
}

function retryDelayMs(noProgressPasses: number): number {
  if (noProgressPasses < 2) return 1_000;
  const configured = Number(process.env.SOLOMON_SELF_BUILD_RETRY_MS ?? '30000');
  const base = Number.isFinite(configured) ? Math.max(1_000, Math.min(configured, 300_000)) : 30_000;
  return Math.min(base * (2 ** Math.min(noProgressPasses - 2, 3)), 300_000);
}

async function waitForRetry(runId: string, delayMs: number): Promise<void> {
  await new Promise<void>((resolveWait) => {
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      retryWakeups.delete(runId);
      resolveWait();
    };
    const timer = setTimeout(finish, delayMs);
    timer.unref();
    retryWakeups.set(runId, finish);
  });
}

async function runPass(initial: SelfBuildRun): Promise<void> {
  let run = initial;
  let previousSignature = run.recentPasses.at(-1)?.patchSha256 ?? '';
  let repairFeedback = run.recentPasses.at(-1)
    ? validationFeedback(run.recentPasses.at(-1)!.validation)
    : '';

  while (true) {
    run = readRun(run.tenantId, run.runId);
    if (run.stopRequested) {
      run.state = 'STOPPED';
      run.completionReason = 'Stopped by the operator between bounded self-build passes.';
      delete run.nextPassAt;
      persistRun(run);
      return;
    }

    const passNumber = run.passCount + 1;
    const startedAt = nowIso();
    let providerId = 'operator-authored';
    let providerAuthority = 'OPERATOR_AUTHORED';
    let validation: SelfBuildValidationRecord[] = [];
    let patchSha256: string | null = null;
    let changedFiles: string[] = [];

    try {
      run.state = 'GENERATING';
      delete run.nextPassAt;
      delete run.lastError;
      persistRun(run);

      if (run.pendingOperatorChanges) {
        for (const filePath of run.affectedFiles) {
          const content = run.pendingOperatorChanges[filePath];
          if (typeof content !== 'string') throw new Error(`FAIL_CLOSED: Operator change is missing ${filePath}.`);
          applyFileContent(run.workspacePath, filePath, content);
        }
        delete run.pendingOperatorChanges;
      } else {
        for (const filePath of run.affectedFiles) {
          const generated = await generateFile({ run, filePath, repairFeedback });
          providerId = generated.providerId;
          providerAuthority = generated.providerAuthority;
          applyFileContent(run.workspacePath, filePath, generated.content);
        }
      }

      const diff = candidateDiff(run.workspacePath, run.affectedFiles);
      changedFiles = diff.changedFiles;
      if (!diff.patch.trim() || changedFiles.length === 0) {
        throw new Error('FAIL_CLOSED: Self-build pass produced no source change.');
      }
      patchSha256 = hashText(diff.patch);

      run.state = 'VALIDATING';
      persistRun(run);
      validation = run.validationProfiles.flatMap((profile) => runValidationProfile(run, profile));
      const passed = validation.length > 0 && validation.every((record) => record.passed);
      const pass: SelfBuildPassRecord = {
        passNumber,
        startedAt,
        completedAt: nowIso(),
        providerId,
        providerAuthority,
        changedFiles,
        patchSha256,
        validationPassed: passed,
        validation,
        summary: passed
          ? 'Candidate changed only allowlisted files and passed every contained validation profile.'
          : 'Candidate remained isolated because one or more validation commands failed.',
      };
      run = readRun(run.tenantId, run.runId);
      run.passCount = passNumber;
      appendPass(run, pass);

      if (passed) {
        run.state = 'CANDIDATE_VALIDATED';
        run.patchSha256 = patchSha256;
        run.candidateFileHashes = fileHashes(run.workspacePath, changedFiles);
        run.completionReason = `Candidate qualified after ${passNumber} bounded pass${passNumber === 1 ? '' : 'es'}; promotion still requires configured authority.`;
        run.auditTrail.push('candidate_validated_in_isolated_workspace', 'promotion_authority_required');
        delete run.nextPassAt;
        persistRun(run);
        return;
      }

      const progressSignature = `${patchSha256}:${validation.map((record) => `${record.command}:${record.exitCode}`).join('|')}`;
      run.consecutiveNoProgressPasses = progressSignature === previousSignature
        ? run.consecutiveNoProgressPasses + 1
        : 0;
      previousSignature = progressSignature;
      repairFeedback = validationFeedback(validation);

      if (providerAuthority === 'OPERATOR_AUTHORED') {
        run.state = 'BLOCKED';
        run.lastError = 'Operator-authored candidate failed validation; revised content is required before another pass.';
        run.completionReason = run.lastError;
        run.auditTrail.push('operator_candidate_validation_failed_no_automatic_rewrite');
        persistRun(run);
        return;
      }
    } catch (error) {
      run = readRun(run.tenantId, run.runId);
      run.passCount = passNumber;
      run.consecutiveNoProgressPasses += 1;
      run.lastError = error instanceof Error ? error.message : String(error);
      const pass: SelfBuildPassRecord = {
        passNumber,
        startedAt,
        completedAt: nowIso(),
        providerId,
        providerAuthority,
        changedFiles,
        patchSha256,
        validationPassed: false,
        validation,
        summary: `Bounded self-build pass failed closed: ${run.lastError}`,
      };
      appendPass(run, pass);
      repairFeedback = run.lastError;
      if (providerAuthority === 'OPERATOR_AUTHORED') {
        run.state = 'BLOCKED';
        run.completionReason = run.lastError;
        persistRun(run);
        return;
      }
    }

    if (run.stopRequested) continue;
    const delayMs = retryDelayMs(run.consecutiveNoProgressPasses);
    run.state = 'WAITING_TO_RETRY';
    run.nextPassAt = new Date(Date.now() + delayMs).toISOString();
    persistRun(run);
    await waitForRetry(run.runId, delayMs);
  }
}

function launchWorker(run: SelfBuildRun): void {
  if (activeWorkers.has(run.runId)) return;
  const worker = runPass(run).finally(() => {
    activeWorkers.delete(run.runId);
    retryWakeups.delete(run.runId);
  });
  activeWorkers.set(run.runId, worker);
}

function recoverPersistedRuns(): void {
  if (recoveryPerformed) return;
  recoveryPerformed = true;
  const root = join(selfBuildRoot(), 'runs');
  if (!existsSync(root)) return;
  for (const tenantDirectory of readdirSync(root)) {
    const tenantRoot = join(root, tenantDirectory);
    for (const fileName of readdirSync(tenantRoot).filter((entry) => entry.endsWith('.json') && !entry.endsWith('.next'))) {
      try {
        const run = JSON.parse(readFileSync(join(tenantRoot, fileName), 'utf8')) as SelfBuildRun;
        if (['PREPARING', 'GENERATING', 'VALIDATING', 'WAITING_TO_RETRY', 'STOP_REQUESTED'].includes(run.state)) launchWorker(run);
      } catch {
        // Corrupt state stays on disk for forensic inspection; recovery never
        // invents identity, authority, or a successful result.
      }
    }
  }
}

export function getSelfBuildReadiness() {
  const mode = resolveSelfBuildAuthorityMode();
  const lifecycle = resolveSelfBuildLifecycle();
  let root: string | null = null;
  let sourceCommit: string | null = null;
  let repositoryClean = false;
  let repositoryError: string | null = null;
  try {
    root = sourceRoot();
    sourceCommit = assertCleanRepository(root);
    repositoryClean = true;
  } catch (error) {
    repositoryError = error instanceof Error ? error.message : String(error);
  }
  const containment = platform() === 'darwin' && existsSync('/usr/bin/sandbox-exec')
    ? 'MACOS_SANDBOX_EXEC'
    : platform() === 'linux' && executableAvailable('bwrap')
      ? 'LINUX_BUBBLEWRAP'
      : 'UNAVAILABLE';
  return {
    mode,
    lifecycle,
    commissioningSealActive: lifecycle === 'KINGMAKER_SEALED',
    commissioningSealIsAutomatic: false,
    selfBuildStartAllowed: mode !== 'SELF_MODIFICATION_DISABLED' && repositoryClean,
    localOwnerPromotionAllowed: mode === 'LOCAL_OWNER',
    kingmakerSignatureRequired: mode === 'KINGMAKER_ONLY',
    kingmakerCannotModifyItself: lifecycle === 'KINGMAKER_SEALED'
      && String(process.env.SOLOMON_RUNTIME_IDENTITY ?? '').trim().toUpperCase() === 'KINGMAKER',
    containment,
    repositoryClean,
    sourceCommit,
    repositoryError,
    sourceRoot: root,
    protectedPaths: [...PROTECTED_PATHS].sort(),
    disclosure: lifecycle === 'CONSTRUCTION'
      ? 'Construction lifecycle is active. Solomon remains upgradeable under explicit local-owner authority; no Kingmaker seal is active or automatic.'
      : 'Commissioning seal is active. Solomon promotion requires Kingmaker signatures, and a Kingmaker runtime cannot self-modify.',
  };
}

export function startSelfBuildRun(request: StartSelfBuildRunRequest): SelfBuildRun {
  recoverPersistedRuns();
  const mode = resolveSelfBuildAuthorityMode();
  if (mode === 'SELF_MODIFICATION_DISABLED') {
    throw new Error('FAIL_CLOSED: This runtime identity has self-modification disabled.');
  }
  const objective = request.objective.trim();
  if (objective.length < 12 || objective.length > 8_000) {
    throw new Error('FAIL_CLOSED: Self-build objective must contain 12 to 8,000 characters.');
  }
  const affectedFiles = normalizeAffectedFiles(request.affectedFiles);
  if (resolveSelfBuildLifecycle() === 'KINGMAKER_SEALED' && affectedFiles.some((file) => PROTECTED_PATHS.has(file))) {
    throw new Error('FAIL_CLOSED: The commissioned Kingmaker authority boundary is sealed. Return to an explicitly authorized construction build before attempting a boundary migration.');
  }
  const validationProfiles = deriveValidationProfiles(affectedFiles, request.validationProfiles);
  const root = sourceRoot();
  const sourceCommit = assertCleanRepository(root);
  let operatorChanges: Record<string, string> | undefined;
  if (request.operatorChanges) {
    operatorChanges = {};
    let totalBytes = 0;
    for (const file of affectedFiles) {
      const content = request.operatorChanges[file];
      if (typeof content !== 'string') throw new Error(`FAIL_CLOSED: operatorChanges must include exact content for ${file}.`);
      totalBytes += Buffer.byteLength(content);
      operatorChanges[file] = content;
    }
    if (totalBytes > MAX_OPERATOR_CHANGE_BYTES) {
      throw new Error('FAIL_CLOSED: Operator-authored self-build candidate exceeds the bounded change limit.');
    }
  }
  const runId = generateId('self_build');
  const timestamp = nowIso();
  const workspacePath = createIsolatedWorkspace(root, runId, sourceCommit);
  const run: SelfBuildRun = {
    schemaVersion: 1,
    runId,
    tenantId: normalizedId(request.tenantId),
    userId: normalizedId(request.userId),
    objective,
    affectedFiles,
    validationProfiles,
    authorityMode: mode,
    sourceRoot: root,
    sourceCommit,
    workspacePath,
    state: 'PREPARING',
    stopRequested: false,
    passCount: 0,
    consecutiveNoProgressPasses: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
    recentPasses: [],
    auditTrail: ['source_repository_clean', 'detached_worktree_created', 'bounded_scope_recorded'],
    disclosure: 'This run may prepare and validate a candidate indefinitely, but it cannot promote itself. Promotion is an explicit, separately authorized action.',
    ...(operatorChanges ? { pendingOperatorChanges: operatorChanges } : {}),
  };
  persistRun(run);
  launchWorker(run);
  return run;
}

export function getSelfBuildRun(tenantId: string, userId: string, runId: string): SelfBuildRun {
  recoverPersistedRuns();
  const run = readRun(normalizedId(tenantId), runId);
  assertOwnership(run, normalizedId(tenantId), normalizedId(userId));
  return run;
}

export function getSelfBuildCandidatePatch(tenantId: string, userId: string, runId: string): {
  runId: string;
  sourceCommit: string;
  state: SelfBuildRunState;
  patchSha256: string;
  patch: string;
} {
  const run = getSelfBuildRun(tenantId, userId, runId);
  const { patch } = candidateDiff(run.workspacePath, run.affectedFiles);
  if (!patch.trim()) throw new Error('FAIL_CLOSED: This self-build run has no candidate patch to review.');
  return {
    runId: run.runId,
    sourceCommit: run.sourceCommit,
    state: run.state,
    patchSha256: hashText(patch),
    patch,
  };
}

export function listSelfBuildRuns(tenantId: string, userId: string): SelfBuildRun[] {
  recoverPersistedRuns();
  const normalizedTenant = normalizedId(tenantId);
  const normalizedUser = normalizedId(userId);
  return readdirSync(runsRoot(normalizedTenant))
    .filter((fileName) => fileName.endsWith('.json') && !fileName.endsWith('.next'))
    .map((fileName) => JSON.parse(readFileSync(join(runsRoot(normalizedTenant), fileName), 'utf8')) as SelfBuildRun)
    .filter((run) => run.tenantId === normalizedTenant && run.userId === normalizedUser)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export function stopSelfBuildRun(tenantId: string, userId: string, runId: string): SelfBuildRun {
  const run = getSelfBuildRun(tenantId, userId, runId);
  if (['CANDIDATE_VALIDATED', 'STOPPED', 'BLOCKED', 'PROMOTED', 'ROLLED_BACK'].includes(run.state)) return run;
  run.stopRequested = true;
  run.state = 'STOP_REQUESTED';
  run.completionReason = 'Operator stop requested; the current bounded pass may finish before the worker stops.';
  run.auditTrail.push('operator_stop_requested');
  persistRun(run);
  retryWakeups.get(runId)?.();
  return run;
}

export function buildKingmakerApprovalPayload(run: SelfBuildRun, action: 'PROMOTE' | 'ROLLBACK' = 'PROMOTE'): string {
  if (!run.patchSha256) throw new Error('FAIL_CLOSED: Candidate patch hash is unavailable.');
  return JSON.stringify({
    schemaVersion: 1,
    kind: 'SOLOMON_SELF_BUILD_APPROVAL',
    action,
    runId: run.runId,
    tenantId: run.tenantId,
    sourceCommit: run.sourceCommit,
    patchSha256: run.patchSha256,
  });
}

function verifyKingmakerApproval(run: SelfBuildRun, action: 'PROMOTE' | 'ROLLBACK', signatureBase64: string | undefined): boolean {
  const configured = String(process.env.SOLOMON_KINGMAKER_APPROVAL_PUBLIC_KEY_BASE64 ?? '').trim();
  if (!configured || !signatureBase64?.trim()) return false;
  try {
    const decoded = Buffer.from(configured, 'base64').toString('utf8');
    const key = createPublicKey(decoded.includes('BEGIN PUBLIC KEY') ? decoded : Buffer.from(configured, 'base64'));
    return verifyCryptographicSignature(
      null,
      Buffer.from(buildKingmakerApprovalPayload(run, action), 'utf8'),
      key,
      Buffer.from(signatureBase64, 'base64'),
    );
  } catch {
    return false;
  }
}

function assertPromotionAuthority(run: SelfBuildRun, action: 'PROMOTE' | 'ROLLBACK', approval: SelfBuildApproval): void {
  const liveMode = resolveSelfBuildAuthorityMode();
  if (liveMode === 'SELF_MODIFICATION_DISABLED') {
    throw new Error('FAIL_CLOSED: This runtime identity cannot promote or roll back self-build changes.');
  }
  if (liveMode !== run.authorityMode) {
    throw new Error('FAIL_CLOSED: Self-build authority mode changed after the candidate was created; start a new run.');
  }
  if (liveMode === 'LOCAL_OWNER' && approval.operatorConfirmed !== true) {
    throw new Error('FAIL_CLOSED: Explicit local-owner confirmation is required.');
  }
  if (liveMode === 'KINGMAKER_ONLY' && !verifyKingmakerApproval(run, action, approval.kingmakerSignatureBase64)) {
    throw new Error('FAIL_CLOSED: A valid Kingmaker signature bound to this exact candidate is required.');
  }
}

function verifyCandidateHash(run: SelfBuildRun): string {
  const diff = candidateDiff(run.workspacePath, run.affectedFiles);
  if (!diff.patch.trim()) throw new Error('FAIL_CLOSED: Candidate patch is missing.');
  const patchSha256 = hashText(diff.patch);
  if (!run.patchSha256 || patchSha256 !== run.patchSha256) {
    throw new Error('FAIL_CLOSED: Candidate patch changed after validation.');
  }
  return diff.patch;
}

function assertLiveFilesMatch(run: SelfBuildRun, expected: Record<string, string>): void {
  for (const [file, hash] of Object.entries(expected)) {
    const absolute = ensureContainedPath(run.sourceRoot, file);
    if (!existsSync(absolute) || hashText(readFileSync(absolute)) !== hash) {
      throw new Error(`FAIL_CLOSED: Promoted file hash does not match the validated candidate: ${file}`);
    }
  }
}

export function promoteSelfBuildRun(
  tenantId: string,
  userId: string,
  runId: string,
  approval: SelfBuildApproval,
): SelfBuildRun {
  const run = getSelfBuildRun(tenantId, userId, runId);
  if (run.state !== 'CANDIDATE_VALIDATED') throw new Error('FAIL_CLOSED: Only a validated self-build candidate can be promoted.');
  assertPromotionAuthority(run, 'PROMOTE', approval);
  const liveCommit = assertCleanRepository(run.sourceRoot);
  if (liveCommit !== run.sourceCommit) throw new Error('FAIL_CLOSED: Live source commit moved after candidate creation.');
  const patch = verifyCandidateHash(run);
  const patchPath = join(run.workspacePath, '.solomon-self-build.patch');
  writeFileSync(patchPath, patch, 'utf8');
  runGit(run.sourceRoot, ['apply', '--check', '--binary', patchPath]);
  runGit(run.sourceRoot, ['apply', '--binary', patchPath]);
  try {
    assertLiveFilesMatch(run, run.candidateFileHashes ?? {});
  } catch (error) {
    runGit(run.sourceRoot, ['apply', '--reverse', '--binary', patchPath]);
    run.state = 'ROLLED_BACK';
    run.rolledBackAt = nowIso();
    run.lastError = error instanceof Error ? error.message : String(error);
    run.auditTrail.push('promotion_hash_mismatch', 'automatic_rollback_applied');
    persistRun(run);
    throw error;
  }
  run.state = 'PROMOTED';
  run.promotedAt = nowIso();
  run.completionReason = 'Validated candidate applied to the live checkout. It was not committed, pushed, packaged, or deployed automatically.';
  run.auditTrail.push(
    run.authorityMode === 'KINGMAKER_ONLY' ? 'kingmaker_signature_verified' : 'local_owner_confirmation_verified',
    'validated_patch_applied_to_live_checkout',
  );
  persistRun(run);
  return run;
}

export function rollbackPromotedSelfBuildRun(
  tenantId: string,
  userId: string,
  runId: string,
  approval: SelfBuildApproval,
): SelfBuildRun {
  const run = getSelfBuildRun(tenantId, userId, runId);
  if (run.state !== 'PROMOTED') throw new Error('FAIL_CLOSED: Only a promoted self-build candidate can be rolled back.');
  assertPromotionAuthority(run, 'ROLLBACK', approval);
  assertLiveFilesMatch(run, run.candidateFileHashes ?? {});
  const patch = verifyCandidateHash(run);
  const patchPath = join(run.workspacePath, '.solomon-self-build.patch');
  writeFileSync(patchPath, patch, 'utf8');
  runGit(run.sourceRoot, ['apply', '--check', '--reverse', '--binary', patchPath]);
  runGit(run.sourceRoot, ['apply', '--reverse', '--binary', patchPath]);
  run.state = 'ROLLED_BACK';
  run.rolledBackAt = nowIso();
  run.completionReason = 'Promoted candidate was reversed by the configured authority.';
  run.auditTrail.push(
    run.authorityMode === 'KINGMAKER_ONLY' ? 'kingmaker_rollback_signature_verified' : 'local_owner_rollback_confirmed',
    'promoted_patch_reversed',
  );
  persistRun(run);
  return run;
}
