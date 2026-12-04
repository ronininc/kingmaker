import express, { type Request } from 'express';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cpus, hostname, platform, arch, totalmem } from 'node:os';
import { chmodSync, existsSync, mkdirSync, readFileSync, statfsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createServer as createHttpsServer } from 'node:https';
import { executeGodotRender } from '../runtime/godot/godot-adapter.js';
import { resolveGodot } from '../runtime/godot-render-lane.js';
import { resolveBlenderBin } from '../runtime/blender-resolver.js';
import { pacedExecFile, runPacedHeavyJobOrThrow } from '../runtime/paced-heavy-job.js';
import { HEAVY_JOB_RAM_ESTIMATES_MB } from '../runtime/heavy-slot-manager.js';
import { verifyVideoQuality } from '../runtime/video-quality-verifier.js';
import { deliverEightGbMacVideo, enforceSourceResolutionPreservation, type VideoDeliveryPolicy } from '../runtime/video-delivery-upscaler.js';
// Type-only import: erased at compile time, so the isolated worker gains NO runtime dependency on
// the main server's alert/DB code — it only shapes the sanitized signal it rides back on its response.
import type { WorkerSignal } from '../../../contracts/worker-signal.js';
import { deriveWorkerMaxConcurrentJobs } from './worker-capacity.js';
import { probeGpu } from '../runtime/gpu-probe.js';
import { defaultResidencyAdapters, type SovereignVideoAdapterId } from '../runtime/sovereign-video-engine.js';
import { isDirectLocalPeer } from '../runtime/local-peer.js';
import { buildSignedWorkerHeartbeat, reportOnWorkerLedgerChange } from './worker-budget-report.js';
import { createWorkerModelAcquisition, loadTrustedSignersFile, parseSignedModelConsumers, signedModelEnv, workerModelAcquireHandler, workerModelReleaseHandler, type HeldModelLease } from './worker-model-acquisition.js';
import { WORKER_VIDEO_MAX_PASSES, WORKER_VIDEO_PASS_TIMEOUT_MS, workerJobExecuteHandler } from './worker-job-execute.js';
import { assertModelCapacity } from './worker-model-capacity.js';
import { localKeyfileKeyProvider } from '../runtime/artifact-store/keys.js';
import { LocalArtifactStore } from '../runtime/artifact-store/local-store.js';
import { ModelCatalog } from '../runtime/artifact-store/model-catalog.js';

const execFileAsync = promisify(execFile);
const invocationRoot = process.cwd();
const inferredRoot = existsSync(join(invocationRoot, 'server'))
  ? invocationRoot
  : existsSync(join(invocationRoot, 'voice-sidecar'))
    ? resolve(invocationRoot, '..')
    : invocationRoot;
const root = resolve(process.env.SOLOMON_WORKER_ROOT ?? inferredRoot);
const stateRoot = resolve(process.env.SOLOMON_WORKER_STATE_ROOT ?? join(root, 'data', 'worker-node'));
const artifactRoot = join(stateRoot, 'artifacts');
const modelRoot = join(stateRoot, 'models');
const nodeId = String(process.env.SOLOMON_WORKER_NODE_ID ?? `${hostname()}-${arch()}`).replace(/[^A-Za-z0-9._-]/g, '-');
const port = Math.max(1024, Number(process.env.SOLOMON_WORKER_PORT ?? 3901));
const bind = String(process.env.SOLOMON_WORKER_BIND ?? '127.0.0.1');
const tlsCertPath = String(process.env.SOLOMON_WORKER_TLS_CERT ?? '').trim();
const tlsKeyPath = String(process.env.SOLOMON_WORKER_TLS_KEY ?? '').trim();
const tlsEnabled = Boolean(tlsCertPath && tlsKeyPath && existsSync(tlsCertPath) && existsSync(tlsKeyPath));
if ((tlsCertPath || tlsKeyPath) && !tlsEnabled) throw new Error('WORKER_TLS_CERTIFICATE_OR_KEY_INVALID');
if (!['127.0.0.1', '::1', 'localhost'].includes(bind) && !tlsEnabled) throw new Error('NON_LOOPBACK_WORKER_TLS_REQUIRED');
if (!['127.0.0.1', '::1', 'localhost'].includes(bind) && !String(process.env.SOLOMON_WORKER_ENDPOINT ?? '').trim()) throw new Error('NON_LOOPBACK_WORKER_PUBLIC_ENDPOINT_REQUIRED');
const endpoint = String(process.env.SOLOMON_WORKER_ENDPOINT ?? `${tlsEnabled ? 'https' : 'http'}://${bind === '0.0.0.0' ? '127.0.0.1' : bind}:${port}`);
const sharedToken = String(process.env.SOLOMON_WORKER_SHARED_TOKEN ?? '');
const coordinatorUrl = String(process.env.SOLOMON_COORDINATOR_URL ?? '').replace(/\/$/, '');
const enrollmentToken = String(process.env.SOLOMON_WORKER_ENROLLMENT_TOKEN ?? '');
const execFileLimit = { maxBuffer: 2_000_000, timeout: 180_000 } as const;

mkdirSync(artifactRoot, { recursive: true });
mkdirSync(modelRoot, { recursive: true });

type AdapterId = 'TITAN' | 'BLENDER' | 'GODOT' | 'LTX_VIDEO' | 'WAN_VACE' | 'COGVIDEOX_FUN' | 'ANIMATEDIFF_CONTROLNET';
type ModelId = 'ltx-video-2b-quantized' | 'ltx-video-2b-distilled' | 'ltx-video' | 'wan-vace-1.3b' | 'wan-vace-14b' | 'cogvideox-fun' | 'animatediff-controlnet';
type CommandMap = Partial<Record<AdapterId | ModelId, string[]>>;

function sha(value: string | Buffer): string { return createHash('sha256').update(value).digest('hex'); }
function canonical(value: Record<string, unknown>): string { return JSON.stringify(value, Object.keys(value).sort()); }
function safeSegment(value: unknown): string { return String(value ?? 'job').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100); }
function jsonMap(name: string): CommandMap {
  const raw = String(process.env[name] ?? '').trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw) as CommandMap;
  for (const command of Object.values(parsed)) if (!Array.isArray(command) || command.some((item) => typeof item !== 'string')) throw new Error(`${name}_INVALID`);
  return parsed;
}

function resolveBinary(envName: string, candidates: string[]): string | null {
  const configured = String(process.env[envName] ?? '').trim();
  return [configured, ...candidates].find((candidate) => candidate && existsSync(candidate)) ?? null;
}

// Blender and Godot are found by THE shared resolvers (override, install locations, then PATH) — the same ones the
// render/export lanes, the build loop and asset authoring use — so the worker never advertises an engine as missing
// (or present) when the rest of Solomon disagrees.
const blender = resolveBlenderBin(process.env);
const godot = resolveGodot(process.env);
const blenderWorker = resolve(process.env.SOLOMON_BLENDER_TITAN_WORKER ?? join(root, 'server', 'voice-sidecar', 'blender_titan_worker.py'));
const ltxPython = resolveBinary('SOLOMON_LTX_PYTHON', [join(root, 'engines', 'ltx-video', '.venv', 'bin', 'python')]);
const ltxRoot = resolve(process.env.SOLOMON_LTX_VIDEO_ROOT ?? join(root, 'engines', 'ltx-video'));
const ltxWorker = resolve(process.env.SOLOMON_LTX_WORKER ?? join(root, 'server', 'voice-sidecar', 'ltx_video_worker.py'));
const comfyPython = resolveBinary('SOLOMON_COMFY_PYTHON', [join(root, 'engines', 'comfyui', '.venv', 'bin', 'python')]);
const comfyRoot = resolve(process.env.SOLOMON_COMFY_ROOT ?? join(root, 'engines', 'comfyui'));
const comfyLtxWorker = resolve(process.env.SOLOMON_COMFY_LTX_WORKER ?? join(root, 'server', 'voice-sidecar', 'comfy_ltx_worker.py'));
const wanPython = resolveBinary('SOLOMON_WAN_PYTHON', [join(root, 'engines', 'wan2.1', '.venv', 'bin', 'python')]);
const wanRoot = resolve(process.env.SOLOMON_WAN_ROOT ?? join(root, 'engines', 'wan2.1'));
const wanWorker = resolve(process.env.SOLOMON_WAN_WORKER ?? join(root, 'server', 'voice-sidecar', 'wan_vace_worker.py'));
const modelAcquirer = resolve(process.env.SOLOMON_VIDEO_MODEL_ACQUIRER ?? join(root, 'server', 'voice-sidecar', 'acquire_video_model.py'));
const videoCommands = jsonMap('SOLOMON_VIDEO_ADAPTER_COMMANDS_JSON');
const acquisitionCommands = jsonMap('SOLOMON_MODEL_ACQUIRE_COMMANDS_JSON');
if (!videoCommands.LTX_VIDEO && totalmem() / 1024 ** 3 < 32 && comfyPython && existsSync(comfyLtxWorker) && existsSync(join(comfyRoot, 'main.py'))) {
  videoCommands.LTX_VIDEO = [comfyPython, comfyLtxWorker, '--request', '{request}', '--response', '{response}', '--output', '{output}'];
} else if (!videoCommands.LTX_VIDEO && ltxPython && existsSync(ltxWorker)) {
  videoCommands.LTX_VIDEO = [ltxPython, ltxWorker, '--request', '{request}', '--response', '{response}', '--output', '{output}'];
}
if (!videoCommands.WAN_VACE && wanPython && existsSync(wanWorker) && existsSync(join(wanRoot, 'generate.py'))) {
  videoCommands.WAN_VACE = [wanPython, wanWorker, '--request', '{request}', '--response', '{response}', '--output', '{output}'];
}
const acquisitionPython = comfyPython ?? ltxPython ?? wanPython;
if (acquisitionPython && existsSync(modelAcquirer)) {
  for (const model of ['ltx-video-2b-quantized', 'ltx-video-2b-distilled', 'ltx-video', 'wan-vace-1.3b', 'wan-vace-14b'] as const) {
    if (!acquisitionCommands[model]) acquisitionCommands[model] = [acquisitionPython, modelAcquirer, '--model', model, '--model-root', '{modelRoot}'];
  }
}

function keyPair(): { privateKeyPem: string; publicKeyPem: string } {
  const privatePath = join(stateRoot, 'attestation-private.pem');
  const publicPath = join(stateRoot, 'attestation-public.pem');
  if (!existsSync(privatePath) || !existsSync(publicPath)) {
    const pair = generateKeyPairSync('ed25519');
    writeFileSync(privatePath, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    writeFileSync(publicPath, pair.publicKey.export({ type: 'spki', format: 'pem' }));
    chmodSync(privatePath, 0o600);
  }
  return { privateKeyPem: readFileSync(privatePath, 'utf8'), publicKeyPem: readFileSync(publicPath, 'utf8') };
}

const keys = keyPair();
const runtimeHash = sha(JSON.stringify({ nodeId, platform: platform(), arch: arch(), blender, godot, source: readFileSync(new URL(import.meta.url), 'utf8') }));

function modelReady(model: string): boolean { return existsSync(join(modelRoot, safeSegment(model), '.ready')); }
// Same loopback test `registration()` uses for its own `local` field — this worker is the
// primary/local node when it is bound to loopback, a distributed mesh node otherwise. Used only to
// pick the residency-tier gate below; it does not change what `registration()` reports.
const isLocalVideoWorker = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(endpoint);
function availableAdapters(): AdapterId[] {
  const adapters: AdapterId[] = ['TITAN'];
  if (blender && existsSync(blenderWorker)) adapters.push('BLENDER');
  if (godot) adapters.push('GODOT');
  // RESIDENCY: only default-declare a video adapter this worker's own tier allows — LTX_VIDEO
  // (PRIMARY) always; WAN_VACE (MESH_ONLY) only on a distributed mesh worker, never on the local
  // node; CogVideoX-Fun / AnimateDiff+ControlNet (RETIRED) only behind the same opt-in env the
  // install-probe honors. See ADAPTER_RESIDENCY_TIERS in ../runtime/sovereign-video-engine.ts.
  const residencyAllowed = new Set<SovereignVideoAdapterId>(
    defaultResidencyAdapters({ platform: isLocalVideoWorker ? (platform() as NodeJS.Platform) : 'isolated-cluster' }),
  );
  if (videoCommands.LTX_VIDEO && residencyAllowed.has('LTX_VIDEO')) adapters.push('LTX_VIDEO');
  if (videoCommands.WAN_VACE && residencyAllowed.has('WAN_VACE')) adapters.push('WAN_VACE');
  if (videoCommands.COGVIDEOX_FUN && residencyAllowed.has('COGVIDEOX_FUN')) adapters.push('COGVIDEOX_FUN');
  if (videoCommands.ANIMATEDIFF_CONTROLNET && residencyAllowed.has('ANIMATEDIFF_CONTROLNET')) adapters.push('ANIMATEDIFF_CONTROLNET');
  return adapters;
}

function capabilities(adapters = availableAdapters()): string[] {
  const values = ['titan-render'];
  if (adapters.includes('BLENDER')) values.push('blender-render');
  if (adapters.includes('GODOT')) values.push('godot-runtime');
  if (adapters.some((adapter) => adapter.endsWith('VIDEO') || adapter === 'WAN_VACE' || adapter === 'ANIMATEDIFF_CONTROLNET')) values.push('video-generation');
  return values;
}

function attestation() {
  const issuedAt = new Date();
  const payload = { nodeId, issuedAt: issuedAt.toISOString(), expiresAt: new Date(issuedAt.getTime() + 24 * 60 * 60_000).toISOString(), runtimeHash, publicKeyPem: keys.publicKeyPem };
  return { payload, signatureBase64: sign(null, Buffer.from(canonical(payload)), keys.privateKeyPem).toString('base64') };
}

function registration() {
  const adapters = availableAdapters();
  const signed = attestation();
  // Real GPU/VRAM probe (nvidia-smi CUDA on Linux/Windows, Apple Metal/MPS on darwin-arm64,
  // honest NONE otherwise) instead of the old platform-name guess — so a Linux CUDA render
  // box registers its true gpuKind + VRAM and is picked for the GPU media tiers.
  const gpu = probeGpu();
  return {
    nodeId, endpoint, platform: platform(), architecture: arch(), cpuCores: cpus().length,
    memoryGb: Number((totalmem() / 1024 ** 3).toFixed(2)), gpuKind: gpu.gpuKind, gpuMemoryGb: gpu.gpuMemoryGb,
    capabilities: capabilities(adapters), installedAdapters: adapters,
    cachedModels: ['ltx-video-2b-quantized', 'ltx-video-2b-distilled', 'ltx-video', 'wan-vace-1.3b', 'wan-vace-14b', 'cogvideox-fun', 'animatediff-controlnet'].filter(modelReady),
    maxConcurrentJobs: deriveWorkerMaxConcurrentJobs({ cpuCores: cpus().length, totalMemoryBytes: totalmem(), override: process.env.SOLOMON_WORKER_MAX_JOBS }), currentJobs: 0, latencyMs: 1,
    runtimeHash, attestation: signed.payload, signatureBase64: signed.signatureBase64, local: /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(endpoint),
  };
}

function authorized(req: Request): boolean {
  const loopback = isDirectLocalPeer(req);
  if (!sharedToken) return loopback;
  return req.get('authorization') === `Bearer ${sharedToken}`;
}

function artifact(kind: string, path: string) {
  const bytes = readFileSync(path);
  const contentHash = sha(bytes);
  return { artifactId: `worker-${contentHash.slice(0, 20)}`, kind, uri: path, contentHash };
}

async function runTitan(payload: Record<string, unknown>, runDir: string) {
  const path = join(runDir, 'titan-plan.json');
  const manifest = { generatedAt: new Date().toISOString(), nodeId, runtimeHash, inputHash: sha(JSON.stringify(payload)), payload };
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
  return { artifacts: [artifact('RUNTIME_MANIFEST', path)], observations: ['Titan produced and hashed a concrete execution manifest.'], suggestions: [] };
}

async function runBlender(payload: Record<string, unknown>, runDir: string) {
  if (!blender || !existsSync(blenderWorker)) throw new Error('BLENDER_NOT_INSTALLED');
  const requestPath = join(runDir, 'blender-request.json');
  const outputPath = join(runDir, 'blender-output.png');
  const supplied = (payload.workerTask ?? payload) as Record<string, unknown>;
  const scene = supplied.scene && typeof supplied.scene === 'object' ? supplied.scene : {
    objects: [
      { kind: 'sphere', name: 'Solomon intent', position: [-2, 0, 1], color: [0.1, 0.55, 1] },
      { kind: 'cube', name: 'Titan execution', position: [0, 0, 1], color: [0.45, 0.18, 0.9] },
      { kind: 'cylinder', name: 'Verified result', position: [2, 0, 1], color: [0.1, 0.9, 0.55] },
    ],
  };
  writeFileSync(requestPath, JSON.stringify({ scene, width: 640, height: 360, frames: 1 }));
  // Heavy-job admission (this worker process's own ledger — see docs/solomon-kingmaker-8gb-condensation.md),
  // paced: a busy Mac slows Blender and a full slot makes it wait; its limit counts running time.
  const blenderBin = blender;
  const result = await runPacedHeavyJobOrThrow(
    { kind: 'render', estimatedMb: HEAVY_JOB_RAM_ESTIMATES_MB.blenderStill, owner: 'sovereign-worker:blender' },
    () => pacedExecFile(blenderBin, ['--factory-startup', '--background', '--python', blenderWorker, '--', '--request', requestPath, '--output', outputPath, '--kind', 'image'], execFileLimit),
  );
  if (!existsSync(outputPath)) throw new Error(`BLENDER_ARTIFACT_MISSING:${result.stderr.slice(-300)}`);
  return { artifacts: [artifact('IMAGE', outputPath)], observations: ['Blender executed the bounded Titan scene worker and produced a verified render.'], suggestions: [] };
}

function defaultGodotRequest(tenantId: string, payload: Record<string, unknown>) {
  const supplied = (payload.workerTask ?? payload) as Record<string, unknown>;
  if (supplied.schemaVersion) return supplied;
  const at = new Date().toISOString();
  return {
    schemaVersion: '1.0.0', requestId: `worker-${Date.now()}`, missionId: safeSegment(supplied.runId ?? 'worker-mission'), projectTwinId: 'worker-twin', tenantId,
    twinVersion: 1, requestedAt: at, requestedBy: { operatorId: 'solomon-worker', source: 'SYSTEM' }, mode: 'HEADLESS_CAPTURE', authority: 'DERIVED_VISUALIZATION', sceneTemplate: 'evidence_workspace_v1',
    objects: [{ objectId: 'intent', twinType: 'project', label: 'Solomon worker execution', authority: 'DERIVED_VISUALIZATION', provenanceRef: 'worker:local', confidence: 1 }],
    evidenceAnchors: [{ anchorId: 'worker-anchor', sourceObjectId: 'intent', regionType: 'OBJECT_REGION', authority: 'DERIVED_VISUALIZATION', confidence: 1 }],
    capturePlan: { resolution: { width: 640, height: 360 }, captures: ['overview', 'per_anchor'] }, outputPolicy: { formats: ['png', 'json'], maxBytes: 20_000_000 }, governance: { providerTokenRequired: false, networkAccess: 'DENIED', dataClassification: 'INTERNAL' },
  };
}

async function runGodot(tenantId: string, payload: Record<string, unknown>, runDir: string) {
  const result = await executeGodotRender(defaultGodotRequest(tenantId, payload), { artifactRoot: runDir, timeoutMs: 180_000 });
  if (result.status !== 'COMPLETED' || !result.runDir || !result.artifacts.length) throw new Error(`GODOT_EXECUTION_${result.status}:${result.errors.join(';')}`);
  return { artifacts: result.artifacts.map((item) => artifact(item.artifactType.includes('image') ? 'IMAGE' : 'RUNTIME_MANIFEST', join(result.runDir!, item.filename))), observations: [`Godot ${result.engine?.version ?? ''} executed and independently verified ${result.artifacts.length} artifact(s).`], suggestions: result.warnings };
}

async function runVideo(adapterId: AdapterId, payload: Record<string, unknown>, runDir: string, signedModel: HeldModelLease | null = null) {
  const command = videoCommands[adapterId];
  if (!command?.length) throw new Error(`${adapterId}_COMMAND_NOT_CONFIGURED`);
  const proposal = payload.proposal && typeof payload.proposal === 'object' ? payload.proposal as Record<string, unknown> : {};
  const task = proposal.task && typeof proposal.task === 'object' ? proposal.task as Record<string, unknown> : {};
  const executionParameters = proposal.executionParameters && typeof proposal.executionParameters === 'object' ? proposal.executionParameters as Record<string, unknown> : {};
  if (sha(String(task.prompt ?? '')) !== String(proposal.promptHash ?? '')) throw new Error('VIDEO_PROMPT_HASH_MISMATCH');
  if (String(proposal.modelProfile ?? '') !== String(executionParameters.modelProfile ?? '')) throw new Error('VIDEO_MODEL_PROFILE_MISMATCH');
  const correctionPolicy = executionParameters.correctionPolicy && typeof executionParameters.correctionPolicy === 'object' ? executionParameters.correctionPolicy as Record<string, unknown> : {};
  const outputDelivery = executionParameters.outputDelivery && typeof executionParameters.outputDelivery === 'object' ? executionParameters.outputDelivery as unknown as VideoDeliveryPolicy : null;
  const maxPasses = Math.max(1, Math.min(WORKER_VIDEO_MAX_PASSES, Number(correctionPolicy.maxPasses ?? 1)));
  const sourcePath = typeof task.sourcePath === 'string' && task.sourcePath.trim() ? task.sourcePath : undefined;
  const preservationThreshold = Number(executionParameters.preservationThreshold ?? 0.55);
  const passes: Array<{ attempt: number; outputPath: string; qualityReceipt: Awaited<ReturnType<typeof verifyVideoQuality>> }> = [];
  let receipt: { outputPath?: string; observations?: string[]; suggestions?: string[]; metrics?: Record<string, unknown> } = {};
  for (let attempt = 0; attempt < maxPasses; attempt += 1) {
    const passDir = join(runDir, `pass-${attempt + 1}`);
    mkdirSync(passDir, { recursive: true });
    const requestPath = join(passDir, 'video-request.json');
    const responsePath = join(passDir, 'video-response.json');
    writeFileSync(requestPath, JSON.stringify({ ...payload, correctionAttempt: attempt }));
    const [binary, ...args] = command.map((item) => item.replaceAll('{request}', requestPath).replaceAll('{response}', responsePath).replaceAll('{output}', passDir));
    // A neural video pass (LTX/Wan/Comfy) is a diffusion-class spike: it serializes through the heavy slot, paced.
    const result = await runPacedHeavyJobOrThrow({ kind: 'diffusion-preview', estimatedMb: HEAVY_JOB_RAM_ESTIMATES_MB.ltxPreviewFinish, owner: `sovereign-worker:${adapterId}`, maxHoldMs: 55 * 60_000 }, () => pacedExecFile(binary, args, {
      ...execFileLimit,
      timeout: WORKER_VIDEO_PASS_TIMEOUT_MS,
      // A job leased onto signed, verified weights hands the adapter their cache path (signedModelEnv).
      env: { ...process.env, HF_HOME: process.env.HF_HOME ?? join(modelRoot, 'hf-cache'), SOLOMON_LTX_VIDEO_ROOT: ltxRoot, SOLOMON_COMFY_ROOT: comfyRoot, SOLOMON_WAN_ROOT: wanRoot, SOLOMON_WORKER_MODEL_ROOT: modelRoot, ...signedModelEnv(signedModel) },
    }));
    if (!existsSync(responsePath)) throw new Error(`${adapterId}_RECEIPT_MISSING:${result.stderr.slice(-300)}`);
    receipt = JSON.parse(readFileSync(responsePath, 'utf8')) as typeof receipt;
    if (!receipt.outputPath || !existsSync(receipt.outputPath)) throw new Error(`${adapterId}_OUTPUT_MISSING`);
    const qualityReceipt = await verifyVideoQuality({
      outputPath: receipt.outputPath,
      sourcePath,
      preservationThreshold: Number.isFinite(preservationThreshold) ? preservationThreshold : 0.55,
    });
    if (outputDelivery?.forbidSilentDownscale) enforceSourceResolutionPreservation(qualityReceipt);
    passes.push({ attempt, outputPath: receipt.outputPath, qualityReceipt });
    if (!qualityReceipt.correctionRequired) break;
  }
  const selected = [...passes].sort((a, b) => {
    const aPassed = a.qualityReceipt.correctionRequired ? 0 : 1;
    const bPassed = b.qualityReceipt.correctionRequired ? 0 : 1;
    return bPassed - aPassed || (b.qualityReceipt.sourceOutputSsim ?? 0) - (a.qualityReceipt.sourceOutputSsim ?? 0);
  })[0];
  if (!selected) throw new Error(`${adapterId}_QUALITY_RECEIPT_MISSING`);
  const suggestions = [...(receipt.suggestions ?? [])];
  if (selected.qualityReceipt.correctionRequired) suggestions.push(`The bounded correction budget was exhausted: ${selected.qualityReceipt.correctionReasons.join(', ')}.`);
  const qualityReceiptPath = join(runDir, 'video-quality-receipt.json');
  writeFileSync(qualityReceiptPath, `${JSON.stringify({ selected: selected.qualityReceipt, passes: passes.map((entry) => ({ attempt: entry.attempt, ...entry.qualityReceipt })) }, null, 2)}\n`);
  if (selected.qualityReceipt.correctionRequired) {
    throw new Error(`VIDEO_QUALITY_GATE_FAILED:${selected.qualityReceipt.correctionReasons.join(',')}:receipt=${qualityReceiptPath}`);
  }
  const delivery = outputDelivery?.mode === '4K_WITH_1080P_FALLBACK'
    ? await deliverEightGbMacVideo({ basePath: selected.outputPath, runDir, baseQuality: selected.qualityReceipt, policy: outputDelivery })
    : null;
  const deliveredPath = delivery?.result.selectedPath ?? selected.outputPath;
  return {
    artifacts: [artifact('VIDEO', deliveredPath), artifact('SOURCE_VIDEO', selected.outputPath), artifact('EVIDENCE_RECEIPT', qualityReceiptPath), ...(delivery ? [artifact('EVIDENCE_RECEIPT', delivery.receiptPath)] : [])],
    observations: [...(receipt.observations ?? [`${adapterId} produced a verified local video artifact.`]), `Temporal verification inspected ${selected.qualityReceipt.output.frames} frame(s) and ${selected.qualityReceipt.shotBoundariesSeconds.length} shot transition(s) across ${passes.length} authorized pass(es).`],
    suggestions,
    metrics: receipt.metrics ?? {},
    qualityReceipt: selected.qualityReceipt,
    delivery: delivery?.result ?? null,
    correctionPasses: passes.map((entry) => ({ attempt: entry.attempt, outputSha256: entry.qualityReceipt.outputSha256, correctionRequired: entry.qualityReceipt.correctionRequired, correctionReasons: entry.qualityReceipt.correctionReasons })),
  };
}

// The per-model memory/disk gate (worker-model-capacity.ts) — run by the legacy acquirer AND, before it
// fetches anything, by the signed bounded-cache path.
function checkModelCapacity(model: string): void {
  const fs = statfsSync(stateRoot);
  assertModelCapacity(model, { memoryGb: totalmem() / 1024 ** 3, freeDiskGb: fs.bavail * fs.bsize / 1024 ** 3 });
}

async function legacyAcquireModel(model: string) {
  checkModelCapacity(model);
  if (modelReady(model)) return { model, acquired: false, ready: true };
  const command = acquisitionCommands[model as keyof CommandMap];
  if (!command?.length) throw new Error(`MODEL_ACQUISITION_COMMAND_NOT_CONFIGURED:${model}`);
  const target = join(modelRoot, safeSegment(model));
  mkdirSync(target, { recursive: true });
  const [binary, ...args] = command.map((item) => item.replaceAll('{modelRoot}', target));
  try {
    await execFileAsync(binary, args, {
      ...execFileLimit,
      timeout: 2 * 60 * 60_000,
      env: { ...process.env, HF_HOME: process.env.HF_HOME ?? join(modelRoot, 'hf-cache'), HF_HUB_DISABLE_XET: process.env.HF_HUB_DISABLE_XET ?? '1', SOLOMON_LTX_VIDEO_ROOT: ltxRoot },
    });
  } catch (error) {
    // Boundary 1 fail-closed: the acquirer exits non-zero when a weight is unsafe-format or fails
    // its pin. The `.ready` marker below is therefore NEVER written — the weights are not adopted.
    // Surface it as a TYPED MODEL_INFECTION signal so the coordinator can forward it to the alert
    // bus (this worker process is isolated from the main server's Kingmaker DB by design).
    const stdout = (error as { stdout?: string }).stdout ?? '';
    if (stdout.includes('"status": "MODEL_INFECTION"') || stdout.includes('"status":"MODEL_INFECTION"')) {
      let detail = 'weight integrity refused';
      try { detail = String(JSON.parse(stdout.trim().split('\n').pop() ?? '{}').detail ?? detail); } catch { /* keep default */ }
      // Attach a structured, kind-agnostic WorkerSignal to the thrown error instead of encoding the
      // event in the error STRING. The /v1/models/acquire handler lifts it onto the response envelope
      // as signals[], and the coordinator's worker-signal-connector routes it to the alert bus — no
      // per-seam string-matching anywhere.
      const signal: WorkerSignal = {
        kind: 'MODEL_INFECTION',
        contained: true, // fail-closed: .ready is never written below, so the weights are not adopted
        detail,
        attributes: { boundary: 'ACQUISITION', status: /^MISMATCH/i.test(detail) ? 'MISMATCH' : 'UNSAFE_FORMAT', artifactClass: `media-weight:${model}`, signals: 1 },
      };
      const refusal = new Error('MODEL_ACQUISITION_REFUSED') as Error & { workerSignals?: WorkerSignal[] };
      refusal.workerSignals = [signal];
      throw refusal;
    }
    throw error;
  }
  writeFileSync(join(target, '.ready'), `${new Date().toISOString()}\n`);
  return { model, acquired: true, ready: true };
}

// Model acquisition through the bounded worker cache (worker-model-acquisition.ts). The worker's own
// keyfile key plus the operator signer PEM(s) in SOLOMON_WORKER_TRUSTED_SIGNERS_FILE are the only trust
// anchors for catalog entries and store manifests (export the operator signer with
// GET /api/artifact-store/signer or `npm run solomon:artifact-store-kek -- signer`); the store is the
// operator-owned artifact store on this device. Models without a signed catalog entry keep the legacy
// acquirer (reported as unsigned). A signed model is `ready` only for an adapter listed in
// SOLOMON_WORKER_SIGNED_MODEL_CONSUMERS (it reads SOLOMON_WORKER_SIGNED_MODEL_PATH); for the rest the
// verified weights are cached but the acquisition honestly reports ready:false.
const workerArtifactKeys = localKeyfileKeyProvider(join(stateRoot, 'artifact-keys'));
loadTrustedSignersFile(workerArtifactKeys, String(process.env.SOLOMON_WORKER_TRUSTED_SIGNERS_FILE ?? '').trim());
const signedModelConsumers = parseSignedModelConsumers(process.env.SOLOMON_WORKER_SIGNED_MODEL_CONSUMERS);
const workerModelAcquisition = createWorkerModelAcquisition({
  modelRoot,
  cacheDir: join(stateRoot, 'model-cache'),
  budgetBytes: Math.max(1, Number(process.env.SOLOMON_WORKER_MODEL_CACHE_BYTES) || 20 * 1024 ** 3),
  keys: workerArtifactKeys,
  store: new LocalArtifactStore(resolve(process.env.SOLOMON_WORKER_ARTIFACT_STORE_ROOT ?? join(root, 'data', 'artifact-store')), workerArtifactKeys),
  catalog: new ModelCatalog(join(stateRoot, 'model-catalog.json'), workerArtifactKeys),
  legacyAcquire: legacyAcquireModel,
  capacityCheck: checkModelCapacity,
  signedArtifactConsumer: (model) => signedModelConsumers.has(model),
  leaseTtlMs: Number(process.env.SOLOMON_WORKER_MODEL_LEASE_TTL_MS) || undefined,
  audit: (event) => console.log(JSON.stringify({ status: 'SOLOMON_WORKER_MODEL_ACQUISITION', nodeId, ...event })),
});

const app = express();
app.use(express.json({ limit: '8mb' }));
app.get('/health', (_req, res) => res.json({ ok: true, nodeId, runtimeHash, adapters: availableAdapters(), capabilities: capabilities(), memoryGb: totalmem() / 1024 ** 3 }));
app.get('/v1/attestation', (req, res) => authorized(req) ? res.json({ ok: true, registration: registration() }) : res.status(401).json({ ok: false, error: 'WORKER_AUTH_REQUIRED' }));
app.post('/v1/models/acquire', workerModelAcquireHandler(workerModelAcquisition.acquire, authorized));
app.post('/v1/models/release', workerModelReleaseHandler(workerModelAcquisition.releaseLease, authorized));
// /v1/jobs/execute (worker-job-execute.ts, the same handler the proof mounts): auth, adapter, tenant, then the
// job's signed-model lease becomes the WORKER's own hold for the whole adapter run (released in the handler's
// finally), so a coordinator that gives up early and releases its lease never lets the weights be evicted
// from under a running job.
app.post('/v1/jobs/execute', workerJobExecuteHandler({
  authorized,
  availableAdapters,
  models: workerModelAcquisition,
  artifactRoot,
  nodeId,
  runtimeHash,
  runAdapter: ({ adapterId, tenantId, payload, runDir, signedModel }) => adapterId === 'TITAN' ? runTitan(payload, runDir)
    : adapterId === 'BLENDER' ? runBlender(payload, runDir)
    : adapterId === 'GODOT' ? runGodot(tenantId, payload, runDir)
    : runVideo(adapterId as AdapterId, payload, runDir, signedModel),
}));

async function enroll(): Promise<void> {
  if (!coordinatorUrl) return;
  const response = await fetch(`${coordinatorUrl}/api/worker-enrollment/register`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${enrollmentToken}` }, body: JSON.stringify(registration()) });
  if (!response.ok) throw new Error(`WORKER_ENROLLMENT_HTTP_${response.status}:${await response.text()}`);
}

// The heartbeat also carries this worker's admitted heavy jobs (its own admission ledger) so the
// coordinator on this device counts them in the shared 8 GB budget — see worker-budget-report.ts.
async function heartbeat(): Promise<void> {
  if (!coordinatorUrl) return;
  const body = buildSignedWorkerHeartbeat({ nodeId, runtimeHash, privateKeyPem: keys.privateKeyPem });
  const response = await fetch(`${coordinatorUrl}/api/worker-enrollment/heartbeat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`WORKER_HEARTBEAT_HTTP_${response.status}`);
}

const onListening = async () => {
  console.log(JSON.stringify({ status: 'SOLOMON_WORKER_READY', nodeId, endpoint, runtimeHash, adapters: availableAdapters(), capabilities: capabilities() }));
  try { await enroll(); console.log(JSON.stringify({ status: coordinatorUrl ? 'SOLOMON_WORKER_ENROLLED' : 'SOLOMON_WORKER_STANDALONE', coordinatorUrl })); }
  catch (error) { console.error(error instanceof Error ? error.message : error); }
  if (!coordinatorUrl) return;
  // Report every admission-ledger change right away (debounced) — not only on the 30s beat — so a render
  // this worker admits is in the coordinator's budget within ~250ms. Failures are left to the beat below.
  reportOnWorkerLedgerChange(() => { void heartbeat().catch(() => { /* the periodic beat retries */ }); });
  // The heartbeat only succeeds once the coordinator has this worker registered. If the
  // one-shot enroll above failed (or the record was later evicted/recovered), every beat
  // returns HTTP 400 (WORKER_HEARTBEAT_INVALID). Rather than spam 400s forever OR abandon
  // permanently, treat that 400 as "not registered" and re-enroll with exponential backoff;
  // once the ramp is exhausted, wait out a long SILENT cooldown and then try the ramp again,
  // so a transient coordinator outage (restart / registry wipe) self-heals without either
  // 400-spam or orphaning a live, capable worker for its whole lifetime. Beats inside the
  // backoff/cooldown window are swallowed silently. Non-400 errors are logged and retried
  // next beat. The ramp resets on a successful heartbeat OR a successful re-enroll, so a
  // flapping coordinator can't climb to a false give-up while each enroll actually succeeds.
  const MAX_REENROLL = 5;
  const BASE_BACKOFF_MS = 30_000;
  const COOLDOWN_MS = 300_000; // 5 min quiet wait after a full ramp before retrying
  let reenrollAttempts = 0;
  let nextReenrollAt = 0;
  const timer = setInterval(() => {
    void heartbeat().then(() => { reenrollAttempts = 0; nextReenrollAt = 0; }).catch(async (error) => {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes('WORKER_HEARTBEAT_HTTP_400')) { console.error(message); return; }
      if (Date.now() < nextReenrollAt) return; // inside the backoff/cooldown window — wait silently
      if (reenrollAttempts >= MAX_REENROLL) {
        nextReenrollAt = Date.now() + COOLDOWN_MS;
        reenrollAttempts = 0;
        console.error(JSON.stringify({ status: 'SOLOMON_WORKER_HEARTBEAT_COOLDOWN', nodeId, coordinatorUrl, cooldownMs: COOLDOWN_MS, reason: 'not registered; backoff exhausted, retrying after cooldown' }));
        return;
      }
      reenrollAttempts += 1;
      nextReenrollAt = Date.now() + BASE_BACKOFF_MS * 2 ** (reenrollAttempts - 1);
      try {
        await enroll();
        reenrollAttempts = 0; nextReenrollAt = 0; // re-enroll succeeded — clear the ramp (flapping-safe)
        console.log(JSON.stringify({ status: 'SOLOMON_WORKER_REENROLLED', nodeId, coordinatorUrl }));
      } catch (reenrollError) {
        console.error(JSON.stringify({ status: 'SOLOMON_WORKER_REENROLL_FAILED', nodeId, attempt: reenrollAttempts, maxAttempts: MAX_REENROLL, error: reenrollError instanceof Error ? reenrollError.message : String(reenrollError) }));
      }
    });
  }, 30_000);
  timer.unref();
};
if (tlsEnabled) createHttpsServer({ cert: readFileSync(tlsCertPath), key: readFileSync(tlsKeyPath) }, app).listen(port, bind, onListening);
else app.listen(port, bind, onListening);
