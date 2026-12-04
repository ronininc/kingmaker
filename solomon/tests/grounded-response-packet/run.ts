import assert from 'node:assert/strict';
import express from '../../server/node_modules/express/index.js';
import { groundedResponseRouter } from '../../server/src/routes/grounded-response.js';
import {
  GROUNDED_RESPONSE_PACKET_SCHEMA_VERSION,
  GroundedResponseSequencer,
  buildGovernedSequence,
  validateGroundedResponsePacket,
  groundedPacketFromRuntimeTrace,
  newGroundedResponsePacket,
  type GroundedResponsePacket,
  type RenderCommit,
  type NarrationCue,
} from '../../server/src/runtime_orchestrator/grounded-response-packet.js';
import type { RuntimeExecutionTrace } from '../../server/src/runtime_orchestrator/runtime-model.js';

process.env.NODE_ENV = 'test';

// A two-commit packet: commit A renders a source + claim; commit B renders an
// unknown + contradiction + proof. Two cues, each depending on its own commit.
function samplePacket(): GroundedResponsePacket {
  const commitA: RenderCommit = {
    commitId: 'A',
    sequenceIndex: 0,
    nodes: [
      { nodeId: 'src1', kind: 'source', label: 'Filing', accessibleText: 'Source: Filing' },
      { nodeId: 'claim1', kind: 'claim', label: 'Revenue rose', accessibleText: 'Claim: Revenue rose' },
    ],
    edges: [{ edgeId: 'e1', from: 'claim1', to: 'src1', relation: 'derived_from' }],
  };
  const commitB: RenderCommit = {
    commitId: 'B',
    sequenceIndex: 1,
    nodes: [
      { nodeId: 'unk1', kind: 'unknown', label: 'Q4 margin', accessibleText: 'Unknown: Q4 margin' },
      { nodeId: 'con1', kind: 'contradiction', label: 'Two sources disagree', accessibleText: 'Contradiction' },
      { nodeId: 'proof1', kind: 'proof', label: 'Evidence packet', accessibleText: 'Proof gate', proofGateId: 'pkt-1' },
    ],
    edges: [{ edgeId: 'e2', from: 'con1', to: 'claim1', relation: 'contradicts' }],
  };
  const cue1: NarrationCue = {
    cueId: 'c1',
    sequenceIndex: 0,
    text: 'Revenue rose according to the filing.',
    requiresCommitIds: ['A'],
    highlight: { nodeIds: ['claim1', 'src1'], edgeIds: ['e1'], sourceIds: ['src1'], unknownIds: [], contradictionIds: [], proofGateIds: [] },
  };
  const cue2: NarrationCue = {
    cueId: 'c2',
    sequenceIndex: 1,
    text: 'But the Q4 margin is unknown and two sources contradict, gated by proof.',
    requiresCommitIds: ['B'],
    highlight: { nodeIds: ['unk1', 'con1', 'proof1'], edgeIds: ['e2'], sourceIds: [], unknownIds: ['unk1'], contradictionIds: ['con1'], proofGateIds: ['proof1'] },
  };
  return newGroundedResponsePacket({ sessionId: 's1', tenantId: 'tenant-a', renderPlan: [commitA, commitB], narrationPlan: [cue1, cue2] });
}

function validationTests() {
  const packet = samplePacket();
  assert.equal(packet.schemaVersion, GROUNDED_RESPONSE_PACKET_SCHEMA_VERSION);
  assert.equal(validateGroundedResponsePacket(packet).valid, true, 'well-formed packet validates');

  // Dangling required commit => invalid (fail-closed).
  const bad1 = structuredClone(packet);
  bad1.narrationPlan[0].requiresCommitIds = ['NOPE'];
  const v1 = validateGroundedResponsePacket(bad1);
  assert.equal(v1.valid, false);
  assert.ok(v1.errors.some((e) => e.includes('unknown commit')));

  // Highlighting a node from a commit the cue does not require => invalid. This
  // is what makes "speak only after render commits" enforceable, not cosmetic.
  const bad2 = structuredClone(packet);
  bad2.narrationPlan[0].highlight.nodeIds.push('unk1'); // unk1 is in commit B, cue requires only A
  const v2 = validateGroundedResponsePacket(bad2);
  assert.equal(v2.valid, false);
  assert.ok(v2.errors.some((e) => e.includes('does not require that commit')));

  // Miscategorised highlight (a claim node listed as a source) => invalid.
  const bad3 = structuredClone(packet);
  bad3.narrationPlan[0].highlight.sourceIds = ['claim1'];
  const v3 = validateGroundedResponsePacket(bad3);
  assert.equal(v3.valid, false);
  assert.ok(v3.errors.some((e) => e.includes('is not a source node')));

  // All five North Star node kinds are present in a valid packet.
  const kinds = new Set(packet.renderPlan.flatMap((c) => c.nodes.map((n) => n.kind)));
  for (const k of ['source', 'claim', 'unknown', 'contradiction', 'proof']) assert.ok(kinds.has(k as any), `node kind ${k} present`);

  console.log('  validation: fail-closed on dangling/miscommitted/miscategorised references passed');
}

function sequencerInvariant() {
  const packet = samplePacket();
  const seq = new GroundedResponseSequencer(packet);
  assert.equal(seq.valid, true);

  // THE core invariant: a cue cannot speak before its render commits.
  const before = seq.attemptSpeak('c1');
  assert.equal(before.allowed, false);
  assert.equal(before.reason, 'BLOCKED_RENDER_NOT_COMMITTED');
  assert.deepEqual(before.missingCommitIds, ['A']);
  assert.throws(() => seq.beginSpeak('c1'), /cannot speak: BLOCKED_RENDER_NOT_COMMITTED/);

  // c2 also blocked until B commits (even if A commits).
  seq.commitRender('A');
  assert.equal(seq.attemptSpeak('c1').allowed, true, 'c1 speakable once A commits');
  assert.equal(seq.attemptSpeak('c2').reason, 'BLOCKED_RENDER_NOT_COMMITTED', 'c2 still blocked until B');
  assert.equal(seq.nextSpeakableCue()?.cueId, 'c1');

  // Speak c1, then it cannot be spoken again.
  const hl = seq.beginSpeak('c1');
  assert.deepEqual(hl.sourceIds, ['src1']);
  assert.equal(seq.speaking, 'c1');
  seq.completeSpeak('c1');
  assert.equal(seq.attemptSpeak('c1').reason, 'BLOCKED_ALREADY_SPOKEN');

  // Commit B, now c2 speaks and highlights the contradiction/unknown/proof.
  seq.commitRender('B');
  const hl2 = seq.beginSpeak('c2');
  assert.deepEqual(hl2.contradictionIds, ['con1']);
  assert.deepEqual(hl2.unknownIds, ['unk1']);
  assert.deepEqual(hl2.proofGateIds, ['proof1']);
  seq.completeSpeak('c2');
  assert.equal(seq.nextSpeakableCue(), null, 'all cues spoken');

  console.log('  sequencer: speak-before-render is BLOCKED; render-then-speak highlights exact evidence passed');
}

function bargeInPreservesEvidence() {
  const packet = samplePacket();
  const seq = new GroundedResponseSequencer(packet);
  seq.commitRender('A');
  seq.beginSpeak('c1');
  assert.equal(seq.speaking, 'c1');

  // Barge-in mid-utterance.
  const preserved = seq.bargeIn();
  assert.equal(seq.speaking, null, 'barge-in stops speech');
  assert.equal(preserved.bargedIn, true);
  // Evidence + mission preserved: committed render A and its nodes survive.
  assert.deepEqual(preserved.committedCommitIds, ['A']);
  assert.ok(preserved.evidenceNodeIds.includes('src1') && preserved.evidenceNodeIds.includes('claim1'), 'committed evidence preserved');
  assert.ok(preserved.remainingCueIds.includes('c2'), 'remaining plan preserved');

  // While barged, nothing new speaks.
  assert.equal(seq.attemptSpeak('c1').reason, 'BLOCKED_BARGED_IN');

  // Resume restores narration ability without losing evidence.
  seq.resume();
  assert.equal(seq.attemptSpeak('c1').allowed, true, 'resume restores narration; evidence intact');
  console.log('  barge-in: stops speech, preserves committed evidence + remaining plan passed');
}

function governedSequenceOrdering() {
  const steps = buildGovernedSequence(samplePacket());
  // Every 'speak' step must be preceded by all of its afterCommits render_commit steps.
  const emitted = new Set<string>();
  for (const step of steps) {
    if (step.type === 'render_commit') emitted.add(step.commitId);
    else {
      for (const c of step.afterCommits) assert.ok(emitted.has(c), `cue ${step.cueId} spoke before commit ${c}`);
    }
  }
  // Order sanity: render A, speak c1, render B, speak c2.
  assert.deepEqual(steps.map((s) => (s.type === 'render_commit' ? `R:${s.commitId}` : `S:${s.cueId}`)), ['R:A', 'S:c1', 'R:B', 'S:c2']);
  console.log('  governed sequence: render-commit strictly precedes each dependent speak passed');
}

function adapterFromTrace() {
  const trace: RuntimeExecutionTrace = {
    trace_id: 't1',
    session_id: 's1',
    request: { tenantId: 'tenant-a', userId: 'u1', input: 'q', inputMode: 'voice' },
    events: [],
    workspace_updates: [
      { update_id: 'w1', session_id: 's1', active_stage: 'workspace_updated', discovered_sources: ['Filing 10-K'], retrieval_failures: [], fallback_sources: [], twins_created: [], anchors_created: [], observations_extracted: ['Revenue rose 12%'], conflicts_detected: [], unknowns_detected: ['Q4 margin unclear'], evidence_packet_id: 'pkt-1' },
    ],
    narration_segments: [
      { segment_id: 'n1', text: 'Revenue rose 12%.', related_claim_ids: [], related_observation_ids: ['Revenue rose 12%'], highlight_event: 'anchor_highlight_requested', sequence_index: 0 },
    ],
    digital_twin_ids: [],
    anchor_ids: [],
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const packet = groundedPacketFromRuntimeTrace(trace);
  const v = validateGroundedResponsePacket(packet);
  assert.equal(v.valid, true, `adapter packet must validate: ${v.errors.join('; ')}`);
  // Evidence edges are populated from the workspace_update (not left empty) and
  // are valid (validateGroundedResponsePacket already checked endpoints above).
  const allEdges = packet.renderPlan.flatMap((c) => c.edges);
  assert.ok(allEdges.length > 0, 'adapter emits evidence edges');
  const rel = (r: string) => allEdges.filter((e) => e.relation === r);
  assert.ok(rel('supports').length >= 1, 'claim -> source supports edge emitted');
  assert.ok(rel('depends_on').length >= 1, 'unknown -> source depends_on edge emitted');
  assert.ok(rel('gated_by').length >= 1, 'claim -> proof gated_by edge emitted');
  // Every edge endpoint resolves to a rendered node, and edge ids are unique.
  const nodeIds = new Set(packet.renderPlan.flatMap((c) => c.nodes.map((n) => n.nodeId)));
  const seenEdgeIds = new Set<string>();
  for (const e of allEdges) {
    assert.ok(nodeIds.has(e.from) && nodeIds.has(e.to), `edge ${e.edgeId} connects rendered nodes`);
    assert.ok(!seenEdgeIds.has(e.edgeId), `edge id ${e.edgeId} is unique`);
    seenEdgeIds.add(e.edgeId);
  }
  // A contradiction in the trace yields a 'contradicts' edge to the claim.
  const trace2: RuntimeExecutionTrace = {
    trace_id: 't3', session_id: 's3',
    request: { tenantId: 'tenant-a', userId: 'u', input: 'q', inputMode: 'chat' },
    events: [],
    workspace_updates: [
      { update_id: 'w1', session_id: 's3', active_stage: 'workspace_updated', discovered_sources: ['SrcX'], retrieval_failures: [], fallback_sources: [], twins_created: [], anchors_created: [], observations_extracted: ['Claim Y'], conflicts_detected: ['Conflict Z'], unknowns_detected: [], evidence_packet_id: 'pkt-3' },
    ],
    narration_segments: [{ segment_id: 'n1', text: 'Claim Y.', related_claim_ids: [], related_observation_ids: ['Claim Y'], highlight_event: 'anchor_highlight_requested', sequence_index: 0 }],
    digital_twin_ids: [], anchor_ids: [], created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  };
  const packet2 = groundedPacketFromRuntimeTrace(trace2);
  assert.equal(validateGroundedResponsePacket(packet2).valid, true, 'contradiction packet validates');
  assert.ok(packet2.renderPlan.flatMap((c) => c.edges).some((e) => e.relation === 'contradicts'), 'contradiction -> claim contradicts edge emitted');
  // Its narration cue surfaces the contradiction node in the correctly-typed key.
  const cue2 = packet2.narrationPlan[0];
  const nodeKind2 = new Map(packet2.renderPlan.flatMap((c) => c.nodes.map((n) => [n.nodeId, n.kind] as const)));
  assert.ok(cue2.highlight.contradictionIds.length >= 1 && cue2.highlight.contradictionIds.every((id) => nodeKind2.get(id) === 'contradiction'), 'contradictionIds populated and typed');
  // The narration cue must require the commit that rendered its highlighted claim.
  const cue = packet.narrationPlan[0];
  assert.equal(cue.highlight.nodeIds.length, 1, 'cue highlights the claim it speaks');
  assert.equal(cue.requiresCommitIds.length, 1, 'cue requires the commit that rendered that claim');
  // Typed highlight targets are populated (not left empty) and correctly typed:
  // the source + edges connecting to the highlighted claim, plus the unknown and
  // proof rendered in the same required commit (trace w1 has no contradiction).
  const claimNodeId = cue.highlight.nodeIds[0];
  const nodeKind = new Map(packet.renderPlan.flatMap((c) => c.nodes.map((n) => [n.nodeId, n.kind] as const)));
  assert.ok(cue.highlight.sourceIds.length >= 1, 'cue populates sourceIds');
  assert.ok(cue.highlight.sourceIds.every((id) => nodeKind.get(id) === 'source'), 'sourceIds are source nodes');
  assert.ok(cue.highlight.unknownIds.length >= 1 && cue.highlight.unknownIds.every((id) => nodeKind.get(id) === 'unknown'), 'unknownIds populated and typed');
  assert.ok(cue.highlight.proofGateIds.length >= 1 && cue.highlight.proofGateIds.every((id) => nodeKind.get(id) === 'proof'), 'proofGateIds populated and typed');
  assert.equal(cue.highlight.contradictionIds.length, 0, 'no contradiction in this trace so contradictionIds is empty');
  // Every highlighted edge is a real edge that connects to the highlighted claim.
  const edgeById = new Map(packet.renderPlan.flatMap((c) => c.edges).map((e) => [e.edgeId, e] as const));
  assert.ok(cue.highlight.edgeIds.length >= 1, 'cue populates edgeIds');
  for (const eid of cue.highlight.edgeIds) {
    const e = edgeById.get(eid);
    assert.ok(e, `highlighted edge ${eid} exists`);
    assert.ok(e!.from === claimNodeId || e!.to === claimNodeId, `edge ${eid} connects to the highlighted claim`);
  }
  // The sequence built from a real trace still obeys the invariant.
  const steps = buildGovernedSequence(packet);
  const firstSpeak = steps.findIndex((s) => s.type === 'speak');
  const claimCommit = cue.requiresCommitIds[0];
  const commitStep = steps.findIndex((s) => s.type === 'render_commit' && s.commitId === claimCommit);
  assert.ok(commitStep >= 0 && commitStep < firstSpeak, 'trace-derived render precedes its narration');
  console.log('  adapter: RuntimeExecutionTrace -> valid packet obeying render-before-speak passed');
}

// --- Route smoke -------------------------------------------------------------
const app = express();
app.use('/api/grounded-response', express.json({ limit: '4mb' }), groundedResponseRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as any).port}/api/grounded-response`;

async function post(p: string, body: any) {
  const res = await fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(res.status, 200);
  return (await res.json()) as any;
}

async function routeSmoke() {
  const trace: RuntimeExecutionTrace = {
    trace_id: 't2', session_id: 's2',
    request: { tenantId: 'tenant-a', userId: 'u', input: 'q', inputMode: 'chat' },
    events: [],
    workspace_updates: [
      { update_id: 'w1', session_id: 's2', active_stage: 'workspace_updated', discovered_sources: ['SrcX'], retrieval_failures: [], fallback_sources: [], twins_created: [], anchors_created: [], observations_extracted: ['Claim Y'], conflicts_detected: ['Conflict Z'], unknowns_detected: [], evidence_packet_id: 'pkt-2' },
    ],
    narration_segments: [{ segment_id: 'n1', text: 'Claim Y holds.', related_claim_ids: [], related_observation_ids: ['Claim Y'], highlight_event: 'anchor_highlight_requested', sequence_index: 0 }],
    digital_twin_ids: [], anchor_ids: [], created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  };
  const built = (await post('/build', { trace })).data;
  assert.equal(built.validation.valid, true, `route build must validate: ${JSON.stringify(built.validation.errors)}`);
  assert.equal(built.packet.schemaVersion, GROUNDED_RESPONSE_PACKET_SCHEMA_VERSION);
  // Sequence returned has render_commit before speak.
  const types = built.sequence.map((s: any) => s.type);
  assert.equal(types[0], 'render_commit');
  assert.ok(types.includes('speak'));

  // A tampered packet with a dangling commit fails validation over the wire.
  const tampered = structuredClone(built.packet);
  tampered.narrationPlan[0].requiresCommitIds = ['GHOST'];
  const validated = (await post('/validate', { packet: tampered })).data;
  assert.equal(validated.valid, false, 'route validate is fail-closed');
  console.log('  route: /build validates + sequences, /validate is fail-closed passed');
}

async function main() {
  validationTests();
  sequencerInvariant();
  bargeInPreservesEvidence();
  governedSequenceOrdering();
  adapterFromTrace();
  await routeSmoke();
  console.log('grounded-response-packet test passed');
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => server.close());
