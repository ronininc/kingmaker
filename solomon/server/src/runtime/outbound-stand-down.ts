// STAND DOWN STOPS OUTBOUND (outbound slice 2, plan §6).
//
// Every stand-down — the ControlSurfaceDock button, "stand down" by voice, the hotkey, the rate-limit
// auto-disarm — lands in ArmingController's disarm branch, which calls onStandDown listeners after the disarm
// persists. This one stops outbound for that tenant with the reason "stand down (<why>)".
//
// One-way by construction: a TRIPPED outbound stays TRIPPED (its re-arm still needs the readback), a STOPPED
// one is left as it is, and arming device control never re-arms outbound (onStandDown never fires on arm).
import { onStandDown } from './control-surface/authority/arming.js';
import { getOutboundControl, stopOutbound } from './outbound/control.js';

let unsubscribe: (() => void) | null = null;

/** Idempotent. Returns the unregister (tests). */
export function registerOutboundStandDown(): () => void {
  if (unsubscribe) return unsubscribe;
  const off = onStandDown(({ tenantId, userId, reason }) => {
    // Only an ARMED outbound has anything to stop; this also keeps tenants that never used outbound untouched.
    if (getOutboundControl(tenantId).state !== 'ARMED') return;
    stopOutbound(tenantId, String(userId ?? '').trim() || 'stand-down', `stand down (${reason})`);
  });
  unsubscribe = () => { off(); unsubscribe = null; };
  return unsubscribe;
}
