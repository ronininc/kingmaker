// NATIVE EXTRACTION — appforge Stage 3 (the forge pipeline orchestrator), reimplemented in Solomon's TS
// spine. Ports apps/appforge/backend/app/forge/orchestrator.py (run_build). Coordinates the stages in the
// same order — plan → provision BaaS → codegen → package → deploy — and keeps the Python's cardinal rule:
// "every stage appends a human-readable step; nothing claims a result it didn't produce."
//
// Native vs external, per SOLOMON_APPS doctrine: plan (Stage 1) and the built-in codegen (Stage 2) are
// native and always run. The genuinely-external stages — BaaS provisioning (Supabase/PocketBase), agent
// codegen (OpenHands/Aider), and deploy (Coolify) — are INJECTABLE governed seams. When a seam is not
// supplied it is reported NOT-configured honestly (never faked), and codegen falls back to the built-in
// generator, so the hermetic plan→generate→package path always yields a working artifact with no network.
import { planAppSpec, type AppSpec, type StructuredGenerator } from './app-spec-planner.js';
import { renderAppFiles, type GeneratedFile } from './app-scaffold-generator.js';
import { packageZip } from '../zip-store.js';
import { createHash } from 'node:crypto';
import type { RunLedger, RunRow, RunProvenance } from './run-ledger.js';

export type Progress = (stage: string, pct: number, message: string) => void;

/** External BaaS provisioner (Supabase/PocketBase). Returns whether a backend was actually provisioned,
 *  plus any backend artifacts (e.g. Supabase migration SQL) to bundle into the build output. */
export interface BaasProvisionResult { status: 'provisioned' | 'skipped'; files?: GeneratedFile[] }
export interface BaasAdapter { name: string; provision(spec: AppSpec, steps: string[]): Promise<BaasProvisionResult> }
/** External codegen agent (OpenHands/Aider). Returns files, or null to fall back to the built-in generator. */
export interface CodegenAgent { name: string; generate(spec: AppSpec, prompt: string, steps: string[]): Promise<GeneratedFile[] | null> }
/** External deploy target (Coolify). Returns a public URL, or null if it did not deploy. */
export interface DeployAdapter { name: string; deploy(files: GeneratedFile[], appName: string, steps: string[]): Promise<string | null> }

export interface BuildOptions {
  prompt: string;
  /** Injectable Stage-1 governed generator (defaults to Solomon's local-first structured lane). */
  plan?: StructuredGenerator;
  baas?: BaasAdapter | null;
  codegenAgent?: CodegenAgent | null;
  deploy?: DeployAdapter | null;
  progress?: Progress;
  timeoutMs?: number;
}

export interface BuildResult {
  appName: string;
  spec: AppSpec;
  planSource: 'model' | 'heuristic';
  /** The inference lane Stage 1 actually used (SELF_HOSTED_LOCAL / LOCAL_PROVIDER_UNAVAILABLE). */
  planProviderLane: string;
  /** The generated app's REAL backend. "" = local storage (the built-in app), reported truthfully. */
  baas: string;
  /** What actually produced the files: 'builtin' or the agent's name. */
  codegenEngine: string;
  steps: string[];
  files: GeneratedFile[];
  /** The packaged archive bytes (STORE-method zip). */
  zip: Uint8Array;
  publicUrl: string | null;
}

/**
 * Run the full native forge pipeline for a prompt. Hermetic by default (no BaaS/agent/deploy seams →
 * local-storage app, built-in codegen, no network); each external seam, when supplied, is coordinated and
 * reported truthfully.
 */
export async function runBuild(options: BuildOptions): Promise<BuildResult> {
  const emit: Progress = (stage, pct, message) => options.progress?.(stage, pct, message);
  const steps: string[] = [];

  // 1. Plan (native, governed local-first).
  emit('planning', 10, 'Planning the app spec…');
  const planned = await planAppSpec({ prompt: options.prompt, generate: options.plan, timeoutMs: options.timeoutMs });
  const spec = planned.spec;
  const appName = spec.name || 'Generated App';
  steps.push(`Planned app-spec (${planned.source} · ${planned.providerLane}): ${spec.entities?.length ?? 0} entity/entities.`);

  // 2. Provision BaaS first, so the app could wire to a real backend on first build. The built-in app uses
  //    local storage regardless, so `baas` is reported as "" (truthful) and any provisioning is a step.
  emit('provisioning', 30, 'Provisioning the backend…');
  let baasFiles: GeneratedFile[] = [];
  if (options.baas) {
    const outcome = await options.baas.provision(spec, steps);
    baasFiles = outcome.files ?? [];
    steps.push(outcome.status === 'provisioned'
      ? `${options.baas.name} provisioned; the built-in app still uses local storage until it is wired to it.`
      : `${options.baas.name} not provisioned — generated app uses local storage.`);
  } else {
    steps.push('No BaaS configured — generated app uses local storage; connect Supabase/PocketBase to persist centrally.');
  }
  const baas = ''; // the built-in app's real backend is local storage — reported truthfully

  // 3. Codegen: agent if supplied and it produces files, else the deterministic built-in generator.
  emit('generating', 60, 'Generating the application…');
  let files: GeneratedFile[] | null = null;
  let engine = 'builtin';
  if (options.codegenAgent) {
    try {
      const agentFiles = await options.codegenAgent.generate(spec, options.prompt, steps);
      if (agentFiles && agentFiles.length > 0) { files = agentFiles; engine = options.codegenAgent.name; }
      else steps.push(`${options.codegenAgent.name} produced no files — using built-in generator.`);
    } catch (error) {
      steps.push(`${options.codegenAgent.name} unavailable (${error instanceof Error ? error.message : 'error'}) — using built-in generator.`);
    }
  }
  if (!files) { files = renderAppFiles(spec); engine = 'builtin'; }
  steps.push(`Generated ${files.length} file(s) via ${engine}.`);

  // Bundle any backend artifacts the BaaS produced (e.g. Supabase migration SQL) into the output.
  if (baasFiles.length) {
    files = [...files, ...baasFiles];
    steps.push(`Bundled ${baasFiles.length} backend artifact(s) from ${options.baas!.name}.`);
  }

  // 4. Package.
  emit('packaging', 82, 'Packaging the app…');
  const zip = packageZip(files);
  steps.push(`Packaged ${files.length} file(s) into a ${zip.length}-byte archive.`);

  // 5. Deploy (optional).
  emit('deploying', 92, 'Finalizing…');
  let publicUrl: string | null = null;
  if (options.deploy) {
    publicUrl = await options.deploy.deploy(files, appName, steps);
    if (!publicUrl) steps.push(`${options.deploy.name} did not return a public URL.`);
  } else {
    steps.push('Deploy not configured — download the app, or connect Coolify for a public URL.');
  }

  emit('done', 100, `Built “${appName}” — ${files.length} files ready.`);
  return {
    appName,
    spec,
    planSource: planned.source,
    planProviderLane: planned.providerLane,
    baas,
    codegenEngine: engine,
    steps,
    files,
    zip,
    publicUrl,
  };
}

// ── Ledgered build: the paid-run accounting around runBuild ────────────────────────────────────────────────
/** Where a committed build's ZIP is kept; evicted by the ledger's retention sweep. */
export interface BuildArtifactStore {
  put(runId: string, zip: Uint8Array): string;
  delete(ref: string): void;
}

export interface LedgeredBuildOptions extends BuildOptions {
  ledger: RunLedger;
  subscriberId: string;
  /** Transport-retry key: a retry with the same key returns the original run, never a second debit. */
  idempotencyKey?: string | null;
  artifacts?: BuildArtifactStore;
  /** Called once the run is reserved (credit debited), before the build starts — lets a caller that sees
   *  the build throw still report which run was refunded. */
  onReserved?: (run: RunRow) => void;
}

export interface LedgeredBuildOutcome {
  run: RunRow;
  /** True when an Idempotency-Key matched an earlier run: nothing was re-built or re-charged. */
  reused: boolean;
  result: BuildResult | null;
  provenance: RunProvenance | null;
}

/**
 * Run a PAID build under the credit ledger: reserve (atomic one-credit debit + pending-cap check; a rejection
 * throws PendingRunLimitError / InsufficientCreditError having charged nothing) → running → runBuild → commit
 * with a provenance record (plan source + lane, codegen engine, BaaS, artifact sha256) → retention sweep.
 * ANY failure after the debit — a thrown stage, a failed commit — marks the run 'error' and refunds the credit
 * exactly once, then rethrows. The build never "succeeds" without its provenance being durably recorded.
 */
export async function runLedgeredBuild(options: LedgeredBuildOptions): Promise<LedgeredBuildOutcome> {
  const { ledger, subscriberId } = options;
  const reserved = ledger.reserve({ subscriberId, prompt: options.prompt, idempotencyKey: options.idempotencyKey });
  if (reserved.reused) {
    return { run: reserved.run, reused: true, result: null, provenance: ledger.provenance(reserved.run.id) };
  }
  const runId = reserved.run.id;
  options.onReserved?.(reserved.run);
  let artifactRef: string | null = null;
  try {
    ledger.markRunning(runId);
    const result = await runBuild({
      ...options,
      progress: (stage, pct, message) => { ledger.progress(runId, stage, message); options.progress?.(stage, pct, message); },
    });
    artifactRef = options.artifacts ? options.artifacts.put(runId, result.zip) : null;
    const run = ledger.commit(runId, {
      appName: result.appName,
      artifactRef,
      provenance: {
        planSource: result.planSource,
        planProviderLane: result.planProviderLane,
        codegenEngine: result.codegenEngine,
        baas: result.baas,
        fileCount: result.files.length,
        artifactSha256: createHash('sha256').update(result.zip).digest('hex'),
        artifactBytes: result.zip.length,
        publicUrl: result.publicUrl,
        steps: result.steps,
      },
    });
    return { run, reused: false, result, provenance: ledger.provenance(runId) };
  } catch (error) {
    if (artifactRef && options.artifacts) { try { options.artifacts.delete(artifactRef); } catch { /* best-effort */ } }
    ledger.fail(runId, error instanceof Error ? error.message : String(error));
    throw error;
  }
}
