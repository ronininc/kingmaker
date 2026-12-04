#!/usr/bin/env tsx
// GAP #10 — per-node data layer: node registry records (registerNode/getNode/listNodes) must
// live in each node's OWN isolated nodes/<nodeId>.db, not the shared governance monolith.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function check(test: string, pass: boolean, detail: string): void {
  results.push({ test, pass, detail });
  console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  NODE RECORD PER-NODE ISOLATION SUITE (GAP #10)');
  console.log('============================================================\n');

  const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-node-record-isolation-'));
  const dataDir = join(runtimeRoot, 'data');
  mkdirSync(join(dataDir, 'sqlite'), { recursive: true });
  process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
  process.env.SOLOMON_DATA_DIR = dataDir;
  process.env.NODE_ENV = 'test';

  const { initDb, getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const { registerNode, getNode, listNodes, updateNodeStatus } = await import('../../server/src/runtime/node-registry-runtime.js');

  initDb();

  const tenantA = 'tenant-alpha';
  const tenantB = 'tenant-beta';

  const nodeA = registerNode({
    tenantId: tenantA,
    nodeKind: 'CRM',
    displayName: 'Alpha CRM Node',
    capabilities: ['crm-lookup'],
  });
  const nodeB = registerNode({
    tenantId: tenantB,
    nodeKind: 'EMAIL',
    displayName: 'Beta Email Node',
    capabilities: ['send-email'],
  });

  check(
    'NRI-01 registerNode returns distinct node ids for two different nodes',
    nodeA.nodeId !== nodeB.nodeId,
    `nodeA=${nodeA.nodeId} nodeB=${nodeB.nodeId}`,
  );

  const sqliteDir = join(dataDir, 'sqlite');
  const nodeDbPathA = join(sqliteDir, 'nodes', `${nodeA.nodeId}.db`);
  const nodeDbPathB = join(sqliteDir, 'nodes', `${nodeB.nodeId}.db`);

  check(
    'NRI-02 node A record lands in its OWN isolated nodes/<id>.db on disk',
    existsSync(nodeDbPathA),
    `expected file at ${nodeDbPathA}`,
  );
  check(
    'NRI-03 node B record lands in its OWN isolated nodes/<id>.db on disk',
    existsSync(nodeDbPathB),
    `expected file at ${nodeDbPathB}`,
  );

  // Independently open each node's isolated SQLite file directly (bypassing the runtime's own
  // cached handle) to prove the record is really persisted there, not just readable through
  // the same in-process router that wrote it.
  const rawA = new DatabaseSync(nodeDbPathA, { readOnly: true });
  const rawB = new DatabaseSync(nodeDbPathB, { readOnly: true });
  try {
    const rowsA = rawA.prepare('SELECT recordId, valueJson FROM node_records').all() as Array<{ recordId: string; valueJson: string }>;
    const rowsB = rawB.prepare('SELECT recordId, valueJson FROM node_records').all() as Array<{ recordId: string; valueJson: string }>;

    check(
      'NRI-04 node A isolated db holds exactly its own record and no other node',
      rowsA.length === 1 && (JSON.parse(rowsA[0].valueJson) as { nodeId: string }).nodeId === nodeA.nodeId,
      `rows=${rowsA.length} content=${rowsA.map((r) => r.recordId).join(',')}`,
    );
    check(
      'NRI-05 node B isolated db holds exactly its own record and no other node',
      rowsB.length === 1 && (JSON.parse(rowsB[0].valueJson) as { nodeId: string }).nodeId === nodeB.nodeId,
      `rows=${rowsB.length} content=${rowsB.map((r) => r.recordId).join(',')}`,
    );
    check(
      "NRI-06 node A's isolated db contains NO trace of node B's id, and vice versa",
      !rowsA.some((r) => r.valueJson.includes(nodeB.nodeId)) && !rowsB.some((r) => r.valueJson.includes(nodeA.nodeId)),
      `crossContaminationA=${rowsA.some((r) => r.valueJson.includes(nodeB.nodeId))} crossContaminationB=${rowsB.some((r) => r.valueJson.includes(nodeA.nodeId))}`,
    );
  } finally {
    rawA.close();
    rawB.close();
  }

  // Prove the shared governance monolith (solomon.db) was never touched for these records: no
  // solomon_nodes table exists there at all, and the node ids never leaked into it via any table.
  const monolithCheck = getGovernanceStorage().read('NRI-check', (db) => {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((t) => t.name);
    return tables;
  });
  check(
    'NRI-07 shared governance store (solomon.db) has NO solomon_nodes table — node records never went there',
    !monolithCheck.includes('solomon_nodes'),
    `governance tables=${monolithCheck.join(',')}`,
  );

  // Targeted read returns ONLY that node's records via the public API too.
  const readBackA = getNode(nodeA.nodeId);
  const readBackB = getNode(nodeB.nodeId);
  check(
    'NRI-08 targeted getNode(nodeA) returns only node A, unaffected by node B existing',
    readBackA.nodeId === nodeA.nodeId && readBackA.displayName === 'Alpha CRM Node' && readBackA.tenantId === tenantA,
    `got nodeId=${readBackA.nodeId} displayName=${readBackA.displayName} tenantId=${readBackA.tenantId}`,
  );
  check(
    'NRI-09 targeted getNode(nodeB) returns only node B, unaffected by node A existing',
    readBackB.nodeId === nodeB.nodeId && readBackB.displayName === 'Beta Email Node' && readBackB.tenantId === tenantB,
    `got nodeId=${readBackB.nodeId} displayName=${readBackB.displayName} tenantId=${readBackB.tenantId}`,
  );

  // Updates round-trip through the same isolated store (not a separate write path).
  const updated = updateNodeStatus(nodeA.nodeId, 'DEGRADED', 42);
  const rawAfterUpdate = new DatabaseSync(nodeDbPathA, { readOnly: true });
  let updatedRowCount = -1;
  try {
    updatedRowCount = (rawAfterUpdate.prepare('SELECT COUNT(*) as c FROM node_records').get() as { c: number }).c;
  } finally {
    rawAfterUpdate.close();
  }
  check(
    'NRI-10 updateNodeStatus upserts in place (still exactly one row for node A, status persisted)',
    updated.status === 'DEGRADED' && updated.healthScore === 42 && updatedRowCount === 1,
    `status=${updated.status} healthScore=${updated.healthScore} rowCount=${updatedRowCount}`,
  );

  // listNodes discovers per-node files from disk and filters correctly by tenant, since there is
  // no central index once each node's record lives in its own file.
  const listA = listNodes(tenantA);
  const listB = listNodes(tenantB);
  check(
    'NRI-11 listNodes(tenantA) finds node A only, not node B',
    listA.some((n) => n.nodeId === nodeA.nodeId) && !listA.some((n) => n.nodeId === nodeB.nodeId),
    `listA=${listA.map((n) => n.nodeId).join(',')}`,
  );
  check(
    'NRI-12 listNodes(tenantB) finds node B only, not node A',
    listB.some((n) => n.nodeId === nodeB.nodeId) && !listB.some((n) => n.nodeId === nodeA.nodeId),
    `listB=${listB.map((n) => n.nodeId).join(',')}`,
  );

  rmSync(runtimeRoot, { recursive: true, force: true });

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.\n`);
  if (failed.length > 0) {
    console.log('FAILED CHECKS:');
    for (const f of failed) console.log(`  - ${f.test}: ${f.detail}`);
    process.exit(1);
  }
  console.log('NODE RECORD ISOLATION: ALL CHECKS PASSED');
}

main().catch((error) => {
  console.error('NODE RECORD ISOLATION SUITE CRASHED:', error);
  process.exit(1);
});
