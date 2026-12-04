// WP5 — the reminder scheduler. Every 15 s (an unref'd timer: it never keeps the process alive)
// it claims the reminders that are due and publishes ONE `reminder.due` event per reminder on the
// control-surface event bus (CS_KEYS.events, WP1). Claiming marks the reminder fired in the same
// governed transaction as its ledger row, guarded on status='pending', so a reminder fires exactly
// once even across overlapping ticks. Nothing is sent externally: the event reaches the owner's own
// Solomon surfaces (SSE /api/control/events) and nothing else.
//
// No event bus registered → the tick does nothing and the reminders stay pending (fail closed: a
// reminder is never marked fired when nobody could have been told).
import { CS_KEYS, getControlService, type ControlEventBus } from '../control-surface/contracts.js';
import { claimDueReminders, reopenReminder } from './goal-store.js';
import { logger } from '../../utils/logging.js';

export const REMINDER_TICK_MS = 15_000;

export async function runReminderTick(now: Date = new Date()): Promise<number> {
  const bus = getControlService<ControlEventBus>(CS_KEYS.events);
  if (!bus || typeof bus.publish !== 'function') return 0;
  let published = 0;
  for (const reminder of claimDueReminders(now)) {
    try {
      bus.publish({
        type: 'reminder.due',
        tenantId: reminder.tenantId,
        at: now.toISOString(),
        data: { reminderId: reminder.reminderId, userId: reminder.userId, text: reminder.text, dueAt: reminder.dueAt, goalId: reminder.goalId },
      });
      published += 1;
    } catch (error) {
      // The owner was not told: put it back so the next tick tries again.
      logger.warn('reminder-scheduler', 'reminder.due publish failed; reopening', { reminderId: reminder.reminderId, error: (error as Error)?.message });
      try { reopenReminder(reminder.tenantId, reminder.reminderId); } catch { /* next boot's tick will not see it; logged above */ }
    }
  }
  return published;
}

export interface ReminderScheduler { stop(): void; tick(): Promise<number> }

let active: ReturnType<typeof setInterval> | null = null;

export function startReminderScheduler(options: { intervalMs?: number; now?: () => Date } = {}): ReminderScheduler {
  const tick = async (): Promise<number> => {
    try { return await runReminderTick(options.now ? options.now() : new Date()); } catch (error) {
      // Typically "database not initialized" during boot; the next tick retries.
      logger.warn('reminder-scheduler', 'tick skipped', { error: (error as Error)?.message });
      return 0;
    }
  };
  if (active) clearInterval(active);
  active = setInterval(() => { void tick(); }, Math.max(1_000, options.intervalMs ?? REMINDER_TICK_MS));
  if (typeof active.unref === 'function') active.unref();
  return {
    stop() { if (active) { clearInterval(active); active = null; } },
    tick,
  };
}
