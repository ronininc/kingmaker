// W4 invoke battery: the router (classify -> route) against the REAL
// method index. The graded centre is the HUNT door: an order matching no
// method resolves to outcome 'hunt' with the job text preserved verbatim
// as the bounty — never a dead end, never a bounce back to the owner.
// Reserved-screened orders must NEVER hunt. Writes
// test/invoke-battery-results.json and test/INVOKE-BATTERY-REPORT.md.
'use strict';
const fs = require('fs');
const path = require('path');
const { invoke } = require('../src/invoke');
const { loadIndex, loadSynonyms } = require('../src/mapper');

const battery = JSON.parse(fs.readFileSync(path.join(__dirname, 'invoke-battery.json'), 'utf8'));
const index = loadIndex();
const syn = loadSynonyms();
const opts = { index, syn, _vocab: Object.keys(index.idf || {}) };

const results = [];
for (const c of battery.cases) {
  const r = invoke(c.utterance, opts);
  const outcomeOk = r.outcome === c.expectOutcome;
  const methodOk = c.expectMethod ? (r.map && r.map.selected && r.map.selected.method === c.expectMethod) : true;
  const bountyOk = c.expectOutcome === 'hunt'
    ? (r.bounty && r.bounty.text === c.utterance && r.bounty.state === 'accepted' && !!r.escalation)
    : true;
  const notHuntOk = c.expectNotOutcome ? r.outcome !== c.expectNotOutcome : true;
  results.push({
    id: c.id, utterance: c.utterance, level: c.level,
    expectOutcome: c.expectOutcome, gotOutcome: r.outcome,
    gotMethod: r.map && r.map.selected ? r.map.selected.method : null,
    bountyText: r.bounty ? r.bounty.text : null,
    pass: outcomeOk && methodOk && bountyOk && notHuntOk,
    outcomeOk, methodOk, bountyOk, notHuntOk,
  });
}

const n = results.length;
const hits = results.filter(r => r.pass).length;
const summary = {
  ranAt: new Date().toISOString(), indexTotal: index.total, cases: n, strictHits: hits,
  hitRate: +(hits / n).toFixed(3),
  hunts: results.filter(r => r.gotOutcome === 'hunt').length,
  failures: results.filter(r => !r.pass).map(r => r.id),
};
fs.writeFileSync(path.join(__dirname, 'invoke-battery-results.json'),
  JSON.stringify({ summary, results }, null, 1));

let md = `# W4 Invoke Battery — routing outcomes over the REAL index (${index.total} methods)\n\n`;
md += `Ran ${summary.ranAt}. Strict hits: **${hits}/${n} (${summary.hitRate})**. Hunts routed: ${summary.hunts}.\n`;
md += `Failures: ${summary.failures.length ? summary.failures.join(', ') : 'none'}.\n\n`;
for (const r of results) {
  md += `## ${r.pass ? 'PASS' : 'FAIL'} — ${r.id} [${r.gotOutcome}]\n\n> ${r.utterance}\n\n`;
  md += `Level: ${r.level}. Expected outcome: ${r.expectOutcome}. Got: ${r.gotOutcome}${r.gotMethod ? ' (' + r.gotMethod + ')' : ''}.`;
  if (r.bountyText) md += ` Bounty preserved verbatim: ${JSON.stringify(r.bountyText)}.`;
  md += `\n\n`;
}
md += `Full machine-readable results: test/invoke-battery-results.json\n`;
fs.writeFileSync(path.join(__dirname, 'INVOKE-BATTERY-REPORT.md'), md);
console.log(JSON.stringify(summary, null, 1));
