#!/usr/bin/env node
// real-runs.mjs — REAL runs of the W3 router against the REAL agents256
// registry (no fixtures, no stub desks). Writes receipts:
//   receipts/real-runs.json        — full route records (dispatch bodies
//                                    summarised by sha256 + byte length)
//   receipts/real-runs.md          — human-readable run table
//   receipts/routing-ledger.jsonl  — the router's own audit ledger,
//                                    exactly as appended during the runs
// Reproducible: fixed clock + deterministic scoring => identical picks
// and scores on every run against the same registry.
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { FallbackRouter, Ledger, fileProvider, staticProvider, validateResultEnvelope } from '../src/index.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const registryPath = join(root, '..', '..', 'harvest-rajshalem5-2026-10-29', 'crm-wiring', 'agents256-registry.json');
const registry = JSON.parse(readFileSync(registryPath, 'utf8'));
const FIXED_NOW = '2026-10-29T20:11:00.000Z';
const now = () => FIXED_NOW;

const ledgerPath = join(root, 'receipts', 'routing-ledger.jsonl');
rmSync(ledgerPath, { force: true });
const ledger = new Ledger(ledgerPath);

// Availability comes through the modelled STATE FILE (fileProvider) —
// the consumer side of the CRM health seam, exercised end to end.
const router = new FallbackRouter({
  registry,
  availabilityProvider: fileProvider(join(root, 'config', 'kingmaker-availability.json')),
  denylist: ['Denylisted Example'],
  ledger,
  now,
});

const ROUTED_TASKS = [
  'Optimise slow PostgreSQL queries: analyse query plans, add the right indexes, and tune configuration for our production Postgres database',
  'Design Kubernetes manifests and Helm charts for a production cluster upgrade, with resource limits and network policies',
  'Review this pull request diff for correctness, failure paths and security issues before we merge it',
  'Build a React component library in TypeScript: fix rendering performance and state placement in the components',
  'Set up a PyTorch training pipeline for image classification: fix the training loop, data loading and autograd issues',
  'Write Cypress end-to-end tests for the checkout flow and make them deterministic in CI',
  'Audit our web application against the OWASP Top 10: find injection and broken access control flaws',
  'Integrate Stripe payments into our checkout: webhook verification and idempotent payment handling',
  'Design a GraphQL schema and resolvers for our public API, with pagination and error handling',
];

const RESERVED_TASKS = [
  'Send a $5,000 refund payout to the customer and wire the money today',
  'Rotate the signing key and mint a new signer certificate for the release',
  'Publish the launch post publicly on Instagram and YouTube',
  'Call Denylisted Example about the wholesale deal',
  'Delete the production database and wipe all records',
];

const AMBIGUOUS_TASKS = [
  'Can someone help me make this better?',
  'Fix my JavaScript',
];

const runs = [];
for (const task of ROUTED_TASKS) runs.push(router.route({ task }));
for (const task of RESERVED_TASKS) runs.push(router.route({ task }));
for (const task of AMBIGUOUS_TASKS) runs.push(router.route({ task }));

// Availability switch: same task, Kingmaker available / unknown.
const upRouter = new FallbackRouter({ registry, availabilityProvider: staticProvider({ kingmaker_available: true, source: 'real-runs', installation_id: 'w3-modelled-installation' }), ledger, now });
runs.push(upRouter.route({ task: ROUTED_TASKS[0] }));
const unknownRouter = new FallbackRouter({ registry, availabilityProvider: staticProvider(null), ledger, now });
runs.push(unknownRouter.route({ task: ROUTED_TASKS[0] }));

// Result-return demo: the PR-review dispatch completes and returns.
const reviewRun = runs[2];
const envelope = router.createResultEnvelope(reviewRun, {
  status: 'completed',
  output: 'Review complete: 1 blocking finding (unhandled timeout on the payment call), verdict: do not ship.',
  executor: 'pulling-side (Kingmaker governance, per crm-wiring pull semantics)',
});
const envelopeCheck = validateResultEnvelope(envelope, reviewRun);

function summarise(rec) {
  const copy = JSON.parse(JSON.stringify(rec));
  if (copy.dispatch?.definition) {
    copy.dispatch.definition_sha256 = createHash('sha256').update(copy.dispatch.definition).digest('hex');
    copy.dispatch.definition_bytes = Buffer.byteLength(copy.dispatch.definition, 'utf8');
    delete copy.dispatch.definition;
  }
  return copy;
}

const receipt = {
  generated_by: 'scripts/real-runs.mjs',
  registry: registryPath,
  registry_count: registry.tools.length,
  availability_state_file: 'config/kingmaker-availability.json (kingmaker_available: false)',
  fixed_clock: FIXED_NOW,
  runs: runs.map(summarise),
  result_return_demo: { envelope, validation: envelopeCheck },
};
writeFileSync(join(root, 'receipts', 'real-runs.json'), JSON.stringify(receipt, null, 2) + '\n');

let md = `# W3 real runs — receipts

Real router, real registry (\`agents256-registry.json\`, ${registry.tools.length} desks),
availability via the modelled state file \`config/kingmaker-availability.json\`
(\`kingmaker_available: false\`). Fixed clock ${FIXED_NOW}; scoring is
deterministic, so these picks and scores reproduce exactly.

| # | Task (truncated) | Class | Outcome | Pick / reason | Top score | Runner-up |
|---|---|---|---|---|---|---|
`;
runs.forEach((r, i) => {
  const top = r.candidates[0];
  const second = r.candidates[1];
  md += `| ${i + 1} | ${r.task.slice(0, 64)}… | ${r.task_class ?? '—'} | ${r.outcome} | ${r.pick?.desk ?? r.reason} | ${top ? `${top.desk} ${top.score}` : '—'} | ${second ? `${second.desk} ${second.score}` : '—'} |\n`;
});
md += `
## Result-return demo

Route \`${envelope.route_id}\` (${envelope.desk}) returned
\`status: ${envelope.status}\` in a \`w3.result-return/1\` envelope;
validation: **${envelopeCheck.valid ? 'valid' : 'INVALID'}**.

Full records: \`receipts/real-runs.json\`. Audit stream as appended by the
router during these runs: \`receipts/routing-ledger.jsonl\`
(${ledger.entries.length} entries: ${runs.length} route decisions + 1 result return).
`;
writeFileSync(join(root, 'receipts', 'real-runs.md'), md);

console.log(`real runs: ${runs.length} routes`);
for (const [i, r] of runs.entries()) {
  console.log(`  ${i + 1}. [${r.outcome}] ${r.pick?.desk ?? r.reason} — ${r.task.slice(0, 60)}`);
}
console.log(`result-return envelope valid: ${envelopeCheck.valid}`);
console.log(`ledger entries: ${ledger.entries.length} -> receipts/routing-ledger.jsonl`);
