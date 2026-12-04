// Live wiring for Solomon's digital immune system. Ties the pure self-hardening loop to the
// governed store and to the guardrail/egress capture points. Everything here is best-effort
// and fail-open: a blocked attack must NEVER slow or break the governed rail that reports it.
import {
  captureAttack,
  hardenUntilImmune,
  registerImmunity,
  hydrateShield,
  immuneMemorySnapshot,
  screenAgainstImmunity,
  type AttackVector,
} from './self-hardening-runtime.js';
import {
  persistCapturedAttack,
  persistShield,
  loadPersistedShields,
  listCapturedAttacks,
} from '../storage/self-hardening-store.js';
import { reportBreachDefended } from './kingmaker-alert-broadcast.js';

let _initialized = false;

/** Boot-time: rebuild immune memory from durable storage so hardening survives restarts. */
export function initSelfHardening(): { restoredShields: number } {
  if (_initialized) return { restoredShields: immuneMemorySnapshot().length };
  _initialized = true;
  try {
    const shields = loadPersistedShields();
    for (const shield of shields) hydrateShield(shield);
    return { restoredShields: shields.length };
  } catch {
    // No DB yet / cold store — the immune system simply starts empty and relearns.
    return { restoredShields: 0 };
  }
}

/**
 * Capture point — call when a guardrail/egress detector BLOCKS something. Runs the full
 * capture → analyze → forge → red-team → immune loop off the hot path (deferred, wrapped),
 * persists the result, and installs the shield. Never throws.
 */
export function captureRailBlock(input: { stage: string; content: string; reasons: string[]; tenantId?: string }): void {
  const content = typeof input.content === 'string' ? input.content : '';
  if (!content.trim()) return;
  const tenantId = input.tenantId && input.tenantId.trim() ? input.tenantId.trim() : 'primary';
  const reason = (Array.isArray(input.reasons) ? input.reasons : []).join(',') || 'blocked';
  const run = () => {
    try {
      const sig = captureAttack({ tenantId, stage: input.stage, payload: content, detectorReason: reason });
      const result = hardenUntilImmune(sig);
      persistCapturedAttack(tenantId, result.attack, result.analysis, result.attack.status);
      if (result.immune) {
        persistShield(tenantId, result.shield);
        registerImmunity(result);
      }
      // Report to Kingmaker AFTER I have already defended myself — one-way broadcast,
      // sanitized (vector/stage/outcome only, no payload or customer data).
      reportBreachDefended({ vector: result.analysis.vector, stage: input.stage, immune: result.immune, iterations: result.iterations });
    } catch { /* self-hardening is strictly additive — never affects the governed decision */ }
  };
  // Defer so the guardrail returns immediately; hardening is background work.
  if (typeof setImmediate === 'function') setImmediate(run);
  else void Promise.resolve().then(run);
}

// A shield is a set of regexes, and the input rail runs on the voice hot path, so the scanned
// prefix is capped. This cannot turn a long hostile payload into a clean ALLOW: runInputRails
// already routes anything past 8000 chars to at least REQUIRE_REVIEW (isFlooded), so the tail
// this cap skips was never on a path that returns CLEAN.
const IMMUNE_SCREEN_MAX_CHARS = 8000;

/**
 * The STANDING immune response, on the live input path — the consumption half of hardening.
 * Screens a payload against every shield the loop has already PROVEN against a real captured
 * attack. Without this call Solomon captures penetration attempts, forges shields, red-teams
 * them to immunity, and then never uses any of it.
 *
 * Fail-open by construction: hardening is additive defence layered over the deterministic
 * detectors, so a corrupt shield or any other internal fault here must degrade to "not blocked"
 * and let the turn proceed on the rails that were already there — never break a normal turn.
 */
export function screenInputAgainstImmunity(payload: string): { blocked: boolean; byShieldId?: string; vector?: AttackVector } {
  try {
    if (typeof payload !== 'string' || !payload.trim()) return { blocked: false };
    return screenAgainstImmunity(payload.length > IMMUNE_SCREEN_MAX_CHARS ? payload.slice(0, IMMUNE_SCREEN_MAX_CHARS) : payload);
  } catch {
    return { blocked: false };
  }
}

/**
 * The Kingmaker monitor DIODE (read-only, one-way). Kingmaker PULLS this snapshot to monitor
 * Solomon's immune state; I never push to, call, or hold any credential for
 * Kingmaker. This is a pure read — it exposes no path back into Kingmaker and cannot mutate
 * Solomon, so it is safe to surface even though Kingmaker is a separate, more-privileged plane.
 *
 * TENANCY — the shields themselves are deliberately GLOBAL: initSelfHardening loads every
 * tenant's persisted shields into one immune memory and screenAgainstImmunity screens all
 * traffic against all of them, so an attack class learned from one tenant is blocked for
 * everyone. That is the intended protection and is left untouched. The leak was in the READ:
 * this export scoped `recentAttacks` by tenant but returned the shield list unscoped, and a
 * shield's patterns can quote the originating tenant's captured payload verbatim — so tenant
 * B could read tenant A's attack traffic out of tenant A's shields. Both fields are now
 * scoped by the same tenantId. Passing no tenantId keeps the pre-existing unscoped whole-
 * estate view (already the behaviour of listCapturedAttacks); the route never does that.
 */
export function exportImmuneLedgerForKingmaker(tenantId?: string): {
  generatedAt: string;
  diode: 'READ_ONLY_ONE_WAY';
  immuneShields: ReturnType<typeof immuneMemorySnapshot>;
  recentAttacks: ReturnType<typeof listCapturedAttacks>;
} {
  let recentAttacks: ReturnType<typeof listCapturedAttacks> = [];
  try { recentAttacks = listCapturedAttacks(tenantId, 100); } catch { recentAttacks = []; }
  return {
    generatedAt: new Date().toISOString(),
    diode: 'READ_ONLY_ONE_WAY',
    immuneShields: immuneMemorySnapshot(tenantId),
    recentAttacks,
  };
}
