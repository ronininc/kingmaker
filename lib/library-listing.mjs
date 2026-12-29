// lib/library-listing.mjs — the whole Kingmaker Brain Library as one list: what people see in the Ronin Launcher.
//
// One list-maker for both sides, so they can't drift apart again:
//   • Kingmaker answers the Launcher on this machine with it (GET /admin/brain-library, lib/phone-companion.mjs): the
//     published library as it stands today, this build's own catalog, and what the owner chose to keep on this Mac;
//   • the Launcher's generator imports it to build the copy that ships inside the Launcher, for when Kingmaker isn't
//     running.
//
// Everything in the library gets an entry, also what can only be read about; kind, collection and badge say which is
// which. An entry holds names and facts, never an address: the list is for looking, pulling is Kingmaker's own lane.
// buildListing() is pure. readShipped() reads the catalog this build carries, createLibraryView() the published library.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIBRARY_RAW, LIBRARY_SCHEMA, loadMethodsIndex, loadToolsIndex, loadTrainingIndex } from './brain-library.mjs';
import { KNOWLEDGE_ID, MODE_DOWNLOAD, MODE_STREAM, createItemModeStore, itemModesPath } from './datasets.mjs';
import { MODEL_GB } from './mac-profiles.mjs';

export const LISTING_SCHEMA = 'ronin.brain-library/2';
/** Every kind of entry, in the order they are shown. */
export const LISTING_KINDS = Object.freeze({
  pack: 'Picks for each Mac', model: 'Models', big: 'For bigger Macs', application: 'Applications', tool: 'Tools',
  training: 'Training modules', method: 'Method files', skill: 'Skills', knowledge: 'Knowledge', reference: 'Reviewed sources',
});
/** What a role is called on screen. The big model answers; the scanner role (Open Jev) works on its answer after it. */
export const ROLE_WORDS = Object.freeze({ writer: 'Writing', coder: 'Code', reasoning: 'Reasoning', vision: 'Pictures', router: 'Routing', scanner: 'Decisions and scanning' });

// ── Names ──
const QUANT = /(?:^|[-._:])(?:i1-)?((?:UD-)?(?:IQ|Q|MXFP|BF|F)\d+(?:_[A-Z0-9]+)*)(?=$|[-._])/i;
const NOISE = new Set(['gguf', 'i1', 'it', 'ud', 'instruct', 'huihui', 'merged', 'latest', 'deepcogito']);
const STYLE = { abliterate: 'abliterated', abliterated: 'abliterated', uncensored: 'uncensored', heretic: 'Heretic', ultra: 'ultra' };
const SPELLED = { qwen: 'Qwen', gemma: 'Gemma', granite: 'Granite', llama: 'Llama', deepseek: 'DeepSeek', dolphin: 'Dolphin', ministral: 'Ministral', gpt: 'gpt', oss: 'oss', twil: 'TwIL', rvn: 'RVN', mtp: 'MTP', moe: 'MoE', bge: 'BGE', recursivesi: 'RecursiveSI', glm: 'GLM', mimo: 'MiMo', preview: 'preview', blenderproc: 'BlenderProc', moviepy: 'MoviePy', opentimelineio: 'OpenTimelineIO', cgbookcase: 'cgbookcase' };
/** Tags that don't say which model they hold (the RVN build is catalogued in lib/mac-profiles.mjs, BENCH_SETS). */
const NAMED = { 'local/rvn-iq4_xs-mtp': 'Qwen3.8 27B RVN Heretic' };
const word = (w) => {
  const low = w.toLowerCase();
  if (SPELLED[low]) return SPELLED[low];
  if (/^[ae]?\d+(\.\d+)?b$/.test(low) || /^r\d$/.test(low)) return low.toUpperCase();
  const family = /^([a-z]+?)(\d+(?:\.\d+)?)$/.exec(low); // qwen3.5, gemma4, llama3.2: "Qwen3.5", "Gemma 4", "Llama 3.2"
  if (family && SPELLED[family[1]]) return `${SPELLED[family[1]]}${family[1] === 'qwen' ? '' : ' '}${family[2]}`;
  return /[A-Z]/.test(w) || /^v?\d/.test(w) ? w : w[0].toUpperCase() + w.slice(1);
};
/** Pure: a model tag as people read it: "huihui_ai/qwen3-abliterated:8b" → { name: "Qwen3 8B abliterated", build: null }. */
export function modelName(tag) {
  const own = String(tag).startsWith('local/'), bare = String(tag).replace(/^hf\.co\//, '').split('/').pop();
  const build = QUANT.exec(bare)?.[1]?.toUpperCase() ?? null;
  const words = (build ? bare.replace(QUANT, '') : bare).split(/[-_:/]|\.(?=i1|gguf)/i).filter((w) => w && !NOISE.has(w.toLowerCase()));
  const plain = words.filter((w) => !STYLE[w.toLowerCase()]).map(word), style = words.map((w) => STYLE[w.toLowerCase()]).filter(Boolean);
  return { name: NAMED[tag] ?? [...plain, ...style].join(' ').replace('gpt oss', 'gpt-oss').replace('BGE M3', 'BGE-M3'), build, own };
}
/** An id without a proper name, as words: "agent-reach" → "Agent Reach". */
const words = (id) => String(id).split(/[-_]/).filter(Boolean).map(word).join(' ');

const capital = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const LICENCES = { 'apache-2.0': 'Apache 2.0', mit: 'MIT', gemma: 'Gemma', 'gpl-3.0': 'GPL 3.0', 'webai-non-commercial-1.0': 'webAI Non-Commercial 1.0', 'kimi-k3': 'Kimi K3 licence', 'mistral-5-ecosystem-open-weight-license': 'Mistral 5 open-weight licence', 'mixed-open-source': 'Several open-source licences', 'first-party-ronin': 'Ronin\'s own' };
const licence = (l) => (!l || /unknown/i.test(l) ? 'Not recorded' : LICENCES[String(l).toLowerCase()] ?? l);
const KIND_BADGE = { abliterated: 'Abliterated', 'merged-model': 'Abliterated', uncensored: 'Uncensored', heretic: 'Heretic', stock: 'Stock' };
const CAN = { completion: 'text', insert: 'fill in code', vision: 'pictures', audio: 'sound', tools: 'tools', thinking: 'thinking', scoring: 'scores and choices', embedding: 'search' };
const sentence = (s) => (s ? `${capital(String(s).trim()).replace(/[.;,]$/, '')}.` : null);
const gb = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);
const list = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);
/** The first sentences of a longer text, up to `most` characters; never half a sentence unless the first is longer. */
const opening = (text, most = 220) => {
  const all = String(text ?? '').replace(/\s+/g, ' ').trim().split(/(?<=[.;])\s+(?=[A-Z0-9(])/);
  let out = all[0] ?? '';
  for (const s of all.slice(1)) { if (out.length + s.length >= most) break; out += ` ${s}`; }
  return out.length > most ? `${out.slice(0, most - 1).replace(/\s+\S*$/, '')}…` : out;
};
const facts = (pairs) => pairs.filter(([, value]) => value != null && value !== '').map(([label, value]) => ({ label, value: String(value) }));
const quality = (q) => (q && q.score > 0 ? { tier: q.tier ?? null, score: q.score ?? null } : null);
const entry = (e) => ({ id: e.id, kind: e.kind, name: e.name, collection: e.collection ?? null, detail: e.detail || null, badge: e.badge ?? null, quality: e.quality ?? null, facts: facts(e.facts ?? []), mode: e.mode ?? null });

/** Pure: "Writing and reasoning on 16 GB Macs; code on every Mac" from a model's picks. */
function pickedFor(picks, sizes) {
  const roles = new Map(), by = new Map();
  for (const p of picks ?? []) { if (!roles.has(p.role)) roles.set(p.role, new Set()); if (p.class) roles.get(p.role).add(p.class); }
  for (const [role, on] of roles) { const n = [...on].sort((x, y) => x - y), where = !n.length || n.length === sizes ? 'every Mac' : `${list(n.map(String))} GB Macs`; by.set(where, [...(by.get(where) ?? []), (ROLE_WORDS[role] ?? role).toLowerCase()]); }
  return [...by].map(([where, jobs]) => `${list(jobs)} on ${where}`).join('; ');
}
/** The run people care about: a real one on a real Mac before a simulated or virtual one, then the fastest. */
const bestRun = (runs) => runs.filter((b) => b && !b.error && b.tokS).sort((a, b) => ((a.simulatedAsGb ? 1 : 0) - (b.simulatedAsGb ? 1 : 0)) || (b.tokS - a.tokS))[0] ?? null;
/** Speed, memory and scores of a run; for a model the bench can't score, how it was checked; else "not yet". */
const measured = (b, checked = null) => {
  if (!b) return checked?.result ? [['Checked', `${checked.result}${checked.on ? ` (${checked.on})` : ''}`]] : [['Measured', 'Not yet']];
  const holds = Math.max(b.holdsGb ?? 0, Number(/holds ([\d.]+) GB/.exec(b.why ?? '')?.[1] ?? 0)); // the whole footprint, also where a part of it was swapped out
  const scores = [['tools', b.tools], ['routing', b.route], ['writing', b.write]].filter(([, v]) => v != null).map(([k, v]) => `${k} ${v}`);
  const chip = String(b.host ?? 'Apple Mac'), mac = `${b.ramGb ? `${b.ramGb} GB ` : ''}${/virtual/i.test(chip) ? 'virtual Mac' : 'Mac'} (${chip.replace(/^Apple |\s*\(Virtual\)/gi, '')})`;
  return [['Speed', `${b.tokS} tokens a second on a ${mac}`], ['In memory', holds ? `${holds} GB${b.context ? ` at ${Math.round(b.context / 1024)}k context` : ''}` : null], ['Scores of 100', scores.length ? capital(scores.join(', ')) : null]];
};
const maker = (from) => (from ? String(from).replace(/^(https?:\/\/)?(www\.)?(hf\.co|huggingface\.co)\//, '').replace(/^ollama (library )?/, 'Ollama, ').replace(/\s*@\s*[0-9a-f]{40}/g, '').replace(/\s*\([^)]*\)/g, '').trim() : null);

const AFTER_THE_BIG_ONE = 'Works after the big model has answered: it sorts, chooses and checks. Not a chat model.';
function modelEntry(m, { sizes, packs, runs, twin, role, bay }) {
  const { name, build, own } = modelName(m.tag), jobs = pickedFor(m.picks, packs), bytes = m.weights?.size ?? (sizes[m.tag] ? sizes[m.tag] * 1e9 : null), can = (m.capabilities ?? []).map((c) => CAN[c] ?? c);
  const about = m.summary ?? (m.capabilities?.length === 1 && m.capabilities[0] === 'scoring' ? AFTER_THE_BIG_ONE : null);
  return entry({
    id: `model:${m.slug}`, kind: 'model', name: own ? `${name} (local file)` : name, collection: m.status === 'pick' ? 'Picks' : m.status === 'retired' ? 'Retired picks' : 'Options',
    badge: own && /heretic/i.test(name) ? KIND_BADGE.heretic : KIND_BADGE[m.kind] ?? capital(m.kind), mode: m.weights ? MODE_STREAM : null, detail: about ?? (jobs ? `Picked for ${jobs}.` : null),
    facts: [
      ['Picked for', about && jobs ? capital(jobs) : null], ['Kingmaker\'s pick', role ? capital(role) : null], ['Can do', can.length ? capital(list(can)) : null],
      ['Download', bytes ? gb(bytes) : null], ...measured(bestRun([...(m.bench ?? []), ...runs]), m.checked), ['Build', build],
      ['Weights', m.weights ? `In the library, in ${m.weights.parts?.length ?? 1} checked part${m.weights.parts?.length === 1 ? '' : 's'}${m.weights.loader ? '; Kingmaker puts it in today\'s layout after the download' : ''}` : own ? 'A file loaded by hand on the Mac that measured it' : 'From its maker'], ['Same build as', twin],
      ['Made by', own ? bay?.name : maker(m.from)], ['Based on', m.base], ['Licence', licence(m.license ?? bay?.license)],
    ],
  });
}

/** Kingmaker's own picks and essentials that the library doesn't list yet, named from the shipped Hugging Bay catalog. */
function bayEntry(p, b, collection) {
  const { name, build } = modelName(b?.name ?? p.id.replace(/^hf-model-/, '')), kind = /heretic/i.test(p.id) ? 'heretic' : /abliterat/i.test(p.id) ? 'abliterated' : /uncensored/i.test(p.id) ? 'uncensored' : 'stock';
  const file = QUANT.exec(String(b?.file ?? '').replace(/\.gguf$/i, ''))?.[1]?.toUpperCase();
  return entry({
    id: `bay:${p.id}`, kind: 'model', name, collection, badge: KIND_BADGE[kind], detail: p.note ? sentence(p.note) : null,
    facts: [['Role', capital(p.role)], ['Download', b?.sizeBytes ? gb(b.sizeBytes) : null], ['Needs', b?.ramGb ? `About ${b.ramGb} GB of memory` : null], ...measured(null), ['Build', file ?? build], ['Weights', 'From its maker'], ['Made by', b?.name], ['Licence', licence(b?.license)]],
  });
}

function packEntry(c, named) {
  const roles = Object.keys(ROLE_WORDS).filter((r) => c.roles?.[r]);
  return entry({
    id: `pack:${c.class}gb`, kind: 'pack', name: `${c.class} GB Mac`, collection: String(c.pack ?? '').split('·').pop().trim() || null, badge: c.status === 'measured' ? 'Measured' : 'Estimate',
    detail: c.label && c.label !== `${c.class} GB` ? `For ${c.label}.` : null,
    facts: [...roles.map((r) => [ROLE_WORDS[r], named(c.roles[r])]), ['Download', c.downloadGb ? `${c.downloadGb} GB together` : null], ['At once', c.concurrent ? `${c.concurrent} model${c.concurrent === 1 ? '' : 's'}, up to ${c.maxResidentGb} GB in memory` : null], ['Context', c.context ? `${Math.round(c.context / 1024)}k` : null]],
  });
}
/** The library without per-size picks: the one floor every Mac starts with. */
const floorEntry = (floor, named) => entry({ id: 'pack:floor', kind: 'pack', name: 'Every Mac', collection: 'Starter floor', badge: 'Measured', detail: 'The smallest model that does each job well enough.', facts: Object.keys(ROLE_WORDS).filter((r) => floor.roles?.[r]).map((r) => [ROLE_WORDS[r], named(floor.roles[r])]) });

const bigEntry = (o) => entry({
  id: `big:${o.slug}`, kind: 'big', name: o.tag.replace(/-/g, ' '), collection: 'Not measured here', badge: KIND_BADGE[o.kind] ?? null, detail: o.summary ?? null,
  facts: [['Size', o.params], ['Context', o.context], ['For', o.forRamGb?.length && !/not any mac/i.test(o.runtime ?? '') ? `${list(o.forRamGb.map(String))} GB Macs` : 'No Mac: a server with several graphics cards'], ['Files', (o.files ?? []).map((f) => `${f.quant.replace(/\s*\([^)]{25,}\)/g, '')} ${f.gb} GB`).join(', ')], ['Runs with', o.runtime], ['Made by', o.from], ['Licence', licence(o.license)]],
});
const candidateEntry = (c) => entry({
  id: `candidate:${String(c.id).replace(/^hf:/, '')}`, kind: 'big', name: c.name, collection: 'Waiting for a check', badge: 'Candidate', detail: 'Asked for, not downloaded and not checked yet.',
  facts: [['Size', c.claimedParamsB ? `${c.claimedParamsB}B parameters` : null], ['Download', c.estimatedSizeBytes ? `About ${gb(c.estimatedSizeBytes)}` : null], ['Reads', c.inputModalities?.length ? capital(list(c.inputModalities)) : null], ['Made by', c.publisher], ['Licence', licence(c.license)]],
});
const applicationEntry = (a) => entry({ id: `application:${a.id}`, kind: 'application', name: a.name, collection: 'Runs on this computer', detail: a.summary, facts: [['Version', a.version], ['Download', a.size ? gb(a.size) : null], ['Licence', licence(a.license)]] });

const OS = { 'macos-arm64': 'Mac', 'macos-x64': 'Intel Mac', 'linux-x64': 'Linux', 'linux-arm64': 'Linux on ARM', 'windows-x64': 'Windows', 'windows-arm64': 'Windows on ARM' };
function toolEntry(t) {
  const all = Object.entries(t.platforms), ready = all.filter(([, p]) => p.payloadStatus === 'staged'), names = (rows) => list(rows.map(([k]) => OS[k] ?? k)), most = Math.max(0, ...ready.map(([, p]) => p.size ?? 0));
  const [name, about] = t.name.split(' — ');
  return entry({
    id: `tool:${t.id}`, kind: 'tool', name, collection: 'Engines', badge: ready.length ? 'Ready' : 'Not packaged yet', mode: ready.length ? MODE_STREAM : null,
    detail: `${about ? `${sentence(about)} ` : ''}${ready.length ? `Ready for ${names(ready)}.` : 'Planned; there is no package to pull yet.'}`,
    facts: [['Version', t.version], ['Gives', t.provides.length > 6 ? `${t.provides.slice(0, 5).join(', ')} and ${t.provides.length - 5} more` : t.provides.join(', ')], ['Download', most ? gb(most) : null], ['Still to come', ready.length && ready.length < all.length ? names(all.filter(([, p]) => p.payloadStatus !== 'staged')) : null], ['Licence', licence(t.license)]],
  });
}
const sourceEntry = (kind, packaged) => (s) => {
  const repo = String(s.canonical_repository ?? s.repository ?? s.requested_repository ?? s.id), [by, ...rest] = repo.split('/'), found = s.status !== 'BLOCKED', known = (v) => (v && v !== 'unknown' ? opening(v, 160) : null), name = rest.join('/') || words(by);
  return entry({
    id: `source:${s.id}`, kind: 'reference', name, collection: kind, badge: found ? 'Set aside' : 'Not found',
    detail: !found ? 'No source under that name could be found, so nothing was reviewed.' : packaged.has(name.toLowerCase()) ? 'Its source was read. The library\'s own package of it is under Applications.' : 'Its source was read and set aside. Nothing from it was installed or run.',
    facts: [['Made by', rest.length ? by : null], ['Code licence', known(s.code_license)], ['Needs', known(s.hardware)], ['Model licence', known(s.model_license)], ['Can be installed', 'No']],
  });
};
const techniqueEntry = (t) => entry({
  id: `technique:${t.id}`, kind: 'reference', name: t.name ?? words(t.id), collection: 'Techniques to learn from', badge: 'Reference only', detail: sentence((t.techniqueReferences ?? []).join('; ')),
  facts: [['Code licence', licence(t.codeLicense) === 'Not recorded' || /unverified/.test(t.codeLicense) ? 'Not verified' : licence(t.codeLicense)], ['Data licence', t.datasetLicense], ['Can be installed', 'No']],
});

/** Two tags for the same file: the build that is pulled and the one somebody loaded by hand. */
const sameBuild = (tag) => { const n = modelName(tag); return `${n.name}|${n.build ?? ''}`.toLowerCase(); };

/**
 * Pure: the whole library as one list.
 *   library      the published library.json
 *   references   its source-references/catalog.json, candidates its source-references/pipeline-candidates.json (optional)
 *   shipped      readShipped(): what Kingmaker's own catalog adds
 *   modes        the owner's recorded choices ({ itemId: 'stream' | 'download' })
 */
export function buildListing({ library, references = null, candidates = null, shipped = {}, modes = {} } = {}) {
  if (library?.schema !== LIBRARY_SCHEMA || !Array.isArray(library.models)) throw new Error('library-listing: that is not the Brain Library');
  const sizes = shipped.sizes ?? {}, models = library.models, named = (tag) => modelName(tag).name, local = (m) => m.tag.startsWith('local/');
  const bay = [...(shipped.picks ?? []).map((p) => ({ p, collection: 'Kingmaker\'s own picks' })), ...(shipped.essentials ?? []).map((p) => ({ p, collection: 'Essentials' }))].map((x) => ({ ...x, b: shipped.bay?.[x.p.id] ?? null }));
  // A Kingmaker pick that the library lists too is one entry, not two; the pulled build before a hand-loaded one.
  const pickOf = new Map();
  for (const x of bay) {
    const key = modelName(x.b?.name ?? x.p.id.replace(/^hf-model-/, '')).name.toLowerCase(), twins = models.filter((m) => named(m.tag).toLowerCase() === key).sort((m, o) => local(m) - local(o));
    for (const m of twins) pickOf.set(m.tag, { bay: x.b, role: m === twins[0] ? x.p.role : null });
    x.listed = twins.length > 0;
  }
  const twinsOf = (m) => models.filter((o) => local(o) !== local(m) && sameBuild(o.tag) === sameBuild(m.tag));
  const about = (m) => ({ sizes, packs: library.classes?.length ?? 0, runs: m.bench?.length || local(m) ? [] : twinsOf(m).flatMap((o) => o.bench ?? []), twin: local(m) && twinsOf(m)[0] ? named(twinsOf(m)[0].tag) : null, role: null, bay: null, ...pickOf.get(m.tag) });
  const packaged = new Set((library.applications ?? []).map((a) => a.name.toLowerCase()));
  const entries = [
    ...(library.classes ?? []).map((c) => packEntry(c, named)), ...(!library.classes?.length && library.floor ? [floorEntry(library.floor, named)] : []),
    ...models.map((m) => modelEntry(m, about(m))),
    ...bay.filter((x) => !x.listed).map((x) => bayEntry(x.p, x.b, x.collection)),
    ...(library.bigOptions ?? []).map(bigEntry), ...(shipped.candidates ?? []).map(candidateEntry),
    ...(library.applications ?? []).map(applicationEntry),
    ...(shipped.tools ?? library.tools ?? []).map(toolEntry),
    ...(shipped.training ?? []).map((t) => entry({ id: `training:${t.id}`, kind: 'training', name: t.title, collection: 'Read while it works', detail: t.description, quality: quality(t.quality), mode: MODE_STREAM, facts: [['Parts', t.parts?.length ? t.parts.join('; ') : null]] })),
    ...(shipped.methods ?? []).map((m) => entry({ id: `method:${m.id}`, kind: 'method', name: m.title, collection: capital(m.domain), quality: quality(m.quality), mode: MODE_STREAM, badge: m.quality?.tier === 'draft' ? 'Draft' : null })),
    ...(library.skills ?? []).map((s) => entry({ id: `skill:${s.id}`, kind: 'skill', name: s.name, collection: 'Library skills', detail: s.summary })),
    ...(shipped.creation ?? []).map((m) => entry({ id: `skill:${m.id}`, kind: 'skill', name: m.title, collection: 'Creation skills', badge: 'Switched off for now', detail: 'Built into Kingmaker; tested, and not on by default yet.' })),
    ...(shipped.assetMethods ?? []).map((m) => entry({ id: `skill:${m.id}`, kind: 'skill', name: m.title, collection: 'Asset methods', badge: 'Reference only', detail: `Written down for ${m.sourceName}; Kingmaker can't run it by itself yet.`, facts: [['Source', m.sourceName], ['Needs', m.requiredAdapter ? `An adapter for ${m.requiredAdapter.replace(/-/g, ' ')}` : null]] })),
    ...(shipped.training?.length ? [entry({ id: KNOWLEDGE_ID, kind: 'knowledge', name: 'Knowledge library', collection: 'Training data', detail: 'Every training part as one source. Kingmaker reads only the pieces a job needs.', mode: MODE_STREAM, facts: [['Parts', shipped.training.reduce((a, t) => a + (t.parts?.length ?? 0), 0)]] })] : []),
    ...(shipped.edgeCases ?? []).map((t) => entry({ id: `edge-cases:${t.topic}`, kind: 'knowledge', name: `${t.name} edge cases`, collection: 'What breaks in code', detail: 'What tends to break, the most common first.', facts: [['Cases', t.count]] })),
    ...(shipped.discovered ? [entry({ id: 'discovery:builds', kind: 'knowledge', name: 'Builds found so far', collection: 'Discovery', detail: 'Model builds Kingmaker knows of. A benchmark decides whether one gets into the library.', facts: [['Builds', shipped.discovered.toLocaleString('en-US')]] })] : []),
    ...(references?.entries ?? []).map(sourceEntry('Tools for pictures and 3D', packaged)), ...(candidates?.entries ?? []).map(sourceEntry('Tools for sound and video', packaged)), ...(shipped.techniques ?? []).map(techniqueEntry),
  ];
  // Two builds of one model: the build goes into the name, so no two rows read the same.
  const times = new Map(); for (const e of entries) times.set(`${e.kind}|${e.name}`, (times.get(`${e.kind}|${e.name}`) ?? 0) + 1);
  for (const e of entries) { const build = e.facts.find((f) => f.label === 'Build')?.value; if (times.get(`${e.kind}|${e.name}`) > 1 && build) e.name = `${e.name}, ${build}`; }
  // The owner's own choice per item; a tool's is recorded per platform ("tool:opencode@macos-arm64").
  for (const e of entries) if (e.mode) e.mode = modes[e.id] === MODE_DOWNLOAD || Object.entries(modes).some(([id, m]) => id.startsWith(`${e.id}@`) && m === MODE_DOWNLOAD) ? MODE_DOWNLOAD : MODE_STREAM;
  const seen = new Set();
  for (const e of entries) { if (seen.has(e.id)) throw new Error(`library-listing: ${e.id} is listed twice`); seen.add(e.id); }
  // The list names its own groups, in order: whoever shows it needs no change when the library gains a kind.
  const kinds = Object.entries(LISTING_KINDS).filter(([id]) => entries.some((e) => e.kind === id)).map(([id, label]) => ({ id, label }));
  return { schema: LISTING_SCHEMA, updatedAt: library.updatedAt ?? null, source: 'Kingmaker Brain Library', kinds, entries };
}

// ── What Kingmaker's own catalog adds ──
const json = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const folder = (dir) => { try { return readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => json(join(dir, f))).filter(Boolean); } catch { return []; } };
/** How many builds the discovery list holds, from its first bytes: 34 MB of JSON, shipped gzipped (about 3.5 MB). */
function discoveredBuilds(path) {
  for (const file of [`${path}.gz`, path]) {
    let b; try { b = readFileSync(file); } catch { continue; }
    if (b[0] === 0x1f && b[1] === 0x8b) { try { b = gunzipSync(b); } catch { continue; } }
    const count = Number(/"count":\s*(\d+)/.exec(b.subarray(0, 8192).toString('utf8'))?.[1]) || null;
    if (count !== null) return count;
  }
  return null;
}
const TOPICS = { javascript: 'JavaScript', typescript: 'TypeScript', sql: 'SQL', 'web-http': 'Web and HTTP' };

/** Every layer of the library that ships inside Kingmaker (its catalog/ folder). A layer that isn't there is left out. */
export function readShipped({ root = fileURLToPath(new URL('../', import.meta.url)) } = {}) {
  const dir = join(root, 'catalog'), url = (p) => new URL(`file://${join(dir, p)}`), or = (f) => { try { return f(); } catch { return []; } };
  const bay = Object.fromEntries((json(join(root, 'lib', 'huggingbay-catalog.json'))?.entries ?? []).map((e) => [e.id, e]));
  const assets = json(join(dir, 'native-asset-methods', 'index.json')), sources = Object.fromEntries((assets?.sources ?? []).map((s) => [s.id, s.name]));
  return {
    sizes: MODEL_GB, bay, picks: json(join(dir, 'kingmaker-picks.json'))?.picks ?? [], essentials: json(join(dir, 'essentials.json'))?.essentials ?? [],
    candidates: folder(join(dir, 'model-candidates')), tools: or(() => loadToolsIndex({ indexUrl: url('tools/index.json') })),
    training: or(() => loadTrainingIndex({ indexUrl: url('training/index.json') })).map((t) => { const m = json(join(dir, 'training', t.dir, 'module.json')); return { ...t, description: m?.description ?? null, parts: (m?.parts ?? []).map((p) => p.heading) }; }),
    methods: or(() => loadMethodsIndex({ indexUrl: url('methods/index.json') })), creation: json(join(dir, 'native-creation-skills', 'index.json'))?.methods ?? [],
    assetMethods: (assets?.methods ?? []).map((m) => ({ ...m, sourceName: sources[m.source] ?? m.source })),
    edgeCases: (json(join(dir, 'edge-cases', 'index.json'))?.files ?? []).map((f) => json(join(dir, 'edge-cases', f))).filter((t) => t?.entries?.length).map((t) => ({ topic: t.topic, name: TOPICS[t.topic] ?? capital(t.topic.replace(/-/g, ' ')), count: t.entries.length })),
    techniques: folder(join(dir, 'asset-source-references')), discovered: discoveredBuilds(join(dir, 'huggingbay.json')),
  };
}

// ── The published library, as it stands today ──
const FRESH_MS = 15 * 60_000;
export const LIBRARY_COPY = 'brain-library-copy.json';
/**
 * The list for the Launcher on this machine. The published library is read at most every quarter of an hour; the last
 * good copy is kept in the state folder and answers at once, also offline, while a newer one is fetched behind it.
 * Resolves to the listing, or null when this Kingmaker never could read the library.
 */
export function createLibraryView({ state, fetchImpl = fetch, shipped = null, now = Date.now, timeoutMs = 6000, base = LIBRARY_RAW } = {}) {
  const file = join(state, LIBRARY_COPY);
  const isLibrary = (l) => l?.schema === LIBRARY_SCHEMA && Array.isArray(l.models) && l.models.length > 0;
  let copy = json(file), own = shipped, reading = null, tried = 0;
  if (!isLibrary(copy?.library)) copy = null;
  const get = async (path) => { const r = await fetchImpl(`${base}/${path}`, { signal: AbortSignal.timeout(timeoutMs) }); if (!r.ok) throw new Error(`the library answered ${r.status}`); return r.json(); };
  const read = () => (reading ??= (async () => {
    tried = now();
    try {
      const [library, references, candidates] = await Promise.all([get('library.json'), get('source-references/catalog.json').catch(() => null), get('source-references/pipeline-candidates.json').catch(() => null)]);
      if (!isLibrary(library)) throw new Error('that is not the library');
      copy = { at: now(), library, references: references ?? copy?.references ?? null, candidates: candidates ?? copy?.candidates ?? null };
      try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.new`, JSON.stringify(copy), { mode: 0o600 }); renameSync(`${file}.new`, file); } catch { /* the copy in memory still answers */ }
    } catch { /* offline, or not the library: the last good copy stays */ } finally { reading = null; }
  })());
  return async () => {
    const due = now() - Math.max(tried, copy?.at ?? 0) > FRESH_MS;
    if (!copy) { if (due || reading) await read(); } else if (due) void read();
    if (!copy) return null;
    own ??= readShipped();
    const modes = existsSync(itemModesPath(state)) ? createItemModeStore({ file: itemModesPath(state) }).all() : {};
    return { ...buildListing({ ...copy, shipped: own, modes }), readAt: new Date(copy.at).toISOString() };
  };
}
