#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main() {
  initMetaGovernanceTestRuntime('solomon-interaction-surveillance-');
  await bootstrapMetaGovernanceStorage();
  const runtime = await import('../../server/src/runtime/interaction-surveillance.js');
  const communication = await import('../../server/src/runtime/personality/communication-style-profile.js');
  const { getGovernanceStorage } = await import('../../server/src/storage/db.js');
  runtime.initInteractionSurveillance();

  const session = runtime.startInteractionSession({ tenantId:'primary', subjectUserId:'speaker-1', operatorUserId:'owner', twinId:'person-twin-1' });
  assert.equal(session.state, 'ACTIVE');
  assert.equal(session.retentionMode, 'LOCAL_ENCRYPTED');

  const privateObservation = 'speaker leans forward and says the inventory count changed to 42';
  const receipt = runtime.recordInteractionObservation({ tenantId:'primary', sessionId:session.sessionId, modality:'NONVERBAL_SIGNAL', task:'capture task-relevant operating update', relevance:0.94, payload:{ observation:privateObservation, operational:true } });
  assert.equal(receipt.localOnly, true);
  assert.equal(receipt.sealed, true);

  const rawRows = getGovernanceStorage().read('interactionSurveillance.proof', (db) => db.prepare('SELECT * FROM sealed_secrets WHERE scope=?').all(`interaction/primary/${session.sessionId}`));
  assert.equal(JSON.stringify(rawRows).includes(privateObservation), false, 'plaintext interaction context must not be stored in SQL rows');
  const exported = runtime.exportInteractionSession('primary', session.sessionId);
  assert.equal(exported.observations.length, 1);
  assert.equal((exported.observations[0]!.payload as any).observation, privateObservation);
  const relevant = runtime.retrieveRelevantInteractionContext({ tenantId:'primary', subjectUserId:'speaker-1', task:'review the inventory count update' });
  assert.equal(relevant.length, 1, 'task-relevant retained interaction context must be reusable after storage');
  assert.equal(relevant[0]!.summary, privateObservation);
  assert.equal(JSON.stringify(relevant).includes('sealedSecretId'), false, 'retrieval must expose derived context, never sealed storage handles or raw media');
  assert.equal(runtime.retrieveRelevantInteractionContext({ tenantId:'primary', subjectUserId:'speaker-1', task:'show the weather map' }).length, 0, 'unrelated interaction surveillance must not ride into a different task');
  assert.equal(runtime.retrieveRelevantInteractionContext({ tenantId:'primary', subjectUserId:'speaker-2', task:'review the inventory count update' }).length, 0, 'interaction learning must remain person-isolated');

  communication.observeCommunicationStyle({ tenantId:'primary', userId:'speaker-1', text:'fix this shit and give me the result' });
  const style = communication.observeCommunicationStyle({ tenantId:'primary', userId:'speaker-1', text:"i don't need the ceremony, just show me" });
  assert.equal(style.turnCount, 2, 'addressed conversational cadence must persist across turns');
  assert(style.directness >= 0.5 && style.casualLanguage >= 0.5 && style.contractionUse >= 0.5);
  const delivered = communication.applyCommunicationCadence('Straight answer. I could not complete it.', style);
  assert.equal(delivered, "I couldn't complete it.", 'learned direct/casual cadence must remove canned tags and use natural contractions');
  assert.equal(communication.getCommunicationStyleProfile('primary','speaker-2').turnCount, 0, 'communication style must remain person-isolated');

  assert.equal(runtime.stopInteractionSession('primary', session.sessionId).state, 'STOPPED');
  assert.throws(() => runtime.recordInteractionObservation({ tenantId:'primary', sessionId:session.sessionId, modality:'TRANSCRIPT', task:'late write', relevance:1, payload:{} }), /INTERACTION_SESSION_NOT_ACTIVE/);
  assert.equal(runtime.deleteInteractionSession('primary', session.sessionId).deletedObservations, 1);
  assert.equal(runtime.getInteractionSession('primary', session.sessionId), null);
  assert.throws(() => runtime.exportInteractionSession('primary', session.sessionId), /INTERACTION_SESSION_NOT_FOUND/);
  console.log('interaction surveillance local retention PASS (encrypted, exportable, stoppable, deletable)');
}

main().catch((error) => { console.error(error); process.exit(1); });
