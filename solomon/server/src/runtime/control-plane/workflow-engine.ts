import type { WorkflowDefinition, WorkflowInstance, WorkflowStepResult, WorkflowStatus, WorkflowStepStatus } from '../../../../contracts/types.js';
import { getGovernanceStorage } from '../../storage/db.js';
import {
  appendMetaWorkflowStep,
  createMetaWorkflowInstance,
  listActiveMetaWorkflows,
  updateMetaWorkflowInstance,
} from '../../storage/meta-governance.js';
import { mapWorkflowInstanceRecord, mapWorkflowStepRecord } from './shared.js';

const WORKFLOW_DEFINITIONS: Record<string, WorkflowDefinition> = {
  automation_graph: {
    workflowType: 'automation_graph',
    steps: ['validate_graph', 'await_trigger', 'execute_nodes', 'approval_gate', 'verify_outputs', 'return'],
    recoveryPolicy: { autoResume: false, retryableSteps: ['execute_nodes', 'verify_outputs'] },
  },
  codegen: {
    workflowType: 'codegen',
    steps: ['request_intake', 'requirements_extraction', 'contract_selection', 'code_generation', 'validation', 'proof_review', 'return'],
    recoveryPolicy: { autoResume: false, retryableSteps: ['validation'] },
  },
  fabrication: {
    workflowType: 'fabrication',
    steps: ['request_intake', 'file_validation', 'market_search_decision', 'execution', 'return'],
    recoveryPolicy: { autoResume: false, retryableSteps: ['execution'] },
  },
  node_install: {
    workflowType: 'node_install',
    steps: ['request_intake', 'manifest_validation', 'runtime_hash_validation', 'install'],
    recoveryPolicy: { autoResume: false, retryableSteps: [] },
  },
  node_execution: {
    workflowType: 'node_execution',
    steps: ['request_intake', 'governance', 'node_runtime', 'return'],
    recoveryPolicy: { autoResume: true, retryableSteps: ['node_runtime'] },
  },
  runtime_update: {
    workflowType: 'runtime_update',
    steps: ['request_intake', 'verification', 'snapshot', 'apply', 'return'],
    recoveryPolicy: { autoResume: false, retryableSteps: ['verification'] },
  },
  crm_notification: {
    workflowType: 'crm_notification',
    steps: ['request_intake', 'dispatch', 'timeline_update'],
    recoveryPolicy: { autoResume: true, retryableSteps: ['dispatch'] },
  },
};

function getWorkflowRecord(id: string): WorkflowInstance {
  return getGovernanceStorage().read('getMetaWorkflowInstanceById', (db) => {
    const row = db.prepare('SELECT * FROM meta_workflow_instances WHERE id = ? LIMIT 1').get(id) as {
      id: string;
      tenantId: string;
      workflowType: string;
      subjectType: string;
      subjectId: string;
      currentStep: string;
      status: WorkflowStatus;
      checkpointJson: string;
      recoveryPolicyJson: string;
      createdAt: string;
      updatedAt: string;
    } | undefined;
    if (!row) {
      throw new Error(`FAIL_CLOSED: Workflow not found: ${id}`);
    }
    return mapWorkflowInstanceRecord(row);
  });
}

function stepIndex(definition: WorkflowDefinition, stepKey: string): number {
  const index = definition.steps.indexOf(stepKey);
  if (index === -1) {
    throw new Error(`FAIL_CLOSED: Step "${stepKey}" is not valid for workflow "${definition.workflowType}".`);
  }
  return index;
}

function definitionFor(workflowType: string): WorkflowDefinition {
  const definition = WORKFLOW_DEFINITIONS[workflowType];
  if (!definition) {
    throw new Error(`FAIL_CLOSED: Unknown workflow type "${workflowType}".`);
  }
  return definition;
}

export function getWorkflowDefinition(workflowType: string): WorkflowDefinition {
  return definitionFor(workflowType);
}

export function getDeterministicWorkflow(workflowId: string): WorkflowInstance {
  return getWorkflowRecord(workflowId);
}

export function startDeterministicWorkflow(params: {
  tenantId: string;
  workflowType: string;
  subjectType: string;
  subjectId: string;
  checkpoint?: Record<string, unknown>;
  recoveryPolicy?: Record<string, unknown>;
}): WorkflowInstance {
  const definition = definitionFor(params.workflowType);
  const instance = createMetaWorkflowInstance({
    tenantId: params.tenantId,
    workflowType: definition.workflowType,
    subjectType: params.subjectType,
    subjectId: params.subjectId,
    currentStep: definition.steps[0]!,
    status: 'ACTIVE',
    checkpoint: params.checkpoint ?? {},
    recoveryPolicy: params.recoveryPolicy ?? definition.recoveryPolicy,
  });
  appendMetaWorkflowStep({
    workflowId: instance.id,
    stepKey: definition.steps[0]!,
    stepOrder: 1,
    status: 'ACTIVE',
    prerequisite: [],
    result: params.checkpoint ?? {},
  });
  return mapWorkflowInstanceRecord(instance);
}

export function advanceDeterministicWorkflow(params: {
  workflowId: string;
  stepKey: string;
  status: WorkflowStepStatus;
  result?: Record<string, unknown>;
  prerequisite?: unknown[];
  compensation?: Record<string, unknown>;
  checkpoint?: Record<string, unknown>;
}): { workflow: WorkflowInstance; step: WorkflowStepResult } {
  const current = getWorkflowRecord(params.workflowId);
  const definition = definitionFor(current.workflowType);
  const targetIndex = stepIndex(definition, params.stepKey);
  const currentIndex = stepIndex(definition, current.currentStep);
  if (current.status === 'COMPLETED' || current.status === 'FAILED') {
    throw new Error(`FAIL_CLOSED: Terminal workflow "${current.id}" cannot advance from status "${current.status}".`);
  }
  if (targetIndex < currentIndex) {
    throw new Error(`FAIL_CLOSED: Workflow "${current.id}" cannot move backward from "${current.currentStep}" to "${params.stepKey}".`);
  }
  if (targetIndex > currentIndex + 1) {
    throw new Error(`FAIL_CLOSED: Workflow "${current.id}" cannot skip from "${current.currentStep}" to "${params.stepKey}".`);
  }

  const step = appendMetaWorkflowStep({
    workflowId: current.id,
    stepKey: params.stepKey,
    stepOrder: targetIndex + 1,
    status: params.status,
    prerequisite: params.prerequisite ?? [],
    result: params.result ?? {},
    compensation: params.compensation ?? {},
  });

  const nextWorkflowStatus: WorkflowStatus =
    params.status === 'BLOCKED' ? 'BLOCKED'
      : params.status === 'FAILED' ? 'FAILED'
      : params.stepKey === definition.steps[definition.steps.length - 1] && params.status === 'COMPLETED' ? 'COMPLETED'
      : 'ACTIVE';
  const workflow = updateMetaWorkflowInstance(current.id, {
    currentStep: params.stepKey,
    status: nextWorkflowStatus,
    checkpoint: params.checkpoint ?? current.checkpoint,
  });
  return {
    workflow: mapWorkflowInstanceRecord(workflow),
    step: mapWorkflowStepRecord(step),
  };
}

export function pauseDeterministicWorkflow(workflowId: string, checkpoint?: Record<string, unknown>): WorkflowInstance {
  const current = getWorkflowRecord(workflowId);
  return mapWorkflowInstanceRecord(updateMetaWorkflowInstance(workflowId, {
    currentStep: current.currentStep,
    status: 'PAUSED',
    checkpoint: checkpoint ?? current.checkpoint,
  }));
}

export function resumeDeterministicWorkflow(workflowId: string, checkpoint?: Record<string, unknown>): WorkflowInstance {
  const current = getWorkflowRecord(workflowId);
  if (current.status !== 'PAUSED' && current.status !== 'BLOCKED') {
    throw new Error(`FAIL_CLOSED: Workflow "${workflowId}" is not paused or blocked and cannot resume.`);
  }
  return mapWorkflowInstanceRecord(updateMetaWorkflowInstance(workflowId, {
    currentStep: current.currentStep,
    status: 'ACTIVE',
    checkpoint: checkpoint ?? current.checkpoint,
  }));
}

export function completeDeterministicWorkflow(workflowId: string, checkpoint?: Record<string, unknown>): WorkflowInstance {
  const current = getWorkflowRecord(workflowId);
  return mapWorkflowInstanceRecord(updateMetaWorkflowInstance(workflowId, {
    currentStep: current.currentStep,
    status: 'COMPLETED',
    checkpoint: checkpoint ?? current.checkpoint,
  }));
}

export function listDeterministicWorkflows(): WorkflowInstance[] {
  return listActiveMetaWorkflows().map(mapWorkflowInstanceRecord);
}
