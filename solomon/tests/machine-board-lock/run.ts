// UI LOCK (operator, 2026-10-01: "make sure these changes we just did don't get erased again"). The Machine
// evidence board is the default for all information sharing; program takeovers (Titan, CodeGen, Outreach) are
// Machine-styled and scoped to their run; several workflows are the workflow map; the engine bar stays on top.
// If this fails, a change removed the operator's UI — fix the change, not this test (AGENTS.md).
// Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/machine-board-lock/run.ts
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const read = (...p: string[]) => readFileSync(join(root, ...p), 'utf8');
let passed = 0;
const pass = (name: string) => { passed += 1; console.log(`PASS ${name}`); };

const mode = read('app', 'src', 'machine', 'machineMode.ts');
assert.match(mode, /let on = true;/, 'machineMode defaults ON');
assert.match(mode, /localStorage\.getItem\(KEY\) !== '0'/, 'only an explicit operator off turns it off');
pass('ML-01 the Machine board is on by default');

const console_ = read('app', 'src', 'dashboard', 'components', 'DecisionConsoleOrbAnswer.tsx');
assert.match(console_, /machineAnswer && answer \? \([\s\S]{0,200}<EvidenceMachine view=\{toEvidenceView\(answer\)\}/, 'a finished answer renders on the Machine board');
assert.match(console_, /<WorkflowMapMachine onDismiss=/, 'the task view is the workflow map');
assert.match(console_, /<CodegenMachine tile=\{codegenTile\}/, 'a code turn owns the view as the CodeGen boxes');
assert.match(console_, /<TitanMachine tile=\{titanTile\}/, 'a Titan turn owns the whole evidence space');
assert.doesNotMatch(console_, /ConcurrentTurnTiles|TaskCockpit/, 'no text-card grid');
pass('ML-02 the console renders the Machine board, workflow map and takeovers');

for (const f of ['EvidenceMachine.tsx', 'WorkflowMapMachine.tsx', 'CodegenMachine.tsx', 'TitanMachine.tsx', 'EngineBar.tsx', 'engineSelection.ts', 'workflowMapView.ts']) {
  assert.ok(existsSync(join(root, 'app', 'src', 'machine', f)), `${f} exists`);
}
const map = read('app', 'src', 'machine', 'WorkflowMapMachine.tsx');
assert.doesNotMatch(map, /EngineCockpitBoard/, 'the map never falls back to the old cockpit');
pass('ML-03 the Machine surfaces exist and stay Machine');

const app = read('app', 'src', 'App.tsx');
assert.match(app, /<EngineBar \/>/, 'the engine bar is mounted at the top of the display');
assert.match(app, /runEnginePickCommand\(/, 'engines can be picked by voice / typed');
const server = read('server', 'src', 'runtime', 'governed-conversation-service.ts');
assert.match(server, /getOperatorEngineRoutes\(input\.tenantId\)/, 'every live turn honours the pick');
pass('ML-04 the engine bar is on top and drives the turn');

const agents = read('AGENTS.md');
assert.match(agents, /UI lock: the Machine evidence board/, 'the rule is written where every agent reads it');
pass('ML-05 the lock is in AGENTS.md / CLAUDE.md');

// The Outreach takeover (operator, 2026-10-06: only while the owner has the morning outreach batch open) and the
// always-visible Outbound pill are built from the Machine primitives, never an old board.
for (const f of ['OutboundBatchMachine.tsx', 'OutboundPill.tsx']) {
  const src = read('app', 'src', 'machine', f);
  assert.match(src, /from '\.\/Machine'/, `${f} is built from the Machine primitives`);
  assert.doesNotMatch(src, /EngineCockpitBoard|EvidenceStage|ConcurrentTurnTiles/, `${f} never pulls in an old board`);
}
assert.match(console_, /<OutboundBatchMachine/, 'the console renders the Outreach takeover');
pass('ML-06 the Outreach takeover and the Outbound pill stay Machine');

console.log(`machine-board-lock: ${passed}/6 passed`);
