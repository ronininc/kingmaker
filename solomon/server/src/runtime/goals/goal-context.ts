// WP5 — GoalContextProvider (CS_KEYS.goals): the agent loop's view of the owner's goals.
//   activeGoals  active goals, priority desc → nearest due date → most recently touched; limit 5.
//   recordOutcome  appends a goal event (advanced / failed / neutral) and a goal.outcome ledger row,
//                  only for a goal that belongs to that tenant AND user.
import type { GoalContextProvider, GoalSummary } from '../control-surface/contracts.js';
import { listActiveGoalsOrdered, recordGoalOutcome } from './goal-store.js';

export function createGoalContextProvider(): GoalContextProvider {
  return {
    async activeGoals(tenantId: string, userId: string, limit = 5): Promise<GoalSummary[]> {
      return listActiveGoalsOrdered(tenantId, userId, limit).map((goal) => ({
        goalId: goal.goalId, title: goal.title, horizon: goal.horizon, dueAt: goal.dueAt,
        priority: goal.priority, status: goal.status, keywords: [...goal.keywords],
      }));
    },
    async recordOutcome(input) {
      recordGoalOutcome({
        tenantId: input.tenantId, userId: input.userId, goalId: input.goalId, runId: input.runId,
        outcome: input.outcome, note: input.note,
        actor: { principalKind: 'system', principalReason: 'system' },
      });
    },
  };
}
