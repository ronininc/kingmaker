// How much detail there is, at which sizes, in which directions and how it repeats. A wall of bricks and a photo of another wall
// of bricks never line up dot by dot, so grain, cracks and joints are compared by their amount, size, direction and rhythm, not
// by their place.
const lin = Float64Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
const clamp = (x) => Math.max(0, Math.min(1, x)), known = new WeakMap(), NOISE = 0.004;
/** Sizes compared, in dots: from the finest grain up to an eighth of a small picture. */
export const SIZES = [2, 4, 8, 16];
/** Directions told apart, over half a turn. */
export const WAYS = 12;
const STEPS = [[1, 0], [1, 1], [0, 1], [-1, 1]], FAR = [2, 4, 7];

function softer(L, w, h, r) {
  let a = L;
  for (let pass = 0; pass < 2; pass += 1) {
    const x = new Float64Array(w * h), y = new Float64Array(w * h), n = 2 * r + 1;
    for (let j = 0; j < h; j += 1) {
      let s = 0; const row = j * w; for (let i = -r; i <= r; i += 1) s += a[row + Math.max(0, Math.min(w - 1, i))];
      for (let i = 0; i < w; i += 1) { x[row + i] = s / n; s += a[row + Math.min(w - 1, i + r + 1)] - a[row + Math.max(0, i - r)]; }
    }
    for (let i = 0; i < w; i += 1) {
      let s = 0; for (let j = -r; j <= r; j += 1) s += x[Math.max(0, Math.min(h - 1, j)) * w + i];
      for (let j = 0; j < h; j += 1) { y[j * w + i] = s / n; s += x[Math.min(h - 1, j + r + 1) * w + i] - x[Math.max(0, j - r) * w + i]; }
    }
    a = y;
  }
  return a;
}
/** Every dot of a picture as light and two colour numbers (OKLab), and for every size how light changes there. */
function layersOf(im) {
  if (known.has(im)) return known.get(im);
  const { w, h, d } = im, L = new Float64Array(w * h), A = new Float64Array(w * h), B = new Float64Array(w * h);
  for (let i = 0; i < L.length; i += 1) {
    const r = lin[d[i * 3]], g = lin[d[i * 3 + 1]], b = lin[d[i * 3 + 2]];
    const l = Math.cbrt(0.4122 * r + 0.5363 * g + 0.0515 * b), m = Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * b), s = Math.cbrt(0.0883 * r + 0.2817 * g + 0.63 * b);
    L[i] = 0.2105 * l + 0.7936 * m - 0.0041 * s; A[i] = 1.978 * l - 2.4286 * m + 0.4506 * s; B[i] = 0.0259 * l + 0.7828 * m - 0.8087 * s;
  }
  const bands = []; let g = L;
  for (const size of SIZES) {
    const s = size / 2, next = softer(g, w, h, s), across = new Float32Array(w * h), down = new Float32Array(w * h), band = new Float32Array(w * h);
    for (let y = 0; y < h; y += 1) {
      const t = Math.max(0, y - s) * w, b = Math.min(h - 1, y + s) * w;
      for (let x = 0; x < w; x += 1) { const i = y * w + x; across[i] = g[y * w + Math.min(w - 1, x + s)] - g[y * w + Math.max(0, x - s)]; down[i] = g[b + x] - g[t + x]; band[i] = g[i] - next[i]; }
    }
    bands.push({ size, across, down, band }); g = next;
  }
  const out = { L, A, B, bands }; known.set(im, out); return out;
}
const same = () => true;
/** The look of one part of a picture, as a short list of numbers. `inside(x, y)` says which dots belong to it. */
export function look(im, inside = same) {
  const { w, h, d } = im, all = layersOf(im), own = new Uint8Array(w * h), c = [0, 0, 0], lab = [0, 0, 0, 0, 0]; let n = 0;
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    if (!inside(x, y)) continue; const i = y * w + x; own[i] = 1; n += 1;
    for (let k = 0; k < 3; k += 1) c[k] += d[i * 3 + k]; lab[0] += all.L[i]; lab[1] += all.A[i]; lab[2] += all.B[i]; lab[3] += all.A[i] ** 2; lab[4] += all.B[i] ** 2;
  }
  if (!n) return null; const mean = lab.map((v) => v / n), spread = Math.sqrt(Math.max(0, mean[3] - mean[1] ** 2) + Math.max(0, mean[4] - mean[2] ** 2));
  const e = [], ways = [], lean = [], peak = [], beat = [];
  for (const { size, across, down, band } of all.bands) {
    const bins = new Float64Array(WAYS), beats = new Float64Array(STEPS.length * FAR.length), count = new Float64Array(beats.length); let sum = 0, up = 0, low = 0, flat = 0;
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const i = y * w + x; if (!own[i]) continue; const a = across[i], b = down[i], m = Math.hypot(a, b), v = band[i]; sum += m; flat += Math.abs(v); if (v > 0) up += v * v; else low += v * v;
      if (m > 1e-6) { let t = (Math.atan2(b, a) / Math.PI) * WAYS; if (t < 0) t += WAYS; const k = Math.floor(t), f = t - k; bins[k % WAYS] += m * (1 - f); bins[(k + 1) % WAYS] += m * f; }
      for (let p = 0; p < STEPS.length; p += 1) for (let q = 0; q < FAR.length; q += 1) { const X = x + STEPS[p][0] * FAR[q] * (size / 2), Y = y + STEPS[p][1] * FAR[q] * (size / 2); if (X < 0 || X >= w || Y < 0 || Y >= h) continue; const j = Y * w + X; if (!own[j]) continue; beats[p * FAR.length + q] += v * band[j]; count[p * FAR.length + q] += 1; }
    }
    const power = (up + low) / n, total = bins.reduce((x, y) => x + y, 0) || 1;
    e.push(sum / n); ways.push(Array.from(bins, (v) => v / total)); lean.push((up - low) / (up + low + 1e-5 * n)); peak.push(flat / n / Math.sqrt(power + 1e-9)); beat.push(Array.from(beats, (v, k) => (count[k] ? v / count[k] / (power + 1e-6) : 0)));
  }
  return { n, rgb: c.map((v) => v / n), lab: mean.slice(0, 3), spread, e, ways, lean, peak, beat };
}
const ratio = (a, b) => Math.abs(Math.log((a + NOISE) / (b + NOISE)));
/** Directions and rhythm of a look that was turned by a number of steps of 180/WAYS degrees. */
const turned = (ways, by) => (by ? ways.map((_, i) => ways[(((i - by) % WAYS) + WAYS) % WAYS]) : ways);
const beatTurned = (beat, by) => {
  if (!by) return beat; const n = STEPS.length, d = (by * n) / WAYS, whole = Math.floor(d), f = d - whole, at = (p, q) => beat[(((p % n) + n) % n) * FAR.length + q];
  return beat.map((_, i) => { const p = (i / FAR.length) | 0, q = i % FAR.length; return at(p - whole, q) * (1 - f) + at(p - whole - 1, q) * f; });
};
/** Two looks → 0..1. A flat side against a rough one is near 0, two photos of the same kind of brick are near 1. `strength`: how much the amount counts. */
export function alikeLook(a, b, { strength = 1, turn = 0, colour = 1 } = {}) {
  if (!a || !b) return 0; let s = 0, n = 0; const add = (v, weight) => { s += weight * clamp(v); n += weight; };
  for (let k = 0; k < SIZES.length; k += 1) {
    const there = clamp(Math.min(a.e[k], b.e[k]) / 0.02); // directions and rhythm mean nothing where there is hardly any detail
    add(1 - ratio(a.e[k], b.e[k]) / 1.5, 2 * strength);
    add(1 - turned(b.ways[k], turn).reduce((x, v, i) => x + Math.abs(v - a.ways[k][i]), 0) / 0.8, 1.2 * there);
    add(1 - Math.abs(a.lean[k] - b.lean[k]) / 0.8, 0.8 * there); add(1 - Math.abs(a.peak[k] - b.peak[k]) / 0.25, 0.6 * there);
    const beat = beatTurned(b.beat[k], turn); add(1 - Math.sqrt(a.beat[k].reduce((x, v, i) => x + (v - beat[i]) ** 2, 0) / beat.length) / 0.35, 1.2 * there);
  }
  if (colour) add(1 - Math.abs(a.spread - b.spread) / 0.05, 1.5 * colour);
  return n ? s / n : 0;
}
/** The detail of a whole picture against another, part by part → 0..1. */
export function detailNear(a, b, nx = 16, ny = 10) {
  const A = layersOf(a).bands, B = layersOf(b).bands, { w, h } = a; let s = 0, n = 0;
  for (let k = 0; k < SIZES.length; k += 1) {
    const x = new Float64Array(nx * ny), y = new Float64Array(nx * ny), c = new Float64Array(nx * ny);
    for (let j = 0; j < h; j += 1) for (let i = 0; i < w; i += 1) { const at = Math.min(ny - 1, ((j * ny) / h) | 0) * nx + Math.min(nx - 1, ((i * nx) / w) | 0), p = j * w + i; x[at] += Math.hypot(A[k].across[p], A[k].down[p]); y[at] += Math.hypot(B[k].across[p], B[k].down[p]); c[at] += 1; }
    for (let i = 0; i < x.length; i += 1) { const u = x[i] / c[i], v = y[i] / c[i], weight = 0.25 + Math.min(1, u / 0.03); s += weight * clamp(1 - ratio(u, v) / 1.5); n += weight; }
  }
  return s / n;
}

/** Which dots belong to an object, by the renderer's map of the picture. Its rim is left out, where it meets something else. */
export function part(map, name, w, h) {
  const at = map.names.indexOf(name), nx = 48, ny = map.cells.length / 48, own = map.cells.map((c) => c === at);
  const rim = own.map((o, i) => { const x = i % nx, y = (i / nx) | 0; return o && (x === 0 || own[i - 1]) && (x === nx - 1 || own[i + 1]) && (y === 0 || own[i - nx]) && (y === ny - 1 || own[i + nx]); }), use = rim.filter(Boolean).length >= 6 ? rim : own;
  return (x, y) => use[Math.min(ny - 1, ((y * ny) / h) | 0) * nx + Math.min(nx - 1, ((x * nx) / w) | 0)];
}
const hex = (c) => `#${c.map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join('')}`;
/** Every object of the render that shows: how its part of the picture looks, and how it should look. The one with most to gain comes first. */
export function objectLooks(ref, got, map) {
  if (!map?.names?.length) return []; const total = map.cells.length;
  return map.names.map((name, i) => {
    const share = map.cells.filter((c) => c === i).length / total; if (share < 0.012) return null;
    const inside = part(map, name, ref.w, ref.h), want = look(ref, inside), is = look(got, inside); if (!want || !is) return null;
    const sum = (l) => l.e.reduce((x, y) => x + y, 0), more = SIZES.map((_, k) => want.e[k] - is.e[k]), most = more.indexOf(Math.max(...more)), unit = map.units?.[i] > 0 ? map.units[i] * ref.w : null; // dots to one unit there
    return { name, called: map.called?.[i] ?? null, layers: map.layers?.[i] ?? 0, span: map.spans?.[i] ?? null, unit, share, near: alikeLook(want, is), times: (sum(want) + NOISE) / (sum(is) + NOISE), size: unit ? SIZES[most] / unit : null, want: hex(want.rgb), is: hex(is.rgb), look: want };
  }).filter(Boolean).sort((a, b) => b.share * (1 - b.near) - a.share * (1 - a.near));
}
