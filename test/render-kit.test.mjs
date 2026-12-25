// The kit: hundreds of finished things, whole places, people, skies and movement, and what the coder is told of them.
// A menu that names a call that does not exist costs a small model all its tries, so every line of it is checked against the code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMMANDS, filesFor, FILES, kitFor, needsPeople, PEOPLE, PEOPLE_CREDITS, sourceOf, THINGS, thingsFor } from '../lib/render-kit.mjs';
import { ownHelpers } from '../lib/render-loop.mjs';

const HOME = fileURLToPath(new URL('../assets/render/', import.meta.url)), PY = process.env.KINGMAKER_BPY_PYTHON, real = PY && existsSync(PY) ? false : 'Blender is not here (set KINGMAKER_BPY_PYTHON)';
const WISHES = ['a red box on a table', 'a man in a purple hoodie sits on the wing of a jet above the sea', 'cyberpunk street at night in the rain', 'a sunny boulevard with a blue sports car and palms', 'a modern glass building at dusk', 'an old brick back street in New York with a pawn shop', 'Boston from above, the whole harbour', 'a woman rides an eagle over snowy mountains',
  'a robot in a hangar', 'a farm house on a hill with trees', 'a living room with a sofa and books', 'dust and embers over a desert', 'fog in a harbour with boats', 'a gym with a man who trains', ''];
/** What a function of the kit can be told: the names in its brackets, and whether it takes any others. */
const signature = (name) => { for (const f of FILES) { const m = new RegExp(`^def ${name}\\(([\\s\\S]*?)\\):\\n`, 'm').exec(readFileSync(join(HOME, f), 'utf8')); if (m) return { names: [...` ${m[1]}`.matchAll(/[ ,(*](\w+)\s*(?==|,|$)/g)].map((x) => x[1]), any: /\*\*\w+/.test(m[1]) }; } return null; };
/** The calls written in a text, with what is said in their brackets. Inside a call another may stand. */
function calls(text) {
  const out = []; for (const m of text.matchAll(/(?<![\w.'"])([a-z]\w+)\(/g)) {
    let deep = 1, i = m.index + m[0].length, quote = null; const from = i; for (; i < text.length && deep; i += 1) { const c = text[i]; if (quote) { if (c === quote) quote = null; } else if (c === "'" || c === '"') quote = c; else if ('([{'.includes(c)) deep += 1; else if (')]}'.includes(c)) deep -= 1; }
    const inside = text.slice(from, i - 1); let flat = '', d = 0, q = null; for (const c of inside) { if (q) { if (c === q) q = null; continue; } if (c === "'" || c === '"') { q = c; continue; } if ('([{'.includes(c)) { d += 1; continue; } if (')]}'.includes(c)) { d -= 1; continue; } if (!d) flat += c; }
    out.push({ name: m[1], told: [...flat.matchAll(/(\w+)\s*=/g)].map((x) => x[1]) });
  } return out;
}

test('one list names every file of the kit, and the harness runs that list', () => {
  assert.deepEqual([...FILES].sort(), readdirSync(HOME).filter((f) => f.endsWith('.py') && f !== 'harness.py').sort());
  const harness = readFileSync(join(HOME, 'harness.py'), 'utf8'); assert.match(harness, /for name in json\.load\(open\(os\.path\.join\(HERE, "kit\.json"\)/); assert.ok(!FILES.some((f) => harness.includes(`"${f}"`)), 'a second list would go stale');
});

test('two files of the kit never give one name to two things', () => {
  // All files run in one space: a second _wall in another file would quietly take the place of the first. hair.py is meant to do so with the plain hair of people.py.
  const by = new Map(); for (const f of FILES) for (const n of new Set([...readFileSync(join(HOME, f), 'utf8').matchAll(/^(?:def|class) (\w+)|^(\w+(?:, *\w+)*) *=[^=]/gm)].flatMap((m) => m[1] ? [m[1]] : m[2].split(/, */)))) by.set(n, [...(by.get(n) ?? []), f]);
  const twice = [...by].filter(([n, fs]) => fs.length > 1 && !(fs.length === 2 && fs.includes('hair.py') && fs.includes('people.py')) && n !== '_remember' && n !== '_PEOPLE');
  assert.deepEqual(twice, []);
});

test('every call the coder is shown exists, and takes what it is told', () => {
  const seen = new Set(); for (const w of WISHES) for (const moving of [false, true]) for (const c of calls(kitFor(w, { moving }))) {
    if (['here'].includes(c.name)) continue; seen.add(c.name); assert.ok(COMMANDS.includes(c.name), `${c.name}() is shown for "${w}" and is not in the kit`); const can = signature(c.name);
    if (!can.any) for (const k of c.told) assert.ok(can.names.includes(k), `${c.name}() is shown with ${k}=, which it does not know (${can.names.join(', ')})`);
  }
  for (const n of ['street', 'back_street', 'boulevard', 'court', 'city', 'person', 'passer_by', 'face_light', 'open_sky', 'sea', 'jet', 'eagle', 'mountain', 'put', 'building', 'old_house', 'rain', 'film', 'clip', 'passing', 'handheld', 'adrift', 'greeble']) assert.ok(seen.has(n), `${n}() is never shown to anyone`);
});

test('the places can call for the people in them', () => {
  // walkers() tells whoever makes a person where they stand, how big they are, whether they carry an umbrella or a light. It once told person(), which knows none of that, and every street stopped.
  const body = readFileSync(join(HOME, 'places.py'), 'utf8').split('def walkers(')[1].split('\ndef ')[0], told = calls(body).find((c) => c.name === 'dict').told, can = signature('passer_by');
  assert.ok(told.length > 4, 'the list of what walkers() tells was found'); for (const k of told) assert.ok(can.any || can.names.includes(k), `walkers() says ${k}=, which passer_by() does not know (${can.names.join(', ')})`);
  assert.match(body, /get\("passer_by"\) or globals\(\)\.get\("person"\)/, 'passer_by() comes first');
});

test('a wish is shown what suits it, first the whole place, and little enough for a small model', () => {
  const night = kitFor(WISHES[2]), day = kitFor(WISHES[3]), man = kitFor(WISHES[1]), box = kitFor(WISHES[0]);
  assert.match(night, /street\(seed=1/); assert.doesNotMatch(night, /boulevard\(/); assert.match(day, /boulevard\(/); assert.doesNotMatch(day, /film\('neon'\)\n/); assert.match(day, /'sports car'/); assert.match(man, /person\(/); assert.match(man, /open_sky\(/); assert.match(man, /jet\(/);
  assert.match(kitFor(WISHES[4]), /court\(/); assert.match(kitFor(WISHES[5]), /back_street\(/); assert.match(kitFor(WISHES[6]), /city\(seed=1\)/); assert.doesNotMatch(box, /person\(|street\(|open_sky\(/);
  for (const w of WISHES) { const n = kitFor(w, { moving: true }).length; assert.ok(n < 4000, `${n} letters for "${w}"`); assert.match(kitFor(w), /film\(\)/); }
  assert.match(kitFor('a clip of a street', { moving: true }), /clip\(\)/); assert.doesNotMatch(kitFor('a picture of a street'), /clip\(\)/);
});

test('things are found by any of their names, in one or many, the longest name first', () => {
  assert.ok(THINGS.length > 110); assert.equal(thingsFor('two vending machines by the wall')[0], 'vending machine'); assert.equal(thingsFor('an ATM')[0], thingsFor('a cash machine')[0]); assert.ok(thingsFor('a street with a fire hydrant').includes('fire hydrant'));
  assert.ok(thingsFor('a room').length >= 4, 'a place brings the things that stand in it'); assert.deepEqual(thingsFor(''), []); assert.ok(thingsFor(THINGS.flat().join(' ')).length <= 28); assert.ok(!THINGS.flat().includes('person'), 'person() is the way to people');
});

test('a finished script takes along the files it uses and no others', () => {
  assert.deepEqual(filesFor("shape('box', (0, 0, 0), (1, 1, 1), '#fff')"), ['helpers.py', 'layers.py']); const man = filesFor("person((0, 0, 0))"); for (const f of ['cloth.py', 'people.py', 'wear.py', 'person.py']) assert.ok(man.includes(f), f); assert.ok(!man.includes('downtown.py'));
  assert.ok(filesFor("put('sofa', (0, 0, 0))").includes('rooms.py')); assert.ok(filesFor('city()').includes('harbour.py')); assert.ok(filesFor('sea()').includes('air.py')); assert.deepEqual(filesFor('x = 1'), ['helpers.py', 'layers.py']);
  for (const c of COMMANDS) { const f = filesFor(`${c}()`); assert.deepEqual(f, FILES.filter((x) => f.includes(x)), 'in the order they build on each other'); assert.ok(f.some((x) => new RegExp(`^def ${c}\\(`, 'm').test(sourceOf([x]))), c); }
  assert.ok(needsPeople(man)); assert.ok(!needsPeople(['helpers.py'])); assert.ok(existsSync(join(PEOPLE, 'face.npz'))); assert.match(PEOPLE_CREDITS, /Lee Perry-Smith/); assert.match(PEOPLE_CREDITS, /CC BY 3\.0/);
});

test('a command that the coder writes again is taken out, whichever file it is from', () => {
  assert.equal(ownHelpers("def person(x):\n    return x\n\nperson((0, 0, 0))\n"), "person((0, 0, 0))\n"); assert.equal(ownHelpers("def rain(much):\n    pass\ndef my_wall():\n    pass\n"), 'def my_wall():\n    pass\n');
});

test('the commands run with only the files that are found for them (real Blender)', { skip: real }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'km-kit-')); try {
    const list = ["put('bench', (0, 0, 0)); put('vending machine', (2, 0, 0)); put('sports car', (5, 0, 0), turn=-32)", 'film()', "clip(); adrift('dust')", 'pavement(20, 2, (0, 10, 0))', 'haze(0.02)', "camera((0, 0, 1.7), to=(0, 9, 1)); light('POINT', (0, 3, 3), 100); rain(0.5)", 'jet((0, 0, 0), turn=0)', 'open_sky(sun=(62, 46)); sea(level=0)', "laptop((0, 0, 0)); sunglasses((0, 0, 1))", "a = shape('box', (0, 0, 1), (2, 2, 2), '#888888'); greeble(a)", 'sunny_day(); far_haze()', "tree((0, 0, 0), 7, 'poplar')"].map((c) => [c, filesFor(c)]);
    writeFileSync(join(dir, 'list.json'), JSON.stringify({ home: HOME, list })); writeFileSync(join(dir, 'run.py'), `import json, os, sys, bpy
J = json.load(open(sys.argv[-1])); bad = 0
for call, files in J["list"]:
    bpy.ops.wm.read_factory_settings(use_empty=True); bpy.context.scene.world = bpy.data.worlds.new("World")
    sp = {"__name__": "__main__", "WIDTH": 320, "HEIGHT": 180, "FRAMES": 24, "FPS": 24, "_PEOPLE_FOLDER": os.path.join(J["home"], "..", "people")}
    try:
        for f in files: exec(compile(open(os.path.join(J["home"], f), encoding="utf-8").read(), f, "exec"), sp)
        exec(call, sp); sp["_share"](); print("FINE", call)
    except Exception as e:
        bad = 1; print("STOPPED", call, type(e).__name__, e)
sys.exit(bad)
`); const r = spawnSync(PY, [join(dir, 'run.py'), join(dir, 'list.json')], { encoding: 'utf8', timeout: 170_000 }), said = r.stdout.split('\n').filter((l) => /^(FINE|STOPPED)/.test(l)); assert.equal(said.filter((l) => l.startsWith('FINE')).length, list.length, said.filter((l) => l.startsWith('STOPPED')).join('\n') || r.stderr.slice(-800));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
