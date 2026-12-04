import type { PolicyDecisionOutcome, PolicyDecisionRecord } from '../../../../contracts/types.js';
import { appendMetaPolicyDecision } from '../../storage/meta-governance.js';
import { mapPolicyRecord } from './shared.js';

type MetaPolicyDomain =
  | 'workspace_navigation'
  | 'governed_inquiry'
  | 'code_generation'
  | 'node_install'
  | 'node_execution'
  | 'runtime_update'
  | 'hardware_actuation'
  | 'outbound_action'
  | 'learning_boundary'
  | 'recovery';

function evaluateOutcome(domain: MetaPolicyDomain, input: Record<string, unknown>): {
  outcome: PolicyDecisionOutcome;
  reasonCode: string;
  detailPlain: string;
} {
  const ambiguous = input.requiredFieldsMissing === true || input.ambiguous === true;
  if (ambiguous) {
    return {
      outcome: 'BLOCKED',
      reasonCode: 'AMBIGUOUS_POLICY_INPUT',
      detailPlain: 'Policy evaluation blocked because required structure was missing or ambiguous.',
    };
  }

  switch (domain) {
    case 'workspace_navigation':
      return {
        outcome: 'ALLOWED',
        reasonCode: 'WORKSPACE_NAV_ALLOWED',
        detailPlain: 'Workspace navigation is allowed because it is not a privileged boundary.',
      };
    case 'governed_inquiry':
    case 'code_generation':
      if (input.promptLength && Number(input.promptLength) < 4) {
        return {
          outcome: 'BLOCKED',
          reasonCode: 'PROMPT_TOO_SHORT',
          detailPlain: 'Execution blocked because the prompt was too short to evaluate safely.',
        };
      }
      if (input.requestedOnline === true && input.internetMode !== 'LOCAL_ONLY') {
        return {
          outcome: 'BLOCKED',
          reasonCode: 'INTERNET_DISABLED',
          detailPlain: 'Execution blocked because online behavior was requested while internet mode was offline.',
        };
      }
      return {
        outcome: 'ALLOWED',
        reasonCode: 'GOVERNED_EXECUTION_ALLOWED',
        detailPlain: 'Execution is eligible to continue inside the governed pipeline.',
      };
    case 'node_install':
      if (input.hasManifest !== true || input.hasRuntimeHash !== true) {
        return {
          outcome: 'BLOCKED',
          reasonCode: 'NODE_INSTALL_PROOF_MISSING',
          detailPlain: 'Node installation was blocked because manifest or runtime-hash proof was missing.',
        };
      }
      return {
        outcome: 'ALLOWED',
        reasonCode: 'NODE_INSTALL_ALLOWED',
        detailPlain: 'Node installation proof is complete and the install can proceed.',
      };
    case 'node_execution':
      if (input.capabilityAllowed !== true) {
        return {
          outcome: 'BLOCKED',
          reasonCode: 'NODE_CAPABILITY_BLOCKED',
          detailPlain: 'Node execution was blocked because the requested capability is not permitted.',
        };
      }
      return {
        outcome: 'ALLOWED',
        reasonCode: 'NODE_EXECUTION_ALLOWED',
        detailPlain: 'Node execution is allowed inside the governed runtime.',
      };
    case 'runtime_update':
      if (input.runtimeHashVerified !== true) {
        return {
          outcome: 'BLOCKED',
          reasonCode: 'RUNTIME_HASH_MISMATCH',
          detailPlain: 'Runtime update was blocked because the payload hash was not verified.',
        };
      }
      return {
        outcome: 'ALLOWED',
        reasonCode: 'RUNTIME_UPDATE_ALLOWED',
        detailPlain: 'Runtime update may proceed because the payload-trust model verified successfully.',
      };
    case 'hardware_actuation':
      if (input.readinessState !== 'READY') {
        return {
          outcome: 'BLOCKED',
          reasonCode: 'HARDWARE_NOT_READY',
          detailPlain: 'Hardware actuation was blocked because the device was not in a ready state.',
        };
      }
      if (input.confirmed !== true) {
        return {
          outcome: 'ESCALATE',
          reasonCode: 'HARDWARE_CONFIRMATION_REQUIRED',
          detailPlain: 'Hardware actuation requires an explicit confirmation before execution.',
        };
      }
      return {
        outcome: 'ALLOWED',
        reasonCode: 'HARDWARE_ALLOWED',
        detailPlain: 'Hardware actuation passed readiness and confirmation checks.',
      };
    case 'outbound_action':
      if (typeof input.idempotencyKey !== 'string' || input.idempotencyKey.trim().length === 0) {
        return {
          outcome: 'BLOCKED',
          reasonCode: 'OUTBOUND_DEDUPE_REQUIRED',
          detailPlain: 'Outbound action was blocked because it did not include an idempotency key.',
        };
      }
      if (input.confirmed !== true) {
        return {
          outcome: 'ESCALATE',
          reasonCode: 'OUTBOUND_CONFIRMATION_REQUIRED',
          detailPlain: 'Outbound action requires an explicit confirmation before it can proceed.',
        };
      }
      return {
        outcome: 'ALLOWED',
        reasonCode: 'OUTBOUND_ALLOWED',
        detailPlain: 'Outbound action is allowed with confirmation and idempotency protection.',
      };
    case 'learning_boundary':
      if (input.bannedSource === true) {
        return {
          outcome: 'BLOCKED',
          reasonCode: 'LEARNING_SOURCE_BANNED',
          detailPlain: 'Learning promotion was blocked because the source is banned.',
        };
      }
      if (typeof input.confidence === 'number'
        && (!Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1)) {
        return {
          outcome: 'ESCALATE',
          reasonCode: 'LEARNING_CONFIDENCE_INVALID',
          detailPlain: 'Learning promotion requires review because confidence is not a finite value between 0 and 1.',
        };
      }
      if (typeof input.confidence === 'number' && input.confidence < 0.8) {
        return {
          outcome: 'ESCALATE',
          reasonCode: 'LEARNING_REVIEW_REQUIRED',
          detailPlain: 'Learning promotion requires review because confidence is below the automatic-accept threshold.',
        };
      }
      return {
        outcome: 'ALLOWED',
        reasonCode: 'LEARNING_ALLOWED',
        detailPlain: 'Learning source is approved for controlled registry intake.',
      };
    case 'recovery':
      if (input.resumable === true) {
        return {
          outcome: 'RESUME',
          reasonCode: 'SAFE_AUTO_RESUME',
          detailPlain: 'Recovery policy allows the paused workflow to resume automatically.',
        };
      }
      if (input.retryable === true) {
        return {
          outcome: 'RETRY',
          reasonCode: 'SAFE_RETRY_ALLOWED',
          detailPlain: 'Recovery policy allows a deterministic retry.',
        };
      }
      return {
        outcome: 'BLOCKED',
        reasonCode: 'RECOVERY_ATTENTION_REQUIRED',
        detailPlain: 'Recovery needs explicit attention before the workflow can proceed.',
      };
  }
}

export function evaluateMetaPolicy(params: {
  tenantId: string;
  userId: string;
  subjectType: string;
  subjectId: string;
  policyDomain: MetaPolicyDomain;
  input: Record<string, unknown>;
}): PolicyDecisionRecord {
  const outcome = evaluateOutcome(params.policyDomain, params.input);
  return mapPolicyRecord(
    appendMetaPolicyDecision({
      tenantId: params.tenantId,
      userId: params.userId,
      subjectType: params.subjectType,
      subjectId: params.subjectId,
      policyDomain: params.policyDomain,
      outcome: outcome.outcome,
      reasonCode: outcome.reasonCode,
      detailPlain: outcome.detailPlain,
      input: params.input,
    }),
  );
}
