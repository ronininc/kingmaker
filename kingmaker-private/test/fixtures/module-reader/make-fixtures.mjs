// Regenerates library.json (the fixture Brain Library catalog) from the packs in ./packs and the method
// files in ./methods, pinning each file's real SHA-256 — the same act the owner performs when publishing
// a version for real. The classes/models/applications below mirror the real catalog's shape
// (lib/brain-library.mjs buildLibrary output) at fixture scale, so the Data Sets surface
// (lib/brain-library-datasets.mjs) and the plan builder are tested against the catalog's real shape.
// Run after editing any pack or method: node test/fixtures/module-reader/make-fixtures.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { estimateTokens, sha256Hex } from '../../../lib/module-reader.mjs';

const here = dirname(fileURLToPath(import.meta.url));

const MODULES = [
  { id: 'doctrine-core', purpose: 'The standing doctrine brief, loaded into every session first.', path: 'packs/doctrine-core.md', version: '1.0.0', kind: 'doctrine', order: 0, roles: ['router', 'writer', 'coder', 'vision', 'reasoning'], updatedAt: '2026-10-20T00:00:00Z', audience: 'owner', quality: { bench: 0.96, authority: 'owner-doctrine' } },
  { id: 'crm-operations', purpose: 'Measured CRM operations playbooks (payments, outreach).', path: 'packs/crm-operations.md', version: '1.2.0', order: 10, updatedAt: '2026-11-01T00:00:00Z', audience: 'owner', quality: { bench: 0.88, authority: 'bench-verified' } },
  { id: 'crm-field-notes', purpose: 'Owner field notes from live CRM work — high authority, thin bench.', path: 'packs/crm-field-notes.md', version: '0.9.0', order: 20, updatedAt: '2026-11-01T00:00:00Z', audience: 'owner', quality: { bench: 0.5, authority: 'owner-note' } },
  { id: 'vision-playbook', purpose: 'Vision lane rendering rules; the one fixture cleared for member installs.', path: 'packs/vision-playbook.md', version: '1.0.0', order: 30, updatedAt: '2026-10-28T00:00:00Z', audience: 'member', quality: { bench: 0.7, authority: 'bench-verified' } },
];

const METHODS = [
  { id: 'cad-bracket', purpose: 'Make a mounting bracket in OpenCAD, end to end.', appliesTo: 'OpenCAD', path: 'methods/cad-bracket.md', version: '1.1.0', order: 0, roles: ['coder'], updatedAt: '2026-11-02T00:00:00Z', audience: 'owner', quality: { bench: 0.9, authority: 'bench-verified' } },
  { id: 'node-enlist', purpose: 'Verify and register a new fleet node.', appliesTo: 'node', path: 'methods/node-enlist.md', version: '0.4.0', order: 10, roles: ['reasoning', 'coder'], updatedAt: '2026-10-30T00:00:00Z', audience: 'member', quality: { bench: 0.6, authority: 'owner-note' } },
];

const pin = async (m) => {
  const bytes = await readFile(join(here, m.path));
  return { ...m, sha256: sha256Hex(bytes), tokenCost: estimateTokens(bytes.toString('utf8')) };
};

const CATALOG = {
  devices: [
    { id: 'm1-8gb', chip: 'M1', ramGb: 8, class: 8, pack: '8' },
    { id: 'm3-ultra-64gb', chip: 'M3 Ultra', ramGb: 64, class: 64, pack: '64' },
  ],
  classes: [
    { class: 8, pack: '8 GB', label: '8 GB standard (fixture)', roles: { router: 'granite4.1:3b', writer: 'granite4.1:3b', coder: 'huihui_ai/qwen2.5-coder-abliterate:1.5b', vision: 'huihui_ai/qwen3.5-abliterated:2b', reasoning: 'granite4.1:3b' }, maxResidentGb: 3.3, context: 4096, concurrent: 1, voice: 'off', pictures: false, downloadGb: 4.1, basis: 'fixture', status: 'measured', measuredOn: ['fixture-8gb.json'] },
    { class: 64, pack: '64 GB', label: '64 GB and up (fixture)', roles: { router: 'huihui_ai/qwen3-abliterated:1.7b', writer: 'qwen3.6-27b-heretic', coder: 'qwen3-coder-30b-heretic', vision: 'gemma4:e4b', reasoning: 'qwen3.6-27b-heretic' }, maxResidentGb: 40, context: 65536, concurrent: 4, voice: 'on', pictures: true, downloadGb: 61.5, basis: 'fixture', status: 'measured', measuredOn: ['fixture-64gb.json'] },
  ],
  models: [
    { tag: 'granite4.1:3b', slug: 'granite4-1-3b', from: 'ollama library granite4.1:3b', base: 'ibm-granite/granite-4.1-3b', license: 'apache-2.0', kind: 'stock', redistributable: true, status: 'pick',
      picks: [{ class: 8, role: 'router' }, { class: 8, role: 'writer' }, { class: 8, role: 'reasoning' }],
      bench: [{ file: 'fixture-8gb.json', context: 4096, tokS: 38, holdsGb: 3.1, tools: 91, route: 88, write: 84, fits: true }],
      weights: { release: 'model-granite4-1-3b', gguf: 'granite4.1-3b-Q4_K_M.gguf', sha256: 'a'.repeat(64), size: 2_100_000_000, parts: [] } },
    { tag: 'huihui_ai/qwen2.5-coder-abliterate:1.5b', slug: 'qwen2-5-coder-abliterate-1-5b', from: 'ollama huihui_ai/qwen2.5-coder-abliterate', base: 'Qwen/Qwen2.5-Coder-1.5B-Instruct', license: 'apache-2.0', kind: 'abliterated', redistributable: true, status: 'pick',
      picks: [{ class: 8, role: 'coder' }],
      bench: [{ file: 'fixture-8gb.json', context: 4096, tokS: 52, holdsGb: 1.6, tools: 94, route: 90, write: 81, fits: true }],
      weights: { release: 'model-qwen2-5-coder-abliterate-1-5b', gguf: 'qwen2.5-coder-1.5b-Q4_K_M.gguf', sha256: 'b'.repeat(64), size: 1_100_000_000, parts: [] } },
    { tag: 'qwen3.6-27b-heretic', slug: 'qwen3-6-27b-heretic', from: 'fixture upstream', base: 'Qwen/Qwen3.6-27B', license: null, kind: 'heretic', redistributable: false, status: 'pick',
      picks: [{ class: 64, role: 'writer' }, { class: 64, role: 'reasoning' }],
      bench: [{ file: 'fixture-64gb.json', context: 65536, tokS: 14, holdsGb: 17.5, tools: 93, route: 90, write: 95, fits: true }],
      weights: null },
    { tag: 'qwen3-coder-30b-heretic', slug: 'qwen3-coder-30b-heretic', from: 'fixture upstream', base: 'Qwen/Qwen3-Coder-30B-A3B', license: 'apache-2.0', kind: 'heretic', redistributable: true, status: 'pick',
      picks: [{ class: 64, role: 'coder' }],
      bench: [{ file: 'fixture-64gb.json', context: 65536, tokS: 86, holdsGb: 11.2, tools: 92, route: 89, write: 87, fits: true }],
      weights: { release: 'model-qwen3-coder-30b-heretic', gguf: 'qwen3-coder-30b-IQ3_M.gguf', sha256: 'c'.repeat(64), size: 12_400_000_000, parts: [] } },
    { tag: 'huihui_ai/qwen3-abliterated:1.7b', slug: 'qwen3-abliterated-1-7b', from: 'ollama huihui_ai/qwen3-abliterated', base: 'Qwen/Qwen3-0.6B-abliterated', license: 'apache-2.0', kind: 'abliterated', redistributable: true, status: 'pick',
      picks: [{ class: 64, role: 'router' }],
      bench: [{ file: 'fixture-64gb.json', context: 65536, tokS: 120, holdsGb: 1.8, tools: 89, route: 96, write: 78, fits: true }],
      weights: { release: 'model-qwen3-abliterated-1-7b', gguf: 'qwen3-1.7b-Q4_K_M.gguf', sha256: 'd'.repeat(64), size: 1_300_000_000, parts: [] } },
    { tag: 'gemma4:e4b', slug: 'gemma4-e4b', from: 'ollama library gemma4', base: 'Gemma 4', license: 'gemma', kind: 'stock', redistributable: true, status: 'pick',
      picks: [{ class: 64, role: 'vision' }],
      bench: [{ file: 'fixture-64gb.json', context: 65536, tokS: 44, holdsGb: 5.2, tools: 94, route: 91, write: 90, fits: true }],
      weights: { release: 'model-gemma4-e4b', gguf: 'gemma4-e4b-Q4_K_M.gguf', sha256: 'e'.repeat(64), size: 3_900_000_000, parts: [] } },
    { tag: 'huihui_ai/qwen3.5-abliterated:2b', slug: 'qwen3-5-abliterated-2b', from: 'ollama huihui_ai/qwen3.5-abliterated', base: 'Qwen/Qwen3.5-2B', license: 'apache-2.0', kind: 'abliterated', redistributable: true, status: 'pick',
      picks: [{ class: 8, role: 'vision' }],
      bench: [{ file: 'fixture-8gb.json', context: 4096, tokS: 29, holdsGb: 2.2, tools: 87, route: 85, write: 80, fits: true }],
      weights: { release: 'model-qwen3-5-abliterated-2b', gguf: 'qwen3.5-2b-Q4_K_M.gguf', sha256: 'f'.repeat(64), size: 1_500_000_000, parts: [] } },
  ],
  bigOptions: [],
  applications: [
    { name: 'MoneyPrinterTurbo', version: '1.2.0', commit: '0123456789abcdef0123456789abcdef01234567', release: 'app-moneyprinterturbo-1.2.0', sha256: '9'.repeat(64), sizeBytes: 48_200_000 },
  ],
  bench: ['fixture-8gb.json', 'fixture-64gb.json'],
};

const library = {
  schema: 'kingmaker.brain-library/1', repo: 'ronininc/kingmaker-brain-library', updatedAt: '2026-11-04T00:00:00Z',
  ...CATALOG,
  modules: await Promise.all(MODULES.map(pin)),
  methods: await Promise.all(METHODS.map(pin)),
};
await writeFile(join(here, 'library.json'), `${JSON.stringify(library, null, 2)}\n`);
console.log(`wrote library.json: ${library.modules.length} modules, ${library.methods.length} methods, ${library.models.length} models pinned`);
