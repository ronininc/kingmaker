#!/usr/bin/env node
// The Kingmaker Brain Library repo (lib/brain-library.mjs), written and published from this checkout.
//   node scripts/brain-library.mjs build <library checkout>             bring library.json, bench/, README and NOTICE up to
//        date with this checkout's measurements; whatever else the library holds stays (mergeLibrary)
//   node scripts/brain-library.mjs page <library checkout> [--check]    write the README's tables and NOTICE from
//        library.json (lib/library-page.mjs); --check only says whether they are behind it
//   node scripts/brain-library.mjs weights <library checkout> [--models tag,…] [--dry-run]
//        each redistributable pick's GGUF (from this Mac's Ollama, the exact file that was measured) as a GitHub
//        Release model-<slug>: parts under 2 GB, each SHA-256'd, plus the Modelfile it ran with; weights.json records it.
// Publishing is the owner's decision (2026-10-15: "a github repo of its own that is public with the weights and
// suggested models for hardware"; catalog + split release weights, the current winners only).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { buildLibrary, LIBRARY_JSON_SCHEMA, LIBRARY_REPO, mergeLibrary, modelSlug, planParts } from '../lib/brain-library.mjs';
import { FIRST_NOTICE, FIRST_PAGE, updateNotice, updatePage } from '../lib/library-page.mjs';
import { CHIP_BANDWIDTH } from '../lib/mac-profiles.mjs';

const [cmd, dir, ...rest] = process.argv.slice(2);
if (!cmd || !dir) { console.error('usage: node scripts/brain-library.mjs build|page|weights <library checkout> [--check] [--models a,b] [--dry-run]'); process.exit(2); }
const here = new URL('..', import.meta.url).pathname;
const flag = (n) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : undefined; };
const readJson = (p, d) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return d; } };
const weightsFile = join(dir, 'weights.json');

function benchFiles() {
  const out = {};
  for (const sub of ['catalog/bench', 'catalog/bench/vm']) {
    const d = join(here, sub);
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d).filter((x) => /^m\d.*\.json$/.test(x))) out[`${sub === 'catalog/bench' ? '' : 'vm/'}${f}`] = readJson(join(d, f), null);
  }
  // Results other Macs sent in (bench/ in the library itself) count too.
  const lib = join(dir, 'bench');
  if (existsSync(lib)) for (const f of readdirSync(lib).filter((x) => /^m\d.*\.json$/.test(x))) out[f] ??= readJson(join(lib, f), null);
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v));
}

/** README.md and NOTICE.md as library.json has it: [file, what it says now, what it should say]. */
function pages(lib) {
  const now = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null), readme = now('README.md'), notice = now('NOTICE.md');
  return [['README.md', readme, updatePage(readme ?? FIRST_PAGE, lib)], ['NOTICE.md', notice, updateNotice(notice ?? FIRST_NOTICE, lib)]];
}

// Only the owner commits here; anyone may submit a bench result as a pull request, and every one is scanned first
// (owner 2026-10-15). The scan is lib/library-scan.mjs, run by the library's own workflow from its own main.
const SCAN_WORKFLOW = `name: scan
# Every pull request is scanned before the owner looks at it. pull_request_target runs the library's own main (the
# scan can't be changed by the pull request it scans); the submitted files are fetched as text and only read.
on:
  pull_request_target:
    types: [opened, synchronize, reopened]
permissions:
  contents: read
  pull-requests: read
concurrency:
  group: scan-\${{ github.event.pull_request.number }}
  cancel-in-progress: true
jobs:
  scan:
    name: scan
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2, the library's main, never the submission
        with:
          persist-credentials: false
          sparse-checkout: .github/scan
      - name: Scan the submission (read as data, never run)
        run: node .github/scan/run.mjs
        env:
          GH_TOKEN: \${{ github.token }}
          REPO: \${{ github.repository }}
          PR: \${{ github.event.pull_request.number }}
`;
const CONTRIBUTING = `# Submitting to the Kingmaker Brain Library

Only the owner commits to this library. Anyone can **submit a bench result** from their own Mac, as a pull request:

\`\`\`
kingmaker models bench                          # measures this Mac (about 1–5 minutes a model)
kingmaker models library submit <bench file> --yes
\`\`\`

\`submit\` scans the result on your Mac first, removes contact details the models made up during the tool test, and opens
the pull request. Then:

1. **The scan** runs on every pull request (\`.github/workflows/scan.yml\`). A submission may only add new files in
   \`bench/\`, each one a result \`kingmaker models bench\` writes: every field known, numbers in range, no links, keys,
   tokens, hidden characters or real contact details. Anything else fails it, with the reason on the pull request.
2. **The owner reviews** what passed and merges it by hand. Nothing is merged automatically.
3. **Picks** (the floor and its measured replacements) change only through the owner's monthly rotation commit. A
   submission adds evidence; it never changes a pick by itself.

Model weights, the catalog (\`library.json\`), the README and the scan itself are not open to submissions.
`;
function writeGuard(dir) {
  mkdirSync(join(dir, '.github', 'workflows'), { recursive: true }); mkdirSync(join(dir, '.github', 'scan'), { recursive: true });
  // A library that has its own scan and rules keeps them: the published ones know more than these (the source lane).
  const start = (f, put) => { if (!existsSync(join(dir, f))) put(join(dir, f)); };
  start('.github/scan/run.mjs', (to) => { copyFileSync(join(here, 'scripts', 'library-scan-ci.mjs'), to); copyFileSync(join(here, 'lib', 'library-scan.mjs'), join(dir, '.github', 'scan', 'library-scan.mjs')); });
  start('.github/workflows/scan.yml', (to) => writeFileSync(to, SCAN_WORKFLOW));
  start('.github/CODEOWNERS', (to) => writeFileSync(to, '* @ronininc\n'));
  start('CONTRIBUTING.md', (to) => writeFileSync(to, CONTRIBUTING));
}

if (cmd === 'build') {
  mkdirSync(join(dir, 'schema'), { recursive: true }); mkdirSync(join(dir, 'bench'), { recursive: true });
  const benches = benchFiles();
  for (const f of Object.keys(benches)) { const src = f.startsWith('vm/') ? join(here, 'catalog/bench', f) : join(here, 'catalog/bench', f); if (existsSync(src)) { mkdirSync(join(dir, 'bench', f.startsWith('vm/') ? 'vm' : ''), { recursive: true }); copyFileSync(src, join(dir, 'bench', f)); } }
  let source = null; try { source = `ronininc/Kingmaker sol-ghost ${String(execFileSync('git', ['-C', here, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' })).trim()}`; } catch { /* not a checkout */ }
  // What each model can do (vision, tools, thinking), from this Mac's Ollama where it is installed; kept from the last
  // build otherwise.
  const prev = readJson(join(dir, 'library.json'), { models: [] });
  const capabilities = Object.fromEntries(prev.models.filter((m) => m.capabilities).map((m) => [m.tag, m.capabilities]));
  const tags = new Set([...Object.values(benches).flatMap((b) => (b.results ?? []).map((r) => r.model))]);
  for (const t of tags) { try { const r = await fetch('http://127.0.0.1:11434/api/show', { method: 'POST', body: JSON.stringify({ model: t }), signal: AbortSignal.timeout(5000) }); const j = await r.json(); if (Array.isArray(j.capabilities)) capabilities[t] = j.capabilities; } catch { /* not installed here */ } }
  const lib = mergeLibrary(prev, buildLibrary({ benches, weights: readJson(weightsFile, {}), capabilities, source }));
  writeFileSync(join(dir, 'library.json'), `${JSON.stringify(lib, null, 1)}\n`);
  // The published schema describes more than this checkout's (picks per size, applications); it is written once.
  if (!existsSync(join(dir, 'schema', 'library.schema.json'))) writeFileSync(join(dir, 'schema', 'library.schema.json'), `${JSON.stringify(LIBRARY_JSON_SCHEMA, null, 2)}\n`);
  for (const [file, , text] of pages(lib)) writeFileSync(join(dir, file), text);
  writeGuard(dir);
  console.log(`✓ ${dir}: ${lib.devices.length} Mac configurations, ${lib.classes?.length ? `picks for ${lib.classes.length} Mac sizes` : `floor of ${Object.keys(lib.floor.roles).length} roles`}, ${lib.models.length} models (${lib.models.filter((m) => m.status === 'pick').length} picks), ${lib.bench.length} bench files.`);
  void CHIP_BANDWIDTH;
} else if (cmd === 'page') {
  const lib = readJson(join(dir, 'library.json'), null);
  if (!lib) { console.error(`no library.json in ${dir}`); process.exit(1); }
  const behind = pages(lib).filter(([, now, text]) => now !== text);
  if (rest.includes('--check')) { for (const [file] of behind) console.error(`✗ ${file} is behind library.json: node scripts/brain-library.mjs page ${dir}`); process.exit(behind.length ? 1 : 0); }
  for (const [file, , text] of behind) writeFileSync(join(dir, file), text);
  console.log(behind.length ? `✓ ${behind.map(([f]) => f).join(' and ')} written from library.json (${lib.models.length} models).` : '✓ The page already says what library.json has.');
} else if (cmd === 'weights') {
  const lib = readJson(join(dir, 'library.json'), null);
  if (!lib) { console.error('build the library first'); process.exit(1); }
  const only = flag('--models')?.split(',');
  const published = readJson(weightsFile, {});
  const todo = lib.models.filter((m) => m.status === 'pick' && m.redistributable && !published[m.tag] && (!only || only.includes(m.tag)));
  for (const m of todo) {
    const mf = String(execFileSync('ollama', ['show', '--modelfile', m.tag], { encoding: 'utf8' }));
    const blob = /^FROM (\S+sha256-[0-9a-f]{64})/m.exec(mf)?.[1];
    if (!blob) { console.log(`! ${m.tag}: no GGUF blob in its Modelfile; skipped`); continue; }
    const sha = /sha256-([0-9a-f]{64})/.exec(blob)[1], size = statSync(blob).size, release = `model-${m.slug}`, gguf = `${m.slug}.gguf`;
    const modelfile = mf.split('\n').filter((l) => !l.startsWith('#')).join('\n').replace(/^FROM .*$/m, `FROM ./${gguf}`);
    const parts = planParts(size).map((p) => ({ ...p, name: `${gguf}.part-${String(p.index).padStart(3, '0')}` }));
    console.log(`${m.tag}: ${(size / 1e9).toFixed(2)} GB, sha256 ${sha.slice(0, 12)}…, ${parts.length} part(s) → release ${release}`);
    if (rest.includes('--dry-run')) continue;
    const stage = join(dir, '.parts', m.slug); mkdirSync(stage, { recursive: true });
    const fd = openSync(blob, 'r');
    try {
      // 64 MB at a time: a part is never held whole in memory (the Mac is benchmarking beside this).
      const buf = Buffer.allocUnsafe(64 << 20);
      for (const p of parts) {
        const h = createHash('sha256'), out = openSync(join(stage, p.name), 'w');
        for (let done = 0; done < p.size;) {
          const n = readSync(fd, buf, 0, Math.min(buf.length, p.size - done), p.start + done);
          writeSync(out, buf, 0, n); h.update(buf.subarray(0, n)); done += n;
        }
        closeSync(out); p.sha256 = h.digest('hex');
      }
    } finally { closeSync(fd); }
    const info = { tag: m.tag, release, gguf, sha256: sha, size, license: m.license, from: m.from, base: m.base, modelfile: 'Modelfile', parts: parts.map(({ name, size: s, sha256 }) => ({ name, size: s, sha256 })) };
    writeFileSync(join(stage, 'Modelfile'), modelfile); writeFileSync(join(stage, 'model.json'), `${JSON.stringify(info, null, 1)}\n`);
    const notes = `${m.tag}\n\nLicence: ${m.license} (from ${m.from}${m.base ? `, based on ${m.base}` : ''}).\nGGUF sha256 ${sha} (${size} bytes), in ${parts.length} part(s): join them in order (cat ${gguf}.part-* > ${gguf}), check the sha256, then ollama create with the Modelfile. Or: kingmaker models library pull ${m.tag}`;
    execFileSync('gh', ['release', 'create', release, '--repo', LIBRARY_REPO, '--title', m.tag, '--notes', notes, ...parts.map((p) => join(stage, p.name)), join(stage, 'Modelfile'), join(stage, 'model.json')], { stdio: 'inherit' });
    published[m.tag] = info; writeFileSync(weightsFile, `${JSON.stringify(published, null, 1)}\n`);
    rmSync(stage, { recursive: true, force: true });
    console.log(`✓ ${release}`);
  }
} else { console.error(`unknown command ${cmd}`); process.exit(2); }
