// SHADER ASSET SEED — vetted, self-contained WGSL post effects, now UNIFORM-DRIVEN so they're dialable
// (Task 2). Each declares a `struct P { … }` uniform bound at @group(0)@binding(0); the compositor sets
// those fields (defaults from `params`, or per-effect overrides). Resolution stays a build-time token
// (__W__/__H__). Inline entry (raw source, no build-time imports); all authored-by-solomon (permissive).

import { registerShaderAsset, type RegisterShaderAssetInput } from './shader-asset-store.js';

/** Build a fullscreen OVERLAY effect WGSL with a uniform struct `p`, `uv`, and a body. */
const fx = (fields: string, body: string, helpers = ''): string =>
  `${helpers}struct P { ${fields} }\n@group(0) @binding(0) var<uniform> p: P;\n@fragment fn main(@builtin(position) pos: vec4f) -> @location(0) vec4f {\n  let uv = pos.xy / vec2f(__W__, __H__);\n${body}\n}`;

/** Build a source-sampling POST effect WGSL: binds the base frame as `src` (texture_2d) + `samp`
 *  (sampler) so the body can `textureSample(src, samp, uv ± off)`; `texel` = one pixel in uv space. */
const pfx = (fields: string, body: string, helpers = ''): string =>
  `${helpers}@group(0) @binding(0) var src: texture_2d<f32>;\n@group(0) @binding(1) var samp: sampler;\nstruct P { ${fields} }\n@group(0) @binding(2) var<uniform> p: P;\n@fragment fn main(@builtin(position) pos: vec4f) -> @location(0) vec4f {\n  let uv = pos.xy / vec2f(__W__, __H__);\n  let texel = vec2f(1.0 / __W__, 1.0 / __H__);\n${body}\n}`;

export const BASE_SHADER_ASSETS: RegisterShaderAssetInput[] = [
  {
    id: 'fx-vignette', name: 'Vignette', category: 'vignette', capability: 'vignette', blend: 'multiply', mode: 'overlay',
    provenance: 'authored', license: 'authored-by-solomon', tags: ['cinematic', 'edge'],
    params: [
      { name: 'edge', purpose: 'brightness multiplier at the frame edge (lower = darker)', default: 0.32, min: 0, max: 1 },
      { name: 'feather', purpose: 'radius where the darkening begins (0..1)', default: 0.85, min: 0.2, max: 1.2 },
    ],
    wgsl: fx('edge: f32, feather: f32', '  let d = distance(uv, vec2f(0.5, 0.5));\n  let v = smoothstep(p.feather, 0.3, d);\n  return vec4f(vec3f(mix(p.edge, 1.0, v)), 1.0);'),
  },
  {
    id: 'fx-scanlines', name: 'Scanlines', category: 'scanlines', capability: 'scanlines', blend: 'multiply', mode: 'overlay',
    provenance: 'authored', license: 'authored-by-solomon', tags: ['crt', 'retro'],
    params: [{ name: 'depth', purpose: 'darkness of the dim scanline (1 = off, 0 = black)', default: 0.78, min: 0, max: 1 }],
    wgsl: fx('depth: f32', '  let line = p.depth + (1.0 - p.depth) * step(0.5, fract(pos.y * 0.5));\n  return vec4f(vec3f(line), 1.0);'),
  },
  {
    id: 'fx-glow', name: 'Soft glow', category: 'glow', capability: 'glow', blend: 'screen', mode: 'overlay',
    provenance: 'authored', license: 'authored-by-solomon', tags: ['bloom', 'light'],
    params: [
      { name: 'intensity', purpose: 'glow brightness added at the focus', default: 0.42, min: 0, max: 1 },
      { name: 'radius', purpose: 'glow spread (larger = wider)', default: 0.8, min: 0.2, max: 1.5 },
    ],
    wgsl: fx('intensity: f32, radius: f32', '  let d = distance(uv, vec2f(0.5, 0.42));\n  let g = smoothstep(p.radius, 0.0, d) * p.intensity;\n  return vec4f(vec3f(g), 1.0);'),
  },
  {
    id: 'fx-grade-teal-orange', name: 'Teal–orange grade', category: 'grade', capability: 'color-grade', blend: 'multiply', mode: 'overlay',
    provenance: 'authored', license: 'authored-by-solomon', tags: ['cinematic', 'duotone'],
    params: [{ name: 'amount', purpose: 'grade strength (0 = neutral, 1 = full warm→cool)', default: 1.0, min: 0, max: 1 }],
    wgsl: fx('amount: f32', '  let warm = vec3f(1.0, 0.88, 0.72);\n  let cool = vec3f(0.74, 0.86, 1.0);\n  let g = mix(warm, cool, clamp(uv.y, 0.0, 1.0));\n  return vec4f(mix(vec3f(1.0), g, clamp(p.amount, 0.0, 1.0)), 1.0);'),
  },
  {
    id: 'fx-film-grain', name: 'Film grain', category: 'grain', capability: 'film-grain', blend: 'over', mode: 'overlay',
    provenance: 'authored', license: 'authored-by-solomon', tags: ['texture', 'analog'],
    params: [{ name: 'amount', purpose: 'grain opacity (0 = off)', default: 0.1, min: 0, max: 0.5 }],
    wgsl: fx('amount: f32', '  let n = hash(pos.xy);\n  return vec4f(vec3f(n), p.amount);',
      'fn hash(q: vec2f) -> f32 { return fract(sin(dot(q, vec2f(127.1, 311.7))) * 43758.5453); }\n'),
  },
  // ── SOURCE-SAMPLING POST EFFECTS (mode:'post') — read the base frame as a texture and replace it. ──
  {
    id: 'fx-chromatic-aberration', name: 'Chromatic aberration', category: 'aberration', capability: 'chromatic-aberration', blend: 'over', mode: 'post',
    provenance: 'authored', license: 'authored-by-solomon', tags: ['lens', 'fringe', 'cinematic'],
    params: [{ name: 'amount', purpose: 'RGB split strength, grows toward the frame edge', default: 0.15, min: 0, max: 1 }],
    wgsl: pfx('amount: f32',
      '  let dir = uv - vec2f(0.5, 0.5);\n  let off = dir * length(dir) * p.amount;\n  let r = textureSample(src, samp, uv + off).r;\n  let g = textureSample(src, samp, uv).g;\n  let b = textureSample(src, samp, uv - off).b;\n  let a = textureSample(src, samp, uv).a;\n  return vec4f(r, g, b, a);'),
  },
  {
    id: 'fx-gaussian-blur', name: 'Gaussian blur', category: 'blur', capability: 'blur', blend: 'over', mode: 'post',
    provenance: 'authored', license: 'authored-by-solomon', tags: ['soften', 'bloom-base'],
    params: [
      { name: 'radius', purpose: 'blur spread in pixels (tap offset multiplier)', default: 2.0, min: 0.5, max: 8 },
      { name: 'strength', purpose: 'blend with the sharp original (0 = off, 1 = full blur)', default: 1.0, min: 0, max: 1 },
    ],
    wgsl: pfx('radius: f32, strength: f32',
      '  var sum = vec4f(0.0);\n  var wsum = 0.0;\n  for (var j = -2; j <= 2; j = j + 1) {\n    for (var i = -2; i <= 2; i = i + 1) {\n      let w = exp(-f32(i * i + j * j) * 0.35);\n      sum = sum + textureSample(src, samp, uv + vec2f(f32(i), f32(j)) * texel * p.radius) * w;\n      wsum = wsum + w;\n    }\n  }\n  let blurred = sum / wsum;\n  let orig = textureSample(src, samp, uv);\n  return mix(orig, blurred, clamp(p.strength, 0.0, 1.0));'),
  },
  {
    id: 'fx-depth-of-field', name: 'Radial depth of field', category: 'depth-of-field', capability: 'depth-of-field', blend: 'over', mode: 'post',
    provenance: 'authored', license: 'authored-by-solomon', tags: ['dof', 'focus', 'tilt-shift'],
    params: [
      { name: 'focusX', purpose: 'in-focus centre X (0..1)', default: 0.5, min: 0, max: 1 },
      { name: 'focusY', purpose: 'in-focus centre Y (0..1)', default: 0.55, min: 0, max: 1 },
      { name: 'focusRadius', purpose: 'radius kept sharp around the focus', default: 0.18, min: 0, max: 0.8 },
      { name: 'falloff', purpose: 'how quickly blur ramps past the focus', default: 0.35, min: 0.05, max: 1 },
      { name: 'strength', purpose: 'maximum blur at the edges', default: 1.0, min: 0, max: 1 },
    ],
    wgsl: pfx('focusX: f32, focusY: f32, focusRadius: f32, falloff: f32, strength: f32',
      '  let fd = distance(uv, vec2f(p.focusX, p.focusY));\n  let amt = smoothstep(p.focusRadius, p.focusRadius + p.falloff, fd) * p.strength;\n  var sum = vec4f(0.0);\n  var wsum = 0.0;\n  for (var j = -2; j <= 2; j = j + 1) {\n    for (var i = -2; i <= 2; i = i + 1) {\n      let w = exp(-f32(i * i + j * j) * 0.35);\n      sum = sum + textureSample(src, samp, uv + vec2f(f32(i), f32(j)) * texel * amt * 4.0) * w;\n      wsum = wsum + w;\n    }\n  }\n  let blurred = sum / wsum;\n  let orig = textureSample(src, samp, uv);\n  return mix(orig, blurred, amt);'),
  },
  {
    id: 'fx-tonemap-aces', name: 'ACES filmic tonemap', category: 'tonemap', capability: 'tonemap', blend: 'over', mode: 'post',
    provenance: 'authored', license: 'authored-by-solomon', tags: ['filmic', 'highlight-rolloff', 'cinematic'],
    params: [
      { name: 'exposure', purpose: 'linear exposure before the tone curve', default: 1.0, min: 0.2, max: 3 },
      { name: 'amount', purpose: 'blend the tonemapped result with the original', default: 1.0, min: 0, max: 1 },
    ],
    // Narkowicz ACES filmic approximation (well-known closed-form fit, not ported code).
    wgsl: pfx('exposure: f32, amount: f32',
      '  let col = textureSample(src, samp, uv);\n  let mapped = aces(col.rgb * p.exposure);\n  return vec4f(mix(col.rgb, mapped, clamp(p.amount, 0.0, 1.0)), col.a);',
      'fn aces(x: vec3f) -> vec3f { let a = 2.51; let b = 0.03; let c = 2.43; let d = 0.59; let e = 0.14; return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3f(0.0), vec3f(1.0)); }\n'),
  },
  {
    id: 'fx-color-correct', name: 'Exposure / contrast / saturation', category: 'grade', capability: 'color-correct', blend: 'over', mode: 'post',
    provenance: 'authored', license: 'authored-by-solomon', tags: ['grade', 'primary'],
    params: [
      { name: 'exposure', purpose: 'linear brightness multiplier', default: 1.0, min: 0.2, max: 3 },
      { name: 'contrast', purpose: 'contrast around mid-grey (1 = neutral)', default: 1.06, min: 0.5, max: 2 },
      { name: 'saturation', purpose: 'colour saturation (1 = neutral, 0 = grey)', default: 1.12, min: 0, max: 2 },
    ],
    wgsl: pfx('exposure: f32, contrast: f32, saturation: f32',
      '  let col = textureSample(src, samp, uv);\n  var c = col.rgb * p.exposure;\n  c = (c - vec3f(0.5)) * p.contrast + vec3f(0.5);\n  let luma = dot(c, vec3f(0.299, 0.587, 0.114));\n  c = mix(vec3f(luma), c, p.saturation);\n  return vec4f(clamp(c, vec3f(0.0), vec3f(1.0)), col.a);'),
  },
  {
    id: 'fx-sharpen', name: 'Unsharp mask', category: 'sharpen', capability: 'sharpen', blend: 'over', mode: 'post',
    provenance: 'authored', license: 'authored-by-solomon', tags: ['detail', 'crisp', 'upscale-recover'],
    params: [{ name: 'amount', purpose: 'edge enhancement strength', default: 0.5, min: 0, max: 2 }],
    wgsl: pfx('amount: f32',
      '  let c = textureSample(src, samp, uv).rgb;\n  let n = textureSample(src, samp, uv + vec2f(texel.x, 0.0)).rgb\n        + textureSample(src, samp, uv - vec2f(texel.x, 0.0)).rgb\n        + textureSample(src, samp, uv + vec2f(0.0, texel.y)).rgb\n        + textureSample(src, samp, uv - vec2f(0.0, texel.y)).rgb;\n  let sharp = c + (c * 4.0 - n) * p.amount;\n  let a = textureSample(src, samp, uv).a;\n  return vec4f(clamp(sharp, vec3f(0.0), vec3f(1.0)), a);'),
  },
];

export function seedBaseShaderAssets(now: number = Date.now()): { registered: number; refused: number } {
  let registered = 0, refused = 0;
  for (const a of BASE_SHADER_ASSETS) { const r = registerShaderAsset({ ...a, createdAt: now }); if (r.stored) registered += 1; else refused += 1; }
  return { registered, refused };
}

export const BASE_SHADER_ASSET_COUNT = BASE_SHADER_ASSETS.length;
