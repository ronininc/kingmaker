import assert from 'node:assert/strict';
import { pickBestGeneralModel } from '../../server/src/runtime/ollama-local-provider.js';
import { resolveDecisionModel } from '../../server/src/runtime/decision-reasoner.js';
import { resolveVisionModel } from '../../server/src/routes/vision-context.js';

// Item 1 proof — RAM-aware model selection for the LIVE lanes (general/voice), the
// decision-summary lane, and the vision lane. A bigger box (higher faked os.totalmem)
// must automatically pick a bigger model; a small box must keep the small/fast model.
// No markers, no comment scans — every assertion runs the REAL exported selectors with
// a faked host-memory value and Ollama's real on-disk sizes.

const GB = 1e9;
// A realistic install set spanning tiny → very large, with real-ish on-disk footprints.
const MODELS = ['qwen3:0.6b', 'qwen3:1.7b', 'qwen2.5:14b', 'llama3.1:70b'];
const SIZES: Record<string, number> = {
  'qwen3:0.6b': 0.5 * GB,
  'qwen3:1.7b': 1.1 * GB,
  'qwen2.5:14b': 9 * GB,
  'llama3.1:70b': 40 * GB,
};

// ── General / voice live lane ────────────────────────────────────────────────
const small = pickBestGeneralModel(MODELS, { hostMemoryGb: 8, sizes: SIZES });
const big = pickBestGeneralModel(MODELS, { hostMemoryGb: 128, sizes: SIZES });
const mid = pickBestGeneralModel(MODELS, { hostMemoryGb: 16, sizes: SIZES });

assert.equal(small, 'qwen3:0.6b', `8GB host must pick the small/fast model, got ${small}`);
assert.equal(big, 'llama3.1:70b', `128GB host must pick the largest fitting model, got ${big}`);
// 16GB budget = 12GB: the 14B (~10GB) fits, the 70B (~41GB) does not → largest that FITS.
assert.equal(mid, 'qwen2.5:14b', `16GB host must pick the largest model that fits (14B, not 70B), got ${mid}`);

// A model too large for the host is NEVER returned (would swap/crash the box).
const only70 = pickBestGeneralModel(['llama3.1:70b', 'qwen3:0.6b'], { hostMemoryGb: 8, sizes: SIZES });
assert.equal(only70, 'qwen3:0.6b', `8GB host must not select the 70B, got ${only70}`);
assert.equal(pickBestGeneralModel(['llama3.1:70b'], { hostMemoryGb: 8, sizes: SIZES }), null,
  'with no fitting model, refuse local loading so the governed fallback can decide');

// Big host still avoids blind non-chat models for the general lane: a coder model is
// larger but excluded; the largest general CHAT model wins.
const withCoder = pickBestGeneralModel(['qwen2.5-coder:32b', 'qwen2.5:14b', 'qwen3:0.6b'], {
  hostMemoryGb: 128,
  sizes: { 'qwen2.5-coder:32b': 20 * GB, 'qwen2.5:14b': 9 * GB, 'qwen3:0.6b': 0.5 * GB },
});
assert.equal(withCoder, 'qwen2.5:14b', `general lane must skip the coder model and pick the largest CHAT model, got ${withCoder}`);

// ── Decision-summary lane ────────────────────────────────────────────────────
const decSmall = resolveDecisionModel({ installed: MODELS, hostMemoryGb: 8, sizes: SIZES });
const decBig = resolveDecisionModel({ installed: MODELS, hostMemoryGb: 128, sizes: SIZES });
const decPin = resolveDecisionModel({ pin: 'qwen3:4b', installed: MODELS, hostMemoryGb: 8, sizes: SIZES });
assert.equal(decSmall, 'qwen3:1.7b', `8GB decision lane keeps the qwen3:1.7b floor, got ${decSmall}`);
assert.equal(decBig, 'llama3.1:70b', `128GB decision lane scales up to the largest fitting model, got ${decBig}`);
assert.equal(decPin, 'qwen3:4b', `env pin must always win, got ${decPin}`);

// ── Vision lane (must stay vision-capable, never a blind text model) ──────────
const visionInstall = ['qwen3.5:2b', 'llama3.2-vision:11b', 'llama3.1:70b'];
const visSizes: Record<string, number> = {
  'qwen3.5:2b': 1.5 * GB,
  'llama3.2-vision:11b': 7 * GB,
  'llama3.1:70b': 40 * GB, // a big TEXT model — must NOT be chosen for vision
};
const visSmall = resolveVisionModel({ installed: visionInstall, hostMemoryGb: 8, sizes: visSizes });
const visBig = resolveVisionModel({ installed: visionInstall, hostMemoryGb: 64, sizes: visSizes });
const visPin = resolveVisionModel({ pin: 'llava:34b', installed: visionInstall, hostMemoryGb: 8, sizes: visSizes });
assert.equal(visSmall, 'qwen3.5:2b', `8GB vision lane keeps the 2B floor, got ${visSmall}`);
assert.equal(visBig, 'llama3.2-vision:11b', `64GB vision lane scales up to the largest VISION model (not the 70B text model), got ${visBig}`);
assert.equal(visPin, 'llava:34b', `SOLOMON_VISION_MODEL pin must win, got ${visPin}`);

console.log('HARDWARE_ELASTIC_SELECTION PASS');
console.log(`  general  8GB → ${small} | 16GB → ${mid} | 128GB → ${big}`);
console.log(`  decision 8GB → ${decSmall} | 128GB → ${decBig} | pin → ${decPin}`);
console.log(`  vision   8GB → ${visSmall} | 64GB → ${visBig} | pin → ${visPin}`);
