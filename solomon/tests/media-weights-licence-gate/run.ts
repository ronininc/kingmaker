#!/usr/bin/env tsx
// Proves the media-weights licence gate: a sellable-output weight (FLUX-schnell/Wan/Mochi)
// clears, a non-commercial weight (FLUX-dev/SVD/CogVideoX-5B) is REFUSED even if mislabelled,
// restricted/revenue-cap weights need explicit acknowledgement, and an unverified weight fails closed.
import assert from 'node:assert/strict';
import { classifyMediaWeight, gateMediaWeightForCommercialUse } from '../../server/src/runtime/media-weights-licence-gate.js';

let passed = 0;
const ok = (label: string) => { console.log(`PASS ${label}`); passed += 1; };

// 1) FLUX.1-schnell (Apache) — clear, loads without acknowledgement.
{
  const w = { id: 'flux-schnell', name: 'FLUX.1-schnell', source: 'black-forest-labs/FLUX.1-schnell', licence: 'apache-2.0' };
  const v = classifyMediaWeight(w);
  assert.equal(v.class, 'COMMERCIAL_CLEAR');
  assert.ok(v.commercialUsable && !v.needsReview);
  assert.equal(gateMediaWeightForCommercialUse(w).allowed, true);
  ok('MWL-01 FLUX.1-schnell (Apache) clears for commercial output');
}

// 2) THE KEY CASE: FLUX.1-dev is non-commercial EVEN IF its licence field lies "apache".
{
  const w = { id: 'flux-dev', name: 'FLUX.1-dev', source: 'black-forest-labs/FLUX.1-dev', licence: 'apache-2.0' };
  const v = classifyMediaWeight(w);
  assert.equal(v.class, 'NON_COMMERCIAL_BLOCKS', 'registry must win over a mislabelled licence');
  assert.equal(gateMediaWeightForCommercialUse(w).allowed, false);
  ok('MWL-02 FLUX.1-dev refused even when its licence field falsely says apache (registry wins)');
}

// 3) Wan 2.2 + Mochi + CogVideoX-2B (Apache video) clear.
for (const [name, lic] of [['Wan 2.2', ''], ['Mochi-1', 'apache-2.0'], ['CogVideoX-2B', '']] as const) {
  const v = classifyMediaWeight({ id: name, name, licence: lic });
  assert.equal(v.class, 'COMMERCIAL_CLEAR', `${name} should be clear`);
}
ok('MWL-03 Wan 2.2 / Mochi-1 / CogVideoX-2B (Apache video) clear');

// 4) CogVideoX-5B is NOT Apache — refused (guards the 2B-vs-5B trap).
{
  const v = classifyMediaWeight({ id: 'cog5b', name: 'CogVideoX-5B', licence: '' });
  assert.equal(v.class, 'NON_COMMERCIAL_BLOCKS');
  assert.equal(gateMediaWeightForCommercialUse({ id: 'cog5b', name: 'CogVideoX-5B', licence: '' }).allowed, false);
  ok('MWL-04 CogVideoX-5B refused (only the 2B is Apache)');
}

// 5) LTX-Video (OpenRAIL) — restricted: refused WITHOUT acknowledgement, allowed WITH it.
{
  const w = { id: 'ltx', name: 'LTX-Video', licence: 'openrail-m' };
  const v = classifyMediaWeight(w);
  assert.equal(v.class, 'COMMERCIAL_RESTRICTED');
  assert.ok(v.commercialUsable && v.needsReview);
  assert.equal(gateMediaWeightForCommercialUse(w).allowed, false, 'restricted must not load silently');
  assert.equal(gateMediaWeightForCommercialUse(w, { acknowledgedConditions: true }).allowed, true);
  ok('MWL-05 LTX-Video (OpenRAIL) needs acknowledgement, then loads');
}

// 6) SD3.5 — revenue cap: needs review, carries the cap in the reason.
{
  const w = { id: 'sd35', name: 'SD3.5', licence: 'stability community', revenueCapUsd: 1_000_000 };
  const v = classifyMediaWeight(w);
  assert.equal(v.class, 'COMMERCIAL_REVENUE_CAP');
  assert.ok(v.needsReview && v.reason.includes('1,000,000'));
  assert.equal(gateMediaWeightForCommercialUse(w).allowed, false);
  ok('MWL-06 SD3.5 flagged revenue-capped, cap surfaced, not silently loaded');
}

// 7) Stable Video Diffusion — refused.
{
  const v = classifyMediaWeight({ id: 'svd', name: 'Stable Video Diffusion', licence: 'stabilityai non-commercial research community' });
  assert.equal(v.class, 'NON_COMMERCIAL_BLOCKS');
  ok('MWL-07 Stable Video Diffusion refused');
}

// 8) FAIL CLOSED: an unknown weight with an unrecognised licence is refused, not assumed.
{
  const w = { id: 'mystery', name: 'SomeNewModel-v9', licence: 'RandomLab Open Weights v1' };
  const v = classifyMediaWeight(w);
  assert.equal(v.class, 'UNKNOWN_BLOCKS');
  assert.equal(gateMediaWeightForCommercialUse(w).allowed, false);
  ok('MWL-08 unknown weight + unrecognised licence fails closed (refused pending review)');
}

// 9) A pure Apache string on an unknown model still clears via the fallback rule.
{
  const v = classifyMediaWeight({ id: 'x', name: 'UnlistedApacheModel', licence: 'Apache License 2.0' });
  assert.equal(v.class, 'COMMERCIAL_CLEAR');
  ok('MWL-09 unlisted model with an Apache licence string clears via fallback');
}

// 10) SkyReels-V2 is Skywork-licensed, not Apache: a Wan-named or "apache"-labelled repack must not clear
//     silently, and SkyReels-V1 (HunyuanVideo-based) stays refused.
{
  for (const w of [
    { id: 'sr2', name: 'SkyReels-V2-DF-1.3B-540P', source: 'Skywork/SkyReels-V2-DF-1.3B-540P', licence: 'skywork-license' },
    { id: 'sr2-repack', name: 'Wan2.1-SkyReels-V2-DF-1.3B-540P', licence: '' },
    { id: 'sr2-gguf', name: 'skyreels-v2-df-1.3b-540p-Q4_K_M.gguf', licence: 'apache-2.0' },
  ]) {
    const v = classifyMediaWeight(w);
    assert.equal(v.class, 'COMMERCIAL_RESTRICTED', `${w.name} must not clear as Apache`);
    assert.equal(gateMediaWeightForCommercialUse(w).allowed, false, 'restricted must not load silently');
    assert.equal(gateMediaWeightForCommercialUse(w, { acknowledgedConditions: true }).allowed, true);
  }
  assert.equal(gateMediaWeightForCommercialUse({ id: 'sr1', name: 'SkyReels-V1-Hunyuan-T2V', licence: '' }, { acknowledgedConditions: true }).allowed, false);
  ok('MWL-10 SkyReels-V2 is restricted (Skywork licence) even when named Wan2.1 or labelled apache; V1 stays refused');
}

console.log(`MEDIA-WEIGHTS LICENCE GATE: ${passed}/10 PASSED`);
if (passed !== 10) process.exit(1);
