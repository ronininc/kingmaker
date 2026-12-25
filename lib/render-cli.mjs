// `kingmaker render "a farm house at sunset" --like photo.jpg --use wall.png --place "36.36, -84.31"` — the render loop from a
// terminal and in the app: everything given is looked at together, a scene is written as code with the real things in it, rendered
// in Blender, measured, and tried again until it is near.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { videoTools } from './ad-video.mjs';
import { askOwner } from './ask-owner.mjs';
import { verifiedStudioBlender } from './blender-replication.mjs';
import { connectWriter, knowledgeShards } from './bug-cli.mjs';
import { createDocSearch, createEvidence, createSorter, indexWords, loadEdgeCases, rememberFix, soundSorter, videoWords } from './bug-evidence.mjs';
import { minimalEnv } from './child-env.mjs';
import { VISION_NAMES } from './field-photo.mjs';
import { homeFolder } from './kingmaker-home.mjs';
import { researchOrigins } from './method-request.mjs';
import { resolvePaths } from './paths.mjs';
import { createConsent, createPublicData } from './public-assets.mjs';
import { gatherIdea } from './render-idea.mjs';
import { matchRender, rambling } from './render-loop.mjs';
import { kindOf } from './render-shelf.mjs';

const here = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url)), YOUTUBE = 'https://www.youtube.com', TYPES = /\.(png|jpe?g|webp|bmp|tiff?|gif|mp4|mov|m4v|webm|mkv)$/i;
const USAGE = `usage: kingmaker render "what it is" [--like PICTURE-OR-VIDEO] [--use FILE-OR-LINK]... [--place "LAT, LON" or "a name"] [--wide KM]
       [--shape 16:9] [--seconds N] [--no-public] [--minutes 120] [--tries 60] [--target 85] [--model NAME] [--server URL] [--out FOLDER] [--gpu] [--resume ID] [--json]
       --use takes pictures, videos, satellite footage, tutorials, models, skies, heights and notes. Say what one is for with a word before it: --use texture:wall.png`;
const ROLE = /^(look|texture|surface|satellite|sky|tutorial|heights|logo|sign|model|notes):(?!\/\/)(.+)$/i;
export function parseRenderArgs(args) {
  const o = { minutes: 120, tries: 60, target: 85, inputs: [] }, words = [], value = { '--minutes': 'minutes', '--tries': 'tries', '--target': 'target', '--model': 'model', '--server': 'server', '--out': 'out', '--resume': 'resume', '--place': 'place', '--wide': 'wide', '--shape': 'shape', '--seconds': 'seconds' }, flag = { '--json': 'json', '--gpu': 'gpu', '--no-public': 'noPublic' };
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i]; if (flag[a]) { o[flag[a]] = true; continue; } if (!a.startsWith('--')) { words.push(a); continue; } if (!value[a] && a !== '--like' && a !== '--use') throw Error(`unknown option ${a}`); const v = args[i += 1]; if (v === undefined || v.startsWith('--')) throw Error(`${a} needs a value`);
    if (value[a]) o[value[a]] = v; else { const m = a === '--use' ? ROLE.exec(v) : null; o.inputs.push({ ref: m ? m[2] : v, said: a === '--like' ? 'look like' : m ? m[1].toLowerCase() : '' }); }
  }
  o.brief = words.join(' ').trim(); for (const k of ['minutes', 'tries', 'target', 'wide', 'seconds']) if (o[k] !== undefined) o[k] = Number(o[k]); if (!(o.minutes > 0 && o.minutes <= 10_080)) throw Error('--minutes is from 1 to 10080 (a week)'); if (!Number.isInteger(o.tries) || o.tries < 1 || o.tries > 5000) throw Error('--tries is from 1 to 5000'); if (!(o.target > 0 && o.target <= 100)) throw Error('--target is a percent from 1 to 100');
  if (o.wide !== undefined && !(o.wide >= 0.1 && o.wide <= 500)) throw Error('--wide is from 0.1 to 500 kilometres'); if (o.seconds !== undefined && !(o.seconds > 0 && o.seconds <= 10)) throw Error('--seconds is from 1 to 10'); if (o.shape !== undefined) { const m = /^(\d{1,5}(?:\.\d+)?)[:x](\d{1,5}(?:\.\d+)?)$/.exec(o.shape), r = m ? Number(m[1]) / Number(m[2]) : 0; if (!(r >= 0.2 && r <= 5)) throw Error('--shape is like 16:9, 1:1 or 9:16'); o.shape = r >= 1 ? [1600, Math.round(1600 / r)] : [Math.round(1600 * r), 1600]; }
  if (!o.brief && !o.inputs.length && !o.place && !o.resume) throw Error('say what it should be, or name a picture or video to match with --like'); return o;
}
/** How to run a Python file in Blender here: a Python that has Blender in it, the signed Blender app, or `blender` on Linux. */
export async function findBlender({ env = process.env, platform = process.platform, cwd = tmpdir() } = {}) {
  const py = env.KINGMAKER_BPY_PYTHON; if (py) { if (!existsSync(py)) throw Error('KINGMAKER_BPY_PYTHON names a file that is not there.'); return [py]; }
  const app = (b) => [b, '--background', '--factory-startup', '--python-exit-code', '1', '--python']; if (platform === 'darwin') { if (!existsSync('/Applications/Blender.app')) throw Error('Blender is not in Applications. Get it from blender.org, then try again.'); return app(await verifiedStudioBlender(cwd)); }
  const found = (env.PATH ?? '').split(delimiter).filter(isAbsolute).map((d) => join(d, 'blender')).find((p) => existsSync(p)); if (!found) throw Error('Blender is not installed here.'); return app(found);
}
export function findFfmpeg(env = process.env) { const own = here('../bin/ffmpeg'), f = [own, videoTools({ env }).ffmpeg, ...(env.PATH ?? '').split(delimiter).filter(isAbsolute).map((d) => join(d, 'ffmpeg'))].find((p) => p && existsSync(p)); if (!f) throw Error('ffmpeg is not here, and it is needed to read pictures and videos.'); return f; }
/** A model here that can see pictures, through Ollama. Nothing leaves this machine. */
export function createEyes({ root, names, fetchImpl = fetch, model = names.find((n) => VISION_NAMES.test(n) && !/jev/i.test(n)) }) {
  if (!root || !model) return null; return Object.assign(async ({ images, prompt, signal }) => { const r = await fetchImpl(`${root}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.any([AbortSignal.timeout(300_000), ...(signal ? [signal] : [])]), body: JSON.stringify({ model, stream: false, think: false, options: { temperature: 0, num_ctx: 8192, num_predict: 500 }, messages: [{ role: 'user', content: prompt, images: images.map((p) => readFileSync(p).toString('base64')) }] }) }); if (!r.ok) throw Error(`HTTP ${r.status}`); const text = (await r.json()).message?.content?.trim(); if (!text) throw Error('it said nothing'); return text; }, { model });
}
const isTube = (host) => /(^|\.)youtube\.com$|^youtu\.be$/.test(host), GOOD = /^(?:image|video|model)\/|^application\/(?:octet-stream|zip|x-zip|x-tar|json|x-npy)|^text\/plain/;
/** A file on the web is fetched only from a site the owner approved, or said yes to when asked (`allowed`, see createConsent). */
export async function fetchReference(like, { state, approved = [], allowed = createConsent({ approved }), fetchImpl = fetch, run = spawnSync }) {
  if (!/^https?:/i.test(like)) { const p = resolve(like.replace(/^~(?=\/)/, homedir())); if (!existsSync(p) || !statSync(p).isFile()) throw Error(`There is no file ${like}`); return realpathSync(p); }
  const url = new URL(like), tube = isTube(url.hostname), origin = tube ? YOUTUBE : url.origin; if (url.protocol !== 'https:' || !(await allowed({ origin, name: tube ? 'YouTube' : url.host }, `You named this: ${like.slice(0, 300)}`))) throw Error(`${tube ? 'YouTube' : url.origin} is not one of your approved sites, so I did not fetch it. Save the file here and name it, or approve the site.`);
  mkdirSync(join(state, 'renders'), { recursive: true, mode: 0o700 }); const dir = mkdtempSync(join(state, 'renders', 'reference-'));
  if (tube) { const r = run('yt-dlp', ['--ignore-config', '--no-cache-dir', '--no-playlist', '--max-filesize', '200M', '-f', 'bv*[height<=720][ext=mp4]/b[height<=720]', '-o', join(dir, 'reference.%(ext)s'), '--', like], { env: minimalEnv(), timeout: 300_000 }); const f = readdirSync(dir).find((x) => TYPES.test(x)); if (!f) throw Error(r.error?.code === 'ENOENT' ? 'yt-dlp is not installed, so a YouTube video cannot be read.' : 'That video could not be fetched.'); return join(dir, f); }
  const r = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(120_000) }), type = r.headers.get('content-type') ?? '', own = basename(url.pathname).replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '').slice(-80), kind = /^(?:image|video)\/(png|jpeg|webp|gif|mp4|quicktime|webm)/.exec(type)?.[1]; if (!r.ok || !(kind || (kindOf(own) && GOOD.test(type)))) { await r.body?.cancel(); throw Error('That address did not give a picture, a video or a model.'); }
  const got = []; let n = 0; for await (const b of r.body) { if ((n += b.length) > 200_000_000) throw Error('That file is over 200 MB.'); got.push(b); } const f = join(dir, kindOf(own) ? own : `reference.${kind === 'jpeg' ? 'jpg' : kind === 'quicktime' ? 'mov' : kind}`); writeFileSync(f, Buffer.concat(got), { mode: 0o600 }); return f;
}
/** The idea stage as it runs here: files and links, lessons, places and public data, each site asked about once. → `gather` for matchRender. */
export function ideaStage({ paths, bench, ask, brief, inputs = [], place = null, wide = null, open = true, fetchImpl = fetch, videos = videoWords }) {
  return async ({ home, shelf, signal, log }) => {
    const allowed = createConsent({ approved: bench.approved, ask, log }), o = { state: paths.state, approved: bench.approved, allowed, fetchImpl }; mkdirSync(join(paths.state, 'renders'), { recursive: true, mode: 0o700 });
    const lesson = async (link) => (await allowed({ origin: YOUTUBE, name: 'YouTube' }, `You named this video: ${link.slice(0, 200)}`)) ? (await videos('', { link, tmp: join(paths.state, 'renders'), signal }))[0] ?? null : (() => { throw Error('YouTube is not approved'); })();
    return gatherIdea({ brief, inputs: inputs.map((x) => ({ ...x, ref: x.ref.replace(/^~(?=\/)/, homedir()) })), place, ...(wide ? { metres: wide * 1000 } : {}), home, shelf, data: open ? createPublicData({ state: paths.state, allowed, ffmpeg: bench.ffmpeg, choose: bench.choose, fetchImpl, log, signal }) : null, write: bench.write, see: bench.see, choose: bench.choose, get: (ref) => fetchReference(ref, o), lesson, ffmpeg: bench.ffmpeg, log, signal });
  };
}
/** What the loop looks up for pictures: the render index, the how-to files shipped here, the library, then approved sites and videos. */
export function renderEvidence({ state, sorter, shards, approved, log }) {
  const dir = here('catalog/render-cases'), cases = existsSync(join(dir, 'index.json')) ? loadEdgeCases(dir) : [], docs = createDocSearch(['core/skills/blender-3d-asset-generation', 'core/skills/aaa-modeling', 'catalog/methods', 'catalog/native-asset-methods'].map(here)), both = { search: async (q, o) => [...(await shards?.search(q, o).catch(() => []) ?? []), ...await docs.search(q, o)].slice(0, 6) }, ev = createEvidence({ state, edgeCases: cases, sorter, shards: both, approved, log });
  return { at: (c) => ev.at(c.signature || !c.report ? c : { ...c, signature: indexWords(cases, c.report).join(' ') }) };
}
export async function openRenderBench({ paths, opts, log, signal = null }) {
  const w = await connectWriter({ server: opts.server, model: opts.model, longest: 4096, until: rambling }), sort = w.root ? await soundSorter(w.names, { endpoint: w.root, fallback: w.model, log, signal }).catch(() => null) : null, shards = await knowledgeShards(paths), approved = researchOrigins(paths.state), sorter = createSorter({ model: sort, endpoint: w.root ?? undefined, log }), see = createEyes({ root: w.root, names: w.names });
  return { ...w, sort, see, shards, approved, choose: sorter ? (o) => sorter.choose(o) : null, evidence: renderEvidence({ state: paths.state, sorter, shards, approved, log }), blender: await findBlender(), ffmpeg: findFfmpeg(), about: `Coder: ${w.model}. Small choices: ${sort ?? 'usual order'}. Eyes: ${see?.model ?? 'measuring only (no model here that sees pictures)'}.` };
}
export function renderLines(r) {
  const p = `${Math.round(r.score * 100)}%`, more = r.status === 'matched' ? [] : [`Carry on: kingmaker render --resume ${r.id}`]; if (!r.best) return [r.reason ?? 'Nothing was rendered.', ...(r.tries?.length ? more : [])]; const ways = `${r.tries.length} ${r.tries.length === 1 ? 'try' : 'tries'}${r.status === 'matched' ? '' : ` and ${r.approach} ${r.approach === 1 ? 'approach' : 'approaches'}`}`;
  const first = r.free ? (r.status === 'matched' ? `Made, after ${ways}. There was no picture to compare with, so look at it yourself: ${p} is only for its light, framing and detail.` : `The best so far gets ${p} for light, framing and detail, after ${ways}. There was no picture to compare with.`) : r.status === 'matched' ? `Matched: ${p} near the reference, after ${ways}.` : `The nearest so far is ${p}, after ${ways}. It has not reached the mark yet.`;
  return [first, ...(r.reason ? [r.reason] : []), ...r.files, ...(r.files.length ? [] : [r.best, r.script]), ...more];
}
export async function cmdRender(args, { paths = resolvePaths(), ask = askOwner, out = console.log, note = console.error, open = openRenderBench } = {}) {
  let o; try { o = parseRenderArgs(args); } catch (e) { note(`✗ ${e.message}\n${USAGE}`); return 2; } const stop = new AbortController(), quit = () => stop.abort(); process.on('SIGINT', quit); process.on('SIGTERM', quit); let b = null;
  try {
    if (o.resume && !(/^render-[\w-]{1,40}$/.test(o.resume) && existsSync(join(paths.state, 'renders', o.resume, 'book.json')))) throw Error(`There is no saved render ${o.resume}.`); b = await open({ paths, opts: o, log: note, signal: stop.signal }); note(b.about);
    const gather = o.resume ? null : ideaStage({ paths, bench: b, ask, brief: o.brief, inputs: o.inputs, place: o.place ?? null, wide: o.wide ?? null, open: !o.noPublic }), r = await matchRender({ gather, brief: o.brief || (o.place ? `a real place: ${o.place}` : ''), ...(o.shape ? { shape: o.shape } : {}), clip: o.seconds ?? 0, write: b.write, see: b.see, choose: b.choose, evidence: b.evidence, ask, state: paths.state, out: o.out ? resolve(o.out) : homeFolder('pictures'), blender: b.blender, ffmpeg: b.ffmpeg, maxTries: o.tries, minutes: o.minutes, target: o.target / 100, gpu: Boolean(o.gpu), signal: stop.signal, log: note, show: ({ picture, score }) => note(`  Nearest so far (${Math.round(score * 100)}%): ${picture}`), resume: o.resume ?? null, learned: async (x) => rememberFix(paths.state, x) });
    out(o.json ? JSON.stringify(r, null, 2) : renderLines(r).join('\n')); return r.status === 'matched' ? 0 : r.status === 'stopped' ? 130 : 1;
  } catch (e) { note(`✗ ${stop.signal.aborted ? 'Stopped.' : e.message}`); return stop.signal.aborted ? 130 : 1; } finally { b?.shards?.close(); process.off('SIGINT', quit); process.off('SIGTERM', quit); }
}
/** The same in the app, in the background. */
export function createRenderLane({ paths, desk, say, show = () => {}, present = () => {}, log = () => {}, open = openRenderBench, make = matchRender, out = null }) {
  let now = null; const ask = ({ title, body }) => new Promise((done) => { const ttlMs = 30 * 60_000, t = setTimeout(() => done({ ok: false }), ttlMs + 5000), end = (ok) => async () => { clearTimeout(t); done({ ok }); }; desk.holdForOwner('render', end(true), { title, line: body, ttlMs, no: end(false) }); void say(`${title} Say yes or no, or use the buttons.`); });
  return { busy: () => Boolean(now), stop() { if (!now) return false; now.abort(); return true; },
    async start({ inputs = [], brief }) { if (now) { await say('I am still working on another render. Say "stop rendering" to drop it.'); return null; } now = new AbortController(); const signal = now.signal; await say(inputs.length ? 'I will look at everything you gave, build it in code, and keep trying until it is near.' : 'I will build that in code and keep trying until it is right.'); let b = null;
      try { b = await open({ paths, opts: {}, log: (l) => void show(l), signal }); void show(b.about); const r = await make({ gather: ideaStage({ paths, bench: b, ask, brief, inputs }), brief, write: b.write, see: b.see, choose: b.choose, evidence: b.evidence, ask, state: paths.state, out: out ?? homeFolder('pictures'), blender: b.blender, ffmpeg: b.ffmpeg, signal, log: (l) => void show(l), learned: async (x) => rememberFix(paths.state, x) }); void show(renderLines(r).join('\n')); if (r.files.length) present(r.files.slice(0, 1)); await say(r.status === 'stopped' ? 'Stopped.' : r.best ? (r.free ? 'It is made. There was no picture to compare with, so have a look at it yourself.' : `${r.status === 'matched' ? 'It is done' : 'This is the nearest I got'}: ${Math.round(r.score * 100)} percent near the reference.`) : 'I could not get a render out of it.'); log('render_lane', { status: r.status, score: r.score, tries: r.tries.length }); return r; } catch (e) { await say(signal.aborted ? 'Stopped.' : `I could not make that render: ${String(e.message).slice(0, 200)}`); log('render_lane', { failed: String(e.message).slice(0, 200) }); return null; } finally { b?.shards?.close(); now = null; } } };
}
