// The Blender and VFX know-how index: its shape, and proof that its demos run and make a picture.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('../catalog/render-cases/', import.meta.url));
const FREQUENCY = ['very-common', 'common', 'occasional', 'rare'];
const LEVELS = ['basic', 'intermediate', 'advanced'];
const FIELDS = ['id', 'title', 'langs', 'frequency', 'level', 'signals', 'code', 'words', 'cause', 'check', 'fix', 'demo'];
const TOPICS = ['breaks', 'things', 'camera-and-composition', 'light-and-colour', 'materials', 'layers', 'shapes', 'vfx', 'motion'];
const PROCESSES = 2;
const TIMEOUT_MS = 180_000; // for a loaded machine; two processes normally need well under a minute

const readJson = (file) => JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'));
const index = readJson('index.json');
const topics = index.files.map((file) => ({ file, ...readJson(file) }));
const entries = topics.flatMap((t) => t.entries.map((e) => ({ ...e, topic: t.topic })));

test('index lists every topic file', () => {
  assert.equal(index.schema, 'kingmaker.edge-cases/1');
  assert.ok(index.basis.length > 0);
  const onDisk = fs.readdirSync(DIR).filter((f) => f.endsWith('.json') && f !== 'index.json').sort();
  assert.deepEqual([...index.files].sort(), onDisk);
  assert.deepEqual(topics.map((t) => t.topic), TOPICS);
  for (const t of topics) assert.equal(`${t.topic}.json`, t.file);
});

test('entries have the full schema and unique ids', () => {
  const seen = new Set();
  for (const e of entries) {
    const at = `${e.topic}/${e.id}`;
    assert.match(e.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, at);
    assert.ok(!seen.has(e.id), `duplicate id ${at}`);
    seen.add(e.id);
    for (const key of Object.keys(e)) assert.ok(key === 'topic' || FIELDS.includes(key), `${at}: unknown field ${key}`);
    for (const key of ['title', 'cause', 'check', 'fix']) {
      assert.ok(typeof e[key] === 'string' && e[key].trim(), `${at}: ${key}`);
      assert.ok(e[key].length <= 320, `${at}: ${key} is too long for a small model`);
    }
    assert.deepEqual(e.langs, ['py'], `${at}: langs`);
    assert.ok(FREQUENCY.includes(e.frequency), `${at}: frequency`);
    assert.ok(LEVELS.includes(e.level), `${at}: level`);
    assert.ok(Array.isArray(e.signals), `${at}: signals`);
    assert.ok(e.words.length, `${at}: words`);
    assert.equal(new Set(e.words).size, e.words.length, `${at}: repeated word`);
    for (const w of e.words) assert.match(w, /^[a-z0-9][a-z0-9 :-]*$/, `${at}: word "${w}"`);
    if (e.demo) {
      for (const key of Object.keys(e.demo)) assert.ok(['bad', 'since', 'good'].includes(key), `${at}: demo.${key}`);
      assert.ok(e.demo.good, `${at}: demo.good`);
      for (const side of ['bad', 'good']) {
        assert.ok((e.demo[side] ?? '').trim().split('\n').length < 25, `${at}: ${side} demo is too long`);
      }
      assert.notEqual(e.demo.bad, e.demo.good, at);
      // since: the bad demo breaks only from this Blender version on
      if (e.demo.since) assert.ok(e.demo.bad && /^\d+\.\d+$/.test(e.demo.since), `${at}: demo.since`);
    }
  }
});

test('each topic runs from most to least common', () => {
  for (const t of topics) {
    const ranks = t.entries.map((e) => FREQUENCY.indexOf(e.frequency));
    ranks.forEach((r, i) => assert.ok(i === 0 || r >= ranks[i - 1], `${t.topic}: ${t.entries[i].id} is out of order`));
  }
});

test('every pattern compiles, is specific, and is fast', () => {
  // Long runs that make a badly nested pattern blow up.
  const hostile = ['a', ' ', '\n', '(', '[', "'", '"', 'enum "a', 'key "', '.a', 'scene.', 'rotation_euler=', 'energy = 1', '0', 'bpy.ops.', 'Contrast '].map((s) => `${s.repeat(3000)}!`);
  // What a healthy run prints.
  const ordinary = [
    'Blender 5.0.1 (hash 0123456789ab built 2025-12-16 01:23:45)',
    'Fra:1 Mem:18.96M (Peak 20.03M) | Time:00:00.51 | Mem:0.00M, Peak:0.00M | Scene, ViewLayer | Rendering 1 / 8 samples',
    "Saved: '/tmp/out/frame_0001.png'", 'Time: 00:01.23 (Saving: 00:00.05)', 'Blender quit',
    "script.py:3: DeprecationWarning: 'Material.use_nodes' is expected to be removed in Blender 6.0",
    "script.py:9: DeprecationWarning: 'Scene.use_nodes' is expected to be removed in Blender 6.0",
    '00:00.120  reports          | Info: Deleted 1 object(s)', 'Warning: Asset loading is unfinished', 'error', 'failed',
  ].join('\n');
  for (const e of entries) {
    for (const source of [...e.signals, ...(e.code ?? [])]) {
      const re = new RegExp(source, 'i');
      assert.ok(!re.test(''), `${e.id}: ${source} matches empty text`);
      const start = performance.now();
      for (const text of hostile) re.test(text);
      assert.ok(performance.now() - start < 1500, `${e.id}: ${source} is slow`);
    }
    for (const source of e.signals) {
      assert.ok(!new RegExp(source, 'i').test(ordinary), `${e.id}: ${source} matches ordinary output`);
    }
  }
});

test('nearly every entry has a demo, and code patterns see what they warn about', () => {
  assert.ok(entries.filter((e) => e.demo).length / entries.length >= 0.95);
  for (const e of entries.filter((x) => x.code && x.demo?.bad)) {
    assert.ok(e.code.some((s) => new RegExp(s, 'i').test(e.demo.bad)), `${e.id}: no code pattern matches the bad demo`);
  }
});

// Runs many demos in one process, each from an empty scene, and prints one JSON line for each.
// A bad demo has to raise an error, or render a blank picture. A good one must run, and what it shows must be visible.
// A camera or a light is added only where a good demo leaves them out and its bad twin does not fail by being blank.
const HARNESS = String.raw`
import bpy, sys, json, math, os, random, re, tempfile, traceback
from mathutils import Vector
tmp = tempfile.mkdtemp()
def fresh():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    random.seed(0)
# The scene helpers a coder has in the render loop: only the demos that call them get them.
HELPERS = ''.join(open(p, encoding='utf-8').read() for p in sys.argv[2:])
space = {}
def play(src):
    global space
    scene = bpy.context.scene
    space = {'__name__': 'demo', 'bpy': bpy, 'math': math, 'random': random, 'Vector': Vector, 'scene': scene}
    try:
        if re.search(r'\b(?:shape|surface|lathe|outline)\(', src):
            space.update(WIDTH=96, HEIGHT=54, FRAMES=1, FPS=24)
            exec(compile(HELPERS, 'helpers', 'exec'), space)
        exec(compile(src, 'demo', 'exec'), space)
    except BaseException as e:
        return f'{type(e).__name__}: {e}'
def visible():
    return [o for o in bpy.context.scene.objects if o.type in {'MESH', 'CURVE', 'FONT', 'SURFACE'} and not o.hide_render]
def assist():
    s = bpy.context.scene
    objs = visible()
    if not s.camera and objs:
        dg = bpy.context.evaluated_depsgraph_get()
        # Aim at the smaller things: a floor or a wall would push everything else out of sight.
        size = lambda o: max(o.evaluated_get(dg).dimensions)
        near = [o for o in objs if size(o) < 15] or objs
        pts = [o.evaluated_get(dg).matrix_world @ Vector(c) for o in near for c in o.evaluated_get(dg).bound_box]
        lo = Vector([min(p[i] for p in pts) for i in range(3)]); hi = Vector([max(p[i] for p in pts) for i in range(3)])
        mid = (lo + hi) / 2; r = max((hi - lo).length / 2, 0.2)
        cam = bpy.data.objects.new('AidCam', bpy.data.cameras.new('AidCam')); s.collection.objects.link(cam); s.camera = cam
        cam.location = mid + Vector((0.35, -1, 0.45)).normalized() * r * 4.2
        cam.rotation_euler = (mid - cam.location).to_track_quat('-Z', 'Y').to_euler(); cam.data.clip_end = 1e5
    if not any(o.type == 'LIGHT' for o in s.objects) and not s.world:
        w = bpy.data.worlds.new('AidWorld'); s.world = w; w.use_nodes = True
        w.node_tree.nodes['Background'].inputs[0].default_value = (0.25, 0.27, 0.3, 1)
        sun = bpy.data.objects.new('AidSun', bpy.data.lights.new('AidSun', 'SUN')); s.collection.objects.link(sun)
        sun.data.energy = 3; sun.rotation_euler = (0.8, 0.1, 0.7)
def picture(name):
    s = bpy.context.scene; r = s.render
    if '_share' in space: space['_share']()  # copies share their fine polygons, as in the render loop
    r.engine = 'CYCLES'; s.cycles.device = 'CPU'; s.cycles.samples = 4; s.cycles.use_denoising = False; s.cycles.time_limit = 0
    # Coarse steps for volumes and a small light map for skies: these cost most of the time.
    for key, value in (('volume_biased', True), ('volume_step_rate', 2), ('volume_max_steps', 64), ('volume_bounces', 0)):
        if hasattr(s.cycles, key): setattr(s.cycles, key, value)
    if s.world: s.world.cycles.sampling_method = 'MANUAL'; s.world.cycles.sample_map_resolution = 64
    r.threads_mode = 'FIXED'; r.threads = 1
    big = max(r.resolution_x, r.resolution_y); r.resolution_x = round(r.resolution_x * 96 / big); r.resolution_y = round(r.resolution_y * 96 / big)
    r.resolution_percentage = 100; r.filepath = os.path.join(os.environ.get('RENDER_CASES_KEEP') or tmp, name + '.png')
    if hasattr(r.image_settings, 'media_type'): r.image_settings.media_type = 'IMAGE'
    r.image_settings.file_format = 'PNG'
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(r.filepath); px = list(img.pixels); bpy.data.images.remove(img)
    lum = [(px[i] + px[i + 1] + px[i + 2]) / 3 for i in range(0, len(px), 4)]
    return max(lum), max(lum) - min(lum)
version = '%d.%d' % bpy.app.version[:2]
for e in json.load(open(sys.argv[1])):
    demo, res = e['demo'], {'id': e['id'], 'version': version, 'problems': []}
    blank_bad = False
    old = 'since' in demo and bpy.app.version[:2] < tuple(int(x) for x in demo['since'].split('.'))
    try:
        if 'bad' in demo and not old:
            fresh(); err = play(demo['bad']); res['bad'] = err
            if err is None:
                if not bpy.context.scene.camera: res['problems'].append('the bad demo did not fail')
                else:
                    top, spread = picture(e['id'] + '.bad'); blank_bad = spread < 0.03
                    res['bad'] = 'blank picture' if blank_bad else None
                    if not blank_bad: res['problems'].append(f'the bad demo makes a picture (brightest {top:.2f}, spread {spread:.2f})')
        fresh(); err = play(demo['good'])
        if err: res['problems'].append('the good demo failed: ' + err)
        elif visible() or blank_bad:
            if not blank_bad: assist()
            top, spread = picture(e['id']); res['picture'] = [round(top, 3), round(spread, 3)]
            if top < 0.08 or spread < 0.06: res['problems'].append(f'the good demo is black or blank (brightest {top:.2f}, spread {spread:.2f})')
    except BaseException:
        res['problems'].append(traceback.format_exc())
    os.write(1, ('@@' + json.dumps(res) + '\n').encode())
`;

const childEnv = () => {
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
  for (const key of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'PYTHONPATH', 'PYTHONWARNINGS', 'FORCE_COLOR']) delete env[key];
  return env;
};

function findBlenderPython() {
  const named = process.env.KINGMAKER_BPY_PYTHON;
  const python = named || 'python3';
  const probe = spawnSync(python, ['-c', 'import bpy'], { env: childEnv(), timeout: 60_000, stdio: 'ignore' });
  if (probe.status === 0) return { python };
  return { skip: named
    ? `KINGMAKER_BPY_PYTHON is set, but ${named} cannot import bpy`
    : 'no Blender Python here: install the bpy module or set KINGMAKER_BPY_PYTHON to a Python that has it' };
}

function runDemos(python, script, list, dir, n) {
  const input = path.join(dir, `demos-${n}.json`);
  fs.writeFileSync(input, JSON.stringify(list));
  return new Promise((resolve, reject) => {
    const env = { ...childEnv(), TMPDIR: dir, TEMP: dir, TMP: dir };
    const child = spawn(python, [script, input, ...['helpers', 'layers'].map((n) => fileURLToPath(new URL(`../assets/render/${n}.py`, import.meta.url)))], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (s) => { output += s; });
    child.stderr.setEncoding('utf8').on('data', (s) => { output += s; });
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', () => {
      clearTimeout(timer);
      // Blender writes its own lines too, sometimes on the same line.
      const results = output.split('\n').filter((l) => l.includes('@@{')).map((l) => JSON.parse(l.slice(l.indexOf('@@{') + 2)));
      resolve({ results, tail: output.slice(-1500) });
    });
  });
}

test('demos: bad fails in the stated way, good runs and can be seen', async (t) => {
  const { python, skip } = findBlenderPython();
  if (skip) { t.skip(skip); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-cases-'));
  try {
    const script = path.join(dir, 'harness.py');
    fs.writeFileSync(script, HARNESS);
    const withDemo = entries.filter((e) => e.demo);
    const lots = Array.from({ length: PROCESSES }, (_, n) => withDemo.filter((_e, i) => i % PROCESSES === n));
    const runs = await Promise.all(lots.map((list, n) => runDemos(python, script, list, dir, n)));
    const results = new Map(runs.flatMap((r) => r.results).map((r) => [r.id, r]));
    t.diagnostic(`Blender ${[...results.values()][0]?.version}: ${results.size} demos run, ${[...results.values()].filter((r) => r.picture).length} rendered`);
    for (const [n, list] of lots.entries()) {
      for (const e of list) {
        await t.test(e.id, () => {
          const r = results.get(e.id);
          assert.ok(r, `no result; the process stopped or ran out of time:\n${runs[n].tail}`);
          assert.deepEqual(r.problems, []);
          // Only a raised Blender error has a message to match; a failed assert or a blank picture has none.
          if (r.bad && r.bad !== 'blank picture' && !r.bad.startsWith('AssertionError')) {
            assert.ok(e.signals.some((s) => new RegExp(s, 'i').test(r.bad)), `no signal matches: ${r.bad}`);
          }
        });
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
