import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { logger } from '../utils/logging.js';
import { withOpenSourceMaintenanceEgress } from './internet-governance.js';
import { assertOutboundChannelAllowed } from './network-policy.js';
import { scanCapabilityArchive, type CapabilityThreatReport } from './capability-download-security.js';
import { reportModelInfection } from './kingmaker-alert-broadcast.js';
import { resolveReadOnlyGithubToken, type GithubTokenReader } from './github-read-token.js';
import { candidateLicenceClass, type CandidateLicenceClass } from './github-capability-contracts.js';

const SCOUT_TOKEN_READER: GithubTokenReader = { actorId: 'capability-scout', purpose: 'open-source-capability-scout' };

const DATA_ROOT = process.env.SOLOMON_DATA_DIR ?? join(process.cwd(), 'data');
const SCOUT_ROOT = join(DATA_ROOT, 'capability-scout');
const STATE_PATH = join(SCOUT_ROOT, 'state.json');
const MAX_ARCHIVE_BYTES = 160 * 1024 * 1024;

// ── LICENCE — one truth, no scout allowlist ─────────────────────────────────
// Every licence decision here is candidateLicenceClass (github-capability-contracts), which delegates to
// code-licence-gate.classifyCodeLicence. Staging into quarantine is NOT entry into the core, so:
//   • permissive                       → may auto-stage; the licence needs no owner review;
//   • weak copyleft (MPL, LGPL, EPL, …) → may stage at a file/package boundary (axe-core is MPL-2.0); modified
//                                        files keep their notices and source obligations; FLAGGED for owner review;
//   • copyleft (GPL/AGPL)              → may stage ONLY across a process boundary (heavyweight services such as
//                                        SearXNG); never linked into the desktop app; FLAGGED for owner review;
//   • unknown / NOASSERTION / missing  → never acquired; the owner is asked.
// Nothing here activates anything: every observation carries activationAuthority USER_REQUIRED.

/**
 * @deprecated Kept for compatibility only and never consulted for a decision — call licenseMayAutoStage /
 * licenseMayAcquire. Derived through the licence truth, so it can never list a licence that truth rejects.
 */
export const OPEN_SOURCE_LICENSES: ReadonlySet<string> = new Set(
  ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', 'Unlicense', 'CC0-1.0', 'Zlib']
    .filter((spdx) => candidateLicenceClass(spdx) === 'permissive'),
);

export interface CapabilityTarget {
  id: string;
  repository: string;
  engine: string;
  heavyweight?: boolean;
}

export const CORE_CAPABILITY_TARGETS: CapabilityTarget[] = [
  { id: 'ltx-video', repository: 'Lightricks/LTX-Video', engine: 'titan-video', heavyweight: true },
  { id: 'cogvideox-fun', repository: 'aigc-apps/CogVideoX-Fun', engine: 'titan-video', heavyweight: true },
  { id: 'animatediff', repository: 'guoyww/AnimateDiff', engine: 'titan-video', heavyweight: true },
  { id: 'controlnet', repository: 'lllyasviel/ControlNet', engine: 'titan-video', heavyweight: true },
  { id: 'openaleph', repository: 'openaleph/openaleph', engine: 'aleph', heavyweight: true },
  { id: 'blender', repository: 'blender/blender', engine: 'blender', heavyweight: true },
  { id: 'godot', repository: 'godotengine/godot', engine: 'godot', heavyweight: true },
  // DIMOS — the LOCAL (room-scale) half of the two-scale spatial world model: camera/LiDAR SLAM +
  // spatio-temporal memory + object permanence (Apache-2.0, commercial-safe). Acquired + quarantined
  // + threat-scanned here (STAGED, never auto-activated). It is heavyweight (a Python robotics SDK
  // with MuJoCo); standing up the managed venv + Mac-camera perception is a later provisioning axis.
  // The runtime adapter (dimos-runtime.ts) stays OBSERVATION_AND_PROPOSAL_ONLY — it never actuates.
  { id: 'dimos', repository: 'dimensionalOS/dimos', engine: 'spatial-dimos', heavyweight: true },
  { id: 'pipecat', repository: 'pipecat-ai/pipecat', engine: 'voice' },
  { id: 'fluid-audio', repository: 'FluidInference/FluidAudio', engine: 'voice' },
  { id: 'goose', repository: 'block/goose', engine: 'codegen' },
  { id: 'docling', repository: 'docling-project/docling', engine: 'evidence' },
  // AGPL services stay across a loopback process/container boundary. Their
  // source is inspected, but never linked into the proprietary desktop app.
  { id: 'searxng', repository: 'searxng/searxng', engine: 'evidence-search', heavyweight: true },
  { id: 'archivebox', repository: 'ArchiveBox/ArchiveBox', engine: 'evidence-receipts', heavyweight: true },
  { id: 'torlink', repository: 'baairon/torlink', engine: 'media-discovery' },
  // GPL stays isolated behind a loopback service/process boundary.
  { id: 'prowlarr', repository: 'Prowlarr/Prowlarr', engine: 'media-indexing', heavyweight: true },
  { id: 'activepieces', repository: 'activepieces/activepieces', engine: 'connectors', heavyweight: true },
  { id: 'river', repository: 'online-ml/river', engine: 'routing-learning' },
  { id: 'dspy', repository: 'stanfordnlp/dspy', engine: 'answer-quality' },
  // MemPalace is scouted as a bounded memory/retrieval contributor. Solomon's
  // evidence ledger, tenant isolation, retention policy, and action authority
  // remain canonical; staged source never becomes an automatic memory owner.
  { id: 'mempalace', repository: 'MemPalace/mempalace', engine: 'memory-retrieval' },
  { id: 'promptfoo', repository: 'promptfoo/promptfoo', engine: 'answer-quality' },
  // AGPL implementations are never linked into Solomon. Dangerzone remains an
  // isolated, on-demand sanitation worker that returns a newly rendered file.
  { id: 'dangerzone', repository: 'freedomofpress/dangerzone', engine: 'document-sanitization', heavyweight: true },
  { id: 'opentelemetry-js', repository: 'open-telemetry/opentelemetry-js', engine: 'evidence-telemetry' },
  { id: 'axe-core', repository: 'dequelabs/axe-core', engine: 'website-quality' },
  { id: 'lighthouse', repository: 'GoogleChrome/lighthouse', engine: 'website-quality', heavyweight: true },
];

export interface CapabilityObservation {
  id: string;
  repository: string;
  engine: string;
  revision?: string;
  version?: string;
  license?: string;
  /** The licence bucket from the one licence truth. */
  licenceClass?: CandidateLicenceClass;
  /** Present when the licence needs the owner's review before anything beyond quarantine. */
  licenceOwnerReview?: string;
  status: 'CURRENT' | 'STAGED' | 'SECURITY_REVIEW_REQUIRED' | 'WORKER_REQUIRED' | 'DISCOVERED' | 'REJECTED' | 'UNAVAILABLE';
  reason: string;
  archivePath?: string;
  threatReport?: CapabilityThreatReport;
  pros: string[];
  cons: string[];
  vocalDisclosure: string;
  activationAuthority: 'USER_REQUIRED';
  discoveredAt: string;
}

export interface CapabilityScoutState {
  schemaVersion: 1;
  launchScannedAt: string | null;
  running: boolean;
  observations: CapabilityObservation[];
  discoveries: CapabilityObservation[];
  error?: string;
}

let state: CapabilityScoutState = loadState();
let active: Promise<CapabilityScoutState> | null = null;

function loadState(): CapabilityScoutState {
  try {
    return JSON.parse(readFileSync(STATE_PATH, 'utf8')) as CapabilityScoutState;
  } catch {
    return { schemaVersion: 1, launchScannedAt: null, running: false, observations: [], discoveries: [] };
  }
}

function saveState(next: CapabilityScoutState): void {
  mkdirSync(SCOUT_ROOT, { recursive: true });
  const temporary = `${STATE_PATH}.next`;
  writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, STATE_PATH);
  state = next;
}

export function getCapabilityScoutState(): CapabilityScoutState {
  return JSON.parse(JSON.stringify(state)) as CapabilityScoutState;
}

const MAX_DISCOVERIES = 60;

/**
 * Add (or refresh) discoveries found outside the launch scan — compute-fallback research proposals. They
 * enter as DISCOVERED with USER_REQUIRED authority: nothing is downloaded, staged or activated here; trying
 * one is the operator's call through the same governed acquisition every discovery goes through.
 */
export function recordCapabilityDiscoveries(entries: CapabilityObservation[]): CapabilityScoutState {
  const incoming = entries.filter((entry) => entry.status === 'DISCOVERED' && entry.activationAuthority === 'USER_REQUIRED');
  if (incoming.length === 0) return getCapabilityScoutState();
  const ids = new Set(incoming.map((entry) => entry.id));
  saveState({ ...state, discoveries: [...incoming, ...state.discoveries.filter((entry) => !ids.has(entry.id))].slice(0, MAX_DISCOVERIES) });
  return getCapabilityScoutState();
}

/** Permissive only: the licence alone never needs the owner's review. */
export function licenseMayAutoStage(spdx: string | null | undefined): boolean {
  return candidateLicenceClass(spdx) === 'permissive';
}

/**
 * May the source be STAGED into quarantine (never into the core)? Permissive and weak copyleft stage at a
 * file/package boundary; copyleft only across a process boundary; unknown never. Anything that is not
 * permissive is flagged by scoutLicenceOwnerReview.
 */
export function licenseMayAcquire(spdx: string | null | undefined, separateProcess: boolean): boolean {
  const licenceClass = candidateLicenceClass(spdx);
  if (licenceClass === 'permissive' || licenceClass === 'weak-copyleft') return true;
  return licenceClass === 'copyleft' && separateProcess;
}

/** Why a staged source's licence needs the owner's review before anything beyond quarantine; null = none. */
export function scoutLicenceOwnerReview(spdx: string | null | undefined): { licenceClass: CandidateLicenceClass; reason: string } | null {
  const licenceClass = candidateLicenceClass(spdx);
  const shown = String(spdx ?? '').trim() || 'none stated';
  if (licenceClass === 'permissive') return null;
  if (licenceClass === 'weak-copyleft') return { licenceClass, reason: `Licence ${shown} is weak copyleft: staged at a file/package boundary only; owner review before any use beyond quarantine.` };
  if (licenceClass === 'copyleft') return { licenceClass, reason: `Licence ${shown} is copyleft: only ever across a process boundary, never linked; owner review before any use beyond quarantine.` };
  return { licenceClass, reason: `Licence ${shown} is unknown: not acquired; the owner must read it first.` };
}

function headers(token: string | null): Record<string, string> {
  const result: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Solomon-OS-open-source-capability-scout',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) result.Authorization = `Bearer ${token}`;
  return result;
}

/** GET a GitHub API URL with the scout's headers (the read-only token when one resolves). Callers run it inside
 *  withOpenSourceMaintenanceEgress — the only lane that may reach api.github.com. */
export async function githubJson<T>(url: string, token: string | null): Promise<T> {
  const response = await fetch(url, { headers: headers(token), signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new Error(`GitHub ${response.status} for ${url}`);
  return response.json() as Promise<T>;
}

async function downloadArchive(repository: string, branch: string, destination: string, token: string | null): Promise<string> {
  return streamArchiveToQuarantine(`https://api.github.com/repos/${repository}/tarball/${encodeURIComponent(branch)}`, {
    destination, requestHeaders: headers(token), redirect: 'follow', quarantineDir: join(SCOUT_ROOT, 'quarantine'),
  });
}

/**
 * The one archive download path: size-capped while streaming, written to a .partial file, renamed into
 * quarantine only when complete, content-addressed by sha256. Nothing downloaded here is ever executed
 * or extracted by this function.
 */
async function streamArchiveToQuarantine(url: string, options: {
  destination: string;
  requestHeaders: Record<string, string>;
  redirect: 'follow' | 'error';
  quarantineDir: string;
}): Promise<string> {
  const { destination } = options;
  const response = await fetch(url, {
    headers: options.requestHeaders, redirect: options.redirect, signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok || !response.body) throw new Error(`Archive download failed (${response.status}).`);
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > MAX_ARCHIVE_BYTES) throw new Error('Archive exceeds the coordinator staging budget.');
  mkdirSync(options.quarantineDir, { recursive: true });
  const partial = `${destination}.partial`;
  let downloaded = 0;
  const meter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      downloaded += chunk.byteLength;
      if (downloaded > MAX_ARCHIVE_BYTES) throw new Error('Archive exceeded the coordinator staging budget.');
      controller.enqueue(chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(response.body.pipeThrough(meter) as never), createWriteStream(partial, { mode: 0o600 }));
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
  renameSync(partial, destination);
  return createHash('sha256').update(readFileSync(destination)).digest('hex');
}

const GITHUB_FULL_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const COMMIT_SHA = /^[0-9a-f]{40}$/;

/**
 * Fetch a capability-search candidate at its PINNED commit into quarantine:
 * https://codeload.github.com/<owner>/<repo>/tar.gz/<sha>. Same streaming, size cap and content address
 * as the scout's own download. Egress is double-gated: the owner must have approved the
 * 'github-capability-search' outbound channel, and the request runs inside the open-source maintenance
 * egress scope (api.github.com / codeload.github.com only). No token is sent — a public archive needs
 * none — and redirects are refused so the fetch cannot leave codeload.github.com.
 */
export async function downloadCapabilityArchiveAtCommit(input: {
  fullName: string;
  commitSha: string;
  destination: string;
}): Promise<{ archivePath: string; sha256: string; url: string }> {
  const fullName = String(input.fullName ?? '').trim();
  const commitSha = String(input.commitSha ?? '').trim();
  if (!GITHUB_FULL_NAME.test(fullName) || fullName.split('/')[1]?.startsWith('.')) {
    throw new Error('FAIL_CLOSED: candidate repository name is not a valid owner/repo.');
  }
  if (!COMMIT_SHA.test(commitSha)) throw new Error('FAIL_CLOSED: a pinned 40-hex commit sha is required to fetch a candidate.');
  if (!isAbsolute(input.destination)) throw new Error('FAIL_CLOSED: quarantine destination must be an absolute path.');
  const url = `https://codeload.github.com/${fullName}/tar.gz/${commitSha}`;
  assertOutboundChannelAllowed('github-capability-search', url);
  const sha256 = await withOpenSourceMaintenanceEgress(() => streamArchiveToQuarantine(url, {
    destination: input.destination,
    requestHeaders: { 'User-Agent': 'Solomon-OS-open-source-capability-scout' },
    redirect: 'error',
    quarantineDir: dirname(input.destination),
  }));
  return { archivePath: input.destination, sha256, url };
}

async function inspectTarget(target: CapabilityTarget, previous: CapabilityObservation | undefined, token: string | null): Promise<CapabilityObservation> {
  const now = new Date().toISOString();
  const result = (entry: Omit<CapabilityObservation, 'pros' | 'cons' | 'vocalDisclosure' | 'activationAuthority'>): CapabilityObservation => {
    const pros = [`Adds or updates ${target.engine} capability`, 'Source and license are inspectable locally', target.heavyweight ? 'Heavy compute stays off the 8 GB coordinator' : 'Can be staged without a cloud service'];
    const licenceReview = entry.status === 'UNAVAILABLE' ? null : scoutLicenceOwnerReview(entry.license);
    // Recomputed on every observation (a carried-over previous entry never keeps a stale review flag).
    const licence = entry.status === 'UNAVAILABLE' ? {} : { licenceClass: candidateLicenceClass(entry.license), licenceOwnerReview: licenceReview?.reason };
    const cons = ['Downloading code opens a supply-chain and archive-parser attack surface', 'New code may add filesystem, process, or network behavior', entry.status === 'SECURITY_REVIEW_REQUIRED' ? 'Threat review is incomplete, so ingestion is blocked' : 'Compatibility still must be proven before execution', ...(licenceReview ? [licenceReview.reason] : [])];
    return { ...entry, ...licence, pros, cons, activationAuthority: 'USER_REQUIRED', vocalDisclosure: `${target.id}. Benefit: ${pros.join('; ')}. Risk: ${cons.join('; ')}. Full installation and activation require your authority. Current decision: ${entry.reason}` };
  };
  try {
    const repo = await githubJson<{ archived: boolean; license: { spdx_id?: string } | null; default_branch: string; pushed_at: string }>(`https://api.github.com/repos/${target.repository}`, token);
    // pushed_at is the cheap launch comparison; the downloaded source archive is
    // content-addressed below. This keeps the free path to one API request per
    // known repository instead of exhausting GitHub's anonymous hourly quota.
    const revision = repo.pushed_at;
    const license = repo.license?.spdx_id;
    if (repo.archived) return result({ ...target, license, revision, status: 'REJECTED', reason: 'Repository is archived.', discoveredAt: now });
    if (!licenseMayAcquire(license, target.heavyweight === true)) return result({ ...target, license, revision, status: 'REJECTED', reason: `License ${license ?? 'unknown'} is not approved for automatic acquisition.`, discoveredAt: now });
    if (previous?.revision === revision && (target.heavyweight || (previous.archivePath && existsSync(previous.archivePath)))) {
      return result({ ...previous, license, status: target.heavyweight ? 'WORKER_REQUIRED' : previous.status, reason: target.heavyweight ? 'Latest source identified; model weights remain worker-owned.' : 'Latest verified revision is already staged.', discoveredAt: now });
    }
    if (target.heavyweight) {
      return result({ ...target, license, revision, status: 'WORKER_REQUIRED', reason: 'Latest source identified; acquisition is delegated to a compatible worker so the 8 GB coordinator stays light.', discoveredAt: now });
    }
    const destination = join(SCOUT_ROOT, 'quarantine', `${target.id}-${createHash('sha256').update(revision).digest('hex').slice(0, 12)}.tar.gz`);
    const digest = existsSync(destination) ? createHash('sha256').update(readFileSync(destination)).digest('hex') : await downloadArchive(target.repository, repo.default_branch, destination, token);
    const threatReport = await scanCapabilityArchive(destination);
    // Boundary 3 → model-infection bus: a code-execution-capable (pickle-family) model weight
    // smuggled inside an acquired archive is a distinct infection vector. The download is already
    // quarantined (ingestion blocked below); this reports the fact one-way to Kingmaker.
    if (threatReport.unsafeWeightFormat) {
      reportModelInfection({
        boundary: 'ACQUISITION',
        status: 'UNSAFE_FORMAT',
        artifactClass: 'acquired-archive-weight',
        signals: threatReport.weightFiles.length,
        contained: true, // the archive stays in quarantine; ingestion is blocked
        detail: `pickle-family weight(s) in acquired source ${target.id}`,
      });
    }
    return result({ ...target, license, revision, version: digest, status: threatReport.ingestionAllowed ? 'STAGED' : 'SECURITY_REVIEW_REQUIRED', reason: threatReport.ingestionAllowed ? `Threat sandbox passed; content-addressed source remains staged in quarantine (sha256:${digest.slice(0, 16)}).` : 'Threat sandbox found attack-surface behavior requiring deeper isolated analysis. Ingestion is blocked.', archivePath: destination, threatReport, discoveredAt: now });
  } catch (error) {
    return result({ ...target, status: 'UNAVAILABLE', reason: error instanceof Error ? error.message : String(error), discoveredAt: now });
  }
}

async function discoverCandidates(token: string | null): Promise<CapabilityObservation[]> {
  const now = new Date().toISOString();
  const query = encodeURIComponent('topic:artificial-intelligence stars:>500 archived:false');
  try {
    const result = await githubJson<{ items: Array<{ full_name: string; description: string | null; license: { spdx_id?: string } | null; default_branch: string }> }>(`https://api.github.com/search/repositories?q=${query}&sort=updated&order=desc&per_page=12`, token);
    const known = new Set(CORE_CAPABILITY_TARGETS.map((target) => target.repository.toLowerCase()));
    return result.items.filter((item) => !known.has(item.full_name.toLowerCase()) && licenseMayAutoStage(item.license?.spdx_id)).map((item) => ({
      id: item.full_name.replace('/', '--'), repository: item.full_name, engine: 'unassigned', license: item.license?.spdx_id,
      status: 'DISCOVERED', reason: item.description ?? 'Open-source capability candidate awaiting sandbox compatibility analysis.', discoveredAt: now,
      pros: ['Potential new local capability', 'Open-source license metadata is available'],
      cons: ['Not yet downloaded or threat-scanned', 'Compatibility and maintenance cost are unknown'],
      vocalDisclosure: `${item.full_name} is a possible open-source capability. Benefit: it may add a new local tool. Risk: it is not downloaded, threat-scanned, or compatibility-tested, so it has not been activated.`,
      activationAuthority: 'USER_REQUIRED',
    }));
  } catch (error) {
    logger.warn('capability-scout', 'Open-source discovery search unavailable', { error: error instanceof Error ? error.message : String(error) });
    return [];
  }
}

export function startLaunchCapabilityScout(): Promise<CapabilityScoutState> {
  if (active) return active;
  if (process.env.SOLOMON_CAPABILITY_SCOUT_ENABLED === '0') return Promise.resolve(getCapabilityScoutState());
  const previous = new Map(state.observations.map((entry) => [entry.id, entry]));
  saveState({ ...state, running: true, error: undefined });
  active = withOpenSourceMaintenanceEgress(async () => {
    const token = resolveReadOnlyGithubToken(SCOUT_TOKEN_READER);
    const observations: CapabilityObservation[] = [];
    // Intentionally serial and low-memory: startup conversation always wins.
    for (const target of CORE_CAPABILITY_TARGETS) observations.push(await inspectTarget(target, previous.get(target.id), token));
    const discoveries = await discoverCandidates(token);
    // Discoveries recorded by compute-fallback research outlive a launch rescan: they are proposals still
    // waiting on the operator, not search results this scan replaces.
    const proposed = state.discoveries.filter((entry) => entry.engine.startsWith('compute-fallback:') && !discoveries.some((d) => d.id === entry.id));
    const next: CapabilityScoutState = { schemaVersion: 1, launchScannedAt: new Date().toISOString(), running: false, observations, discoveries: [...discoveries, ...proposed] };
    saveState(next);
    logger.info('capability-scout', 'Launch capability scan complete', {
      staged: observations.filter((entry) => entry.status === 'STAGED').length,
      workerRequired: observations.filter((entry) => entry.status === 'WORKER_REQUIRED').length,
      discovered: discoveries.length,
      rejected: observations.filter((entry) => entry.status === 'REJECTED').length,
    });
    return getCapabilityScoutState();
  }).catch((error) => {
    const failed = { ...state, running: false, launchScannedAt: new Date().toISOString(), error: error instanceof Error ? error.message : String(error) };
    saveState(failed);
    return getCapabilityScoutState();
  }).finally(() => { active = null; });
  return active;
}
