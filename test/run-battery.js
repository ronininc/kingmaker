// W4 phrasing battery: runs the REAL index (built from the real corpora)
// against every case in battery.json. Writes test/battery-results.json and
// test/BATTERY-REPORT.md. Exit code 0 always — the report carries the grade.
'use strict';
const fs = require('fs');
const path = require('path');
const { map, loadIndex, loadSynonyms } = require('../src/mapper');
const { plan } = require('../src/plan');

const battery = JSON.parse(fs.readFileSync(path.join(__dirname, 'battery.json'), 'utf8'));
const index = loadIndex();
const syn = loadSynonyms();
const opts = { index, syn, _vocab: Object.keys(index.idf || {}) };

function top1Of(r) {
  if (r.kind === 'selected') return r.selected.method;
  const list = r.ranked || r.candidates || r.nearMisses || [];
  return list.length ? list[0].method : null;
}
function candidateMethods(r) {
  const s = new Set();
  if (r.selected) s.add(r.selected.method);
  if (r.kind === 'clarification') for (const c of (r.candidates || [])) s.add(c.method);
  else for (const c of (r.ranked || [])) s.add(c.method);
  return [...s];
}

const results = [];
for (const c of battery.cases) {
  const r = map(c.request, opts);
  const kindOk = c.expectKind.includes(r.kind);
  let topOk = true;
  if (c.expectTop1Strict) {
    const t = top1Of(r);
    topOk = !!t && c.expectTop1Strict.some(x => t.includes(x));
  } else if (c.expectTop1Any && c.expectTop1Any.length) {
    if ((c.matchMode || 'top1') === 'candidates') {
      topOk = candidateMethods(r).some(m => c.expectTop1Any.some(x => m.includes(x)));
    } else {
      const t = top1Of(r);
      topOk = !!t && c.expectTop1Any.some(x => t.includes(x));
    }
  }
  const ev = (r.selected || (r.ranked || [])[0] || (r.candidates || [])[0] || (r.nearMisses || [])[0]);
  results.push({ id: c.id, request: c.request, level: c.level, typos: c.typos,
    expectKind: c.expectKind, expectTop1Any: c.expectTop1Any,
    gotKind: r.kind, gotTop1: top1Of(r), pass: kindOk && topOk,
    kindOk, topOk,
    topEvidence: ev ? ev.evidence.slice(0, 5) : [],
    candidates: candidateMethods(r).slice(0, 4) });
}

// Execution-contract harness checks (dry-run) on methods with declared inputs.
const planChecks = [];
for (const [req, inputs] of [
  ['can somebody look over this code before we ship it, check for sneaky bugs', {}],
  ['can somebody look over this code before we ship it, check for sneaky bugs', { task: 'review the diff' }],
]) {
  const r = map(req, opts);
  planChecks.push({ request: req, providedInputs: inputs, plan: plan(r, inputs) });
}

const n = results.length;
const hits = results.filter(r => r.pass).length;
const byKind = k => results.filter(r => r.gotKind === k).length;
const summary = {
  ranAt: new Date().toISOString(), indexTotal: index.total, indexCounts: index.counts,
  cases: n, strictHits: hits, hitRate: +(hits / n).toFixed(3),
  selectedCount: byKind('selected'), clarificationCount: byKind('clarification'),
  noMethodCount: byKind('no-method'),
  ambiguityRate: +(byKind('clarification') / n).toFixed(3),
  noMatchRate: +(byKind('no-method') / n).toFixed(3),
  failures: results.filter(r => !r.pass).map(r => r.id),
};
fs.writeFileSync(path.join(__dirname, 'battery-results.json'),
  JSON.stringify({ summary, results, planChecks }, null, 1));

let md = `# W4 Phrasing Battery — REAL index (${index.total} methods: ${JSON.stringify(index.counts)})\n\n`;
md += `Ran ${summary.ranAt}. Strict hits: **${hits}/${n} (${summary.hitRate})**. `;
md += `Outcomes: selected ${summary.selectedCount}, clarification ${summary.clarificationCount} (ambiguity rate ${summary.ambiguityRate}), no-method ${summary.noMethodCount} (rate ${summary.noMatchRate}).\n`;
md += `Failures: ${summary.failures.length ? summary.failures.join(', ') : 'none'}.\n\n`;
for (const r of results) {
  md += `## ${r.pass ? 'PASS' : 'FAIL'} — ${r.id} [${r.gotKind}]\n\n`;
  md += `> ${r.request}\n\n`;
  md += `Level: ${r.level}. Typos: ${r.typos}. Expected kind: ${r.expectKind.join('|')}; expected method: ${(r.expectTop1Any || []).join('|') || '(none)'}. Got top1: ${r.gotTop1 || '(none)'}. Candidates: ${r.candidates.join(', ') || '(none)'}.\n\n`;
  if (r.topEvidence.length) {
    md += `Top evidence:\n\n`;
    for (const e of r.topEvidence) md += `- ${e.points} pts — ${e.requestSide} → method term \`${e.methodTerm}\` (field weight ${e.fieldWeight})\n`;
    md += `\n`;
  }
}
md += `## Execution-contract harness (dry-run)\n\n`;
for (const p of planChecks) {
  md += `- Request: "${p.request}" with inputs ${JSON.stringify(p.providedInputs)} → plan kind \`${p.plan.kind}\`, method \`${p.plan.method || '(none)'}\`, ready=${p.plan.readyToExecute}, missing: ${JSON.stringify(p.plan.missingInputs || [])}\n`;
}
md += `\nFull machine-readable results: test/battery-results.json\n`;
fs.writeFileSync(path.join(__dirname, 'BATTERY-REPORT.md'), md);
console.log(JSON.stringify(summary, null, 1));
