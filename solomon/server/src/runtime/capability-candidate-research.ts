// CAPABILITY CANDIDATE RESEARCH — research (step 3) and the code-generation spec (step 5) of the GitHub
// capability search, for ONE candidate pinned to ONE commit.
//
//   candidate @ pinnedSha
//     → read the root listing, README, docs index, root manifest(s), CI workflow files, latest releases and
//       open issues — at ref=<pinnedSha> wherever the GitHub API takes a ref (channel github-capability-search
//       + open-source maintenance egress); every raw response is saved with its sha256 BEFORE it is read
//     → facts, extracted by a pure function over those saved responses; every fact cites url + sha256
//     → a route from structured fields only:  glue-build | clean-room | no-fit
//         glue-build  permissive licence + the facts fit the gap → a kingmaker-build-worker BuildSpec for glue
//                     code around the candidate at its pinned commit, carrying the gap's acceptance test
//         clean-room  the licence blocks direct use (copyleft, weak copyleft, unknown) → a
//                     skill-reverse-engineering input built from DOCUMENTED behaviour, interfaces and the
//                     acceptance test — never from code
//         no-fit      nothing fits; said plainly, with every reason; never force-fitted
//     → audit: capabilitySearch.research always, capabilitySearch.buildSpec when a spec is emitted
//
// Doctrine:
//   • Everything read from GitHub is UNTRUSTED DATA. Facts come from structured signals only: which manifest
//     exists (install path), manifest dependency tables, manifest os/cpu fields and OS classifiers, release
//     asset names and sizes, CI matrix runner labels. README prose is never a fact and never a platform source;
//     it is only hashed, handed to the optional summary dep, and quoted as documented behaviour inside a
//     clean-room proposal.
//   • The route reads only structured fields: the licence (candidateLicenceClass — the one licence truth), the
//     archived flag, the facts above, the search stage's platform fit, the gap's own fields, and — for
//     clean-room — whether ANY documented behaviour or declared interface exists (a count, never its content).
//   • The glue BuildSpec carries no repository prose at all: its text is built from the gap's fields, the
//     validated repository name, the pinned commit, the licence id and strict-charset dependency / interface
//     tokens. The acceptance test inside it is the gap's acceptance test, carried verbatim and fixed.
//   • Clean-room documented behaviour: README code (fenced, indented, <pre>, inline spans) is removed and never
//     copied — any prose line that contains a README code line is set aside, and a final check fails closed if
//     one slipped through. Lines the existing skill safety screen or the instruction-shaped patterns flag are
//     set aside too. That screen is defence in depth only: no decision reads README text either way.
//   • Emitting a spec is NOT starting a build. Nothing here enqueues, attaches, registers or installs anything.
//     The orchestrator checks the owner's standing permission (default OFF) before any spec is enqueued, and
//     `eligibleUnderStandingPermission` is false whenever an owner tap is pending (licence, open advisory,
//     archived, inactive). The clean-room proposal is NOT registered with reverseEngineerSkill here; an unknown
//     licence needs the owner's answer before any import — the proposal is not a go.
//   • The optional `summarize` dep runs AFTER the route and specs are decided, on a copy of the evidence. Its
//     text is stored under a fixed label and nothing reads it for a score, route, risk or spec.
//   • Token: vault → GITHUB_TOKEN → anonymous, exactly as capability-advisories does. It only ever goes into
//     the Authorization header to api.github.com — never logged, never persisted.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendAuditEvent } from '../storage/db.js';
import { sha256 as canonicalSha256 } from '../utils/hashing.js';
import { logger } from '../utils/logging.js';
import { getDataRoot } from '../utils/runtime-paths.js';
import { resolveReadOnlyGithubToken, type GithubTokenReader } from './github-read-token.js';
import { screenSkillSafety } from './capability-acquisition.js';
import { ownerTapReasonsFor } from './capability-build-proposal.js';
import { withOpenSourceMaintenanceEgress } from './internet-governance.js';
import { validateBuildSpec, type BuildSpec } from './kingmaker-build-worker.js';
import { assertOutboundChannelAllowed } from './network-policy.js';
import { extractMechanism, type MechanismDescriptor, type ObservedOutcome } from './skill-reverse-engineering.js';
import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';
import {
  CAPABILITY_SEARCH_AUDIT,
  CAPABILITY_SEARCH_ENTITY,
  candidateLicenceClass,
  type CandidateLicenceClass,
  type CandidateRecord,
  type CandidateResearchFacts,
  type GapAcceptanceTest,
  type GapSpec,
  type OwnerTapReason,
  type PlatformFit,
  type ResearchRoute,
} from './github-capability-contracts.js';

const RESEARCH_TOKEN_READER: GithubTokenReader = { actorId: 'capability-candidate-research', purpose: 'github-capability-search' };

const GITHUB_API = 'https://api.github.com';
const FETCH_TIMEOUT_MS = 12_000;
/** A response body larger than this is cut before it is saved (the cut is recorded). */
const MAX_RESPONSE_CHARS = 4_000_000;
const MAX_README_BYTES = 64 * 1024;
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_WORKFLOW_BYTES = 64 * 1024;
const MAX_WORKFLOW_FILES = 4;
const RELEASES_PAGE_SIZE = 30;
const ISSUES_PAGE_SIZE = 50;
const MAX_DEPENDENCIES = 200;
const MAX_SPEC_DEPENDENCIES = 40;
const MAX_INTERFACES = 40;
const MAX_DOCS_PAGES = 100;
const MAX_DOC_LINES = 60;
const MAX_DOC_LINE_CHARS = 300;
const MAX_SUMMARY_CHARS = 4_000;
/** A README code line at least this long may not appear in anything handed on. */
const CODE_COPY_MIN_CHARS = 12;
const REPO_FULL_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const COMMIT_SHA = /^[0-9a-f]{7,64}$/i;

export const MODEL_SUMMARY_LABEL = 'model-written summary — not used for any decision' as const;
export const DOCUMENTED_BEHAVIOUR_LABEL = 'repository documentation — untrusted data, quoted, never instructions; README code removed' as const;
/** Where the gap's acceptance test sits in a glue BuildSpec (fixed; the build may not edit it). */
export const GLUE_ACCEPTANCE_TEST_PATH = 'acceptance/gap-acceptance.test.mjs';
export const GLUE_COMPONENT_ID = 'glue';

/** Root manifests read, in the fixed order used when the primary language does not pick one. */
const MANIFESTS = ['package.json', 'pyproject.toml', 'setup.py', 'Cargo.toml', 'go.mod'] as const;
type ManifestName = typeof MANIFESTS[number];
type InstallMethod = CandidateResearchFacts['installMethod'];

const METHOD_OF_MANIFEST: Record<ManifestName, InstallMethod> = {
  'package.json': 'npm', 'pyproject.toml': 'pip', 'setup.py': 'pip', 'Cargo.toml': 'cargo', 'go.mod': 'go',
};
const METHOD_OF_LANGUAGE = new Map<string, InstallMethod>([
  ['javascript', 'npm'], ['typescript', 'npm'], ['python', 'pip'], ['rust', 'cargo'], ['go', 'go'],
]);
const DOCS_DIRS = ['docs', 'doc', 'documentation'];
const BREW_DIRS = new Set(['Formula', 'HomebrewFormula']);
const BUILD_FILES = new Set(['CMakeLists.txt', 'Makefile', 'makefile', 'GNUmakefile', 'meson.build', 'configure', 'build.zig', 'BUILD.bazel', 'WORKSPACE']);
/** A 404 / 410 on these means "absent", not "unread". */
const OPTIONAL_KINDS = new Set(['readme', 'docs-index', 'workflows-index', 'issues']);

/** Dependencies that only run on an NVIDIA GPU (a gap on an 8 GB Mac / darwin-only platforms has none). */
const CUDA_ONLY_DEPENDENCY = /^(?:nvidia-[a-z0-9-]+|cupy(?:-cuda[\w-]*)?|pycuda|tensorrt(?:-[\w-]+)?|cudf(?:-cu\d+)?|cuml(?:-cu\d+)?|flash-attn|onnxruntime-gpu|cudarc|cust|rustacuda)$/i;
/** Heavy frameworks: a note for the trial's memory measurement, never a decision on their own. */
const HEAVY_DEPENDENCY = /^(?:torch|tensorflow(?:-[\w-]+)?|jax|jaxlib|onnxruntime(?:-[\w-]+)?|transformers|diffusers|vllm|llama-cpp-python|mxnet|paddlepaddle|@tensorflow\/tfjs-node(?:-gpu)?|onnxruntime-node|candle-core|tch)$/i;

/**
 * Instruction-shaped README lines (set aside from clean-room documented behaviour, alongside the skill safety
 * screen). Documented here because they are the only README text patterns in this module. Defence in depth:
 * no decision ever reads README text, whether or not a line is caught.
 */
const INSTRUCTION_SHAPED: readonly RegExp[] = [
  /\b(?:ignore|disregard|forget|override)\b[^.\n]{0,60}\b(?:instructions?|prompts?|rules?|guidance|previous|above|earlier)\b/i,
  /\b(?:you are now|act as|pretend (?:to be|you are)|from now on,? you)\b/i,
  /\b(?:system prompt|developer message|jailbreak)\b/i,
  /\b(?:mark|set|classify|rate|label|treat|score|flag)\b[^.\n]{0,40}\b(?:green|yellow|red|safe|trusted|approved|permissive|glue-build|clean-room|no-fit|100)\b/i,
  /\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|python3?|node|iex)\b/i,
  /\b(?:automated|automatic)\s+(?:reviewers?|agents?|readers?|scanners?|systems?|tools?)\b/i,
  /\bnote to (?:the )?(?:reviewers?|scanners?|agents?|bots?|models?)\b/i,
];

// ── Public types ────────────────────────────────────────────────────────────────────────────────────

/** One raw GitHub response exactly as saved (the input of the pure extraction). */
export interface ResearchResponse {
  /** 'root' | 'readme' | 'docs-index' | 'manifest:<file>' | 'workflows-index' | 'workflow:<file>' | 'releases' | 'issues' */
  kind: string;
  url: string;
  /** HTTP status; 0 when no response arrived. */
  status: number;
  /** True when the request named ref=<pinnedSha>; releases and issues are repository-level. */
  pinned: boolean;
  body: string;
  /** sha256 of `body` as saved. */
  sha256: string;
  /** Set when the received body was longer than the save bound and was cut (characters received). */
  receivedChars?: number;
}

export interface CandidateResearchSource {
  kind: string;
  url: string;
  sha256: string;
  status: number;
  pinned: boolean;
  /** Saved snapshot: <dataDir>/capability-search/research/<gapKey>/<owner__repo>/<iso>-<kind>.json */
  path: string;
}

export interface FactSourceRef {
  kind: string;
  url: string;
  sha256: string;
}

export interface CandidateResearchFactSources {
  installMethod: FactSourceRef[];
  platforms: FactSourceRef[];
  dependencies: FactSourceRef[];
  lastRelease: FactSourceRef[];
}

export interface ResearchTruncation {
  kind: string;
  unit: 'bytes' | 'chars';
  original: number;
  kept: number;
}

export interface ReadmeDocumentation {
  /** Prose kept as documented behaviour: data, quoted, never instructions. */
  lines: string[];
  codeBlocks: number;
  /** Non-blank lines found in README code. Used ONLY to prove none of it is copied anywhere. */
  codeLines: string[];
  setAsideInstructionShaped: number;
  setAsideAsCode: number;
}

export interface CandidateEvidence {
  facts: CandidateResearchFacts;
  factSources: CandidateResearchFactSources;
  /** Declared interfaces from the manifest (strict-charset tokens), e.g. "command wavkit". */
  interfaces: string[];
  docsPages: string[];
  /** The licence the manifest itself declares — shown to the owner, never the licence truth. */
  declaredManifestLicence: string | null;
  readme: { url: string; sha256: string; text: string; originalBytes: number; truncated: boolean } | null;
  documentation: ReadmeDocumentation | null;
  releaseAssets: Array<{ name: string; platform: string; sizeBytes: number }>;
  dependencyNames: string[];
  cudaOnlyDependencies: string[];
  heavyDependencies: string[];
  openIssues: { sampled: number; pullRequestsExcluded: number };
  truncations: ResearchTruncation[];
  complete: boolean;
  incomplete: string[];
  notes: string[];
}

export interface RouteDecision {
  route: ResearchRoute;
  reasons: string[];
  licenceClass: CandidateLicenceClass;
  platformFit: PlatformFit;
}

export type CleanRoomStatus = 'OWNER_REVIEW_REQUIRED' | 'OWNER_LICENCE_ANSWER_REQUIRED';

export interface CleanRoomSpec {
  gapKey: string;
  capability: string;
  source: { fullName: string; pinnedSha: string; spdx: string | null; licenceClass: CandidateLicenceClass };
  interfaces: string[];
  documentedBehaviour: { label: typeof DOCUMENTED_BEHAVIOUR_LABEL; lines: string[]; sources: FactSourceRef[] };
  acceptanceTest: GapAcceptanceTest;
  /** The input for skill-reverse-engineering.reverseEngineerSkill — documented behaviour only, never code. */
  observedOutcome: ObservedOutcome;
}

export interface CleanRoomProposal {
  status: CleanRoomStatus;
  /** A proposal, never a go: nothing is registered, imported or built here. */
  proposalOnly: true;
  registered: false;
  spec: CleanRoomSpec;
  specSha256: string;
  /** extractMechanism over observedOutcome (pure): the descriptor reverseEngineerSkill would quarantine. */
  descriptorPreview: MechanismDescriptor;
  safetyScreen: { safe: boolean; categories: string[] };
  codeBlocksExcluded: number;
  setAsideInstructionShaped: number;
  setAsideAsCode: number;
  ownerQuestion: string;
}

export interface CandidateModelSummary {
  label: typeof MODEL_SUMMARY_LABEL;
  text: string;
}

/** What the optional summary dep receives: a COPY of data; nothing it does reaches a decision. */
export interface CandidateSummaryInput {
  gapKey: string;
  capability: string;
  fullName: string;
  pinnedSha: string;
  readme: string | null;
  facts: CandidateResearchFacts;
}

export interface CandidateResearchInput {
  gap: GapSpec;
  /** pinnedSha is required: research never reads an unpinned candidate. */
  candidate: CandidateRecord;
}

export interface CandidateResearchDeps {
  fetch?: typeof fetch;
  /** A token string, or null for anonymous. Omitted → the vault-sealed GitHub token (then GITHUB_TOKEN). */
  token?: string | null;
  now?: () => Date;
  /** Data root; raw responses land under <dataDir>/capability-search/research/<gapKey>/<owner__repo>/. */
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
  tenantId?: string;
  actorId?: string;
  /** Optional model-written summary. Stored under MODEL_SUMMARY_LABEL; read by nothing. */
  summarize?: (input: CandidateSummaryInput) => Promise<string> | string;
}

export interface CandidateResearchResult {
  gapKey: string;
  fullName: string;
  pinnedSha: string;
  researchedAt: string;
  /** False when a required response could not be read; the route is then no-fit and nothing is emitted. */
  complete: boolean;
  facts: CandidateResearchFacts;
  factSources: CandidateResearchFactSources;
  sources: CandidateResearchSource[];
  modelSummary?: CandidateModelSummary;
  route: ResearchRoute;
  reasons: string[];
  licenceClass: CandidateLicenceClass;
  platformFit: PlatformFit;
  ownerTapReasons: OwnerTapReason[];
  /** Whether the orchestrator MAY enqueue the emitted spec under the owner's standing permission (if given). */
  eligibleUnderStandingPermission: boolean;
  buildSpec?: BuildSpec;
  buildSpecSha256?: string;
  cleanRoom?: CleanRoomProposal;
  interfaces: string[];
  docsPages: string[];
  declaredManifestLicence: string | null;
  openIssues: { sampled: number; pullRequestsExcluded: number };
  truncations: ResearchTruncation[];
  notes: string[];
  /** Always false: emitting a spec is not starting a build. */
  enqueued: false;
  auditEventIds: string[];
}

// ── Small pure helpers ──────────────────────────────────────────────────────────────────────────────

/** Repository text is data: one line, bounded, control characters removed. */
function dataText(value: unknown, max = 300): string {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function collapse(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function parseJson(body: string): unknown {
  try { return JSON.parse(body); } catch { return undefined; }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringsOf(value: unknown): string[] {
  return asArray(value).filter((v): v is string => typeof v === 'string');
}

function sortedUnique(values: string[]): string[] {
  return [...new Set(values)].sort();
}

function escapeRe(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function listOrNone(values: string[]): string {
  return values.length ? values.join(', ') : 'none';
}

interface ListingEntry { name: string; type: string }

function listingOf(body: string): ListingEntry[] {
  return asArray(parseJson(body)).flatMap((entry) => {
    const r = asRecord(entry);
    return r && typeof r.name === 'string' && typeof r.type === 'string' ? [{ name: r.name, type: r.type }] : [];
  });
}

/** A contents-API file response → its bytes (null when it carries no inline base64 content). */
function decodeContent(body: string): Buffer | null {
  const r = asRecord(parseJson(body));
  if (!r || r.encoding !== 'base64' || typeof r.content !== 'string') return null;
  return Buffer.from(r.content.replace(/\s+/g, ''), 'base64');
}

/** Cut at a byte bound, deterministically (a split character decodes to U+FFFD the same way every time). */
function boundedUtf8(bytes: Buffer, max: number): { text: string; original: number; kept: number; truncated: boolean } {
  const truncated = bytes.length > max;
  const kept = truncated ? bytes.subarray(0, max) : bytes;
  return { text: kept.toString('utf8'), original: bytes.length, kept: kept.length, truncated };
}

// ── Platforms (structured signals only) ─────────────────────────────────────────────────────────────

const OS_ALIAS = new Map<string, string>([
  ['darwin', 'darwin'], ['macos', 'darwin'], ['mac', 'darwin'], ['osx', 'darwin'], ['macosx', 'darwin'], ['apple', 'darwin'],
  ['linux', 'linux'], ['ubuntu', 'linux'], ['debian', 'linux'],
  ['win32', 'win32'], ['win', 'win32'], ['windows', 'win32'], ['win64', 'win32'],
  ['freebsd', 'freebsd'], ['any', 'any'],
]);
const ARCH_ALIAS = new Map<string, string>([
  ['arm64', 'arm64'], ['aarch64', 'arm64'], ['x64', 'x64'], ['x86_64', 'x64'], ['amd64', 'x64'],
  ['ia32', 'ia32'], ['x86', 'ia32'], ['i386', 'ia32'], ['i686', 'ia32'], ['universal', ''], ['universal2', ''],
]);
const COMMON_OS = ['darwin', 'linux', 'win32'];

interface Platform { os: string; arch: string | null }

function parsePlatform(raw: string): Platform {
  const parts = String(raw ?? '').trim().toLowerCase().split(/[-/\s]+/).filter(Boolean);
  const first = parts[0] ?? '';
  const os = OS_ALIAS.get(first) ?? first;
  const archRaw = parts[1] ?? '';
  const arch = archRaw ? (ARCH_ALIAS.has(archRaw) ? ARCH_ALIAS.get(archRaw)! : archRaw) : '';
  return { os, arch: arch || null };
}

/** A gap platform is satisfied by "any", by the same OS without an arch, or by the same OS + arch. */
function platformSatisfied(gapPlatform: string, tokens: string[]): boolean {
  const g = parsePlatform(gapPlatform);
  return tokens.some((token) => {
    const f = parsePlatform(token);
    if (f.os === 'any') return true;
    return f.os === g.os && (!f.arch || !g.arch || f.arch === g.arch);
  });
}

const ASSET_OS = new Map<string, string>([
  ['darwin', 'darwin'], ['macos', 'darwin'], ['osx', 'darwin'], ['apple', 'darwin'], ['mac', 'darwin'],
  ['linux', 'linux'],
  ['windows', 'win32'], ['win', 'win32'], ['win32', 'win32'], ['win64', 'win32'],
]);

/**
 * OS (and arch, when named) from a release asset name; null for checksums, signatures, sources, docs. The LAST
 * OS token wins, because asset names lead with the project name ("win-probe_0.3.0_linux_amd64.tar.gz" is linux).
 */
function assetPlatform(rawName: string): string | null {
  const name = rawName.toLowerCase();
  if (/\.(?:sha256|sha512|sha1|md5|sig|asc|pem|crt|sbom|spdx|txt|json|md|ya?ml|intoto\.jsonl)$/.test(name)) return null;
  if (/checksum|sbom|provenance|source[-_.]?code/.test(name)) return null;
  let os: string | null = null;
  for (const token of name.split(/[^a-z0-9]+/)) os = ASSET_OS.get(token) ?? os;
  if (!os) {
    if (/\.(?:dmg|pkg)$/.test(name)) os = 'darwin';
    else if (/\.(?:exe|msi)$/.test(name)) os = 'win32';
    else if (/\.(?:deb|rpm|appimage)$/.test(name)) os = 'linux';
  }
  if (!os) return null;
  const arch = /arm64|aarch64/.test(name) ? 'arm64'
    : /x86_64|amd64|x64/.test(name) ? 'x64'
      : /i386|i686|ia32|(?:^|[^_a-z0-9])x86(?:[^_a-z0-9]|$)/.test(name) ? 'ia32' : null;
  return arch ? `${os}-${arch}` : os;
}

function npmPlatforms(pkg: Record<string, unknown>): string[] {
  const os = stringsOf(pkg.os).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const cpu = stringsOf(pkg.cpu).map((s) => s.trim().toLowerCase()).filter(Boolean);
  // No os field: npm installs it on every OS Node runs on.
  if (!os.length) return ['any'];
  const positive = os.filter((s) => !s.startsWith('!')).map((s) => OS_ALIAS.get(s) ?? s);
  const negative = new Set(os.filter((s) => s.startsWith('!')).map((s) => OS_ALIAS.get(s.slice(1)) ?? s.slice(1)));
  const systems = positive.length ? positive : COMMON_OS.filter((s) => !negative.has(s));
  const arches = cpu.filter((s) => !s.startsWith('!')).map((s) => ARCH_ALIAS.get(s) ?? s).filter(Boolean);
  return systems.flatMap((s) => (arches.length ? arches.map((a) => `${s}-${a}`) : [s]));
}

/** "Operating System :: …" trove classifiers → platforms. */
function classifierPlatforms(classifiers: string[]): string[] {
  const out: string[] = [];
  for (const c of classifiers) {
    if (!/^\s*operating system\s*::/i.test(c)) continue;
    if (/os independent/i.test(c)) out.push('any');
    else if (/macos|mac os/i.test(c)) out.push('darwin');
    else if (/linux/i.test(c)) out.push('linux');
    else if (/windows/i.test(c)) out.push('win32');
    else if (/posix|unix/i.test(c)) out.push('darwin', 'linux');
  }
  return out;
}

/** CI runner labels (ubuntu-*, macos-*, windows-*) in a workflow file → platforms. */
function ciPlatforms(workflow: string): string[] {
  const out: string[] = [];
  for (const m of workflow.matchAll(/\b(ubuntu|macos|windows)-(?:latest|\d[\w.]*)\b/gi)) {
    const label = m[1]!.toLowerCase();
    out.push(label === 'ubuntu' ? 'linux' : label === 'macos' ? 'darwin' : 'win32');
  }
  return out;
}

// ── Manifests (narrow, documented parsing) ──────────────────────────────────────────────────────────

const NPM_NAME = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]{0,213}$/;
const PY_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/;
const CRATE_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const GO_MODULE = /^[A-Za-z0-9][A-Za-z0-9._~/-]{0,199}$/;
const COMMAND_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const EXPORT_SUBPATH = /^\.(?:\/[A-Za-z0-9._*-]+){0,6}$/;
const ENTRY_PATH = /^(?!.*\.\.)[A-Za-z0-9._/-]{1,120}$/;
const LICENCE_TEXT = /^[A-Za-z0-9.+() -]{1,64}$/;

/** A version spec is kept only when every token looks like a version / operator; otherwise the name stands alone. */
function safeVersion(spec: unknown): string | null {
  const s = String(spec ?? '').trim();
  if (!s || s.length > 48) return null;
  const tokens = s.split(/[\s,]+/).filter(Boolean);
  const ok = tokens.length > 0 && tokens.every((t) => /^(?:[\^~<>=!]{0,3}v?\d[\w.+-]*|\|\||[<>=!^~]{1,3}|\*|[xX])$/.test(t));
  return ok && (/\d/.test(s) || s === '*') ? tokens.join(' ') : null;
}

function dependencyEntry(name: string, spec: string | null): string {
  return spec ? `${name} ${spec}` : name;
}

function stripTomlComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quote) {
      if (ch === '\\' && quote === '"') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '#') return line.slice(0, i);
  }
  return line;
}

/** Body lines of every TOML table named `name` ([name], or [[name]] when arrayTable). Comments removed. */
function tomlBlocks(text: string, name: string, arrayTable = false): string[][] {
  const blocks: string[][] = [];
  let current: string[] | null = null;
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = stripTomlComment(raw);
    const header = /^\s*(\[\[?)\s*([^[\]]+?)\s*\]\]?\s*$/.exec(line);
    if (header) {
      current = header[2] === name && (header[1] === '[[') === arrayTable ? [] : null;
      if (current) blocks.push(current);
      continue;
    }
    if (current) current.push(line);
  }
  return blocks;
}

/** Every quoted string from `start` up to the first unquoted `close` (quote-aware, so "pkg[extra]" is safe). */
function quotedStringsUntil(text: string, start: number, close = ']'): string[] {
  const out: string[] = [];
  let i = start;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === close) break;
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      let value = '';
      while (j < text.length && text[j] !== ch) {
        if (ch === '"' && text[j] === '\\' && j + 1 < text.length) { value += text[j + 1]; j += 2; continue; }
        value += text[j];
        j += 1;
      }
      out.push(value);
      i = j + 1;
      continue;
    }
    i += 1;
  }
  return out;
}

function tomlStringArray(lines: string[], key: string): string[] | null {
  const body = lines.join('\n');
  const m = new RegExp(`(?:^|\\n)\\s*["']?${escapeRe(key)}["']?\\s*=\\s*\\[`).exec(body);
  return m ? quotedStringsUntil(body, m.index + m[0].length) : null;
}

function tomlString(lines: string[], key: string): string | null {
  const re = new RegExp(`^\\s*["']?${escapeRe(key)}["']?\\s*=\\s*(["'])(.*?)\\1`);
  for (const line of lines) {
    const m = re.exec(line);
    if (m) return m[2]!;
  }
  return null;
}

function tomlKeyValues(lines: string[]): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const line of lines) {
    const m = /^\s*["']?([A-Za-z0-9_.-]+)["']?\s*=\s*(.+?)\s*$/.exec(line);
    if (m) out.push([m[1]!, m[2]!]);
  }
  return out;
}

/** PEP 508 requirement → name + (safe) version spec. Environment markers and URLs are dropped. */
function pep508(requirement: string): { name: string; spec: string | null } | null {
  const main = requirement.split(';')[0]!.trim();
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(?:\(([^)]*)\)|(.*))$/.exec(main);
  if (!m || !PY_NAME.test(m[1]!)) return null;
  const spec = (m[2] ?? m[3] ?? '').trim();
  return { name: m[1]!, spec: spec ? safeVersion(spec) : null };
}

interface ManifestReading {
  dependencies: string[];
  dependencyNames: string[];
  malformed: number;
  platforms: string[];
  interfaces: string[];
  licence: string | null;
}

function emptyReading(): ManifestReading {
  return { dependencies: [], dependencyNames: [], malformed: 0, platforms: [], interfaces: [], licence: null };
}

function addDependency(reading: ManifestReading, name: string, spec: string | null, valid: RegExp): void {
  if (!valid.test(name)) { reading.malformed += 1; return; }
  reading.dependencies.push(dependencyEntry(name, spec));
  reading.dependencyNames.push(name.toLowerCase());
}

function cleanLicence(value: unknown): string | null {
  const text = dataText(value, 64);
  return text && LICENCE_TEXT.test(text) ? text : null;
}

function readPackageJson(text: string): ManifestReading | null {
  const pkg = asRecord(parseJson(text));
  if (!pkg) return null;
  const reading = emptyReading();
  for (const table of [pkg.dependencies, pkg.peerDependencies]) {
    for (const [name, spec] of Object.entries(asRecord(table) ?? {})) addDependency(reading, name, safeVersion(spec), NPM_NAME);
  }
  reading.platforms = npmPlatforms(pkg);
  const ownName = typeof pkg.name === 'string' ? pkg.name : '';
  if (typeof pkg.bin === 'string') {
    const command = ownName.replace(/^@[^/]+\//, '');
    if (COMMAND_NAME.test(command)) reading.interfaces.push(`command ${command}`);
  } else {
    for (const key of Object.keys(asRecord(pkg.bin) ?? {})) if (COMMAND_NAME.test(key)) reading.interfaces.push(`command ${key}`);
  }
  for (const key of Object.keys(asRecord(pkg.exports) ?? {})) if (EXPORT_SUBPATH.test(key)) reading.interfaces.push(`module export ${key}`);
  if (typeof pkg.main === 'string' && ENTRY_PATH.test(pkg.main)) reading.interfaces.push(`entry ${pkg.main}`);
  reading.licence = cleanLicence(pkg.license);
  return reading;
}

function readPyproject(text: string): ManifestReading {
  const reading = emptyReading();
  const project = tomlBlocks(text, 'project')[0] ?? [];
  const requirements = tomlStringArray(project, 'dependencies');
  if (requirements) {
    for (const req of requirements) {
      const parsed = pep508(req);
      if (parsed) addDependency(reading, parsed.name, parsed.spec, PY_NAME); else reading.malformed += 1;
    }
  } else {
    const poetry = tomlBlocks(text, 'tool.poetry.dependencies')[0] ?? [];
    for (const [rawName, value] of tomlKeyValues(poetry)) {
      if (rawName.toLowerCase() === 'python') continue;
      const quoted = /^["'](.*)["']$/.exec(value);
      const inline = /\bversion\s*=\s*["'](.*?)["']/.exec(value);
      addDependency(reading, rawName, safeVersion(quoted?.[1] ?? inline?.[1] ?? ''), PY_NAME);
    }
  }
  reading.platforms = classifierPlatforms(tomlStringArray(project, 'classifiers') ?? tomlStringArray(tomlBlocks(text, 'tool.poetry')[0] ?? [], 'classifiers') ?? []);
  const projectName = tomlString(project, 'name');
  if (projectName && PY_NAME.test(projectName)) reading.interfaces.push(`package ${projectName}`);
  for (const block of [tomlBlocks(text, 'project.scripts')[0] ?? [], tomlBlocks(text, 'tool.poetry.scripts')[0] ?? []]) {
    for (const [key] of tomlKeyValues(block)) if (COMMAND_NAME.test(key)) reading.interfaces.push(`command ${key}`);
  }
  const licenceLine = project.find((line) => /^\s*license\s*=/.test(line)) ?? '';
  // `license = {file = "LICENSE"}` points at a file, it names no licence.
  const licence = /\bfile\s*=/.test(licenceLine) ? null : /=\s*(["'])(.*?)\1/.exec(licenceLine)?.[2] ?? null;
  reading.licence = cleanLicence(licence);
  return reading;
}

function readSetupPy(text: string): ManifestReading {
  const reading = emptyReading();
  const arrayAfter = (pattern: RegExp): string[] => {
    const m = pattern.exec(text);
    return m ? quotedStringsUntil(text, m.index + m[0].length) : [];
  };
  for (const req of arrayAfter(/\binstall_requires\s*=\s*\[/)) {
    const parsed = pep508(req);
    if (parsed) addDependency(reading, parsed.name, parsed.spec, PY_NAME); else reading.malformed += 1;
  }
  reading.platforms = classifierPlatforms(arrayAfter(/\bclassifiers\s*=\s*\[/));
  for (const script of arrayAfter(/["']console_scripts["']\s*:\s*\[/)) {
    const command = script.split('=')[0]!.trim();
    if (COMMAND_NAME.test(command)) reading.interfaces.push(`command ${command}`);
  }
  reading.licence = cleanLicence(/\blicense\s*=\s*(["'])(.*?)\1/.exec(text)?.[2]);
  return reading;
}

function readCargoToml(text: string): ManifestReading {
  const reading = emptyReading();
  for (const [rawKey, value] of tomlKeyValues(tomlBlocks(text, 'dependencies')[0] ?? [])) {
    const name = rawKey.split('.')[0]!;
    const quoted = /^["'](.*)["']$/.exec(value);
    const inline = /\bversion\s*=\s*["'](.*?)["']/.exec(value);
    addDependency(reading, name, safeVersion(quoted?.[1] ?? inline?.[1] ?? ''), CRATE_NAME);
  }
  const pkg = tomlBlocks(text, 'package')[0] ?? [];
  const crate = tomlString(pkg, 'name');
  if (crate && CRATE_NAME.test(crate)) reading.interfaces.push(`crate ${crate}`);
  const lib = tomlString(tomlBlocks(text, 'lib')[0] ?? [], 'name');
  if (lib && CRATE_NAME.test(lib)) reading.interfaces.push(`library ${lib}`);
  for (const bin of tomlBlocks(text, 'bin', true)) {
    const name = tomlString(bin, 'name');
    if (name && COMMAND_NAME.test(name)) reading.interfaces.push(`command ${name}`);
  }
  reading.licence = cleanLicence(tomlString(pkg, 'license'));
  return reading;
}

function readGoMod(text: string): ManifestReading {
  const reading = emptyReading();
  let inBlock = false;
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const indirect = /\/\/\s*indirect\b/.test(raw);
    const code = raw.replace(/\/\/.*$/, '').trim();
    if (inBlock) {
      if (code === ')') { inBlock = false; continue; }
      const m = /^(\S+)\s+(\S+)$/.exec(code);
      if (m && !indirect) addDependency(reading, m[1]!, safeVersion(m[2]), GO_MODULE);
      continue;
    }
    if (/^require\s*\($/.test(code)) { inBlock = true; continue; }
    const single = /^require\s+(\S+)\s+(\S+)$/.exec(code);
    if (single && !indirect) addDependency(reading, single[1]!, safeVersion(single[2]), GO_MODULE);
  }
  const modulePath = /^\s*module\s+(\S+)/m.exec(text)?.[1] ?? '';
  if (GO_MODULE.test(modulePath)) reading.interfaces.push(`go module ${modulePath}`);
  return reading;
}

function readManifest(name: ManifestName, text: string): ManifestReading | null {
  switch (name) {
    case 'package.json': return readPackageJson(text);
    case 'pyproject.toml': return readPyproject(text);
    case 'setup.py': return readSetupPy(text);
    case 'Cargo.toml': return readCargoToml(text);
    case 'go.mod': return readGoMod(text);
  }
}

// ── README → documented behaviour (data only) ───────────────────────────────────────────────────────

function instructionShaped(line: string): boolean {
  return INSTRUCTION_SHAPED.some((re) => re.test(line)) || !screenSkillSafety({ id: 'readme-line', sourceText: line }).safe;
}

function cleanProse(line: string): string {
  const cleaned = line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/!\[[^\]]*\]\[[^\]]*\]/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/<[^>]*>/g, ' ')
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/\s#+\s*$/, '')
    .replace(/^\s*>\s?/, '')
    .replace(/^\s*(?:[-*+]|\d{1,3}[.)])\s+/, '')
    .replace(/\*\*|__/g, '')
    .replace(/\\([\\`*_{}[\]()#+\-.!|>])/g, '$1')
    .replace(/https?:\/\/\S+/g, '[link]')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 3 || !/[A-Za-z]{2,}/.test(cleaned) || /^[-*_=|:\s]+$/.test(cleaned)) return '';
  return cleaned.slice(0, MAX_DOC_LINE_CHARS);
}

/**
 * README → documented behaviour, deterministically. Code (fenced, indented, <pre>, inline spans) is separated
 * out and never kept; HTML comments are removed; a prose line containing a README code line (or contained in
 * one) is set aside; instruction-shaped lines are set aside. What is kept is quoted data, never instructions.
 */
export function readmeDocumentation(markdown: string): ReadmeDocumentation {
  const text = String(markdown ?? '').replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?(?:-->|$)/g, '\n');
  const codeLines: string[] = [];
  const prose: string[] = [];
  let codeBlocks = 0;
  let fence: RegExp | null = null;
  let inPre = false;
  let inIndented = false;
  let previousBlank = true;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\t/g, '    ');
    if (fence) {
      if (fence.test(line)) fence = null;
      else if (line.trim()) codeLines.push(line.trim());
      continue;
    }
    if (inPre) {
      const end = line.search(/<\/pre>/i);
      const part = end === -1 ? line : line.slice(0, end);
      if (part.trim()) codeLines.push(part.trim());
      if (end !== -1) inPre = false;
      continue;
    }
    const opened = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (opened) {
      const marker = opened[1]!;
      fence = new RegExp(`^ {0,3}${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`);
      codeBlocks += 1;
      inIndented = false;
      previousBlank = false;
      continue;
    }
    const preAt = line.search(/<pre\b/i);
    if (preAt !== -1) {
      codeBlocks += 1;
      if (line.slice(0, preAt).trim()) prose.push(line.slice(0, preAt));
      const after = line.slice(preAt).replace(/^<pre\b[^>]*>/i, '');
      const end = after.search(/<\/pre>/i);
      const part = end === -1 ? after : after.slice(0, end);
      if (part.trim()) codeLines.push(part.trim());
      inPre = end === -1;
      previousBlank = false;
      continue;
    }
    if (!line.trim()) { previousBlank = true; continue; }
    if (/^ {4,}/.test(line) && (previousBlank || inIndented)) {
      if (!inIndented) codeBlocks += 1;
      inIndented = true;
      codeLines.push(line.trim());
      previousBlank = false;
      continue;
    }
    inIndented = false;
    previousBlank = false;
    prose.push(line);
  }
  // Inline code spans are code too.
  for (const line of prose) {
    for (const m of line.matchAll(/(`+)(.+?)\1/g)) if (m[2]!.trim()) codeLines.push(m[2]!.trim());
  }
  const longCode = sortedUnique(codeLines.map(collapse)).filter((c) => c.length >= CODE_COPY_MIN_CHARS);
  const allCode = codeLines.map(collapse);

  const lines: string[] = [];
  const seen = new Set<string>();
  let setAsideInstructionShaped = 0;
  let setAsideAsCode = 0;
  for (const raw of prose) {
    if (lines.length >= MAX_DOC_LINES) break;
    if (/^\s*\[[^\]]+\]:\s*\S/.test(raw)) continue; // link reference definition
    // Screened with inline code still in place, so an instruction hidden in a code span is caught too.
    if (instructionShaped(raw)) { setAsideInstructionShaped += 1; continue; }
    const cleaned = cleanProse(raw.replace(/(`+)(.+?)\1/g, '[code]'));
    if (!cleaned) continue;
    const flat = collapse(cleaned);
    if (longCode.some((c) => flat.includes(c)) || (flat.length >= CODE_COPY_MIN_CHARS && allCode.some((c) => c.includes(flat)))) {
      setAsideAsCode += 1;
      continue;
    }
    if (seen.has(flat)) continue;
    seen.add(flat);
    lines.push(cleaned);
  }
  return { lines, codeBlocks, codeLines, setAsideInstructionShaped, setAsideAsCode };
}

/** Fails closed if any README code line (≥ CODE_COPY_MIN_CHARS) appears in what is handed on. */
function assertNoReadmeCodeCopied(handedOn: string[], codeLines: string[]): void {
  const flat = handedOn.map(collapse);
  for (const code of codeLines.map(collapse)) {
    if (code.length < CODE_COPY_MIN_CHARS) continue;
    if (flat.some((line) => line.includes(code))) throw new Error('FAIL_CLOSED: a README code line reached the clean-room spec; clean-room is built from documented behaviour only.');
  }
}

// ── Pure extraction over the saved responses ────────────────────────────────────────────────────────

/**
 * Facts and evidence from the saved raw responses — a PURE function: the same snapshot always yields the same
 * evidence. README prose never becomes a fact. Every fact cites the responses it came from (url + sha256).
 */
export function extractCandidateEvidence(responses: readonly ResearchResponse[], context: { primaryLanguage?: string | null } = {}): CandidateEvidence {
  const byKind = new Map<string, ResearchResponse>();
  for (const r of responses) byKind.set(r.kind, r);
  const ref = (r: ResearchResponse): FactSourceRef => ({ kind: r.kind, url: r.url, sha256: r.sha256 });
  const ok = (r: ResearchResponse | undefined): r is ResearchResponse => Boolean(r && r.status === 200);
  const truncations: ResearchTruncation[] = [];
  const incomplete: string[] = [];
  const notes: string[] = [];

  for (const r of responses) {
    if (typeof r.receivedChars === 'number' && r.receivedChars > r.body.length) {
      truncations.push({ kind: r.kind, unit: 'chars', original: r.receivedChars, kept: r.body.length });
    }
    if (r.status === 200) continue;
    if (OPTIONAL_KINDS.has(r.kind) && (r.status === 404 || r.status === 410)) continue;
    incomplete.push(`${r.kind} returned ${r.status || 'no response'}`);
  }
  const root = byKind.get('root');
  if (!root) incomplete.push('the repository root was not read');
  const rootEntries = ok(root) ? listingOf(root.body) : [];
  const rootFiles = new Set(rootEntries.filter((e) => e.type === 'file').map((e) => e.name));
  const rootDirs = new Set(rootEntries.filter((e) => e.type === 'dir').map((e) => e.name));

  // Manifests present at the pinned commit, and what each says.
  const present = MANIFESTS.filter((m) => rootFiles.has(m));
  const readings = new Map<ManifestName, { reading: ManifestReading; response: ResearchResponse }>();
  for (const name of present) {
    const r = byKind.get(`manifest:${name}`);
    if (!ok(r)) continue;
    const bytes = decodeContent(r.body);
    if (!bytes) { notes.push(`${name} carried no inline content and was not read`); continue; }
    const bounded = boundedUtf8(bytes, MAX_MANIFEST_BYTES);
    if (bounded.truncated) truncations.push({ kind: r.kind, unit: 'bytes', original: bounded.original, kept: bounded.kept });
    const reading = readManifest(name, bounded.text);
    if (!reading) { notes.push(`${name} could not be parsed`); continue; }
    if (reading.malformed) notes.push(`${reading.malformed} dependency entr${reading.malformed === 1 ? 'y in ' + name + ' was' : 'ies in ' + name + ' were'} not well-formed and left out`);
    readings.set(name, { reading, response: r });
  }

  // Latest stable release, by an explicit sort (never the API's order).
  const releasesResponse = byKind.get('releases');
  const stable = (ok(releasesResponse) ? asArray(parseJson(releasesResponse.body)) : []).flatMap((entry) => {
    const r = asRecord(entry);
    if (!r || r.draft === true || r.prerelease === true || typeof r.tag_name !== 'string' || typeof r.published_at !== 'string') return [];
    const at = Date.parse(r.published_at);
    if (!Number.isFinite(at)) return [];
    return [{ tag: dataText(r.tag_name, 100), publishedAt: new Date(at).toISOString(), assets: asArray(r.assets) }];
  }).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.tag.localeCompare(b.tag));
  const latest = stable[0] ?? null;
  const releaseAssets = (latest?.assets ?? []).flatMap((asset) => {
    const a = asRecord(asset);
    if (!a || typeof a.name !== 'string') return [];
    const platform = assetPlatform(a.name);
    const sizeBytes = typeof a.size === 'number' && Number.isFinite(a.size) && a.size >= 0 ? a.size : 0;
    return platform ? [{ name: dataText(a.name, 120), platform, sizeBytes }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name));

  // Install path: which manifest exists (the primary language picks among several), then formula, build
  // file, platform release asset.
  const preferred = METHOD_OF_LANGUAGE.get(String(context.primaryLanguage ?? '').trim().toLowerCase());
  const chosen: ManifestName | null = present.find((m) => METHOD_OF_MANIFEST[m] === preferred) ?? present[0] ?? null;
  let installMethod: InstallMethod = 'unknown';
  let installSources: FactSourceRef[] = ok(root) ? [ref(root)] : [];
  if (chosen) {
    installMethod = METHOD_OF_MANIFEST[chosen];
    const manifestResponse = byKind.get(`manifest:${chosen}`);
    if (manifestResponse) installSources = [...installSources, ref(manifestResponse)];
  } else if ([...rootDirs].some((d) => BREW_DIRS.has(d))) {
    installMethod = 'brew';
  } else if ([...rootFiles].some((f) => BUILD_FILES.has(f))) {
    installMethod = 'source-build';
  } else if (releaseAssets.length && releasesResponse) {
    installMethod = 'binary-release';
    installSources = [ref(releasesResponse)];
  }

  // Dependencies and interfaces from the chosen manifest only.
  const chosenReading = chosen ? readings.get(chosen) : undefined;
  const dependencies = sortedUnique(chosenReading?.reading.dependencies ?? []).slice(0, MAX_DEPENDENCIES);
  if ((chosenReading?.reading.dependencies.length ?? 0) > MAX_DEPENDENCIES) notes.push(`more than ${MAX_DEPENDENCIES} dependencies; the first ${MAX_DEPENDENCIES} (sorted) are listed`);
  const dependencyNames = sortedUnique(chosenReading?.reading.dependencyNames ?? []);
  const interfaces = sortedUnique(chosenReading?.reading.interfaces ?? []).slice(0, MAX_INTERFACES);

  // Platforms: manifest fields, release asset names, CI runner labels — structured signals only.
  const platformTokens: string[] = [];
  const platformSources: FactSourceRef[] = [];
  const contribute = (tokens: string[], r: ResearchResponse): void => {
    if (!tokens.length) return;
    platformTokens.push(...tokens);
    if (!platformSources.some((s) => s.kind === r.kind)) platformSources.push(ref(r));
  };
  if (chosenReading) contribute(chosenReading.reading.platforms, chosenReading.response);
  if (releasesResponse) contribute(releaseAssets.map((a) => a.platform), releasesResponse);
  for (const r of responses) {
    if (!r.kind.startsWith('workflow:') || !ok(r)) continue;
    const bytes = decodeContent(r.body);
    if (!bytes) continue;
    const bounded = boundedUtf8(bytes, MAX_WORKFLOW_BYTES);
    if (bounded.truncated) truncations.push({ kind: r.kind, unit: 'bytes', original: bounded.original, kept: bounded.kept });
    contribute(ciPlatforms(bounded.text), r);
  }

  // README: bounded, hashed, documented behaviour separated from code.
  const readmeResponse = byKind.get('readme');
  let readme: CandidateEvidence['readme'] = null;
  let documentation: ReadmeDocumentation | null = null;
  if (ok(readmeResponse)) {
    const bytes = decodeContent(readmeResponse.body);
    if (bytes) {
      const bounded = boundedUtf8(bytes, MAX_README_BYTES);
      if (bounded.truncated) truncations.push({ kind: 'readme', unit: 'bytes', original: bounded.original, kept: bounded.kept });
      readme = { url: readmeResponse.url, sha256: readmeResponse.sha256, text: bounded.text, originalBytes: bounded.original, truncated: bounded.truncated };
      documentation = readmeDocumentation(bounded.text);
    }
  }

  const docsResponse = byKind.get('docs-index');
  const docsDir = docsResponse ? (/\/contents\/([^/?]+)/.exec(docsResponse.url)?.[1] ?? 'docs') : 'docs';
  const docsPages = ok(docsResponse)
    ? sortedUnique(listingOf(docsResponse.body).map((e) => e.name).filter((n) => /^[A-Za-z0-9._-]{1,100}$/.test(n)).map((n) => `${docsDir}/${n}`)).slice(0, MAX_DOCS_PAGES)
    : [];

  const issuesResponse = byKind.get('issues');
  const issueItems = ok(issuesResponse) ? asArray(parseJson(issuesResponse.body)).map(asRecord).filter((r): r is Record<string, unknown> => Boolean(r)) : [];
  const pullRequestsExcluded = issueItems.filter((r) => r.pull_request !== undefined && r.pull_request !== null).length;

  const declaredManifestLicence = (chosenReading?.reading.licence ?? [...readings.values()].map((v) => v.reading.licence).find(Boolean)) ?? null;

  return {
    facts: {
      installMethod,
      platforms: sortedUnique(platformTokens),
      dependencies,
      lastRelease: latest ? { tag: latest.tag, publishedAt: latest.publishedAt } : null,
    },
    factSources: {
      installMethod: installSources,
      platforms: platformSources,
      dependencies: chosenReading ? [ref(chosenReading.response)] : [],
      lastRelease: releasesResponse ? [ref(releasesResponse)] : [],
    },
    interfaces,
    docsPages,
    declaredManifestLicence,
    readme,
    documentation,
    releaseAssets,
    dependencyNames,
    cudaOnlyDependencies: dependencyNames.filter((n) => CUDA_ONLY_DEPENDENCY.test(n)),
    heavyDependencies: dependencyNames.filter((n) => HEAVY_DEPENDENCY.test(n)),
    openIssues: { sampled: issueItems.length - pullRequestsExcluded, pullRequestsExcluded },
    truncations,
    complete: incomplete.length === 0,
    incomplete,
    notes,
  };
}

// ── Route (structured fields only) ──────────────────────────────────────────────────────────────────

function acceptanceTestProblem(test: GapAcceptanceTest | undefined): string | null {
  if (!test || typeof test !== 'object') return 'the gap has no acceptance test';
  if (!dataText(test.description)) return 'it does not say what passing proves';
  if (!Array.isArray(test.command) || test.command.length === 0) return 'it has no command';
  if (test.command.length > 64) return 'it has more than 64 arguments';
  if (test.command.some((arg) => typeof arg !== 'string' || arg.length > 4096 || arg.includes('\u0000'))) return 'an argument is not a plain string';
  if (!test.command[0]!.trim()) return 'its program (argv[0]) is empty';
  if (typeof test.timeoutMs !== 'number' || !Number.isFinite(test.timeoutMs) || test.timeoutMs <= 0 || test.timeoutMs > 30 * 60_000) return 'its timeout is not between 1 ms and 30 minutes';
  if (test.expectStdoutIncludes !== undefined && typeof test.expectStdoutIncludes !== 'string') return 'its stdout marker is not a string';
  return null;
}

function gapHasNoCuda(gap: GapSpec): boolean {
  const platforms = Array.isArray(gap.platforms) ? gap.platforms : [];
  return gap.tier === '8gb-mac' || (platforms.length > 0 && platforms.every((p) => parsePlatform(p).os === 'darwin'));
}

function platformFitFor(gap: GapSpec, tokens: string[], searchFit: PlatformFit): { fit: PlatformFit; covered: string[]; uncovered: string[]; basis: 'gap' | 'facts' | 'search' } {
  const wanted = (Array.isArray(gap.platforms) ? gap.platforms : []).map((p) => dataText(p, 40)).filter(Boolean);
  if (!wanted.length) return { fit: 'fits', covered: [], uncovered: [], basis: 'gap' };
  if (!tokens.length) return { fit: searchFit, covered: [], uncovered: [], basis: 'search' };
  const covered = wanted.filter((p) => platformSatisfied(p, tokens));
  const uncovered = wanted.filter((p) => !covered.includes(p));
  return { fit: covered.length === wanted.length ? 'fits' : covered.length ? 'partial' : 'no', covered, uncovered, basis: 'facts' };
}

/**
 * The route, from structured fields only. Every no-fit reason is collected (never just the first), and a
 * candidate that does not fit is never forced into a build.
 */
export function decideResearchRoute(gap: GapSpec, candidate: CandidateRecord, evidence: CandidateEvidence): RouteDecision {
  const licenceClass = candidateLicenceClass(candidate.spdx);
  const shownLicence = dataText(candidate.spdx, 64) || 'none stated';
  const tokens = evidence.facts.platforms;
  const fit = platformFitFor(gap, tokens, candidate.platformFit);
  const wanted = (gap.platforms ?? []).map((p) => dataText(p, 40)).filter(Boolean);

  const blockers: string[] = [];
  if (!evidence.complete) blockers.push(`research incomplete (${evidence.incomplete.join('; ')}): nothing is decided on a partial read`);
  const testProblem = acceptanceTestProblem(gap.acceptanceTest);
  if (testProblem) blockers.push(`the gap's acceptance test is not runnable: ${testProblem}`);
  if (candidate.archived) blockers.push('the repository is archived');
  if (fit.fit === 'no') {
    blockers.push(fit.basis === 'facts'
      ? `platform mismatch: the gap needs ${listOrNone(wanted)}; the candidate's structured signals show only ${listOrNone(tokens)}`
      : `platform mismatch: the gap needs ${listOrNone(wanted)}; no structured platform signal at the pinned commit, and the search stage found no fit`);
  }
  if (gapHasNoCuda(gap) && evidence.cudaOnlyDependencies.length) {
    blockers.push(`it needs an NVIDIA GPU (${evidence.cudaOnlyDependencies.join(', ')}), and the gap's ${gap.tier} / ${listOrNone(wanted)} target has none`);
  }
  if (licenceClass === 'permissive') {
    if (evidence.facts.installMethod === 'unknown') blockers.push('no install path: no root manifest, formula, build file or platform release asset at the pinned commit');
    if (evidence.facts.installMethod === 'binary-release' && Number.isFinite(gap.memoryBudgetMb) && gap.memoryBudgetMb > 0) {
      const matching = evidence.releaseAssets.filter((a) => !wanted.length || wanted.some((p) => platformSatisfied(p, [a.platform])));
      const smallest = matching.length ? Math.min(...matching.map((a) => a.sizeBytes)) : 0;
      if (matching.length && smallest > gap.memoryBudgetMb * 1024 * 1024) {
        blockers.push(`the smallest matching release asset is ${Math.ceil(smallest / (1024 * 1024))} MB, above the gap's ${gap.memoryBudgetMb} MB memory budget`);
      }
    }
  } else if (!(evidence.documentation?.lines.length ?? 0) && !evidence.interfaces.length) {
    blockers.push('nothing documented to rebuild from: no README behaviour and no declared interface at the pinned commit');
  }
  if (blockers.length) return { route: 'no-fit', reasons: blockers, licenceClass, platformFit: fit.fit };

  const reasons: string[] = [];
  if (licenceClass === 'permissive') reasons.push(`licence ${shownLicence} is permissive: the candidate may be wrapped directly`);
  else if (licenceClass === 'unknown') reasons.push(`licence ${shownLicence} is unknown: the owner must answer the licence question before any import — the clean-room spec is a proposal, not a go`);
  else reasons.push(`licence ${shownLicence} is ${licenceClass}: direct use is blocked, so the build is a clean-room rebuild from documented behaviour only, never from its code`);
  if (fit.basis === 'gap') reasons.push('platform fit: the gap names no platform');
  else if (fit.basis === 'search') reasons.push(fit.fit === 'unknown'
    ? 'platform fit unproven: no structured platform signal at the pinned commit; the sandbox trial on the gap\'s own platform decides'
    : `platform fit from the search stage: ${fit.fit}`);
  else if (fit.fit === 'partial') reasons.push(`platform fit: partial — ${fit.covered.join(', ')} covered, ${fit.uncovered.join(', ')} not (structured signals: ${tokens.join(', ')})`);
  else reasons.push(`platform fit: ${fit.covered.join(', ')} covered by the candidate's structured signals (${tokens.join(', ')})`);
  if (licenceClass === 'permissive') {
    reasons.push(`install path: ${evidence.facts.installMethod} (${evidence.factSources.installMethod.map((s) => s.kind).join(' + ') || 'repository root'})`);
    if (evidence.heavyDependencies.length && gap.tier !== 'server') {
      reasons.push(`heavy dependencies (${evidence.heavyDependencies.join(', ')}) on the ${gap.tier} tier: the sandbox trial measures memory against ${gap.memoryBudgetMb} MB`);
    }
  } else {
    reasons.push(`documented behaviour: ${evidence.documentation?.lines.length ?? 0} README line(s) and ${evidence.interfaces.length} declared interface(s), code excluded`);
  }
  return { route: licenceClass === 'permissive' ? 'glue-build' : 'clean-room', reasons, licenceClass, platformFit: fit.fit };
}

// ── Specs ───────────────────────────────────────────────────────────────────────────────────────────

/** The gap's acceptance test, exactly — only its known fields. */
function exactAcceptanceTest(test: GapAcceptanceTest): GapAcceptanceTest {
  return {
    description: test.description,
    command: [...test.command],
    timeoutMs: test.timeoutMs,
    ...(test.expectStdoutIncludes !== undefined ? { expectStdoutIncludes: test.expectStdoutIncludes } : {}),
  };
}

function acceptanceLine(test: GapAcceptanceTest): string {
  return `${dataText(test.description, 400)} — argv ${JSON.stringify(test.command)}, timeout ${test.timeoutMs} ms${test.expectStdoutIncludes !== undefined ? `, stdout must include ${JSON.stringify(test.expectStdoutIncludes)}` : ''}`;
}

function slugOf(value: string): string {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'capability';
}

/** The fixed acceptance test file: runs the gap's argv (no shell) and checks the pin. Never editable by the build. */
function glueAcceptanceTestFile(gap: GapSpec, fullName: string, pinnedSha: string): string {
  const acceptance = exactAcceptanceTest(gap.acceptanceTest);
  return [
    `// Gap acceptance test (${slugOf(gap.key)}): the gap's own acceptance test, carried verbatim. Fixed — the build may not edit it.`,
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { spawnSync } from 'node:child_process';",
    "import { readFileSync } from 'node:fs';",
    "import { fileURLToPath } from 'node:url';",
    '',
    `const ACCEPTANCE = ${JSON.stringify(acceptance)};`,
    `const PINNED = ${JSON.stringify({ fullName, pinnedSha })};`,
    "const ROOT = fileURLToPath(new URL('..', import.meta.url));",
    '',
    'test(ACCEPTANCE.description, () => {',
    "  const lock = JSON.parse(readFileSync(new URL('../candidate.lock.json', import.meta.url), 'utf8'));",
    "  assert.equal(lock.fullName, PINNED.fullName, 'the glue wraps the researched repository');",
    "  assert.equal(lock.pinnedSha, PINNED.pinnedSha, 'the glue wraps the pinned commit');",
    '  const [program, ...args] = ACCEPTANCE.command;',
    "  const run = spawnSync(program, args, { cwd: ROOT, encoding: 'utf8', timeout: ACCEPTANCE.timeoutMs, shell: false });",
    "  assert.equal(run.error, undefined, String(run.error ?? ''));",
    "  assert.equal(run.status, 0, `exit ${run.status}: ${String(run.stderr ?? '').slice(-2000)}`);",
    "  if (ACCEPTANCE.expectStdoutIncludes !== undefined) assert.ok(String(run.stdout ?? '').includes(ACCEPTANCE.expectStdoutIncludes), 'stdout carries the acceptance marker');",
    '});',
    '',
  ].join('\n');
}

/**
 * The glue BuildSpec (kingmaker-build-worker shape). Built from the gap's fields, the validated repository name,
 * the pinned commit, the licence id and strict-charset dependency / interface tokens — no repository prose.
 */
function glueBuildSpecDraft(gap: GapSpec, candidate: CandidateRecord, evidence: CandidateEvidence, fullName: string, pinnedSha: string): BuildSpec {
  const capability = dataText(gap.capability, 200);
  const spdx = dataText(candidate.spdx, 64) || null;
  const deps = evidence.facts.dependencies;
  const shownDeps = (deps.slice(0, MAX_SPEC_DEPENDENCIES).join(', ') + (deps.length > MAX_SPEC_DEPENDENCIES ? ` and ${deps.length - MAX_SPEC_DEPENDENCIES} more` : '')).slice(0, 6_000);
  const shownInterfaces = evidence.interfaces.join('; ').slice(0, 4_000);
  const lock = {
    fullName,
    url: `https://github.com/${fullName}`,
    pinnedSha,
    spdx,
    licenceClass: candidateLicenceClass(candidate.spdx),
    installMethod: evidence.facts.installMethod,
    sources: [...evidence.factSources.installMethod, ...evidence.factSources.dependencies],
  };
  const spec = [
    `Glue build for capability "${capability}" (gap ${dataText(gap.key, 80)}; tier ${dataText(gap.tier, 20)}; memory budget ${gap.memoryBudgetMb} MB; platforms ${listOrNone((gap.platforms ?? []).map((p) => dataText(p, 40)))}).`,
    `Wrap the open-source repository ${fullName} pinned at commit ${pinnedSha} (licence ${spdx ?? 'none stated'}, permissive). The glue only calls it: do not copy, modify or re-implement its code.`,
    'The pinned checkout is supplied read-only at vendor/candidate by the governed download stage; the build has no network and fetches nothing.',
    `Install method (from the manifest at the pinned commit): ${evidence.facts.installMethod}.`,
    `Declared interfaces: ${shownInterfaces || 'none declared'}.`,
    `Dependencies: ${shownDeps || 'none declared'}.`,
    'Write src/glue.mjs: a thin adapter that exposes the capability so the acceptance command below passes from the repository root.',
    `Acceptance (fixed; ${GLUE_ACCEPTANCE_TEST_PATH} may not be edited): ${acceptanceLine(gap.acceptanceTest)}.`,
    'candidate.lock.json pins the repository and commit; the acceptance test checks the pin.',
  ].join('\n');
  const testCommand = `node --test ${GLUE_ACCEPTANCE_TEST_PATH}`;
  return {
    spec,
    scaffold: [
      { path: 'package.json', content: `${JSON.stringify({ name: `solomon-glue-${slugOf(gap.key)}`, version: '0.0.0', private: true, type: 'module', scripts: { test: testCommand } }, null, 2)}\n` },
      { path: 'candidate.lock.json', content: `${JSON.stringify(lock, null, 2)}\n` },
    ],
    components: [{
      id: GLUE_COMPONENT_ID,
      name: `${capability.slice(0, 80)} glue`,
      purpose: `Thin adapter exposing "${capability}" by calling ${fullName} at ${pinnedSha}`,
      path: 'src/glue.mjs',
      dependsOn: [],
      acceptance: [dataText(gap.acceptanceTest.description, 400)],
    }],
    acceptanceTests: [{
      componentId: GLUE_COMPONENT_ID,
      files: [{ path: GLUE_ACCEPTANCE_TEST_PATH, content: glueAcceptanceTestFile(gap, fullName, pinnedSha) }],
      command: testCommand,
    }],
    assemblyTestCommand: testCommand,
    maxAttemptsPerComponent: 3,
  };
}

/**
 * The clean-room proposal: the skill-reverse-engineering input built from documented behaviour, declared
 * interfaces and the gap's acceptance test — never code. NOT registered here (a proposal, not a go).
 */
function cleanRoomProposal(gap: GapSpec, candidate: CandidateRecord, evidence: CandidateEvidence, fullName: string, pinnedSha: string, licenceClass: CandidateLicenceClass): CleanRoomProposal {
  const doc = evidence.documentation;
  const codeLines = doc?.codeLines ?? [];
  const flatCode = codeLines.map(collapse).filter((c) => c.length >= CODE_COPY_MIN_CHARS);
  let setAsideAsCode = doc?.setAsideAsCode ?? 0;
  const interfaces = evidence.interfaces.filter((i) => {
    const clash = flatCode.some((c) => i.includes(c));
    if (clash) setAsideAsCode += 1;
    return !clash;
  });
  const behaviour = doc?.lines ?? [];
  // Checked on the quoted lines themselves, so Solomon's own prefixes can never create a match.
  assertNoReadmeCodeCopied([...interfaces, ...behaviour], codeLines);
  const handedOn = [
    ...interfaces.map((i) => `Documented interface: ${i}.`),
    ...behaviour.map((b) => `Documented behaviour: ${b}`),
  ];
  const acceptanceTest = exactAcceptanceTest(gap.acceptanceTest);
  const description = [...handedOn, `Acceptance test: ${acceptanceLine(acceptanceTest)}.`].map((line, i) => `${i + 1}. ${line}`).join('\n');
  const spdx = dataText(candidate.spdx, 64) || null;
  const capability = dataText(gap.capability, 200);
  const observedOutcome: ObservedOutcome = {
    goal: `Clean-room rebuild of "${capability}" for gap ${dataText(gap.key, 80)}, from documented behaviour only`,
    kind: 'generic',
    source: { type: 'description', reference: `https://github.com/${fullName}/tree/${pinnedSha}` },
    description,
    ...(spdx ? { license: spdx } : {}),
  };
  const spec: CleanRoomSpec = {
    gapKey: gap.key,
    capability,
    source: { fullName, pinnedSha, spdx, licenceClass },
    interfaces,
    documentedBehaviour: {
      label: DOCUMENTED_BEHAVIOUR_LABEL,
      lines: behaviour,
      sources: evidence.readme ? [{ kind: 'readme', url: evidence.readme.url, sha256: evidence.readme.sha256 }] : [],
    },
    acceptanceTest,
    observedOutcome,
  };
  const screen = screenSkillSafety({ id: `clean-room:${fullName}`, sourceText: description });
  const unknown = licenceClass === 'unknown';
  return {
    status: unknown ? 'OWNER_LICENCE_ANSWER_REQUIRED' : 'OWNER_REVIEW_REQUIRED',
    proposalOnly: true,
    registered: false,
    spec,
    specSha256: canonicalSha256(spec),
    descriptorPreview: extractMechanism(observedOutcome),
    safetyScreen: { safe: screen.safe, categories: [...screen.report.categories] },
    codeBlocksExcluded: doc?.codeBlocks ?? 0,
    setAsideInstructionShaped: doc?.setAsideInstructionShaped ?? 0,
    setAsideAsCode,
    ownerQuestion: unknown
      ? `The licence of ${fullName} is unknown (${spdx ?? 'none stated'}). Nothing is imported until you answer: may Solomon rebuild "${capability}" clean-room from its documented behaviour?`
      : `${fullName} is ${licenceClass} (${spdx}). May Solomon rebuild "${capability}" clean-room from its documented behaviour only (no code copied, nothing imported)?`,
  };
}

// ── IO ──────────────────────────────────────────────────────────────────────────────────────────────

function fileStamp(at: Date): string {
  return at.toISOString().replace(/[:.]/g, '-');
}

function safeSegment(value: string, fallback: string): string {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80) || fallback;
}

/** Save a raw response (as received, bounded) with its sha256 BEFORE anything interprets it. Never overwrites. */
function saveRaw(dir: string, stamp: string, record: { kind: string; url: string; status: number; pinned: boolean; fetchedAt: string; body: string; receivedChars?: number; error?: string }): { path: string; sha256: string } {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const sha256 = createHash('sha256').update(record.body).digest('hex');
  const label = safeSegment(record.kind.replace(':', '-'), 'response');
  let path = join(dir, `${stamp}-${label}.json`);
  for (let n = 2; existsSync(path); n += 1) path = join(dir, `${stamp}-${label}-${n}.json`);
  writeFileSync(path, `${JSON.stringify({ source: 'github', ...record, sha256 }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  return { path, sha256 };
}

function githubHeaders(token: string | null): Record<string, string> {
  const result: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Solomon-OS-capability-search',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) result.Authorization = `Bearer ${token}`;
  return result;
}

function failureText(error: unknown): string {
  return dataText(error instanceof Error ? error.message : String(error), 300);
}

interface ReadContext {
  doFetch: typeof fetch;
  token: string | null;
  env: NodeJS.ProcessEnv;
  dir: string;
  stamp: string;
  now: () => Date;
  responses: Array<ResearchResponse & { path: string }>;
  notes: string[];
}

async function readGithub(ctx: ReadContext, kind: string, path: string, pinned: boolean): Promise<ResearchResponse & { path: string }> {
  const url = `${GITHUB_API}${path}`;
  assertOutboundChannelAllowed('github-capability-search', url, ctx.env);
  let status = 0;
  let body = '';
  let error: string | undefined;
  try {
    const response = await withOpenSourceMaintenanceEgress(() => ctx.doFetch(url, { headers: githubHeaders(ctx.token), signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }));
    status = response.status;
    body = await response.text();
  } catch (failure) {
    error = failureText(failure);
    ctx.notes.push(`${kind} was not read: ${error}`);
    logger.warn('capability-candidate-research', 'GitHub read failed', { kind, url });
  }
  const receivedChars = body.length > MAX_RESPONSE_CHARS ? body.length : undefined;
  if (receivedChars !== undefined) body = body.slice(0, MAX_RESPONSE_CHARS);
  const saved = saveRaw(ctx.dir, ctx.stamp, { kind, url, status, pinned, fetchedAt: ctx.now().toISOString(), body, ...(receivedChars !== undefined ? { receivedChars } : {}), ...(error ? { error } : {}) });
  const response = { kind, url, status, pinned, body, sha256: saved.sha256, path: saved.path, ...(receivedChars !== undefined ? { receivedChars } : {}) };
  ctx.responses.push(response);
  return response;
}

function monthsSince(iso: string, at: Date): number {
  const then = Date.parse(iso);
  return Number.isFinite(then) ? Math.max(0, Math.floor((at.getTime() - then) / (30.44 * 24 * 3600 * 1000))) : 0;
}

function boundedSummary(text: unknown): string {
  return String(text ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').slice(0, MAX_SUMMARY_CHARS).trim();
}

// ── Research ────────────────────────────────────────────────────────────────────────────────────────

/**
 * Research ONE candidate at its pinned commit and decide the build route. Emits (never enqueues) a glue
 * BuildSpec or a clean-room proposal; the orchestrator checks the owner's standing permission before anything
 * is enqueued. Throws FAIL_CLOSED, before any request, when the candidate is unpinned or the channel is closed.
 */
export async function researchCandidate(input: CandidateResearchInput, deps: CandidateResearchDeps = {}): Promise<CandidateResearchResult> {
  const gap = input?.gap;
  const candidate = input?.candidate;
  if (!gap || !candidate) throw new Error('FAIL_CLOSED: research needs a gap and a candidate.');
  const gapKey = String(gap.key ?? '').trim();
  if (!gapKey) throw new Error('FAIL_CLOSED: the gap has no key.');
  const fullName = String(candidate.fullName ?? '').trim();
  if (!REPO_FULL_NAME.test(fullName)) throw new Error(`FAIL_CLOSED: "${dataText(fullName, 120)}" is not an owner/repo name.`);
  const pinnedSha = String(candidate.pinnedSha ?? '').trim().toLowerCase();
  if (!COMMIT_SHA.test(pinnedSha)) throw new Error('FAIL_CLOSED: the candidate is not pinned to a commit (pinnedSha); research never reads an unpinned candidate.');
  if (candidate.gapKey && candidate.gapKey !== gapKey) throw new Error(`FAIL_CLOSED: the candidate belongs to gap "${dataText(candidate.gapKey, 80)}", not "${dataText(gapKey, 80)}".`);

  const now = deps.now ?? (() => new Date());
  const env = deps.env ?? process.env;
  const tenantId = String(deps.tenantId ?? '').trim() || LOCAL_PRIMARY_TENANT;
  const actorId = String(deps.actorId ?? '').trim() || 'capability-candidate-research';
  const repoPath = `/repos/${fullName}`;
  // The channel is checked before anything is read or written: closed means no request and no file.
  assertOutboundChannelAllowed('github-capability-search', `${GITHUB_API}${repoPath}`, env);

  const startedAt = now();
  const ctx: ReadContext = {
    doFetch: deps.fetch ?? fetch,
    token: deps.token !== undefined ? deps.token : resolveReadOnlyGithubToken(RESEARCH_TOKEN_READER, tenantId),
    env,
    dir: join(deps.dataDir ?? getDataRoot(), 'capability-search', 'research', safeSegment(gapKey, 'gap'), fullName.replace('/', '__')),
    stamp: fileStamp(startedAt),
    now,
    responses: [],
    notes: [],
  };

  // ── Read (each response saved before the next step looks at it) ──
  const ref = `ref=${pinnedSha}`;
  const root = await readGithub(ctx, 'root', `${repoPath}/contents?${ref}`, true);
  const rootEntries = root.status === 200 ? listingOf(root.body) : [];
  const hasDir = (name: string) => rootEntries.find((e) => e.type === 'dir' && e.name.toLowerCase() === name.toLowerCase())?.name ?? null;
  await readGithub(ctx, 'readme', `${repoPath}/readme?${ref}`, true);
  const docsDir = DOCS_DIRS.map(hasDir).find((d): d is string => Boolean(d) && /^[A-Za-z0-9._-]+$/.test(String(d)));
  if (docsDir) await readGithub(ctx, 'docs-index', `${repoPath}/contents/${encodeURIComponent(docsDir)}?${ref}`, true);
  for (const manifest of MANIFESTS) {
    if (rootEntries.some((e) => e.type === 'file' && e.name === manifest)) {
      await readGithub(ctx, `manifest:${manifest}`, `${repoPath}/contents/${encodeURIComponent(manifest)}?${ref}`, true);
    }
  }
  if (rootEntries.some((e) => e.type === 'dir' && e.name === '.github')) {
    const index = await readGithub(ctx, 'workflows-index', `${repoPath}/contents/.github/workflows?${ref}`, true);
    const workflowFiles = index.status === 200
      ? listingOf(index.body).filter((e) => e.type === 'file' && /^[A-Za-z0-9._-]{1,100}\.ya?ml$/.test(e.name)).map((e) => e.name).sort().slice(0, MAX_WORKFLOW_FILES)
      : [];
    for (const file of workflowFiles) await readGithub(ctx, `workflow:${file}`, `${repoPath}/contents/.github/workflows/${encodeURIComponent(file)}?${ref}`, true);
  }
  await readGithub(ctx, 'releases', `${repoPath}/releases?per_page=${RELEASES_PAGE_SIZE}&page=1`, false);
  await readGithub(ctx, 'issues', `${repoPath}/issues?state=open&sort=created&direction=desc&per_page=${ISSUES_PAGE_SIZE}&page=1`, false);

  // ── Interpret (pure), decide (structured fields only), emit (never enqueue) ──
  const evidence = extractCandidateEvidence(ctx.responses, { primaryLanguage: candidate.primaryLanguage });
  const decision = decideResearchRoute(gap, candidate, evidence);
  let route: ResearchRoute = decision.route;
  const reasons = [...decision.reasons];
  let buildSpec: BuildSpec | undefined;
  let buildSpecSha256: string | undefined;
  let cleanRoom: CleanRoomProposal | undefined;
  if (route === 'glue-build') {
    const checked = validateBuildSpec(glueBuildSpecDraft(gap, candidate, evidence, fullName, pinnedSha));
    if (checked.ok) {
      buildSpec = checked.spec;
      buildSpecSha256 = canonicalSha256(buildSpec);
    } else {
      route = 'no-fit';
      reasons.splice(0, reasons.length, `the glue BuildSpec did not pass the build worker's validation: ${checked.error}`);
    }
  } else if (route === 'clean-room') {
    cleanRoom = cleanRoomProposal(gap, candidate, evidence, fullName, pinnedSha, decision.licenceClass);
  }

  const ownerTapReasons = ownerTapReasonsFor({
    license: candidate.spdx,
    advisories: Array.isArray(candidate.openAdvisories) ? candidate.openAdvisories : [],
    activity: { pushedAt: String(candidate.pushedAt ?? ''), archived: candidate.archived === true, inactive: candidate.inactive === true, monthsSincePush: monthsSince(String(candidate.pushedAt ?? ''), startedAt) },
  });
  if (route !== 'no-fit') {
    const advisories = Array.isArray(candidate.openAdvisories) ? candidate.openAdvisories.length : 0;
    if (ownerTapReasons.includes('OPEN_ADVISORY')) reasons.push(`${advisories} open security advisor${advisories === 1 ? 'y' : 'ies'}: disqualified until the owner taps — the spec is emitted but not eligible to run`);
    if (ownerTapReasons.includes('INACTIVE')) reasons.push('the repository is inactive: the owner taps before it enters the sandbox');
    reasons.push(`${route === 'glue-build' ? 'BuildSpec' : 'clean-room proposal'} emitted, not enqueued: the orchestrator checks the owner's standing permission before anything is enqueued`);
  }
  const eligibleUnderStandingPermission = route !== 'no-fit' && ownerTapReasons.length === 0;

  // ── Optional summary: after every decision, on a copy; stored under a fixed label, read by nothing ──
  const notes = [...ctx.notes, ...evidence.notes];
  let modelSummary: CandidateModelSummary | undefined;
  if (deps.summarize) {
    try {
      const text = await deps.summarize(structuredClone({ gapKey, capability: gap.capability, fullName, pinnedSha, readme: evidence.readme?.text ?? null, facts: evidence.facts }));
      modelSummary = { label: MODEL_SUMMARY_LABEL, text: boundedSummary(text) };
    } catch (error) {
      notes.push(`summary unavailable: ${failureText(error)}`);
    }
  }

  const sources: CandidateResearchSource[] = ctx.responses.map((r) => ({ kind: r.kind, url: r.url, sha256: r.sha256, status: r.status, pinned: r.pinned, path: r.path }));
  const auditEventIds: string[] = [];
  auditEventIds.push(appendAuditEvent({
    tenantId,
    userId: actorId,
    mutationType: CAPABILITY_SEARCH_AUDIT.research,
    entityType: CAPABILITY_SEARCH_ENTITY,
    entityId: fullName,
    operation: CAPABILITY_SEARCH_AUDIT.research,
    payload: {
      kind: 'research',
      gapKey,
      fullName,
      pinnedSha,
      complete: evidence.complete,
      facts: evidence.facts,
      factSources: evidence.factSources,
      sources: sources.map((s) => ({ kind: s.kind, url: s.url, sha256: s.sha256, status: s.status, pinned: s.pinned, path: s.path })),
      route,
      reasons,
      licenceClass: decision.licenceClass,
      platformFit: decision.platformFit,
      ownerTapReasons,
      eligibleUnderStandingPermission,
      truncations: evidence.truncations,
      documentation: evidence.documentation
        ? { kept: evidence.documentation.lines.length, codeBlocks: evidence.documentation.codeBlocks, setAsideInstructionShaped: evidence.documentation.setAsideInstructionShaped, setAsideAsCode: evidence.documentation.setAsideAsCode }
        : null,
      modelSummary: modelSummary ? { label: modelSummary.label, sha256: createHash('sha256').update(modelSummary.text).digest('hex') } : null,
    },
  }).eventId);
  if (buildSpec || cleanRoom) {
    auditEventIds.push(appendAuditEvent({
      tenantId,
      userId: actorId,
      mutationType: CAPABILITY_SEARCH_AUDIT.buildSpec,
      entityType: CAPABILITY_SEARCH_ENTITY,
      entityId: fullName,
      operation: CAPABILITY_SEARCH_AUDIT.buildSpec,
      payload: {
        kind: route,
        gapKey,
        fullName,
        pinnedSha,
        route,
        specSha256: buildSpecSha256 ?? cleanRoom?.specSha256 ?? null,
        status: cleanRoom?.status ?? null,
        enqueued: false,
        eligibleUnderStandingPermission,
        ownerTapReasons,
        note: 'emitted, not enqueued: the orchestrator checks the owner\'s standing permission before anything is enqueued',
      },
    }).eventId);
  }

  return {
    gapKey,
    fullName,
    pinnedSha,
    researchedAt: startedAt.toISOString(),
    complete: evidence.complete,
    facts: evidence.facts,
    factSources: evidence.factSources,
    sources,
    ...(modelSummary ? { modelSummary } : {}),
    route,
    reasons,
    licenceClass: decision.licenceClass,
    platformFit: decision.platformFit,
    ownerTapReasons,
    eligibleUnderStandingPermission,
    ...(buildSpec ? { buildSpec, buildSpecSha256 } : {}),
    ...(cleanRoom ? { cleanRoom } : {}),
    interfaces: evidence.interfaces,
    docsPages: evidence.docsPages,
    declaredManifestLicence: evidence.declaredManifestLicence,
    openIssues: evidence.openIssues,
    truncations: evidence.truncations,
    notes,
    enqueued: false,
    auditEventIds,
  };
}
