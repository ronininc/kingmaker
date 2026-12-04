/**
 * Solomon Local Coding — governed runner for EXTERNAL coding-agent CLIs.
 *
 * The operator may install two open-source coding CLIs next to Solomon:
 *   - Aider    (aider-chat, Apache-2.0)  binary `aider`
 *   - OpenCode (sst/opencode, MIT)       binary `opencode`
 * Solomon can drive either as a CODING RESOURCE for multi-file edit/repair work, but only
 * against the operator's OWN local Ollama coder model. This module is the single runner that
 * makes that safe:
 *
 *   Discovery    SOLOMON_AIDER_BIN / SOLOMON_OPENCODE_BIN override → PATH → common Mac
 *                locations (/opt/homebrew/bin, /usr/local/bin, ~/.local/bin, ~/.opencode/bin);
 *                a short `--version` probe; honest AVAILABLE / NOT_INSTALLED / VERSION_PROBE_FAILED.
 *   Process      spawn with an argv array (never a shell). Aider gets the prompt through a
 *                temp --message-file; OpenCode gets it as ONE argv element that always starts
 *                with a fixed header (so it can never parse as a flag). Own process group; a hard
 *                wall-clock timeout (default 10 min) kills the whole group; stdout/stderr capped.
 *   Working dir  ONLY a caller-provided scratch dir or a REGISTERED detached self-build worktree.
 *                The live checkout (and any directory inside it or containing it) is refused.
 *                Paths are realpath-checked; every file handed to the tool must resolve inside
 *                the working dir (a symlink escape is refused). Planted tool config files that
 *                could redirect the model or run commands (.aider.conf.yml, .env, opencode.json…)
 *                make the run refuse.
 *   Model        LOCAL ONLY: the model id and Ollama base URL come from Solomon's resolved local
 *                coder (SOLOMON_EXTERNAL_CODER_MODEL → SOLOMON_LOCAL_CODING_MODEL → the sovereign
 *                Ollama readiness pick). Non-commercial weights (qwen2.5-coder:3b) are refused.
 *                A non-loopback base URL is refused unless network policy explicitly allows it
 *                (assertOutboundChannelAllowed).
 *   Env          an ALLOWLIST. No API key, no SOLOMON_* value, no token reaches the child. HOME,
 *                TMPDIR and the XDG dirs point into a private per-run directory, so neither tool
 *                can read the operator's stored credentials (~/.env, ~/.aider.conf.yml,
 *                ~/.local/share/opencode/auth.json). Non-loopback HTTP(S) is additionally pointed
 *                at a dead loopback proxy (defence in depth, not a sandbox).
 *   8GB          the run holds the coder slot (withCoderSlot → admitHeavyJob 'coder-model' +
 *                memory-pressure clearance + background inference lane), the same contract the
 *                local model provider runs under.
 *   Result       changed files are computed by diffing the working dir before/after (git status +
 *                hashes in a git worktree, a bounded hash snapshot otherwise). ok is true ONLY for
 *                exit 0 AND a real diff. Every run appends one audit line.
 */

import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CodingFileChange } from './coding-model-provider.js';
import { assertOutboundChannelAllowed } from '../network-policy.js';
import { isNonCommercialModel } from '../sovereign-ollama-orchestrator.js';
import { getOllamaEndpoint } from '../ollama-local-provider.js';
import { withCoderSlot, coderResidencyRoute } from './coder-slot.js';
import type { CoderResidencyDeps } from '../coder-model-residency.js';
import { getDataRoot, getRuntimeRoot } from '../../utils/runtime-paths.js';
import { scrubSecretsFromString } from '../../guardrails/evaluate-output-rail.js';
import { licenceVerdictAllowsUse, verifyModelLicenceIdentity, type ModelLicenceVerdict } from '../model-licence-identity.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ExternalCodingTool = 'aider' | 'opencode';
export const EXTERNAL_CODING_TOOLS: readonly ExternalCodingTool[] = ['aider', 'opencode'];

export type ExternalCoderInstallState = 'AVAILABLE' | 'NOT_INSTALLED' | 'VERSION_PROBE_FAILED';

export interface ExternalCoderDiscovery {
  tool: ExternalCodingTool;
  state: ExternalCoderInstallState;
  binPath: string | null;
  version: string | null;
  /** Where the binary was found: the env override, PATH, or a common install location. */
  source: 'env' | 'path' | 'common' | null;
  searched: string[];
  reason: string;
}

export interface ExternalCoderModelResolution {
  ok: boolean;
  model: string | null;
  baseUrl: string | null;
  source: 'SOLOMON_EXTERNAL_CODER_MODEL' | 'SOLOMON_LOCAL_CODING_MODEL' | 'ollama-readiness' | null;
  reason: string;
}

export interface ExternalCodingAuditRecord {
  at: string;
  actor: string;
  tool: ExternalCodingTool;
  version: string | null;
  model: string | null;
  baseUrl: string | null;
  cwd: string;
  durationMs: number;
  filesChanged: string[];
  exitCode: number | null;
  timedOut: boolean;
  ok: boolean;
  refused: string | null;
  reason: string;
}

export interface ExternalCodingRunResult {
  ok: boolean;
  tool: ExternalCodingTool;
  version: string | null;
  model: string | null;
  baseUrl: string | null;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  /** Refusal code when the run never started (NOT_INSTALLED, LIVE_CHECKOUT, NON_LOOPBACK_BASE_URL, …). */
  refused: string | null;
  createdFiles: string[];
  modifiedFiles: string[];
  deletedFiles: string[];
  /** Created + modified regular files with their final contents (CodingResult-shaped). */
  changes: CodingFileChange[];
  /** Symlinks / oversized files the tool left behind that were NOT turned into changes. */
  ignored: string[];
  stdout: string;
  stderr: string;
  argv: string[];
  reason: string;
  audit: ExternalCodingAuditRecord;
}

export interface ExternalCodingRunInput {
  tool: ExternalCodingTool;
  /** The working directory: a scratch dir or a registered detached self-build worktree. */
  cwd: string;
  /** The instruction. Data for the tool; never interpolated into a shell. */
  prompt: string;
  /** Files (relative to cwd) the tool may edit / create. */
  files: string[];
  /** Who asked (recorded in the audit line). */
  actor: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface ExternalCodingRunDeps {
  /** Resolve the local coder (async). Default: env → sovereign Ollama readiness. */
  resolveModel?: (env: NodeJS.ProcessEnv) => Promise<ExternalCoderModelResolution>;
  /** Directories treated as the server's live checkout. Default: runtime root + git toplevels. */
  liveCheckoutRoots?: () => string[];
  /** The self-build worktrees root. Default: SOLOMON_SELF_BUILD_WORKSPACES_DIR or <data>/self-build/workspaces. */
  selfBuildWorkspacesRoot?: () => string;
  /** Common install dirs searched after PATH. */
  commonDirs?: string[];
  /** Residency deps handed to withCoderSlot (tests inject a fake Ollama /api/ps). */
  residency?: Partial<CoderResidencyDeps> | false;
  /** Replaces the coder slot entirely (the default is withCoderSlot). */
  slot?: <T>(owner: string, task: () => Promise<T>, opts: { deadlineMs: number; signal?: AbortSignal; model: string; baseUrl: string }) => Promise<T>;
  /** Audit sink. Default: append JSONL to <data>/audit/external-coding-agents.jsonl. */
  audit?: (record: ExternalCodingAuditRecord) => void;
  /** SIGTERM → SIGKILL grace for the process group (ms). */
  killGraceMs?: number;
  /** Who the model really is (digest / parent / GGUF licence via Ollama). Default: verifyModelLicenceIdentity. */
  verifyModelLicence?: (model: string, baseUrl: string) => Promise<ModelLicenceVerdict>;
}

// ---------------------------------------------------------------------------
// Constants / bounds
// ---------------------------------------------------------------------------

export const DEFAULT_EXTERNAL_CODER_TIMEOUT_MS = 10 * 60_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 60 * 60_000;
const VERSION_PROBE_TIMEOUT_MS = 5_000;
const OUTPUT_CAP_BYTES = 256 * 1024;
const MAX_PROMPT_CHARS = 100_000;
const MAX_FILES = 50;
const MAX_SNAPSHOT_FILES = 5_000;
const MAX_CHANGED_FILES = 200;
const MAX_CHANGED_FILE_BYTES = 1024 * 1024;
const MAX_CHANGED_TOTAL_BYTES = 8 * 1024 * 1024;
/** Aider's repo-map budget: small, so a 3B model's context is not crowded out. */
export const DEFAULT_AIDER_MAP_TOKENS = 1024;
/** A port nothing listens on: non-loopback HTTP(S) from the child dies here. */
export const EGRESS_SINKHOLE_PROXY = 'http://127.0.0.1:9';
/**
 * The fixed prompt header. OpenCode receives the prompt as an argv element; this guarantees it never
 * starts with '-'. Aider treats a message that starts with '/' as an in-chat command (/run, /shell,
 * /add …); the header guarantees the message never does, so a task can never become a command.
 */
export const EXTERNAL_CODER_PROMPT_HEADER = 'Solomon coding task.';

const BIN_ENV: Record<ExternalCodingTool, string> = { aider: 'SOLOMON_AIDER_BIN', opencode: 'SOLOMON_OPENCODE_BIN' };

/** Directories never walked into for the diff (tool state, VCS, dependencies). */
const SNAPSHOT_SKIP_DIRS = new Set(['.git', 'node_modules', '.aider.tags.cache.v3', '.aider.tags.cache.v4', '.opencode']);
function snapshotIgnored(rel: string): boolean {
  const first = rel.split('/')[0] ?? '';
  const base = rel.split('/').pop() ?? '';
  return SNAPSHOT_SKIP_DIRS.has(first) || /^\.aider/.test(base);
}

/**
 * Files that, when present in the working dir, would let the WORKING DIR's content (rather than
 * Solomon) configure the tool: pick a different model/base URL, load keys, add read-only files from
 * outside, or run lint/test commands. Their presence refuses the run.
 */
export const PLANTED_CONFIG_FILES: Record<ExternalCodingTool, string[]> = {
  aider: ['.aider.conf.yml', '.aider.conf.yaml', '.env', '.aider.model.settings.yml', '.aider.model.metadata.json'],
  opencode: ['opencode.json', 'opencode.jsonc', '.opencode', '.env'],
};

/** Provider credential variables that must never reach the child (asserted absent). */
export const FORBIDDEN_CHILD_ENV = [
  'OPENAI_API_KEY', 'OPENAI_API_BASE', 'OPENAI_BASE_URL', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY',
  'OPENROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'GROQ_API_KEY', 'MISTRAL_API_KEY', 'XAI_API_KEY', 'COHERE_API_KEY',
  'AZURE_OPENAI_API_KEY', 'AZURE_API_KEY', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN',
  'NVIDIA_API_KEY', 'NIM_API_KEY', 'KIMI_API_KEY', 'MOONSHOT_API_KEY', 'OLLAMA_API_KEY', 'POE_API_KEY', 'HF_TOKEN',
  'GITHUB_TOKEN', 'GH_TOKEN',
];

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

function isExecutableFile(path: string): boolean {
  try {
    const st = statSync(path);
    if (!st.isFile()) return false;
    accessSync(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function defaultCommonDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = String(env.HOME ?? '').trim() || homedir();
  return ['/opt/homebrew/bin', '/usr/local/bin', join(home, '.local', 'bin'), join(home, '.opencode', 'bin')];
}

/** Minimal env for the `--version` probe: the binary runs, so it gets no secrets either. */
function probeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const name of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'USER', 'LOGNAME']) {
    if (env[name]) out[name] = env[name];
  }
  out.NO_COLOR = '1';
  out.TERM = 'dumb';
  out.AIDER_CHECK_UPDATE = 'false';
  out.AIDER_ANALYTICS = 'false';
  out.OPENCODE_DISABLE_AUTOUPDATE = '1';
  out.HTTP_PROXY = out.HTTPS_PROXY = out.ALL_PROXY = EGRESS_SINKHOLE_PROXY;
  out.http_proxy = out.https_proxy = out.all_proxy = EGRESS_SINKHOLE_PROXY;
  out.NO_PROXY = out.no_proxy = 'localhost,127.0.0.1,::1';
  return out;
}

export function parseToolVersion(output: string): string | null {
  const match = /(\d+\.\d+(?:\.\d+)?(?:[-.+][0-9A-Za-z.]+)?)/.exec(output);
  return match ? match[1] : null;
}

const discoveryCache = new Map<string, { at: number; value: ExternalCoderDiscovery }>();
const DISCOVERY_TTL_MS = 60_000;

/** TEST ONLY: forget cached discoveries. */
export function __resetExternalCoderDiscoveryCache(): void {
  discoveryCache.clear();
}

/**
 * Find a tool's binary and probe its version. Order: the env override (exclusive — a set but
 * broken override is reported, never silently replaced by another binary), then PATH, then the
 * common Mac install locations. Cached briefly per (tool, override, PATH, dirs).
 */
export function discoverExternalCoder(tool: ExternalCodingTool, env: NodeJS.ProcessEnv = process.env, opts: { commonDirs?: string[]; noCache?: boolean } = {}): ExternalCoderDiscovery {
  const override = String(env[BIN_ENV[tool]] ?? '').trim();
  const pathDirs = String(env.PATH ?? '').split(delimiter).filter(Boolean);
  const common = opts.commonDirs ?? defaultCommonDirs(env);
  const key = JSON.stringify([tool, override, pathDirs, common]);
  const cached = discoveryCache.get(key);
  if (!opts.noCache && cached && Date.now() - cached.at < DISCOVERY_TTL_MS) return cached.value;

  const searched: string[] = [];
  let found: { path: string; source: 'env' | 'path' | 'common' } | null = null;
  if (override) {
    searched.push(`${BIN_ENV[tool]}=${override}`);
    if (isAbsolute(override) && isExecutableFile(override)) found = { path: override, source: 'env' };
  } else {
    for (const dir of pathDirs) {
      const candidate = join(dir, tool);
      searched.push(candidate);
      if (isAbsolute(dir) && isExecutableFile(candidate)) { found = { path: candidate, source: 'path' }; break; }
    }
    if (!found) {
      for (const dir of common) {
        const candidate = join(dir, tool);
        searched.push(candidate);
        if (isExecutableFile(candidate)) { found = { path: candidate, source: 'common' }; break; }
      }
    }
  }

  let value: ExternalCoderDiscovery;
  if (!found) {
    value = {
      tool, state: 'NOT_INSTALLED', binPath: null, version: null, source: null, searched,
      reason: override
        ? `${BIN_ENV[tool]} is set but "${override}" is not an absolute path to an executable file`
        : `${tool} not found on PATH or in ${common.join(', ')}`,
    };
  } else {
    let binPath = found.path;
    try { binPath = realpathSync(found.path); } catch { /* keep as found */ }
    try {
      const out = execFileSync(binPath, ['--version'], {
        env: probeEnv(env), timeout: VERSION_PROBE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 64 * 1024,
      });
      const version = parseToolVersion(String(out));
      value = version
        ? { tool, state: 'AVAILABLE', binPath, version, source: found.source, searched, reason: `${tool} ${version} at ${binPath} (${found.source})` }
        : { tool, state: 'VERSION_PROBE_FAILED', binPath, version: null, source: found.source, searched, reason: `${binPath} --version printed no version` };
    } catch (error) {
      value = {
        tool, state: 'VERSION_PROBE_FAILED', binPath, version: null, source: found.source, searched,
        reason: `${binPath} --version failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
      };
    }
  }
  discoveryCache.set(key, { at: Date.now(), value });
  return value;
}

// ---------------------------------------------------------------------------
// Local-model resolution + base-URL policy
// ---------------------------------------------------------------------------

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
}

function envBaseUrl(env: NodeJS.ProcessEnv): string {
  return normalizeBaseUrl(String(env.SOLOMON_LOCAL_CODING_MODEL_URL ?? '').trim() || String(env.SOLOMON_OLLAMA_ENDPOINT ?? '').trim() || getOllamaEndpoint());
}

function checkModel(model: string, baseUrl: string, source: ExternalCoderModelResolution['source']): ExternalCoderModelResolution {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model)) {
    return { ok: false, model: null, baseUrl, source, reason: `refused model id "${model.slice(0, 80)}" (only [A-Za-z0-9._:/-] tags are passed to a tool)` };
  }
  if (isNonCommercialModel(model)) {
    return { ok: false, model: null, baseUrl, source, reason: `refused ${model}: its weights are non-commercial (NON_COMMERCIAL_MODEL_DENYLIST); install qwen2.5-coder:1.5b` };
  }
  return { ok: true, model, baseUrl, source, reason: `local coder ${model} at ${baseUrl} (${source})` };
}

/** Synchronous resolution from env only (what a provider's available() can see). */
/**
 * OpenCode drives the model through TOOL CALLS and needs ~12k tokens of context for its system prompt and
 * tool schemas. The 8 GB tier's coder (qwen2.5-coder:1.5b) writes those calls out as plain text, so an
 * OpenCode run on it ends with no diff — measured on a real M3 8 GB Mac (fresh-install re-audit D3). A coder
 * whose tag says it is under OPENCODE_MIN_CODER_PARAMS_B is therefore not handed to OpenCode; Aider's text
 * edit formats work with it. A tag with no size is not guessed at (allowed), and
 * SOLOMON_OPENCODE_ALLOW_SMALL_CODER=1 lifts the gate for an operator who has measured otherwise.
 */
export const OPENCODE_MIN_CODER_PARAMS_B = 7;

/** Parameter count in billions from a model tag (`qwen2.5-coder:1.5b`, `deepseek-coder-6.7b-instruct`), or null. */
export function coderParamBillions(model: string | null | undefined): number | null {
  const m = String(model ?? '').toLowerCase().match(/(?:^|[:\-_/])(\d+(?:\.\d+)?)b(?=$|[-_:.])/);
  return m ? Number(m[1]) : null;
}

export function opencodeCoderFit(model: string | null | undefined, env: NodeJS.ProcessEnv = process.env): { ok: boolean; reason: string | null } {
  if (/^(1|true|yes|on)$/i.test(String(env.SOLOMON_OPENCODE_ALLOW_SMALL_CODER ?? '').trim())) return { ok: true, reason: null };
  const size = coderParamBillions(model);
  if (size === null || size >= OPENCODE_MIN_CODER_PARAMS_B) return { ok: true, reason: null };
  return {
    ok: false,
    reason: `OpenCode needs a tool-calling coder with ~12k context; ${model} (${size}B) writes tool calls as text, so a run would end with no diff. Use Aider (SOLOMON_EXTERNAL_CODER=aider) or a coder of ${OPENCODE_MIN_CODER_PARAMS_B}B+ via SOLOMON_EXTERNAL_CODER_MODEL`,
  };
}

export function resolveExternalCoderModelSync(env: NodeJS.ProcessEnv = process.env): ExternalCoderModelResolution {
  const baseUrl = envBaseUrl(env);
  const explicit = String(env.SOLOMON_EXTERNAL_CODER_MODEL ?? '').trim();
  if (explicit) return checkModel(explicit, baseUrl, 'SOLOMON_EXTERNAL_CODER_MODEL');
  const local = String(env.SOLOMON_LOCAL_CODING_MODEL ?? '').trim();
  if (local) return checkModel(local, baseUrl, 'SOLOMON_LOCAL_CODING_MODEL');
  return { ok: false, model: null, baseUrl, source: null, reason: 'no local coder configured (SOLOMON_EXTERNAL_CODER_MODEL / SOLOMON_LOCAL_CODING_MODEL) and Ollama readiness not consulted' };
}

/** Env first, then the sovereign Ollama readiness pick (the same resolution codegen-core uses). */
export async function resolveExternalCoderModel(env: NodeJS.ProcessEnv = process.env): Promise<ExternalCoderModelResolution> {
  const sync = resolveExternalCoderModelSync(env);
  if (sync.ok || sync.source !== null) return sync;
  try {
    const { getSovereignOllamaReadiness } = await import('../sovereign-ollama-orchestrator.js');
    const readiness = await getSovereignOllamaReadiness();
    if (readiness.states.includes('OLLAMA_READY') && readiness.selectedCodegenModel) {
      return checkModel(readiness.selectedCodegenModel, normalizeBaseUrl(readiness.endpoint), 'ollama-readiness');
    }
    return { ok: false, model: null, baseUrl: sync.baseUrl, source: null, reason: `local Ollama not ready (${readiness.error ?? 'no models'})` };
  } catch (error) {
    return { ok: false, model: null, baseUrl: sync.baseUrl, source: null, reason: `local Ollama readiness failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export function isLoopbackBaseUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    return host === 'localhost' || host === '[::1]' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
  } catch {
    return false;
  }
}

/** Throws unless the base URL is loopback or network policy explicitly allows the destination. */
export function assertExternalCoderBaseUrlAllowed(baseUrl: string, env: NodeJS.ProcessEnv = process.env): void {
  if (isLoopbackBaseUrl(baseUrl)) return;
  // Not loopback: only an explicit network-policy grant lets a tool talk to it (STANDARD posture,
  // the external-llm channel approved, TLS). A LAN Ollama over plain http is therefore refused.
  assertOutboundChannelAllowed('external-llm', baseUrl, env);
}

// ---------------------------------------------------------------------------
// Working-dir + file guards
// ---------------------------------------------------------------------------

export class ExternalCoderRefusal extends Error {
  constructor(readonly code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'ExternalCoderRefusal';
  }
}

function within(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function gitToplevel(dir: string): string | null {
  try {
    const out = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 5_000 });
    const top = String(out).trim();
    return top ? realpathSync(top) : null;
  } catch {
    return null;
  }
}

function safeRealpath(path: string): string | null {
  try { return realpathSync(path); } catch { return null; }
}

/** The server's own live checkout: the runtime root, the self-build source root, and their git toplevels. */
export function defaultLiveCheckoutRoots(): string[] {
  const roots = new Set<string>();
  const add = (p: string | null | undefined): void => {
    if (!p) return;
    const real = safeRealpath(p);
    if (!real) return;
    roots.add(real);
    const top = gitToplevel(real);
    if (top) roots.add(top);
  };
  add(getRuntimeRoot());
  add(String(process.env.SOLOMON_SELF_BUILD_REPO_ROOT ?? '').trim() || null);
  try { add(dirname(fileURLToPath(import.meta.url))); } catch { /* not a file URL */ }
  return [...roots];
}

export function defaultSelfBuildWorkspacesRoot(): string {
  const configured = String(process.env.SOLOMON_SELF_BUILD_WORKSPACES_DIR ?? '').trim();
  return configured ? resolve(configured) : join(getDataRoot(), 'self-build', 'workspaces');
}

/** Whether `dir` is registered with `liveRoot` as a DETACHED git worktree. */
function isRegisteredDetachedWorktree(dir: string, liveRoots: string[]): boolean {
  for (const root of liveRoots) {
    let listing: string;
    try {
      listing = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 5_000 });
    } catch { continue; }
    for (const block of listing.split(/\n\s*\n/)) {
      const lines = block.split('\n');
      const path = lines.find((l) => l.startsWith('worktree '))?.slice('worktree '.length);
      if (!path) continue;
      const real = safeRealpath(path);
      if (real === dir && lines.some((l) => l.trim() === 'detached')) return true;
    }
  }
  return false;
}

/**
 * Resolve and check the working dir. Refuses: a missing/non-directory path; the live checkout,
 * any directory inside it, or any directory containing it; the home dir or filesystem root —
 * EXCEPT a registered detached self-build worktree under the self-build workspaces root.
 */
export function assertSafeWorkingDir(cwd: string, deps: Pick<ExternalCodingRunDeps, 'liveCheckoutRoots' | 'selfBuildWorkspacesRoot'> = {}): string {
  if (!cwd || !isAbsolute(cwd)) throw new ExternalCoderRefusal('CWD_INVALID', 'the working dir must be an absolute path');
  const real = safeRealpath(cwd);
  if (!real) throw new ExternalCoderRefusal('CWD_INVALID', `working dir does not exist: ${cwd}`);
  if (!statSync(real).isDirectory()) throw new ExternalCoderRefusal('CWD_INVALID', `working dir is not a directory: ${real}`);
  const home = safeRealpath(homedir());
  if (real === sep || (home && real === home)) throw new ExternalCoderRefusal('CWD_TOO_BROAD', `refused working dir ${real} (filesystem root / home)`);
  const liveRoots = (deps.liveCheckoutRoots ?? defaultLiveCheckoutRoots)().map((r) => safeRealpath(r) ?? r);
  const touchesLive = liveRoots.find((root) => within(real, root) || within(root, real));
  if (!touchesLive) return real;
  // The only exception: a registered detached self-build worktree (which lives under the data dir,
  // itself inside the runtime root). It must be the worktree root itself, not a parent or child.
  const wsRoot = safeRealpath((deps.selfBuildWorkspacesRoot ?? defaultSelfBuildWorkspacesRoot)());
  if (wsRoot && real !== wsRoot && within(real, wsRoot) && !liveRoots.includes(real) && gitToplevel(real) === real && isRegisteredDetachedWorktree(real, liveRoots)) {
    return real;
  }
  throw new ExternalCoderRefusal('LIVE_CHECKOUT', `refused working dir ${real}: it is (inside / contains) the live checkout ${touchesLive}; use a scratch dir or a registered detached self-build worktree`);
}

/** Validate the explicit file list: relative, no '..', no flag-looking names, realpath inside cwd. */
export function resolveContainedFiles(realCwd: string, files: string[]): string[] {
  if (files.length > MAX_FILES) throw new ExternalCoderRefusal('TOO_MANY_FILES', `${files.length} files > ${MAX_FILES}`);
  const out: string[] = [];
  for (const raw of files) {
    const rel = String(raw ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (!rel || rel.includes('\0') || isAbsolute(rel) || rel.startsWith('-') || rel.split('/').some((seg) => seg === '..' || seg.startsWith('-'))) {
      throw new ExternalCoderRefusal('FILE_OUTSIDE_CWD', `refused file path "${String(raw).slice(0, 120)}"`);
    }
    const abs = resolve(realCwd, rel);
    if (!within(abs, realCwd)) throw new ExternalCoderRefusal('FILE_OUTSIDE_CWD', `"${rel}" resolves outside the working dir`);
    // Walk up to the nearest existing ancestor and realpath it: a symlinked file or directory that
    // points outside the working dir is an escape, even if the file itself does not exist yet.
    let probe = abs;
    while (!existsSync(probe) && probe !== realCwd) {
      try { lstatSync(probe); break; } catch { /* truly absent */ }
      probe = dirname(probe);
    }
    let real: string | null = safeRealpath(probe);
    if (real === null) {
      // A dangling symlink: lstat succeeds but realpath fails — refuse.
      throw new ExternalCoderRefusal('FILE_OUTSIDE_CWD', `"${rel}" is a dangling symlink`);
    }
    if (!within(real, realCwd)) throw new ExternalCoderRefusal('FILE_OUTSIDE_CWD', `"${rel}" resolves (via symlink) outside the working dir to ${real}`);
    if (!out.includes(rel)) out.push(rel);
  }
  return out;
}

function plantedConfig(tool: ExternalCodingTool, realCwd: string): string | null {
  for (const name of PLANTED_CONFIG_FILES[tool]) {
    try { lstatSync(join(realCwd, name)); return name; } catch { /* absent */ }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Child env + argv builders (pure, unit-tested)
// ---------------------------------------------------------------------------

export interface ChildEnvInput {
  tool: ExternalCodingTool;
  parentEnv: NodeJS.ProcessEnv;
  baseUrl: string;
  runHome: string;
  runTmp: string;
  opencodeConfigPath?: string;
  opencodeConfigContent?: string;
}

const PASSTHROUGH_ENV = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'USER', 'LOGNAME'];

/** The child env: an allowlist plus Solomon-set tool variables. Throws if a secret-shaped name slipped in. */
export function buildExternalCoderEnv(input: ChildEnvInput): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of PASSTHROUGH_ENV) {
    const value = input.parentEnv[name];
    if (typeof value === 'string' && value) env[name] = value;
  }
  if (!env.LANG) env.LANG = 'en_US.UTF-8';
  env.HOME = input.runHome;
  env.TMPDIR = input.runTmp;
  env.XDG_CONFIG_HOME = join(input.runHome, '.config');
  env.XDG_DATA_HOME = join(input.runHome, '.local', 'share');
  env.XDG_CACHE_HOME = join(input.runHome, '.cache');
  env.XDG_STATE_HOME = join(input.runHome, '.local', 'state');
  env.TERM = 'dumb';
  env.NO_COLOR = '1';
  // Defence in depth: any non-loopback HTTP(S) the tool attempts (update checks, analytics, model
  // metadata) goes to a dead loopback proxy. The Ollama host itself bypasses it via NO_PROXY.
  let ollamaHost = '';
  try { ollamaHost = new URL(input.baseUrl).hostname.replace(/^\[|\]$/g, ''); } catch { /* checked earlier */ }
  const noProxy = ['localhost', '127.0.0.1', '::1', ...(ollamaHost ? [ollamaHost] : [])].filter((v, i, a) => a.indexOf(v) === i).join(',');
  env.HTTP_PROXY = env.HTTPS_PROXY = env.ALL_PROXY = EGRESS_SINKHOLE_PROXY;
  env.http_proxy = env.https_proxy = env.all_proxy = EGRESS_SINKHOLE_PROXY;
  env.NO_PROXY = env.no_proxy = noProxy;
  if (input.tool === 'aider') {
    env.OLLAMA_API_BASE = input.baseUrl;
    env.AIDER_CHECK_UPDATE = 'false';
    env.AIDER_ANALYTICS = 'false';
    env.LITELLM_LOCAL_MODEL_COST_MAP = 'True';
    env.PYTHONUNBUFFERED = '1';
  } else {
    if (input.opencodeConfigPath) env.OPENCODE_CONFIG = input.opencodeConfigPath;
    if (input.opencodeConfigContent) env.OPENCODE_CONFIG_CONTENT = input.opencodeConfigContent;
    env.OPENCODE_DISABLE_AUTOUPDATE = '1';
    env.OPENCODE_DISABLE_LSP_DOWNLOAD = '1';
    env.OPENCODE_DISABLE_MODELS_FETCH = '1';
    env.OPENCODE_DISABLE_DEFAULT_PLUGINS = '1';
    env.OPENCODE_DISABLE_SHARE = '1';
  }
  for (const name of Object.keys(env)) {
    if (FORBIDDEN_CHILD_ENV.includes(name) || name.startsWith('SOLOMON_') || /(?:API_?KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL)/i.test(name)) {
      throw new Error(`FAIL_CLOSED: external coder env would carry "${name}"`);
    }
  }
  return env;
}

export interface AiderArgvInput {
  model: string;
  messageFile: string;
  files: string[];
  git: boolean;
  historyDir: string;
  mapTokens?: number;
  editFormat?: string;
}

/**
 * Aider argv (Aider ≥ 0.60 option names). Every behaviour that could reach beyond the working dir or
 * the local model is switched off explicitly: no commits, no shell-command suggestions (which
 * --yes-always would otherwise run), no URL scraping, no lint/test commands, no analytics, no update
 * check. Chat/input history go to the private run dir so they never show up in the diff.
 */
export function buildAiderArgv(input: AiderArgvInput): string[] {
  const argv = [
    '--model', `ollama_chat/${input.model}`,
    '--yes-always',
    '--no-auto-commits',
    '--no-dirty-commits',
    '--no-analytics',
    '--no-check-update',
    '--no-show-release-notes',
    '--no-pretty',
    '--no-stream',
    '--no-gitignore',
    '--no-suggest-shell-commands',
    '--no-detect-urls',
    '--no-auto-lint',
    '--no-auto-test',
    '--no-show-model-warnings',
    '--map-tokens', String(Math.max(0, Math.floor(input.mapTokens ?? DEFAULT_AIDER_MAP_TOKENS))),
    '--input-history-file', join(input.historyDir, 'aider.input.history'),
    '--chat-history-file', join(input.historyDir, 'aider.chat.history.md'),
  ];
  if (input.editFormat) argv.push('--edit-format', input.editFormat);
  if (!input.git) argv.push('--no-git');
  argv.push('--message-file', input.messageFile);
  argv.push(...input.files);
  return argv;
}

/** Major version of an `opencode --version` string ("2.0.20", "v2.0.20"); 0 when unknown. */
function opencodeMajorVersion(version: string | null | undefined): number {
  const m = /^v?(\d+)\./.exec(String(version ?? '').trim());
  return m ? Number(m[1]) : 0;
}

/**
 * OpenCode v2 `run` attaches to (or spawns) a background `opencode serve --service` unless it is
 * given `--standalone`. That daemon reparents to launchd, escapes the run's process-group kill and
 * outlives the private HOME this runner deletes: one orphan server per run. v2+ therefore always
 * runs standalone; v1 has no such flag.
 */
export function buildOpencodeArgv(input: { model: string; prompt: string; version?: string | null }): string[] {
  if (!input.prompt.startsWith(EXTERNAL_CODER_PROMPT_HEADER)) {
    throw new Error('FAIL_CLOSED: an OpenCode prompt must start with the fixed Solomon header (never with a flag)');
  }
  const argv = ['run', input.prompt, '--model', `ollama/${input.model}`];
  if (opencodeMajorVersion(input.version) >= 2) argv.push('--standalone');
  return argv;
}

/** The per-run OpenCode config: one local Ollama provider, one model, no sharing, no autoupdate, no shell, no web fetch. */
export function buildOpencodeConfig(input: { baseUrl: string; model: string }): Record<string, unknown> {
  return {
    $schema: 'https://opencode.ai/config.json',
    autoupdate: false,
    share: 'disabled',
    enabled_providers: ['ollama'],
    model: `ollama/${input.model}`,
    provider: {
      ollama: {
        npm: '@ai-sdk/openai-compatible',
        name: 'Ollama (local, Solomon-governed)',
        options: { baseURL: `${input.baseUrl}/v1` },
        models: { [input.model]: { name: input.model } },
      },
    },
    permission: { edit: 'allow', bash: 'deny', webfetch: 'deny' },
    tools: { bash: false, webfetch: false },
  };
}

export function renderExternalCoderPrompt(task: string, files: string[]): string {
  const lines = [
    EXTERNAL_CODER_PROMPT_HEADER,
    'Edit or create ONLY the files listed below, inside the current directory. Do not run shell commands, do not fetch URLs, do not commit.',
  ];
  if (files.length) lines.push(`Files: ${files.join(', ')}`);
  lines.push('', task.trim());
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Snapshot / diff
// ---------------------------------------------------------------------------

interface SnapEntry { kind: 'file' | 'symlink' | 'big'; hash: string }
type Snapshot = Map<string, SnapEntry>;

function hashFile(abs: string): SnapEntry {
  const st = lstatSync(abs);
  if (st.isSymbolicLink()) return { kind: 'symlink', hash: 'symlink' };
  if (st.size > MAX_CHANGED_FILE_BYTES) return { kind: 'big', hash: `big:${st.size}:${st.mtimeMs}` };
  return { kind: 'file', hash: createHash('sha256').update(readFileSync(abs)).digest('hex') };
}

function walkSnapshot(root: string): Snapshot {
  const out: Snapshot = new Map();
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop()!;
    let entries;
    try { entries = readdirSync(join(root, rel), { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (snapshotIgnored(childRel)) continue;
      if (entry.isDirectory()) { stack.push(childRel); continue; }
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      if (out.size >= MAX_SNAPSHOT_FILES) throw new ExternalCoderRefusal('CWD_TOO_LARGE', `more than ${MAX_SNAPSHOT_FILES} files in a non-git working dir`);
      try { out.set(childRel, hashFile(join(root, childRel))); } catch { /* vanished */ }
    }
  }
  return out;
}

function gitDirtyPaths(root: string): string[] {
  const out = execFileSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=no'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
  const parts = String(out).split('\0');
  const paths: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const rec = parts[i];
    if (!rec || rec.length < 4) continue;
    const status = rec.slice(0, 2);
    paths.push(rec.slice(3));
    if (status[0] === 'R' || status[0] === 'C') i += 1; // skip the rename source
  }
  return paths.filter((p) => !snapshotIgnored(p));
}

function gitHead(root: string): string | null {
  try {
    return String(execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 10_000 })).trim() || null;
  } catch {
    return null;
  }
}

function snapshotPaths(root: string, paths: Iterable<string>): Snapshot {
  const out: Snapshot = new Map();
  for (const rel of paths) {
    const abs = join(root, rel);
    try { out.set(rel, hashFile(abs)); } catch { /* absent */ }
  }
  return out;
}

interface DiffOutcome { created: string[]; modified: string[]; deleted: string[]; changes: CodingFileChange[]; ignored: string[]; error: string | null }

function diffSnapshots(root: string, before: Snapshot, after: Snapshot, baselineAbsent: (rel: string) => boolean): DiffOutcome {
  const created: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];
  const ignored: string[] = [];
  const changes: CodingFileChange[] = [];
  let total = 0;
  let error: string | null = null;
  const keys = new Set([...before.keys(), ...after.keys()]);
  for (const rel of [...keys].sort()) {
    const a = before.get(rel);
    const b = after.get(rel);
    if (a && b && a.hash === b.hash) continue;
    if (!b) { deleted.push(rel); continue; }
    if (b.kind !== 'file') { ignored.push(`${rel} (${b.kind === 'symlink' ? 'symlink — not followed' : `larger than ${MAX_CHANGED_FILE_BYTES} bytes`})`); continue; }
    const isNew = !a && baselineAbsent(rel);
    const content = readFileSync(join(root, rel), 'utf8');
    total += Buffer.byteLength(content);
    if (changes.length >= MAX_CHANGED_FILES || total > MAX_CHANGED_TOTAL_BYTES) { error = `changed output exceeds the cap (${MAX_CHANGED_FILES} files / ${MAX_CHANGED_TOTAL_BYTES} bytes)`; break; }
    (isNew ? created : modified).push(rel);
    changes.push({ path: rel, content, action: isNew ? 'create' : 'modify' });
  }
  return { created, modified, deleted, changes, ignored, error };
}

// ---------------------------------------------------------------------------
// Process execution
// ---------------------------------------------------------------------------

interface ProcOutcome { exitCode: number | null; signal: string | null; timedOut: boolean; aborted: boolean; stdout: string; stderr: string; spawnError: string | null }

function capped(): { push: (chunk: Buffer) => void; text: () => string } {
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  return {
    push: (chunk) => {
      if (size >= OUTPUT_CAP_BYTES) { truncated = true; return; }
      const room = OUTPUT_CAP_BYTES - size;
      chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
      size += Math.min(chunk.length, room);
      if (chunk.length > room) truncated = true;
    },
    text: () => Buffer.concat(chunks).toString('utf8') + (truncated ? `\n[output truncated at ${OUTPUT_CAP_BYTES} bytes]` : ''),
  };
}

function killGroup(pid: number, sig: NodeJS.Signals): void {
  try { process.kill(-pid, sig); } catch { /* group already gone */ }
}

function runProcess(bin: string, argv: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal; killGraceMs: number }): Promise<ProcOutcome> {
  return new Promise((resolvePromise) => {
    const out = capped();
    const err = capped();
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let child: ChildProcess;
    try {
      // detached: the child leads its own process group, so the timeout kills every descendant.
      child = spawn(bin, argv, { cwd: opts.cwd, env: opts.env, shell: false, detached: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      resolvePromise({ exitCode: null, signal: null, timedOut: false, aborted: false, stdout: '', stderr: '', spawnError: error instanceof Error ? error.message : String(error) });
      return;
    }
    const pid = child.pid;
    child.stdout?.on('data', (c: Buffer) => out.push(c));
    child.stderr?.on('data', (c: Buffer) => err.push(c));
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const terminate = (): void => {
      if (!pid) return;
      killGroup(pid, 'SIGTERM');
      graceTimer = setTimeout(() => killGroup(pid, 'SIGKILL'), opts.killGraceMs);
    };
    const timer = setTimeout(() => { timedOut = true; terminate(); }, opts.timeoutMs);
    const onAbort = (): void => { aborted = true; terminate(); };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    const finish = (o: Omit<ProcOutcome, 'stdout' | 'stderr' | 'timedOut' | 'aborted'>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      opts.signal?.removeEventListener('abort', onAbort);
      // Reap anything the tool left running in its group (a server it spawned, a stuck helper).
      if (pid) killGroup(pid, 'SIGKILL');
      resolvePromise({ ...o, timedOut, aborted, stdout: out.text(), stderr: err.text() });
    };
    child.on('error', (e: Error) => finish({ exitCode: null, signal: null, spawnError: e.message }));
    child.on('close', (code: number | null, sig: NodeJS.Signals | null) => finish({ exitCode: code, signal: sig, spawnError: null }));
  });
}

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

export function externalCoderAuditPath(): string {
  return join(getDataRoot(), 'audit', 'external-coding-agents.jsonl');
}

function defaultAudit(record: ExternalCodingAuditRecord): void {
  try {
    const path = externalCoderAuditPath();
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify(record)}\n`, 'utf8');
  } catch { /* an unwritable audit dir never turns into a fake success; the record is still returned */ }
}

export function formatExternalCoderAuditLine(r: ExternalCodingAuditRecord): string {
  return `[external-coder] actor=${r.actor} tool=${r.tool} version=${r.version ?? '-'} model=${r.model ?? '-'} durationMs=${r.durationMs} filesChanged=${r.filesChanged.length} exitCode=${r.exitCode ?? '-'} ok=${r.ok}${r.refused ? ` refused=${r.refused}` : ''}`;
}

// ---------------------------------------------------------------------------
// The runner
// ---------------------------------------------------------------------------

export function resolveExternalCoderTimeoutMs(env: NodeJS.ProcessEnv = process.env, requested?: number): number {
  const raw = requested ?? Number(env.SOLOMON_EXTERNAL_CODER_TIMEOUT_MS ?? '');
  if (Number.isFinite(raw) && raw > 0) return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.floor(raw)));
  return DEFAULT_EXTERNAL_CODER_TIMEOUT_MS;
}

function defaultSlot(residency: Partial<CoderResidencyDeps> | false | undefined) {
  return async <T>(owner: string, task: () => Promise<T>, opts: { deadlineMs: number; signal?: AbortSignal; model: string; baseUrl: string }): Promise<T> => {
    const route = coderResidencyRoute({ ...process.env, SOLOMON_LOCAL_CODING_MODEL_URL: opts.baseUrl });
    return withCoderSlot(owner, task, {
      deadlineMs: opts.deadlineMs,
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(residency === false || !route.residency
        ? { residency: false as const }
        : { coderModel: opts.model, ...(residency ? { residency } : {}) }),
    });
  };
}

/** How much of a failed tool's stderr reaches the operator's diagnostic (the audit reason caps at 1,000). */
export const EXTERNAL_CODER_STDERR_TAIL_CHARS = 600;

/**
 * The operator-facing TAIL of a tool's stderr: secrets are scrubbed (the shared output-rail scrubber)
 * and the private per-run directory (the child's HOME/TMPDIR) is replaced by a placeholder over the
 * WHOLE stream first, and only then is the tail taken — slicing first could cut a secret in half and
 * leave an unscrubbable fragment. Empty when the tool printed nothing to stderr.
 */
export function externalCoderStderrTail(stderr: string, privatePaths: string[] = [], maxChars = EXTERNAL_CODER_STDERR_TAIL_CHARS): string {
  let text = scrubSecretsFromString(String(stderr ?? ''));
  for (const p of privatePaths.filter((x) => x && x.length > 1).sort((a, b) => b.length - a.length)) text = text.split(p).join('<run-dir>');
  text = text.replace(/\s+$/, '');
  if (!text.trim()) return '';
  return text.length > maxChars ? `…${text.slice(-maxChars)}` : text;
}

function realpathOrSelf(p: string): string {
  try { return realpathSync(p); } catch { return p; }
}

/**
 * Run one external coding agent. Never throws for a governed refusal: every outcome — refused,
 * failed, timed out, no diff, success — comes back as a result with an audit record.
 */
export async function runExternalCodingAgent(input: ExternalCodingRunInput, deps: ExternalCodingRunDeps = {}): Promise<ExternalCodingRunResult> {
  const env = input.env ?? process.env;
  const started = Date.now();
  const audit = deps.audit ?? defaultAudit;
  let version: string | null = null;
  let model: string | null = null;
  let baseUrl: string | null = null;
  let realCwd = input.cwd;
  let argvForReport: string[] = [];

  const finish = (partial: Partial<ExternalCodingRunResult> & { ok: boolean; reason: string }): ExternalCodingRunResult => {
    const changedFiles = [...(partial.createdFiles ?? []), ...(partial.modifiedFiles ?? []), ...(partial.deletedFiles ?? [])];
    const record: ExternalCodingAuditRecord = {
      at: new Date().toISOString(),
      actor: input.actor,
      tool: input.tool,
      version,
      model,
      baseUrl,
      cwd: realCwd,
      durationMs: Date.now() - started,
      filesChanged: changedFiles,
      exitCode: partial.exitCode ?? null,
      timedOut: Boolean(partial.timedOut),
      ok: partial.ok,
      refused: partial.refused ?? null,
      reason: partial.reason.slice(0, 1_000),
    };
    audit(record);
    return {
      tool: input.tool, version, model, baseUrl,
      exitCode: null, signal: null, timedOut: false, refused: null,
      createdFiles: [], modifiedFiles: [], deletedFiles: [], changes: [], ignored: [],
      stdout: '', stderr: '', argv: argvForReport,
      ...partial,
      durationMs: record.durationMs,
      audit: record,
    };
  };
  const refuse = (code: string, reason: string): ExternalCodingRunResult => finish({ ok: false, refused: code, reason: `${code}: ${reason}` });

  // 1. The tool must really be installed.
  const found = discoverExternalCoder(input.tool, env, deps.commonDirs ? { commonDirs: deps.commonDirs } : {});
  version = found.version;
  if (found.state !== 'AVAILABLE' || !found.binPath) return refuse(found.state, found.reason);

  // 2. Local model only.
  const resolved = await (deps.resolveModel ?? resolveExternalCoderModel)(env);
  model = resolved.model;
  baseUrl = resolved.baseUrl;
  if (!resolved.ok || !resolved.model || !resolved.baseUrl) return refuse('NO_LOCAL_CODER', resolved.reason);
  try {
    assertExternalCoderBaseUrlAllowed(resolved.baseUrl, env);
  } catch (error) {
    return refuse('NON_LOOPBACK_BASE_URL', `${resolved.baseUrl} is not loopback and network policy does not allow it (${error instanceof Error ? error.message : String(error)})`);
  }
  // 2b. The licence denylist is checked against the WEIGHTS, not just the tag: an `ollama cp` alias
  //     (same digest), a Modelfile FROM a denied model, or GGUF metadata declaring the non-commercial
  //     licence is refused. Only "nothing can be served under this name" passes unverified.
  const licence = await (deps.verifyModelLicence ?? ((m: string, u: string) => verifyModelLicenceIdentity(m, u, { isDeniedName: isNonCommercialModel })))(resolved.model, resolved.baseUrl);
  if (!licenceVerdictAllowsUse(licence)) {
    return licence.verdict === 'DENIED'
      ? refuse('NON_COMMERCIAL_MODEL', `${licence.reason} (${licence.basis}); install qwen2.5-coder:1.5b`)
      : refuse('MODEL_IDENTITY_UNVERIFIED', licence.reason);
  }
  // 2c. OpenCode on a coder too small to emit real tool calls cannot produce a diff: refuse before spawning.
  if (input.tool === 'opencode') {
    const fit = opencodeCoderFit(resolved.model, env);
    if (!fit.ok) return refuse('CODER_TOO_SMALL_FOR_TOOL', fit.reason ?? 'coder too small for OpenCode');
  }

  // 3. Working dir + files.
  let files: string[];
  try {
    realCwd = assertSafeWorkingDir(input.cwd, deps);
    files = resolveContainedFiles(realCwd, input.files);
  } catch (error) {
    if (error instanceof ExternalCoderRefusal) return refuse(error.code, error.message);
    return refuse('CWD_INVALID', error instanceof Error ? error.message : String(error));
  }
  const planted = plantedConfig(input.tool, realCwd);
  if (planted) return refuse('PLANTED_TOOL_CONFIG', `the working dir contains ${planted}, which would let the directory (not Solomon) configure ${input.tool}`);
  const prompt = renderExternalCoderPrompt(String(input.prompt ?? ''), files);
  if (!String(input.prompt ?? '').trim()) return refuse('EMPTY_PROMPT', 'no task was given');
  if (prompt.length > MAX_PROMPT_CHARS) return refuse('PROMPT_TOO_LARGE', `${prompt.length} chars > ${MAX_PROMPT_CHARS}`);

  // 4. Private run dir (HOME, TMPDIR, prompt file, tool config, history) outside the working dir.
  const runDir = mkdtempSync(join(tmpdir(), 'solomon-extcoder-run-'));
  const runHome = join(runDir, 'home');
  const runTmp = join(runDir, 'tmp');
  mkdirSync(runHome, { recursive: true });
  mkdirSync(runTmp, { recursive: true });
  try {
    const isGit = gitToplevel(realCwd) === realCwd;
    let before: Snapshot;
    let dirtyBefore: Set<string> = new Set();
    let headBefore: string | null = null;
    try {
      if (isGit) {
        headBefore = gitHead(realCwd);
        dirtyBefore = new Set(gitDirtyPaths(realCwd));
        before = snapshotPaths(realCwd, new Set([...dirtyBefore, ...files]));
      } else {
        before = walkSnapshot(realCwd);
      }
    } catch (error) {
      if (error instanceof ExternalCoderRefusal) return refuse(error.code, error.message);
      return refuse('SNAPSHOT_FAILED', error instanceof Error ? error.message : String(error));
    }

    let argv: string[];
    let childEnv: NodeJS.ProcessEnv;
    if (input.tool === 'aider') {
      const messageFile = join(runDir, 'prompt.md');
      writeFileSync(messageFile, prompt, { encoding: 'utf8', mode: 0o600 });
      const editFormat = String(env.SOLOMON_AIDER_EDIT_FORMAT ?? '').trim();
      argv = buildAiderArgv({
        model: resolved.model, messageFile, files, git: isGit, historyDir: runDir,
        mapTokens: Number(env.SOLOMON_AIDER_MAP_TOKENS ?? '') > 0 ? Number(env.SOLOMON_AIDER_MAP_TOKENS) : DEFAULT_AIDER_MAP_TOKENS,
        ...(/^[a-z-]{1,32}$/.test(editFormat) ? { editFormat } : {}),
      });
      childEnv = buildExternalCoderEnv({ tool: 'aider', parentEnv: env, baseUrl: resolved.baseUrl, runHome, runTmp });
      argvForReport = argv;
    } else {
      const config = JSON.stringify(buildOpencodeConfig({ baseUrl: resolved.baseUrl, model: resolved.model }), null, 2);
      const configPath = join(runDir, 'opencode.json');
      writeFileSync(configPath, config, { encoding: 'utf8', mode: 0o600 });
      argv = buildOpencodeArgv({ model: resolved.model, prompt, version });
      childEnv = buildExternalCoderEnv({ tool: 'opencode', parentEnv: env, baseUrl: resolved.baseUrl, runHome, runTmp, opencodeConfigPath: configPath, opencodeConfigContent: config });
      argvForReport = argv.map((a, i) => (i === 1 ? `<prompt ${prompt.length} chars>` : a));
    }

    // 5. Run under the 8GB coder slot, with a hard wall-clock box.
    const timeoutMs = resolveExternalCoderTimeoutMs(env, input.timeoutMs);
    const slot = deps.slot ?? defaultSlot(deps.residency);
    let proc: ProcOutcome;
    try {
      proc = await slot(`external-coder:${input.tool}:${input.actor}`, () => runProcess(found.binPath!, argv, {
        cwd: realCwd, env: childEnv, timeoutMs, ...(input.signal ? { signal: input.signal } : {}), killGraceMs: deps.killGraceMs ?? 2_000,
      }), { deadlineMs: timeoutMs + 60_000, ...(input.signal ? { signal: input.signal } : {}), model: resolved.model, baseUrl: resolved.baseUrl });
    } catch (error) {
      return refuse('HEAVY_JOB_REFUSED', `the 8GB coder slot did not admit the run (${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}); the tool was not started`);
    }

    // A failure must carry what the tool itself said: a bounded, scrubbed tail of its stderr.
    const stderrTail = externalCoderStderrTail(proc.stderr, [runDir, realpathOrSelf(runDir)]);
    const withStderr = (reason: string): string => stderrTail ? `${reason}; ${input.tool} stderr (tail): ${stderrTail}` : `${reason}; ${input.tool} printed nothing on stderr`;

    // 6. Diff the working dir.
    let diff: DiffOutcome;
    try {
      if (isGit) {
        const dirtyAfter = gitDirtyPaths(realCwd);
        const candidates = new Set([...dirtyBefore, ...dirtyAfter, ...files]);
        // A tool that committed despite --no-auto-commits moved HEAD: its committed files are changes too.
        const headAfter = gitHead(realCwd);
        if (headBefore && headAfter && headAfter !== headBefore) {
          const moved = execFileSync('git', ['diff', '--name-only', '-z', headBefore, headAfter], { cwd: realCwd, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 30_000 });
          for (const rel of String(moved).split('\0').filter(Boolean)) if (!snapshotIgnored(rel)) candidates.add(rel);
        }
        const after = snapshotPaths(realCwd, candidates);
        // A path clean before the run was at its HEAD content; compare against that via git's own hash.
        for (const rel of candidates) {
          if (before.has(rel) || dirtyBefore.has(rel)) continue;
          try {
            const blob = execFileSync('git', ['show', `${headBefore ?? 'HEAD'}:${rel}`], { cwd: realCwd, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000, maxBuffer: 2 * MAX_CHANGED_FILE_BYTES });
            before.set(rel, { kind: 'file', hash: createHash('sha256').update(blob).digest('hex') });
          } catch { /* not in HEAD: new */ }
        }
        diff = diffSnapshots(realCwd, before, after, (rel) => !before.has(rel));
      } else {
        diff = diffSnapshots(realCwd, before, walkSnapshot(realCwd), () => true);
      }
    } catch (error) {
      return finish({ ok: false, exitCode: proc.exitCode, signal: proc.signal, timedOut: proc.timedOut, stdout: proc.stdout, stderr: proc.stderr, reason: withStderr(`DIFF_FAILED: ${error instanceof Error ? error.message : String(error)}`) });
    }

    const base = {
      exitCode: proc.exitCode, signal: proc.signal, timedOut: proc.timedOut,
      createdFiles: diff.created, modifiedFiles: diff.modified, deletedFiles: diff.deleted,
      changes: diff.changes, ignored: diff.ignored, stdout: proc.stdout, stderr: proc.stderr,
    };
    if (proc.spawnError) return finish({ ...base, ok: false, reason: withStderr(`SPAWN_FAILED: ${proc.spawnError}`) });
    if (proc.timedOut) return finish({ ...base, ok: false, reason: withStderr(`TIMEOUT: ${input.tool} exceeded ${timeoutMs}ms; its process group was killed`) });
    if (proc.aborted) return finish({ ...base, ok: false, reason: `CANCELLED: the caller aborted the ${input.tool} run; its process group was killed` });
    if (proc.exitCode !== 0) return finish({ ...base, ok: false, reason: withStderr(`NONZERO_EXIT: ${input.tool} exited ${proc.exitCode ?? proc.signal}; its changes are not trusted`) });
    if (diff.error) return finish({ ...base, ok: false, reason: `OUTPUT_TOO_LARGE: ${diff.error}` });
    if (diff.changes.length === 0) {
      return finish({ ...base, ok: false, reason: withStderr(`NO_DIFF: ${input.tool} exited 0 but created or modified no file${diff.deleted.length ? ` (it only deleted ${diff.deleted.join(', ')})` : ''}`) });
    }
    return finish({ ...base, ok: true, reason: `${input.tool} ${version ?? ''} on local ${resolved.model}: ${diff.created.length} created, ${diff.modified.length} modified${diff.deleted.length ? `, ${diff.deleted.length} deleted` : ''}` });
  } finally {
    try { rmSync(runDir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

// ---------------------------------------------------------------------------
// Opt-in + readiness
// ---------------------------------------------------------------------------

/** Which external coders the operator opted into (SOLOMON_EXTERNAL_CODER=aider|opencode|auto; comma lists allowed). */
export function externalCoderOptIn(env: NodeJS.ProcessEnv = process.env): ExternalCodingTool[] {
  const raw = String(env.SOLOMON_EXTERNAL_CODER ?? '').trim().toLowerCase();
  if (!raw || ['0', 'off', 'false', 'no', 'none'].includes(raw)) return [];
  const parts = raw.split(/[\s,]+/).filter(Boolean);
  if (parts.includes('auto') || parts.includes('all')) return [...EXTERNAL_CODING_TOOLS];
  return EXTERNAL_CODING_TOOLS.filter((tool) => parts.includes(tool));
}

export interface ExternalCodingAgentReadiness {
  tool: ExternalCodingTool;
  providerId: string;
  label: string;
  install: ExternalCoderInstallState;
  version: string | null;
  binPath: string | null;
  optedIn: boolean;
  localCoderReady: boolean;
  model: string | null;
  selectable: boolean;
  summary: string;
}

const LABEL: Record<ExternalCodingTool, string> = { aider: 'Aider', opencode: 'OpenCode' };

export function externalCodingAgentReadiness(env: NodeJS.ProcessEnv = process.env, opts: { commonDirs?: string[] } = {}): ExternalCodingAgentReadiness[] {
  const optIn = externalCoderOptIn(env);
  const coder = resolveExternalCoderModelSync(env);
  const urlOk = coder.baseUrl ? (() => { try { assertExternalCoderBaseUrlAllowed(coder.baseUrl!, env); return true; } catch { return false; } })() : false;
  return EXTERNAL_CODING_TOOLS.map((tool) => {
    const found = discoverExternalCoder(tool, env, opts);
    const optedIn = optIn.includes(tool);
    const localCoderReady = coder.ok && urlOk;
    const fit = tool === 'opencode' && coder.ok ? opencodeCoderFit(coder.model, env) : { ok: true, reason: null };
    const selectable = found.state === 'AVAILABLE' && optedIn && localCoderReady && fit.ok;
    const install = found.state === 'AVAILABLE' ? `available (v${found.version})` : found.state === 'NOT_INSTALLED' ? 'not installed' : 'installed, version probe failed';
    const extra = found.state !== 'AVAILABLE' ? ''
      : !optedIn ? ' — not opted in (set SOLOMON_EXTERNAL_CODER=auto)'
      : !localCoderReady ? ` — waiting for the local Ollama coder (${coder.reason})`
      : !fit.ok ? ` — not used: ${fit.reason}`
      : ` — active for edit/repair requests on local ${coder.model}`;
    return {
      tool, providerId: `${tool}-local`, label: LABEL[tool], install: found.state, version: found.version, binPath: found.binPath,
      optedIn, localCoderReady, model: coder.model, selectable, summary: `${LABEL[tool]}: ${install}${extra}`,
    };
  });
}
