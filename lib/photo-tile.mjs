// ONE PHOTO OF A WALL, LAID SIDE BY SIDE FOR A WHOLE HOUSE. A photo does not meet itself at its edges, and mirrored it looks like a
// kaleidoscope. So: the light that fell on it is evened out, the size is found at which its rows fit onto themselves, and where the
// two ends overlap they are cut along the line where they differ least. All the rest stays the photo, dot for dot.
import { rmSync, writeFileSync } from 'node:fs';
import { runMedia } from './render-look.mjs';

const LAP = 0.12, SQUARE = 0.12, clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
/** Takes out slow changes of light, such as a lamp on one side. What is small stays as it is. */
export function evenLight(im, strength = 0.85) {
  const { w, h, d } = im, nx = Math.min(12, w), ny = Math.max(2, Math.min(12, Math.round((nx * h) / w))), sum = new Float64Array(nx * ny), n = new Float64Array(nx * ny); let all = 0;
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) { const i = (y * w + x) * 3, v = d[i] * 0.21 + d[i + 1] * 0.72 + d[i + 2] * 0.07, k = Math.min(ny - 1, ((y * ny) / h) | 0) * nx + Math.min(nx - 1, ((x * nx) / w) | 0); sum[k] += v; n[k] += 1; all += v; }
  all /= w * h; let g = Array.from(sum, (v, k) => v / n[k]);
  // Two rounds of softening, so that one dark brick is not taken for a shadow.
  for (let pass = 0; pass < 2; pass += 1) g = g.map((_, k) => { const x = k % nx, y = (k / nx) | 0; let s = 0, c = 0; for (let j = -1; j <= 1; j += 1) for (let i = -1; i <= 1; i += 1) { const a = x + i, b = y + j; if (a >= 0 && b >= 0 && a < nx && b < ny) { s += g[b * nx + a]; c += 1; } } return s / c; });
  const by = g.map((v) => ((all + 4) / (v + 4)) ** strength), out = Buffer.alloc(d.length);
  for (let y = 0; y < h; y += 1) {
    const v = Math.max(0, Math.min(ny - 1, ((y + 0.5) * ny) / h - 0.5)), j = Math.min(ny - 2, v | 0), f = v - j;
    for (let x = 0; x < w; x += 1) { const u = Math.max(0, Math.min(nx - 1, ((x + 0.5) * nx) / w - 0.5)), i = Math.min(nx - 2, u | 0), e = u - i, k = j * nx + i, m = (by[k] * (1 - e) + by[k + 1] * e) * (1 - f) + (by[k + nx] * (1 - e) + by[k + nx + 1] * e) * f, p = (y * w + x) * 3; for (let c = 0; c < 3; c += 1) out[p + c] = clamp(d[p + c] * m); }
  } return { w, h, d: out };
}
function smaller(im, by) {
  const w = Math.floor(im.w / by), h = Math.floor(im.h / by), d = Buffer.alloc(w * h * 3); if (by === 1) return im;
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) for (let c = 0; c < 3; c += 1) { let s = 0; for (let j = 0; j < by; j += 1) for (let i = 0; i < by; i += 1) s += im.d[((y * by + j) * im.w + x * by + i) * 3 + c]; d[(y * w + x) * 3 + c] = s / (by * by); } return { w, h, d };
}
const flip = (im) => { const d = Buffer.alloc(im.d.length); for (let y = 0; y < im.h; y += 1) for (let x = 0; x < im.w; x += 1) { const a = (y * im.w + x) * 3, b = (x * im.h + y) * 3; d[b] = im.d[a]; d[b + 1] = im.d[a + 1]; d[b + 2] = im.d[a + 2]; } return { w: im.h, h: im.w, d }; };
/** The line down a strip along which the left end and what comes `wide` dots later differ least → { cost, line }. */
function seam(im, wide, lap) {
  const { w, h, d } = im, cost = new Float64Array(lap * h), from = new Int8Array(lap * h); let all = 0;
  for (let y = 0; y < h; y += 1) for (let x = 0; x < lap; x += 1) {
    const a = (y * w + x) * 3, b = a + wide * 3, r = d[a] - d[b], g = d[a + 1] - d[b + 1], c = d[a + 2] - d[b + 2]; let best = 0, way = 0;
    if (y) { const up = (y - 1) * lap + x; best = cost[up]; if (x && cost[up - 1] < best) { best = cost[up - 1]; way = -1; } if (x < lap - 1 && cost[up + 1] < best) { best = cost[up + 1]; way = 1; } }
    const far = r * r + g * g + c * c; all += far; cost[y * lap + x] = best + far; from[y * lap + x] = way;
  }
  let x = 0; for (let i = 1; i < lap; i += 1) if (cost[(h - 1) * lap + i] < cost[(h - 1) * lap + x]) x = i; const total = cost[(h - 1) * lap + x] / h, line = new Int32Array(h); for (let y = h - 1; y >= 0; y -= 1) { line[y] = x; x += from[y * lap + x]; } // A cut can hide inside a brick that is now twice as wide: the whole strip has to fit, not only the line.
  return { cost: total + all / lap / h, line };
}
/** How far apart two ends fit best: tried small first, then dot by dot. A larger piece of the photo is worth a slightly worse fit. */
function period(im) {
  const by = Math.max(1, Math.round(im.w / 200)), s = smaller(im, by), lap = Math.max(4, Math.round(s.w * LAP)); let best = null;
  for (let wide = Math.round(s.w * 0.5); wide + lap <= s.w; wide += 1) { const c = seam(s, wide, lap).cost * (1.35 - (0.35 * wide) / s.w); if (!best || c < best.c) best = { c, wide }; }
  if (by === 1) return best.wide; const mid = smaller(im, Math.max(1, by >> 1)), k = by / Math.max(1, by >> 1), lap2 = Math.max(4, Math.round(mid.w * LAP)); let fine = null; for (let wide = Math.round((best.wide - 1) * k); wide <= Math.round((best.wide + 1) * k); wide += 1) if (wide + lap2 <= mid.w) { const c = seam(mid, wide, lap2).cost; if (!fine || c < fine.c) fine = { c, wide }; }
  const step = Math.max(1, by >> 1), lap3 = Math.round(im.w * LAP), at = (fine?.wide ?? Math.round(best.wide * k)) * step; let last = null; for (let wide = at - step; wide <= at + step; wide += Math.max(1, step >> 1)) if (wide + lap3 <= im.w && wide > lap3) { const c = seam(im, wide, lap3).cost; if (!last || c < last.c) last = { c, wide }; } return last?.wide ?? Math.min(im.w - lap3, at);
}
/** Closes a picture sideways: its left end goes over into what comes after its right end. */
function close(im) {
  const wide = period(im), lap = Math.min(Math.round(im.w * LAP), im.w - wide), { line } = seam(im, wide, lap), soft = Math.max(1, Math.round(im.w / 500)), out = Buffer.alloc(wide * im.h * 3);
  for (let y = 0; y < im.h; y += 1) for (let x = 0; x < wide; x += 1) { const a = (y * im.w + x) * 3, o = (y * wide + x) * 3, t = x >= lap ? 1 : Math.max(0, Math.min(1, (x - line[y] + soft) / (2 * soft))); for (let c = 0; c < 3; c += 1) out[o + c] = t >= 1 ? im.d[a + c] : im.d[a + c] * t + im.d[a + wide * 3 + c] * (1 - t); } return { w: wide, h: im.h, d: out };
}
// Where a point of the photo lies on the wall itself: turned, leaning, and nearer on one side than on the other.
const onWall = ([turn, lean, side, down], x, y) => { const c = Math.cos(turn), s = Math.sin(turn), z = 1 + side * x + down * y; return [(c * x + (s + lean) * y) / z, (-s * x + c * y) / z]; };
/** How far the lines in a photo are from running square to each other. `tight`: count only which ones do, so that the corners, which
 *  never can, do not hide a small tilt: 0 all run square, about 0.85 none do. Without it every degree counts, which is easier to search. */
function crooked(spots, k, tight = 0) {
  const [turn, lean, side, down] = k, c = Math.cos(turn), s = Math.sin(turn); let sum = 0, n = 0;
  for (const [x, y, tx, ty, m] of spots) {
    // The direction of a line in the photo, carried over to the wall: the change of (X, Y) along it.
    const z = 1 + side * x + down * y, X = c * x + (s + lean) * y, Y = -s * x + c * y, dz = side * tx + down * ty, u = (c * tx + (s + lean) * ty) * z - X * dz, v = (-s * tx + c * ty) * z - Y * dz, r = Math.abs((2 * u * v) / (u * u + v * v + 1e-12)); sum += m * (tight ? (r * r) / (r * r + tight * tight) : r); n += m;
  } return sum / n;
}
/** A photo taken at a slant, as if from straight ahead: the tilt is looked for at which its lines run square. Without clear lines it stays as it is. */
export function straighten(im) {
  const { w, h, d } = im, by = Math.max(1, Math.round(w / 400)), s = smaller(im, by); let L = new Float64Array(s.w * s.h); for (let i = 0; i < L.length; i += 1) L[i] = s.d[i * 3] * 0.21 + s.d[i * 3 + 1] * 0.72 + s.d[i * 3 + 2] * 0.07;
  for (const far of [1, s.w]) { const M = Float64Array.from(L); for (let i = 2 * far; i < L.length - 2 * far; i += 1) M[i] = (L[i - 2 * far] + L[i - far] + L[i] + L[i + far] + L[i + 2 * far]) / 5; L = M; } // softened, or a slanted line is only seen as stairs
  const all = [], at = (x, y) => L[y * s.w + x]; for (let y = 8; y < s.h - 8; y += 1) for (let x = 8; x < s.w - 8; x += 1) { const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1), gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1), m = Math.hypot(gx, gy); if (m > 2) all.push([(x - s.w / 2) / s.w, (y - s.h / 2) / s.w, -gy / m, gx / m, m]); }
  all.sort((a, b) => b[4] - a[4]); const strong = all.slice(0, Math.ceil(all.length * 0.15)), every = Math.max(1, Math.floor(strong.length / 4000)), spots = strong.filter((_, i) => i % every === 0); if (spots.length < 300) return { im, was: 1, now: 1 };
  const none = [0, 0, 0, 0], most = [0.35, 0.4, 1.1, 1.1], price = (k, tight) => crooked(spots, k, tight) + 0.01 * k.reduce((x, v, i) => x + (v / most[i]) ** 2, 0);
  const down = (k, tight, first) => { let v = price(k, tight); for (let step = first; step > 0.004; step /= 2) { let moved = true; while (moved) { moved = false; for (let i = 0; i < 4; i += 1) for (const side of [1, -1]) { const t = [...k]; t[i] = Math.max(-most[i], Math.min(most[i], t[i] + side * step * most[i])); const c = price(t, tight); if (c < v - 1e-5) { v = c; k = t; moved = true; } } } } return k; };
  let best = none; for (const from of [none, [0, 0, 0.5, 0], [0, 0, -0.5, 0], [0, 0, 0, 0.5], [0, 0, 0, -0.5]]) { const k = down(down(from, 0, 0.25), SQUARE, 0.06); if (price(k, SQUARE) < price(best, SQUARE)) best = k; }
  const was = crooked(spots, none, SQUARE), now = crooked(spots, best, SQUARE); if (was - now < 0.025 || now > 0.62 || best.every((v, i) => Math.abs(v) < most[i] * 0.02)) return { im, was, now: was };
  // The largest upright piece that lies inside, sampled between the dots.
  const c = [[-0.5, -h / w / 2], [0.5, -h / w / 2], [-0.5, h / w / 2], [0.5, h / w / 2]].map(([x, y]) => onWall(best, x, y)), x0 = Math.max(c[0][0], c[2][0]), x1 = Math.min(c[1][0], c[3][0]), y0 = Math.max(c[0][1], c[1][1]), y1 = Math.min(c[2][1], c[3][1]); if (x1 - x0 < 0.3 || y1 - y0 < 0.3 * (h / w)) return { im, was, now: was };
  const W = Math.round((x1 - x0) * w), H = Math.round((y1 - y0) * w), out = Buffer.alloc(W * H * 3), [turn, lean, side, far] = best, C = Math.cos(turn), S = Math.sin(turn);
  for (let j = 0; j < H; j += 1) for (let i = 0; i < W; i += 1) {
    const X = x0 + (i + 0.5) / w, Y = y0 + (j + 0.5) / w, a = C - side * X, b = S + lean - far * X, e = -S - side * Y, f = C - far * Y, q = a * f - b * e, x = ((X * f - b * Y) / q) * w + w / 2 - 0.5, y = ((a * Y - e * X) / q) * w + h / 2 - 0.5, u = Math.max(0, Math.min(w - 2, x | 0)), v = Math.max(0, Math.min(h - 2, y | 0)), g = Math.max(0, Math.min(1, x - u)), k = Math.max(0, Math.min(1, y - v)), p = (v * w + u) * 3, r = w * 3, o = (j * W + i) * 3;
    for (let z = 0; z < 3; z += 1) out[o + z] = (d[p + z] * (1 - g) + d[p + 3 + z] * g) * (1 - k) + (d[p + r + z] * (1 - g) + d[p + r + 3 + z] * g) * k;
  } return { im: { w: W, h: H, d: out }, was, now, tilt: best };
}
/** The photo as a piece that can be laid side by side in both directions. */
export const tileOf = (im) => flip(close(flip(close(evenLight(straighten(im).im)))));
export async function savePicture(ffmpeg, im, file, { signal } = {}) { const raw = `${file}.ppm`; writeFileSync(raw, Buffer.concat([Buffer.from(`P6\n${im.w} ${im.h}\n255\n`), im.d])); try { await runMedia(ffmpeg, ['-v', 'error', '-y', '-i', raw, file], { signal }); } finally { rmSync(raw, { force: true }); } return file; }
