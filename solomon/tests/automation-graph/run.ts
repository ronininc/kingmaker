#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

async function main(): Promise<void> {
initMetaGovernanceTestRuntime('solomon-automation-graph-');
await bootstrapMetaGovernanceStorage();

const { compileAutomationGraph, createAutomationGraphWorkflow } = await import('../../server/src/runtime/control-plane/automation-graph.js');

const graph = {
  name: 'Lead qualification',
  trigger: { type: 'webhook' as const },
  nodes: [
    { id: 'receive', kind: 'trigger' as const, label: 'Receive lead' },
    { id: 'lookup', kind: 'connector_read' as const, label: 'Read CRM', connectorId: 'crm', actionId: 'lookup' },
    { id: 'approve', kind: 'approval' as const, label: 'Approve outreach' },
    { id: 'send', kind: 'connector_write' as const, label: 'Send reply', connectorId: 'gmail', actionId: 'send', idempotencyKeyTemplate: '{{run.id}}:send', retry: { maxAttempts: 3, backoffMs: 1000 } },
  ],
  edges: [{ from: 'receive', to: 'lookup' }, { from: 'lookup', to: 'approve' }, { from: 'approve', to: 'send' }],
};

const compiled = compileAutomationGraph(graph);
assert.deepEqual(compiled.executionOrder, ['receive', 'lookup', 'approve', 'send']);
assert.equal(compiled.requiresOperatorApproval, true);
assert.deepEqual(compiled.writeNodeIds, ['send']);
console.log('PASS AUT-01 graph compiles to deterministic execution order with approval and idempotency');

assert.throws(() => compileAutomationGraph({ ...graph, edges: [...graph.edges, { from: 'send', to: 'receive' }] }), /CYCLE_DETECTED/);
console.log('PASS AUT-02 cycles fail closed');

assert.throws(() => compileAutomationGraph({ ...graph, nodes: graph.nodes.filter((node) => node.id !== 'approve'), edges: [{ from: 'receive', to: 'lookup' }, { from: 'lookup', to: 'send' }] }), /APPROVAL_REQUIRED/);
console.log('PASS AUT-03 connector writes require an approval node');

assert.throws(() => compileAutomationGraph({ ...graph, nodes: graph.nodes.map((node) => node.id === 'send' ? { ...node, idempotencyKeyTemplate: '' } : node) }), /IDEMPOTENCY_REQUIRED/);
console.log('PASS AUT-04 connector writes require idempotency keys');

const created = createAutomationGraphWorkflow({ tenantId: 'tenant-a', userId: 'root', graph });
assert.equal(created.workflow.workflowType, 'automation_graph');
assert.equal(created.workflow.tenantId, 'tenant-a');
assert.equal((created.workflow.checkpoint.graph as { graphId: string }).graphId, created.graph.graphId);
console.log('PASS AUT-05 validated graph persists inside a resumable tenant workflow checkpoint');
}

main().catch((error) => { console.error(error); process.exit(1); });
