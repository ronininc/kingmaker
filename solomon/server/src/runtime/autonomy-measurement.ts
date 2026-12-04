// ── AUTONOMY MEASUREMENT — instrumentation ONLY for the documented release gates ──
//
// The autonomy doctrine names two numeric release gates in prose (see
// SOLOMON_HERMES_ADOPTION_PLAN.md and device-comms-send.ts): "99.99% → auto
// responses, 100% → auto money". Those are TARGETS. This module is the read-only
// MEASUREMENT scaffolding for them — and NOTHING more. It:
//
//   • reads the EXISTING append-only autonomy audit trail (AutonomyAuditRecord[]) and
//     class states; it never writes, never executes, never grants authority;
//   • reports the operational rates it can HONESTLY derive from that trail;
//   • carries the documented targets as reference constants;
//   • ALWAYS reports the gate as NOT earned (gateStatus: 'NOT_EARNED_MEASUREMENT_ONLY')
//     and money auto-execution as NEVER allowed — no measured value flips either. This
//     is the hard line the mission draws: "instrument, never claim earned … the agent
//     must never execute money … no threshold may be reported as met."
//
// The trust ladder itself (autonomy-graduation-runtime.ts, computeAutoGraduatable) is
// UNTOUCHED — this module only observes it. An accuracy-based gate (99.99%) cannot be
// derived from a trust-counter trail with no ground-truth label, so this instrument
// DISCLOSES that gap rather than papering a boolean over it.

import type { AutonomyAuditRecord, AutonomyClassState } from './autonomy-graduation-runtime.js';

/** The documented (prose) release targets, exposed as reference constants only. */
export const AUTO_RESPONSE_TARGET_RATE = 0.9999;
/** Auto-money target. Present for disclosure ONLY — money auto-execution is never allowed. */
export const AUTO_MONEY_TARGET_RATE = 1.0;

/** The only gate status this instrument ever reports. It never earns a gate. */
export type AutonomyGateStatus = 'NOT_EARNED_MEASUREMENT_ONLY';

export interface ClassAutonomyMeasurement {
  classId: string;
  /** Re-derived safety: a money/irreversible/external-write class can never graduate. */
  autoGraduatable: boolean;
  confirmedSuccesses: number;
  threshold: number;
  /** Observed run outcomes from the audit trail (counts, not claims). */
  autoExecutions: number;
  confirmExecutions: number;
  confirmRequired: number;
  autoBlockedUnsafe: number;
  graduations: number;
  /** Runs that reached a run decision (auto-exec + confirm-exec + confirm-required). */
  decidedRuns: number;
  /**
   * OBSERVED autonomy rate = autoExecutions / decidedRuns — how often this class ran
   * without a per-run confirm. This is an OPERATIONAL observation, NOT an accuracy
   * measurement, and NEVER a statement that a gate is met. 0 when no runs are decided.
   */
  observedAutonomyRate: number;
  /** True only for a graduatable class; money/irreversible/external-write is always false. */
  moneyAutoExecutionAllowed: false;
}

export interface AutonomyRateMeasurement {
  generatedAt: string;
  /** This whole readout is advisory/measurement-only. */
  advisoryOnly: true;
  measurementOnly: true;
  /** The gate is NEVER reported as met by this instrument, whatever the measured rate. */
  gateStatus: AutonomyGateStatus;
  thresholdReportedAsMet: false;
  /** The agent never executes money — no measurement flips this. */
  moneyAutoExecutionAllowed: false;
  autoResponseTargetRate: number;
  autoMoneyTargetRate: number;
  totalAuditRecords: number;
  classes: ClassAutonomyMeasurement[];
  aggregate: {
    autoExecutions: number;
    decidedRuns: number;
    observedAutonomyRate: number;
  };
  /** Why the documented accuracy gate is not — and must not be — reported as met here. */
  disclosure: string;
}

function countKind(records: AutonomyAuditRecord[], classId: string, kind: AutonomyAuditRecord['kind']): number {
  return records.filter((r) => r.classId === classId && r.kind === kind).length;
}

/**
 * Measure the autonomy trust ladder from its EXISTING audit trail + class states.
 * Pure and read-only. The result is instrumentation: it never asserts a gate is met,
 * never allows money auto-execution, and never mutates the ladder.
 */
export function measureAutonomyRate(
  records: AutonomyAuditRecord[],
  classes: AutonomyClassState[],
  nowIso: string = new Date().toISOString(),
): AutonomyRateMeasurement {
  const classMeasurements: ClassAutonomyMeasurement[] = classes.map((cls) => {
    const autoExecutions = countKind(records, cls.classId, 'AUTO_EXECUTION');
    const confirmExecutions = countKind(records, cls.classId, 'CONFIRM_EXECUTION');
    const confirmRequired = countKind(records, cls.classId, 'CONFIRM_REQUIRED');
    const autoBlockedUnsafe = countKind(records, cls.classId, 'AUTO_BLOCKED_UNSAFE');
    const graduations = countKind(records, cls.classId, 'GRADUATION');
    const decidedRuns = autoExecutions + confirmExecutions + confirmRequired;
    const observedAutonomyRate = decidedRuns > 0 ? autoExecutions / decidedRuns : 0;
    return {
      classId: cls.classId,
      autoGraduatable: cls.autoGraduatable,
      confirmedSuccesses: cls.confirmedSuccesses,
      threshold: cls.threshold,
      autoExecutions,
      confirmExecutions,
      confirmRequired,
      autoBlockedUnsafe,
      graduations,
      decidedRuns,
      observedAutonomyRate,
      moneyAutoExecutionAllowed: false,
    };
  });

  const aggAuto = classMeasurements.reduce((s, c) => s + c.autoExecutions, 0);
  const aggDecided = classMeasurements.reduce((s, c) => s + c.decidedRuns, 0);

  return {
    generatedAt: nowIso,
    advisoryOnly: true,
    measurementOnly: true,
    gateStatus: 'NOT_EARNED_MEASUREMENT_ONLY',
    thresholdReportedAsMet: false,
    moneyAutoExecutionAllowed: false,
    autoResponseTargetRate: AUTO_RESPONSE_TARGET_RATE,
    autoMoneyTargetRate: AUTO_MONEY_TARGET_RATE,
    totalAuditRecords: records.length,
    classes: classMeasurements,
    aggregate: {
      autoExecutions: aggAuto,
      decidedRuns: aggDecided,
      observedAutonomyRate: aggDecided > 0 ? aggAuto / aggDecided : 0,
    },
    disclosure:
      'MEASUREMENT ONLY. The observedAutonomyRate is an operational count of how often a ' +
      'class ran without a per-run confirm — NOT an accuracy measurement. The documented ' +
      `${AUTO_RESPONSE_TARGET_RATE * 100}% auto-response and ${AUTO_MONEY_TARGET_RATE * 100}% ` +
      'auto-money gates require a ground-truth accuracy signal this trust-ladder trail does ' +
      'not carry, so neither gate is — or ever is — reported as met here. Money auto-execution ' +
      'is never allowed regardless of any measured value; the guardrail lives in ' +
      'computeAutoGraduatable and is untouched by this instrument.',
  };
}
