#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';
async function main() {
  initMetaGovernanceTestRuntime('solomon-merchant-workflow-'); await bootstrapMetaGovernanceStorage();
  const { createTenant } = await import('../../server/src/storage/tenants.js'); createTenant('merchant-a','Merchant A'); createTenant('merchant-b','Merchant B');
  const twin = await import('../../server/src/runtime/merchant-twin.js'); const workflow = await import('../../server/src/runtime/merchant-workflow.js');
  twin.saveMerchantTwin('merchant-a',{ merchantName:'Workflow Merchant', businessType:'testing', operationalGoal:'qualify operations', decisionOwner:'operator', successMetric:'all checkpoints proven' });
  const steps = [{ stepId:'ingest',label:'Ingest evidence',engine:'evidence',approvalRequired:false},{ stepId:'reconcile',label:'Approve reconciliation',engine:'truth-envelope',approvalRequired:true},{ stepId:'report',label:'Render report',engine:'titan',approvalRequired:false }];
  const created = workflow.createMerchantWorkflow({ tenantId:'merchant-a',idempotencyKey:'mission-001',objective:'Complete merchant qualification',steps });
  const duplicate = workflow.createMerchantWorkflow({ tenantId:'merchant-a',idempotencyKey:'mission-001',objective:'Complete merchant qualification',steps });
  assert.equal(created.workflowId,duplicate.workflowId); assert.equal(created.currentStep?.stepId,'ingest');
  assert.throws(()=>workflow.createMerchantWorkflow({tenantId:'merchant-a',idempotencyKey:'mission-001',objective:'Different mission',steps}),/IDEMPOTENCY_CONFLICT/);
  console.log('PASS MWF-01 workflow creation is tenant-scoped and idempotent');
  assert.throws(()=>workflow.checkpointMerchantWorkflow({tenantId:'merchant-a',workflowId:created.workflowId,stepId:'report',status:'COMPLETED',evidenceRef:'proof://x',summary:'wrong order'}),/OUT_OF_ORDER/);
  assert.throws(()=>workflow.checkpointMerchantWorkflow({tenantId:'merchant-a',workflowId:created.workflowId,stepId:'ingest',status:'COMPLETED',summary:'no proof'}),/EVIDENCE_REQUIRED/);
  const ingested=workflow.checkpointMerchantWorkflow({tenantId:'merchant-a',workflowId:created.workflowId,stepId:'ingest',status:'COMPLETED',evidenceRef:'payment-shadow://event-1',summary:'Signed evidence captured'}); assert.equal(ingested.currentStep?.stepId,'reconcile');
  console.log('PASS MWF-02 ordered checkpoints require evidence and reject skipped work');
  assert.throws(()=>workflow.checkpointMerchantWorkflow({tenantId:'merchant-a',workflowId:created.workflowId,stepId:'reconcile',status:'COMPLETED',evidenceRef:'reconciliation://clean',summary:'clean'}),/APPROVAL_REQUIRED/);
  const approved=workflow.approveMerchantWorkflowStep({tenantId:'merchant-a',workflowId:created.workflowId,stepId:'reconcile',approvedBy:'operator-1',evidenceRef:'reconciliation://clean',summary:'Operator verified reconciliation'}); assert.equal(approved.currentStep?.stepId,'report');
  console.log('PASS MWF-03 approval-gated steps cannot self-approve');
  const completed=workflow.checkpointMerchantWorkflow({tenantId:'merchant-a',workflowId:created.workflowId,stepId:'report',status:'COMPLETED',evidenceRef:'showroom://report-1',summary:'Evidence rendered'}); assert.equal(completed.state,'COMPLETED'); assert.equal(completed.chainValid,true);
  console.log('PASS MWF-04 durable evidence checkpoints complete with a valid hash chain');
  assert.throws(()=>workflow.getMerchantWorkflow('merchant-b',created.workflowId),/NOT_FOUND/);
  const second=workflow.createMerchantWorkflow({tenantId:'merchant-a',idempotencyKey:'mission-rollback',objective:'Rollback proof',steps:[{stepId:'prepare',label:'Prepare',engine:'orchestrator',approvalRequired:false}]});
  const rolled=workflow.rollbackMerchantWorkflow({tenantId:'merchant-a',workflowId:second.workflowId,reason:'operator stopped qualification',approvedBy:'operator-1'}); assert.equal(rolled.state,'ROLLED_BACK'); assert.equal(rolled.rollback.externalRollbackPerformed,false); assert.equal(rolled.checkpoints.at(-1)?.status,'ROLLED_BACK'); assert.equal(rolled.chainValid,true);
  console.log('PASS MWF-05 tenant isolation and explicit rollback remain fail-closed');
}
main().catch((e)=>{console.error(e);process.exit(1)});
