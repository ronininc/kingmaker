import { createHash } from 'node:crypto';
import { appendLedger } from '../storage/ledger.js';
// EXECUTE A GOVERNED DELEGATION — the one path both the /api/delegation route and the conductor's
// user-gated hand-off run: compose → the PLAYBOOK-driven runner → the COMBINED verifier (basic +
// the model's failure-detection + a schema pass) → the spine → GROUND the output → DISTILL. Nothing
// is certified by the brain; nothing is auto-acted. Extracted so the gate and the endpoint never drift.

import { composeTaskPacket, delegateToExternalBrain, type AcceptanceVerifier, type BrainId, type ComposeTaskPacketInput, type GovernedDelegationResult, type BrainRunner } from './external-brain-delegation.js';
import { loadBrainRunner, basicOutputVerifier } from '../providers/brain-runner.js';
import { playbookFailureChecks } from './ai-model-playbook.js';
import { getKimiModel } from './inference/kimi-provider.js';
import { makeStrongVerifier, type JsonSchema } from './delegation-verification.js';
import { groundDelegatedOutput, type GroundedDelegation } from './delegation-grounding.js';
import { distillDelegation } from './delegation-distillation.js';
import { prepareLocalHelperWork, verifyScheduleReply, localWorkHasCompleteOutput, type LocalHelperWork } from './local-first-helper.js';
import { openEngineReporter } from './engine-pane-reporter.js';
import { decideCloudAssistance, deriveTaskRequirements } from './task-capability-selector.js';
import { getRuntimeCapacityPlan } from './runtime-capacity-plan.js';

export interface DelegationRunResult {
  result: GovernedDelegationResult;
  grounded: GroundedDelegation | null;
  brain: BrainId;
  receiptId?: string;
  localWork?: LocalHelperWork;
  cloudDecision?: string;
  helperAttempted?: boolean;
}

/** Run one composed delegation request under full governance. `rehydrate` maps tokens back to real
 *  values on the grounded output (business-egress path); omit for plain tasks. */
export async function executeDelegationRequest(
  input: { tenantId?: string; plan: ComposeTaskPacketInput; brain: BrainId; jsonSchema?: JsonSchema; rehydrate?: (text: string) => string; cloudPolicy?: 'never'|'auto'|'requested' },
  deps: { prepareLocal?:typeof prepareLocalHelperWork; runner?:BrainRunner|null } = {},
): Promise<DelegationRunResult> {
  const brain = input.brain;
  const reporter=openEngineReporter({engine:'DECISION',title:'Local-first selector',suffix:String(Date.now())});
  reporter.frame('Running local engines before considering a membership helper.');
  const localWork=await (deps.prepareLocal ?? prepareLocalHelperWork)(input.tenantId,input.plan);
  const policy=input.cloudPolicy ?? 'requested';
  const taskRequirements=deriveTaskRequirements({text:input.plan.goal,route:'unknown'});
  const capacity=getRuntimeCapacityPlan();
  const localConfidence=localWork.status==='VERIFIED' ? 1 : localWork.status==='DRAFT' ? 0.6 : localWork.status==='PARTIAL' ? 0.35 : 0;
  const localCapacitySufficient=taskRequirements.resourceClass==='LIGHT'
    ? true
    : capacity===null ? null
      : taskRequirements.resourceClass==='HEAVY'
        ? Boolean(capacity.selectedModel)&&capacity.executionMode==='BOUNDED_CONCURRENT'
        : Boolean(capacity.selectedModel);
  const automaticCloud=decideCloudAssistance({
    localConfidence,localCapacitySufficient,
    independentSourceCount:taskRequirements.needsIndependentSources?(localWork.status==='VERIFIED'?2:0):null,
    independentSourcesRequired:taskRequirements.needsIndependentSources,
    sensitive:false,cloudAvailable:Object.hasOwn(deps,'runner')?deps.runner!==null:true,
  });
  const useCloud=policy==='requested'||(policy==='auto'&&automaticCloud.eligible);
  const cloudDecision=policy==='never'?'Local-only request; no cloud calls.':policy==='requested'?'Operator requested a supplementary helper check.':automaticCloud.reason;
  let plan=input.plan;
  if(localWork.expectedSchedule && useCloud) plan={...plan,outputContract:'Only JSON with jobs (array of objects with id string, start number, finish number), completion (number), criticalPath (array of job IDs). Calculate all values independently from the task. No Markdown fences.'};
  const composed = composeTaskPacket(plan);
  if(!useCloud) {
    reporter.settle(localWorkHasCompleteOutput(localWork),cloudDecision);
    return {brain,grounded:null,localWork,cloudDecision,helperAttempted:false,result:{taskId:composed.packet.taskId,brain,status:'LOCAL_ONLY',advisory:true,output:null,acceptance:[],approved:false,reason:cloudDecision,redactions:composed.redactions},receiptId:localWork.receiptId};
  }
  reporter.frame(`${cloudDecision} Local work is retained.`,{localReceiptId:localWork.receiptId});

  const strong = input.jsonSchema ? makeStrongVerifier({ jsonSchema: input.jsonSchema }) : null;
  const verifier: AcceptanceVerifier = async (packet, output) => {
    const basic = await basicOutputVerifier(packet, output);
    // The kimi lane serves whichever cloud model SOLOMON_KIMI_MODEL names — verify against that model's playbook, as the driver did.
    const playbook = playbookFailureChecks(brain === 'kimi' ? getKimiModel() : brain, output, packet);
    const strongChecks = strong ? await strong(packet, output) : [];
    return [...basic, ...playbook, ...strongChecks, ...(localWork.expectedSchedule?[{criterion:'Every schedule field matches the local dependency solver',met:verifyScheduleReply(localWork.expectedSchedule,output)}]:[])];
  };

  const runner = Object.hasOwn(deps,'runner') ? deps.runner : await loadBrainRunner(input.tenantId);
  const result = await delegateToExternalBrain(composed, {
    brain,
    runner,
    verifier,
    onResult: (r, packet) => distillDelegation(r, packet),
  });

  let grounded: GroundedDelegation | null = null;
  if (result.output) {
    const restored = input.rehydrate ? input.rehydrate(result.output) : result.output;
    grounded = groundDelegatedOutput({ query: input.plan.goal, output: restored, brain });
  }
  const receiptId = input.tenantId ? appendLedger({ tenantId: input.tenantId, userId: 'solomon-delegation', recordType: 'ACTION',
    requestPayload: { action: 'helper.delegate', brain, taskId: result.taskId, goalHash: createHash('sha256').update(input.plan.goal).digest('hex'),localReceiptId:localWork.receiptId,cloudDecision },
    responsePayload: { status: result.status, approved: result.approved, outputReceived: Boolean(result.output), outputHash: result.output ? createHash('sha256').update(result.output).digest('hex') : null, reason: result.reason, autoActions: false,localPreserved:Boolean(localWork.output),transport:process.env.SOLOMON_HELPER_TRANSPORT==='browser'?'browser':'membership',paidFallback:false },
  }).id : undefined;
  reporter.settle(Boolean(result.output) || localWorkHasCompleteOutput(localWork),result.output?'Local work and helper reply returned.':`Helper failed. Local ${localWork.status.toLowerCase()} retained.`);
  return { result, grounded, brain, receiptId,localWork,cloudDecision,helperAttempted:true };
}
