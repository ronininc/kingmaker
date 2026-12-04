// PENDING DEVICE ACTION — the spoken propose -> yes -> execute gate for device writes driven by voice
// (ghost-os Mac control, WhatsApp send). A voice turn that PROPOSES a device action arms exactly one
// pending entry for its conversation; nothing touches the device until the operator's NEXT turn is a
// plain yes. A "no" cancels it; any other turn drops it (a stale yes must never fire something the
// operator has moved on from). Claiming is atomic (take = read + delete) so a double "yes" can never
// run the same write twice. Mirrors pending-delegation.ts: pure, in-process, tenant-namespaced, TTL'd.

import type { DeviceAction } from './device-action-governance.js';
import type { GhostHandsPlan } from './ghost-hands-lane.js';
import { normalizeTenantId } from './tenant-context.js';

export type PendingDeviceAction =
  | {
      kind: 'mac_control';
      action: DeviceAction;
      app: string;
      /** The committing step the operator's yes authorises (-1 when the action only opens + reads). */
      confirmStepIndex: number;
      element: string | null;
      narration: string;
      armedAtMs: number;
    }
  | {
      kind: 'whatsapp_send';
      chatTitle: string;
      message: string;
      account: string;
      /** 'desktop' = the WhatsApp app on this Mac, driven by ghost-os; absent/'web' = the signed-in WhatsApp Web portal. */
      transport?: 'web' | 'desktop';
      narration: string;
      armedAtMs: number;
    }
  | {
      /** Sol Ghost acting where an app is open (ghost-hands-lane.ts): the exact flow read back, one yes runs it once,
       *  each click its own gated commit. */
      kind: 'ghost_hands';
      plan: GhostHandsPlan;
      narration: string;
      armedAtMs: number;
    };

// Device writes expire fast: a yes minutes later is more likely about something else.
export const PENDING_DEVICE_TTL_MS = 5 * 60_000;
const store = new Map<string, PendingDeviceAction>();
const key = (tenantId: string, conversationId: string): string => `${normalizeTenantId(tenantId)}␟${conversationId}`;

export function armPendingDeviceAction(tenantId: string, conversationId: string, pending: PendingDeviceAction): void {
  store.set(key(tenantId, conversationId), pending);
}

export function peekPendingDeviceAction(tenantId: string, conversationId: string, nowMs: number = Date.now()): PendingDeviceAction | null {
  const k = key(tenantId, conversationId);
  const p = store.get(k);
  if (!p) return null;
  if (nowMs - p.armedAtMs > PENDING_DEVICE_TTL_MS) { store.delete(k); return null; }
  return p;
}

/** Atomically claim (read + delete) the pending action — the only way an execute path may obtain it. */
export function takePendingDeviceAction(tenantId: string, conversationId: string, nowMs: number = Date.now()): PendingDeviceAction | null {
  const p = peekPendingDeviceAction(tenantId, conversationId, nowMs);
  if (p) store.delete(key(tenantId, conversationId));
  return p;
}

export function clearPendingDeviceAction(tenantId: string, conversationId: string): void {
  store.delete(key(tenantId, conversationId));
}

export function __resetPendingDeviceActionsForTests(): void { store.clear(); }
