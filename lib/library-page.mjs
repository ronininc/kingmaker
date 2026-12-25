// lib/library-page.mjs — the Brain Library's page (README.md) and NOTICE.md, written from its library.json.
//
// The page fell behind its own data once: models were in library.json and nowhere on the page. So the tables are
// written from the data, and only the tables: every word around them is the owner's and stays exactly as it stands.
// Pure; scripts/brain-library.mjs reads and writes the files (`page <checkout>`, `page <checkout> --check`).

import { LIBRARY_REPO } from './brain-library.mjs';

const short = (tag) => tag.replace(/^huihui_ai\//, '').replace(/^hf\.co\//, '');
const row = (cells) => `| ${cells.join(' | ')} |\n`;
const table = (head, rows) => `${row(head)}${`|${head.map(() => '---').join('|')}|\n`}${rows.map(row).join('')}`;
const LISTED = ['router', 'writer', 'coder', 'vision', 'reasoning', 'scanner'];
const HEAD = { router: 'Router', writer: 'Writer', coder: 'Coder', vision: 'Vision', reasoning: 'Reasoning', scanner: 'Decisions and scanning' };

function picksPerMac(lib) {
  const roles = LISTED.filter((r) => lib.classes.some((c) => c.roles?.[r]));
  return table(['Pack', 'Macs', ...roles.map((r) => HEAD[r]), 'Per model', 'Context', 'At once', 'Voice', 'Pictures', 'Status'], lib.classes.map((c) => [
    c.pack, c.label, ...roles.map((r) => (c.roles[r] ? `\`${short(c.roles[r])}\`` : '—')), `${c.maxResidentGb} GB`, `${Math.round(c.context / 1024)}k`, c.concurrent,
    c.voice === 'off' ? 'text only' : 'on', c.pictures ? 'on' : 'off', `${c.status}${c.measuredOn?.length ? ` (${c.measuredOn.join(', ')})` : ''}`]));
}
const devices = (lib) => (lib.classes?.length
  ? table(['Chip', 'RAM', 'GB/s', 'Pack'], lib.devices.map((d) => [d.chip, `${d.ramGb} GB`, d.bandwidthGBs ?? '?', d.class ? `${d.class} GB` : '—']))
  : table(['Chip', 'RAM', 'GB/s'], lib.devices.map((d) => [d.chip, `${d.ramGb} GB`, d.bandwidthGBs ?? '?'])));
/** The best run of a model, or how it was checked when it isn't one the bench can score, or a dash. */
function measured(m) {
  const best = (m.bench ?? []).filter((b) => !b.error).sort((a, b) => (b.tools ?? 0) - (a.tools ?? 0))[0];
  if (best) return `${best.tokS} tok/s, holds ${best.holdsGb} GB, tools ${best.tools}%, route ${best.route}%, write ${best.write}% (${best.file})`;
  return m.checked?.result ? `${m.checked.result}${m.checked.on ? ` (${m.checked.on})` : ''}` : '—';
}
const models = (lib) => table(['Model', 'Kind', 'Licence', 'Status', 'Weights here', 'Best measured'], lib.models.map((m) => [
  `\`${short(m.tag)}\`${m.summary ? `<br><small>${m.summary}</small>` : ''}`, m.kind, m.license ?? 'none on its card',
  `${m.status}${m.picks?.length ? ` (${m.picks.map((p) => `${p.class ? `${p.class} GB ` : ''}${p.role}`).join(', ')})` : ''}`,
  m.weights ? `[${m.weights.release}](https://github.com/${LIBRARY_REPO}/releases/tag/${m.weights.release})` : m.redistributable ? 'not yet' : 'pointer only', measured(m)]));
/** The page of the repo the entry names, not just the first link (a repo can be closed and its sibling live on). */
const linkTo = (o, repo) => (repo ? (o.links ?? []).find((l) => l.replace(/\/tree\/.*$/, '').endsWith(`/${repo}`)) : null);
const bigTitle = (o) => { const page = linkTo(o, o.from) ?? o.links?.[0], gguf = linkTo(o, o.gguf); return `${page ? `[${o.tag}](${page})` : o.tag}${gguf && gguf !== page ? ` · [GGUF](${gguf})` : ''}`; };
const bigger = (lib) => table(['Model', 'Licence', 'For', 'Files', 'Runtime'], lib.bigOptions.map((o) => [
  `${bigTitle(o)}<br><small>${o.params}${!o.context ? '' : /;/.test(o.context) ? `, context ${o.context}` : `, ${o.context} context`}. ${o.summary ?? o.note}</small>`, o.license,
  o.forRamGb?.length ? `${o.forRamGb.join(' / ')} GB Macs` : 'no Mac', (o.files ?? []).map((f) => `${f.quant} ${f.gb} GB`).join(', ') || '—', o.runtime]));
const applications = (lib) => table(['Application', 'Version', 'Licence', 'Source', 'Install and use'], lib.applications.map((a) => [
  `${a.name}<br><small>${a.summary}</small>`, a.version, a.license, a.upstreamCommit ? `[commit ${a.upstreamCommit.slice(0, 8)}](${a.source}/commit/${a.upstreamCommit})` : `[source](${a.source})`,
  `\`kingmaker models library pull ${a.id}\`<br>\`kingmaker models library use ${a.id}\``]));
const skills = (lib) => table(['Skill', 'What it is for'], lib.skills.map((s) => [`[${s.name}](skills/${s.id}/SKILL.md)`, s.summary]));
const floor = (lib) => table(['Role', 'Model'], Object.entries(lib.floor.roles).map(([role, tag]) => [role, `\`${short(tag)}\``]));

/** Every table of the page: its heading, whether this library has it, the words a new page starts with, the table. */
const SECTIONS = [
  { title: 'The floor: the smallest sufficient model per role', has: (l) => !l.classes?.length && l.floor, write: floor },
  { title: 'Picks per Mac class', has: (l) => l.classes?.length, write: picksPerMac },
  { title: 'Every Mac', has: (l) => l.devices?.length, write: devices },
  { title: 'Models', has: (l) => l.models?.length, write: models },
  { title: 'For bigger Macs (options, not measured here)', has: (l) => l.bigOptions?.length, write: bigger,
    words: 'Listed for when a bigger Mac arrives. Never picked automatically, not benchmarked here, and the weights are linked upstream, not republished. These do not run in Ollama.' },
  { title: 'Applications', has: (l) => l.applications?.length, write: applications,
    words: 'Reviewed optional applications are pinned to an exact source revision and published as immutable Brain Library release assets. Kingmaker verifies the asset SHA-256, installs it outside the signed base app, and gives it an isolated runtime.' },
  { title: 'Skills', has: (l) => l.skills?.length, write: skills, words: 'Written down for the model to follow; nothing here runs by itself.' },
];

/**
 * Pure: the page with every table as library.json has it today. A table that stands under its heading is replaced; a
 * missing section goes in before "Install a pick with Kingmaker" (or at the end). Nothing else on the page is touched.
 */
export function updatePage(page, lib) {
  let out = page;
  for (const s of SECTIONS.filter((x) => x.has(lib))) {
    const at = out.indexOf(`\n## ${s.title}\n`), next = at < 0 ? -1 : out.indexOf('\n## ', at + 4), end = next < 0 ? out.length : next, body = s.write(lib);
    if (at < 0) {
      const install = out.indexOf('\n## Install a pick with Kingmaker\n'), where = install < 0 ? out.length : install;
      out = `${out.slice(0, where).replace(/\n*$/, '\n')}\n## ${s.title}\n\n${s.words ? `${s.words}\n\n` : ''}${body}${out.slice(where)}`;
      continue;
    }
    const section = out.slice(at, end), first = /^\|.*$/m.exec(section), last = section.lastIndexOf('\n|');
    if (!first) { out = `${out.slice(0, end).replace(/\n*$/, '\n')}\n${body}${out.slice(end)}`; continue; }
    const stop = section.indexOf('\n', last + 1);
    out = `${out.slice(0, at + first.index)}${body}${stop < 0 ? '' : section.slice(stop + 1)}${out.slice(end)}`;
  }
  return out;
}

const notices = (lib) => lib.models.filter((m) => m.redistributable).map((m) => `- \`${m.tag}\`: ${m.license}. From ${m.from}${m.base ? `, based on ${m.base}` : ''}. Changes: ${m.changes ?? 'abliteration or quantization by the builders named, not by Ronin Inc.'}\n`).join('');
/** Pure: NOTICE.md with one line for every model whose licence lets the library keep a copy; the words around them stay. */
export function updateNotice(notice, lib) {
  const lines = notice.split(/(?<=\n)/), mine = (l) => /^- `[^`]+`: /.test(l), first = lines.findIndex(mine);
  if (first < 0) return `${notice.replace(/\n*$/, '\n')}\n${notices(lib)}`;
  return [...lines.slice(0, first), notices(lib), ...lines.slice(lines.findLastIndex(mine) + 1)].join('');
}

/** The page a new library starts with; updatePage fills the tables. */
export const FIRST_PAGE = `# Kingmaker Brain Library

The local models [Kingmaker](https://github.com/ronininc/Kingmaker) suggests for every Apple-silicon Mac, the
benchmarks behind each pick, and the weights. Abliterated and uncensored builds are preferred wherever one measured
well. Machine-readable: [\`library.json\`](library.json) (schema: [\`schema/library.schema.json\`](schema/library.schema.json)).

**Picks come from measurements, not claims.** Every Mac that runs \`kingmaker models bench\` adds its results to
[\`bench/\`](bench/). A 30-day churn scan finds new builds, and a benchmark decides whether one replaces a pick.

## Install a pick with Kingmaker

\`\`\`
kingmaker models library pull <tag>      # downloads the parts, checks every SHA-256, loads it into Ollama
kingmaker models bench                   # measure this Mac; then: kingmaker models library submit
\`\`\`

Submissions are scanned, then reviewed by the owner: see [CONTRIBUTING.md](CONTRIBUTING.md).

Each model keeps its own licence: see [NOTICE.md](NOTICE.md). A model without a licence on its card is listed and
measured here, but its weights are not republished.
`;
export const FIRST_NOTICE = '# Notices\n\nThe weights published in this repo\'s releases keep their own licences:\n\n\nApache-2.0: https://www.apache.org/licenses/LICENSE-2.0. The library\'s own files (library.json, the schema, the bench results) are published by Ronin Inc for anyone to use.\n';
