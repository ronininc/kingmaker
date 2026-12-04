// GroundedResponsePacket proof.
//
// Behaviour-backed: runs the real sequencer/validator/adapter test (which proves
// speak-before-render is BLOCKED and barge-in preserves evidence), then scans the
// source for the required contract and false-positive guards.

import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const assert = (c, m) => { if (!c) throw new Error(m); };

const files = [
  'server/src/runtime_orchestrator/grounded-response-packet.ts',
  'server/src/routes/grounded-response.ts',
  'server/src/index.ts',
  'tests/grounded-response-packet/run.ts',
  'package.json',
];
for (const f of files) assert(existsSync(f), `missing ${f}`);

// PRIMARY EVIDENCE — run the executable test.
const run = spawnSync(
  'node',
  ['--experimental-sqlite', './server/node_modules/tsx/dist/cli.mjs', 'tests/grounded-response-packet/run.ts'],
  { encoding: 'utf8' },
);
const out = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
assert(run.status === 0, `grounded-response-packet test failed (exit ${run.status}):\n${out}`);
assert(out.includes('grounded-response-packet test passed'), `test did not pass:\n${out}`);
assert(out.includes('speak-before-render is BLOCKED'), 'render-before-speak invariant marker missing from test output');
assert(out.includes('preserves committed evidence'), 'barge-in preservation marker missing from test output');

// Source contract markers.
const module = readFileSync('server/src/runtime_orchestrator/grounded-response-packet.ts', 'utf8');
for (const marker of [
  'grounded-response-packet-v1', 'renderPlan', 'narrationPlan', 'RenderCommit', 'NarrationCue',
  'requiresCommitIds', 'BLOCKED_RENDER_NOT_COMMITTED', 'bargeIn', 'validateGroundedResponsePacket',
  'buildGovernedSequence', 'groundedPacketFromRuntimeTrace', 'PreservedState',
]) assert(module.includes(marker), `missing marker ${marker}`);
for (const kind of ["'source'", "'claim'", "'unknown'", "'contradiction'", "'proof'"]) {
  assert(module.includes(kind), `missing node kind ${kind}`);
}

// Negative guard: attemptSpeak must actually gate on committed renders, not
// unconditionally allow. The blocked branch must return before the OK branch.
assert(
  /missing\.length > 0\)\s*return blocked\('BLOCKED_RENDER_NOT_COMMITTED'/.test(module),
  'attemptSpeak must block when required commits are not yet committed',
);
assert(!module.includes('allowed: true, reason: \'OK\', cueId, highlight: cue.highlight, missingCommitIds: [] };\n    // always'),
  'no unconditional-allow shortcut');

console.log('GROUNDED_RESPONSE_PACKET_PROOF PASS');
