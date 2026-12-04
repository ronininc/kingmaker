import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MissionRuntimeSessionStore, type MissionRuntimeSessionSnapshot } from '../../server/src/runtime/mission-runtime-session-store.js';

const root = mkdtempSync(join(tmpdir(), 'solomon-mission-runtime-'));
const storePath = join(root, 'mission-runtime.db');
const createdAt = new Date().toISOString();
const session: MissionRuntimeSessionSnapshot = {
  tenantId:'tenant-a',
  sessionId:'mission-durable-1',
  createdAt,
  updatedAt:createdAt,
  state:{ currentPhase:'executing_confirmed_action', goal:'Perform one governed action.' },
  eventLog:[{ eventId:'created', type:'plan_created', externalSideEffect:false }],
  narrationQueue:['Mission created.'],
};

try {
  const firstProcess = new MissionRuntimeSessionStore(storePath, 'process-one');
  const saved = firstProcess.create(session);
  assert.equal(saved.persistence?.mode, 'DURABLE_SQLITE');
  assert.equal(saved.persistence?.restoredFromStorage, false);

  const firstApproval = firstProcess.reserveApproval({
    tenantId:'tenant-a', sessionId:session.sessionId, approvalId:'approval-1', approvalEpoch:0,
    operation:'terminal:node-version', requestDigest:'digest-1',
  });
  assert.equal(firstApproval.allowed, true);
  firstProcess.completeApproval({
    tenantId:'tenant-a', sessionId:session.sessionId, approvalId:'approval-1',
    status:'COMPLETED', result:{ exitCode:0 },
  });
  firstProcess.close();

  // A distinct store instance simulates a process restart against the same DB.
  const restartedProcess = new MissionRuntimeSessionStore(storePath, 'process-two');
  const restored = restartedProcess.get('tenant-a', session.sessionId);
  assert.ok(restored);
  assert.equal(restored.persistence?.restoredFromStorage, true);
  assert.equal(restored.persistence?.freshApprovalRequiredAfterRestart, true);
  assert.equal(restored.persistence?.approvalReplayPrevented, true);
  assert.equal(restored.persistence?.approvalEpoch, 1);
  assert.equal(restored.state.currentPhase, 'waiting_for_approval');
  assert.equal(restored.state.resumeSafety.unfinishedExecutionWasStopped, true);
  assert.equal(restored.state.resumeSafety.priorApprovalsRemainConsumed, true);
  assert.equal(restored.state.resumeSafety.actionExecutedDuringRestore, false);
  assert.equal(restored.eventLog.filter((entry) => entry.type === 'voice_recovery_recorded').length, 1);

  const preparedBeforeRestart = restartedProcess.reserveApproval({
    tenantId:'tenant-a', sessionId:session.sessionId, approvalId:'prepared-before-restart', approvalEpoch:0,
    operation:'terminal:node-version', requestDigest:'digest-prepared',
  });
  assert.equal(preparedBeforeRestart.allowed, false);
  assert.equal(preparedBeforeRestart.reason, 'APPROVAL_EPOCH_STALE');

  // Restoring cannot consume or replay an old approval. It stays permanently
  // consumed even when the prior process completed before the restart.
  const replay = restartedProcess.reserveApproval({
    tenantId:'tenant-a', sessionId:session.sessionId, approvalId:'approval-1', approvalEpoch:1,
    operation:'terminal:node-version', requestDigest:'digest-1',
  });
  assert.equal(replay.allowed, false);
  assert.equal(replay.reason, 'APPROVAL_ALREADY_CONSUMED');
  assert.equal(replay.priorStatus, 'COMPLETED');

  // Reusing an approval id for a different action also fails closed.
  const changedRequestReplay = restartedProcess.reserveApproval({
    tenantId:'tenant-a', sessionId:session.sessionId, approvalId:'approval-1', approvalEpoch:1,
    operation:'terminal:git-version', requestDigest:'digest-2',
  });
  assert.equal(changedRequestReplay.allowed, false);
  assert.equal(changedRequestReplay.reason, 'APPROVAL_ID_REUSED_FOR_DIFFERENT_REQUEST');

  // Tenant identity is part of every lookup and receipt key.
  assert.equal(restartedProcess.get('tenant-b', session.sessionId), null);
  const wrongTenantApproval = restartedProcess.reserveApproval({
    tenantId:'tenant-b', sessionId:session.sessionId, approvalId:'approval-2', approvalEpoch:1,
    operation:'terminal:node-version', requestDigest:'digest-1',
  });
  assert.equal(wrongTenantApproval.reason, 'MISSION_SESSION_NOT_FOUND');

  // A fresh approval may proceed, and ordinary session mutations survive a
  // second restart without adding duplicate recovery events.
  assert.equal(restartedProcess.reserveApproval({
    tenantId:'tenant-a', sessionId:session.sessionId, approvalId:'approval-2', approvalEpoch:1,
    operation:'append-event', requestDigest:'digest-3',
  }).allowed, true);
  const updated = restartedProcess.update('tenant-a', session.sessionId, (snapshot) => ({
    ...snapshot,
    eventLog:[...snapshot.eventLog, { eventId:'durable-update', type:'visual_state_updated', externalSideEffect:false }],
  }));
  assert.ok(updated?.eventLog.some((entry) => entry.eventId === 'durable-update'));
  restartedProcess.completeApproval({
    tenantId:'tenant-a', sessionId:session.sessionId, approvalId:'approval-2', status:'NO_EFFECT',
  });
  restartedProcess.close();

  const thirdProcess = new MissionRuntimeSessionStore(storePath, 'process-three');
  const restoredAgain = thirdProcess.get('tenant-a', session.sessionId);
  assert.ok(restoredAgain?.eventLog.some((entry) => entry.eventId === 'durable-update'));
  assert.equal(restoredAgain?.persistence?.approvalEpoch, 2);
  assert.equal(restoredAgain?.eventLog.filter((entry) => entry.type === 'voice_recovery_recorded').length, 2);
  assert.equal(thirdProcess.reserveApproval({
    tenantId:'tenant-a', sessionId:session.sessionId, approvalId:'approval-2', approvalEpoch:2,
    operation:'append-event', requestDigest:'digest-3',
  }).reason, 'APPROVAL_ALREADY_CONSUMED');
  thirdProcess.close();

  console.log('mission runtime durability test passed');
} finally {
  rmSync(root, { recursive:true, force:true });
}
