// PUBLIC DATA FOR RENDERS: free photos of materials, skies and models, and the true hills and satellite picture of any place on earth.
// Nothing is fetched before the owner said yes to that site, by button or by voice, or approved it for good. Every file keeps its
// source and licence. The sites know the program by its name only: no names, no keys, nothing about the owner or the picture.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, posix } from 'node:path';
import { mapOf } from './render-shelf.mjs';
import { readFrame, runMedia } from './render-look.mjs';

const AGENT = 'Kingmaker/1.0 (3D scene builder)', DAY = 86_400_000;
/** The sites, what they give and on what terms. */
export const SITES = {
  assets: { name: 'Poly Haven', origin: 'https://api.polyhaven.com', files: /^https:\/\/dl\.polyhaven\.(?:org|com)\//, gives: 'free photo surfaces, skies and models', licence: 'CC0 1.0', credit: 'Powered by Poly Haven (polyhaven.com)' },
  hills: { name: 'Terrain Tiles on AWS', origin: 'https://s3.amazonaws.com', tile: (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`, most: 15, gives: 'the height of the ground', licence: 'open data; credit to its sources', credit: 'Terrain Tiles (Mapzen, Linux Foundation) from registry.opendata.aws/terrain-tiles. SRTM and GMTED2010 data courtesy of the U.S. Geological Survey. Other sources: github.com/tilezen/joerd/blob/master/docs/attribution.md' },
  usa: { name: 'USGS The National Map', origin: 'https://basemap.nationalmap.gov', tile: (z, x, y) => `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${x}`, most: 16, gives: 'pictures from the air, United States', licence: 'United States government data, no use constraints', credit: 'Imagery: U.S. Geological Survey, The National Map', covers: ({ lat, lon }) => (lat > 24.4 && lat < 49.4 && lon > -125 && lon < -66.9) || (lat > 18.8 && lat < 22.4 && lon > -160.4 && lon < -154.7) },
  world: { name: 'EOX Sentinel-2 cloudless 2016', origin: 'https://tiles.maps.eox.at', tile: (z, x, y) => `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/${z}/${y}/${x}.jpg`, most: 14, gives: 'satellite pictures of the whole world', licence: 'CC BY 4.0', credit: 'EOXCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017)' },
  names: { name: 'OpenStreetMap place search', origin: 'https://nominatim.openstreetmap.org', gives: 'where a named place is', licence: 'ODbL', credit: '© OpenStreetMap contributors (openstreetmap.org/copyright)' },
};

const words = (t) => [...new Set(String(t).toLowerCase().match(/[a-z]{3,}/g) ?? [])].map((w) => w.replace(/(?<=[a-z]{3})(?:es|s)$/, '')).filter((w) => !/^(the|and|with|from|for|old|new|very|made|some|big|small)$/.test(w));
/** How well a thing in the collection fits the words asked. */
export function fits(asked, slug, a) { const name = words(`${slug.replace(/_/g, ' ')} ${a.name ?? ''}`), tags = words([...(a.tags ?? []), ...(a.categories ?? [])].join(' ')); let s = 0; for (const w of words(asked)) s += name.includes(w) ? 3 : tags.includes(w) ? 1.5 : 0; return s ? s + Math.min(0.5, (a.download_count ?? 0) / 2e6) : 0; }

/** "36.36, -84.31" or "36.36 N 84.31 W" → where that is. */
export function whereIs(text) {
  const t = String(text ?? ''), m = /(-?\d{1,2}\.\d+)\s*°?\s*([NS])?\s*[, ]\s*(-?\d{1,3}\.\d+)\s*°?\s*([EW])?/i.exec(t); if (!m) return null; const lat = Number(m[1]) * (/s/i.test(m[2] ?? '') ? -1 : 1), lon = Number(m[3]) * (/w/i.test(m[4] ?? '') ? -1 : 1); return Math.abs(lat) <= 85 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}
const EARTH = 40_075_016.686, spot = ({ lat, lon }, z) => { const n = 256 * 2 ** z, r = (lat * Math.PI) / 180; return { x: ((lon + 180) / 360) * n, y: ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n }; };
/** The tiles that cover a square of ground, and where the square lies in them. */
export function tilesFor(at, metres, { most, dots = 640 }) {
  const wide = (EARTH * Math.cos((at.lat * Math.PI) / 180)) / 256, z = Math.max(1, Math.min(most, Math.round(Math.log2((wide * dots) / metres)))), side = Math.max(16, Math.round((metres * 2 ** z) / wide)), c = spot(at, z), left = Math.round(c.x - side / 2), top = Math.max(0, Math.min(256 * 2 ** z - side, Math.round(c.y - side / 2))), tiles = [];
  for (let y = Math.floor(top / 256); y <= Math.floor((top + side - 1) / 256); y += 1) for (let x = Math.floor(left / 256); x <= Math.floor((left + side - 1) / 256); x += 1) tiles.push({ z, x: ((x % 2 ** z) + 2 ** z) % 2 ** z, y, at: [x * 256 - left, y * 256 - top] }); return { z, side, tiles };
}
/** Rows of numbers as a file NumPy reads. */
export function npy(values, rows, cols) { const head = `{'descr': '<f4', 'fortran_order': False, 'shape': (${rows}, ${cols}), }`, pad = 64 - ((10 + head.length + 1) % 64), h = Buffer.from(`${head}${' '.repeat(pad)}\n`), size = Buffer.alloc(2); size.writeUInt16LE(h.length); return Buffer.concat([Buffer.from([0x93]), Buffer.from('NUMPY'), Buffer.from([1, 0]), size, h, Buffer.from(Float32Array.from(values).buffer)]); }

/** May this be fetched? A site the owner approved for good is not asked about. Any other gets one question, by button or by voice, for this render. */
export function createConsent({ approved = [], ask = null, log = () => {} }) {
  const said = new Map(); return (site, why) => { if (approved.includes(site.origin)) return Promise.resolve(true); if (!said.has(site.origin)) said.set(site.origin, !ask ? Promise.resolve(false) : Promise.resolve(ask({ title: `Fetch from ${site.name}?`, yes: 'Yes, for this render', timeoutMs: 30 * 60_000, body: `${why}\n\n${site.gives ? `It gives ${site.gives}. ` : ''}${site.licence ? `Licence: ${site.licence}. ` : ''}Only the address, the search words or the place are sent, nothing about you.` })).then((r) => { if (!r.ok) log(`  ${site.name} was not used: no yes.`); return Boolean(r.ok); })); return said.get(site.origin); };
}
export function createPublicData({ state, allowed: may, ffmpeg, choose = null, fetchImpl = fetch, log = () => {}, signal = null, now = Date.now, detail = '2k' }) {
  const kept = join(state, 'public-assets'); let wished = null; mkdirSync(kept, { recursive: true, mode: 0o700 }); const dir = () => mkdtempSync(join(kept, 'got-'));
  const allowed = (site, why) => may(site, site === SITES.assets && wished ? `The scene could use real: ${wished.join(', ')}.` : why);
  const get = async (url, { most = 60_000_000, only = null } = {}) => {
    const u = new URL(url); if (u.protocol !== 'https:' || u.username || u.password || (only && !only.test(url))) throw Error('That address is not one of this site.');
    const r = await fetchImpl(url, { redirect: 'error', headers: { 'user-agent': AGENT }, signal: AbortSignal.any([AbortSignal.timeout(120_000), ...(signal ? [signal] : [])]) }); if (!r.ok) { await r.body?.cancel(); throw Object.assign(Error(r.status === 429 ? `${u.host} asks to wait: too many requests.` : `${u.host} answered ${r.status}.`), { status: r.status }); }
    const got = []; let n = 0; for await (const b of r.body) { if ((n += b.length) > most) throw Error('That file is too big.'); got.push(Buffer.from(b)); } return Buffer.concat(got);
  };
  const json = async (url, days = 7) => { const f = join(kept, `${createHash('sha256').update(url).digest('hex').slice(0, 24)}.json`); if (existsSync(f) && now() - statSync(f).mtimeMs < days * DAY) return JSON.parse(readFileSync(f, 'utf8')); const b = await get(url), v = JSON.parse(b.toString('utf8')); writeFileSync(f, b, { mode: 0o600 }); return v; };
  /** Finds one thing of a kind ('textures', 'hdris', 'models') by words, and Open JEV picks among the nearest. */
  const pick = async (type, asked) => {
    const all = await json(`${SITES.assets.origin}/assets?type=${type}`), list = Object.entries(all).map(([slug, a]) => ({ slug, a, n: fits(asked, slug, a) })).filter((x) => x.n > 0 && /^[\w-]{1,80}$/.test(x.slug)).sort((x, y) => y.n - x.n).slice(0, 6); if (!list.length) return null;
    let i = 0; if (choose && list.length > 1 && list[0].n - list[1].n < 2.5) i = await choose({ question: `Which one fits "${String(asked).slice(0, 120)}" best?`, context: '', options: list.map(({ slug, a }) => `${a.name ?? slug}: ${[...(a.categories ?? []), ...(a.tags ?? [])].slice(0, 8).join(', ')}`), signal }).catch(() => 0) ?? 0; const { slug, a } = list[i] ?? list[0];
    return { slug, a, files: await json(`${SITES.assets.origin}/files/${slug}`), from: { title: a.name ?? slug, author: Object.keys(a.authors ?? {}).join(', '), source: `https://polyhaven.com/a/${slug}`, licence: SITES.assets.licence, credit: SITES.assets.credit } };
  };
  /** The file for a size and one of the formats, in what the site says about one map. */
  const size = (v, formats) => { const by = v?.[detail] ?? v?.['2k'] ?? v?.['1k'] ?? Object.values(v ?? {})[0], k = formats.find((f) => by?.[f]?.url); return k ? by[k] : null; };
  const save = async (f, to) => { const b = await get(f.url, { most: 200_000_000, only: SITES.assets.files }); if (f.md5 && createHash('md5').update(b).digest('hex') !== f.md5) throw Error('That file did not arrive whole.'); mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, b, { mode: 0o600 }); return to; };
  const tiles = async (site, at, metres, dots, each) => { const plan = tilesFor(at, metres, { most: site.most, dots }), d = dir(); let missing = 0; for (let i = 0; i < plan.tiles.length; i += 4) await Promise.all(plan.tiles.slice(i, i + 4).map(async (t, k) => { let b; try { b = await get(site.tile(t.z, t.x, t.y), { most: 4_000_000 }); } catch (e) { if (e.status === 404 || e.status === 400) { missing += 1; return; } throw e; } const f = join(d, `${i + k}.tile`); writeFileSync(f, b, { mode: 0o600 }); each(await readFrame(ffmpeg, f, { width: 256, height: 256, signal }), t, plan.side); })); if (missing === plan.tiles.length) throw Error(`${site.name} has nothing for that place.`); return { ...plan, d }; };
  const self = {
    /** All that will be asked for, so that one question covers it. */
    plan(list) { wished = list.slice(0, 8); },
    /** A real surface: its colours, heights and roughness. */
    async material(shelf, asked) {
      if (!(await allowed(SITES.assets, `The scene needs a real surface: ${asked}.`))) return null; const p = await pick('textures', asked); if (!p) { log(`  Poly Haven has no surface for "${asked}".`); return null; } const d = dir(), maps = {};
      for (const [key, v] of Object.entries(p.files)) { const kind = mapOf(`x_${key}`)?.kind; if (!kind || kind === 'other' || maps[kind]) continue; const f = size(v, kind === 'color' ? ['jpg', 'png'] : ['png', 'jpg', 'exr']); if (f) maps[kind] = await save(f, join(d, `${kind}${extname(new URL(f.url).pathname)}`)); }
      if (!maps.color) throw Error(`${p.from.title} came without its colours.`); const mm = Number(p.a.dimensions?.[0]); return shelf.photo(maps.color, { name: p.slug, maps, wide: mm > 50 && mm < 50_000 ? mm / 1000 : null, from: p.from });
    },
    async sky(shelf, asked) { if (!(await allowed(SITES.assets, `The scene needs a real sky: ${asked}.`))) return null; const p = await pick('hdris', asked), f = p && size(p.files.hdri, ['hdr', 'exr']); if (!f) { log(`  Poly Haven has no sky for "${asked}".`); return null; } return shelf.sky(await save(f, join(dir(), `${p.slug}${extname(new URL(f.url).pathname)}`)), { name: p.slug, from: p.from }); },
    async model(shelf, asked) {
      if (!(await allowed(SITES.assets, `The scene needs a real model: ${asked}.`))) return null; const p = await pick('models', asked), f = p && size(p.files.gltf, ['gltf']); if (!f) { log(`  Poly Haven has no model of "${asked}".`); return null; }
      const d = dir(), main = await save(f, join(d, `${p.slug}.gltf`)); for (const [rel, part] of Object.entries(f.include ?? {})) { const at = posix.normalize(rel); if (at.startsWith('..') || posix.isAbsolute(at) || /[\\\x00-\x1f]/.test(at)) throw Error('That model names a file outside its own folder.'); await save(part, join(d, at)); } return shelf.model(main, { name: p.slug, from: p.from });
    },
    /** Where a named place is. */
    async find(name) { if (!(await allowed(SITES.names, `The scene is about a real place: ${name}. I need to know where it is.`))) return null; const r = await json(`${SITES.names.origin}/search?format=jsonv2&limit=1&q=${encodeURIComponent(String(name).slice(0, 120))}`, 90), p = r?.[0]; return p ? { lat: Number(p.lat), lon: Number(p.lon), name: String(p.display_name ?? name).slice(0, 120) } : null; },
    /** A square of ground: its height and its picture from above. Either one alone is still worth having. */
    async place(shelf, at, { metres = 12_000, name = null } = {}) {
      const title = name ?? `${at.lat.toFixed(3)}, ${at.lon.toFixed(3)}`, why = `The scene is about a real place: ${title}.`; let heights = null, picture = null; const credits = [];
      if (await allowed(SITES.hills, why)) try { let v = null, n = 0; const p = await tiles(SITES.hills, at, metres, 512, (im, t, side) => { n = side; v ??= new Float32Array(side * side); for (let y = 0; y < 256; y += 1) for (let x = 0; x < 256; x += 1) { const X = x + t.at[0], Y = y + t.at[1]; if (X >= 0 && Y >= 0 && X < side && Y < side) { const i = (y * 256 + x) * 3; v[Y * side + X] = im.d[i] * 256 + im.d[i + 1] + im.d[i + 2] / 256 - 32768; } } }); heights = join(p.d, 'heights.npy'); writeFileSync(heights, npy(v, n, n)); credits.push(SITES.hills); } catch (e) { if (signal?.aborted) throw e; log(`  ${e.message}`); }
      const above = SITES.usa.covers(at) ? SITES.usa : SITES.world; if (await allowed(above, why)) try { let v = null, n = 0; const p = await tiles(above, at, metres, 1024, (im, t, side) => { n = side; v ??= Buffer.alloc(side * side * 3); for (let y = 0; y < 256; y += 1) for (let x = 0; x < 256; x += 1) { const X = x + t.at[0], Y = y + t.at[1]; if (X >= 0 && Y >= 0 && X < side && Y < side) im.d.copy(v, (Y * side + X) * 3, (y * 256 + x) * 3, (y * 256 + x) * 3 + 3); } }); const raw = join(p.d, 'above.ppm'); writeFileSync(raw, Buffer.concat([Buffer.from(`P6\n${n} ${n}\n255\n`), v])); await runMedia(ffmpeg, ['-v', 'error', '-y', '-i', raw, join(p.d, 'above.png')], { signal }); picture = join(p.d, 'above.png'); credits.push(above); } catch (e) { if (signal?.aborted) throw e; log(`  ${e.message}`); }
      if (!heights && !picture) return null; return shelf.land({ heights, picture, metres, name: title, from: { title: `${title}, ${metres >= 1000 ? `${(metres / 1000).toFixed(metres < 10_000 ? 1 : 0)} km` : `${metres} m`} wide`, source: credits.map((c) => c.name).join(' and '), licence: credits.map((c) => `${c.name}: ${c.licence}`).join('; '), credit: credits.map((c) => c.credit).join('. ') } });
    },
  };
  return self;
}
