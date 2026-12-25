// THE EYE OF THE RENDER LOOP: how near a render is to its reference, in numbers and in words a model can act on.
// Pure measuring: colours by place, shapes, detail, palette and movement. 0% is a blank picture in the reference's
// average colour, 100% is the same picture.
import { spawn } from 'node:child_process';
import { minimalEnv } from './child-env.mjs';
import { detailNear } from './render-detail.mjs';

function program(file, args, { signal = null, timeoutMs = 60_000, max = 80_000_000 } = {}) {
  return new Promise((done, no) => {
    const c = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], env: minimalEnv(), ...(signal ? { signal } : {}) }), out = []; let n = 0, err = ''; const t = setTimeout(() => c.kill('SIGKILL'), timeoutMs);
    c.stdout.on('data', (d) => { n += d.length; if (n > max) c.kill('SIGKILL'); else out.push(d); }); c.stderr.on('data', (d) => { err = (err + d).slice(-4000); }); c.on('error', (e) => { clearTimeout(t); no(e.code === 'ENOENT' ? Error('ffmpeg is not here, and it is needed to read pictures and videos.') : e); });
    c.on('close', (code) => { clearTimeout(t); if (code === 0) done({ out: Buffer.concat(out), err }); else no(Error(`That picture or video could not be read. ${err.split('\n').filter(Boolean).at(-1)?.slice(0, 160) ?? ''}`)); });
  });
}
/** Size, length and rate of a picture or video, read from ffmpeg itself. */
export async function mediaFacts(ffmpeg, file, o = {}) {
  let err = ''; await new Promise((done, no) => { const c = spawn(ffmpeg, ['-hide_banner', '-protocol_whitelist', 'file', '-i', file], { stdio: ['ignore', 'ignore', 'pipe'], env: minimalEnv() }); const t = setTimeout(() => c.kill('SIGKILL'), 20_000); c.stderr.on('data', (d) => { err = (err + d).slice(0, 20_000); }); c.on('error', (e) => { clearTimeout(t); no(e.code === 'ENOENT' ? Error('ffmpeg is not here, and it is needed to read pictures and videos.') : e); }); c.on('close', () => { clearTimeout(t); done(); }); });
  const v = /Video: .*?[ ,](\d{2,5})x(\d{2,5})/.exec(err); if (!v) throw Error('That file is not a picture or a video I can read.'); let [w, h] = [Number(v[1]), Number(v[2])];
  if (/rotation of -?90|rotate\s*:\s*(?:90|270)/.test(err)) [w, h] = [h, w]; const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(err), seconds = d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0, still = /Video: (png|mjpeg|webp|bmp|tiff|gif)\b/.test(err) && seconds < 0.2;
  return { width: w, height: h, seconds: still ? 0 : seconds, fps: Number(/([\d.]+) fps/.exec(err)?.[1] ?? 24), still: still || !seconds, ...o };
}
/** One frame as plain RGB at the size asked. */
export async function readFrame(ffmpeg, file, { at = 0, width, height, signal } = {}) {
  const { out } = await program(ffmpeg, ['-v', 'error', '-protocol_whitelist', 'file', ...(at ? ['-ss', String(at)] : []), '-i', file, '-frames:v', '1', '-vf', `scale=${width}:${height}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { signal }); if (out.length < width * height * 3) throw Error('A frame could not be read.'); return { w: width, h: height, d: out };
}
export const fit = (w, h, long, even = 2) => { const k = long / Math.max(w, h); return [w, h].map((x) => Math.max(16, Math.round((x * k) / even) * even)); };

const lin = Float64Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
export function lab(r, g, b) { const [R, G, B] = [lin[r | 0], lin[g | 0], lin[b | 0]], l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B), m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B), s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B); return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]; }
const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), mean = (l) => l.reduce((a, b) => a + b, 0) / (l.length || 1), clamp = (x) => Math.max(0, Math.min(1, x));
export const hex = (c) => `#${c.map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join('')}`;
export function cells(im, nx, ny) { const out = []; for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) { const x0 = Math.floor((x * im.w) / nx), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * im.w) / nx)), y0 = Math.floor((y * im.h) / ny), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * im.h) / ny)); let r = 0, g = 0, b = 0, n = 0; for (let j = y0; j < y1; j += 1) for (let i = x0; i < x1; i += 1) { const p = (j * im.w + i) * 3; r += im.d[p]; g += im.d[p + 1]; b += im.d[p + 2]; n += 1; } out.push([r / n, g / n, b / n]); } return out; }
function luma(im) { const o = new Float64Array(im.w * im.h); for (let i = 0; i < o.length; i += 1) o[i] = (0.299 * im.d[i * 3] + 0.587 * im.d[i * 3 + 1] + 0.114 * im.d[i * 3 + 2]) / 255; return o; }
function edges(im, L = luma(im)) { const { w, h } = im, e = new Float64Array(w * h); for (let y = 1; y < h - 1; y += 1) for (let x = 1; x < w - 1; x += 1) { const i = y * w + x; e[i] = Math.hypot(L[i + 1] - L[i - 1], L[i + w] - L[i - w]); } const o = new Float64Array(w * h); for (let y = 2; y < h - 2; y += 1) for (let x = 2; x < w - 2; x += 1) { let s = 0; for (let j = -2; j <= 2; j += 1) for (let i = -2; i <= 2; i += 1) s += e[(y + j) * w + x + i]; o[y * w + x] = s / 25; } return o; }
function together(a, b) { const ma = mean(Array.from(a)), mb = mean(Array.from(b)); let x = 0, y = 0, z = 0; for (let i = 0; i < a.length; i += 1) { const p = a[i] - ma, q = b[i] - mb; x += p * q; y += p * p; z += q * q; } const flat = 1e-5 * a.length; return y < flat && z < flat ? 1 : y < flat || z < flat ? 0 : clamp(x / Math.sqrt(y * z)); }
function ssim(a, b, w, h) { const s = [], B = 8; for (let y = 0; y + B <= h; y += 4) for (let x = 0; x + B <= w; x += 4) { let ma = 0, mb = 0; for (let j = 0; j < B; j += 1) for (let i = 0; i < B; i += 1) { const p = (y + j) * w + x + i; ma += a[p]; mb += b[p]; } ma /= 64; mb /= 64; let va = 0, vb = 0, c = 0; for (let j = 0; j < B; j += 1) for (let i = 0; i < B; i += 1) { const p = (y + j) * w + x + i; va += (a[p] - ma) ** 2; vb += (b[p] - mb) ** 2; c += (a[p] - ma) * (b[p] - mb); } s.push(((2 * ma * mb + 1e-3) * ((2 * c) / 64 + 3e-3)) / ((ma * ma + mb * mb + 1e-3) * ((va + vb) / 64 + 3e-3))); } return clamp(mean(s)); }
function colours(im) { const h = new Float64Array(6 * 9 * 9); for (let i = 0; i < im.d.length; i += 3) { const [L, a, b] = lab(im.d[i], im.d[i + 1], im.d[i + 2]); const p = [L * 5, (a + 0.24) * 16.6, (b + 0.24) * 16.6]; const f = p.map(Math.floor), n = [6, 9, 9]; for (let k = 0; k < 8; k += 1) { let wt = 1, at = 0; for (let j = 0; j < 3; j += 1) { const up = (k >> j) & 1, t = p[j] - f[j]; wt *= up ? t : 1 - t; at = at * n[j] + Math.max(0, Math.min(n[j] - 1, f[j] + up)); } h[at] += wt; } } const t = im.d.length / 3; return h.map((x) => x / t); }
function raw(a, b) { const ca = cells(a, 16, 10), cb = cells(b, 16, 10), layout = clamp(1 - mean(ca.map((c, i) => far(lab(...c), lab(...cb[i])))) / 0.3), la = luma(a), lb = luma(b), ha = colours(a), hb = colours(b); let same = 0; for (let i = 0; i < ha.length; i += 1) same += Math.min(ha[i], hb[i]); const p = { layout, shapes: together(edges(a, la), edges(b, lb)), texture: 0.3 * ssim(la, lb, a.w, a.h) + 0.7 * detailNear(a, b), palette: clamp(same), subject: things(a).length ? thingsAlike(things(a), things(b)) : alike(subject(a), subject(b)) }; return { ...p, all: 0.27 * p.layout + 0.18 * p.shapes + 0.22 * p.texture + 0.13 * p.palette + 0.2 * p.subject }; }
// A right thing in the wrong place is nearer than nothing at all: without this, an empty sky beats every first attempt.
function alike(a, b) { if (!a) return b ? 0.5 : 1; if (!b) return 0; return 0.4 + 0.3 * clamp(1 - Math.hypot(a.x - b.x, a.y - b.y) / 0.5) + 0.3 * clamp(1 - (Math.abs(Math.log(a.w / b.w)) + Math.abs(Math.log(a.h / b.h))) / 1.5); }
const blank = (im) => { const [c] = cells(im, 1, 1), d = Buffer.alloc(im.d.length); for (let i = 0; i < d.length; i += 3) { d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; } return { w: im.w, h: im.h, d }; };
/** One picture against another → 0..1, where a blank picture of the right colour is 0. */
export function nearness(ref, got) { if (ref.w !== got.w || ref.h !== got.h) throw Error('The pictures differ in size.'); const s = raw(ref, got), zero = raw(ref, blank(ref)).all; return { ...s, score: zero > 0.97 ? clamp(s.all) : clamp((s.all - zero) / (1 - zero)) }; }
export const moved = (frames) => frames.slice(1).map((f, i) => { let s = 0; for (let k = 0; k < f.d.length; k += 1) s += Math.abs(f.d[k] - frames[i].d[k]); return s / f.d.length / 255; });
/** A whole reference (one picture, or frames of a video) against the render of the same moments. */
export function compare(ref, got) {
  const each = ref.map((f, i) => nearness(f, got[i])); let score = mean(each.map((x) => x.score)), motion = null;
  if (ref.length > 1) { const a = mean(moved(ref)), b = mean(moved(got)); motion = { want: a, got: b, near: a < 0.004 ? (b < 0.008 ? 1 : 0.5) : clamp(1 - Math.abs(Math.log((b + 0.002) / (a + 0.002))) / 2) }; score = score * 0.8 + motion.near * 0.2 * Math.min(1, score * 2); }
  return { score, motion, parts: Object.fromEntries(['layout', 'shapes', 'texture', 'palette', 'subject'].map((k) => [k, mean(each.map((x) => x[k]))])), worst: each.reduce((b, x, i) => (x.score < each[b].score ? i : b), 0) };
}

const HUES = [['red', 29], ['orange', 58], ['yellow', 95], ['green', 142], ['turquoise', 190], ['blue', 255], ['purple', 305], ['pink', 352]], turn = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
const known = new WeakMap();
/** The kind of shape an outline speaks for: how much of its box it fills, whether it has a hole, and how wide it is from top to bottom. */
function formOf(got, nx) {
  const xs = got.map((i) => i % nx), ys = got.map((i) => (i / nx) | 0), x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0 + 1, h = Math.max(...ys) - y0 + 1, fill = got.length / w / h, wide = new Array(h).fill(0); let core = 0, all = 0; for (const y of ys) wide[y - y0] += 1 / w;
  const has = new Set(got); for (let y = Math.floor(h * 0.4); y <= h * 0.6; y += 1) for (let x = Math.floor(w * 0.4); x <= w * 0.6; x += 1) { all += 1; core += has.has((y0 + y) * nx + x0 + x); } const at = (a, b) => mean(wide.slice(Math.floor(a * h), Math.max(Math.floor(a * h) + 1, Math.ceil(b * h)))), top = at(0, 0.2), low = at(0.8, 1);
  if (w > 5 && h > 5 && core / all < 0.4 && fill > 0.25) return 'ring'; if (top < 0.5 && low > 0.75 && fill < 0.75) return 'cone'; if (top < 0.86 && low < 0.86) return h > w * 1.7 ? 'capsule' : 'ball'; return 'box';
}
/** The coloured things in a picture, each with its colour, middle, width and height. What fills the edges is background. */
export function things(im) {
  if (known.has(im)) return known.get(im); const nx = 80, ny = Math.max(20, Math.round((80 * im.h) / im.w)), c = cells(im, nx, ny), l = c.map((x) => { const [L, a, b] = lab(...x); return { L, a, b, c: Math.hypot(a, b), h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 }; }), seen = new Uint8Array(nx * ny), out = [];
  for (let s = 0; s < l.length; s += 1) { if (seen[s] || l[s].c < 0.075) continue; seen[s] = 1; const q = [s], got = []; while (q.length) { const i = q.pop(); got.push(i); const x = i % nx, y = (i / nx) | 0; for (const [u, v] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) { const j = v * nx + u; if (u < 0 || v < 0 || u >= nx || v >= ny || seen[j] || l[j].c < 0.075 || turn(l[i].h, l[j].h) > 9 || turn(l[s].h, l[j].h) > 22 || Math.hypot(l[i].a - l[j].a, l[i].b - l[j].b) > 0.075) continue; seen[j] = 1; q.push(j); } }
    if (got.length < nx * ny * 0.006) continue; const xs = got.map((i) => i % nx), ys = got.map((i) => (i / nx) | 0), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys); if ((x0 === 0) + (x1 === nx - 1) + (y0 === 0) + (y1 === ny - 1) >= 2 && got.length > nx * ny * 0.12) continue;
    const m = [0, 1, 2].map((k) => mean(got.map((i) => c[i][k]))), [, a, b] = lab(...m), h = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360; out.push({ name: [...HUES].sort((p, r) => turn(p[1], h) - turn(r[1], h))[0][0], h, hex: hex(m), rgb: m, x: (x0 + x1 + 1) / 2 / nx, y: (y0 + y1 + 1) / 2 / ny, w: (x1 - x0 + 1) / nx, h2: (y1 - y0 + 1) / ny, area: got.length / nx / ny, got }); }
  // A bright top and a dark side of one thing touch and have nearly the same colour: they are one thing. So is the soft edge of a thing, a cell or two thin.
  for (let i = 0; i < out.length; i += 1) for (let j = i + 1; j < out.length; j += 1) { const a = out[i], b = out[j], gx = Math.abs(a.x - b.x) - (a.w + b.w) / 2, gy = Math.abs(a.y - b.y) - (a.h2 + b.h2) / 2, thin = Math.min(a.w * nx, b.w * nx, a.h2 * ny, b.h2 * ny) < 2.5; if (turn(a.h, b.h) > 26 || gx > 1.5 / nx || gy > 1.5 / ny || (!thin && Math.max(gx + Math.min(a.w, b.w) / 2, gy + Math.min(a.h2, b.h2) / 2) > 0)) continue;
    const x0 = Math.min(a.x - a.w / 2, b.x - b.w / 2), x1 = Math.max(a.x + a.w / 2, b.x + b.w / 2), y0 = Math.min(a.y - a.h2 / 2, b.y - b.h2 / 2), y1 = Math.max(a.y + a.h2 / 2, b.y + b.h2 / 2), area = a.area + b.area, m = a.rgb.map((v, k) => (v * a.area + b.rgb[k] * b.area) / area), big = a.area > b.area ? a : b; out[i] = { ...big, rgb: m, hex: hex(m), area, x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, h2: y1 - y0, got: [...a.got, ...b.got] }; out.splice(j, 1); j = i; }
  const best = out.sort((p, r) => r.area - p.area).slice(0, 8).map(({ got, ...t }) => ({ ...t, form: formOf(got, nx) })); known.set(im, best); return best;
}
/** Which thing is which: nearest colour first, then nearest place. */
export function pairs(want, got) { const left = [...got], all = []; for (const a of want) { const o = left.map((b, i) => ({ i, b, d: turn(a.h, b.h) / 30 + Math.hypot(a.x - b.x, a.y - b.y) })).filter((x) => turn(a.h, x.b.h) < 38).sort((x, y) => x.d - y.d)[0]; if (o) left.splice(o.i, 1); all.push({ want: a, got: o?.b ?? null }); } return { all, extra: left }; }
function thingsAlike(want, got) { const { all, extra } = pairs(want, got); let s = 0, n = 0; for (const { want: a, got: b } of all) { const k = Math.sqrt(a.area); n += k; if (b) s += k * alike({ ...a, h: a.h2 }, { ...b, h: b.h2 }); } for (const e of extra) n += Math.sqrt(e.area) * 0.4; return s / n; }

const PLACE = ['top left', 'top middle', 'top right', 'middle left', 'centre', 'middle right', 'bottom left', 'bottom middle', 'bottom right'];
/** What stands out from the edges of the picture: its box, as parts of the width and height. */
export function subject(im) {
  const nx = 32, ny = Math.max(8, Math.round((32 * im.h) / im.w)), c = cells(im, nx, ny).map((x) => lab(...x)), rows = Array.from({ length: ny }, (_, y) => { const l = c[y * nx], r = c[y * nx + nx - 1]; return [l, r]; }); let x0 = nx, x1 = -1, y0 = ny, y1 = -1, n = 0;
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) { const [l, r] = rows[y]; if (Math.min(far(c[y * nx + x], l), far(c[y * nx + x], r)) > 0.1) { n += 1; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } }
  return n < 4 ? null : { x: (x0 + x1 + 1) / 2 / nx, y: (y0 + y1 + 1) / 2 / ny, w: (x1 - x0 + 1) / nx, h: (y1 - y0 + 1) / ny };
}
const pc = (x) => `${Math.round(x * 100)}%`;
/** The biggest differences, worst first: what to change, and to what. */
export function differences(ref, got, motion = null, objects = []) {
  const out = [], a = cells(ref, 3, 3), b = cells(got, 3, 3), sa = subject(ref), sb = subject(got), ea = mean(Array.from(edges(ref))), eb = mean(Array.from(edges(got))), La = mean(a.map((c) => lab(...c)[0])), Lb = mean(b.map((c) => lab(...c)[0]));
  if (Math.abs(La - Lb) > 0.07) out.push({ size: Math.abs(La - Lb) * 3, about: 'light', text: `The whole picture is too ${Lb > La ? 'bright' : 'dark'}: average ${hex(cells(got, 1, 1)[0])}, should be ${hex(cells(ref, 1, 1)[0])}.` });
  a.map((c, i) => ({ i, d: far(lab(...c), lab(...b[i])) })).filter((x) => x.d > 0.07).sort((x, y) => y.d - x.d).slice(0, 4).forEach(({ i, d }) => out.push({ size: d * 2, about: 'colour', text: `The ${PLACE[i]} is ${hex(b[i])}, should be ${hex(a[i])}.` }));
  const tr = things(ref), units = (o, dx) => { const n = Math.abs(dx / o.unit); return `move it ${dx > 0 ? 'right' : 'left'} by about ${n.toFixed(1)} units${Math.abs(o.right[0]) > 0.95 ? ` (${(dx > 0) === (o.right[0] > 0) ? 'more' : 'less'} x)` : ''}`; };
  for (const { want: a, got: b } of pairs(tr, things(got)).all) {
    const label = `${a.name} thing`; if (!b) { out.push({ size: 0.5 + a.w + a.h2, about: 'shape', text: `The ${label} is missing or hidden. It should be ${a.hex}, centred ${pc(a.x)} across and ${pc(a.y)} down, ${pc(a.w)} wide and ${pc(a.h2)} high.` }); continue; }
    const o = objects.map((k) => ({ k, d: Math.hypot(k.x - b.x, k.y - b.y) + Math.abs(k.w - b.w) + Math.abs(k.h - b.h2) })).sort((p, r) => p.d - r.d)[0], obj = o && o.d < 0.45 ? o.k : null, who = `The ${label}${obj ? ` (object "${obj.name}")` : ''}`, dx = a.x - b.x, dy = a.y - b.y, k = Math.sqrt((a.w * a.h2) / (b.w * b.h2)), tall = (a.h2 / a.w) / (b.h2 / b.w), does = [];
    if (Math.abs(dx) > 0.03) does.push(`it is centred ${pc(b.x)} across, should be ${pc(a.x)}${obj?.unit > 0 ? `: ${units(obj, dx)}` : ''}`); if (Math.abs(dy) > 0.05) does.push(`it is centred ${pc(b.y)} down, should be ${pc(a.y)}: it must go ${dy > 0 ? 'down' : 'up'} in the picture`); if (k > 1.12 || k < 0.89) does.push(`it is ${pc(b.w)} wide and ${pc(b.h2)} high, should be ${pc(a.w)} wide and ${pc(a.h2)} high: make it ${k.toFixed(2)} times its size`); else if (tall > 1.25 || tall < 0.8) does.push(`it should be ${tall > 1 ? 'taller and narrower' : 'wider and lower'}: ${pc(a.w)} wide and ${pc(a.h2)} high`);
    if (does.length) out.push({ size: 0.25 + Math.abs(dx) * 2 + Math.abs(dy) * 1.5 + Math.abs(Math.log(k)), about: `place of the ${label}`, text: `${who}: ${does.join('; ')}.` }); const dc = far(lab(...a.rgb), lab(...b.rgb)); if (dc > 0.09) out.push({ size: dc * 2.5, about: `colour of the ${label}`, text: `${who} looks ${b.hex}, should look ${a.hex}.` });
  }
  for (const b of pairs(tr, things(got)).extra) if (tr.length) out.push({ size: 0.2 + b.w + b.h2 / 2, about: 'extra', text: `There is a ${b.name} thing (${b.hex}) centred ${pc(b.x)} across and ${pc(b.y)} down that the reference does not have.` });
  if (tr.length) { /* told thing by thing above */ } else if (sa && !sb) out.push({ size: 0.9, about: 'shape', text: `No clear subject shows. There should be one about ${pc(sa.w)} of the width and ${pc(sa.h)} of the height, centred ${pc(sa.x)} across and ${pc(sa.y)} down.` });
  if (!tr.length && sa && sb) { const dx = sb.x - sa.x, dy = sb.y - sa.y, kw = sb.w / sa.w, kh = sb.h / sa.h; if (Math.abs(dx) > 0.06 || Math.abs(dy) > 0.06) out.push({ size: (Math.abs(dx) + Math.abs(dy)) * 2.2, about: 'framing', text: `The subject is centred ${pc(sb.x)} across and ${pc(sb.y)} down, should be ${pc(sa.x)} across and ${pc(sa.y)} down.` }); if (Math.max(kw, 1 / kw, kh, 1 / kh) > 1.2) out.push({ size: Math.abs(Math.log(kw)) + Math.abs(Math.log(kh)), about: 'framing', text: `The subject is ${pc(sb.w)} wide and ${pc(sb.h)} high in the picture, should be ${pc(sa.w)} wide and ${pc(sa.h)} high.` }); }
  if (eb < ea * 0.6) out.push({ size: Math.min(1, Math.log(ea / (eb + 1e-4)) * 0.4), about: 'detail', text: `Too plain: the reference has about ${(ea / (eb + 1e-4)).toFixed(1)} times as much edge and texture detail.` }); else if (eb > ea * 1.7) out.push({ size: Math.min(1, Math.log(eb / (ea + 1e-4)) * 0.4), about: 'detail', text: `Too busy or noisy: about ${(eb / (ea + 1e-4)).toFixed(1)} times the detail of the reference.` });
  if (motion && motion.near < 0.8) out.push({ size: 1 - motion.near, about: 'motion', text: motion.got < 0.002 ? 'Nothing moves. The reference moves.' : `It moves ${motion.got > motion.want ? 'too much' : 'too little'}: about ${(motion.got / (motion.want + 1e-4)).toFixed(1)} times the reference.` });
  return out.sort((x, y) => y.size - x.size).slice(0, 7);
}
/**
 * A start for the scene, as code: where the coloured things would stand for a camera at (0, -10, 3) that looks at (0, 0, 1) with a 50 mm lens (36 mm wide film),
 * with the colours behind and below them. The kind of each shape is a guess from its outline; the loop tries the other kinds by itself (render-tune.mjs).
 */
export function places(frames, at = [1]) {
  const im = frames[0], half = 18 / 50, tall = im.h / im.w, far0 = Math.hypot(10, 2), cos = 10 / far0, sin = 2 / far0, n1 = (v) => (Math.abs(v) < 0.05 ? 0 : Number(v.toFixed(1))), seen = frames.map(things), first = seen.findIndex((x) => x.length); if (first < 0) return [];
  const g = cells(im, 8, 12), row = (r) => [0, 1, 2].map((k) => mean(g.slice(r * 8, r * 8 + 8).map((c) => c[k]))), top = row(0), bottom = row(11);
  // The line of sight through the middle of the thing, met with the plane y = 0.
  const spot = (t) => { const v = (0.5 - t.y) * 2 * half * tall, k = 10 / (cos + v * sin); return { k, x: n1((t.x - 0.5) * 2 * half * k), z: n1(3 + (v * cos - sin) * k) }; }, paths = seen.map((x) => pairs(seen[first], x).all.map((p) => p.got)), moves = [];
  const list = seen[first].map((t, i) => ({ t, i })).sort((a, b) => a.t.x - b.t.x).map(({ t, i }) => {
    const p = spot(t), w = n1(t.w * 2 * half * p.k), h = n1((t.h2 * 2 * half * tall * p.k) / Math.hypot(1, 0.2)), way = paths.map((x, f) => x[i] && { f: at[f] ?? f + 1, ...spot(x[i]) }).filter(Boolean), goes = way.length > 1 && way.some((q) => Math.hypot(q.x - p.x, q.z - p.z) > 0.25), name = `${t.name}${seen[first].filter((o, k) => o.name === t.name && k < i).length || ''}`;
    if (goes) moves.push(`move(${name}, [${way.map((q) => `(${q.f}, (${q.x}, 0, ${q.z}))`).join(', ')}])`); return `${name} = shape('${t.form}', (${p.x}, 0, ${p.z}), (${w}, ${w}, ${h}), '${t.hex}', turn=(0, 0, 0))`; });
  return [`background('${hex(top)}')`, ...(far(lab(...top), lab(...bottom)) > 0.08 ? [`shape('floor', (0, 0, 0), 60, '${hex(bottom)}')`] : []), ...list, ...moves, "light('AREA', (-4, -5, 7), 800, size=3)", 'camera((0, -10, 3), to=(0, 0, 1), lens=50)'];
}
/** The reference, told in words and numbers for a model that cannot see. */
export function tell(frames, facts) {
  const im = frames[0], g = cells(im, 8, 5), s = subject(im), pal = cells(im, 24, 14), kinds = []; for (const c of pal) { const l = lab(...c), k = kinds.find((x) => far(x.l, l) < 0.09); if (k) k.n += 1; else kinds.push({ l, c, n: 1 }); }
  const L = cells(im, 2, 2).map((c) => lab(...c)[0]), side = Math.abs(L[0] + L[2] - L[1] - L[3]) > 0.12 ? (L[0] + L[2] > L[1] + L[3] ? 'the left is brighter' : 'the right is brighter') : null, tall = Math.abs(L[0] + L[1] - L[2] - L[3]) > 0.12 ? (L[0] + L[1] > L[2] + L[3] ? 'the top is brighter' : 'the bottom is brighter') : null;
  return [`Shape: ${facts.width} x ${facts.height} (${(facts.width / facts.height).toFixed(2)} to 1).`, `Main colours: ${kinds.sort((a, b) => b.n - a.n).slice(0, 6).map((k) => `${hex(k.c)} ${pc(k.n / pal.length)}`).join(', ')}.`, s ? `The subject stands out in a box ${pc(s.w)} wide and ${pc(s.h)} high, centred ${pc(s.x)} across and ${pc(s.y)} down.` : 'No single subject stands out.', ...things(im).map((t) => `- a ${t.name} thing, about ${t.hex}: centred ${pc(t.x)} across and ${pc(t.y)} down, ${pc(t.w)} wide and ${pc(t.h2)} high`), ...(side || tall ? [`Light: ${[side, tall].filter(Boolean).join(', ')}.`] : []), 'Average colours, 8 across by 5 down, from the top left:', ...Array.from({ length: 5 }, (_, y) => g.slice(y * 8, y * 8 + 8).map(hex).join(' ')),
    ...(frames.length > 1 ? [`It is a video of ${facts.seconds.toFixed(1)} seconds. Movement between the ${frames.length} moments compared: ${moved(frames).map((x) => pc(x)).join(', ')}.`, `At the end the picture is, 8 by 5:`, ...Array.from({ length: 5 }, (_, y) => cells(frames.at(-1), 8, 5).slice(y * 8, y * 8 + 8).map(hex).join(' '))] : [])].join('\n');
}
export { program as runMedia };
