// THE SHELF: what a render may use that is not made of code. Photos of surfaces, 3D models, skies, and the ground of real places:
// files the owner gave, and public data from sites they approved. Each is copied to the render's own folder and kept with its
// source and licence, so a finished picture can say what is in it. A scene asks for them by name (assets/render/shelf.py).
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, normalize, relative, sep } from 'node:path';
import { readZip } from './extensions.mjs';
import { alikeLook, look } from './render-detail.mjs';
import { savePicture, tileOf } from './photo-tile.mjs';
import { fit, hex, mediaFacts, readFrame } from './render-look.mjs';

const PICTURE = /^\.(png|jpe?g|webp|bmp|tiff?)$/i, VIDEO = /^\.(mp4|mov|m4v|webm|mkv|gif)$/i, MODEL = /^\.(glb|gltf|obj|fbx|stl|ply|usd|usda|usdc|usdz)$/i, SKY = /^\.(hdr|exr)$/i, HEIGHTS = /^\.(npy|npz|hgt|asc)$/i, WORDS = /^\.(txt|md)$/i;
const MOST = 400_000_000;
/** What kind of file this is by its name alone: picture, video, model, sky, heights, words or zip. */
export const kindOf = (file) => { const e = extname(file.replace(/[?#].*$/, '')); return PICTURE.test(e) ? 'picture' : VIDEO.test(e) ? 'video' : MODEL.test(e) ? 'model' : SKY.test(e) ? 'sky' : HEIGHTS.test(e) ? 'heights' : WORDS.test(e) ? 'words' : /^\.zip$/i.test(e) ? 'zip' : null; };

// One material often comes as several pictures: its colours, its heights, how rough it is.
const EDGE = '(?=[_\\-. \\d]|$)', MAPS = [['color', 'diff(?:use)?|col(?:ou?r)?|albedo|base[_ ]?colou?r'], ['height', 'disp(?:lacement)?|height|bump'], ['rough', 'rough(?:ness)?'], ['metal', 'metal(?:ness|lic)?'], ['other', 'nor(?:mal)?(?:[_ ]?(?:gl|dx|opengl|directx))?|ao|ambient[_ ]?occlusion|arm|opacity|mask|spec(?:ular)?|gloss']].map(([k, r]) => [k, new RegExp(`(?<=[_\\-. ])(?:${r})${EDGE}`, 'i')]);
export function mapOf(file) { const stem = basename(file, extname(file)); for (const [kind, re] of MAPS) { const m = re.exec(stem); if (m) return { kind, stem: stem.slice(0, m.index).replace(/[_\-. ]+$/, '').toLowerCase() || stem.toLowerCase() }; } return null; }

const lean = (l) => (l.lean[0] + l.lean[1] + l.lean[2]) / 3, straight = (l) => l.ways.slice(0, 3).map((w) => Math.max(...w) * w.length), spread = (v) => Math.max(...v) - Math.min(...v);
/** What a picture says about itself: is it a close-up of one material, does it have rows in it, does it meet itself at its edges? */
export function pictureFacts(im) {
  const l = look(im), q = [0, 1, 2, 3].map((k) => look(im, (x, y) => (x < im.w / 2) === (k % 2 === 0) && (y < im.h / 2) === (k < 2))), same = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]].map(([a, b]) => alikeLook(q[a], q[b]));
  const rows = straight(l), hue = Math.max(...q.map((x) => Math.hypot(x.lab[1] - l.lab[1], x.lab[2] - l.lab[2]))), at = (x, y) => (y * im.w + x) * 3, step = (a, b) => Math.abs(im.d[a] - im.d[b]) + Math.abs(im.d[a + 1] - im.d[b + 1]) + Math.abs(im.d[a + 2] - im.d[b + 2]);
  let seam = 0, near = 1; for (let i = 0; i < im.h; i += 1) { seam += step(at(0, i), at(im.w - 1, i)) / im.h; near += step(at(im.w >> 1, i), at((im.w >> 1) - 1, i)) / im.h; } for (let i = 0; i < im.w; i += 1) { seam += step(at(i, 0), at(i, im.h - 1)) / im.w; near += step(at(i, im.h >> 1), at(i, (im.h >> 1) - 1)) / im.w; }
  const even = spread(q.map((x) => x.lab[0])) < 0.05 && hue < 0.012, loose = Math.max(...rows) < 1.4, joints = rows[0] > 2.5 && lean(l) > 0.1, lines = (k) => l.ways.slice(0, 3).reduce((s, w) => s + w[k] + (w[(k + 1) % 12] + w[(k + 11) % 12]) / 2, 0), up = lines(0), flat = lines(6);
  return { colour: hex(l.rgb), loose, tiles: seam / near < 1.2, joints, ...(joints && up > flat * 1.6 ? { rows: 'up' } : {}), material: even && (Math.min(...same) > 0.8 || rows[0] > 3) };
}
/** How many rows of bricks or boards a photo shows, from how often its lines come back: null when they do not come back evenly. */
export function rowsOf(im, up = false) {
  const n = up ? im.w : im.h, m = up ? im.h : im.w, v = new Float64Array(n); for (let i = 0; i < n; i += 1) for (let j = 0; j < m; j += 1) { const k = (up ? j * im.w + i : i * im.w + j) * 3; v[i] += (im.d[k] * 0.21 + im.d[k + 1] * 0.72 + im.d[k + 2] * 0.07) / m; }
  const mean = v.reduce((a, b) => a + b, 0) / n, all = v.reduce((a, b) => a + (b - mean) ** 2, 0) / n, back = (d) => { let s = 0; for (let i = 0; i + d < n; i += 1) s += (v[i] - mean) * (v[i + d] - mean); return s / (n - d) / (all + 1e-9); }; if (all < 4) return null;
  const at = Array.from({ length: Math.floor(n / 2) + 1 }, (_, d) => (d < 4 ? 0 : back(d))), top = Math.max(...at); if (top < 0.35) return null; const d = at.findIndex((x, i) => i > 4 && x > top * 0.8 && x >= at[i - 1] && x >= (at[i + 1] ?? 0)); if (d < 0) return null;
  const [a, b, c] = [at[d - 1], at[d], at[d + 1] ?? 0], off = a - 2 * b + c ? (a - c) / (2 * (a - 2 * b + c)) : 0; return n / (d + Math.max(-0.5, Math.min(0.5, off)));
}
const ROW = 0.075; // metres from one row of bricks to the next, mortar included
/** A photo laid again and again, seen at several distances: how it would look on an object, without rendering it. */
async function photoLooks(ffmpeg, file, { width, height, tiles }, signal) {
  const out = []; for (const dots of [48, 96, 192, 384]) {
    const w = dots, h = Math.max(8, Math.round((dots * height) / width)), im = await readFrame(ffmpeg, file, { width: w, height: h, signal }), d = Buffer.alloc(192 * 192 * 3), fold = (i, n) => { const m = i % (tiles ? n : 2 * n); return m < n ? m : 2 * n - 1 - m; };
    for (let y = 0; y < 192; y += 1) for (let x = 0; x < 192; x += 1) { const a = (fold(y, h) * w + fold(x, w)) * 3, b = (y * 192 + x) * 3; d[b] = im.d[a]; d[b + 1] = im.d[a + 1]; d[b + 2] = im.d[a + 2]; } out.push({ dots, look: look({ w: 192, h: 192, d }) });
  } return out;
}

const told = (t) => `${t.from.title}${t.from.said ? ` (said about it: ${t.from.said})` : ''}`;
/** The files a model names in itself, as far as they lie in its own folder or below: an .obj its materials and their pictures, a .gltf its shapes and pictures. */
export function partsOf(file) {
  const home = realpathSync(dirname(file)), out = new Set(), near = (name) => { const p = normalize(join(home, String(name).replace(/\\/g, '/'))); if (!p.startsWith(home + sep) || !existsSync(p)) return null; const r = realpathSync(p); return r.startsWith(home + sep) && statSync(r).isFile() ? r : null; }, take = (n) => { const p = n && near(n); if (p) out.add(p); return p; };
  if (/\.gltf$/i.test(file)) { let g = {}; try { g = JSON.parse(readFileSync(file, 'utf8')); } catch { throw Error('That .gltf model can not be read.'); } for (const x of [...(g.buffers ?? []), ...(g.images ?? [])]) if (typeof x.uri === 'string' && !/^data:/.test(x.uri) && !take(decodeURIComponent(x.uri))) throw Error(`That model needs ${x.uri.slice(0, 80)}, which is not beside it.`); }
  if (/\.obj$/i.test(file)) for (const m of readFileSync(file, 'utf8').matchAll(/^mtllib (.+)$/gm)) { const mtl = take(m[1].trim()); if (mtl) for (const t of readFileSync(mtl, 'utf8').matchAll(/^\s*(?:map_\w+|bump|disp|norm|refl)\s+(.+)$/gim)) take(t[1].trim().replace(/^(?:-\w+(?:\s+-?[\d.]+)*\s+)+/, '')); }
  return [...out];
}
const clean = (s) => String(s ?? '').replace(/[\x00-\x1f]+/g, ' ').trim().slice(0, 300);
/** Keeps itself in `dir` (shelf.json), so that a saved render finds its things again. */
export function createShelf({ dir, ffmpeg, signal = null }) {
  mkdirSync(dir, { recursive: true, mode: 0o700 }); const list = join(dir, 'shelf.json'), things = new Map(existsSync(list) ? JSON.parse(readFileSync(list, 'utf8')).map((t) => [t.name, t]) : []);
  const save = () => writeFileSync(list, JSON.stringify([...things.values()]), { mode: 0o600 });
  const nameFor = (said) => { const base = clean(said).toLowerCase().replace(/\.[a-z0-9]{2,5}$/, '').replace(/(^|[_\-. ])(\d+k|jpe?g|png|hdri?|final|copy)(?=[_\-. ]|$)/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'a$1').slice(0, 32) || 'thing'; let n = base, i = 2; while (things.has(n)) n = `${base}_${i++}`; return n; };
  const keep = (file) => { const s = statSync(file); if (!s.isFile()) throw Error('That is not a file.'); if (s.size > MOST) throw Error('That file is over 400 MB.'); const b = readFileSync(file), sha = createHash('sha256').update(b).digest('hex'), to = join(dir, `${sha.slice(0, 16)}${extname(file).toLowerCase()}`); writeFileSync(to, b, { mode: 0o600 }); return { file: to, sha256: sha, bytes: s.size }; };
  const add = (name, e, from = {}) => { const t = { name, ...e, from: { title: clean(from.title) || name, author: clean(from.author) || null, source: clean(from.source) || null, licence: clean(from.licence) || null, credit: clean(from.credit) || null, said: clean(from.said) || null } }; things.set(name, t); save(); return t; };
  const shelf = {
    things, save, get size() { return things.size; },
    /** A photo of a material. `maps` when it comes as several pictures: { color, height, rough, metal }. `material`: true when it was
     *  said to be one, false for a sign or a painting; otherwise the photo itself says. One that does not meet itself at its edges is
     *  straightened and cut until it does (lib/photo-tile.mjs); the whole photo is kept too. `wide`: metres it is across. */
    async photo(file, { name = basename(file), maps = null, wide = null, material = null, from } = {}) {
      let facts = await mediaFacts(ffmpeg, maps?.color ?? file); const small = async (f, a) => readFrame(ffmpeg, f, { width: 256, height: Math.max(16, Math.round((256 * a.height) / a.width)), signal }), kept = keep(maps?.color ?? file), own = maps ? Object.fromEntries(Object.entries(maps).filter(([k]) => k !== 'other').map(([k, p]) => [k, keep(p).file])) : null; let says = pictureFacts(await small(kept.file, facts)), cut = null;
      if (material !== null) says.material = material; if (own) says = { ...says, tiles: true, material: true };
      if (says.material && !says.tiles) {
        const [w, h] = Math.max(facts.width, facts.height) > 1600 ? fit(facts.width, facts.height, 1600) : [facts.width, facts.height], piece = tileOf(await readFrame(ffmpeg, kept.file, { width: w, height: h, signal })), to = join(dir, `${kept.sha256.slice(0, 16)}-laid.png`); await savePicture(ffmpeg, piece, to, { signal });
        cut = { whole: kept.file, file: to, evened: true }; if (wide) wide *= piece.w / w; facts = { width: piece.w, height: piece.h }; says = { ...pictureFacts(await small(to, facts)), tiles: true, material: true };
      }
      if (!wide && says.joints && /brick/i.test(`${name} ${from?.title ?? ''} ${from?.said ?? ''}`)) { const rows = rowsOf(await small(cut?.file ?? kept.file, facts), says.rows === 'up'); if (rows) { wide = rows * ROW * (says.rows === 'up' ? 1 : facts.width / facts.height); says.guessed = true; } }
      return add(nameFor(name), { kind: 'photo', ...kept, ...cut, ...(own ? { maps: own } : {}), width: facts.width, height: facts.height, ...says, ...(wide ? { wide: Number(wide.toPrecision(3)) } : {}), looks: says.material ? await photoLooks(ffmpeg, cut?.file ?? kept.file, { ...facts, tiles: says.tiles }, signal) : [] }, from);
    },
    /** A model, with the parts it names: materials and pictures that lie in its folder or below. Nothing else there is taken. */
    model(file, { name = basename(file), from } = {}) {
      const n = nameFor(name), parts = partsOf(file); if (!parts.length) return add(n, { kind: 'model', ...keep(file) }, from); const to = join(dir, n), home = dirname(file); let total = 0;
      for (const p of [file, ...parts]) { if ((total += statSync(p).size) > MOST) throw Error('That model is over 400 MB with its parts.'); const at = join(to, relative(home, p)); mkdirSync(dirname(at), { recursive: true }); copyFileSync(p, at); } return add(n, { kind: 'model', file: join(to, basename(file)), folder: to, sha256: createHash('sha256').update(readFileSync(file)).digest('hex') }, from);
    },
    sky(file, { name = basename(file), from } = {}) { return add(nameFor(name), { kind: 'sky', ...keep(file) }, from); },
    /** A real place: its elevation, its picture from above, or both. `metres`: how wide it is. */
    async land({ heights = null, picture = null, metres = null, name = basename(heights ?? picture), from }) {
      const h = heights ? keep(heights) : null; let p = null; if (picture) { await mediaFacts(ffmpeg, picture); p = keep(picture); }
      return add(nameFor(name), { kind: 'land', ...(p ?? h), ...(h ? { heights: h.file } : {}), picture: Boolean(p), ...(metres ? { metres } : {}) }, from);
    },
    /** What the scene gets: names and files, nothing else. */
    job: () => Object.fromEntries([...things.values()].map(({ name, looks: _, from: _f, sha256: _s, bytes: _b, folder: _d, ...e }) => [name, e])),
    /** What the coder reads. */
    lines: () => [...things.values()].map((t) => ({
      photo: t.material === false ? `photo(thing, '${t.name}', fit=True)   puts this picture once over the whole front of a thing, for a sign, a label or a painting: ${told(t)}` : `photo(thing, '${t.name}', scale=${t.wide ?? 1}${t.rows === 'up' && /brick|block|masonry|stone wall/i.test(told(t)) ? ', turn=90' : ''})   covers a thing with this real surface: ${told(t)}. scale is how wide the photo is laid, in units${t.wide ? `; ${t.guessed ? 'going by the size of a brick it is about' : 'it is truly'} that wide in metres` : ''}${t.rows === 'up' ? '. In the photo its rows stand upright: turn=90 lays them flat' : ''}`,
      model: `model('${t.name}', (x, y, 0), size=2, turn=(0, 0, 0))   puts this real model in the scene and returns it: ${told(t)}. The place is where it stands`,
      sky: `sky('${t.name}', strength=1, turn=0)   this real sky all around, for the light too: ${told(t)}. Use it instead of surroundings()`,
      land: `land('${t.name}', size=12, height=1)   this real place${t.heights ? ' with its true hills' : ', flat'}${t.picture ? ' and its picture from above' : ''}: ${told(t)}. Returns it, middle at (0, 0). Put the camera low, or high for a view from the air`,
    })[t.kind]),
    photos: () => [...things.values()].filter((t) => t.kind === 'photo' && t.material !== false).flatMap((t) => t.looks.map((l) => ({ name: t.name, photo: true, ...l }))),
    skies: () => [...things.values()].filter((t) => t.kind === 'sky').map((t) => t.name),
    credits: (used = null) => [...things.values()].filter((t) => !used || used.has(t.name)).map((t) => `${t.from.title}${t.from.author ? `, by ${t.from.author}` : ''}\n  Used as: ${t.name} (${t.kind})\n  From: ${t.from.source ?? 'a file the owner gave'}\n  Licence: ${t.from.licence ?? 'not said; the owner gave this file'}${t.from.credit ? `\n  Credit to show: ${t.from.credit}` : ''}\n  SHA-256: ${t.sha256 ?? '-'}`).join('\n\n'),
    /** Copies what a finished scene uses to a folder next to it → the lines that tell the script where they are. */
    pack(to, used) {
      const got = [...things.values()].filter((t) => used.has(t.name)); if (!got.length) return ''; mkdirSync(to, { recursive: true }); const put = (f) => { copyFileSync(f, join(to, basename(f))); return basename(f); }, py = (v) => (v === true ? 'True' : v === false ? 'False' : v === null ? 'None' : typeof v === 'number' ? String(v) : JSON.stringify(v));
      const job = shelf.job(), body = got.map((t) => { const e = job[t.name], at = (v) => { if (!t.folder) return `os.path.join(_here, ${JSON.stringify(put(v))})`; cpSync(t.folder, join(to, basename(t.folder)), { recursive: true }); return `os.path.join(_here, ${JSON.stringify(basename(t.folder))}, ${JSON.stringify(relative(t.folder, v))})`; }; return `    ${JSON.stringify(t.name)}: {${Object.entries(e).filter(([k]) => k !== 'name').map(([k, v]) => `${JSON.stringify(k)}: ${k === 'file' || k === 'heights' || k === 'whole' ? at(v) : k === 'maps' ? `{${Object.entries(v).map(([m, f]) => `${JSON.stringify(m)}: ${at(f)}`).join(', ')}}` : py(v)}`).join(', ')}},`; });
      return `_here = os.path.join(os.path.dirname(os.path.abspath(__file__ if "__file__" in globals() else bpy.data.filepath)), ${JSON.stringify(basename(to))})\nSHELF.update({\n${body.join('\n')}\n})\n`;
    },
  };
  return shelf;
}
/** Which things on the shelf a script asks for. */
export const usedOf = (code, shelf) => new Set([...shelf.things.keys()].filter((n) => new RegExp(`\\b(?:photo|model|sky|land)\\([^\\n]*['"]${n}['"]`).test(code)));

/** What a zip holds: a model with its parts → { model }, or the pictures of one material by what their names say → { maps }. */
export function unzipThing(buf, to) {
  const files = readZip(buf).filter((e) => !e.symlink && !e.name.endsWith('/') && !/(^|\/)(\.|__MACOSX)/.test(e.name)), models = files.filter((e) => kindOf(e.name) === 'model').sort((a, b) => a.name.split('/').length - b.name.split('/').length || Number(/\.glb$/i.test(b.name)) - Number(/\.glb$/i.test(a.name))); let total = 0;
  const put = (e, at) => { if ((total += e.usize) > MOST) throw Error('What is in that zip is over 400 MB.'); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, e.read(), { mode: 0o600 }); return at; }; mkdirSync(to, { recursive: true });
  if (models.length) { let model = null; for (const e of files) if (['model', 'picture'].includes(kindOf(e.name)) || /\.(mtl|bin)$/i.test(e.name)) { const p = normalize(e.name); if (p.startsWith('..') || p.startsWith(sep)) continue; const at = put(e, join(to, p)); if (e === models[0]) model = at; } return { model }; }
  const maps = {}; for (const e of files) { const m = kindOf(e.name) === 'picture' ? mapOf(e.name) : null; if (m && m.kind !== 'other' && !maps[m.kind]) maps[m.kind] = put(e, join(to, `${m.kind}${extname(e.name).toLowerCase()}`)); }
  if (!maps.color) throw Error('There is no model and no colour picture in that zip.'); return { maps };
}
