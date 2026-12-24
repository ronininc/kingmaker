// WITH NO PICTURE TO MATCH there is still a lot that can be measured: can one see it, is something filling the picture, are the things
// in it made of anything, is what the owner gave in it. This says how well a render is made. It can not say whether it is the right
// picture; only a model that sees can do that, and when there is one its mark is half of the score.
import { look, part } from './render-detail.mjs';

const clamp = (x) => Math.max(0, Math.min(1, x)), pct = (x) => `${Math.round(x * 100)}%`;
/** How well a picture is made → { score, parts, differences }. `map`: the renderer's own map of it. `unused`: names on the shelf it leaves out. `mark`: 0 to 1 from a model that sees. */
export function craft(im, map, { unused = [], shelf = 0, mark = null, wishes = '' } = {}) {
  const l = look(im), d = []; let dark = 0, white = 0; for (let i = 0; i < im.d.length; i += 3) { const v = im.d[i] * 0.21 + im.d[i + 1] * 0.72 + im.d[i + 2] * 0.07; dark += v < 8; white += v > 248; } dark /= im.w * im.h; white /= im.w * im.h;
  const L = l.lab[0], night = /\b(night|dark|moon|midnight|cave|candle)/i.test(wishes), low = night ? 0.12 : 0.38, light = clamp(1 - Math.max(0, low - L) / 0.25 - Math.max(0, L - 0.82) / 0.15) * clamp(1.15 - Math.max(0, dark - (night ? 0.5 : 0.1)) * 1.5 - white * 2);
  if (light < 0.8) d.push({ size: 1 - light, about: 'light', text: L < low ? `The picture is too dark: its average light is ${pct(L)} and ${pct(dark)} of it is black. Make the lights stronger, or add surroundings('sky').` : `The picture is too bright: ${pct(white)} of it is plain white. Make the lights or the surroundings weaker.` });
  const shares = (map?.names ?? []).map((name, i) => ({ name, i, called: map.called?.[i] ?? null, layers: map.layers?.[i] ?? 0, share: map.cells.filter((c) => c === i).length / map.cells.length })).filter((o) => o.share > 0.004), wide = (o) => /floor|land|ground|plane/i.test(`${o.name} ${o.called ?? ''}`), main = shares.filter((o) => !wide(o)).reduce((s, o) => s + o.share, 0), all = shares.reduce((s, o) => s + o.share, 0), lands = shares.some((o) => /land/i.test(o.name));
  const fill = shares.length ? clamp(lands ? all / 0.5 : main / 0.12) * clamp(2.6 - main * 2) : 0; if (fill < 0.8) d.push({ size: (1 - fill) * 0.9, about: 'framing', text: !shares.length ? 'None of the objects can be seen. Point the camera at them with camera((0, -10, 3), to=(0, 0, 1)).' : main < 0.12 && !lands ? `The things in the scene cover only ${pct(main)} of the picture. Bring the camera nearer or use a longer lens.` : 'One thing fills nearly the whole picture. Move the camera back.' });
  // Real things have fine detail nearly everywhere. A side with none was never told what it is made of.
  const bare = shares.map((o) => { const e = look(im, part(map, o.name, im.w, im.h)), fine = e ? (e.e[0] + e.e[1] + e.e[2]) / 3 : 0; return { ...o, fine, plain: clamp(1 - fine / 0.02) }; }), detail = bare.length ? 1 - bare.reduce((s, o) => s + o.share * o.plain, 0) / Math.max(0.01, all) : 0;
  for (const o of bare.filter((x) => x.plain > 0.5 && x.share > 0.03 && !x.layers).sort((a, b) => b.share * b.plain - a.share * a.plain).slice(0, 3)) d.push({ size: o.share * 2 * o.plain, about: `detail of ${o.name}`, text: `The object "${o.name}"${o.called ? ` (${o.called})` : ''} is smooth and plain, and it covers ${pct(o.share)} of the picture. Say what it is made of: surface(${o.called ?? `'${o.name}'`}, 'stone'), or photo() with a real surface from the shelf.` });
  const uses = shelf ? clamp(1 - unused.length / shelf) : 1; for (const u of unused.slice(0, 3)) d.push({ size: 0.5, about: `shelf ${u}`, text: `'${u}' is on the shelf and not in the scene. The owner gave it, or it was fetched for this. Use it where it belongs.` });
  const many = clamp(shares.length / 4), parts = { light, fill, detail, uses, things: many }, own = 0.25 * light + 0.2 * fill + 0.3 * detail + 0.15 * uses + 0.1 * many;
  return { score: mark === null ? own * 0.8 : own * 0.5 + mark * 0.5, parts: mark === null ? parts : { ...parts, seen: mark }, differences: d.sort((a, b) => b.size - a.size).slice(0, 8), worst: 0, motion: null };
}
/** What a model that sees says about it → { mark, says }. */
export function readMark(text) { const m = /(\d+(?:\.\d+)?)\s*(?:\/\s*10|out of (?:10|ten))|(?:mark|score|rating)\D{0,12}(\d+(?:\.\d+)?)|^\s*(\d+(?:\.\d+)?)\b/im.exec(String(text ?? '')); const n = m ? Number(m[1] ?? m[2] ?? m[3]) : NaN; return { mark: n >= 0 && n <= 10 ? n / 10 : null, says: String(text ?? '').trim().slice(0, 900) }; }

