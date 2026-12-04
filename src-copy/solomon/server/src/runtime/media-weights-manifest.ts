// MEDIA-WEIGHTS MANIFEST — hash-pinned provenance for every generative-media weight Solomon may load.
//
// The licence gate (media-weights-licence-gate.ts) decides whether a weight's LICENCE lets the operator
// sell its output. It decides that from a NAME (regex over id/name/source) — which says nothing about the
// BYTES actually on disk. A file renamed `flux1-schnell.safetensors` that is really FLUX.1-dev (non-
// commercial) would sail through a name-only gate. This manifest closes that gap:
//
//   entry = { id, source, licence, sha256, bytes }   — the exact artefact that was reviewed
//
// and verifyPinnedWeight STREAMS the file's sha256 (never loads a multi-GB weight into memory) and refuses
// on any mismatch. Only after the bytes match the pin does the licence gate run — so the licence verdict
// is about THIS file, not about whatever name it happens to carry.
//
// FAIL CLOSED, BOTH WAYS:
//   - a weight that is not in the manifest is UNPINNED → blocked (not assumed fine);
//   - a manifest entry whose sha256 is still PENDING_PIN is blocked until an operator pins it.
// The seed entries below name the permissive targets Solomon wants (FLUX.1-schnell, FLUX.2-klein, Wan 2.1,
// CogVideoX-2B, Mochi-1, TripoSR, TRELLIS) but their digests are deliberately PENDING_PIN: this runtime
// has not downloaded or hashed them, and inventing a digest would be a fabricated receipt. An operator pins
// an entry by hashing the exact file they reviewed (computeWeightPin) and recording it in the operator
// manifest file (SOLOMON_MEDIA_WEIGHTS_MANIFEST), which overrides the seed by id.

import { createHash } from 'node:crypto';
import { closeSync, createReadStream, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { gateMediaWeightForCommercialUse, type MediaWeightVerdict } from './media-weights-licence-gate.js';

export const MEDIA_WEIGHTS_MANIFEST_SCHEMA = 'solomon-media-weights-manifest-v1' as const;
export const PENDING_PIN = 'PENDING_PIN' as const;
export const MEDIA_WEIGHTS_MANIFEST_ENV = 'SOLOMON_MEDIA_WEIGHTS_MANIFEST';

export type MediaWeightModality = 'image' | 'video' | '3d';

export interface MediaWeightManifestEntry {
  id: string;
  name: string;
  /** Upstream repo/URL the reviewed artefact came from. */
  source: string;
  /** Licence as published on the model card; the licence gate normalises it. */
  licence: string;
  /** Lower-case hex sha256 of the exact reviewed file, or PENDING_PIN (blocks until pinned). */
  sha256: string;
  /** Exact byte length of the reviewed file, or null while PENDING_PIN. */
  bytes: number | null;
  modality: MediaWeightModality;
  /** On-disk basenames this entry is recognised by (case-insensitive exact match). */
  filenames: string[];
  note?: string;
}

export interface MediaWeightsManifest {
  schemaVersion: typeof MEDIA_WEIGHTS_MANIFEST_SCHEMA;
  entries: MediaWeightManifestEntry[];
}

const pending = (e: Omit<MediaWeightManifestEntry, 'sha256' | 'bytes'>): MediaWeightManifestEntry => ({ ...e, sha256: PENDING_PIN, bytes: null });

/**
 * The seed manifest: the PERMISSIVE targets Solomon is allowed to aim for. Every digest is PENDING_PIN —
 * honest: nothing here has been downloaded or hashed by this runtime, so nothing here may load yet.
 */
export const SEED_MEDIA_WEIGHTS_MANIFEST: MediaWeightsManifest = Object.freeze({
  schemaVersion: MEDIA_WEIGHTS_MANIFEST_SCHEMA,
  entries: [
    pending({ id: 'flux1-schnell', name: 'FLUX.1-schnell', source: 'black-forest-labs/FLUX.1-schnell', licence: 'Apache-2.0', modality: 'image',
      filenames: ['flux1-schnell.safetensors', 'flux1-schnell-fp8.safetensors', 'flux1-schnell-Q4_K_S.gguf', 'flux1-schnell-Q8_0.gguf'],
      note: 'Default generative_image target (flux-local). Pin the exact variant you install.' }),
    // FLUX.1 through stable-diffusion.cpp needs its text encoders and VAE as SEPARATE files (the flux-local
    // sd.cpp lane passes --diffusion-model/--clip_l/--t5xxl/--vae). Each is its own reviewed artefact and
    // must be pinned on its own — one pinned diffusion file does not vouch for the rest of the set.
    pending({ id: 'flux1-clip-l', name: 'CLIP ViT-L/14 text encoder (FLUX clip_l)', source: 'openai/clip-vit-large-patch14', licence: 'MIT', modality: 'image',
      filenames: ['clip_l.safetensors'], note: 'FLUX.1 text encoder 1 of 2 (sd.cpp --clip_l).' }),
    pending({ id: 'flux1-t5xxl', name: 'T5 v1.1 XXL text encoder (FLUX t5xxl)', source: 'google/t5-v1_1-xxl', licence: 'Apache-2.0', modality: 'image',
      filenames: ['t5xxl_fp16.safetensors', 't5xxl_fp8_e4m3fn.safetensors', 't5xxl-Q4_K_M.gguf', 't5xxl-Q8_0.gguf'], note: 'FLUX.1 text encoder 2 of 2 (sd.cpp --t5xxl). The fp16 file alone is ~9.8GB; use a quant on 8GB.' }),
    pending({ id: 'flux1-schnell-vae', name: 'FLUX.1-schnell VAE (ae)', source: 'black-forest-labs/FLUX.1-schnell', licence: 'Apache-2.0', modality: 'image',
      filenames: ['ae.safetensors', 'flux1-schnell-ae.safetensors'], note: 'FLUX.1 autoencoder (sd.cpp --vae), taken from the Apache-2.0 schnell repo.' }),
    pending({ id: 'flux2-klein-4b', name: 'FLUX.2-klein-4B', source: 'black-forest-labs/FLUX.2-klein-4B', licence: 'Apache-2.0', modality: 'image',
      filenames: ['flux2-klein-4B.safetensors', 'flux2-klein-4B-Q4_K_M.gguf'],
      note: 'The 8GB-feasible image pick (Q4 GGUF ~2.6GB).' }),
    pending({ id: 'wan2.1-t2v-1.3b', name: 'Wan2.1-T2V-1.3B', source: 'Wan-AI/Wan2.1-T2V-1.3B', licence: 'Apache-2.0', modality: 'video',
      filenames: ['wan2.1_t2v_1.3B_fp16.safetensors', 'wan2.1_t2v_1.3B_bf16.safetensors'] }),
    pending({ id: 'cogvideox-2b', name: 'CogVideoX-2B', source: 'THUDM/CogVideoX-2b', licence: 'Apache-2.0', modality: 'video',
      filenames: ['cogvideox-2b.safetensors'], note: 'Only the 2B is Apache; the 5B is not.' }),
    pending({ id: 'mochi-1', name: 'Mochi-1', source: 'genmo/mochi-1-preview', licence: 'Apache-2.0', modality: 'video',
      filenames: ['mochi_preview_bf16.safetensors', 'mochi_preview_fp8_scaled.safetensors'] }),
    pending({ id: 'triposr', name: 'TripoSR', source: 'stabilityai/TripoSR', licence: 'MIT', modality: '3d',
      filenames: ['triposr.ckpt', 'model.ckpt'] }),
    pending({ id: 'trellis-image-large', name: 'TRELLIS-image-large', source: 'microsoft/TRELLIS-image-large', licence: 'MIT', modality: '3d',
      filenames: ['trellis-image-large.safetensors'] }),
  ],
}) as MediaWeightsManifest;

export function isPinned(entry: MediaWeightManifestEntry): boolean {
  return /^[a-f0-9]{64}$/.test(entry.sha256) && typeof entry.bytes === 'number' && Number.isInteger(entry.bytes) && entry.bytes > 0;
}

/** Structural validation. A malformed entry is dropped with a reason, never half-trusted. */
export function validateManifestEntry(entry: unknown): { ok: true; entry: MediaWeightManifestEntry } | { ok: false; reason: string } {
  if (!entry || typeof entry !== 'object') return { ok: false, reason: 'entry is not an object' };
  const e = entry as Record<string, unknown>;
  for (const k of ['id', 'name', 'source', 'licence'] as const) if (typeof e[k] !== 'string' || !String(e[k]).trim()) return { ok: false, reason: `${k} must be a non-empty string` };
  if (typeof e.sha256 !== 'string' || !(e.sha256 === PENDING_PIN || /^[a-f0-9]{64}$/.test(e.sha256))) return { ok: false, reason: `sha256 must be 64 lower-case hex chars or ${PENDING_PIN}` };
  if (e.sha256 !== PENDING_PIN && !(typeof e.bytes === 'number' && Number.isInteger(e.bytes) && e.bytes > 0)) return { ok: false, reason: 'a pinned entry must carry its exact byte length' };
  if (!['image', 'video', '3d'].includes(String(e.modality))) return { ok: false, reason: 'modality must be image|video|3d' };
  if (!Array.isArray(e.filenames) || e.filenames.some((f) => typeof f !== 'string' || !f.trim())) return { ok: false, reason: 'filenames must be a string array' };
  return { ok: true, entry: { id: String(e.id), name: String(e.name), source: String(e.source), licence: String(e.licence), sha256: String(e.sha256), bytes: e.sha256 === PENDING_PIN ? null : Number(e.bytes), modality: e.modality as MediaWeightModality, filenames: (e.filenames as string[]).map(String), ...(typeof e.note === 'string' ? { note: e.note } : {}) } };
}

/**
 * The effective manifest: the seed, overridden by id with the operator's pinned file (JSON with the same
 * schema) when SOLOMON_MEDIA_WEIGHTS_MANIFEST points at one. Unreadable/invalid operator input is
 * reported, never silently merged.
 */
export function loadMediaWeightsManifest(env: NodeJS.ProcessEnv = process.env): { manifest: MediaWeightsManifest; warnings: string[] } {
  const warnings: string[] = [];
  const byId = new Map(SEED_MEDIA_WEIGHTS_MANIFEST.entries.map((e) => [e.id, e] as const));
  const path = String(env[MEDIA_WEIGHTS_MANIFEST_ENV] ?? '').trim();
  if (path) {
    if (!existsSync(path)) warnings.push(`operator manifest ${path} not found — seed only (all PENDING_PIN)`);
    else {
      try {
        const raw = JSON.parse(readFileSync(path, 'utf8')) as { schemaVersion?: unknown; entries?: unknown };
        if (raw.schemaVersion !== MEDIA_WEIGHTS_MANIFEST_SCHEMA || !Array.isArray(raw.entries)) warnings.push(`operator manifest ${path} has the wrong schema — ignored`);
        else for (const candidate of raw.entries) {
          const v = validateManifestEntry(candidate);
          if (v.ok) byId.set(v.entry.id, v.entry);
          else warnings.push(`operator manifest entry dropped: ${v.reason}`);
        }
      } catch (error) {
        warnings.push(`operator manifest ${path} unreadable: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return { manifest: { schemaVersion: MEDIA_WEIGHTS_MANIFEST_SCHEMA, entries: [...byId.values()] }, warnings };
}

/** Find the entry for an on-disk file (by basename) or a manifest id. */
export function findManifestEntry(manifest: MediaWeightsManifest, fileOrId: string): MediaWeightManifestEntry | null {
  const key = basename(String(fileOrId)).toLowerCase();
  return manifest.entries.find((e) => e.id.toLowerCase() === key || e.filenames.some((f) => f.toLowerCase() === key)) ?? null;
}

export type PinVerificationStatus = 'VERIFIED' | 'UNPINNED' | 'MISSING_FILE' | 'SIZE_MISMATCH' | 'HASH_MISMATCH';

export interface PinVerification {
  ok: boolean;
  status: PinVerificationStatus;
  entryId: string;
  expectedSha256: string;
  actualSha256: string | null;
  expectedBytes: number | null;
  actualBytes: number | null;
  reason: string;
}

function preHashCheck(entry: MediaWeightManifestEntry, filePath: string): PinVerification | { size: number } {
  const base = { entryId: entry.id, expectedSha256: entry.sha256, expectedBytes: entry.bytes, actualSha256: null };
  if (!isPinned(entry)) return { ...base, ok: false, status: 'UNPINNED', actualBytes: null, reason: `${entry.name} is ${PENDING_PIN}: no reviewed sha256 is recorded, so its bytes cannot be proven to be the licence-cleared artefact. Pin it before it may load.` };
  if (!existsSync(filePath)) return { ...base, ok: false, status: 'MISSING_FILE', actualBytes: null, reason: `weight file ${filePath} does not exist` };
  const size = statSync(filePath).size;
  // Size first: a wrong-size file is refused without spending a multi-GB hash on it.
  if (size !== entry.bytes) return { ...base, ok: false, status: 'SIZE_MISMATCH', actualBytes: size, reason: `${basename(filePath)} is ${size} bytes; ${entry.name} is pinned at ${entry.bytes}` };
  return { size };
}

function finish(entry: MediaWeightManifestEntry, filePath: string, size: number, actual: string): PinVerification {
  const ok = actual === entry.sha256;
  return {
    ok, status: ok ? 'VERIFIED' : 'HASH_MISMATCH', entryId: entry.id, expectedSha256: entry.sha256, actualSha256: actual,
    expectedBytes: entry.bytes, actualBytes: size,
    reason: ok ? `${basename(filePath)} matches the pinned ${entry.name} (sha256 ${actual.slice(0, 12)}…)` : `${basename(filePath)} sha256 ${actual.slice(0, 12)}… does not match the pinned ${entry.name} (${entry.sha256.slice(0, 12)}…) — refused`,
  };
}

// ── DIGEST CACHE (shared by the async and sync verifiers) ─────────────────────────────────────────────
// A pinned weight is multi-GB (a FLUX.1 set is ~10–17GB across four files). Re-streaming it on every render
// or capability poll re-reads all of it from disk, outside any admission. The digest is therefore cached by the
// file's identity AND its change stamps — (path, inode, size, mtime, ctime) — so any rewrite, truncation,
// in-place edit or rename-over invalidates it (ctime moves on every inode change and cannot be set back by a
// caller). A digest is only cached when the file's stamps were identical before and after the hash, so a file
// modified WHILE it was being read is never cached as the digest of its final bytes.
//
// RACY STAMPS (git's "racily clean" rule): a timestamp only moves when the clock ticks, and a filesystem's tick
// can be coarse (a kernel jiffy; 2s on FAT/exFAT volumes an operator may keep weights on). A file changed within
// that tick of being hashed could change AGAIN, same size, without its stamps moving — so a digest is cached only
// when the file was last changed more than PINNED_DIGEST_RACY_MS before the hash started. Otherwise it is simply
// re-hashed next time: the cache may cost a re-read, it never vouches for bytes it did not see.
export const PINNED_DIGEST_RACY_MS = 2_000;
const MAX_DIGEST_CACHE = 256;
const digestCache = new Map<string, string>();
const hashStats = { streamed: 0, cacheHits: 0 };

function fileStamp(filePath: string): { key: string; changedMs: number } | null {
  try {
    const st = statSync(filePath);
    return { key: `${filePath}|${st.ino}|${st.size}|${st.mtimeMs}|${st.ctimeMs}`, changedMs: Math.max(st.mtimeMs, st.ctimeMs) };
  } catch {
    return null;
  }
}

function rememberDigest(before: { key: string; changedMs: number } | null, filePath: string, digest: string, hashStartedMs: number): void {
  if (!before || fileStamp(filePath)?.key !== before.key) return;
  if (hashStartedMs - before.changedMs <= PINNED_DIGEST_RACY_MS) return;
  digestCache.set(before.key, digest);
  while (digestCache.size > MAX_DIGEST_CACHE) digestCache.delete(digestCache.keys().next().value as string);
}

/** How many full streamed hashes vs cache hits the verifiers have done — the cost is observable, not assumed. */
export function pinnedWeightHashStats(): { streamed: number; cacheHits: number } {
  return { ...hashStats };
}

/** Test seam. */
export function __resetPinnedWeightDigestCache(): void {
  digestCache.clear(); hashStats.streamed = 0; hashStats.cacheHits = 0;
}

/** Stream the file's sha256 (bounded memory) and compare with the pin. Never throws on a bad file. */
export async function verifyPinnedWeight(entry: MediaWeightManifestEntry, filePath: string): Promise<PinVerification> {
  const pre = preHashCheck(entry, filePath);
  if ('status' in pre) return pre;
  const stamp = fileStamp(filePath);
  const cached = stamp ? digestCache.get(stamp.key) : undefined;
  if (cached) { hashStats.cacheHits += 1; return finish(entry, filePath, pre.size, cached); }
  const hashStartedMs = Date.now();
  const hash = createHash('sha256');
  try {
    await new Promise<void>((done, fail) => {
      const stream = createReadStream(filePath, { highWaterMark: 4 * 1024 * 1024 });
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('error', fail);
      stream.on('end', done);
    });
  } catch (error) {
    return { ok: false, status: 'MISSING_FILE', entryId: entry.id, expectedSha256: entry.sha256, actualSha256: null, expectedBytes: entry.bytes, actualBytes: pre.size, reason: `weight file unreadable: ${error instanceof Error ? error.message : String(error)}` };
  }
  hashStats.streamed += 1;
  const digest = hash.digest('hex');
  rememberDigest(stamp, filePath, digest, hashStartedMs);
  return finish(entry, filePath, pre.size, digest);
}

// Sync variant for synchronous capability probes (resolveComfyUiCapability). Chunked reads keep memory
// bounded; the digest cache above is shared, so a capability poll does not re-hash gigabytes either.
export function verifyPinnedWeightSync(entry: MediaWeightManifestEntry, filePath: string): PinVerification {
  const pre = preHashCheck(entry, filePath);
  if ('status' in pre) return pre;
  const stamp = fileStamp(filePath);
  let digest = stamp ? digestCache.get(stamp.key) : undefined;
  if (digest) hashStats.cacheHits += 1;
  if (!digest) {
    const hashStartedMs = Date.now();
    const hash = createHash('sha256');
    const buf = Buffer.allocUnsafe(4 * 1024 * 1024);
    let fd: number | null = null;
    try {
      fd = openSync(filePath, 'r');
      for (;;) {
        const n = readSync(fd, buf, 0, buf.length, null);
        if (n <= 0) break;
        hash.update(buf.subarray(0, n));
      }
    } catch (error) {
      return { ok: false, status: 'MISSING_FILE', entryId: entry.id, expectedSha256: entry.sha256, actualSha256: null, expectedBytes: entry.bytes, actualBytes: pre.size, reason: `weight file unreadable: ${error instanceof Error ? error.message : String(error)}` };
    } finally {
      if (fd !== null) closeSync(fd);
    }
    digest = hash.digest('hex');
    hashStats.streamed += 1;
    rememberDigest(stamp, filePath, digest, hashStartedMs);
  }
  return finish(entry, filePath, pre.size, digest);
}

/** Operator tooling: compute the pin (sha256 + bytes) for a file the operator has reviewed. */
export async function computeWeightPin(filePath: string): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash('sha256');
  await new Promise<void>((done, fail) => {
    const stream = createReadStream(filePath, { highWaterMark: 4 * 1024 * 1024 });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', fail);
    stream.on('end', done);
  });
  return { sha256: hash.digest('hex'), bytes: statSync(filePath).size };
}

export type PinnedGateStage = 'MANIFEST' | 'PIN' | 'HASH' | 'LICENCE' | 'ALLOWED';

export interface PinnedWeightGateResult {
  allowed: boolean;
  /** Where the decision was made — the first stage that refused, or ALLOWED. */
  stage: PinnedGateStage;
  entry: MediaWeightManifestEntry | null;
  verification: PinVerification | null;
  licence: MediaWeightVerdict | null;
  policyExclusion?: string;
  reason: string;
}

export interface PinnedGateOptions {
  manifest?: MediaWeightsManifest;
  acknowledgedConditions?: boolean;
}

function licenceStage(entry: MediaWeightManifestEntry, verification: PinVerification, opts: PinnedGateOptions): PinnedWeightGateResult {
  const gate = gateMediaWeightForCommercialUse({ id: entry.id, name: entry.name, source: entry.source, licence: entry.licence }, { acknowledgedConditions: opts.acknowledgedConditions });
  if (!gate.allowed) {
    return { allowed: false, stage: 'LICENCE', entry, verification, licence: gate.verdict, ...(gate.policyExclusion ? { policyExclusion: gate.policyExclusion } : {}),
      reason: gate.policyExclusion ? `refused by policy: ${gate.policyExclusion}` : gate.verdict.reason };
  }
  return { allowed: true, stage: 'ALLOWED', entry, verification, licence: gate.verdict, reason: `${verification.reason}; ${gate.verdict.reason}` };
}

function preVerify(fileOrId: string, opts: PinnedGateOptions): PinnedWeightGateResult | MediaWeightManifestEntry {
  const manifest = opts.manifest ?? loadMediaWeightsManifest().manifest;
  const entry = findManifestEntry(manifest, fileOrId);
  if (!entry) {
    return { allowed: false, stage: 'MANIFEST', entry: null, verification: null, licence: null,
      reason: `${basename(fileOrId)} is not in the media-weights manifest — an unpinned weight is refused (its bytes were never reviewed). Add and pin it to allow it.` };
  }
  // A policy exclusion refuses before any hashing — an excluded weight should never cost a hash.
  const early = gateMediaWeightForCommercialUse({ id: entry.id, name: entry.name, source: entry.source, licence: entry.licence });
  if (early.policyExclusion) {
    return { allowed: false, stage: 'LICENCE', entry, verification: null, licence: early.verdict, policyExclusion: early.policyExclusion, reason: `refused by policy: ${early.policyExclusion}` };
  }
  if (!isPinned(entry)) {
    return { allowed: false, stage: 'PIN', entry, verification: null, licence: null,
      reason: `${entry.name} is ${PENDING_PIN} in the manifest — refused until an operator records the reviewed file's sha256 and byte length.` };
  }
  return entry;
}

/**
 * The CHEAP part of the gate — manifest, policy exclusion, pin — with no bytes read. Returns the refusal, or
 * null when the only remaining stages are the streamed hash and the licence. For a caller that must not spend
 * a multi-GB hash when it already knows it cannot run (e.g. the FLUX lane with no sd.cpp binary).
 */
export function pinnedMediaWeightPreHashRefusal(filePath: string, opts: PinnedGateOptions = {}): PinnedWeightGateResult | null {
  const pre = preVerify(filePath, opts);
  return 'allowed' in pre ? pre : null;
}

/**
 * The full gate: manifest → pin → streamed hash → licence (media-weights-licence-gate). Every weight that
 * reaches the licence gate through here is the exact file that was reviewed.
 */
export async function gatePinnedMediaWeight(filePath: string, opts: PinnedGateOptions = {}): Promise<PinnedWeightGateResult> {
  const pre = preVerify(filePath, opts);
  if ('allowed' in pre) return pre;
  const verification = await verifyPinnedWeight(pre, filePath);
  if (!verification.ok) return { allowed: false, stage: 'HASH', entry: pre, verification, licence: null, reason: verification.reason };
  return licenceStage(pre, verification, opts);
}

/** Synchronous twin of gatePinnedMediaWeight for sync capability probes. */
export function gatePinnedMediaWeightSync(filePath: string, opts: PinnedGateOptions = {}): PinnedWeightGateResult {
  const pre = preVerify(filePath, opts);
  if ('allowed' in pre) return pre;
  const verification = verifyPinnedWeightSync(pre, filePath);
  if (!verification.ok) return { allowed: false, stage: 'HASH', entry: pre, verification, licence: null, reason: verification.reason };
  return licenceStage(pre, verification, opts);
}
