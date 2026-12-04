// ── OpenSandbox production wiring (env → substrate → trial backend) ─────────────
// Turns SOLOMON_OPENSANDBOX_EXEC_ENABLED=1 into a REAL change in the capability-trial
// path: it builds the SDK-backed driver from env, wraps it in the fail-closed substrate,
// and hands the capability-trial runner + its attestation getter to the trial (C10). Off
// by default (mirrors SOLOMON_TWIN_EXEC_ENABLED), so nothing changes unless the operator
// opts in.
//
// This module is SDK-FREE: the SDK-backed driver is loaded with a DYNAMIC import only
// when the flag is on and no driver is injected, so importing this module (or the trial
// path) never pulls in @alibaba-group/opensandbox. The declared posture is defaulted to
// the fully-hardened floor — the gate STILL verifies the OBSERVED posture independently
// (parseExecdPosture / evaluateSubstrateReadiness), so a declaration the deployed execd
// does not actually honour is refused, not trusted.

import {
  OpenSandboxSubstrate,
  substrateExecEnabledFromEnv,
  type DeclaredSubstrateConfig,
  type SandboxDriver,
} from './opensandbox-substrate.js';
import {
  createOpenSandboxTrialRunner,
  type OpenSandboxTrialRunner,
} from './opensandbox-trial-backend.js';
import type { OpenSandboxConnectionOptions } from './opensandbox-driver.js';
import type { CapabilityTrialDeps } from './capability-trial-sandbox.js';

/** True when live untrusted execution on the substrate is explicitly enabled. */
export function isOpenSandboxExecEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return substrateExecEnabledFromEnv(env);
}

export interface OpenSandboxRuntimeConfig {
  readonly connection: OpenSandboxConnectionOptions;
  readonly image: string;
  readonly imageHash: string;
  readonly declared: DeclaredSubstrateConfig;
  readonly timeoutSeconds?: number;
}

/** The fully-hardened declared posture. The gate checks declared AND observed, so this is
 *  a safe default: an execd that does not actually enforce a layer reports it non-active
 *  and the gate refuses regardless of what is declared here. networkPolicy is deny-by-
 *  default because a capability trial requires no egress (the runner sets requireNoEgress). */
export const HARDENED_DECLARED: DeclaredSubstrateConfig = {
  isolationRuntime: 'gvisor',
  hardeningEnabled: true,
  landlockEnabled: true,
  execdRunAsInit: true,
  capSetpcapGranted: true,
  accessTokenConfigured: true,
  controlApiLoopbackOnly: true,
  controlApiFirewalled: true,
  egressGatewayMandatory: true,
  networkNamespaceUnshared: true,
  networkPolicy: 'deny-by-default',
  seccompIoUringDenied: true,
  noSecretsOnContainerFs: true,
  trustedToolPaths: true,
  ebpfAuditVariant: true,
};

const VALID_RUNTIMES = new Set(['gvisor', 'kata', 'firecracker']);

/**
 * Load the substrate config from env. Returns a reason instead of a config when a required
 * field is missing so the caller fails CLOSED (an enabled-but-misconfigured substrate must
 * never silently fall back to the host). Required: domain, API key, image, image SHA256.
 */
export function loadOpenSandboxConfig(
  env: NodeJS.ProcessEnv = process.env,
): { ok: true; config: OpenSandboxRuntimeConfig } | { ok: false; reason: string } {
  const domain = String(env.SOLOMON_OPENSANDBOX_DOMAIN ?? '').trim();
  const apiKey = String(env.SOLOMON_OPENSANDBOX_API_KEY ?? '').trim();
  const image = String(env.SOLOMON_OPENSANDBOX_IMAGE ?? '').trim();
  const imageHash = String(env.SOLOMON_OPENSANDBOX_IMAGE_SHA256 ?? '').trim();
  const missing: string[] = [];
  if (!domain) missing.push('SOLOMON_OPENSANDBOX_DOMAIN');
  if (!apiKey) missing.push('SOLOMON_OPENSANDBOX_API_KEY');
  if (!image) missing.push('SOLOMON_OPENSANDBOX_IMAGE');
  if (!/^(?:sha256:)?[0-9a-f]{64}$/i.test(imageHash)) missing.push('SOLOMON_OPENSANDBOX_IMAGE_SHA256 (64-hex)');
  if (missing.length) return { ok: false, reason: `missing/invalid ${missing.join(', ')}` };

  const protocol = env.SOLOMON_OPENSANDBOX_PROTOCOL === 'http' ? 'http' : 'https';
  const requestTimeoutSeconds = Number.isFinite(Number(env.SOLOMON_OPENSANDBOX_REQUEST_TIMEOUT_S))
    ? Number(env.SOLOMON_OPENSANDBOX_REQUEST_TIMEOUT_S) : undefined;
  const timeoutSeconds = Number.isFinite(Number(env.SOLOMON_OPENSANDBOX_SANDBOX_TIMEOUT_S))
    ? Number(env.SOLOMON_OPENSANDBOX_SANDBOX_TIMEOUT_S) : undefined;
  // Allow the operator to override the declared outer runtime (gVisor/Kata/microVM); the
  // observed runtime still has to match it at the gate.
  const declaredRuntime = String(env.SOLOMON_OPENSANDBOX_RUNTIME ?? '').trim().toLowerCase();
  const declared: DeclaredSubstrateConfig = VALID_RUNTIMES.has(declaredRuntime)
    ? { ...HARDENED_DECLARED, isolationRuntime: declaredRuntime as DeclaredSubstrateConfig['isolationRuntime'] }
    : HARDENED_DECLARED;

  return {
    ok: true,
    config: { connection: { domain, apiKey, protocol, requestTimeoutSeconds }, image, imageHash, declared, timeoutSeconds },
  };
}

export interface OpenSandboxTrialDepsResult {
  /** The runner — the caller must close() it when the trial completes. */
  readonly runner: OpenSandboxTrialRunner;
  /** The slice of CapabilityTrialDeps that routes the trial onto the substrate. */
  readonly trialDeps: Pick<CapabilityTrialDeps, 'runContained' | 'substrateAttestation' | 'executionBackend'>;
}

export interface BuildTrialBackendDeps {
  /** Inject the driver (tests supply a fake so the real SDK is never imported). When
   *  omitted, the SDK-backed OpenSandboxDriver is loaded via a dynamic import. */
  readonly makeDriver?: (config: OpenSandboxRuntimeConfig) => SandboxDriver;
}

/**
 * Build the capability-trial backend from env when the flag is on; `null` when it is off
 * (the trial then runs on the host, unchanged). Throws when the flag is on but the config
 * is incomplete — the trial path turns that into an honest fail-closed receipt rather than
 * a silent host fallback. The SDK driver is imported lazily and only when not injected.
 */
export async function buildOpenSandboxTrialBackend(
  env: NodeJS.ProcessEnv = process.env,
  deps: BuildTrialBackendDeps = {},
): Promise<OpenSandboxTrialDepsResult | null> {
  if (!isOpenSandboxExecEnabled(env)) return null;
  const loaded = loadOpenSandboxConfig(env);
  if (!loaded.ok) {
    throw new Error(`OpenSandbox execution is enabled (SOLOMON_OPENSANDBOX_EXEC_ENABLED=1) but misconfigured: ${loaded.reason}`);
  }
  let driver: SandboxDriver;
  if (deps.makeDriver) {
    driver = deps.makeDriver(loaded.config);
  } else {
    const { OpenSandboxDriver } = await import('./opensandbox-driver.js');
    driver = new OpenSandboxDriver(loaded.config.connection);
  }
  const substrate = new OpenSandboxSubstrate(driver, { execEnabled: true });
  const runner = createOpenSandboxTrialRunner({
    substrate,
    image: loaded.config.image,
    imageHash: loaded.config.imageHash,
    declared: loaded.config.declared,
    timeoutSeconds: loaded.config.timeoutSeconds,
  });
  return {
    runner,
    trialDeps: {
      runContained: runner.runContained,
      substrateAttestation: runner.attestation,
      executionBackend: 'opensandbox',
    },
  };
}
