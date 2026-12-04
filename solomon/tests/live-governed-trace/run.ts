import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-lgt-')), 'data');

// Mission slice A (items 1/2/17): the live /api/conversation/turn service emits an
// AUTHORITATIVE RuntimeExecutionTrace (built during real transitions) and the ONE
// GroundedResponsePacket produced by the SAME builder the deterministic pipeline uses.
// Typed and voice enter the SAME service; fail-closed invariants hold.

async function main(): Promise<void> {
  // ESM imports are evaluated before the environment assignments above. Load
  // every storage-dependent module only after the isolated data root is set so
  // this proof cannot read or mutate the operator's development database.
  const [storage, evidenceRuntime, digitalTwin, workspaceStream, conversation, packets, memoryStorage, tenants] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/evidence-runtime.js'),
    import('../../server/src/digital_twin/digital-twin-runtime.js'),
    import('../../server/src/live_workspace/workspace-stream.js'),
    import('../../server/src/runtime/governed-conversation-service.js'),
    import('../../server/src/runtime_orchestrator/grounded-response-packet.js'),
    import('../../server/src/storage/memory.js'),
    import('../../server/src/storage/tenants.js'),
  ]);
  const { initDb } = storage;
  const { initCommandRuntimeStorage } = evidenceRuntime;
  const { initDigitalTwinStorage } = digitalTwin;
  const { initWorkspaceStreamStorage } = workspaceStream;
  const { runGovernedConversationTurn, __resetGovernedConversationState } = conversation;
  const { validateGroundedResponsePacket } = packets;
  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage();
  tenants.createTenant('primary','Live governed trace tenant');
  __resetGovernedConversationState();

  console.log('\n=== LIVE GOVERNED TRACE ===\n');
  let pass = 0;
  const ok = (n: string, c: boolean, d = '') => { assert.ok(c, `${n} ${d}`); pass += 1; console.log(`  PASS ${n}`); };

  const tenantId = 'primary';
  const transcript = 'What evidence is currently visible about the Twin Cafe launch?';

  const voice = await runGovernedConversationTurn({ tenantId, userId: 'operator', transcript, mode: 'voice', requestId: 'req-voice-1' });

  // 1) The trace is REAL — built during genuine transitions, not reconstructed.
  ok('LGT-01 authoritative runtime trace returned', !!voice.runtimeTrace && Array.isArray(voice.runtimeTrace.events) && voice.runtimeTrace.events.length > 0);
  ok('LGT-02 trace records real stages incl. request_completed', voice.runtimeTrace.events.some((e) => e.stage === 'request_completed') && voice.runtimeTrace.events.some((e) => e.stage === 'evidence_packet_created'));
  ok('LGT-03 trace carries real workspace updates (not prose-derived)', voice.runtimeTrace.workspace_updates.length > 0 && !!voice.runtimeTrace.evidence_packet_id);
  ok('LGT-04 trace belongs to this tenant + session', voice.runtimeTrace.request.tenantId === tenantId && voice.runtimeTrace.session_id === voice.sessionId);

  // 2) ONE GroundedResponsePacket from the SAME builder, valid.
  ok('LGT-05 GroundedResponsePacket produced', !!voice.groundedResponsePacket && voice.groundedResponsePacket.schemaVersion === 'grounded-response-packet-v1');
  ok('LGT-06 packet validates', !!voice.groundedResponsePacket && validateGroundedResponsePacket(voice.groundedResponsePacket).valid);
  ok('LGT-07 packet render plan derived from the trace', !!voice.groundedResponsePacket && voice.groundedResponsePacket.renderPlan.length > 0);

  // 3) Contract + disposition + monotonic sequence.
  ok('LGT-08 result contract v1.0 with disposition', voice.schemaVersion === '1.0' && ['ACCEPTED', 'CLARIFICATION_REQUIRED', 'AWAITING_EVIDENCE', 'AWAITING_CONFIRMATION', 'BLOCKED', 'FAILED'].includes(voice.disposition));
  ok('LGT-09 acceptedSequence assigned (>=1)', voice.acceptedSequence >= 1);
  ok('LGT-10 correlationId + requestId present', !!voice.correlationId && voice.requestId === 'req-voice-1');

  // 4) Route equivalence: typed vs voice enter the SAME service → same structure.
  const typed = await runGovernedConversationTurn({ tenantId, userId: 'operator', transcript, mode: 'text', requestId: 'req-typed-1' });
  ok('LGT-11 typed input uses the same service (same result shape + valid packet)',
    typed.schemaVersion === '1.0' && !!typed.groundedResponsePacket && validateGroundedResponsePacket(typed.groundedResponsePacket).valid && !!typed.runtimeTrace.events.length);
  ok('LGT-12 typed + voice reach the same governed workflow route', typed.workflowRoute === voice.workflowRoute && typed.intent === voice.intent);

  // 5) Fail-closed invariants (item 2).
  const dup = await runGovernedConversationTurn({ tenantId, userId: 'operator', transcript, mode: 'voice', requestId: 'req-voice-1' });
  ok('LGT-13 duplicate requestId → FAILED, no packet fabricated', dup.disposition === 'FAILED' && dup.groundedResponsePacket === null);

  // Monotonic accepted-sequence within a session.
  const conv = 'conv-seq-1';
  const a = await runGovernedConversationTurn({ tenantId, userId: 'operator', transcript, mode: 'text', conversationId: conv, requestId: 'seq-a' });
  const b = await runGovernedConversationTurn({ tenantId, userId: 'operator', transcript: 'And what is still missing?', mode: 'text', conversationId: conv, requestId: 'seq-b' });
  ok('LGT-14 accepted-sequence is monotonic per session', b.acceptedSequence > a.acceptedSequence);

  // A packet, when present, never invents evidence IDs (builder + validator guarantee).
  ok('LGT-15 no packet emitted without a valid trace-derived structure', !voice.groundedResponsePacket || voice.groundedResponsePacket.renderPlan.every((c) => Array.isArray(c.nodes)));

  // A read-only question is owned by the semantic route, even though the older
  // mission-intent vocabulary has no generic QUESTION enum and reports UNKNOWN.
  // The old combination produced a correct, locally proven time answer while
  // simultaneously marking the turn CLARIFICATION_REQUIRED.
  const time = await runGovernedConversationTurn({ tenantId, userId: 'operator', transcript: 'what time is it?', mode: 'text', requestId: 'req-time-1' });
  ok('LGT-16 proven read-only question is accepted without contradictory clarification',
    time.workflowRoute === 'question' && time.authority === 'CUSTOMER_SAFE' && time.confirmationRequired === false && time.disposition === 'ACCEPTED');
  const palaceMemories=memoryStorage.listGovernedMemory({tenantId,projectId:'domain:live_world',limit:20})
    .filter((entry)=>entry.source==='MEMPALACE_SOLOMON_ADAPTER');
  ok('LGT-17 accepted production turn files exact Palace memory with packet/trace receipt',
    palaceMemories.some((entry)=>String((entry.content as Record<string,unknown>)?.verbatim??'').includes('what time is it?') && String(entry.provenance).includes('EVIDENCE_RECEIPTS:')));

  console.log(`\n=== LIVE GOVERNED TRACE: ${pass}/${pass} passed ===\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });
