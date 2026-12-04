import assert from 'node:assert/strict';
import express from '../../server/node_modules/express/index.js';
import { groundedGodotRouter } from '../../server/src/routes/grounded-godot.js';
import {
  groundedPacketToGodotRenderRequest,
  buildRenderCommitAcks,
  selectEvidenceRenderer,
  acceptRenderAck,
  renderGroundedPacket,
} from '../../server/src/runtime_orchestrator/grounded-godot-bridge.js';
import { validateRenderRequest } from '../../server/src/runtime/godot/godot-contract.js';
import { newGroundedResponsePacket, type GroundedResponsePacket } from '../../server/src/runtime_orchestrator/grounded-response-packet.js';

process.env.NODE_ENV = 'test';

function packet(): GroundedResponsePacket {
  return newGroundedResponsePacket({
    sessionId: 's', tenantId: 'tenant-a',
    renderPlan: [
      { commitId: 'A', sequenceIndex: 0, nodes: [
        { nodeId: 'src1', kind: 'source', label: 'Filing', accessibleText: 'Source: Filing' },
        { nodeId: 'claim1', kind: 'claim', label: 'Revenue rose', accessibleText: 'Claim: Revenue rose' },
      ], edges: [{ edgeId: 'e1', from: 'claim1', to: 'src1', relation: 'derived_from' }] },
      { commitId: 'B', sequenceIndex: 1, nodes: [
        { nodeId: 'unk1', kind: 'unknown', label: 'Q4 margin', accessibleText: 'Unknown: Q4 margin' },
        { nodeId: 'con1', kind: 'contradiction', label: 'Sources disagree', accessibleText: 'Contradiction' },
        { nodeId: 'proof1', kind: 'proof', label: 'Evidence packet', accessibleText: 'Proof gate', proofGateId: 'pkt-1' },
      ], edges: [{ edgeId: 'e2', from: 'con1', to: 'claim1', relation: 'contradicts' }] },
    ],
    narrationPlan: [],
  });
}

const opts = { missionId: 'mission-7', responseId: 'resp-7', requestedAt: new Date('2026-07-14T00:00:00Z').toISOString(), committedAt: new Date('2026-07-14T00:00:01Z').toISOString() };

function validatedRenderCommands() {
  const built = groundedPacketToGodotRenderRequest(packet(), opts);
  assert.equal(built.validation.ok, true, `render request must validate: ${built.validation.errors.join('; ')}`);
  // Independently re-validate against the strict Godot contract.
  assert.equal(validateRenderRequest(built.request).ok, true);
  // All five grounded node kinds are present as render commands.
  const kinds = new Set(built.nodes.map((n) => n.kind));
  for (const k of ['source', 'claim', 'unknown', 'contradiction', 'proof']) assert.ok(kinds.has(k as any), `render command for ${k}`);
  // Support + contradiction edges are present.
  const edgeKinds = new Set(built.edges.map((e) => e.kind));
  assert.ok(edgeKinds.has('support') && edgeKinds.has('contradiction'), 'support + contradiction edges');
  // Godot is render-only: network DENIED, no provider token.
  assert.equal(built.request.governance.networkAccess, 'DENIED');
  assert.equal(built.request.governance.providerTokenRequired, false);
  // The contradiction object carries conflictState 'conflicts'.
  const con = built.request.objects.find((o) => o.objectId === 'con1');
  assert.equal(con?.conflictState, 'conflicts');
  // Truth treatments are derived: source=supported, unknown=unknown,
  // contradiction=disputed, proof=pending, and the claim disputed by a
  // contradiction edge is disputed.
  const truth = Object.fromEntries(built.nodes.map((n) => [n.objectId, n.truthState]));
  assert.equal(truth.src1, 'supported');
  assert.equal(truth.unk1, 'unknown');
  assert.equal(truth.con1, 'disputed');
  assert.equal(truth.proof1, 'pending');
  assert.equal(truth.claim1, 'disputed', 'a claim with an incoming contradiction edge is disputed');
  console.log('  render commands: 5 node kinds + support/contradiction edges + truth treatments; validated; network DENIED passed');
}

function acksTiedToIds() {
  const acks = buildRenderCommitAcks(packet(), { missionId: opts.missionId, responseId: opts.responseId, renderId: 'render-1', renderer: 'godot', committedAt: opts.committedAt });
  assert.equal(acks.length, 2, 'one ack per render commit');
  // Monotonic sequence.
  assert.deepEqual(acks.map((a) => a.sequence), [0, 1]);
  // Full ack contract: renderId, status, timestamp, renderer, tied to IDs.
  assert.ok(acks.every((a) => a.missionId === 'mission-7' && a.responseId === 'resp-7' && a.renderId === 'render-1'));
  assert.ok(acks.every((a) => a.status === 'COMMITTED' && a.renderer === 'godot' && a.timestamp === opts.committedAt));
  assert.deepEqual(acks[0].evidenceIds, ['src1', 'claim1']);
  assert.deepEqual(acks[1].evidenceIds, ['unk1', 'con1', 'proof1']);
  // Fallback acks carry FALLBACK_COMMITTED status.
  const fb = buildRenderCommitAcks(packet(), { missionId: opts.missionId, responseId: opts.responseId, renderId: 'render-1', renderer: 'app-canvas', committedAt: opts.committedAt });
  assert.ok(fb.every((a) => a.status === 'FALLBACK_COMMITTED'));
  console.log('  acks: renderId/status/timestamp + monotonic sequence + mission/response/evidence IDs passed');
}

function staleAndOutOfOrderRejection() {
  const acks = buildRenderCommitAcks(packet(), { missionId: opts.missionId, responseId: opts.responseId, renderId: 'render-1', renderer: 'godot', committedAt: opts.committedAt });
  const state = { missionId: 'mission-7', responseId: 'resp-7', lastSequence: -1, seenCommitIds: new Set<string>() };
  // In-order acks accepted, advancing the sequence + recording commitIds.
  assert.equal(acceptRenderAck(acks[0], state).accepted, true);
  state.lastSequence = 0; state.seenCommitIds.add(acks[0].commitId);
  assert.equal(acceptRenderAck(acks[1], state).accepted, true);
  state.lastSequence = 1; state.seenCommitIds.add(acks[1].commitId);
  // Duplicate (same commitId already seen) is rejected.
  assert.equal(acceptRenderAck(acks[0], state).reason, 'DUPLICATE');
  // Out-of-order / stale (fresh commit but sequence <= last) is rejected.
  assert.equal(acceptRenderAck({ ...acks[0], commitId: 'A-dup', sequence: 0 }, state).reason, 'STALE_SEQUENCE');
  // Wrong response + wrong mission are rejected.
  assert.equal(acceptRenderAck({ ...acks[0], commitId: 'X', responseId: 'resp-OTHER' }, state).reason, 'WRONG_RESPONSE');
  assert.equal(acceptRenderAck({ ...acks[0], commitId: 'Y', missionId: 'mission-OTHER' }, state).reason, 'WRONG_MISSION');
  console.log('  sequence: stale + duplicate + out-of-order + wrong-response + wrong-mission acks rejected passed');
}

function rendererSelectionAndFallback() {
  assert.equal(selectEvidenceRenderer('COMPLETED'), 'godot');
  for (const s of ['BLOCKED', 'DEGRADED', 'FAILED', 'TIMED_OUT', 'UNAVAILABLE', 'REJECTED'] as const) {
    assert.equal(selectEvidenceRenderer(s), 'app-canvas', `${s} -> app-canvas fallback`);
  }
  console.log('  renderer: COMPLETED -> godot; every other status -> app-canvas fallback passed');
}

async function renderWithInjectedGodot() {
  // Godot COMPLETED -> godot renderer, acks tagged godot.
  const ok = await renderGroundedPacket(packet(), opts, async () => 'COMPLETED');
  assert.equal(ok.renderer, 'godot');
  assert.equal(ok.fallbackUsed, false);
  assert.ok(ok.acks.every((a) => a.renderer === 'godot'));

  // Godot BLOCKED -> app-canvas fallback, evidence preserved, acks tagged app-canvas.
  const blocked = await renderGroundedPacket(packet(), opts, async () => 'BLOCKED');
  assert.equal(blocked.renderer, 'app-canvas');
  assert.equal(blocked.fallbackUsed, true);
  assert.ok(blocked.acks.every((a) => a.renderer === 'app-canvas'));
  assert.match(blocked.disclosure, /No evidence was lost/);

  // Godot throws (crash/timeout) -> app-canvas fallback.
  const crashed = await renderGroundedPacket(packet(), opts, async () => { throw new Error('godot crashed'); });
  assert.equal(crashed.renderer, 'app-canvas');
  assert.equal(crashed.godotStatus, 'FAILED');
  console.log('  render+fallback: Godot COMPLETED -> godot; BLOCKED/crash -> app-canvas, evidence preserved passed');
}

async function routeRealGodot() {
  const app = express();
  app.use('/api/grounded-godot', express.json({ limit: '4mb' }), groundedGodotRouter);
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${(server.address() as any).port}/api/grounded-godot`;
    const built = await (await fetch(`${base}/build`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ packet: packet(), missionId: 'm', responseId: 'r' }) })).json();
    assert.equal(built.ok, true);
    assert.equal(built.data.validation.ok, true, `route build validates: ${JSON.stringify(built.data.validation.errors)}`);
    // Real render: Godot is GPU-less here, so this exercises the fallback path.
    const rendered = await (await fetch(`${base}/render`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ packet: packet(), missionId: 'm', responseId: 'r' }) })).json();
    assert.equal(rendered.ok, true);
    assert.ok(['godot', 'app-canvas'].includes(rendered.data.renderer));
    assert.ok(Array.isArray(rendered.data.acks) && rendered.data.acks.length === 2);
    console.log(`  route: real Godot execute -> renderer=${rendered.data.renderer} (${rendered.data.godotStatus}), ${rendered.data.acks.length} acks [honest]`);
  } finally {
    server.close();
  }
}

async function main() {
  validatedRenderCommands();
  acksTiedToIds();
  staleAndOutOfOrderRejection();
  rendererSelectionAndFallback();
  await renderWithInjectedGodot();
  await routeRealGodot();
  console.log('grounded-godot-bridge test passed');
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
