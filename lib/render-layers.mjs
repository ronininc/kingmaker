// LAYERS, FOUND BY TRYING. When the forms stand where they should, each object is still smooth and plain. For every object the
// loop measures how much detail the reference has there, at which size and in which direction, looks up which surfaces of
// assets/render/layers.py have such a look, tries those, one small render each, and keeps what comes nearest. Open JEV decides between near ties
// by what the thing is: the numbers know rows of blocks, the words know whether it is a wall or a floor.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { SIZES, WAYS, alikeLook } from './render-detail.mjs';
import { lab } from './render-look.mjs';

const SOURCE = readFileSync(new URL('../assets/render/layers.py', import.meta.url), 'utf8');
const named = (from, to) => [...SOURCE.slice(SOURCE.indexOf(`\n${from} = {`), SOURCE.indexOf(to)).matchAll(/^ {4}"([a-z ]+)": \(/gm)].map((m) => m[1]);
/** What surface() and layer() know, read from the file that makes them. */
/** Everyday words for the same materials: 'steel' is metal, 'dirt' is soil. */
export const ALSO = Object.fromEntries([...SOURCE.slice(SOURCE.indexOf('\n_ALSO = {'), SOURCE.indexOf('\ndef _known(')).matchAll(/"([a-z ]+)": "([a-z ]+)"/g)].map((m) => [m[1], m[2]]));
export const SURFACES = named('_SURFACES', '\ndef surface('), PATTERNS = named('_PATTERNS', '\n_OWN = {');
/** The colour each surface has by itself: moss is green and brick is red, more often than not. */
const OWN = Object.fromEntries(SURFACES.map((n) => { const l = new RegExp(`^ {4}"${n}": \\("(#\\w{6})".*`, 'm').exec(SOURCE), first = /\("(?:bricks|cobbles|slabs|tiles|shingles)", [\d.]+, \{"color": "(#\w{6})"/.exec(l[0]); const v = first?.[1] ?? l[1]; return [n, lab(...[1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16)))]; }));
/** How each surface looks, measured once by scripts/measure-surfaces.mjs, so that only the likely ones are tried on an object. */
export const LOOKS = new URL('../catalog/surface-looks.json', import.meta.url);
/** The part of layers.py that decides how a surface looks, as one number. When it changes, the index is old and has to be measured again. */
export const madeOf = (source = SOURCE) => { const from = (a, b) => source.slice(source.indexOf(a), source.indexOf(b)); return createHash('sha256').update(`${from('\nclass _Value', '\n# Everyday words')}${from('\ndef surface(', '\n# Forms:')}`.replace(/^\s*#.*\n/gm, '').replace(/\s+/g, ' ')).digest('hex').slice(0, 16); };
const EACH = 3 + WAYS + 12;
export const pack = (l) => [Math.round(l.spread * 1000), ...l.e.flatMap((_, k) => [Math.round(l.e[k] * 1000), Math.round(l.lean[k] * 100), Math.round(l.peak[k] * 100), ...l.ways[k].map((v) => Math.round(v * 200)), ...l.beat[k].map((v) => Math.round(v * 100))])];
const unpack = (p) => { const at = (k) => p.slice(1 + k * EACH, 1 + (k + 1) * EACH), all = SIZES.map((_, k) => at(k)); return { spread: p[0] / 1000, e: all.map((a) => a[0] / 1000), lean: all.map((a) => a[1] / 100), peak: all.map((a) => a[2] / 100), ways: all.map((a) => a.slice(3, 3 + WAYS).map((v) => v / 200)), beat: all.map((a) => a.slice(3 + WAYS).map((v) => v / 100)) }; };
let looks = null; const index = () => (looks ??= existsSync(LOOKS) ? JSON.parse(readFileSync(LOOKS, 'utf8')).looks.map((l) => ({ ...l, look: unpack(l.look) })) : []);
/** The surfaces that look most like a part of a picture, best first, with the scale and turn at which they do. `unit`: dots to one unit there.
 *  `hint`: what was said about it. `photos`: real surfaces from the shelf, which come before made ones that look as near. */
export function likely(want, { unit, many = 8, hint = '', photos = [] }) {
  const best = new Map(), said = hint.toLowerCase(), chroma = want.lab ? Math.hypot(want.lab[1], want.lab[2]) : 0, named = (n) => (new RegExp(`\\b${n.replace(/^painted |^rusty |(?:y|s)$/g, '')}`).test(said) ? 0.12 : 0);
  const extra = Object.fromEntries(SURFACES.map((n) => [n, named(n) + (chroma > 0.012 ? 0.07 * Math.max(0, 1 - Math.hypot(want.lab[1] - OWN[n][1], want.lab[2] - OWN[n][2]) / 0.09) : 0)]));
  for (const l of [...index(), ...photos]) for (let turn = 0; turn < WAYS; turn += 1) {
    const near = alikeLook(want, l.look, { strength: 0.6, turn, colour: 0.4 }) - (turn ? 0.01 : 0) + (l.photo ? 0.1 : extra[l.name] ?? 0), key = l.photo ? `photo ${l.name}` : l.name, old = best.get(key);
    if (!old || near > old.near) best.set(key, { name: l.name, photo: Boolean(l.photo), near, scale: l.dots / unit, turn: turn * (180 / WAYS), view: l.view });
  } return [...best.values()].sort((a, b) => b.near - a.near).slice(0, many);
}
const SAID = { hull: 'metal plates with rivets, like a ship or a machine', peel: 'fruit skin', slabs: 'stone blocks', cobbles: 'round paving stones', carbon: 'carbon fibre', gloss: 'smooth shiny paint', plastic: 'smooth plastic', scales: 'fish or dragon scales', shingles: 'roof shingles', planks: 'wooden boards', plaster: 'a plastered wall', asphalt: 'a road', painted: 'chipped paint on metal' };
const say = (name) => (SAID[name] ? `${name}: ${SAID[name]}` : name);

const quoted = (o) => o.called ?? `'${o.name.replace(/'/g, '')}'`;
/** The script with one object made of something, in place of what it was made of before. */
export function made(code, who, line) {
  const own = new RegExp(`^(?:surface|layer|photo)\\(\\s*${who.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*,`), rest = line.startsWith('layer(') ? code : code.split('\n').filter((l) => !own.test(l)).join('\n');
  return `${rest.trimEnd()}\n${line}\n`;
}
/** The script lit from all around in one of the known ways. */
export function lit(code, line, seen = true) {
  const rest = code.split('\n').filter((l) => !/^(?:surroundings|sky)\(/.test(l) && (seen || !/^background\(/.test(l))).join('\n'); return `${rest.trimEnd()}\n${line}\n`;
}
const LIGHTS = [["surroundings('studio', strength=0.5)", true], ["surroundings('overcast', strength=0.5)", true], ["surroundings('sky', strength=0.6, sun=(-35, 40))", true], ["surroundings('sunset', strength=0.6, sun=(-60, 12))", true], ["surroundings('sky', strength=0.9, sun=(-35, 40), clouds=0.4)", false], ["surroundings('overcast', strength=0.8)", false], ["surroundings('sunset', strength=0.8, sun=(-60, 12), clouds=0.4)", false]];
const ON_TOP = ['cracks', 'patches', 'streaks', 'stripes', 'dots', 'moss', 'rust', 'dust', 'wear', 'chips', 'wrinkles', 'grain'];
const several = async (list, some, one) => { for (let i = 0; i < list.length; i += some) if ((await Promise.all(list.slice(i, i + some).map(one))).includes(false)) return; };

/**
 * Finds what each object is made of. `peek(code)` renders small and gives { score, looks } (see objectLooks) or null.
 * → { code, score, first, renders, kept: [{ object, line, near, was }] }
 */
export async function dress({ code, peek, choose = null, brief = '', until, now = Date.now, signal = null, log = () => {}, least = 0.002, atOnce = 2, most = 5, tries = 8, lights = true, photos = [], skies = [] }) {
  let at = await peek(code), renders = 1; const kept = []; if (!at) return { code, score: null, first: null, renders, kept }; const first = at.score, open = () => now() < until && !signal?.aborted;
  if (lights && !/^(?:surroundings|sky)\(/m.test(code)) {
    let best = null; await several([...skies.flatMap((s) => [0, 90, 180, 270].flatMap((t) => [[`sky('${s}', strength=0.7, turn=${t})`, true], [`sky('${s}', strength=1, turn=${t})`, false]])), ...LIGHTS], atOnce, async ([line, seen]) => { if (!open()) return false; const c = lit(code, line, seen), r = await peek(c); renders += 1; if (r && r.score > at.score + least && r.score > (best?.r.score ?? 0)) best = { c, r, line }; return true; });
    if (best) { kept.push({ object: 'light', line: best.line, was: at.score, near: best.r.score }); code = best.c; at = best.r; log(`  light from all around: ${best.line}`); }
  }
  const done = new Set(), step = async (who, o, was, list) => {
    const found = []; await several(list, atOnce, async ({ name, line }) => {
      if (!open()) return false; const c = made(code, who, line), r = await peek(c); renders += 1; const l = r?.looks.find((x) => x.name === o.name);
      if (l) found.push({ name, line, c, r, near: l.near, value: l.near * 0.6 + (r.score - was.score) * 4 }); return true;
    });
    const good = found.filter((f) => f.r.score > was.score + least || (f.near > was.near + 0.04 && f.r.score > was.score - 0.004)).sort((a, b) => b.value - a.value); if (!good.length) return null;
    const close = good.filter((f) => f.value > good[0].value - 0.04).slice(0, 5); if (!choose || close.length < 2) return good[0];
    const i = await choose({ question: `What is "${o.called ?? o.name}" in this scene made of?`, context: brief.slice(0, 900), options: close.map((f) => say(f.name)), signal }).catch(() => null); return close[i] ?? good[0];
  };
  while (open() && done.size < most) {
    const o = at.looks.find((x) => !done.has(x.name) && x.near < 0.86 && x.layers < 12); if (!o) break; done.add(o.name); const who = quoted(o), was = { near: o.near, score: at.score };
    // The index knows how every surface looks, so only the likeliest few are rendered, each at the size and turn at which it fits.
    const few = o.unit ? likely(o.look, { unit: o.unit, many: tries, hint: `${brief} ${o.called ?? o.name}`, photos }) : []; let pick = await step(who, o, was, few.map((l) => ({ name: l.photo ? `the photo ${l.name}` : l.name, line: `${l.photo ? 'photo' : 'surface'}(${who}, '${l.name}', color='${o.want}', scale=${Number(l.scale.toPrecision(2))}${l.turn ? `, turn=${l.turn}` : ''})` })));
    if (pick) { kept.push({ object: o.name, line: pick.line, was: was.near, near: pick.near }); code = pick.c; at = pick.r; log(`  ${o.called ?? o.name}: ${pick.line} (its look ${Math.round(was.near * 100)}% → ${Math.round(pick.near * 100)}%)`); } else log(`  ${o.called ?? o.name}: nothing looked nearer than it is (${few.length} tried).`);
    // What lies on top of it: rust, moss, stripes, cracks. One more layer, when something is still missing.
    const now2 = at.looks.find((x) => x.name === o.name); if (!now2 || now2.near > 0.8 || !now2.size) continue; const then = { near: now2.near, score: at.score };
    pick = await step(who, now2, then, ON_TOP.map((name) => ({ name, line: `layer(${who}, '${name}', size=${Number(Math.max(0.01, now2.size * 2.5).toPrecision(2))})` })));
    if (pick) { kept.push({ object: o.name, line: pick.line, was: then.near, near: pick.near }); code = pick.c; at = pick.r; log(`  ${o.called ?? o.name}: and ${pick.line} (${Math.round(then.near * 100)}% → ${Math.round(pick.near * 100)}%)`); }
  }
  return { code, score: at.score, first, renders, kept };
}
/** The plain objects, told to a coder: where the detail is missing, how big it is, and the line that would add it. */
export function plain(looks) {
  return looks.filter((o) => o.near < 0.75 && o.share > 0.03 && (o.times > 1.7 || o.times < 0.6)).slice(0, 3).map((o) => ({ size: Math.min(1, o.share * 2) * (1 - o.near) * 1.5, about: `detail of ${o.name}`, text: o.times > 1 ? `The object "${o.name}"${o.called ? ` (${o.called})` : ''} is too smooth: the reference has ${o.times.toFixed(1)} times the detail there${o.size ? `, most of it in pieces about ${o.size.toPrecision(2)} units wide` : ''}. Say what it is made of, for example surface(${quoted(o)}, 'stone'), or add a layer(${quoted(o)}, 'cracks', size=${(o.size ?? 0.2).toPrecision(2)}).` : `The object "${o.name}"${o.called ? ` (${o.called})` : ''} is too busy: ${(1 / o.times).toFixed(1)} times the detail of the reference. Give it a smoother surface, or a smaller depth.` }));
}
