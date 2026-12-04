import type { OutcomeRecord, OutcomeStatus, OutcomeSummary } from '../../../contracts/types.js';
import { recordOutcome } from '../storage/outcomes.js';
import {
  getOutcome,
  measureOutcome,
  type OutcomeRecord as MeasuredOutcomeRecord,
  type OutcomeStatus as MeasuredOutcomeStatus,
} from './outcome-runtime.js';

/**
 * MEASURED means the recorded status came out of evaluateOutcome comparing a real actualValue
 * against the expectation that was registered before the work ran. ASSERTED_UNVERIFIED means the
 * caller simply told us how it went and nothing checked that claim — the two must never be
 * presented as the same kind of evidence.
 */
export type OutcomeStatusSource = 'MEASURED' | 'ASSERTED_UNVERIFIED';

export interface OutcomeMeasurementRequest {
  outcomeId: string;
  actualValue: number;
  evidenceReference?: string;
}

export interface RecordedOutcomeResult {
  outcome: OutcomeRecord;
  summary: OutcomeSummary;
  statusSource: OutcomeStatusSource;
  status: OutcomeStatus;
  assertedStatus: OutcomeStatus | null;
  assertionOverridden: boolean;
  measurement: MeasuredOutcomeRecord | null;
  statusSourcePlain: string;
}

export interface RecordOutcomeWithMeasurementInput {
  decisionId: string;
  tenantId: string;
  summary: string;
  traceId: string;
  assertedStatus?: OutcomeStatus | null;
  measurement?: OutcomeMeasurementRequest | null;
  actionId?: string;
  operatorId?: string;
  notes?: string;
}

/**
 * The runtime verdict vocabulary is finer-grained than the decision-ledger one. PARTIAL collapses
 * to 'mixed' rather than 'success' and anything without a verdict collapses to 'unknown', so a
 * measurement can never widen into a success claim it did not earn.
 */
function recordedStatusFor(measured: MeasuredOutcomeStatus): OutcomeStatus {
  switch (measured) {
    case 'SUCCESS':
      return 'success';
    case 'PARTIAL':
      return 'mixed';
    case 'FAILED':
      return 'failure';
    case 'EXPECTED':
      return 'pending';
    default:
      return 'unknown';
  }
}

export function recordOutcomeWithMeasurement(input: RecordOutcomeWithMeasurementInput): RecordedOutcomeResult {
  const assertedStatus = input.assertedStatus ?? null;
  const optionalFields = {
    ...(input.actionId ? { actionId: input.actionId } : {}),
    ...(input.operatorId ? { operatorId: input.operatorId } : {}),
    ...(input.notes ? { notes: input.notes } : {}),
  };

  if (!input.measurement) {
    if (!assertedStatus) {
      throw new Error('FAIL_CLOSED: An outcome status or a measurement is required.');
    }

    const stored = recordOutcome({
      decisionId: input.decisionId,
      tenantId: input.tenantId,
      status: assertedStatus,
      summary: input.summary,
      traceId: input.traceId,
      ...optionalFields,
    });

    return {
      outcome: stored.outcome,
      summary: stored.summary,
      statusSource: 'ASSERTED_UNVERIFIED',
      status: assertedStatus,
      assertedStatus,
      assertionOverridden: false,
      measurement: null,
      statusSourcePlain: 'Status was supplied by the caller. No expected outcome was measured, so this claim is unverified.',
    };
  }

  if (!Number.isFinite(input.measurement.actualValue)) {
    throw new Error('FAIL_CLOSED: A finite actualValue is required to measure an outcome.');
  }

  // getOutcome fails closed on an unknown id; the tenant check is here because measureOutcome
  // addresses records by primary key alone and would otherwise cross tenant boundaries.
  const expectation = getOutcome(input.measurement.outcomeId);
  if (expectation.tenantId !== input.tenantId) {
    throw new Error('FAIL_CLOSED: Outcome expectation belongs to a different tenant.');
  }

  const measured = measureOutcome({
    outcomeId: input.measurement.outcomeId,
    actualValue: input.measurement.actualValue,
    evidenceSummary: input.summary,
    ...(input.measurement.evidenceReference ? { evidenceReference: input.measurement.evidenceReference } : {}),
  });

  const status = recordedStatusFor(measured.status);
  const stored = recordOutcome({
    decisionId: input.decisionId,
    tenantId: input.tenantId,
    status,
    summary: input.summary,
    traceId: input.traceId,
    ...optionalFields,
  });

  return {
    outcome: stored.outcome,
    summary: stored.summary,
    statusSource: 'MEASURED',
    status,
    assertedStatus,
    assertionOverridden: assertedStatus !== null && assertedStatus !== status,
    measurement: measured,
    statusSourcePlain: `Status was measured from ${measured.metricName}: expected ${measured.expectedValue}${measured.unit ? ` ${measured.unit}` : ''}, actual ${measured.actualValue}${measured.unit ? ` ${measured.unit}` : ''} (${measured.comparison}, success score ${measured.successScore}%).`,
  };
}
