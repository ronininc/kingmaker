// AUTONOMY BRIDGE (WP1, contract cs-v2 §C2): the control surface RECORDS into the existing
// AutonomyGraduationRuntime and takes NO decisions from it.
//
//   - ensureClass(actionClass) with {reversible, movesMoney, externalWrite} from the EffectVerdict, so an
//     unsafe class is registered as never-graduatable by construction.
//   - recordConfirmedSuccess ONLY for an EXECUTED result whose post-condition was VERIFIED (never for an
//     assumed success, a failure, or an unverified run).
//   - No AUTO: nothing here calls authorizeRun or reads a class's level to skip a confirmation. The
//     Amendment V accuracy gate that would make a graduated AUTO safe is not built, so every non-READ,
//     non-direct-command call still goes through the broker's proposal.

import { join } from 'node:path';
import { AutonomyGraduationRuntime } from '../../autonomy-graduation-runtime.js';
import { getSqliteDir } from '../../../utils/runtime-paths.js';
import { logger } from '../../../utils/logging.js';
import type { EffectVerdict } from '../contracts.js';

export interface AutonomyBridge {
  recordOutcome(input: { tenantId: string; actionClass: string; verdict: Pick<EffectVerdict, 'reversible' | 'movesMoney' | 'externalWrite'>; status: 'EXECUTED' | 'FAILED'; verified: boolean; summary?: string }): { recorded: boolean; reason: string };
}

function defaultStorePath(): string {
  const fromEnv = String(process.env.SOLOMON_AUTONOMY_GRADUATION_STORE ?? '').trim();
  if (fromEnv) return fromEnv;
  try { return join(getSqliteDir(), 'autonomy-graduation-store.json'); } catch { return '.test-runtime/autonomy-graduation-store.json'; }
}

export function createAutonomyBridge(runtime?: AutonomyGraduationRuntime | null): AutonomyBridge {
  let rt: AutonomyGraduationRuntime | null = runtime ?? null;
  const get = (): AutonomyGraduationRuntime => (rt ??= new AutonomyGraduationRuntime(defaultStorePath()));
  return {
    recordOutcome(input) {
      const classId = String(input.actionClass ?? '').trim();
      if (!classId) return { recorded: false, reason: 'no_action_class' };
      try {
        get().ensureClass({
          classId,
          tenantId: input.tenantId,
          label: classId,
          safety: { reversible: input.verdict.reversible === true, movesMoney: input.verdict.movesMoney === true, externalWrite: input.verdict.externalWrite === true },
        });
        if (input.status !== 'EXECUTED') return { recorded: false, reason: 'not_executed' };
        if (input.verified !== true) return { recorded: false, reason: 'not_verified' };
        get().recordConfirmedSuccess({ classId, tenantId: input.tenantId, runSummary: String(input.summary ?? '').slice(0, 120) });
        return { recorded: true, reason: 'confirmed_verified_success' };
      } catch (error) {
        logger.warn('control-surface', 'autonomy record failed (never blocks the action)', { classId, error: error instanceof Error ? error.message : String(error) });
        return { recorded: false, reason: 'record_failed' };
      }
    },
  };
}
