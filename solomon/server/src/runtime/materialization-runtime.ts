import { listOperatingState, type OperatingSurface } from '../storage/operating-system.js';
import { buildAttackOrder, type AttackOrderReport } from './attack-order-engine.js';
import { buildFounderOperationsBriefing, type FounderOperationsBriefing } from './founder-operations.js';
import {
  createTransformationPlan,
  materializeTransformationPlan,
  type TransformationMaterialization,
  type TransformationPlan,
} from './transformation-engine.js';

export interface AutonomousMaterializationRequest {
  tenantId?: string;
  surface?: OperatingSurface;
  request: string;
  approved: boolean;
  /**
   * The authenticated operator asking. Threaded into the Kingmaker lifecycle as its requester so the
   * distinct-approver rule on a YELLOW brief binds that operator (they cannot approve their own request).
   */
  requesterUserId?: string;
}

export interface AutonomousMaterializationResult {
  approved: boolean;
  plan: TransformationPlan;
  materialized?: TransformationMaterialization;
  attackOrder?: AttackOrderReport;
  founderBriefing?: FounderOperationsBriefing;
  responsePlain: string;
}

export function runAutonomousMaterialization(input: AutonomousMaterializationRequest): AutonomousMaterializationResult {
  const plan = createTransformationPlan({
    tenantId: input.tenantId,
    surface: input.surface,
    request: input.request,
  });

  if (!input.approved) {
    return {
      approved: false,
      plan,
      responsePlain: [
        'Transformation plan created.',
        '',
        `Verdict: ${plan.verdict}`,
        `Confidence: ${plan.confidence}%`,
        `Domain: ${plan.domain}`,
        '',
        plan.askToExecute,
      ].join('\n'),
    };
  }

  const materialized = materializeTransformationPlan(plan, { requesterUserId: input.requesterUserId });
  const state = listOperatingState(plan.tenantId);
  const attackOrder = buildAttackOrder(state, 12);
  const founderBriefing = buildFounderOperationsBriefing(state);

  const top = attackOrder.topItems[0];
  const responsePlain = [
    'Approved transformation materialized.',
    '',
    `Project: ${materialized.projectId}`,
    `Objective: ${materialized.objectiveId}`,
    `Tasks created: ${materialized.taskIds.length}`,
    materialized.founderReviewId ? `Founder review: ${materialized.founderReviewId}` : 'Founder review: not required',
    '',
    top ? `Attack first: ${top.title}` : 'Attack order: no active item detected',
    top ? `Why: ${top.reasonPlain}` : '',
    '',
    founderBriefing.morningBriefingPlain,
  ].filter(Boolean).join('\n');

  return {
    approved: true,
    plan,
    materialized,
    attackOrder,
    founderBriefing,
    responsePlain,
  };
}
