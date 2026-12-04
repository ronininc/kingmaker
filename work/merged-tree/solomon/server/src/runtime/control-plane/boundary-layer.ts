import type { BoundaryActionClass, BoundaryActionRecord } from '../../../../contracts/types.js';
import { appendMetaBoundaryAction } from '../../storage/meta-governance.js';
import { mapBoundaryActionRecord } from './shared.js';

const BOUNDARY_CLASSES = new Set<BoundaryActionClass>([
  'READ_ONLY',
  'INTERNAL_MUTATION',
  'OUTBOUND_SIDE_EFFECT',
  'DEVICE_ACTUATION',
]);

function requiredBoundaryLabel(value: string, field: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(`FAIL_CLOSED: Boundary action requires a non-empty ${field}.`);
  return normalized;
}

export function recordBoundaryAction(params: {
  tenantId: string;
  userId: string;
  boundaryType: string;
  boundaryClass: BoundaryActionClass;
  direction: 'INGRESS' | 'EGRESS';
  targetLabel: string;
  request: Record<string, unknown>;
  result: Record<string, unknown>;
  outcome: string;
}): BoundaryActionRecord {
  const tenantId = requiredBoundaryLabel(params.tenantId, 'tenantId');
  const userId = requiredBoundaryLabel(params.userId, 'userId');
  const boundaryType = requiredBoundaryLabel(params.boundaryType, 'boundaryType');
  const targetLabel = requiredBoundaryLabel(params.targetLabel, 'targetLabel');
  const outcome = requiredBoundaryLabel(params.outcome, 'outcome');
  if (!BOUNDARY_CLASSES.has(params.boundaryClass)) {
    throw new Error(`FAIL_CLOSED: Unknown boundary class "${String(params.boundaryClass)}".`);
  }
  if (params.direction !== 'INGRESS' && params.direction !== 'EGRESS') {
    throw new Error(`FAIL_CLOSED: Unknown boundary direction "${String(params.direction)}".`);
  }
  return mapBoundaryActionRecord(
    appendMetaBoundaryAction({
      tenantId,
      userId,
      boundaryType,
      boundaryClass: params.boundaryClass,
      direction: params.direction,
      targetLabel,
      request: params.request,
      result: params.result,
      outcome,
    }),
  );
}
