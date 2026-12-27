// The whole Brain Library as one list (lib/library-listing.mjs): what the Ronin Launcher shows, asked live through
// GET /admin/brain-library or built into the Launcher. Nothing of the library may be missing, listed twice, or carry an address.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { LIBRARY_SCHEMA } from '../lib/brain-library.mjs';
import { createItemModeStore, itemModesPath } from '../lib/datasets.mjs';
import { LIBRARY_COPY, LISTING_KINDS, LISTING_SCHEMA, buildListing, createLibraryView, modelName, readShipped } from '../lib/library-listing.mjs';
import { createCompanion } from '../lib/phone-companion.mjs';

/** A catalog file, plain or gzipped (the Hugging Bay index ships as .json.gz). */
const catalog = (p) => {
  for (const url of [new URL(`../catalog/${p}`, import.meta.url), new URL(`../catalog/${p}.gz`, import.meta.url)]) {
    let b; try { b = readFileSync(url); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    return JSON.parse((b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b).toString('utf8'));
  }
  throw new Error(`catalog file not found: ${p}`);
};
const run = { file: 'm5-pro-24gb.json', context: 16384, tokS: 86.5, holdsGb: 9.4, why: 'holds 15.22 GB > 8.5 GB', tools: 89, route: 100, write: 100, host: 'Apple M5 Pro', ramGb: 24 };
const model = (tag, more = {}) => ({ tag, slug: tag.toLowerCase().replace(/[^a-z0-9]+/g, '-'), from: tag, base: null, license: null, kind: 'abliterated', redistributable: false, note: null, capabilities: ['completion', 'tools'], picks: [], status: 'option', bench: [], weights: null, ...more });
const JEV = 'zefancai/open-jev-2b:merged-abliterated', CODER = 'hf.co/mradermacher/Qwen3-Coder-30B-A3B-Instruct-Heretic-i1-GGUF:i1-IQ3_M', WRITER = 'huihui_ai/qwen3-abliterated:8b';
/** The shape the published library.json has: picks per Mac size, and more than Kingmaker's own table knows. */
const library = () => ({
  schema: LIBRARY_SCHEMA, updatedAt: '2026-12-20T09:14:42.000Z', devices: [],
  classes: [8, 16].map((c) => ({ class: c, pack: `${c} GB · ${c === 8 ? 'Lean' : 'Standard'}`, label: `${c} GB`, roles: { writer: WRITER, coder: CODER, scanner: JEV }, maxResidentGb: 7.5, context: 8192, concurrent: 2, downloadGb: 14.1, status: 'measured' })),
  models: [
    model(JEV, { slug: 'zefancai-open-jev-2b-merged-abliterated', kind: 'merged-model', license: 'apache-2.0', capabilities: ['scoring'], picks: [{ class: 8, role: 'scanner' }, { class: 16, role: 'scanner' }], status: 'pick', note: 'SECRET NOTE with https://example.com/repo', weights: { release: 'model-x', size: 1322977824, sha256: 'a'.repeat(64), parts: [{}] } }),
    model(WRITER, { slug: 'huihui-ai-qwen3-abliterated-8b', from: 'huihui-ai/Qwen3-8B-abliterated', base: 'Qwen/Qwen3-8B', license: 'apache-2.0', picks: [{ class: 16, role: 'writer' }, { class: 16, role: 'reasoning' }], status: 'pick', bench: [run], weights: { size: 5e9, parts: [{}, {}, {}] } }),
    model(CODER, { kind: 'uncensored', picks: [{ class: 8, role: 'coder' }], status: 'pick' }),
    model('local/qwen3-coder-30b-a3b-instruct-heretic.i1-iq3_m', { kind: 'uncensored', bench: [run] }),
    model('hf.co/bartowski/RecursiveSI_flint-GGUF:IQ4_XS', { kind: 'stock' }),
  ],
  bigOptions: [{ tag: 'Kimi-K3', slug: 'kimi-k3', kind: 'stock', license: 'kimi-k3', from: 'moonshotai/Kimi-K3', params: '2.8T total', context: '1M tokens', forRamGb: [512], files: [{ quant: 'UD-Q1_0', gb: 466 }], runtime: 'Not Ollama', note: 'SECRET BIG NOTE', links: ['https://huggingface.co/moonshotai/Kimi-K3'] }],
  applications: [{ id: 'moneyprinterturbo', name: 'MoneyPrinterTurbo', version: '1.3.9', summary: 'Generate short videos.', license: 'MIT', size: 140312751 }],
  skills: [{ id: 'kingmaker-source-review', name: 'Source review', summary: 'Review a source before anything from it is used.' }],
});
const references = { entries: [{ id: 'turbo', canonical_repository: 'harry0703/MoneyPrinterTurbo', status: 'QUARANTINED', code_license: 'MIT', hardware: 'unknown' }, { id: 'faithc', requested_repository: 'va3id/FaithC', status: 'BLOCKED' }] };
const candidates = { entries: [{ id: 'srt', repository: 'cdown/srt', status: 'QUARANTINED', code_license: 'MIT' }, { id: 'agent-reach', repository: null, status: 'BLOCKED' }] };
const shipped = readShipped();
const listing = (more = {}) => buildListing({ library: library(), references, candidates, shipped, ...more });
const of = (l, kind) => l.entries.filter((e) => e.kind === kind), fact = (e, label) => e.facts.find((f) => f.label === label)?.value ?? null;

test('everything in the library is listed, once', () => {
  const l = listing(), ids = new Set(l.entries.map((e) => e.id)), lib = library();
  assert.equal(l.schema, LISTING_SCHEMA); assert.equal(l.updatedAt, lib.updatedAt); assert.equal(ids.size, l.entries.length, 'no id twice');
  assert.deepEqual(l.kinds, Object.entries(LISTING_KINDS).map(([id, label]) => ({ id, label })), 'the groups, named and in order');
  assert.deepEqual(buildListing({ library: { ...lib, applications: [], bigOptions: [], skills: [] }, shipped: {} }).kinds.map((k) => k.id), ['pack', 'model'], 'a group nothing is in is not named');
  for (const e of l.entries) { assert.ok(LISTING_KINDS[e.kind], `${e.id}: a known kind`); assert.ok(!/undefined|null|NaN|\[object|^\s*$/.test([e.name, e.detail ?? '-', ...e.facts.flatMap((f) => [f.label, f.value])].join('\n')), `${e.id} reads well`); }
  const want = (kind, wanted) => { for (const id of wanted) assert.ok(ids.has(id), `${id} is in the list`); return wanted.length; };
  assert.equal(of(l, 'pack').length, want('pack', lib.classes.map((c) => `pack:${c.class}gb`)));
  want('model', lib.models.map((m) => `model:${m.slug}`));
  assert.equal(of(l, 'application').length, want('application', ['application:moneyprinterturbo']));
  // What this build's own catalog holds, counted from its files.
  assert.equal(of(l, 'big').length, lib.bigOptions.length + readdirSync(new URL('../catalog/model-candidates/', import.meta.url)).filter((f) => f.endsWith('.json')).length);
  assert.equal(of(l, 'tool').length, want('tool', catalog('tools/index.json').tools.map((t) => `tool:${t.id}`)));
  assert.equal(of(l, 'training').length, want('training', catalog('training/index.json').modules.map((m) => `training:${m.id}`)));
  assert.equal(of(l, 'method').length, want('method', catalog('methods/index.json').methods.map((m) => `method:${m.id}`)));
  assert.equal(of(l, 'skill').length, want('skill', ['skill:kingmaker-source-review', ...catalog('native-asset-methods/index.json').methods.map((m) => `skill:${m.id}`), ...catalog('native-creation-skills/index.json').methods.map((m) => `skill:${m.id}`)]));
  const topics = catalog('edge-cases/index.json').files.map((f) => catalog(`edge-cases/${f}`).topic);
  assert.equal(of(l, 'knowledge').length, want('knowledge', ['knowledge-library', 'discovery:builds', ...topics.map((t) => `edge-cases:${t}`)]));
  const techniques = readdirSync(new URL('../catalog/asset-source-references/', import.meta.url)).filter((f) => f.endsWith('.json'));
  assert.equal(of(l, 'reference').length, want('reference', [...references.entries, ...candidates.entries].map((s) => `source:${s.id}`)) + techniques.length);
  assert.equal(fact(l.entries.find((e) => e.id === 'discovery:builds'), 'Builds'), catalog('huggingbay.json').models.length.toLocaleString('en-US'));
});

test('Jev is in it, and works after the big model: never in the answering seat', () => {
  const l = listing(), jev = l.entries.find((e) => e.id === 'model:zefancai-open-jev-2b-merged-abliterated');
  assert.equal(jev.name, 'Open Jev 2B abliterated'); assert.equal(jev.badge, 'Abliterated'); assert.equal(jev.collection, 'Picks'); assert.equal(jev.mode, 'stream');
  assert.match(jev.detail, /after the big model has answered.*Not a chat model/); assert.equal(fact(jev, 'Picked for'), 'Decisions and scanning on every Mac'); assert.equal(fact(jev, 'Download'), '1.3 GB');
  for (const p of of(l, 'pack')) { assert.equal(fact(p, 'Decisions and scanning'), 'Open Jev 2B abliterated'); assert.equal(fact(p, 'Writing'), 'Qwen3 8B abliterated'); }
  assert.equal(fact(jev, 'Measured'), 'Not yet'); assert.equal(fact(jev, 'Checked'), null);
  const loader = { gguf: 'x.loader.gguf', sha256: 'b'.repeat(64), size: 1322977824, byHead: true };
  const said = listing({ library: { ...library(), models: library().models.map((m) => (m.tag === JEV ? { ...m, summary: 'The library says it itself.', checked: { on: '2026-12-24', with: 'Ollama', result: 'Loads and answers. Got 9 of 12 right.' }, weights: { ...m.weights, loader } } : m)) } }).entries.find((e) => e.id === jev.id);
  assert.equal(said.detail, 'The library says it itself.');
  assert.equal(fact(said, 'Checked'), 'Loads and answers. Got 9 of 12 right. (2026-12-24)', 'how it did is said, not hidden'); assert.equal(fact(said, 'Measured'), null);
  assert.equal(fact(said, 'Weights'), 'In the library, in 1 checked part; Kingmaker puts it in today\'s layout after the download');
});

test('names and facts only: no address, no raw note', () => {
  const all = JSON.stringify(listing());
  for (const no of ['://', 'hf.co/', 'github.com', 'huggingface.co', 'huggingbay.xyz', 'SECRET']) assert.ok(!all.includes(no), `no ${no} in the list`);
});

test('a pick of Kingmaker\'s that the library has too is one entry; the rest get their own', () => {
  const l = listing(), coder = l.entries.find((e) => e.id === `model:${library().models[2].slug}`), own = l.entries.filter((e) => e.id.startsWith('bay:'));
  assert.equal(fact(coder, 'Kingmaker\'s pick'), 'Coder (fast MoE)'); assert.equal(fact(coder, 'Licence'), 'Apache 2.0', 'from the build\'s own card');
  assert.match(fact(coder, 'Speed'), /^86\.5 tokens a second on a 24 GB Mac \(M5 Pro\)$/, 'the run of the identical build that was loaded by hand');
  assert.equal(own.length, catalog('kingmaker-picks.json').picks.length + catalog('essentials.json').essentials.length - 1); assert.ok(!own.some((e) => /Coder 30B/.test(e.name)));
  const local = l.entries.find((e) => /local file/.test(e.name));
  assert.equal(local.name, 'Qwen3 Coder 30B A3B Heretic (local file)'); assert.equal(fact(local, 'Same build as'), 'Qwen3 Coder 30B A3B Heretic'); assert.equal(fact(local, 'In memory'), '15.22 GB at 16k context');
  assert.equal(new Set(of(l, 'model').map((e) => e.name)).size, of(l, 'model').length, 'no two models read the same');
});

test('names people can read', () => {
  for (const [tag, name, build] of [
    ['huihui_ai/qwen2.5-coder-abliterate:7b', 'Qwen2.5 Coder 7B abliterated', null], ['gemma4:e4b', 'Gemma 4 E4B', null], ['hf.co/webAI-Official/TwIL-8B:Q4_K_M', 'TwIL 8B', 'Q4_K_M'],
    ['hf.co/mradermacher/gpt-oss-20b-i1-GGUF:i1-IQ4_XS', 'gpt-oss 20B', 'IQ4_XS'], ['hf.co/bartowski/RecursiveSI_flint-GGUF:IQ4_XS', 'RecursiveSI Flint', 'IQ4_XS'], ['huihui_ai/deepseek-r1-abliterated:14b', 'DeepSeek R1 14B abliterated', null],
    ['hf.co/mradermacher/Huihui-Qwen3-14B-abliterated-v2-GGUF:Q5_K_M', 'Qwen3 14B v2 abliterated', 'Q5_K_M'], ['ggml-org/bge-m3-Q8_0-GGUF', 'BGE-M3', 'Q8_0'],
  ]) { const n = modelName(tag); assert.equal(n.name, name); assert.equal(n.build, build, tag); }
});

test('the owner\'s stream or download choices land on the entry, a tool\'s from any of its platforms', () => {
  const l = listing({ modes: { 'model:huihui-ai-qwen3-abliterated-8b': 'download', 'method:execution-loop': 'download', 'tool:opencode@macos-arm64': 'download', 'model:hf-co-bartowski-recursivesi-flint-gguf-iq4-xs': 'download', 'tool:open': 'download' } });
  const mode = (id) => l.entries.find((e) => e.id === id).mode;
  assert.equal(mode('model:huihui-ai-qwen3-abliterated-8b'), 'download'); assert.equal(mode('tool:opencode'), 'download'); assert.equal(mode('tool:kali-bench'), 'stream');
  assert.equal(mode('model:hf-co-bartowski-recursivesi-flint-gguf-iq4-xs'), null, 'nothing in the library to stream or keep');
  const first = catalog('methods/index.json').methods[0].id; assert.equal(listing({ modes: { [`method:${first}`]: 'download' } }).entries.find((e) => e.id === `method:${first}`).mode, 'download');
});

test('a library with one floor for every Mac is listed too, and anything else is refused', () => {
  const { classes, ...rest } = library();
  const l = buildListing({ library: { ...rest, floor: { roles: { writer: WRITER, coder: CODER } } }, shipped });
  assert.equal(classes.length, 2); assert.deepEqual(of(l, 'pack').map((e) => [e.id, fact(e, 'Writing')]), [['pack:floor', 'Qwen3 8B abliterated']]);
  for (const bad of [null, {}, { schema: 'something/1', models: [] }, { schema: LIBRARY_SCHEMA }]) assert.throws(() => buildListing({ library: bad, shipped }), /not the Brain Library/);
  assert.ok(buildListing({ library: library() }).entries.length >= 9, 'works without the shipped layers');
});

/** The published library as a stand-in, counting how often it is read. */
function published() {
  const site = { reads: 0, library: library(), down: false };
  site.fetchImpl = async (url) => { if (url.endsWith('/library.json')) site.reads++; if (site.down) throw new Error('offline'); return { ok: true, json: async () => (url.endsWith('/library.json') ? site.library : url.includes('pipeline') ? candidates : references) }; };
  return site;
}
const folder = (t) => { const state = mkdtempSync(join(tmpdir(), 'km-listing-')); t.after(() => rmSync(state, { recursive: true, force: true })); return state; };

test('the live view: read at most every quarter of an hour, the last good copy answers offline', async (t) => {
  const state = folder(t), site = published(); let clock = 1_800_000_000_000;
  const open = () => createLibraryView({ state, fetchImpl: site.fetchImpl, shipped: {}, now: () => clock });
  site.down = true;
  const view = open();
  assert.equal(await view(), null, 'never read, and offline: nothing rather than a guess'); assert.equal(await view(), null); assert.equal(site.reads, 1, 'and it doesn\'t knock again at once');
  site.down = false; clock += 16 * 60_000;
  const first = await view(); assert.equal(first.schema, LISTING_SCHEMA); assert.equal(first.readAt, new Date(clock).toISOString()); assert.ok(first.entries.some((e) => /Jev/.test(e.name)));
  await view(); assert.equal(site.reads, 2, 'fresh: not read again');
  createItemModeStore({ file: itemModesPath(state) }).set('model:huihui-ai-qwen3-abliterated-8b', 'download');
  assert.equal((await view()).entries.find((e) => e.id === 'model:huihui-ai-qwen3-abliterated-8b').mode, 'download', 'a choice shows at once');
  site.library = { ...library(), models: [...library().models, model('hf.co/some/New-Brain-9B-GGUF:Q4_K_M')] }; clock += 16 * 60_000;
  await view(); await new Promise((r) => setTimeout(r, 50));
  assert.ok((await view()).entries.some((e) => e.name === 'New Brain 9B'), 'a new model in the library arrives by itself');
  site.down = true; clock += 60 * 60_000;
  const later = await open()(); assert.ok(later.entries.some((e) => e.name === 'New Brain 9B'), 'a restarted Kingmaker answers offline from the kept copy');
  writeFileSync(join(state, LIBRARY_COPY), '{"library":{"schema":"kingm'); assert.equal(await open()(), null, 'a copy that was cut off doesn\'t count');
});

test('GET /admin/brain-library answers the launcher on this Mac', { timeout: 60_000 }, async (t) => {
  const state = folder(t), site = published(); let clock = 1_800_000_000_000;
  const companion = createCompanion({ state, port: 0, setupPort: 0, host: 'localhost', icon: null, onTurn: () => {}, library: createLibraryView({ state, fetchImpl: site.fetchImpl, shipped, now: () => clock }) });
  t.after(() => companion.stop());
  const port = Number(new URL((await companion.start()).app).port), ca = readFileSync(join(state, 'phone-tls', 'ca.pem'));
  const get = (method = 'GET') => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: '/admin/brain-library', method, ca, agent: false }, (res) => { let d = ''; res.setEncoding('utf8'); res.on('data', (x) => { d += x; }); res.on('end', () => resolve({ status: res.statusCode, body: d })); });
    req.on('error', reject); req.end();
  });
  site.down = true;
  const none = await get(); assert.equal(none.status, 503); assert.deepEqual(JSON.parse(none.body), { error: 'library_unread' });
  site.down = false; clock += 16 * 60_000;
  const whole = await get(); assert.equal(whole.status, 200); assert.deepEqual(JSON.parse(whole.body).entries, listing().entries);
  assert.equal((await get('POST')).status, 404, 'looking only');
});
