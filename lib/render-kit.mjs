// THE KIT: everything assets/render can make in one call, and which of it to tell the coder about. The kit holds hundreds of
// finished things, whole places, people, skies and movement; a small model can use only what it is shown, and it is shown
// little at a time. So this reads the kit's own files, picks what suits the words of this render, and writes it down as calls
// that work as they stand. It also knows which files a script needs, so that a finished script carries those and no others.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME = fileURLToPath(new URL('../assets/render/', import.meta.url)), read = (f) => readFileSync(join(HOME, f), 'utf8');
/** The kit's files in the order they build on each other. The harness runs them in the same order. */
export const FILES = JSON.parse(read('kit.json'));
export const PEOPLE = join(dirname(join(HOME, '.')), 'people');
const SOURCE = Object.fromEntries(FILES.map((f) => [f, read(f)]));
/** Every command a scene may call: the functions of the kit without a line before their name. */
export const COMMANDS = [...new Set(FILES.flatMap((f) => [...SOURCE[f].matchAll(/^def ([a-z]\w*)\(/gm)].map((m) => m[1])))];
/** The things put() makes, each with all the names it goes by. */
export const THINGS = FILES.flatMap((f) => [...SOURCE[f].matchAll(/^@_part\(([^)]*)\)/gm)].map((m) => [...m[1].matchAll(/"([^"]+)"/g)].map((n) => n[1]))).filter((n) => n.length && !n.includes('person'));  // person() makes far better people than the plain figure of the catalogue

// Whole places. Each line works as it stands: the camera and the finish are those the place was made for.
const PLACES = [
  { about: /\b(boulevard|avenue|high ?way|sunny (?:street|road|city)|mega ?(?:building|city|tower)s?|skyscrapers?|palms?|sports? car|cyber\w*|futuristic|downtown|los angeles|miami|night city)\b/i, by: 'day', text: `boulevard(seed=1, people=6, cars=4)   a wide sunny road in a city of giants, with palms, billboards and cars. It brings its own sun and sky
      camera((0, 0, 1.6), to=(0.6, 10, 3.0), lens=20); put('sports car', (0.05, 5.3, 0), turn=-32); film()` },
  { about: /\b(neon|night|alley|cyber\w*|blade runner|tokyo|hong kong|chinatown|rainy? (?:street|night)|ramen|noodles?|shops? (?:street|signs?)|narrow street)\b/i, by: 'night', text: `street(seed=1, people=10, cars=2, wet=0.8)   a narrow street at night: shops, neon signs, cables, wet ground
      surroundings('night', strength=0.35); haze(0.012); camera((0.4, 0.5, 1.7), to=(0, 14, 3.2), lens=26); rain(0.6); film('neon')` },
  { about: /\b(back ?street|old (?:town|street|houses?)|brick|new york|brooklyn|bronx|fire escapes?|pawn|grey day|run ?down|worn|city street|sedan)\b/i, text: `back_street(seed=1, people=2)   an old brick street corner on a grey day: iron stairs, shutters with sprayed names, small shops, an old sedan
      camera((0, 0, 1.9), to=(-2.96, 9.55, 1.9), lens=30); scene.camera.data.shift_y = 0.12; film('neon', exposure=1.24, bloom=0.3)` },
  { about: /\b(modern|glass (?:house|building|front)|curved|lobby|lounge|court(?:yard)?|dusk|twilight|office building|campus|hotel|gym|rainy (?:day|evening|dusk))\b/i, text: `court(seed=1, people=5)   modern curved glass buildings at dusk, wet from rain, with lit rooms and flower beds
      camera((0, 0, 1.65), to=(0, 10, 1.65), lens=25); scene.camera.data.shift_y = 0.078; rain(); film()` },
  { about: /\b(from above|aerial|bird'?s|drone (?:shot|view)|city (?:view|map|model)|sky ?line|harbou?r|boston|manhattan|satellite|map|whole city|port|waterfront)\b/i, text: `city(seed=1)   a whole city from above, 2 km wide: towers, brick streets, a park, a harbour with bridges, cars and boats. plan= takes real outlines and heights
      camera((0, -1500, 900), to=(0, 0, 0), lens=50); film('soft', dark_edges=0)` },
];
// What people, sky, air and movement are made with.
const PARTS = [
  { about: /\b(m[ae]n|wom[ae]n|person|people|someone|somebody|guy|girl|boy|lady|he|she|they|him|her|figure|character|human|walk\w*|sit\w*|stand\w*|run\w*|kick\w*|rider?|riding|hoodie|jeans|portrait|face|crowd|model|worker|dancer)\b/i, text: `person((0, 0, 0), turn=0, sex='man', age=30, wears='grey hoodie, blue jeans, white sneakers', pose='stand', hair='messy', mood='calm', looks='mixed')   a grown-up, dressed, with real skin, hair and folded cloth
      turn=0 looks at the camera. pose: 'stand', 'walk', 'run', 'sit', 'sit on the edge', 'flying kick', 'ride'. sex: 'man', 'woman'. wears: plain words with colours, also 'hoodie saying HELLO', jacket, joggers, boots, scarf, sunglasses, bag
      who = person(…, detail=2) for the one the picture is about; face_light(who, side=55, up=32) puts light on the face
  passer_by((3, 12, 0), turn=90, seed=4)   somebody in the street, another one for every seed` },
  { about: /\b(plane|jet|aircraft|airliner|flight|fly\w*|wing|clouds?|sky|above the|altitude|eagle|bird|dragon)\b/i, text: `open_sky(sun=(62, 46))   the sky as the air makes it, and its sun. Say it first; then clouds(count=200, level=-450), sea(level=-3000), island((900, 5000, -3000)), mountain((0, 9000, -900), snow=0.5)
  jet((0, 0, 0), turn=0)   a private jet in flight, 20 long, looking at the camera at turn=0. eagle((0, 0, 0), turn=0, pose='glide')   an eagle to ride on, 6.6 across; eagle(…)['seat'] is where a rider sits` },
  { about: /\b(sea|ocean|island|beach|coast|boat|ship|lagoon|atoll|water|bay)\b/i, text: `open_sky(sun=(62, 46)); sea(level=0, wind=0.5)   open water to the horizon under a real sky. island((0, 900, 0), long=1800, wide=900, high=170)   also kind='atoll'` },
  { about: /\b(mountains?|snow\w*|alps|peaks?|glacier|summit|hills?|valley)\b/i, text: `open_sky(sun=(62, 40)); mountain((0, 9000, 0), wide=6000, high=2600, snow=0.45)   a mountain with ridges, gullies and snow` },
  { about: /\b(houses?|buildings?|street|town|city|block|shop|store|front|facade|home)\b/i, text: `building((0, 12, 0), wide=11, floors=6, style='brick', seed=1)   a building with rooms behind its windows and shops at its foot; style: concrete, plaster, tiled, brick, panels, dark, white, red. turn=90 or -90 along a street
  old_house((0, 12, 0), wide=8, floors=4, kind='red', shop='books', seed=1)   real bricks, sash windows, iron stairs. skyline((0, 120, 0), wide=200)   towers far away
  road(long=60, wide=7, wet=0.3)   a worn road along y with kerbs and pavements. pavement(20, 2, (0, 10, 0))   a strip of it along x` },
  { about: /\b(machin\w*|robot|space ?ship|star ?ship|spaceship|mech|engine|reactor|sci-?fi|futuristic|cyber\w*|hangar|station|drone|gears?)\b/i, text: `greeble(thing, size=0.3, much=0.8)   covers the sides of any thing with machinery: plates, pipes, hatches, lamps` },
  { about: /\b(rain\w*|wet|storm|fog\w*|mist\w*|haze|hazy|smoke|steam)\b/i, text: `rain(0.8)   after camera(): fine rain, wet things, rings in the puddles. haze(0.02)   damp air with a glow round lamps. steam((1, 6, 0))   from a grate. wet(0.6)   wet ground without rain` },
  { about: /\b(snow\w*|dust\w*|leaves|petals|embers?|ash|fire|flames?|pollen|heat|hot|desert|wind\w*|blow\w*)\b/i, text: `adrift('dust', around=(0, 2, 1.5), size=(6, 6, 3), wind=(0.5, 0, 0))   also 'snow', 'leaves', 'petals', 'embers', 'ash', 'pollen'. shimmer((0, 3, 0.4), to=(4, 3, 0.6))   hot air that trembles` },
];
const MOVING = `clip()   first of all, for a moving picture: real motion blur. Then passing([sea1, clouds1], by=(0, -60, 0)) lets things go by, spinning(wheel, 2, 'X') turns one, handheld(scene.camera) holds the camera like a person`;
const LAST = `film()   last of all: glow round bright lights, a little lens blur at the edges and grain. film('neon'), film('soft'), exposure=0.3 brightens, bloom=0 for none`;

const simple = (w) => w.toLowerCase().replace(/(?:sses|shes|ches|xes)$/, (m) => m.slice(0, -2)).replace(/ies$/, 'y').replace(/([^s])s$/, '$1');
const inWords = (text) => ` ${(String(text ?? '').match(/[a-z]+/gi) ?? []).map(simple).join(' ')} `;
// Words that name a kind of place, and the things that belong to it. What a small model leaves out is mostly the small stuff.
const BELONGS = [
  [/\b(street|alley|road|city|town|downtown|boulevard|avenue)\b/i, ['lamp post', 'traffic light', 'manhole', 'bollard', 'trash bags', 'fire hydrant', 'bike', 'car', 'boxes', 'poster']],
  [/\b(night|neon|cyber\w*|futuristic)\b/i, ['neon', 'blade sign', 'screen', 'vending machine', 'ac unit', 'steam pipe', 'cables']],
  [/\b(house|building|wall|front|facade|roof)\b/i, ['window', 'door', 'ac unit', 'satellite dish', 'pipes', 'awning', 'balcony', 'fire escape']],
  [/\b(shop|store|market|cafe|restaurant)\b/i, ['shopfront', 'awning', 'sign', 'market stall', 'crates', 'lantern', 'vending machine']],
  [/\b(room|office|lobby|lounge|living|interior|inside|library)\b/i, ['sofa', 'armchair', 'book shelf', 'curtain', 'potted plant', 'bar stool']],
  [/\b(garden|park|court|yard|terrace)\b/i, ['hedge', 'flower bed', 'lawn', 'bench', 'planter', 'potted plant']],
  [/\b(factory|industr\w*|warehouse|dock|machine|space|sci-?fi|robot)\b/i, ['container', 'pipes', 'duct', 'barrel', 'pallet', 'control panel', 'robot arm', 'electric box']],
  [/\b(gym|fitness|training)\b/i, ['dumbbell rack', 'power rack', 'gym bench', 'running machine', 'exercise bike']],
];

/** The things of the catalogue that these words speak of, and those that belong where they play. Most fitting first, each once. */
export function thingsFor(words, most = 28) {
  const text = inWords(words), first = new Map(THINGS.flatMap((names) => names.map((n) => [n, names[0]]))), found = new Map();
  for (const names of THINGS) for (const n of names) { const at = text.indexOf(inWords(n)); if (at >= 0 && !found.has(names[0])) found.set(names[0], { size: n.split(' ').length, at }); }
  const said = [...found].sort((a, b) => b[1].size - a[1].size || a[1].at - b[1].at).map(([n]) => n), near = BELONGS.filter(([p]) => p.test(words ?? '')).flatMap(([, l]) => l.map((n) => first.get(n)).filter(Boolean));
  return [...new Set([...said, ...near])].slice(0, most);
}
/** What this render can use of the kit, as calls that work. `moving` when it is a clip. Always short: a small model reads it at every try. */
export function kitFor(words, { moving = false } = {}) {
  const text = String(words ?? ''), night = /\b(night|midnight|dark|neon)\b/i.test(text), day = /\b(day|sun\w*|noon|morning|bright)\b/i.test(text), out = [];
  const places = PLACES.filter((p) => p.about.test(text)).filter((p) => !(p.by === 'day' && night && !day) && !(p.by === 'night' && day && !night)).slice(0, 2), parts = PARTS.filter((p) => p.about.test(text)).slice(0, 5), things = thingsFor(text);
  if (places.length) out.push(`A WHOLE PLACE in one call, with its camera. Take one when it suits, then put things and people into it:\n${places.map((p) => `  ${p.text}`).join('\n')}`);
  out.push(`  put('${things[0] ?? 'bench'}', (x, y, 0), turn=0)   one finished thing at its true size, standing at that spot; its front looks at the camera at turn=0. For walls: the spot is where its back touches the wall.${things.length ? `\n      What may suit: ${things.join(', ')}. There are ${THINGS.length} in all, so ask for others by a plain name` : ''}`);
  for (const p of parts) out.push(`  ${p.text}`);
  if (moving) out.push(`  ${MOVING}`); out.push(`  ${LAST}`);
  return `READY-MADE, at true size (one unit is a metre) and with all their small parts. They look far more real than anything built from shapes. Use them first and build only what is missing:\n${out.join('\n')}`;
}

// What a file or a script uses: whatever it calls, and every name written like one of the kit's own (_so or SO). A name that it
// gives to something of its own inside is not the kit's.
const bare = (text) => text.replace(/"""[\s\S]*?"""/g, ' ').replace(/^[ \t]*#.*$/gm, ' ').replace(/ {2}# .*$/gm, ' ');
const wordsOf = (text) => { const t = bare(text), own = new Set([...t.matchAll(/^[ \t]+def (\w+)\(|\b(\w+) = lambda\b/gm)].map((m) => m[1] ?? m[2])); return new Set([...(t.match(/(?<![\w.])[a-z]\w*(?=\()/g) ?? []), ...(t.match(/(?<![\w.])(?:_\w+|[A-Z][A-Z_]+)\b/g) ?? [])].filter((w) => !own.has(w))); };
const WHERE = new Map(); for (const f of FILES) for (const m of SOURCE[f].matchAll(/^(?:def|class) (\w+)|^(\w+(?:, *\w+)*) *=[^=]/gm)) for (const n of m[1] ? [m[1]] : m[2].split(/, */)) if (!WHERE.get(n)?.includes(f)) WHERE.set(n, [...(WHERE.get(n) ?? []), f]);
const NEEDS = Object.fromEntries(FILES.map((f) => [f, [...new Set([...wordsOf(SOURCE[f])].flatMap((w) => { const by = WHERE.get(w) ?? []; return by.includes(f) ? [] : by; }))]]));
/** The files of the kit that a script needs, in their order. put() finds its things by name, so a name in the script brings the file that makes it. */
export function filesFor(script) {
  const need = new Set(['helpers.py', 'layers.py']), add = (f) => { if (need.has(f) && f !== 'helpers.py' && f !== 'layers.py') return; need.add(f); for (const g of NEEDS[f]) if (!need.has(g)) add(g); };
  for (const w of wordsOf(script)) if (COMMANDS.includes(w)) for (const f of WHERE.get(w) ?? []) add(f);
  if (/\bput\(/.test(script)) for (const f of FILES) if (/^@_part\(/m.test(SOURCE[f])) add(f);
  return FILES.filter((f) => need.has(f));
}
/** Does this script need the people's shapes and skins beside it? */
export const needsPeople = (files) => files.includes('people.py') && existsSync(PEOPLE);
/** Whose work the people are made of: goes into credits.txt beside a finished render with people in it. */
export const PEOPLE_CREDITS = `The people are made by code. The skin's fine relief comes from "Infinite, 3D Head Scan" by Lee Perry-Smith
  From: a work at www.triplegangers.com, taken from the three.js examples
  Changed: only the fine relief of the skin is kept, moved onto another shape
  Licence: CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/). Its author asks to be named
  Their shapes and skin colours: ICT FaceKit (MIT, USC Institute for Creative Technologies), MakeHuman (CC0), Microsoft Rocketbox (MIT, Microsoft).
  The full licence texts are in people/README.md, in the folder beside the script`;
export const sourceOf = (files) => files.map((f) => SOURCE[f]).join('\n\n');
