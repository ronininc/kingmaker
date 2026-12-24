#!/usr/bin/env node
// Measures how every surface in assets/render/layers.py looks (its detail, directions and rhythm), at three sizes, from the front
// and at a slant, and writes catalog/surface-looks.json. The render loop reads it to know which few surfaces are worth trying on an
// object. Run it again after changing a surface. `--check` measures how often a surface is recognised under another light.
//   KINGMAKER_BPY_PYTHON=/path/to/python node scripts/measure-surfaces.mjs [--check] [--only brick,stone]
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findSandbox } from '../lib/bug-loop.mjs';
import { readFrame } from '../lib/render-look.mjs';
import { look } from '../lib/render-detail.mjs';
import { LOOKS, SURFACES, likely, pack } from '../lib/render-layers.mjs';
import { createStage } from '../lib/render-stage.mjs';

const args = process.argv.slice(2), check = args.includes('--check'), only = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : null, names = only ?? SURFACES;
const python = process.env.KINGMAKER_BPY_PYTHON; if (!python) { console.error('Say which Python has Blender in it: KINGMAKER_BPY_PYTHON=/path/to/python'); process.exit(1); }
const box = mkdtempSync(join(realpathSync(tmpdir()), 'surfaces-')), stage = createStage({ blender: [python], box, sandbox: findSandbox(), timeoutMs: 60_000, standing: 2 }), W = 192, H = 192;
const VIEWS = { front: { obj: "wall = shape('box', (0, 0, 0), (9, 1, 9), '#808080')", cam: 'camera((0, -6.5, 0), to=(0, 0, 0), lens=36)', unit: 32 }, slant: { obj: "wall = shape('floor', (0, 0, 0), 60, '#808080')", cam: 'camera((0, -5.2, 3), to=(0, 0, 0), lens=36)', unit: 32 } };
const scene = (name, view, scale, { seed = 0, sun = view === 'front' ? '(-6, -7, 6)' : '(-6, -2, 6)', soft = 0.35, turn = 0, colour = '' } = {}) => `surroundings('studio', ${soft}, seen='#808080')\nlight('SUN', ${sun}, 3.5, size=3)\n${VIEWS[view].obj}\nsurface(wall, '${name}', scale=${scale}, seed=${seed}, turn=${turn}${colour})\n${VIEWS[view].cam}\n`;
const all = async (list, one) => { const out = []; let i = 0; await Promise.all([0, 1].map(async () => { while (i < list.length) { const k = i; i += 1; out[k] = await one(list[k]); } })); return out; };
const shoot = async (code) => { const r = await stage(code, { width: W, height: H, fps: 24, length: 1, frames: [1], samples: 8, quick: true }); if (!r.ok) throw new Error(`${r.error}\n${code}`); const im = await readFrame('ffmpeg', r.pictures[0], { width: W, height: H }); rmSync(r.dir, { recursive: true, force: true }); return look(im); };
try {
  const t = Date.now();
  if (check) {
    const jobs = names.flatMap((name, i) => Object.keys(VIEWS).map((view) => ({ name, view, scale: [2, 3.2, 5][i % 3], turn: [0, 30, 90][(i >> 1) % 3] }))), seen = await all(jobs, async (j) => ({ ...j, look: await shoot(scene(j.name, j.view, j.scale, { seed: 7, sun: j.view === 'front' ? '(7, -4, 9)' : '(5, 4, 7)', soft: 0.7, turn: j.turn })) }));
    let first = 0, five = 0, eight = 0; for (const s of seen) { const r = likely(s.look, { unit: VIEWS[s.view].unit, many: SURFACES.length }), at = r.findIndex((x) => x.name === s.name); first += at === 0; five += at < 5; eight += at < 8; if (at >= 5) console.log(`${s.name} (${s.view}, scale ${s.scale}, turn ${s.turn}): place ${at + 1}, after ${r.slice(0, 3).map((x) => `${x.name} ${x.near.toFixed(2)}`).join(', ')}; own ${r[at].near.toFixed(2)}`); }
    console.log(`Another light, seed, size and turn: right at once ${first}, among the first five ${five}, among the first eight ${eight}, of ${seen.length}. ${((Date.now() - t) / 1000).toFixed(0)} s.`);
  } else {
    const jobs = names.flatMap((name) => Object.keys(VIEWS).flatMap((view) => [1.5, 3, 6].map((scale) => ({ name, view, scale })))), made = await all(jobs, async (j) => ({ name: j.name, view: j.view, dots: j.scale * VIEWS[j.view].unit, look: pack(await shoot(scene(j.name, j.view, j.scale))) }));
    const file = fileURLToPath(LOOKS), keep = only ? JSON.parse(readFileSync(file, 'utf8')).looks.filter((l) => !only.includes(l.name)) : [], source = readFileSync(new URL('../assets/render/layers.py', import.meta.url));
    writeFileSync(file, `{\n "about": "How every surface of assets/render/layers.py looks, measured by scripts/measure-surfaces.mjs",\n "layers": "${createHash('sha256').update(source).digest('hex').slice(0, 16)}",\n "looks": [\n${[...keep, ...made].map((l) => `  ${JSON.stringify(l)}`).join(',\n')}\n ]\n}\n`);
    console.log(`${made.length} looks in ${((Date.now() - t) / 1000).toFixed(0)} s → ${file}`);
  }
} finally { stage.close(); rmSync(box, { recursive: true, force: true }); }
process.exit(0);
