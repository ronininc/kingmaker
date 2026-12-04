// AI 3D GENERATION — Solomon's model-agnostic image/text-to-3D capability (the "Tripo 2.0" bar).
//
// Design intent (operator directive): AGNOSTIC + UPGRADABLE. Every generator — local or cloud — is a
// data row in THREE_D_REGISTRY behind one selector, so when something better ships (Tripo 3, a new open
// model) it slots in as a new entry, never a rewrite. Doctrine is local-loop first, cloud overflow,
// Solomon always authority ([[tss-local-loop-cloud-overflow-authority]]): the selector prefers a ready
// local model and falls back to a keyed cloud provider only when asked or when local can't serve.
//
// Cloud calls go through the SAME DNS-pinned, SSRF-guarded, egress-scanned keyed lane every connector
// uses (fetchPublicJson POST); the API key is injected by the caller from the vault, never read here,
// so this module stays pure and testable. Honest-empty, never fabricates a mesh URL.

import { createHash } from 'node:crypto';
import { parseGlbBuffer } from './glb-mesh-stats.js';
import { boxMesh, cylinderMesh, sphereMesh, writeGlb, meshoptLite, type MeshoptLiteReport } from './glb-writer.js';
import type { MeshAsset } from './render-asset-qa.js';

export type ThreeDInput = 'text' | 'image';
export type ThreeDKind = 'local' | 'cloud';

export interface ThreeDProvider {
  id: string;
  label: string;
  kind: ThreeDKind;
  /** Native inputs. A text-only request can still reach an image-only model by chaining the text->image
   *  (FLUX) lane first; selectThreeDProvider notes when that chain is required. */
  inputs: ThreeDInput[];
  license: string;
  /** Relative quality, 1 (blocky) .. 5 (Tripo-2.0-grade). Selector prefers higher when otherwise equal. */
  qualityTier: number;
  // --- local providers ---
  worker?: string;          // sidecar script that runs it
  acquireModel?: string;    // acquire_3d_model.py --model <name>
  minRamGb?: number;        // RAM for a comfortable run (below this it runs but thrashes)
  gated?: boolean;          // needs a license acceptance + HF token to acquire
  // --- cloud providers ---
  adapter?: string;         // key into CLOUD_ADAPTERS; absent/unknown => not yet wired
  credentialKey?: string;   // vault entry the caller must seal to enable it
  notes?: string;
}

// Adding a better model later = append a row here. Nothing else changes.
export const THREE_D_REGISTRY: readonly ThreeDProvider[] = [
  {
    id: 'triposr', label: 'TripoSR (local, MIT)', kind: 'local', inputs: ['image'],
    license: 'MIT', qualityTier: 3, worker: 'triposr_worker.py', acquireModel: 'triposr',
    minRamGb: 16, gated: false,
    notes: 'Sovereign default. MIT code+weights => clean for commercial output. Text->3D via FLUX chain.',
  },
  {
    id: 'stable-fast-3d', label: 'Stable-Fast-3D (local)', kind: 'local', inputs: ['image'],
    license: 'Stability Community License (free < $1M annual revenue)', qualityTier: 4,
    worker: 'sf3d_worker.py', acquireModel: 'stable-fast-3d', minRamGb: 16, gated: true,
    notes: 'Better UV/PBR textures than TripoSR; gated (HF token + license). Compiles custom ops — may need CUDA / the upgrade.',
  },
  {
    id: 'tripo-cloud', label: 'Tripo 2.0 (cloud API)', kind: 'cloud', inputs: ['text', 'image'],
    license: 'Tripo commercial terms (per ToS)', qualityTier: 5,
    adapter: 'tripo', credentialKey: 'tripo_api_key',
    notes: 'The quality bar. Keyed + metered; each call is money egress and needs operator confirm.',
  },
  {
    id: 'hunyuan3d-2', label: 'Hunyuan3D-2 (cloud)', kind: 'cloud', inputs: ['image', 'text'],
    license: 'Tencent Hunyuan terms (per ToS)', qualityTier: 5,
    adapter: 'hunyuan', credentialKey: 'hunyuan_api_key',
    notes: 'Tripo-2.0-grade. Adapter not yet wired — registry slot reserved (agnostic/upgradable).',
  },
  {
    id: 'trellis', label: 'TRELLIS (cloud/local, MIT)', kind: 'cloud', inputs: ['image', 'text'],
    license: 'MIT', qualityTier: 5, adapter: 'trellis', credentialKey: 'replicate_api_key',
    notes: 'MIT, very high quality but 8-16GB VRAM. Adapter not yet wired — reserved slot.',
  },
  {
    id: 'meshy-cloud', label: 'Meshy (cloud)', kind: 'cloud', inputs: ['text', 'image'],
    license: 'Meshy commercial terms (per ToS)', qualityTier: 5,
    adapter: 'meshy', credentialKey: 'meshy_api_key',
    notes: 'Tripo-2.0-grade text/image->3D. Surfaced via the GameFactory-3A (Apache-2.0) model survey. Adapter not yet wired — reserved slot (agnostic/upgradable). Keyed + metered => money egress, operator confirm.',
  },
] as const;

// --------------------------------------------------------------------------------------------------
// Selector — local-first, cloud-overflow, honest when nothing is available.
// --------------------------------------------------------------------------------------------------

export interface SelectOptions {
  input: ThreeDInput;
  /** Local model ids whose weights are actually acquired on this device. */
  availableLocalModels?: string[];
  /** Vault credential keys currently sealed. */
  availableKeys?: string[];
  /** Prefer a ready local model even if a higher-tier cloud one exists (default true = sovereign-first). */
  preferLocal?: boolean;
  deviceRamGb?: number;
}

export interface Selection {
  provider: ThreeDProvider | null;
  /** True when a text request is routed to an image-only model via the FLUX text->image chain. */
  needsTextToImageChain: boolean;
  /** True when chosen local model wants more RAM than the device has (runs, but slow). */
  underpowered: boolean;
  rationale: string;
  /** When provider is null: what the operator must supply to unlock a path. */
  unlocks?: string[];
}

function cloudAdapterReady(p: ThreeDProvider): boolean {
  return p.kind === 'cloud' && !!p.adapter && p.adapter in CLOUD_ADAPTERS;
}

function servesInput(p: ThreeDProvider, input: ThreeDInput): boolean {
  // image-only models can serve a text request via the text->image chain
  return p.inputs.includes(input) || (input === 'text' && p.inputs.includes('image'));
}

export function selectThreeDProvider(opts: SelectOptions): Selection {
  const preferLocal = opts.preferLocal ?? true;
  const localReady = new Set(opts.availableLocalModels ?? []);
  const keys = new Set(opts.availableKeys ?? []);
  const ram = opts.deviceRamGb ?? 0;
  const byTier = (a: ThreeDProvider, b: ThreeDProvider) => b.qualityTier - a.qualityTier;

  const candidates = THREE_D_REGISTRY.filter((p) => servesInput(p, opts.input));
  const readyLocal = candidates.filter((p) => p.kind === 'local' && localReady.has(p.id)).sort(byTier);
  const readyCloud = candidates
    .filter((p) => cloudAdapterReady(p) && !!p.credentialKey && keys.has(p.credentialKey))
    .sort(byTier);

  const pick = (p: ThreeDProvider): Selection => ({
    provider: p,
    needsTextToImageChain: opts.input === 'text' && !p.inputs.includes('text'),
    underpowered: p.kind === 'local' && !!p.minRamGb && ram > 0 && ram < p.minRamGb,
    rationale: `${p.label} (${p.kind}, tier ${p.qualityTier})`,
  });

  if (preferLocal && readyLocal.length) return pick(readyLocal[0]);
  if (readyCloud.length) return pick(readyCloud[0]);
  if (readyLocal.length) return pick(readyLocal[0]);

  // nothing ready: report the concrete unlocks
  const unlocks: string[] = [];
  for (const p of candidates.filter((x) => x.kind === 'local')) {
    if (!localReady.has(p.id)) unlocks.push(`acquire local model "${p.id}" (acquire_3d_model.py --model ${p.acquireModel})`);
  }
  for (const p of candidates.filter((x) => cloudAdapterReady(x) && x.credentialKey)) {
    if (!keys.has(p.credentialKey!)) unlocks.push(`seal "${p.credentialKey}" to enable ${p.label}`);
  }
  return {
    provider: null, needsTextToImageChain: false, underpowered: false,
    rationale: 'No 3D generator is ready on this device yet.', unlocks,
  };
}

// --------------------------------------------------------------------------------------------------
// Cloud adapters — one per provider. Add a model = add an adapter here + a registry row.
// --------------------------------------------------------------------------------------------------

export interface FetchLike {
  (url: string, init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string }):
    Promise<{ ok: boolean; body: string; status?: number }>;
}

export interface CloudContext {
  apiKey: string;
  fetchJson: FetchLike;
  signal?: AbortSignal;
}

export interface CreateResult { ok: boolean; taskId?: string; failure?: string; }
export interface PollResult {
  ok: boolean;
  status: 'queued' | 'running' | 'success' | 'failed' | 'unknown';
  progress: number;
  modelUrl?: string;
  failure?: string;
}

export interface CloudAdapter {
  id: string;
  createTask(req: { input: ThreeDInput; prompt?: string; imageUrl?: string }, ctx: CloudContext): Promise<CreateResult>;
  pollTask(taskId: string, ctx: CloudContext): Promise<PollResult>;
}

const TRIPO_BASE = 'https://api.tripo3d.ai/v2/openapi';

/** Tripo 2.0 REST client (documented v2 contract). Create a task, then poll it to a model URL. */
export const tripoAdapter: CloudAdapter = {
  id: 'tripo',
  async createTask(req, ctx) {
    const auth = { Authorization: `Bearer ${ctx.apiKey}`, 'Content-Type': 'application/json' };
    const body = req.input === 'image' && req.imageUrl
      ? { type: 'image_to_model', file: { type: 'url', url: req.imageUrl } }
      : { type: 'text_to_model', prompt: req.prompt ?? '' };
    if (body.type === 'text_to_model' && !body.prompt) return { ok: false, failure: 'empty prompt' };
    let out: { ok: boolean; body: string };
    try {
      out = await ctx.fetchJson(`${TRIPO_BASE}/task`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
    } catch (error) {
      return { ok: false, failure: error instanceof Error ? error.message : 'request failed' };
    }
    if (!out.ok) return { ok: false, failure: 'task creation blocked or refused' };
    try {
      const data = JSON.parse(out.body) as { code?: number; data?: { task_id?: string }; message?: string };
      if (data.code !== 0 || !data.data?.task_id) return { ok: false, failure: data.message ?? `Tripo error code ${data.code}` };
      return { ok: true, taskId: data.data.task_id };
    } catch {
      return { ok: false, failure: 'unparseable create response' };
    }
  },
  async pollTask(taskId, ctx) {
    const auth = { Authorization: `Bearer ${ctx.apiKey}` };
    let out: { ok: boolean; body: string };
    try {
      out = await ctx.fetchJson(`${TRIPO_BASE}/task/${encodeURIComponent(taskId)}`, { method: 'GET', headers: auth });
    } catch (error) {
      return { ok: false, status: 'unknown', progress: 0, failure: error instanceof Error ? error.message : 'poll failed' };
    }
    if (!out.ok) return { ok: false, status: 'unknown', progress: 0, failure: 'poll blocked or refused' };
    try {
      const data = JSON.parse(out.body) as {
        code?: number;
        data?: { status?: string; progress?: number; output?: { model?: string; pbr_model?: string } };
      };
      const raw = data.data?.status ?? 'unknown';
      const status = (['queued', 'running', 'success', 'failed'].includes(raw) ? raw : 'unknown') as PollResult['status'];
      const modelUrl = data.data?.output?.pbr_model || data.data?.output?.model;
      return {
        ok: status === 'success' && !!modelUrl,
        status, progress: Number(data.data?.progress ?? 0),
        modelUrl: status === 'success' ? modelUrl : undefined,
        failure: status === 'failed' ? 'Tripo reported the task failed' : undefined,
      };
    } catch {
      return { ok: false, status: 'unknown', progress: 0, failure: 'unparseable poll response' };
    }
  },
};

export const CLOUD_ADAPTERS: Record<string, CloudAdapter> = {
  tripo: tripoAdapter,
  // hunyuan / trellis: reserved registry slots; add adapters here to enable them (agnostic/upgradable).
};

export interface GenerateResult {
  ok: boolean;
  provider: string;
  modelUrl?: string;
  taskId?: string;
  polls: number;
  failure?: string;
}

/**
 * Orchestrate a cloud generation: create the task, then poll to a model URL. `sleep` and `maxPolls`
 * are injected so this is deterministic and testable offline. Never fabricates a URL: ok is true only
 * when the provider actually returned one.
 */
export async function generateViaCloud(
  provider: ThreeDProvider,
  req: { input: ThreeDInput; prompt?: string; imageUrl?: string },
  ctx: CloudContext,
  opts: { maxPolls?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<GenerateResult> {
  const adapter = provider.adapter ? CLOUD_ADAPTERS[provider.adapter] : undefined;
  if (!adapter) return { ok: false, provider: provider.id, polls: 0, failure: `no cloud adapter for ${provider.id}` };
  if (!ctx.apiKey) return { ok: false, provider: provider.id, polls: 0, failure: `seal ${provider.credentialKey} first` };

  const created = await adapter.createTask(req, ctx);
  if (!created.ok || !created.taskId) return { ok: false, provider: provider.id, polls: 0, failure: created.failure ?? 'no task id' };

  const maxPolls = opts.maxPolls ?? 60;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 1; i <= maxPolls; i += 1) {
    const poll = await adapter.pollTask(created.taskId, ctx);
    if (poll.status === 'success' && poll.modelUrl) return { ok: true, provider: provider.id, taskId: created.taskId, modelUrl: poll.modelUrl, polls: i };
    if (poll.status === 'failed') return { ok: false, provider: provider.id, taskId: created.taskId, polls: i, failure: poll.failure ?? 'task failed' };
    if (poll.failure && poll.status === 'unknown') return { ok: false, provider: provider.id, taskId: created.taskId, polls: i, failure: poll.failure };
    await sleep(2000);
  }
  return { ok: false, provider: provider.id, taskId: created.taskId, polls: maxPolls, failure: 'timed out before success' };
}

export function summarizeSelection(sel: Selection): string {
  if (!sel.provider) {
    const unlocks = sel.unlocks?.length ? ` Unlocks: ${sel.unlocks.join('; ')}.` : '';
    return `${sel.rationale}${unlocks}`;
  }
  const chain = sel.needsTextToImageChain ? ' (text→image chain first)' : '';
  const power = sel.underpowered ? ' — underpowered on this device, will run slowly' : '';
  return `Selected ${sel.rationale}${chain}${power}.`;
}

// --------------------------------------------------------------------------------------------------
// LOCAL adapter — the TRELLIS / TripoSR seam, with an honestly-labelled procedural fallback.
// --------------------------------------------------------------------------------------------------
//
// The local registry rows (triposr, stable-fast-3d) name sidecar workers, but nothing in the TS spine
// could accept a local engine's mesh, verify it, and hand it on. This is that seam: an INJECTED engine
// (a TRELLIS or TripoSR runner the host provides once its weights are pinned — see
// media-weights-manifest.ts) returns GLB bytes; the adapter NEVER trusts them — they must parse as a
// glTF 2.0 binary with real triangles and bounds (glb-mesh-stats.parseGlbBuffer) and are sha256'd here.
//
// With no engine injected (the default 8GB box: no weights) the adapter can fall back to a PROCEDURAL
// primitive written by glb-writer.ts. That result is labelled renderEngine 'procedural-primitive',
// generative:false, with the primitive chosen by a plain keyword match — it is a placeholder mesh, NOT
// a generated shape of the prompt, and says so.

export interface LocalThreeDEngine {
  /** Registry-style id of the engine behind the seam, e.g. 'trellis' or 'triposr'. */
  id: string;
  label?: string;
  generate(req: { input: ThreeDInput; prompt?: string; imagePath?: string; seed: number }): Promise<{ glb: Buffer }>;
}

export interface LocalGenerateResult {
  ok: boolean;
  provider: string;
  /** Honest engine label: the injected engine id, or 'procedural-primitive' for the fallback. */
  renderEngine: string;
  /** TRUE only when an injected local model produced the mesh. */
  generative: boolean;
  glb?: Buffer;
  sha256?: string;
  stats?: MeshAsset;
  meshopt?: MeshoptLiteReport;
  note: string;
  failure?: string;
}

function localSeed(req: { prompt?: string; imagePath?: string }): number {
  return createHash('sha256').update(`${req.prompt ?? ''}|${req.imagePath ?? ''}`).digest().readUInt32BE(0);
}

/** Keyword → primitive. Deliberately dumb and disclosed as such. */
export function proceduralPrimitiveFor(prompt: string): 'sphere' | 'cylinder' | 'box' {
  const p = prompt.toLowerCase();
  if (/\b(ball|sphere|orb|planet|globe|bubble)\b/.test(p)) return 'sphere';
  if (/\b(can|cylinder|pillar|column|tube|pipe|bottle|cup|tower)\b/.test(p)) return 'cylinder';
  return 'box';
}

export async function generateViaLocal(
  req: { input: ThreeDInput; prompt?: string; imagePath?: string },
  opts: { engine?: LocalThreeDEngine; proceduralFallback?: boolean } = {},
): Promise<LocalGenerateResult> {
  const seed = localSeed(req);
  if (opts.engine) {
    const engine = opts.engine;
    const reject = (failure: string): LocalGenerateResult => ({ ok: false, provider: engine.id, renderEngine: engine.id, generative: false, note: 'engine output rejected — nothing is passed on', failure });
    let glb: unknown;
    try {
      glb = (await engine.generate({ ...req, seed }))?.glb;
    } catch (error) {
      return reject(`local engine threw: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!Buffer.isBuffer(glb)) return reject('engine returned no GLB bytes');
    const parsed = parseGlbBuffer(glb);
    if (!parsed.ok) return reject(`not a valid GLB: ${parsed.error}`);
    if (parsed.asset.triangles <= 0) return reject('GLB has no triangles');
    const b = parsed.asset.bbox;
    if (b.min.every((v, i) => v === b.max[i])) return reject('GLB has no POSITION bounds');
    return {
      ok: true, provider: engine.id, renderEngine: engine.id, generative: true, glb, sha256: createHash('sha256').update(glb).digest('hex'), stats: parsed.asset,
      note: `${engine.label ?? engine.id} produced a mesh locally (${parsed.note}); bytes re-verified and sha256'd by the seam.`,
    };
  }
  if (opts.proceduralFallback === false) {
    return { ok: false, provider: 'local', renderEngine: 'none', generative: false, note: 'no local 3D engine injected', failure: 'NO_LOCAL_3D_ENGINE: pin TRELLIS/TripoSR weights and inject the engine, or allow the procedural fallback' };
  }
  const kind = proceduralPrimitiveFor(req.prompt ?? '');
  const raw = kind === 'sphere' ? sphereMesh(0.5, 24, 16) : kind === 'cylinder' ? cylinderMesh(0.5, 1, 24) : boxMesh([1, 1, 1]);
  const { mesh, report } = meshoptLite(raw);
  const glb = writeGlb({ meshes: [{ ...mesh, name: `procedural-${kind}` }], generator: 'solomon-glb-writer (procedural-primitive, not generative)' });
  const parsed = parseGlbBuffer(glb);
  if (!parsed.ok) return { ok: false, provider: 'procedural', renderEngine: 'procedural-primitive', generative: false, note: 'procedural writer failed self-check', failure: parsed.error };
  return {
    ok: true, provider: 'procedural', renderEngine: 'procedural-primitive', generative: false, glb, sha256: createHash('sha256').update(glb).digest('hex'), stats: parsed.asset, meshopt: report,
    note: `PROCEDURAL PLACEHOLDER: a ${kind} chosen by keyword match — NOT a generated shape of the prompt. No local 3D model (TRELLIS/TripoSR) is present; pin its weights and inject the engine to generate.`,
  };
}
