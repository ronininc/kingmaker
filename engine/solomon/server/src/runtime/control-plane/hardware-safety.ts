import type { HardwareSafetyDecision } from '../../../../contracts/types.js';
import { appendMetaHardwareSafety } from '../../storage/meta-governance.js';

function requireAuditIdentifier(value: string, field: string): string {
  const normalized = value.trim();
  if (!normalized) {
    throw new Error(`FAIL_CLOSED: Hardware safety requires a non-empty ${field}.`);
  }
  return normalized;
}

export function evaluateHardwareSafety(params: {
  tenantId: string;
  userId: string;
  deviceClass: string;
  actionType: string;
  readinessState: string;
  confirmed?: boolean;
}): HardwareSafetyDecision {
  const tenantId = requireAuditIdentifier(params.tenantId, 'tenantId');
  const userId = requireAuditIdentifier(params.userId, 'userId');
  const deviceClass = requireAuditIdentifier(params.deviceClass, 'deviceClass');
  const actionType = requireAuditIdentifier(params.actionType, 'actionType');
  let outcome: HardwareSafetyDecision['outcome'];
  let reasonPlain: string;
  if (params.readinessState !== 'READY') {
    outcome = 'BLOCKED';
    reasonPlain = 'Hardware actuation was blocked because the device is not ready.';
  } else if (params.confirmed !== true) {
    outcome = 'CONFIRM_REQUIRED';
    reasonPlain = 'Hardware actuation requires an explicit confirmation before execution.';
  } else {
    outcome = 'ALLOWED';
    reasonPlain = 'Hardware actuation passed readiness and confirmation checks.';
  }
  return appendMetaHardwareSafety({
    tenantId,
    userId,
    deviceClass,
    actionType,
    readinessState: params.readinessState,
    outcome,
    reasonPlain,
  });
}
