// W4 intent battery: runs the deterministic intent classifier against
// every case in intent-battery.json. Writes test/intent-battery-results.json
// and test/INTENT-BATTERY-REPORT.md. Exit code 0 always — the report
// carries the grade, misses named.
'use strict';
const fs = require('fs');
const path = require('path');
const { classifyIntent } = require('../src/intent');

const battery = JSON.parse(fs.readFileSync(path.join(__dirname, 'intent-battery.json'), 'utf8'));

const results = [];
for (const c of battery.cases) {
  const r = classifyIntent(c.utterance);
  const kindOk = r.kind === c.expectKind && (c.expectNotKind ? r.kind !== c.expectNotKind : true);
  const topicOk = c.expectTopic ? r.topic === c.expectTopic : true;
  const reservedOk = ('expectReserved' in c)
    ? (c.expectReserved === null ? r.reserved === null : (r.reserved && r.reserved.category === c.expectReserved))
    : true;
  results.push({
    id: c.id, utterance: c.utterance, level: c.level,
    expectKind: c.expectKind, expectTopic: c.expectTopic || null,
    expectReserved: ('expectReserved' in c) ? c.expectReserved : '(ungraded)',
    gotKind: r.kind, gotTopic: r.topic, gotReserved: r.reserved ? r.reserved.category : null,
    pass: kindOk && topicOk && reservedOk, kindOk, topicOk, reservedOk,
    evidence: r.evidence,
  });
}

const n = results.length;
const hits = results.filter(r => r.pass).length;
const byKind = k => results.filter(r => r.gotKind === k).length;
const summary = {
  ranAt: new Date().toISOString(), cases: n, strictHits: hits,
  hitRate: +(hits / n).toFixed(3),
  questions: byKind('question'), orders: byKind('order'),
  approvals: byKind('approval'), unclear: byKind('unclear'),
  failures: results.filter(r => !r.pass).map(r => r.id),
};
fs.writeFileSync(path.join(__dirname, 'intent-battery-results.json'),
  JSON.stringify({ summary, results }, null, 1));

let md = `# W4 Intent Battery — conversation-surface classification\n\n`;
md += `Ran ${summary.ranAt}. Strict hits: **${hits}/${n} (${summary.hitRate})**. `;
md += `Outcomes: question ${summary.questions}, order ${summary.orders}, approval ${summary.approvals}, unclear ${summary.unclear}.\n`;
md += `Failures: ${summary.failures.length ? summary.failures.join(', ') : 'none'}.\n\n`;
for (const r of results) {
  md += `## ${r.pass ? 'PASS' : 'FAIL'} — ${r.id} [${r.gotKind}${r.gotTopic ? '/' + r.gotTopic : ''}${r.gotReserved ? ' · reserved:' + r.gotReserved : ''}]\n\n`;
  md += `> ${r.utterance}\n\n`;
  md += `Level: ${r.level}. Expected kind: ${r.expectKind}${r.expectTopic ? ', topic ' + r.expectTopic : ''}${r.expectReserved !== '(ungraded)' ? ', reserved ' + r.expectReserved : ''}. Got: ${r.gotKind}${r.gotTopic ? '/' + r.gotTopic : ''}${r.gotReserved ? ' · reserved ' + r.gotReserved : ''}.\n\n`;
  if (r.evidence.length) {
    md += `Evidence:\n\n`;
    for (const e of r.evidence) md += `- ${e.feature} — ${e.detail}\n`;
    md += `\n`;
  }
}
md += `Full machine-readable results: test/intent-battery-results.json\n`;
fs.writeFileSync(path.join(__dirname, 'INTENT-BATTERY-REPORT.md'), md);
console.log(JSON.stringify(summary, null, 1));
