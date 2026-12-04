import { classifySecurityScanCommand, type SecurityScanCommand } from './security-scan-command.js';
import {
  resolveScanAuthorization, attestExternalTarget, revokeAttestation, isOwnedInfrastructure,
} from './security-scan-authorization.js';
import { runSecurityScan, type ScanResult } from './security-scan-runner.js';
import { securityPitchFromScan } from './security-pitch.js';

// ── SECURITY-SCAN TURN — the operator drives the scan lane, through the gate ─────
//
// Glue between the spoken/typed scan command and the three governed modules. Kept out of the
// 2,000-line turn service so its routing is provable on its own, and — the point — so it can be
// seen that it routes every scan THROUGH resolveScanAuthorization, never around it. This lane
// mints no authorization and re-checks nothing itself; it asks the authorization module and the
// runner, both of which refuse on their own.
//
// The routing, and why each branch is what it is:
//   SCAN, no host        → ask which host. "Scan my site" cannot run without knowing the site.
//   SCAN, owned infra    → run now, ungated. You cannot lack permission to test what is yours.
//   SCAN, attested host  → run now. The written attestation WAS the authorization; re-confirming
//                          every scan is friction the operator did not ask for (they chose
//                          per-target attestation).
//   SCAN, external, none → REFUSE and instruct. This is the CFAA line: no scan of a host that is
//                          neither owned nor attested, and the refusal says exactly how to
//                          authorize it.
//   ATTEST               → record the written attestation (ledgered), confirm the target is armed.
//   REVOKE               → withdraw it; the next scan of that host is unauthorized again.
//
// A scan takes seconds to minutes, so — like the credential-login lane — the planner returns an
// immediate spoken ack plus an `execute` thunk the caller runs in the background.

export interface SecurityScanTurnPlan {
  handled: boolean;
  spoken: string | null;
  intent: SecurityScanCommand['intent'];
  host: string | null;
  /** Present only when a scan was AUTHORIZED and should run. Runs in the background. */
  execute?: () => Promise<{ spoken: string; scan: ScanResult }>;
}

export interface SecurityScanTurnDeps {
  tenantId: string;
  userId: string;
  resolve?: typeof resolveScanAuthorization;
  attest?: typeof attestExternalTarget;
  revoke?: typeof revokeAttestation;
  isOwned?: typeof isOwnedInfrastructure;
  scan?: typeof runSecurityScan;
  env?: NodeJS.ProcessEnv;
}

/** One-line summary of a completed scan, for the spoken result. */
export function summarizeScan(scan: ScanResult): string {
  if (scan.status === 'UNAUTHORIZED') return scan.reason;
  if (scan.status === 'TOOL_MISSING') return scan.reason;
  if (scan.status === 'FAILED') return `The scan of ${scan.host} did not complete: ${scan.reason}`;
  if (!scan.findings.length) return `Scanned ${scan.host}: no issues found at low severity or above. Clean.`;
  const bySev = (['critical', 'high', 'medium', 'low'] as const)
    .filter((s) => scan.counts[s] > 0).map((s) => `${scan.counts[s]} ${s}`).join(', ');
  const pitch = securityPitchFromScan(scan);
  const lead = pitch.hasAngle ? ` Top: ${pitch.hooks[0].name} at ${pitch.hooks[0].where}.` : '';
  const partial = scan.status === 'TIMED_OUT' ? ' (partial — the scan hit its time ceiling)' : '';
  return `Scanned ${scan.host}${partial}: ${bySev}.${lead}`;
}

/** Plan a scan-command turn. Recognises the command, routes it through the authorization gate,
 *  and returns an ack plus (only when authorized) a background execute thunk. */
export function planSecurityScanTurn(transcript: string, deps: SecurityScanTurnDeps): SecurityScanTurnPlan {
  const command = classifySecurityScanCommand(transcript);
  const base = { handled: false as boolean, spoken: null as string | null, intent: command.intent, host: command.host };
  if (command.intent === 'NOT_A_SCAN_COMMAND') return base;

  const resolve = deps.resolve ?? resolveScanAuthorization;
  const attest = deps.attest ?? attestExternalTarget;
  const revoke = deps.revoke ?? revokeAttestation;
  const isOwned = deps.isOwned ?? isOwnedInfrastructure;
  const scan = deps.scan ?? runSecurityScan;

  // ── REVOKE ────────────────────────────────────────────────────────────────────
  if (command.intent === 'REVOKE') {
    if (!command.host) return { ...base, handled: true, spoken: 'Which target should I stop authorizing? Name the domain.' };
    const ok = revoke(deps.tenantId, command.host);
    return {
      ...base, handled: true,
      spoken: ok
        ? `Withdrawn. ${command.host} is no longer authorized for scanning; a scan now needs a fresh attestation.`
        : `${command.host} had no live attestation to withdraw.`,
    };
  }

  // ── ATTEST ────────────────────────────────────────────────────────────────────
  if (command.intent === 'ATTEST') {
    if (!command.host) return { ...base, handled: true, spoken: 'Which target are you authorizing? Name the domain and state that you own it or have written permission.' };
    const result = attest({ tenantId: deps.tenantId, userId: deps.userId, target: command.host, attestationText: command.attestationText ?? transcript, env: deps.env });
    return { ...base, handled: true, spoken: result.reason };
  }

  // ── SCAN ──────────────────────────────────────────────────────────────────────
  if (!command.host) {
    return { ...base, handled: true, spoken: 'Which site should I scan? Name the domain. I can scan your own infrastructure straight away; anything else needs your written authorization first.' };
  }

  const auth = resolve({ tenantId: deps.tenantId, target: command.host, env: deps.env });
  if (!auth.authorization) {
    // THE CFAA LINE. Not owned, not attested → no scan, and say exactly how to authorize it.
    return {
      ...base, handled: true,
      spoken: `I can't scan ${command.host}: ${auth.reason} If you own it or have written permission to test it, tell me so and I'll record that first.`,
    };
  }

  const owned = isOwned(command.host, deps.env);
  const basisLine = owned ? 'your own infrastructure' : 'an authorized target';
  return {
    ...base, handled: true, host: command.host,
    spoken: `Scanning ${command.host} — ${basisLine}. This runs in the background; I'll report what it finds.`,
    execute: async () => {
      const result = await scan({ target: command.host!, authorization: auth.authorization });
      return { spoken: summarizeScan(result), scan: result };
    },
  };
}
