// ARMING / KILL SWITCH (WP1, contract cs-v2 §C6). Per tenant, persisted in cs_arming, default ARMED.
//
// Anyone may DISARM — the stand-down keyword, a turn, the hotkey, the tray, the UI, or POST
// /api/control/disarm from any local caller — because stopping is always the safe direction. A disarm:
//   1. persists ARMED=false (so a restart stays stood down),
//   2. cancels every PENDING proposal, voids every unused approval and aborts every running continuation
//      (the broker's onDisarm hook),
//   3. calls shutdown() on EVERY registered tool provider (close sessions, browsers, child processes),
//   4. writes a ledger row and publishes arming.changed.
// Re-arming needs canAuthorize() (a verified owner voice or a typed/UI operator).
//
// Other packages may subscribe to every stand-down with onStandDown() (outbound slice 2 stops outbound there).
// Listeners run after the disarm persists, each in its own try/catch, and only on DISARM: arming never calls them.

import { canAuthorize, listToolProviders, type ControlEventBus, type Principal, type ToolProvider } from '../contracts.js';
import type { ControlAudit } from './control-audit.js';
import type { ProposalStore } from './proposal-store.js';
import { logger } from '../../../utils/logging.js';

export interface StandDownEvent { tenantId: string; userId: string; reason: string }
const standDownListeners = new Set<(event: StandDownEvent) => void>();

/** Run `fn` on every stand-down, whoever asked and however (dock, voice, hotkey, rate-limit auto-disarm). Returns the unsubscribe. */
export function onStandDown(fn: (event: StandDownEvent) => void): () => void {
  standDownListeners.add(fn);
  return () => { standDownListeners.delete(fn); };
}

export const SPOKEN_REARM_REFUSED = "Only my owner can re-arm device control. Say it in your own voice, or press Arm on the screen.";
export const SPOKEN_ARMED = 'Device control is armed again.';

export interface ArmingDeps {
  store: ProposalStore;
  audit: ControlAudit;
  events: ControlEventBus;
  nowIso: () => string;
  /** Broker hook: cancel PENDING, void approvals, abort continuations. Returns how many proposals it cancelled. */
  onDisarm: (tenantId: string, reason: string, principal: Principal) => number;
  providers?: () => ToolProvider[];
}

export class ArmingController {
  private readonly providers: () => ToolProvider[];
  constructor(private readonly deps: ArmingDeps) { this.providers = deps.providers ?? listToolProviders; }

  isArmed(tenantId: string): boolean {
    try { return this.deps.store.getArming(tenantId).armed; } catch { return false; } // storage down → fail closed (disarmed)
  }

  setArmed(input: { tenantId: string; armed: boolean; principal: Principal; reason: string }): { ok: boolean; spoken: string } {
    const reason = String(input.reason ?? '').trim() || (input.armed ? 'arm' : 'stand_down');
    if (input.armed) {
      if (!canAuthorize(input.principal) || input.principal.tenantId !== input.tenantId) {
        this.deps.audit.record({ tenantId: input.tenantId, userId: input.principal.userId, event: 'arm_refused', principal: input.principal, status: 'REFUSED', reason: 'needs_owner' });
        return { ok: false, spoken: SPOKEN_REARM_REFUSED };
      }
      this.deps.store.setArming(input.tenantId, true, input.principal.userId, reason);
      this.deps.audit.record({ tenantId: input.tenantId, userId: input.principal.userId, event: 'armed', principal: input.principal, status: 'ARMED', reason });
      this.deps.events.publish({ type: 'arming.changed', tenantId: input.tenantId, at: this.deps.nowIso(), data: { armed: true, reason, principalKind: input.principal.kind } });
      return { ok: true, spoken: SPOKEN_ARMED };
    }

    // DISARM — never refused, whoever asks. Persist first so nothing new can start while we clean up.
    try { this.deps.store.setArming(input.tenantId, false, input.principal.userId, reason); }
    catch (error) { logger.error('control-surface', 'failed to persist DISARMED (continuing with in-memory stand-down)', { error: error instanceof Error ? error.message : String(error) }); }
    for (const listener of [...standDownListeners]) {
      try { listener({ tenantId: input.tenantId, userId: input.principal.userId, reason }); }
      catch (error) { logger.error('control-surface', 'a stand-down listener failed', { error: error instanceof Error ? error.message : String(error) }); }
    }
    let cancelled = 0;
    try { cancelled = this.deps.onDisarm(input.tenantId, reason, input.principal); }
    catch (error) { logger.error('control-surface', 'disarm cleanup failed', { error: error instanceof Error ? error.message : String(error) }); }
    let shutdowns = 0;
    for (const provider of this.providers()) {
      if (typeof provider.shutdown !== 'function') continue;
      shutdowns += 1;
      try {
        void Promise.resolve(provider.shutdown()).catch((error) => logger.warn('control-surface', `provider ${provider.providerId} shutdown failed`, { error: error instanceof Error ? error.message : String(error) }));
      } catch (error) {
        logger.warn('control-surface', `provider ${provider.providerId} shutdown threw`, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    this.deps.audit.record({ tenantId: input.tenantId, userId: input.principal.userId, event: 'disarmed', principal: input.principal, status: 'DISARMED', reason, preview: `cancelled=${cancelled} providers=${shutdowns}` });
    this.deps.events.publish({ type: 'arming.changed', tenantId: input.tenantId, at: this.deps.nowIso(), data: { armed: false, reason, cancelled, principalKind: input.principal.kind } });
    const plural = cancelled === 1 ? '' : 's';
    return {
      ok: true,
      spoken: `Standing down. ${cancelled > 0 ? `I cancelled ${cancelled} pending request${plural} and ` : 'I '}stopped device control. Say "Solomon, arm device control" or press Arm when you want me back.`,
    };
  }
}
