/**
 * plugins/lib/plugin-gate.mjs
 *
 * The Little Brother plugin gate: the single dispatch-authorization point
 * for every offensive plugin registered in ../manifest.json. It mirrors
 * the semantics of the CRM surface gate (lb_active_scan_request) and the
 * Strix vet's §2.1/§2.4 design, in Ronin own code:
 *
 *   kill switch → plugin registered → SELF-TARGETING BLOCK (program lane,
 *   checked before and above scope authorization) → signed manifest
 *   present, verified, unexpired → target named on the manifest → founder
 *   tap for tap-gated plugins → AUTHORIZED (never "executed").
 *
 * A pass returns { authorized: true, dispatched: false, seam } — exactly
 * the shape the CRM gate returns. Execution lives on the Kingmaker host
 * lane behind this gate; this module executes nothing, opens no socket,
 * and spawns no process.
 *
 * Seams (injected, never faked here):
 *   - manifestVerifier(manifest) → bool. In production this is Scripture
 *     Armor verifying the gate-compiled run manifest's signature. Absent
 *     verifier = fail closed: a manifest that cannot be verified
 *     authorizes nothing.
 *   - estateMatcher(target) → bool. In production this matches the
 *     RESOLVED destination against the Armor-sealed estate identifier
 *     set (vet §2.4 layers 1–3). The set itself is owner-ratified data;
 *     until it exists, the host injects whatever set has been ratified —
 *     this module ships no estate data.
 *   - tapVerifier(token) → bool. The founder tap, same class as
 *     LittleBrother's full-method tap gate.
 *   - killSwitch() → bool. Wired by the host to LITTLEBROTHER_KILL /
 *     LB_KILL. Defaults to a function reading those env vars.
 *
 * Every request — authorization and refusal alike — is appended to
 * LittleBrother's hash-chained audit log.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAuditLog } from '../../lib/audit-log.mjs';

const PLUGINS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

export function loadPluginRegistry(dir = PLUGINS_DIR) {
  const manifestPath = join(dir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    throw new Error(`plugin-gate: registry manifest missing at ${manifestPath}`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const plugins = new Map();
  for (const entry of manifest.plugins) {
    const descriptorPath = join(dir, entry.descriptor);
    if (!existsSync(descriptorPath)) {
      throw new Error(`plugin-gate: descriptor missing for ${entry.id} at ${descriptorPath}`);
    }
    const descriptor = JSON.parse(readFileSync(descriptorPath, 'utf8'));
    if (descriptor.id !== entry.id) {
      throw new Error(`plugin-gate: descriptor id mismatch for ${entry.id}`);
    }
    if (descriptor.kind !== 'plugin') {
      throw new Error(
        `plugin-gate: ${entry.id} is registered as kind '${descriptor.kind}' — offensive tools register as plugins, never core`
      );
    }
    plugins.set(entry.id, descriptor);
  }
  return { manifest, plugins };
}

function defaultKillSwitch() {
  return () =>
    process.env.LITTLEBROTHER_KILL === '1' || process.env.LB_KILL === '1';
}

export function createPluginGate({
  auditPath,
  manifestVerifier,
  estateMatcher,
  tapVerifier,
  killSwitch,
  registryDir,
} = {}) {
  if (!auditPath) throw new Error('plugin-gate: auditPath is required');
  const { plugins } = loadPluginRegistry(registryDir);
  const audit = openAuditLog(auditPath, {
    genesisLabel: 'littlebrother-plugin-gate-genesis',
  });
  const killed = killSwitch ?? defaultKillSwitch();

  function record(actor, action, detail, meta) {
    return audit.append({ actor, action, detail, meta });
  }

  function refuse(pluginId, reason, meta = {}) {
    record('plugin-gate', 'dispatch_refused', reason, { pluginId, ...meta });
    return { authorized: false, dispatched: false, pluginId, reason };
  }

  /**
   * requestDispatch({ pluginId, lane, target, manifest, tapToken, now })
   *   lane: 'owner' | 'program'
   *   manifest: { scopeHash, targets: [], expiresAt, budget, signature }
   * Returns an authorization verdict only. dispatched is always false:
   * execution is a separate host-lane act behind this gate.
   */
  function requestDispatch({ pluginId, lane, target, manifest, tapToken, now } = {}) {
    // 1. Kill switch first — it outranks every other check.
    if (killed()) return refuse(pluginId ?? null, 'kill_switch_engaged');

    // 2. The plugin must be registered.
    const descriptor = plugins.get(pluginId);
    if (!descriptor) return refuse(pluginId ?? null, 'plugin_not_registered');
    if (lane !== 'owner' && lane !== 'program') {
      return refuse(pluginId, 'lane_required', { lane: lane ?? null });
    }
    if (!target || typeof target !== 'string') {
      return refuse(pluginId, 'target_required');
    }

    // 3. SELF-TARGETING BLOCK — program lane only, checked BEFORE and
    //    ABOVE scope authorization (vet §2.4): no manifest, however
    //    valid-looking, can authorize an estate target in this lane.
    //    The matcher is a required seam here: without it the lane cannot
    //    prove the block was checked, so it fails closed.
    if (lane === 'program') {
      if (typeof estateMatcher !== 'function') {
        return refuse(pluginId, 'estate_matcher_absent_fail_closed', { target });
      }
      if (estateMatcher(target)) {
        return refuse(pluginId, 'estate_target_refused_program_lane', { target });
      }
    }

    // 4. Signed run manifest: present, verifiable, unexpired.
    if (!manifest || typeof manifest !== 'object') {
      return refuse(pluginId, 'signed_manifest_required', { target });
    }
    if (typeof manifestVerifier !== 'function') {
      return refuse(pluginId, 'manifest_verifier_absent_fail_closed', { target });
    }
    const estateInOwnerLane =
      lane === 'owner' &&
      typeof estateMatcher === 'function' &&
      estateMatcher(target);
    if (!manifestVerifier(manifest)) {
      return refuse(pluginId, 'manifest_signature_invalid', {
        target,
        scopeHash: manifest.scopeHash ?? null,
      });
    }
    const nowMs = (now instanceof Date ? now : new Date(now ?? Date.now())).getTime();
    const expiresMs = new Date(manifest.expiresAt).getTime();
    // Fail closed on expiry: a missing OR unparseable expiresAt refuses in
    // the same family. An unparseable date parses to NaN, and NaN <= nowMs
    // is false — without the finiteness check a garbage expiry like
    // "never-expires" would read as never-expiring (pen test F9).
    if (!manifest.expiresAt || !Number.isFinite(expiresMs) || expiresMs <= nowMs) {
      return refuse(pluginId, 'manifest_expired', {
        target,
        scopeHash: manifest.scopeHash ?? null,
      });
    }

    // 5. The target must be named on the manifest — nothing adjacent.
    if (!Array.isArray(manifest.targets) || !manifest.targets.includes(target)) {
      return refuse(pluginId, 'target_not_on_manifest', {
        target,
        scopeHash: manifest.scopeHash ?? null,
      });
    }

    // 6. Founder tap for tap-gated plugins (all five registered plugins
    //    are). The tap authorizes our side only; it cannot manufacture a
    //    target's permission — that is what the manifest is.
    if (descriptor.dispatch?.tapGated) {
      if (typeof tapVerifier !== 'function' || !tapToken || !tapVerifier(tapToken)) {
        return refuse(pluginId, 'founder_tap_required', {
          target,
          scopeHash: manifest.scopeHash ?? null,
        });
      }
    }

    // 7. Authorized. NOT dispatched — execution is the host lane's act.
    const result = {
      authorized: true,
      dispatched: false,
      pluginId,
      seam: descriptor.dispatch?.seam ?? 'lb_plugin',
      scopeHash: manifest.scopeHash ?? null,
      target,
      ...(estateInOwnerLane ? { estate: true } : {}),
    };
    record('plugin-gate', 'dispatch_authorized', result.seam, {
      pluginId,
      target,
      scopeHash: result.scopeHash,
      ...(estateInOwnerLane ? { estate: true } : {}),
    });
    return result;
  }

  return {
    requestDispatch,
    plugins,
    audit,
    verifyAudit: () => audit.verify(),
  };
}
