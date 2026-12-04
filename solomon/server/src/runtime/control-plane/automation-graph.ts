import { randomUUID } from 'node:crypto';
import type { WorkflowInstance } from '../../../../contracts/types.js';
import { startDeterministicWorkflow } from './workflow-engine.js';

export type AutomationTrigger = 'manual' | 'webhook' | 'schedule' | 'event';
export type AutomationNodeKind = 'trigger' | 'transform' | 'condition' | 'connector_read' | 'connector_write' | 'approval' | 'delay';

export interface AutomationNode {
  id: string;
  kind: AutomationNodeKind;
  label: string;
  connectorId?: string;
  actionId?: string;
  config?: Record<string, unknown>;
  retry?: { maxAttempts: number; backoffMs: number };
  idempotencyKeyTemplate?: string;
}

export interface AutomationGraphInput {
  name: string;
  trigger: { type: AutomationTrigger; config?: Record<string, unknown> };
  nodes: AutomationNode[];
  edges: Array<{ from: string; to: string; branch?: 'always' | 'true' | 'false' | 'error' }>;
}

export interface CompiledAutomationGraph extends AutomationGraphInput {
  graphId: string;
  version: 1;
  executionOrder: string[];
  writeNodeIds: string[];
  approvalNodeIds: string[];
  requiresOperatorApproval: boolean;
}

const NODE_KINDS = new Set<AutomationNodeKind>(['trigger', 'transform', 'condition', 'connector_read', 'connector_write', 'approval', 'delay']);
const TRIGGERS = new Set<AutomationTrigger>(['manual', 'webhook', 'schedule', 'event']);

function boundedText(value: unknown, field: string, max = 160): string {
  const text = String(value ?? '').trim();
  if (!text || text.length > max) throw new Error(`AUTOMATION_GRAPH_INVALID:${field}`);
  return text;
}

export function compileAutomationGraph(input: AutomationGraphInput): CompiledAutomationGraph {
  const name = boundedText(input?.name, 'name');
  if (!TRIGGERS.has(input?.trigger?.type)) throw new Error('AUTOMATION_GRAPH_INVALID:trigger');
  if (!Array.isArray(input.nodes) || input.nodes.length === 0 || input.nodes.length > 200) throw new Error('AUTOMATION_GRAPH_INVALID:nodes');
  if (!Array.isArray(input.edges) || input.edges.length > 1000) throw new Error('AUTOMATION_GRAPH_INVALID:edges');

  const ids = new Set<string>();
  const nodes = input.nodes.map((node) => {
    const id = boundedText(node.id, 'node.id', 96);
    if (ids.has(id)) throw new Error(`AUTOMATION_GRAPH_DUPLICATE_NODE:${id}`);
    ids.add(id);
    if (!NODE_KINDS.has(node.kind)) throw new Error(`AUTOMATION_GRAPH_INVALID_KIND:${id}`);
    if ((node.kind === 'connector_read' || node.kind === 'connector_write') && (!node.connectorId || !node.actionId)) {
      throw new Error(`AUTOMATION_GRAPH_CONNECTOR_ACTION_REQUIRED:${id}`);
    }
    if (node.kind === 'connector_write' && !node.idempotencyKeyTemplate?.trim()) {
      throw new Error(`AUTOMATION_GRAPH_IDEMPOTENCY_REQUIRED:${id}`);
    }
    const maxAttempts = node.retry?.maxAttempts ?? 1;
    const backoffMs = node.retry?.backoffMs ?? 0;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10 || !Number.isFinite(backoffMs) || backoffMs < 0 || backoffMs > 86_400_000) {
      throw new Error(`AUTOMATION_GRAPH_RETRY_INVALID:${id}`);
    }
    return { ...node, id, label: boundedText(node.label, 'node.label'), retry: { maxAttempts, backoffMs } };
  });

  const outgoing = new Map<string, string[]>();
  const indegree = new Map(nodes.map((node) => [node.id, 0]));
  for (const edge of input.edges) {
    if (!ids.has(edge.from) || !ids.has(edge.to) || edge.from === edge.to) throw new Error('AUTOMATION_GRAPH_INVALID_EDGE');
    outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge.to]);
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
  }
  const queue = nodes.filter((node) => indegree.get(node.id) === 0).map((node) => node.id);
  const executionOrder: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    executionOrder.push(id);
    for (const target of outgoing.get(id) ?? []) {
      const next = (indegree.get(target) ?? 0) - 1;
      indegree.set(target, next);
      if (next === 0) queue.push(target);
    }
  }
  if (executionOrder.length !== nodes.length) throw new Error('AUTOMATION_GRAPH_CYCLE_DETECTED');
  const writeNodeIds = nodes.filter((node) => node.kind === 'connector_write').map((node) => node.id);
  const approvalNodeIds = nodes.filter((node) => node.kind === 'approval').map((node) => node.id);
  if (writeNodeIds.length && !approvalNodeIds.length) throw new Error('AUTOMATION_GRAPH_APPROVAL_REQUIRED');

  return { name, trigger: input.trigger, nodes, edges: input.edges, graphId: `aut_${randomUUID()}`, version: 1, executionOrder, writeNodeIds, approvalNodeIds, requiresOperatorApproval: writeNodeIds.length > 0 };
}

export function createAutomationGraphWorkflow(params: { tenantId: string; userId: string; graph: AutomationGraphInput }): { graph: CompiledAutomationGraph; workflow: WorkflowInstance } {
  const graph = compileAutomationGraph(params.graph);
  const workflow = startDeterministicWorkflow({
    tenantId: params.tenantId,
    workflowType: 'automation_graph',
    subjectType: 'automation_graph',
    subjectId: graph.graphId,
    checkpoint: { graph, createdBy: params.userId, nodeStates: Object.fromEntries(graph.nodes.map((node) => [node.id, 'PENDING'])), executionHistory: [] },
  });
  return { graph, workflow };
}
