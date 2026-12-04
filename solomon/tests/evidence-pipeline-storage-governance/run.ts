#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-evidence-pipeline-storage-governance-');
  await bootstrapMetaGovernanceStorage();
  const storageModule = await import('../../server/src/storage/db.js');
  const twins = await import('../../server/src/digital_twin/digital-twin-runtime.js');
  const reality = await import('../../server/src/reality_engine/reality-construction-engine.js');
  const verification = await import('../../server/src/verification/verification-runtime.js');
  const workspace = await import('../../server/src/live_workspace/workspace-stream.js');
  const storage = storageModule.getGovernanceStorage();
  const tenant = 'evidence-governance-a';

  twins.initDigitalTwinStorage();
  reality.initRealityGraphStorage();
  verification.initVerificationRuntimeStorage();
  workspace.initWorkspaceStreamStorage();
  twins.initDigitalTwinStorage();
  reality.initRealityGraphStorage();
  verification.initVerificationRuntimeStorage();
  workspace.initWorkspaceStreamStorage();
  const initializationEvents = storage.read('evidencePipelineProof.initializations', (database) => database.prepare(`
    SELECT operation, COUNT(*) AS count FROM governed_mutation_events
    WHERE operation IN ('digitalTwin.initialize', 'realityGraph.initialize', 'verificationGraph.initialize', 'workspaceStream.initialize')
    GROUP BY operation ORDER BY operation
  `).all()) as Array<{ operation: string; count: number }>;
  assert.deepEqual(initializationEvents.map((event) => [event.operation, Number(event.count)]), [
    ['digitalTwin.initialize', 1],
    ['realityGraph.initialize', 1],
    ['verificationGraph.initialize', 1],
    ['workspaceStream.initialize', 1],
  ]);
  console.log('PASS EPSG-01 evidence-pipeline schemas initialize through governance exactly once per runtime instance');

  const secretBody = 'merchant-private-evidence-must-not-enter-governance-payload';
  const twin = twins.createDigitalTwinObject({ tenantId: tenant, objectType: 'document', displayName: 'Governed source', sourceType: 'test', sourceReference: 'test://governed-source', content: secretBody });
  twins.persistDigitalTwinObject(twin);
  const twinAudit = storage.read('evidencePipelineProof.twinAudit', (database) => database.prepare(`
    SELECT tenantId, payloadJson FROM governed_mutation_events
    WHERE operation = 'digitalTwin.persistObject' AND entityId = ?
    ORDER BY sequence DESC LIMIT 1
  `).get(twin.twin_id)) as { tenantId: string; payloadJson: string } | undefined;
  assert.equal(twinAudit?.tenantId, tenant);
  assert.equal(twinAudit?.payloadJson.includes(secretBody), false);
  assert.equal(twins.getDigitalTwinObject('evidence-governance-b', twin.twin_id), null);
  assert.equal(twins.listDigitalTwinAnchors(tenant, twin.twin_id).length, twin.evidence_anchors.length);
  console.log('PASS EPSG-02 twin and anchors persist atomically with tenant attribution, isolation, and content-free audit payloads');

  const twinRollbackTenant = 'evidence-governance-twin-rollback';
  const rollbackTwin = twins.createDigitalTwinObject({ tenantId: twinRollbackTenant, objectType: 'document', displayName: 'Rollback source', sourceType: 'test', sourceReference: 'test://rollback-source', content: 'anchor forces rollback' });
  storage.write('evidencePipelineProof.installTwinRollbackTrigger', (database) => database.exec(`
    CREATE TRIGGER evidence_twin_rollback_proof BEFORE INSERT ON digital_twin_anchors
    WHEN NEW.tenantId = '${twinRollbackTenant}'
    BEGIN SELECT RAISE(ABORT, 'forced twin anchor failure'); END;
  `));
  try {
    assert.throws(() => twins.persistDigitalTwinObject(rollbackTwin), /FAIL_CLOSED: Governed mutation "digitalTwin\.persistObject" failed/);
  } finally {
    storage.write('evidencePipelineProof.removeTwinRollbackTrigger', (database) => database.exec('DROP TRIGGER IF EXISTS evidence_twin_rollback_proof'));
  }
  const twinRollbackRows = storage.read('evidencePipelineProof.twinRollbackRows', (database) => ({
    objects: Number((database.prepare('SELECT COUNT(*) AS count FROM digital_twin_objects WHERE tenantId = ?').get(twinRollbackTenant) as { count: number }).count),
    anchors: Number((database.prepare('SELECT COUNT(*) AS count FROM digital_twin_anchors WHERE tenantId = ?').get(twinRollbackTenant) as { count: number }).count),
    receipts: Number((database.prepare("SELECT COUNT(*) AS count FROM governed_mutation_events WHERE tenantId = ? AND operation = 'digitalTwin.persistObject'").get(twinRollbackTenant) as { count: number }).count),
  }));
  assert.deepEqual(twinRollbackRows, { objects: 0, anchors: 0, receipts: 0 });
  console.log('PASS EPSG-03 twin object, anchors, and governance receipt roll back together after a child-row failure');

  const { graph } = reality.constructReality({ tenantId: tenant, question: 'What does the source prove?', sources: [{ source_id: 'governed', source_type: 'document', source_reference: 'test://reality-source', display_name: 'Reality source', content: 'Revenue is $125. Risk: owner capacity is blocked.' }] });
  const verificationGraph = verification.createVerificationGraph({ tenantId: tenant, realityGraph: graph });
  const graphRows = storage.read('evidencePipelineProof.graphRows', (database) => ({
    realityReceipts: Number((database.prepare("SELECT COUNT(*) AS count FROM governed_mutation_events WHERE tenantId = ? AND operation = 'realityGraph.persist'").get(tenant) as { count: number }).count),
    realityObservations: Number((database.prepare('SELECT COUNT(*) AS count FROM reality_observations WHERE tenantId = ? AND graphId = ?').get(tenant, graph.graph_id) as { count: number }).count),
    verificationReceipts: Number((database.prepare("SELECT COUNT(*) AS count FROM governed_mutation_events WHERE tenantId = ? AND operation = 'verificationGraph.persist'").get(tenant) as { count: number }).count),
    verificationNodes: Number((database.prepare('SELECT COUNT(*) AS count FROM verification_nodes WHERE tenantId = ? AND graphId = ?').get(tenant, verificationGraph.verification_graph_id) as { count: number }).count),
  }));
  assert.ok(graphRows.realityReceipts >= 1);
  assert.equal(graphRows.realityObservations, graph.observations.length);
  assert.equal(graphRows.verificationReceipts, 1);
  assert.equal(graphRows.verificationNodes, verificationGraph.nodes.length);
  assert.equal(reality.getRealityGraph('evidence-governance-b', graph.graph_id), null);
  assert.equal(verification.getVerificationGraph('evidence-governance-b', verificationGraph.verification_graph_id), null);

  const graphRollbackTenant = 'evidence-governance-graph-rollback';
  const graphRollbackId = 'reality_forced_rollback';
  const rollbackGraph = {
    ...graph,
    graph_id: graphRollbackId,
    tenant_id: graphRollbackTenant,
    observations: graph.observations.map((observation, index) => ({ ...observation, observation_id: `obs_forced_rollback_${index}`, graph_id: graphRollbackId })),
  };
  storage.write('evidencePipelineProof.installRealityRollbackTrigger', (database) => database.exec(`
    CREATE TRIGGER evidence_reality_rollback_proof BEFORE INSERT ON reality_observations
    WHEN NEW.tenantId = '${graphRollbackTenant}'
    BEGIN SELECT RAISE(ABORT, 'forced reality observation failure'); END;
  `));
  try {
    assert.throws(() => reality.persistRealityGraph(rollbackGraph), /FAIL_CLOSED: Governed mutation "realityGraph\.persist" failed/);
  } finally {
    storage.write('evidencePipelineProof.removeRealityRollbackTrigger', (database) => database.exec('DROP TRIGGER IF EXISTS evidence_reality_rollback_proof'));
  }
  const verificationRollbackTenant = 'evidence-governance-verification-rollback';
  const verificationRollbackId = 'verification_forced_rollback';
  const rollbackVerificationGraph = {
    ...verificationGraph,
    verification_graph_id: verificationRollbackId,
    tenant_id: verificationRollbackTenant,
    nodes: verificationGraph.nodes.slice(0, 1).map((node) => ({ ...node, node_id: 'verification_node_forced_rollback' })),
    edges: [],
  };
  storage.write('evidencePipelineProof.installVerificationRollbackTrigger', (database) => database.exec(`
    CREATE TRIGGER evidence_verification_rollback_proof BEFORE INSERT ON verification_nodes
    WHEN NEW.tenantId = '${verificationRollbackTenant}'
    BEGIN SELECT RAISE(ABORT, 'forced verification node failure'); END;
  `));
  try {
    assert.throws(() => verification.persistVerificationGraph(rollbackVerificationGraph), /FAIL_CLOSED: Governed mutation "verificationGraph\.persist" failed/);
  } finally {
    storage.write('evidencePipelineProof.removeVerificationRollbackTrigger', (database) => database.exec('DROP TRIGGER IF EXISTS evidence_verification_rollback_proof'));
  }
  const graphRollbackRows = storage.read('evidencePipelineProof.graphRollbackRows', (database) => ({
    realityGraphs: Number((database.prepare('SELECT COUNT(*) AS count FROM reality_graphs WHERE tenantId = ?').get(graphRollbackTenant) as { count: number }).count),
    realityObservations: Number((database.prepare('SELECT COUNT(*) AS count FROM reality_observations WHERE tenantId = ?').get(graphRollbackTenant) as { count: number }).count),
    realityReceipts: Number((database.prepare("SELECT COUNT(*) AS count FROM governed_mutation_events WHERE tenantId = ? AND operation = 'realityGraph.persist'").get(graphRollbackTenant) as { count: number }).count),
    verificationGraphs: Number((database.prepare('SELECT COUNT(*) AS count FROM verification_graphs WHERE tenantId = ?').get(verificationRollbackTenant) as { count: number }).count),
    verificationNodes: Number((database.prepare('SELECT COUNT(*) AS count FROM verification_nodes WHERE tenantId = ?').get(verificationRollbackTenant) as { count: number }).count),
    verificationReceipts: Number((database.prepare("SELECT COUNT(*) AS count FROM governed_mutation_events WHERE tenantId = ? AND operation = 'verificationGraph.persist'").get(verificationRollbackTenant) as { count: number }).count),
  }));
  assert.deepEqual(graphRollbackRows, { realityGraphs: 0, realityObservations: 0, realityReceipts: 0, verificationGraphs: 0, verificationNodes: 0, verificationReceipts: 0 });
  console.log('PASS EPSG-04 reality and verification graphs are tenant-isolated and roll back parent, children, and receipts atomically');

  const firstEvent = workspace.recordWorkspaceEvent({ tenant_id: tenant, session_id: 'evidence-session', event_type: 'source_discovered', title: 'Source', detail: 'Source found', payload: {} });
  const secondEvent = workspace.recordWorkspaceEvent({ tenant_id: tenant, session_id: 'evidence-session', event_type: 'twin_created', title: 'Twin', detail: 'Twin created', payload: { twin_id: twin.twin_id } });
  assert.deepEqual([firstEvent.sequence, secondEvent.sequence], [1, 2]);
  assert.deepEqual(workspace.listWorkspaceEvents(tenant, 'evidence-session').map((event) => event.sequence), [1, 2]);
  const workspaceReceipts = storage.read('evidencePipelineProof.workspaceReceipts', (database) => Number((database.prepare("SELECT COUNT(*) AS count FROM governed_mutation_events WHERE tenantId = ? AND operation = 'workspaceStream.recordEvent'").get(tenant) as { count: number }).count));
  assert.equal(workspaceReceipts, 2);
  const workspaceRollbackTenant = 'evidence-governance-workspace-rollback';
  let emittedRollbackEvents = 0;
  const unsubscribe = workspace.subscribeWorkspaceEvents(workspaceRollbackTenant, 'rollback-session', () => { emittedRollbackEvents += 1; });
  storage.write('evidencePipelineProof.installWorkspaceRollbackTrigger', (database) => database.exec(`
    CREATE TRIGGER evidence_workspace_rollback_proof BEFORE INSERT ON workspace_events
    WHEN NEW.tenantId = '${workspaceRollbackTenant}'
    BEGIN SELECT RAISE(ABORT, 'forced workspace event failure'); END;
  `));
  try {
    assert.throws(() => workspace.recordWorkspaceEvent({ tenant_id: workspaceRollbackTenant, session_id: 'rollback-session', event_type: 'source_discovered', title: 'Must roll back', detail: 'Must not emit', payload: {} }), /FAIL_CLOSED: Governed mutation "workspaceStream\.recordEvent" failed/);
  } finally {
    unsubscribe();
    storage.write('evidencePipelineProof.removeWorkspaceRollbackTrigger', (database) => database.exec('DROP TRIGGER IF EXISTS evidence_workspace_rollback_proof'));
  }
  const workspaceRollbackRows = storage.read('evidencePipelineProof.workspaceRollbackRows', (database) => ({
    events: Number((database.prepare('SELECT COUNT(*) AS count FROM workspace_events WHERE tenantId = ?').get(workspaceRollbackTenant) as { count: number }).count),
    receipts: Number((database.prepare("SELECT COUNT(*) AS count FROM governed_mutation_events WHERE tenantId = ? AND operation = 'workspaceStream.recordEvent'").get(workspaceRollbackTenant) as { count: number }).count),
  }));
  assert.deepEqual(workspaceRollbackRows, { events: 0, receipts: 0 });
  assert.equal(emittedRollbackEvents, 0);
  console.log('PASS EPSG-05 workspace sequence allocation and insert are atomic, and rolled-back events are never emitted');

  assert.equal(storageModule.verifyAuditChain(tenant).valid, true);
  const scan = spawnSync(process.execPath, ['scripts/solomon-storage-governance-scan.mjs'], { cwd: process.cwd(), encoding: 'utf8' });
  assert.equal(scan.status, 0, scan.stderr);
  const scanReport = JSON.parse(scan.stdout) as { unauthorizedDirectMutationFiles: string[] };
  const evidenceSlice = [
    'server/src/digital_twin/digital-twin-runtime.ts',
    'server/src/live_workspace/workspace-stream.ts',
    'server/src/reality_engine/reality-construction-engine.ts',
    'server/src/verification/verification-runtime.ts',
  ];
  assert.equal(evidenceSlice.some((file) => scanReport.unauthorizedDirectMutationFiles.includes(file)), false);
  assert.ok(scanReport.unauthorizedDirectMutationFiles.length <= 13);
  console.log(`PASS EPSG-06 evidence-pipeline storage slice has zero unauthorized mutation paths and total storage debt is reduced to ${scanReport.unauthorizedDirectMutationFiles.length}`);

  const proofPath = join(process.cwd(), '.test-runtime', 'proofs', 'evidence-pipeline-storage-governance-proof.json');
  mkdirSync(dirname(proofPath), { recursive: true });
  writeFileSync(proofPath, `${JSON.stringify({
    status: 'EVIDENCE_PIPELINE_STORAGE_GOVERNANCE_PASS',
    passed: 6,
    evidenceSliceUnauthorizedMutationFiles: [],
    remainingUnauthorizedDirectMutationFiles: scanReport.unauthorizedDirectMutationFiles,
    remainingUnauthorizedDirectMutationFileCount: scanReport.unauthorizedDirectMutationFiles.length,
    twinChildRowsAtomicRollbackVerified: true,
    graphChildRowsAtomicRollbackVerified: true,
    workspaceEventAtomicRollbackVerified: true,
    workspaceSequenceAllocatedInsideGovernedTransaction: true,
    auditPayloadExcludedRawTwinContent: true,
  }, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ status: 'EVIDENCE_PIPELINE_STORAGE_GOVERNANCE_PASS', passed: 6, remaining: scanReport.unauthorizedDirectMutationFiles.length }));
}

main().catch((error) => { console.error(error); process.exit(1); });
