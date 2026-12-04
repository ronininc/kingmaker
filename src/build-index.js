// W4 method-index builder.
// Scans the real method corpora (READ-ONLY) and writes data/method-index.json
// plus data/index-receipt.json with per-source counts.
// Sources:
//   1. system skills      /opt/muse/skills/*/SKILL.md
//   2. custom skills      ~/workspace/custom-skills/*/SKILL.md
//   3. agents256 registry ~/workspace/harvest-rajshalem5-2026-10-29/crm-wiring/agents256-registry.json
//   4. weights-hunter methods ~/workspace/weights-hunter/methods/*.method.md (if present)
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { contentTokens } = require('./tokenize');

const HOME = os.homedir();
const OUT_DIR = path.join(__dirname, '..', 'data');

function parseSkillMd(file, source, descSlice) {
  const text = fs.readFileSync(file, 'utf8');
  let name = path.basename(path.dirname(file));
  let title = name, description = '';
  const fm = text.match(/^---\n([\s\S]*?)\n---/);
  let body = text;
  if (fm) {
    const n = fm[1].match(/^name:\s*(.+)$/m); if (n) name = n[1].trim();
    const d = fm[1].match(/^description:\s*(.+)$/m); if (d) description = d[1].trim();
    body = text.slice(fm[0].length);
  }
  const h = body.match(/^#\s+(.+)$/m); if (h) title = h[1].trim();
  if (!description) {
    description = body.replace(/^#.*$/gm, ' ').replace(/\s+/g, ' ').trim().slice(0, descSlice || 600);
  }
  return { id: `${source}:${name}`, name, title, source, sourcePath: file,
    description, contract: extractContract(body), text: `${title} ${description}` };
}

// Contract summary: declared steps = numbered/bulleted structure + headings.
function extractContract(body) {
  const steps = [];
  const heads = [...body.matchAll(/^#{2,3}\s+(.+)$/gm)].map(m => m[1].trim());
  const numbered = [...body.matchAll(/^\d+\.\s+\*\*([^*]+)\*\*|^(\d+)\.\s+([^\n]{4,90})$/gm)]
    .map(m => (m[1] || m[3] || '').trim()).filter(Boolean);
  for (const s of numbered.slice(0, 12)) steps.push(s.replace(/\s+—.*$/, ''));
  const required = [];
  if (/##\s*(inputs|required)/i.test(body)) {
    const seg = body.split(/##\s*(inputs|required)/i)[2] || '';
    for (const m of seg.matchAll(/[-*]\s+\*\*([^*]+)\*\*/g)) required.push(m[1].trim());
  }
  return { steps, headings: heads.slice(0, 10), requiredInputs: required.slice(0, 10) };
}

// Declared-pipeline derivation (W4 pipeline prior, see W4-PRIOR-DESIGN.md).
// A method IS a pipeline when its own data declares a fixed stage chain:
//   (a) every declared contract step is a bare stage label (<= 2 content
//       tokens — "intake", "governor gate"), with >= 4 steps; sentence-form
//       steps ("Pick the metric.", "Read the intent first.") are operating
//       instructions, not stage names, and never qualify; or
//   (b) the method's own text writes the chain out with arrows
//       ("intake -> hook -> beats -> ..."), >= 3 nodes.
// Deliberately strict — it under-claims: on the 331-method index it flags
// exactly the two weights-hunter method files, the only entries authored as
// fixed-order stage pipelines ("The order is fixed"). The stage vocabulary
// is the step labels / chain nodes as written. A hyphenated label is ONE
// stage name ("claim-check"); its parts are not stage vocabulary — a
// speaker saying "check" has not named the claim-check stage. (Negative-
// case probing caught exactly that overreach; see W4-PRIOR-DESIGN.md.)
function derivePipeline(entry) {
  const steps = (entry.contract && entry.contract.steps) || [];
  let fromLabels = null;
  if (steps.length >= 4 && steps.every(s => contentTokens(s).length >= 1 && contentTokens(s).length <= 2)) {
    fromLabels = steps;
  }
  let fromChain = null;
  const chain = String(entry.description || '').match(/[a-z][a-z0-9-]*(?:\s*(?:→|->)\s*[a-z][a-z0-9-]*){2,}/);
  if (chain) fromChain = chain[0].split(/\s*(?:→|->)\s*/);
  if (!fromLabels && !fromChain) return null;
  const stages = new Set();
  for (const label of [...(fromLabels || []), ...(fromChain || [])]) {
    for (const t of contentTokens(label)) stages.add(t.stem);
  }
  if (stages.size < 3) return null;
  return { stages: [...stages].sort() };
}

function termsOf(entry) {
  // Weighted term table: name/title stems weigh most, then description.
  const weights = new Map();
  const add = (text, w) => {
    for (const t of contentTokens(text)) {
      weights.set(t.stem, Math.max(weights.get(t.stem) || 0, w));
    }
  };
  add(entry.name.replace(/[-_]/g, ' '), 3);
  add(entry.title, 3);
  if (entry.trigger) add(entry.trigger, 2);
  add(entry.description, 1);
  if (entry.contract) add((entry.contract.steps || []).join(' ') + ' ' + (entry.contract.headings || []).join(' '), 1);
  return Object.fromEntries(weights);
}

function build() {
  const entries = [];
  const counts = {};

  const scanSkills = (dir, source) => {
    let n = 0;
    if (!fs.existsSync(dir)) { counts[source] = 0; return; }
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const f = path.join(dir, d.name, 'SKILL.md');
      if (fs.existsSync(f)) { entries.push(parseSkillMd(f, source, source === 'custom-skill' ? 1500 : 600)); n++; }
    }
    counts[source] = n;
  };
  scanSkills('/opt/muse/skills', 'system-skill');
  scanSkills(path.join(HOME, 'workspace/custom-skills'), 'custom-skill');

  // agents256
  const regPath = path.join(HOME, 'workspace/harvest-rajshalem5-2026-10-29/crm-wiring/agents256-registry.json');
  let n256 = 0;
  if (fs.existsSync(regPath)) {
    const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
    for (const t of reg.tools || []) {
      const body = (t.definition && t.definition.body) || '';
      const required = (t.inputSchema && t.inputSchema.required) || [];
      entries.push({
        id: `agent256:${t.name}`, name: t.name, title: t.title || t.name,
        source: 'agent256', sourcePath: t.source ? t.source.path : regPath,
        description: t.description || t.purpose || '', trigger: t.trigger || '',
        contract: { steps: extractContract(body).steps, headings: extractContract(body).headings,
          requiredInputs: required },
        text: `${t.title || ''} ${t.description || ''} ${t.trigger || ''}`,
      });
      n256++;
    }
  }
  counts['agent256'] = n256;

  // weights-hunter methods
  const whDir = path.join(HOME, 'workspace/weights-hunter/methods');
  let nwh = 0;
  if (fs.existsSync(whDir)) {
    for (const f of fs.readdirSync(whDir)) {
      if (!f.endsWith('.method.md')) continue;
      const text = fs.readFileSync(path.join(whDir, f), 'utf8');
      const title = (text.match(/^#\s+Method\s+—\s+(.+)$/m) || text.match(/^#\s+(.+)$/m) || [])[1] || f;
      const name = f.replace(/\.method\.md$/, '');
      entries.push({ id: `weights-hunter:${name}`, name, title: title.trim(),
        source: 'weights-hunter', sourcePath: path.join(whDir, f),
        description: text.replace(/^#.*$/gm, ' ').replace(/\s+/g, ' ').trim().slice(0, 2000),
        contract: extractContract(text), text: `${title} ${text.slice(0, 800)}` });
      nwh++;
    }
  }
  counts['weights-hunter'] = nwh;

  for (const e of entries) {
    e.pipeline = derivePipeline(e);
    e.terms = termsOf(e);
    // A pipeline's stage labels are its declared machinery, not prose:
    // index them at trigger-grade field weight (2) instead of the
    // description weight (1) contract steps normally get, so a request
    // naming a stage scores it like a trigger word.
    if (e.pipeline) {
      for (const s of e.pipeline.stages) {
        if (e.terms[s] !== undefined) e.terms[s] = Math.max(e.terms[s], 2);
      }
    }
    delete e.text;
  }
  const vocab = new Set();
  const df = new Map();
  for (const e of entries) for (const k of Object.keys(e.terms)) { vocab.add(k); df.set(k, (df.get(k) || 0) + 1); }
  // IDF factor per term in [0.35, 1]: rare terms (armor, caption) keep full
  // weight; corpus-generic terms (big, part, work) are damped so incidental
  // description words cannot outvote a method's real vocabulary.
  const N = entries.length, denom = Math.log(1 + N);
  const idf = {};
  for (const [k, d] of df) idf[k] = Math.round((0.35 + 0.65 * (Math.log(1 + N / d) / denom)) * 1000) / 1000;

  const index = { builtAt: new Date().toISOString(), counts, total: entries.length,
    vocabSize: vocab.size, idf, entries };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'method-index.json'), JSON.stringify(index, null, 1));
  const receipt = { step: 'build-index', ok: true, builtAt: index.builtAt, counts,
    total: entries.length, vocabSize: vocab.size,
    indexFile: 'data/method-index.json' };
  fs.writeFileSync(path.join(OUT_DIR, 'index-receipt.json'), JSON.stringify(receipt, null, 1));
  return receipt;
}

if (require.main === module) console.log(JSON.stringify(build(), null, 1));
module.exports = { build, derivePipeline };
