// WITH NO PICTURE TO MATCH there is still a lot that can be measured: can one see it, is something filling the picture, are the things
// in it made of anything, is what the owner gave in it. This says how well a render is made. It can not say whether it is the right
// picture; only a model that sees can do that, and when there is one its mark is half of the score.
import { look, part } from './render-detail.mjs';
import { ALSO, SURFACES } from './render-layers.mjs';

const clamp = (x) => Math.max(0, Math.min(1, x)), pct = (x) => `${Math.round(x * 100)}%`;
// Things a wish names that can be looked for in the script: the words, what the script then has, and what to say when it has not.
const THINGS = [
  [/\b(trees?|forest|woods|oaks?|pines?|birch(?:es)?|palms?|orchard|jungle)\b/, /\btree\(|\bmodel\(/, "There is no tree yet: tree((x, y, 0), 7, 'oak') makes one, and scatter() makes many"],
  [/\b(grass|meadow|lawn|field)\b/, /\bgrass\(|['"]grass['"]/, "There is no grass yet: surface(ground, 'grass'), and grass((x, y, 0), 3) for real blades near the camera"],
  [/\b(sunset|sunrise|dusk|dawn)\b/, /['"](?:sunset|sunrise|dusk|dawn|evening)['"]|\bsky\(/, "The light is not that yet: surroundings('sunset', sun=(-60, 12)) and a low, warm light('SUN', …) from the same side"],
  [/\b(night|moonlight|midnight)\b/, /['"](?:night|moonlight)['"]|\bsky\(/, "The light is not that yet: surroundings('night') and a few warm lamps"],
  [/\b(house|farmhouse|cottage|cabin|barn|building|windows?|doors?)\b/, /\bcut\(|\bmodel\(/, 'Its walls have no openings yet, and a closed box is no house: cut(wall, [hole, hole]) for windows and door before surface(), then frames, glass and a door set into them'],
  [/\b(hills?|mountains?|valley)\b/, /\bland\(|noise\.|\bshape\(\s*['"]rock['"]|\bmodel\(/, 'There are none yet: land() with a real place from the shelf, or a grid of heights made with noise, behind the main thing'],
], NAMES = new Set(['orange', 'gold', 'silver', 'copper', 'bronze', 'paint', 'painted', 'gloss', 'glossy', 'rock', 'skin', 'roof', 'tar', 'tree bark', 'earth', 'tin', 'canvas', 'road', 'carbon', 'scales', 'peel', 'woods', 'iron', 'tree']); // also colours, or other things
const canon = (w) => { for (const k of [w, ALSO[w], w.replace(/s$/, ''), `${w}s`, w.replace(/es$/, '')]) { if (SURFACES.includes(k)) return k; if (ALSO[k]) return ALSO[k]; } return null; };
/** What the wish names and the script leaves out → [{ word, text }], and how many things it names. */
export function wished(brief, code) {
  const said = String(brief).toLowerCase(), words = [...new Set((said.match(/[a-z]+/g) ?? []).filter((w) => !NAMES.has(w)))], asked = new Map(words.map((w) => [canon(w), w]).filter(([k]) => k)), used = new Set([...String(code).matchAll(/\b(?:surface|layer|photo|grass|land|model)\([^\n]*/g)].flatMap((m) => [...m[0].matchAll(/['"]([a-z _]+)['"]/gi)].flatMap((x) => { const t = x[1].toLowerCase().replaceAll('_', ' '); return [canon(t), ...t.split(' ').map(canon)]; })).filter(Boolean)), missing = [];
  if (/\bgrass\(/.test(code)) used.add('grass'); for (const near of [['wood', 'planks'], ['metal', 'rusty metal', 'painted metal', 'hull'], ['gravel', 'cobbles']]) if (near.some((k) => used.has(k))) for (const k of near) used.add(k);
  const things = THINGS.map(([a, b, how]) => ({ word: a.exec(said)?.[1], had: b.test(code), how })).filter((x) => x.word); for (const x of things) if (!x.had) missing.push({ word: x.word, text: `The wish says "${x.word}". ${x.how}.` });
  for (const [k, w] of asked) if (!used.has(k) && !(k === 'grass' && missing.some((m) => m.text.includes("'grass'")))) missing.push({ word: w, text: `The wish says "${w}". Nothing in the scene is made of it yet: surface(thing, '${k}'), or photo() with the real one from the shelf.` });
  return { missing, asked: things.length + asked.size };
}
/** How well a picture is made → { score, parts, differences }. `map`: the renderer's own map of it. `unused`: names on the shelf it leaves out. `brief` and `code`: the wish and the script. `mark`: 0 to 1 from a model that sees. */
export function craft(im, map, { unused = [], shelf = 0, mark = null, wishes = '', brief = '', code = '' } = {}) {
  const l = look(im), d = []; let dark = 0, white = 0; for (let i = 0; i < im.d.length; i += 3) { const v = im.d[i] * 0.21 + im.d[i + 1] * 0.72 + im.d[i + 2] * 0.07; dark += v < 8; white += v > 248; } dark /= im.w * im.h; white /= im.w * im.h;
  const L = l.lab[0], night = /\b(night|dark|moon|midnight|cave|candle)/i.test(wishes), low = night ? 0.12 : 0.38, light = clamp(1 - Math.max(0, low - L) / 0.25 - Math.max(0, L - 0.82) / 0.15) * clamp(1.15 - Math.max(0, dark - (night ? 0.5 : 0.1)) * 1.5 - white * 2);
  if (light < 0.8) d.push({ size: 1 - light, about: 'light', text: L < low ? `The picture is too dark: its average light is ${pct(L)} and ${pct(dark)} of it is black. Make the lights stronger, or add surroundings('sky').` : `The picture is too bright: ${pct(white)} of it is plain white. Make the lights or the surroundings weaker.` });
  const shares = (map?.names ?? []).map((name, i) => ({ name, i, called: map.called?.[i] ?? null, layers: map.layers?.[i] ?? 0, share: map.cells.filter((c) => c === i).length / map.cells.length })).filter((o) => o.share > 0.004), wide = (o) => /floor|land|ground|plane/i.test(`${o.name} ${o.called ?? ''}`), main = shares.filter((o) => !wide(o)).reduce((s, o) => s + o.share, 0), all = shares.reduce((s, o) => s + o.share, 0), lands = shares.some((o) => /land/i.test(o.name));
  const fill = shares.length ? clamp(lands ? all / 0.5 : main / 0.12) * clamp(2.6 - main * 2) : 0; if (fill < 0.8) d.push({ size: (1 - fill) * 0.9, about: 'framing', text: !shares.length ? 'None of the objects can be seen. Point the camera at them with camera((0, -10, 3), to=(0, 0, 1)).' : main < 0.12 && !lands ? `The things in the scene cover only ${pct(main)} of the picture. Bring the camera nearer or use a longer lens.` : 'One thing fills nearly the whole picture. Move the camera back.' });
  // Real things have fine detail nearly everywhere. A side with none was never told what it is made of.
  const bare = shares.map((o) => { const e = look(im, part(map, o.name, im.w, im.h)), fine = e ? (e.e[0] + e.e[1] + e.e[2]) / 3 : 0; return { ...o, fine, plain: clamp(1 - fine / 0.02) }; }), detail = bare.length ? 1 - bare.reduce((s, o) => s + o.share * o.plain, 0) / Math.max(0.01, all) : 0;
  for (const o of bare.filter((x) => x.plain > 0.5 && x.share > 0.03 && !x.layers).sort((a, b) => b.share * b.plain - a.share * a.plain).slice(0, 3)) d.push({ size: o.share * 2 * o.plain, about: `detail of ${o.name}`, text: `The object "${o.name}"${o.called ? ` (${o.called})` : ''} is smooth and plain, and it covers ${pct(o.share)} of the picture. Say what it is made of: surface(${o.called ?? `'${o.name}'`}, 'stone'), or photo() with a real surface from the shelf.` });
  const uses = shelf ? clamp(1 - unused.length / shelf) : 1; for (const u of unused.slice(0, 3)) d.push({ size: 0.5, about: `shelf ${u}`, text: `'${u}' is on the shelf and not in the scene. The owner gave it, or it was fetched for this. Use it where it belongs.` });
  const { missing, asked } = brief && code ? wished(brief, code) : { missing: [], asked: 0 }, wish = asked ? 1 - missing.length / asked : 1; for (const m of missing.slice(0, 3)) d.push({ size: 0.7, about: `wish ${m.word}`, text: m.text });
  // What a thing is made of is said with surface(), layer() or photo(). A scene of plain forms is a toy, however well it is lit.
  const made = shares.length ? shares.filter((o) => o.layers).reduce((s, o) => s + o.share, 0) / all : 0, many = clamp(shares.length / 8), parts = { light, fill, detail, made, ...(shelf ? { uses } : {}), ...(asked ? { wish } : {}), things: many }, WEIGHT = { light: 0.18, fill: 0.14, detail: 0.2, made: 0.2, uses: 0.08, wish: 0.14, things: 0.06 }, own = Object.entries(parts).reduce((s, [k, v]) => s + v * WEIGHT[k], 0) / Object.keys(parts).reduce((s, k) => s + WEIGHT[k], 0);
  return { score: mark === null ? own * 0.8 : own * 0.5 + mark * 0.5, parts: mark === null ? parts : { ...parts, seen: mark }, differences: d.sort((a, b) => b.size - a.size).slice(0, 8), worst: 0, motion: null };
}
/** What a model that sees says about it → { mark, says }. */
export function readMark(text) { const m = /(\d+(?:\.\d+)?)\s*(?:\/\s*10|out of (?:10|ten))|(?:mark|score|rating)\D{0,12}(\d+(?:\.\d+)?)|^\s*(\d+(?:\.\d+)?)\b/im.exec(String(text ?? '')); const n = m ? Number(m[1] ?? m[2] ?? m[3]) : NaN; return { mark: n >= 0 && n <= 10 ? n / 10 : null, says: String(text ?? '').trim().slice(0, 900) }; }

