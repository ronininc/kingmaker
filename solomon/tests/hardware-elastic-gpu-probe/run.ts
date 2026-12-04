import assert from 'node:assert/strict';
import { platform, arch, totalmem } from 'node:os';
import { probeGpu, gpuVramBytes } from '../../server/src/runtime/gpu-probe.js';
import { resolveLocalMediaTierFromGpu } from '../../server/src/runtime/titan-media-production.js';

// Item 5 proof — a REAL GPU/VRAM probe replaces the hardcoded MPS-or-NONE guess, and the
// true VRAM feeds the media-tier logic. NONE on this no-GPU sandbox is a valid REAL result
// (we do NOT fabricate a GPU). The CUDA / Apple branches are proven with injected device
// output so the parsing + tiering are exercised without needing that hardware present.

const GIB = 1024 ** 3;

// ── REAL probe on THIS host — reports whatever is genuinely here ──────────────
const real = probeGpu();
assert.ok(['MPS', 'CUDA', 'NONE'].includes(real.gpuKind), `real gpuKind must be a valid enum, got ${real.gpuKind}`);
assert.ok(['apple-metal', 'nvidia-smi', 'none'].includes(real.source), 'real probe must report an honest source');
assert.ok(Number.isFinite(real.gpuMemoryGb) && real.gpuMemoryGb >= 0, 'real VRAM must be a real number');
if (real.gpuKind === 'NONE') assert.equal(real.gpuMemoryGb, 0, 'NONE must report 0 VRAM, never a fabricated GPU');

// ── CUDA branch (injected nvidia-smi output — two 24GB GPUs) ──────────────────
const cuda = probeGpu({ platformName: 'linux', archName: 'x64', runNvidiaSmi: () => '24576\n24576\n' });
assert.equal(cuda.gpuKind, 'CUDA', 'nvidia-smi output must resolve to CUDA');
assert.equal(cuda.gpuMemoryGb, 48, `two 24GB GPUs → 48GB summed, got ${cuda.gpuMemoryGb}`);
assert.equal(cuda.source, 'nvidia-smi', 'CUDA VRAM must come from the real probe source');

// ── Apple Metal branch (injected darwin-arm64 + unified memory) ───────────────
const apple = probeGpu({ platformName: 'darwin', archName: 'arm64', totalMemBytes: 32 * GIB });
assert.equal(apple.gpuKind, 'MPS', 'darwin-arm64 must resolve to MPS (Metal)');
assert.equal(apple.gpuMemoryGb, 32, `Apple unified memory → 32GB, got ${apple.gpuMemoryGb}`);
assert.equal(apple.source, 'apple-metal', 'Apple lane must report apple-metal source');

// ── NONE branch (linux, nvidia-smi absent) ────────────────────────────────────
const none = probeGpu({ platformName: 'linux', archName: 'x64', runNvidiaSmi: () => { throw new Error('nvidia-smi: not found'); } });
assert.equal(none.gpuKind, 'NONE', 'no CUDA + not Apple → NONE');
assert.equal(none.gpuMemoryGb, 0, 'NONE VRAM is 0');

// ── The true VRAM feeds the media-tier logic (resolveMediaModelTier) ──────────
// A 48GB CUDA box unlocks the video-capable tier; a no-GPU host is honestly capped.
const cudaTier = resolveLocalMediaTierFromGpu(cuda, 16 * GIB);
assert.equal(cudaTier.tier, 'VIDEO_CAPABLE', `48GB CUDA VRAM must unlock VIDEO_CAPABLE, got ${cudaTier.tier}`);
assert.equal(cudaTier.videoCapable, true, 'CUDA box must be video-capable');
assert.equal(gpuVramBytes(cuda), 48 * GIB, 'media tier must size against the real VRAM bytes');

const noneTier = resolveLocalMediaTierFromGpu(none, 6 * GIB);
assert.equal(noneTier.tier, 'INSUFFICIENT', `no-GPU 6GB host must fall to INSUFFICIENT, got ${noneTier.tier}`);
assert.equal(noneTier.videoCapable, false, 'a no-GPU host is never video-capable');

const appleTier = resolveLocalMediaTierFromGpu(apple, 32 * GIB);
assert.ok(['HIGH', 'VIDEO_CAPABLE'].includes(appleTier.tier), `32GB Apple must reach a high tier, got ${appleTier.tier}`);

console.log('HARDWARE_ELASTIC_GPU_PROBE PASS');
console.log(`  REAL host (${platform()}/${arch()}, ${(totalmem() / GIB).toFixed(1)}GiB): gpuKind=${real.gpuKind} vram=${real.gpuMemoryGb}GB source=${real.source} — ${real.detail}`);
console.log(`  injected CUDA (2x24GB) → ${cuda.gpuKind}/${cuda.gpuMemoryGb}GB → media tier ${cudaTier.tier}`);
console.log(`  injected Apple (32GB)  → ${apple.gpuKind}/${apple.gpuMemoryGb}GB → media tier ${appleTier.tier}`);
console.log(`  injected NONE          → ${none.gpuKind}/${none.gpuMemoryGb}GB → media tier ${noneTier.tier}`);
