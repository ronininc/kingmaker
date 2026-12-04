// scripts/e2e.mjs — REAL end-to-end run of the Box on this VM.
//
// Not a fixture suite: this drives the actual runtime against the actual
// filesystem under runs/e2e-state/, using the declarative registry in
// registry/daemons.json, and writes the full run receipt to
// runs/e2e-receipt.json. Handlers do real local work (text analysis, ledger
// counting) on real input — no network, no sends, nothing published.
//
// Scenarios:
//   (a) chat-summon instant job          — intake only
//   (b) two-stage report-chained job     — intake -> synthesis, by report
//   (c) idle proof                       — ledger-watch never wakes through (a),(b),ticks
//   (d) reserved-set job                 — parks, handler never runs
//   (e) long job                         — handle + evidence feed mid-flight, then done

import { mkdirSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Box } from '../src/box.mjs';
import { loadRegistry } from '../src/registry.mjs';
import { readReports } from '../src/reports.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const stateRoot = join(root, 'runs', 'e2e-state');
rmSync(stateRoot, { recursive: true, force: true });
mkdirSync(stateRoot, { recursive: true });

const registry = loadRegistry(join(root, 'registry', 'daemons.json'));
const box = new Box({ stateRoot, registry });

const calls = { intake: 0, synthesis: 0, ledgerWatch: 0 };
box.setHandler('intake', async ({ input }) => {
  calls.intake += 1;
  const text = String(input.text ?? '');
  const words = text.trim().split(/\s+/).filter(Boolean);
  const longest = words.reduce((a, w) => (w.length > a.length ? w : a), '');
  return {
    conclusions: [`words:${words.length}`, `chars:${text.length}`, `longest-word:${longest}`],
    artifacts: [],
    result: { wordCount: words.length, charCount: text.length, longestWord: longest },
  };
});
box.setHandler('synthesis', async ({ report }) => {
  calls.synthesis += 1;
  // Receives ONLY the upstream report — by construction there is no input here.
  return {
    conclusions: [`synthesis consumed ${report.conclusions.length} conclusions from ${report.pipeline}`],
    artifacts: [{ ref: `report://${report.pipeline}/stage-${report.stage}` }],
    result: { summary: report.conclusions.join(' | '), basedOnPipeline: report.pipeline, basedOnVerdict: report.verdict },
  };
});
box.setHandler('ledger-watch', async () => {
  calls.ledgerWatch += 1;
  const events = readdirSync(stateRoot).length; // would do real work if ever woken — it must not be
  return { conclusions: [`state-root entries:${events}`], result: { entries: events } };
});

const receipt = { when: new Date().toISOString(), stateRoot, scenarios: {} };
console.log('=== W1 BOX — REAL END-TO-END RUN ===');
console.log(`registry: ${registry.daemons.map((d) => `${d.pipeline}->${d.daemon} [${d.conditions.map((c) => c.type).join(',')}]`).join(' ; ')}`);

// (a) chat-summon instant job
const a = await box.summon('intake', { by: 'chat', message: 'intake, count this', input: { text: 'Kingmaker is Pandoras box and every daemon waits for its conditions' } });
receipt.scenarios.a_chat_summon_instant = a;
console.log('\n(a) chat-summon instant job:', JSON.stringify(a));

// (b) two-stage report-chained job
const b = await box.submitJob({ pipelines: ['intake', 'synthesis'], input: { text: 'operational data stays local while conclusions travel between daemons' } });
const bState = box.jobState(b.jobId);
const bFeed = box.evidenceFeed(b.jobId);
const consumedReports = readReports(join(stateRoot, 'inboxes', 'synthesis-daemon', 'consumed'));
receipt.scenarios.b_report_chained = { surface: b, stages: bState.stages, locations: bState.locations, consumedReport: consumedReports[0]?.report ?? null, feedTypes: bFeed.feed.map((e) => e.type) };
console.log('\n(b) two-stage report-chained job:', JSON.stringify(b));
console.log('    stages:', JSON.stringify(bState.stages));
console.log('    consumed report (what synthesis actually received):', JSON.stringify(consumedReports[0]?.report ?? null));

// (c) idle proof: ticks + the jobs above must never have started ledger-watch
box.tick(); box.tick();
const snapAfterABC = box.snapshot();
const ledgerWatch = snapAfterABC.daemons.find((d) => d.daemon === 'ledger-watch-daemon');
receipt.scenarios.c_idle_proof = { ledgerWatchActivation: ledgerWatch, handlerCalls: calls.ledgerWatch, checkedIdleEvents: box.receipts.filter((e) => e.type === 'daemon-checked-idle' && e.daemon === 'ledger-watch-daemon').length };
console.log('\n(c) idle proof — ledger-watch-daemon activation:', JSON.stringify(ledgerWatch), `handlerCalls=${calls.ledgerWatch}`);

// (d) reserved-set job parks
const callsBeforeD = { ...calls };
const d = await box.submitJob({ pipelines: ['intake'], input: { text: 'x' }, action: 'publish' });
receipt.scenarios.d_reserved_parks = { surface: d, location: box.jobState(d.jobId).locations, handlerCallsDelta: calls.intake - callsBeforeD.intake };
console.log('\n(d) reserved-set job (action=publish):', JSON.stringify(d), 'location:', JSON.stringify(box.jobState(d.jobId).locations));

// (e) long job: handle first, evidence mid-flight, then done
const e = await box.submitJob({ pipelines: ['intake', 'synthesis'], input: { text: 'a long job exposes real state while its stages run' }, mode: 'long', stepDelayMs: 400 });
const eMidState = box.jobState(e.jobId);
const eMidFeed = box.evidenceFeed(e.jobId);
const eFinal = await box.whenDone(e.jobId);
receipt.scenarios.e_long_job = { handle: e, midFlight: { status: eMidState.status, locations: eMidState.locations, feedTypes: eMidFeed.feed.map((x) => x.type), stageCounts: eMidFeed.stageCounts }, final: eFinal };
console.log('\n(e) long job handle:', JSON.stringify(e));
console.log('    mid-flight state:', JSON.stringify({ status: eMidState.status, locations: eMidState.locations }));
console.log('    final state:', JSON.stringify({ status: eFinal.status, locations: eFinal.locations }));

receipt.activations = box.snapshot().daemons;
receipt.handlerCalls = calls;
receipt.ledgerEvents = box.receipts.length;
writeFileSync(join(root, 'runs', 'e2e-receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`);

console.log('\nfinal activations:', JSON.stringify(receipt.activations, null, 2));
console.log(`handler calls: ${JSON.stringify(calls)} ; ledger events: ${box.receipts.length}`);
console.log('receipt written: runs/e2e-receipt.json');
