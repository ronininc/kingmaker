// MODEL TRIALS — one campaign: find candidates on Hugging Bay, pull each safely, trial each on this device one at
// a time against the model doing the role now, record everything, keep the winners, stage the losers.
//
// The order of refusals is the order of cost: nothing is downloaded until the licence, the impersonation check,
// the file format, the device's byte ceiling, the disk budget and the upstream hash witness have all passed.
// Nothing is loaded until the downloaded bytes hash to the expected sha256 and the integrity sentinel pins them.
//
// Winners (ADOPTABLE) stay installed under their real name and are PROPOSED — adoption changes behaviour, so it
// waits for the operator's word (model-trial-lane.ts). Losers (DUD, or WORKS but not better) leave through the
// governed delete flow: the GGUF is moved to the To Delete folder on the Desktop (reversible: "put them back";
// "delete them" sends it to the Trash, never a hard delete), and the trial's own Ollama copy — a duplicate of
// those bytes, recreatable from them — is removed. Duds are remembered and never re-tried without a new reason.

import { lstatSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { generateId } from '../../utils/ids.js';
import { readSystemDiskFree, resolveDiskFloorBytes } from '../disk-floor-guard.js';
import { pinAuthoritativeFingerprint, retireModelIntegrityPin, verifyModelFileIntegrity, verifyOllamaModelIntegrity } from '../model-integrity.js';
import { detectModelHostMemoryGb } from '../model-memory.js';
import { getOllamaEndpoint, getOllamaModel, resolveFastClassifierModel } from '../ollama-local-provider.js';
import { modelLoadGuardConfig } from '../ollama-model-load-guard.js';
import { selectLicenceCleanCodegenModel } from '../sovereign-ollama-orchestrator.js';
import { OllamaPlannerModel } from '../control-surface/agent/planner-model.js';
import { stageItems, type StageResult } from '../control-surface/providers/files/staging.js';
import { currentDeviceProfile, type DeviceProfile } from './device-profile.js';
import { governedJsonFetch, fetchDownloadPlan, fetchLicenceLineage, fetchTyposquatVerdict, ollamaFamilyKey, pickWeightFile, ROLE_QUERIES, searchCatalog, shortlistCandidates, upstreamWitnessSha256, type CatalogRow, type JsonFetch, type ShortlistEntry } from './hugging-bay-catalog.js';
import { downloadWeightGoverned } from './governed-weight-download.js';
import { decideModelLicence, type ModelLicenceDecision, type ModelTrialRole } from './model-licence-policy.js';
import { importGgufToOllama, removeTrialModel, showOllamaModel, trialModelName } from './ollama-trial-model.js';
import { benchModel, decideTrialVerdict, type TrialMeasurements } from './trial-bench.js';
import { admitDudRetry, dudKeyFor, findDud, latestMeasuredRun, listTrialRuns, recordTrialRun, rememberDud, type RunVerdict, type TrialRunRecord } from './trial-store.js';

export interface CampaignRequest {
  role: ModelTrialRole;
  /** Candidates to actually trial (downloads), default 3. */
  maxCandidates?: number;
  /** Override the role's catalog queries. */
  query?: string | null;
  /** A new reason that allows remembered duds to be tried again. */
  retryReason?: string | null;
  requestedBy: string;
  campaignId?: string;
}

export interface CampaignDeps {
  device?: DeviceProfile;
  endpoint?: string;
  fetchJson?: JsonFetch;
  trialsDir?: string;
  diskBudgetBytes?: number;
  freeDiskBytes?: () => number | null;
  installed?: () => Promise<{ names: string[]; sizes: Record<string, number> }>;
  currentRoleModel?: (role: ModelTrialRole, installed: string[], sizes: Record<string, number>) => Promise<string | null>;
  download?: typeof downloadWeightGoverned;
  importModel?: typeof importGgufToOllama;
  removeModel?: typeof removeTrialModel;
  bench?: (model: string, role: ModelTrialRole) => Promise<TrialMeasurements>;
  stage?: (path: string, label: string) => Promise<StageResult>;
  integrity?: {
    pinUpstream: (path: string, sha256: string) => void;
    verifyFile: (path: string) => Promise<{ status: string; detections: string[] }>;
    verifyOllama: (model: string) => Promise<{ status: string } | null>;
    retirePin: (model: string) => void;
  };
  onPhase?: (phase: string) => void;
  signal?: AbortSignal;
}

export interface CandidateOutcome {
  repo: string;
  artifactId: string;
  model: string | null;
  verdict: RunVerdict;
  reasons: string[];
  licence: string | null;
  quant: string | null;
  fileBytes: number | null;
  measurements: TrialMeasurements | null;
  runId: string;
  removed: 'staged' | 'kept' | 'not-downloaded' | 'stage-failed';
}

export interface CampaignSummary {
  campaignId: string;
  device: Pick<DeviceProfile, 'deviceId' | 'label' | 'classKey'>;
  role: ModelTrialRole;
  incumbent: { model: string; runId: string; measurements: TrialMeasurements } | null;
  outcomes: CandidateOutcome[];
  skipped: Array<{ repo: string; why: string }>;
  adoptable: CandidateOutcome | null;
  staged: { count: number; bytes: number };
  stopped: string | null;
  catalogFailures: string[];
  /** Catalog rows read across all queries (0 with failures = the catalog did not answer). */
  catalogRows: number;
  spoken: string;
  startedAt: string;
  finishedAt: string;
}

export function defaultTrialsDir(env: NodeJS.ProcessEnv = process.env): string {
  // A visible folder in the home folder, not ~/Library: the governed delete flow only stages from places the
  // owner can see (it refuses ~/Library and hidden folders by design).
  return String(env.SOLOMON_MODEL_TRIAL_DIR ?? '').trim() || join(homedir(), 'Solomon Model Trials');
}

export function defaultDiskBudgetBytes(env: NodeJS.ProcessEnv = process.env): number {
  const gb = Number(env.SOLOMON_MODEL_TRIAL_DISK_BUDGET_GB);
  return (Number.isFinite(gb) && gb > 0 ? gb : 6) * 1024 ** 3;
}

/** Largest parameter count worth a trial on this device ("small" scales with RAM). */
export function deviceParamCeilingB(ramGb: number): number {
  return ramGb <= 8 ? 4 : ramGb <= 16 ? 8 : ramGb <= 32 ? 14 : 32;
}

function dirBytes(dir: string): number {
  let total = 0;
  const walk = (d: string) => {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const name of names) {
      const p = join(d, name);
      try { const st = lstatSync(p); if (st.isDirectory()) walk(p); else if (st.isFile()) total += st.size; } catch { /* vanished */ }
    }
  };
  walk(dir);
  return total;
}

async function defaultInstalled(endpoint: string): Promise<{ names: string[]; sizes: Record<string, number> }> {
  try {
    const tags = (await (await fetch(`${endpoint.replace(/\/+$/, '')}/api/tags`, { signal: AbortSignal.timeout(5_000) })).json()) as { models?: Array<{ name?: string; size?: number }> };
    const names: string[] = [];
    const sizes: Record<string, number> = {};
    for (const m of tags.models ?? []) if (m.name) { names.push(m.name); if (typeof m.size === 'number') sizes[m.name] = m.size; }
    return { names, sizes };
  } catch { return { names: [], sizes: {} }; }
}

/** The model doing `role` on this device right now, chosen the way Solomon chooses it. */
export async function defaultCurrentRoleModel(role: ModelTrialRole, installed: string[], sizes: Record<string, number>): Promise<string | null> {
  switch (role) {
    case 'coder': {
      const pin = String(process.env.SOLOMON_LOCAL_CODING_MODEL ?? '').trim();
      return pin || selectLicenceCleanCodegenModel(installed, getOllamaEndpoint(), detectModelHostMemoryGb(), sizes);
    }
    case 'general': return getOllamaModel();
    case 'classifier': return resolveFastClassifierModel();
    case 'planner': return (await new OllamaPlannerModel().available()).model;
  }
}

function defaultStage(path: string, label: string): Promise<StageResult> {
  const home = realpathSync.native(homedir());
  const st = statSync(path);
  return stageItems({
    roots: { home, applications: ['/Applications', join(home, 'Applications')] },
    items: [{ path, isDir: false, size: st.size, ino: Number(st.ino), dev: Number(st.dev), mtimeMs: st.mtimeMs, label }],
    label,
    requestedBy: 'model-trial-lane',
  });
}

const defaultIntegrity: NonNullable<CampaignDeps['integrity']> = {
  pinUpstream: (path, sha256) => pinAuthoritativeFingerprint({ artifactId: `file:${path}`, kind: 'FILE', fingerprint: sha256, format: 'GGUF' }),
  verifyFile: async (path) => { const v = await verifyModelFileIntegrity(path); return { status: v.status, detections: v.detections }; },
  verifyOllama: async (model) => (await verifyOllamaModelIntegrity()).find((v) => v.artifactId === `ollama:${model}`) ?? null,
  retirePin: (model) => { retireModelIntegrityPin(`ollama:${model}`, 'trial model removed by the model-trial lane'); },
};

const gb = (n: number | null | undefined) => (n === null || n === undefined ? '?' : `${(n / 1e9).toFixed(2)} GB`);
const shortName = (repo: string) => (repo.split('/').pop() ?? repo).replace(/[-_.](?:i1[-_.])?gguf$/i, '');

/** Run one campaign end to end. Never throws for a single candidate's failure; each one is recorded. */
export async function runModelTrialCampaign(req: CampaignRequest, deps: CampaignDeps = {}): Promise<CampaignSummary> {
  const startedAt = new Date().toISOString();
  const campaignId = req.campaignId ?? generateId('mtc');
  const device = deps.device ?? currentDeviceProfile();
  const endpoint = deps.endpoint ?? getOllamaEndpoint();
  const fetchJson = deps.fetchJson ?? governedJsonFetch;
  const trialsDir = deps.trialsDir ?? defaultTrialsDir();
  const budget = deps.diskBudgetBytes ?? defaultDiskBudgetBytes();
  const freeDisk = deps.freeDiskBytes ?? (() => readSystemDiskFree()?.freeBytes ?? null);
  const integrity = deps.integrity ?? defaultIntegrity;
  const phase = (p: string) => deps.onPhase?.(p);
  const maxCandidates = Math.max(1, Math.min(6, req.maxCandidates ?? 3));
  const maxWeightBytes = Math.floor(device.ramBytes * modelLoadGuardConfig().maxFractionOfRam);
  const outcomes: CandidateOutcome[] = [];
  const skipped: Array<{ repo: string; why: string }> = [];
  let stopped: string | null = null;
  let stagedCount = 0;
  let stagedBytes = 0;

  const base = (): Omit<TrialRunRecord, 'runId' | 'verdict' | 'reasons' | 'finishedAt' | 'startedAt'> => ({
    campaignId, deviceId: device.deviceId, deviceClass: device.classKey, deviceLabel: device.label, role: req.role, model: null, source: 'hugging-bay',
    artifactId: null, repo: null, filePath: null, fileSha256: null, fileBytes: null, quant: null, upstreamRepo: null, revision: null, upstreamWitness: 'n/a',
    licence: null, licenceVerdict: null, licenceReason: null, licenceWarnings: [], commercialOutputOk: null, ollamaDigest: null, measurements: null, retryReason: req.retryReason ?? null,
  });

  // ── 1. The incumbent: the model doing this role here now, measured the same way (once per digest). ──────
  phase('Measuring the model doing this job now');
  const installed = await (deps.installed ?? (() => defaultInstalled(endpoint)))();
  let incumbent: CampaignSummary['incumbent'] = null;
  const incumbentModel = await (deps.currentRoleModel ?? defaultCurrentRoleModel)(req.role, installed.names, installed.sizes).catch(() => null);
  if (incumbentModel && installed.names.includes(incumbentModel)) {
    const digest = (await showOllamaModel(incumbentModel, { endpoint }).catch(() => null))?.digest ?? null;
    const prior = latestMeasuredRun(device.deviceId, req.role, incumbentModel, digest);
    if (prior?.measurements) {
      incumbent = { model: incumbentModel, runId: prior.runId, measurements: prior.measurements };
    } else {
      const t0 = new Date().toISOString();
      const m = await (deps.bench ?? ((model, role) => benchModel(model, role, { endpoint, onPhase: (p) => phase(`Measuring ${model}: ${p}`), signal: deps.signal })))(incumbentModel, req.role);
      const rec = recordTrialRun({ ...base(), source: 'incumbent', model: incumbentModel, ollamaDigest: digest, measurements: m, verdict: m.answered ? 'WORKS' : 'DUD', reasons: [`the ${req.role} Solomon uses on this device now`], startedAt: t0, finishedAt: new Date().toISOString() });
      incumbent = { model: incumbentModel, runId: rec.runId, measurements: m };
    }
  }

  // ── 2. Candidates from the catalog. ───────────────────────────────────────────────────────────────────
  phase('Searching Hugging Bay');
  const rows: CatalogRow[] = [];
  const catalogFailures: string[] = [];
  const queries = req.query ? [req.query] : [...ROLE_QUERIES[req.role]];
  for (const q of queries) {
    const r = await searchCatalog(q, { fetchJson, signal: deps.signal });
    rows.push(...r.rows);
    catalogFailures.push(...r.failures);
  }
  const measuredFamilies = new Set<string>(installed.names.map(ollamaFamilyKey));
  // A held licence is re-checked after a week (the upstream may have added one), not on every campaign.
  const HELD_RECHECK_MS = 7 * 24 * 60 * 60_000;
  const recentlyHeld = new Set<string>();
  for (const run of listTrialRuns({ deviceId: device.deviceId, role: req.role, limit: 500 })) {
    if (!run.repo) continue;
    if (run.verdict === 'HELD') { if (Date.now() - Date.parse(run.finishedAt) < HELD_RECHECK_MS) recentlyHeld.add(run.repo.toLowerCase()); continue; }
    if (run.verdict !== 'ERROR') measuredFamilies.add(run.repo.toLowerCase());
  }
  const shortlist = shortlistCandidates(rows, { role: req.role, maxParamsB: deviceParamCeilingB(device.ramGb), limit: maxCandidates * 4 });
  skipped.push(...shortlist.skipped.filter((s) => /ceiling|base model as one already|bytes right now|flagged/.test(s.why)).slice(0, 12));
  const queue: ShortlistEntry[] = [];
  for (const entry of shortlist.picked) {
    if (installed.names.some((n) => ollamaFamilyKey(n) === entry.family)) { skipped.push({ repo: entry.row.repo, why: `same base model as one already installed (${entry.family})` }); continue; }
    if (measuredFamilies.has(entry.row.repo.toLowerCase())) { skipped.push({ repo: entry.row.repo, why: 'already measured on this device' }); continue; }
    if (recentlyHeld.has(entry.row.repo.toLowerCase()) && !req.retryReason) { skipped.push({ repo: entry.row.repo, why: 'licence still not verifiable (checked this week)' }); continue; }
    queue.push(entry);
  }

  // ── 3. One candidate at a time. ───────────────────────────────────────────────────────────────────────
  let trialed = 0;
  for (const entry of queue) {
    if (trialed >= maxCandidates) break;
    if (deps.signal?.aborted) { stopped = 'stopped on request'; break; }
    const row = entry.row;
    const t0 = new Date().toISOString();
    const rec = { ...base(), artifactId: row.id, repo: row.repo };
    const finishRun = (verdict: RunVerdict, reasons: string[], extra: Partial<TrialRunRecord> = {}, removed: CandidateOutcome['removed'] = 'not-downloaded'): CandidateOutcome => {
      const saved = recordTrialRun({ ...rec, ...extra, verdict, reasons, startedAt: t0, finishedAt: new Date().toISOString() });
      if (verdict === 'DUD' || verdict === 'REFUSED') {
        for (const key of new Set([dudKeyFor({ artifactId: row.id }), ...(saved.fileSha256 ? [dudKeyFor({ fileSha256: saved.fileSha256 })] : [])])) {
          rememberDud({ deviceId: device.deviceId, role: req.role, dudKey: key, verdict, reason: reasons.join('; ').slice(0, 400), runId: saved.runId, recordedAt: saved.finishedAt });
        }
      }
      const outcome: CandidateOutcome = { repo: row.repo, artifactId: row.id, model: saved.model, verdict, reasons, licence: saved.licence, quant: saved.quant, fileBytes: saved.fileBytes, measurements: saved.measurements, runId: saved.runId, removed };
      outcomes.push(outcome);
      return outcome;
    };

    // a. Remembered dud?
    const dud = findDud(device.deviceId, req.role, [dudKeyFor({ artifactId: row.id })]);
    if (dud) {
      const retry = admitDudRetry(dud, req.retryReason);
      if (!retry.allowed) { skipped.push({ repo: row.repo, why: retry.why }); continue; }
    }
    phase(`Checking ${shortName(row.repo)}`);

    // b. Impersonation.
    const squat = await fetchTyposquatVerdict(row.id, { fetchJson, signal: deps.signal });
    if (squat.verdict === 'suspected-impersonation') { finishRun('REFUSED', [`the catalog flags it as a suspected impersonation of a popular model (${squat.detail})`]); continue; }

    // c. Licence (the whole lineage).
    const lineage = await fetchLicenceLineage(row.id, { fetchJson, signal: deps.signal });
    const licence: ModelLicenceDecision = decideModelLicence({
      repo: row.repo,
      declared: lineage.ok ? (lineage.facts.declared ?? row.license) : row.license,
      lineage: lineage.ok ? lineage.facts.lineage : [],
      launderingSuspected: lineage.ok ? lineage.facts.launderingSuspected : false,
    }, req.role);
    Object.assign(rec, { licence: licence.licence, licenceVerdict: licence.verdict, licenceReason: licence.reason, licenceWarnings: licence.warnings, commercialOutputOk: licence.commercialOutputOk });
    if (licence.verdict === 'REFUSED') { finishRun('REFUSED', [`licence: ${licence.reason}`]); continue; }
    if (licence.verdict === 'HOLD') { finishRun('HELD', [`licence: ${licence.reason}`]); skipped.push({ repo: row.repo, why: `licence not verifiable (${licence.licence})` }); continue; }

    // d. The exact file: data-only format, inside this device's byte ceiling.
    const plan = await fetchDownloadPlan(row.id, { fetchJson, signal: deps.signal });
    if (!plan.ok) { skipped.push({ repo: row.repo, why: plan.reason }); continue; }
    const pick = pickWeightFile(plan.plan.files, { maxBytes: maxWeightBytes });
    if (!pick.ok) { finishRun('REFUSED', [pick.reason]); continue; }
    const file = pick.file;
    Object.assign(rec, { quant: pick.quant, fileSha256: file.sha256, fileBytes: file.sizeBytes, upstreamRepo: plan.plan.upstreamRepo, revision: plan.plan.revision });
    const shaDud = findDud(device.deviceId, req.role, [dudKeyFor({ fileSha256: file.sha256 })]);
    if (shaDud && !dud) {
      const retry = admitDudRetry(shaDud, req.retryReason);
      if (!retry.allowed) { skipped.push({ repo: row.repo, why: `the same weights ${retry.why}` }); continue; }
    }

    // e. Independent witness: the hash the upstream revision itself publishes.
    let witness: TrialRunRecord['upstreamWitness'] = 'n/a';
    if (plan.plan.upstreamProvider === 'huggingface' && plan.plan.upstreamRepo && plan.plan.revision) {
      const w = await upstreamWitnessSha256(plan.plan.upstreamRepo, plan.plan.revision, file.path, { fetchJson, signal: deps.signal });
      witness = w.sha256 === null ? 'unavailable' : w.sha256 === file.sha256 ? 'match' : 'mismatch';
      if (witness === 'mismatch') {
        finishRun('REFUSED', [`the mirror's sha256 for ${file.path} (${file.sha256.slice(0, 12)}…) differs from what ${plan.plan.upstreamRepo}@${plan.plan.revision.slice(0, 12)} publishes (${String(w.sha256).slice(0, 12)}…); not downloaded`], { upstreamWitness: witness });
        continue;
      }
    }
    rec.upstreamWitness = witness;

    // f. Disk: the trial budget, and the free-space floor after the download AND Ollama's copy.
    mkdirSync(trialsDir, { recursive: true });
    const used = dirBytes(trialsDir);
    if (used + file.sizeBytes > budget) { stopped = `the trial disk budget (${gb(budget)}) is reached: ${gb(used)} already in ${trialsDir}`; break; }
    const free = freeDisk();
    const floor = resolveDiskFloorBytes();
    if (free !== null && free - 2 * file.sizeBytes < floor) { stopped = `only ${gb(free)} free; pulling ${gb(file.sizeBytes)} (plus Ollama's copy) would go under the ${gb(floor)} disk floor`; break; }

    // g. Download through the governed egress path; trusted only on an exact sha256 + size match.
    trialed += 1;
    const folder = join(trialsDir, `${row.repo.replace('/', '--')}`.replace(/[^A-Za-z0-9._-]+/g, '-'));
    mkdirSync(folder, { recursive: true });
    const dest = join(folder, file.path.split('/').pop()!);
    phase(`Downloading ${shortName(row.repo)} (${gb(file.sizeBytes)})`);
    let lastTick = 0;
    const got = await (deps.download ?? downloadWeightGoverned)({
      url: file.downloadUrl, destPath: dest, expectedSha256: file.sha256, expectedBytes: file.sizeBytes,
      reason: `model trial: ${row.repo} ${file.path}`, signal: deps.signal,
      onProgress: (n, total) => { const pct = Math.floor((n / total) * 10); if (pct > lastTick) { lastTick = pct; phase(`Downloading ${shortName(row.repo)}: ${pct * 10}%`); } },
    });
    if (!got.ok) { finishRun('ERROR', [`download: ${got.reason}`]); continue; }
    rec.filePath = got.path;

    // h. Integrity sentinel: pin the upstream-witnessed hash as authoritative, then verify the file on disk.
    if (witness === 'match') integrity.pinUpstream(got.path, file.sha256);
    const fileCheck = await integrity.verifyFile(got.path);
    if (fileCheck.status !== 'VERIFIED' && fileCheck.status !== 'FIRST_SEEN_PINNED') {
      const staged = await stageLoser(got.path, `${row.repo} (failed integrity: ${fileCheck.status})`);
      finishRun('REFUSED', [`integrity: ${fileCheck.status} ${fileCheck.detections.slice(0, 2).join(', ')}`], {}, staged);
      continue;
    }

    // i. Into Ollama under its own name.
    const model = trialModelName(row.repo, pick.quant);
    rec.model = model;
    phase(`Loading ${model} into Ollama`);
    const imported = await (deps.importModel ?? importGgufToOllama)({ ggufPath: got.path, sha256: file.sha256, model, signal: deps.signal }, { endpoint });
    if (!imported.ok) {
      const staged = await stageLoser(got.path, `${row.repo} (Ollama could not create it)`);
      finishRun('DUD', [`Ollama could not create the model: ${imported.error ?? 'unknown'}`], {}, staged);
      continue;
    }
    rec.ollamaDigest = imported.digest;
    const pinned = await integrity.verifyOllama(model).catch(() => null);
    if (pinned && pinned.status !== 'FIRST_SEEN_PINNED' && pinned.status !== 'VERIFIED') {
      await (deps.removeModel ?? removeTrialModel)(model, { endpoint });
      const staged = await stageLoser(got.path, `${row.repo} (Ollama digest ${pinned.status})`);
      finishRun('REFUSED', [`integrity: the Ollama copy read ${pinned.status}`], {}, staged);
      continue;
    }

    // j. The device trial.
    phase(`Testing ${model}`);
    const m = await (deps.bench ?? ((mm, role) => benchModel(mm, role, { endpoint, onPhase: (p) => phase(`Testing ${shortName(row.repo)}: ${p}`), signal: deps.signal })))(model, req.role);
    if (!imported.templateDetected) m.errors.push('Ollama did not recognise the GGUF chat template (bare prompt template)');
    const v = decideTrialVerdict(m, incumbent?.measurements ?? null);
    if (licence.warnings.length) v.reasons.push(...licence.warnings.map((w) => `licence: ${w}`));

    // k. Winners stay (proposed); losers leave through the To Delete folder.
    if (v.verdict === 'ADOPTABLE') {
      finishRun('ADOPTABLE', v.reasons, { measurements: m }, 'kept');
    } else if (v.verdict === 'INCONCLUSIVE') {
      // Not the model's fault: not remembered as a dud (an ERROR run is retried by the next campaign). Its copies
      // still leave, so a busy Mac does not keep 1-2 GB it may never use.
      await (deps.removeModel ?? removeTrialModel)(model, { endpoint });
      integrity.retirePin(model);
      const staged = await stageLoser(got.path, `${row.repo} (inconclusive: the Mac was under memory pressure)`);
      finishRun('ERROR', [`inconclusive: ${v.reasons[0]}`], { measurements: m }, staged);
    } else {
      await (deps.removeModel ?? removeTrialModel)(model, { endpoint });
      integrity.retirePin(model);
      const staged = await stageLoser(got.path, `${row.repo} (${v.verdict === 'DUD' ? 'dud' : 'not better'} on this Mac)`);
      finishRun(v.verdict, v.reasons, { measurements: m }, staged);
    }
  }

  async function stageLoser(path: string, label: string): Promise<CandidateOutcome['removed']> {
    try {
      const size = statSync(path).size;
      const r = await (deps.stage ?? defaultStage)(path, label);
      if (r.ok) { stagedCount += 1; stagedBytes += size; return 'staged'; }
      skipped.push({ repo: label, why: `could not be moved to the To Delete folder: ${r.spoken}` });
      return 'stage-failed';
    } catch (error) {
      skipped.push({ repo: label, why: `could not be moved to the To Delete folder: ${error instanceof Error ? error.message : String(error)}` });
      return 'stage-failed';
    }
  }

  const adoptable = outcomes.filter((o) => o.verdict === 'ADOPTABLE')
    .sort((a, b) => (b.measurements?.qualityScore ?? 0) - (a.measurements?.qualityScore ?? 0) || (b.measurements?.tokensPerSec ?? 0) - (a.measurements?.tokensPerSec ?? 0))[0] ?? null;
  const summary: CampaignSummary = {
    campaignId, device: { deviceId: device.deviceId, label: device.label, classKey: device.classKey }, role: req.role, incumbent, outcomes, skipped, adoptable,
    staged: { count: stagedCount, bytes: stagedBytes }, stopped, catalogFailures, catalogRows: new Set(rows.map((r) => r.id)).size, spoken: '', startedAt, finishedAt: new Date().toISOString(),
  };
  summary.spoken = speakCampaign(summary);
  return summary;
}

// ── what Solomon says ──────────────────────────────────────────────────────────────────────────────────

export function metricLine(m: TrialMeasurements | null): string {
  if (!m) return 'not measured';
  const parts = [
    m.qualityScore !== null ? `${Math.round(m.qualityScore * 100)}% of the tasks` : null,
    m.tokensPerSec !== null ? `${m.tokensPerSec} tok/s` : null,
    m.ttftMs !== null ? `first token ${(m.ttftMs / 1000).toFixed(1)} s` : null,
    m.loadMs !== null ? `load ${(m.loadMs / 1000).toFixed(1)} s` : null,
    m.ramPeakBytes !== null ? `${(m.ramPeakBytes / 1e9).toFixed(1)} GB RAM` : null,
    m.jsonValidRate !== null ? `planner JSON ${Math.round(m.jsonValidRate * 100)}%` : null,
    m.thinkFalseHonored ? null : 'ignores think:false',
    m.swapThrash ? 'swapped' : null,
  ].filter(Boolean);
  return parts.join(', ');
}

export function speakCampaign(s: CampaignSummary): string {
  const ran = s.outcomes.filter((o) => o.measurements);
  const lines: string[] = [];
  const what = s.role === 'coder' ? 'coding models' : `${s.role} models`;
  if (ran.length) lines.push(`I tested ${ran.length} small ${what} from Hugging Bay on this Mac (${s.device.label}), one at a time${s.incumbent ? `, against ${s.incumbent.model} (${metricLine(s.incumbent.measurements)})` : ''}.`);
  else lines.push(`Nothing new was tested on this Mac (${s.device.label})${s.incumbent ? `; ${s.incumbent.model} stays the ${s.role} (${metricLine(s.incumbent.measurements)})` : ''}.`);
  const firstLine = (r: string | undefined) => String(r ?? '').split('\n')[0]!.slice(0, 160);
  for (const o of s.outcomes) {
    const name = shortName(o.repo);
    if (o.measurements) {
      const metrics = o.measurements.answered ? `${metricLine(o.measurements)}` : '';
      lines.push(`${name}: ${o.verdict === 'ADOPTABLE' ? 'better' : o.verdict === 'WORKS' ? 'works, not better' : 'dud'}${metrics ? ` — ${metrics}` : ''}${o.verdict === 'DUD' ? ` (${firstLine(o.reasons[0])})` : ''}.`);
    }
  }
  const tooBig = s.outcomes.filter((o) => !o.measurements && /over this device/.test(o.reasons[0] ?? ''));
  const held = s.outcomes.filter((o) => !o.measurements && o.verdict === 'HELD');
  const otherNot = s.outcomes.filter((o) => !o.measurements && !tooBig.includes(o) && !held.includes(o));
  if (tooBig.length) lines.push(`${tooBig.length} ${tooBig.length === 1 ? 'was' : 'were'} too big for this Mac (${tooBig.map((o) => shortName(o.repo)).slice(0, 3).join(', ')}), so nothing was downloaded for ${tooBig.length === 1 ? 'it' : 'them'}.`);
  if (held.length) lines.push(`I held ${held.length} because I can't check ${held.length === 1 ? 'its licence' : 'their licences'} (${held.map((o) => shortName(o.repo)).slice(0, 4).join(', ')}); nothing was downloaded for ${held.length === 1 ? 'it' : 'them'}.`);
  for (const o of otherNot.slice(0, 4)) lines.push(`${shortName(o.repo)}: ${o.verdict === 'REFUSED' ? 'refused' : o.verdict === 'HELD' ? 'held' : 'not tested'} — ${firstLine(o.reasons[0]) || 'no reason recorded'}.`);
  if (s.adoptable) lines.push(`${shortName(s.adoptable.repo)} beat ${s.incumbent?.model ?? 'nothing measured'}; it stays installed as ${s.adoptable.model}. Say "use ${shortName(s.adoptable.repo)} as my ${s.role}" and I'll make it the ${s.role} on this Mac.`);
  else if (ran.length) lines.push(`Nothing beat ${s.incumbent?.model ?? 'the current model'}, so nothing changes.`);
  if (s.staged.count) lines.push(`I moved ${s.staged.count} loser${s.staged.count === 1 ? '' : 's'} (${(s.staged.bytes / 1e9).toFixed(1)} GB) to the To Delete folder on your Desktop. Say "delete them" to finish, or "put them back".`);
  if (s.stopped) lines.push(`I stopped early: ${s.stopped}.`);
  if (!ran.length && !s.outcomes.length) {
    if (!s.catalogRows) lines.push(`Hugging Bay did not answer the search${s.catalogFailures.length ? ` (${firstLine(s.catalogFailures[0]).replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim()})` : ''}, so nothing was tried. Ask again later.`);
    else {
      const tally = new Map<string, number>();
      for (const k of s.skipped) {
        const why = /already measured|already on this device|already installed|dud here|new reason/.test(k.why) ? 'already measured or remembered here'
          : /ceiling|over this device|too big/.test(k.why) ? 'too big for this Mac' : /not a coding model/.test(k.why) ? 'not coding models'
            : /draft model/.test(k.why) ? 'draft models' : /licence/.test(k.why) ? 'licence not verifiable' : 'other reasons';
        tally.set(why, (tally.get(why) ?? 0) + 1);
      }
      lines.push(`I read ${s.catalogRows} catalog entries and none was new and fit this Mac${tally.size ? ` (${[...tally].map(([w, n]) => `${n} ${w}`).join(', ')})` : ''}.${s.catalogFailures.length ? ` Part of the search failed: ${firstLine(s.catalogFailures[0]).replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim()}.` : ''}`);
    }
  }
  return lines.join(' ');
}
