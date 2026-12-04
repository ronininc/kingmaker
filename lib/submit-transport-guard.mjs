// lib/submit-transport-guard.mjs — G7: the safeguard on the submit-request transport seam.
//
// The gap (submission-loop audit, 2026-11-05, G7): lib/submit-request.mjs routes its one egress
// moment — the injected CRM transport — through NO safeguard: no egress-policy check on the
// destination, and no vault-daemon liveness check. The data-egress doctrine is absolute: if the
// vault daemon is down, outward movement fails CLOSED. For this item the fail-closed fallback is
// the local outbox the submitter already writes first: the record is durably queued on-device
// before any transport runs, so a refused or failed send costs nothing — delivery simply stays
// 'queued-local' until a guarded send succeeds.
//
// This module is the guard a live transport MUST be wired through (createSubmitter takes the
// returned function as its `transport`):
//
//   1. DESTINATION BINDING — the transport is constructed for ONE endpoint (the CRM intake
//      route). The endpoint's host is the only host this transport will ever send to.
//   2. EGRESS POLICY — the endpoint is checked against an egress policy instance
//      (lib/egress-guard.mjs, unmodified — it is ported from kingmaker-os and edited there)
//      with the CRM host allowlisted onto the instance for this item only. Tor-only policy
//      still refuses a clearnet CRM endpoint. Anything refused → queued, send never called.
//   3. VAULT-DAEMON LIVENESS — probed before every send (default: a unix-socket connect to
//      the Armor vaultd socket, $ARMOR_VAULTD_SOCKET or ~/.scripture-armor/vaultd.sock —
//      the merged tree's armor-native.mjs convention). Down → queued, send never called.
//   4. SEND ERRORS QUEUE TOO — a transport that throws resolves as 'queued-local' with the
//      reason recorded as delivery state. The guarded transport never throws: the submission
//      is already safe in the outbox, and its gate status is untouchable either way.
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { allowHost, checkEgress, createEgressPolicy } from './egress-guard.mjs';

/** The CRM intake route the item posts to (the path; the origin is Ronin Inc's own). */
export const CRM_INTAKE_PATH = '/api/requests';

/** The only origin family this item may ever send to: Ronin Inc's own CRM. A guarded
 *  transport cannot even be CONSTRUCTED for another host — the binding is not a policy
 *  preference, it is the item's shape. */
export const CRM_INTAKE_HOST = 'ronininc.org';
export const isCrmIntakeHost = (host) => {
  const h = String(host || '').toLowerCase();
  return h === CRM_INTAKE_HOST || h.endsWith(`.${CRM_INTAKE_HOST}`);
};

/** The Armor vault daemon's socket: env override, else the armor dir convention. */
export function vaultSocketPath({ env = process.env } = {}) {
  return env.ARMOR_VAULTD_SOCKET || join(homedir(), '.scripture-armor', 'vaultd.sock');
}

/**
 * Default vault-daemon liveness: the socket file exists AND a unix-socket connect to it
 * completes within `timeoutMs`. Any failure is "down" (fail closed). Injectable in tests
 * and at wiring time.
 */
export function createVaultLiveness({ socketPath = vaultSocketPath(), timeoutMs = 750 } = {}) {
  return async function vaultAlive() {
    if (!existsSync(socketPath)) return false;
    return await new Promise((resolve) => {
      const sock = connect(socketPath);
      const done = (v) => { try { sock.destroy(); } catch { /* already gone */ } resolve(v); };
      sock.once('connect', () => done(true));
      sock.once('error', () => done(false));
      sock.setTimeout(timeoutMs, () => done(false));
    });
  };
}

/**
 * Build the guarded CRM transport.
 *   endpoint   — the full CRM intake URL this transport may send to (and no other).
 *   send       — the raw sender: async (record) => receipt. Called ONLY when both guards pass.
 *   policy     — an egress policy (default: a fresh instance with the CRM host allowlisted
 *                for this item; pass one to impose tor-only or a stricter stance).
 *   vaultAlive — async () => boolean (default: createVaultLiveness()).
 * Returns an async transport(record) that NEVER throws; its receipt's `delivery` is
 * 'queued-local' whenever a guard refuses or the send fails, with `guard` naming why.
 */
export function createGuardedSubmitTransport({ endpoint, send, policy, vaultAlive } = {}) {
  let url;
  try { url = new URL(endpoint); } catch { throw new Error('guarded submit transport: endpoint must be a valid URL'); }
  if (typeof send !== 'function') throw new Error('guarded submit transport: a send function is required');
  const host = url.hostname.toLowerCase();
  if (!isCrmIntakeHost(host)) throw new Error(`guarded submit transport: ${host} is not the Ronin Inc CRM origin — this item sends nowhere else`);
  const pol = policy ?? createEgressPolicy();
  if (!policy) allowHost(pol, host); // the CRM host, allowlisted for this item only
  const alive = vaultAlive ?? createVaultLiveness();
  const queued = (guard, reason) => ({ delivery: 'queued-local', guard, ...(reason ? { reason } : {}) });
  return async function guardedSubmitTransport(record) {
    const egress = checkEgress(pol, url.href);
    if (!egress.ok) return queued('egress-refused', egress.reason);
    let up = false;
    try { up = await alive(); } catch { up = false; }
    if (!up) return queued('vault-daemon-down', 'the vault daemon did not answer; outward movement fails closed into the local queue');
    try {
      const receipt = await send(record);
      return receipt ?? { delivery: 'sent-to-crm-intake' };
    } catch (e) {
      return queued('transport-error', String(e?.message ?? e));
    }
  };
}
