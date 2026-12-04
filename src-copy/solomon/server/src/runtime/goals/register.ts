// WP5 — registerGoals(): the 'goals' tool provider, CS_KEYS.goals (GoalContextProvider) and the
// reminder scheduler. Tables are created lazily on first use, so this is safe to call before the
// database is initialised (server/src/index.ts mounts routes before bootstrap() opens the DB).
import { CS_KEYS, getControlService, registerControlService, registerToolProvider, type ActionBroker } from '../control-surface/contracts.js';
import { ensureGoalContinuation } from './goal-confirm.js';
import { createGoalProvider } from './goal-provider.js';
import { createGoalContextProvider } from './goal-context.js';
import { startReminderScheduler, type ReminderScheduler } from './reminder-scheduler.js';

let scheduler: ReminderScheduler | null = null;

export function registerGoals(options: { startScheduler?: boolean } = {}): { scheduler: ReminderScheduler | null } {
  registerToolProvider(createGoalProvider());
  registerControlService(CS_KEYS.goals, createGoalContextProvider());
  // The owner's yes on a goal read-back runs through this continuation (also wired lazily per turn, in case
  // the broker is registered after this call).
  const broker = getControlService<ActionBroker>(CS_KEYS.broker);
  if (broker) ensureGoalContinuation(broker);
  if (options.startScheduler !== false && !scheduler) scheduler = startReminderScheduler();
  return { scheduler };
}

/** Test seam. */
export function __stopGoalScheduler(): void { scheduler?.stop(); scheduler = null; }
