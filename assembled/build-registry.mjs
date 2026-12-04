// assembled/build-registry.mjs — the consolidated release wiring pass (VM scope).
//
// Reads every workstream's own tool manifest (the registration artifacts
// the lanes shipped) and emits ONE consolidated registry for the release:
//   TOOL-REGISTRY.json    — every tool: registryId (workstream-scoped —
//                           W1 and W5 both ship a `submit_job`; the
//                           registry never silently merges namesakes),
//                           name, workstream, purpose, parameter schema,
//                           implementation pointer, package status.
//   WIRING-INVENTORY.md   — the consolidated wired / not-wired inventory:
//                           every tool above, plus every not-wired item
//                           carried forward from the lanes' own
//                           inventories with its reason. Zero silent
//                           omissions: anything not wired is named.
//
// Live registration in a running Kingmaker brain does NOT happen here —
// there is no Kingmaker runtime on this VM. That registration is the
// single host wiring pass at install (Mac side) and is listed as
// not-wired with its reason, for every tool, in the inventory.
//
// Usage: node assembled/build-registry.mjs

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS as W6_TOOLS } from '../w6-family-armor/src/index.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));

const tools = [];
const add = (workstream, name, purpose, parameters, implementation, extra = {}) => {
  if (!name || !purpose) throw new Error(`registry: ${workstream} tool missing name/purpose: ${JSON.stringify(name)}`);
  tools.push({ registryId: `${workstream}:${name}`, name, workstream, purpose, parameters: parameters ?? null, implementation: implementation ?? null, ...extra });
};

// W1 — manifest carries name/purpose/inputSchema/implementation/wiring.
for (const t of readJson('w1-box/tools.manifest.json').tools) {
  add('w1-box', t.name, t.purpose, t.inputSchema, `w1-box/${t.implementation}`, { packageStatus: t.wiring });
}
// W2 — manifest carries name/purpose/parameters/returns; entrypoint is the CLI.
{
  const m = readJson('w2-safebox/tools-manifest.json');
  for (const t of m.tools) {
    add('w2-safebox', t.name, t.purpose, t.parameters, `w2-safebox/src/cli.mjs (${m.entrypoint})`, { returns: t.returns, packageStatus: 'wired' });
  }
}
// W3 — the manifest IS the single tool object.
{
  const t = readJson('w3-routing/tool-manifest.json');
  add('w3-routing', t.tool_name || t.name, t.description, t.inputSchema, `w3-routing/${t.source_module}`,
    { packageStatus: t.status, proposedMount: t.proposed_mount });
}
// W4 — manifest carries name/purpose/inputSchema/implementation.
for (const t of readJson('w4-colloquial/tools/manifest.json').tools) {
  add('w4-colloquial', t.name, t.purpose, t.inputSchema, `w4-colloquial/${t.implementation}`, { packageStatus: 'manifest-ready' });
}
// W5 — manifest is a bare array of name/purpose/parameters; implementations in lib/tools.mjs.
for (const t of readJson('w5-churn/tools-manifest.json')) {
  add('w5-churn', t.name, t.purpose, t.parameters, 'w5-churn/lib/tools.mjs', { packageStatus: 'wired' });
}
// W6 — module-surface manifest (src/index.mjs TOOLS): name/module/behavior
// note only; NO parameter schema is declared in the package — the registry
// records null with the gap named, it does not invent one.
for (const t of W6_TOOLS) {
  add('w6-family-armor', t.name, t.note, null, `w6-family-armor/src/${t.module}`,
    { packageStatus: 'wired (in package)', parameterNote: 'no parameter schema declared in the W6 package manifest — named gap, carried into the inventory' });
}
// W7 — manifest carries name/purpose/inputSchema/implementation/wiring (W1 shape).
for (const t of readJson('w7-update-push/tools-manifest.json').tools) {
  add('w7-update-push', t.name, t.purpose, t.inputSchema, `w7-update-push/${t.implementation}`, { packageStatus: t.wiring });
}
// Weights hunter (feed) — brain-tool entry artifact from the hunter tree.
{
  const t = JSON.parse(readFileSync(join(ROOT, '..', 'weights-hunter', 'wiring', 'brain-tool-entry.json'), 'utf8'));
  add('weights-hunter', t.name, t.description, t.inputSchema, 'weights-hunter/runner.mjs (via runs/<taskId>/winner/combination.json)',
    { packageStatus: 'artifact ready — not live-wired' });
}

const counts = {};
for (const t of tools) counts[t.workstream] = (counts[t.workstream] || 0) + 1;
const coreCount = tools.filter((t) => /^w[1-5]-/.test(t.workstream)).length;

const registry = {
  kind: 'kingmaker.release/tool-registry/1',
  generatedAt: new Date().toISOString(),
  generator: 'assembled/build-registry.mjs',
  scope: 'VM-scope wiring pass: every tool from the W1–W5 manifests, the W6 module surface, and the weights-hunter feed entry, in one registry. Live registration in a running Kingmaker brain is the host (Mac) wiring pass at install — listed not-wired in WIRING-INVENTORY.md.',
  counts: { total: tools.length, w1ToW5: coreCount, byWorkstream: counts },
  tools,
};
writeFileSync(join(ROOT, 'TOOL-REGISTRY.json'), `${JSON.stringify(registry, null, 2)}\n`);

// ---------------------------------------------------------------------------
// The consolidated not-wired list. Sources: BUILD-REPORT.md (consolidated
// inventory + W3 walls + Feeds), w6-family-armor/WIRING-INVENTORY.md,
// weights-hunter/wiring/WIRING-INVENTORY.md. Updated where this assembly
// changed the state (the joint run now executes the W4->W1 and W4->W2
// seams in one VM process — as an assembly harness, not product wiring).
// ---------------------------------------------------------------------------
const NOT_WIRED = [
  ['Live registration of every tool in this registry in a running Kingmaker brain', 'No Kingmaker runtime exists on this VM. Registration is the consolidated release\u2019s single wiring pass, executed host-side at install on the Mac. Every tool above is therefore: wired in package (manifest + implementation + tests), NOT live-registered.'],
  ['W1 tools over MCP/network transport', 'In-process dispatch only in this build; mounting is a host-integration step at release assembly.'],
  ['W1 evidence-wall UI', 'Out of scope per SPEC/task; the evidence feed is real data (ledger events + stage counts), no theater surface built.'],
  ['W1 owner-word unparking flow', 'Governance surface beyond W1; parking records the reserved class + the owner-word requirement on the job.'],
  ['W1/W5 self-running daemon loops', 'Host-driven tick()/executor by design; OS service packaging is the installer lane.'],
  ['W2 armor sealing of the method library at rest', 'Installer lane at assembly; interim discipline is 0700 dirs / 0600 files inside the safe box.'],
  ['W2 task-package executor', 'Out of scope per SPEC W2; the sealed task package is the deliverable boundary.'],
  ['W3 live mount in the CRM Worker (proposed /mcp/router) + deploy', 'Deploy-gated: Robbie\u2019s tap with the consolidated release (5-step wall, BUILD-REPORT W3 section).'],
  ['W3 availability producer (CRM health signal)', 'Deploy-side; the consumer + kingmaker-availability/1 state-file contract is built and tested.'],
  ['W4 -> W1 / W4 -> W2 live calls inside the shipped packages', 'In-package the seams are contractual (plan hand-off object / intake trigger text). This assembly EXECUTES both seams live in one VM process (assembled/joint-run.mjs, legs A and B) — that harness is proof, not product wiring; the product runtime wiring is the host pass.'],
  ['Weights-hunter winning weights in the model layer', 'NO ADOPTED WINNERS — the packaged merge FAILED gold-standard verification (weights-hunter VERIFY-REPORT, 2026-10-30: GSM8K 0.125 vs best parent 0.438); the pin stands adopted:false, unsigned. The release model layer is the existing parent weights (MODEL-LAYER.md). Gate held.'],
  ['kingmaker_weights_hunt live wiring', 'Brain-tool entry artifact is ready (weights-hunter/wiring/brain-tool-entry.json); the last mile merges it into the host brain manifest at install — that tree is founder-signed and Mac-side.'],
  ['Hunter pin signing / adoption', 'Founder\u2019s act with the offline key, by design. Never an agent act, on any verdict.'],
  ['W6 real installation-signer signing (family admissions, revocation lists)', 'Key lifecycle = owner\u2019s fresh per-event tap. Code halts at AWAITING-OWNER-SIGNATURE; fixture signer serves tests only. See W6-GATE.md.'],
  ['W6 real Scripture Armor sealing of apply packages', 'Armor lane\u2019s act at assembly under owner tap. Code halts at AWAITING-ARMOR-SEAL; fixture sealer is a labelled non-crypto envelope. See W6-GATE.md.'],
  ['W6 device-side apply runner', 'Installer-lane surface at release assembly; this package emits the ordered apply plan as data.'],
  ['W6 CRM dock enrollment binding (account\u2194device row)', 'CRM-side landing act; the package consumes the pairing reference only.'],
  ['W6 revocation-list distribution channel', 'Dock relay carriage / CRM surface is a landing decision; the signed list artifact is built.'],
  ['W6 parameter schemas in the registry', 'The W6 package manifest declares name/module/behavior only. The registry carries parameters: null with the gap named rather than an invented schema.'],
  ['W7 owner-copy binding record (owner-grant import)', 'Created only by the owner-grant import at install (owner act, W6 gate). W7 reads the binding read-only; without it the push path is inert (OWNER-COPY-NOT-BOUND). See w7-update-push/UPDATE-GATE.md.'],
  ['W7 real Scripture Armor scanner injection', 'Armor lane\u2019s act at assembly under owner tap. Code halts at AWAITING-ARMOR-SCAN; fixture scanner serves tests only. See w7-update-push/UPDATE-GATE.md.'],
  ['W7 update remote configuration', 'The tree names no git remote (verified 2026-10-31: zero remotes on every repo in the release). The remote is set in the install config by the owner at install \u2014 the Kingmaker line (ronininc/kingmaker) per his order; code ships unconfigured and refuses UPDATE-REMOTE-NOT-CONFIGURED.'],
  ['W7 live push execution', 'Never exercised in this build: on this VM the gate cannot pass (no binding record, no scanner, no remote), by construction. First live push is an owner act at the origin installation after the gate acts land.'],
  ['Dock/account rail deploy (accounts, login verification, upgrade-request todo)', 'Staging code rides the release; the deploy itself is Robbie\u2019s single tap with the release.'],
  ['Agents256 registry -> Launcher paid Resources listing', 'Gated on end-to-end proof on real projects (Robbie, 2026-10-29 19:36); registry + wiring are in this release, the listing is not.'],
];

let md = `# Consolidated wiring inventory — Kingmaker Consolidated Build (release candidate)

Generated by \`assembled/build-registry.mjs\` from the workstreams' own
manifests. Companion artifact: \`TOOL-REGISTRY.json\` (${tools.length} tools:
${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(' · ')}).

Estate rule: a tool is wired when it is registered with the brain's
tool-calling layer (name, purpose, parameter schema). In THIS package every
tool below is wired in package — manifest entry + implementation + tests
asserting agreement — and **live registration in a running Kingmaker brain
is the single host wiring pass at install (Mac side)**, because no
Kingmaker runtime exists on this VM. That is item 1 of the not-wired list,
not a footnote.

## Wired in package (manifest + implementation + tests)

| Registry id | Tool | Workstream | Package status |
|---|---|---|---|
`;
for (const t of tools) md += `| \`${t.registryId}\` | ${t.name} | ${t.workstream} | ${t.packageStatus} |\n`;
md += `
## Not wired (each with its reason — zero silent omissions)

| Item | Reason |
|---|---|
`;
for (const [item, reason] of NOT_WIRED) md += `| ${item} | ${reason} |\n`;
md += `
*Sources: BUILD-REPORT.md consolidated inventory and lane walls;
w6-family-armor/WIRING-INVENTORY.md; weights-hunter/wiring/WIRING-INVENTORY.md.
The joint assembled run (assembled/joint-run.mjs) and its receipts are the
proof that the cross-workstream seams execute; PROOF-REPORT.md is the
release-candidate verdict document.*
`;
writeFileSync(join(ROOT, 'WIRING-INVENTORY.md'), md);
console.log(`registry: ${tools.length} tools (${coreCount} from W1–W5) -> TOOL-REGISTRY.json + WIRING-INVENTORY.md`);
