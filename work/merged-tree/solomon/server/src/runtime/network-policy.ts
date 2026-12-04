import type { ConnectorConfig, ConnectorHealthResult } from '../providers/contracts.js';
import { getRuntimePreferences } from './runtime-preferences.js';
import { isInternetAccessEnabled, isInternetAccessExplicitlyEnabled } from './internet-governance.js';

const TRUE_VALUES = new Set(['1', 'true', 'yes', 'on']);
export type NetworkPolicyMode = 'STANDARD' | 'SAFE_LOCAL' | 'OFFLINE';
export type OutboundChannel =
  | 'external-llm'
  | 'search'
  | 'crm'
  | 'rest'
  | 'webhook'
  | 'backup'
  | 'update'
  | 'support'
  // MCP Streamable-HTTP servers (runtime/mcp/*, mcp_generic). Handled exactly like every other channel:
  // OFFLINE / SAFE_LOCAL block a non-loopback MCP URL, STANDARD requires explicit approval + TLS, and a
  // loopback URL (a local MCP server) is always allowed. stdio MCP servers never touch the network.
  | 'mcp'
  // GitHub capability search: repo search, advisory lookups and pinned-commit fetches on api.github.com /
  // codeload.github.com. OFF until the owner names it in SOLOMON_APPROVED_OUTBOUND_CHANNELS.
  | 'github-capability-search'
  // Advisory and supply-chain feeds for search candidates (api.osv.dev, api.securityscorecards.dev). Each is
  // a separate owner approval; both stay OFF until named.
  | 'osv-advisories'
  | 'openssf-scorecard'
  // The feature watch's public RSS/Atom reads (what the major AI companies ship): plain GETs, no operator data,
  // through governedFetch. OFF until the owner names it in SOLOMON_APPROVED_OUTBOUND_CHANNELS.
  | 'feature-watch';

function truthy(value: string | undefined): boolean {
  return typeof value === 'string' && TRUE_VALUES.has(value.trim().toLowerCase());
}

export function isOfflineRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return truthy(env.SOLOMON_OFFLINE) || (env.SOLOMON_MODE ?? '').trim().toLowerCase() === 'offline';
}

export function isSafeLocalRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return !isOfflineRuntime(env) && (
    truthy(env.SOLOMON_SAFE_LOCAL) ||
    (env.SOLOMON_MODE ?? '').trim().toLowerCase() === 'safe-local'
  );
}

export function getNetworkPolicyMode(env: NodeJS.ProcessEnv = process.env): NetworkPolicyMode {
  if (isOfflineRuntime(env)) return 'OFFLINE';
  if (isSafeLocalRuntime(env)) return 'SAFE_LOCAL';
  try {
    if (getRuntimePreferences().internetMode === 'OFFLINE_LOCAL_ONLY') {
      return 'OFFLINE';
    }
  } catch {
    // Storage may not be ready during very early bootstrap.
  }
  // Fail-closed network posture — TWO independent gates must BOTH open before the
  // runtime leaves its local-only posture:
  //   1. Online Mode ON  — the operator's actual switch. OFF ⇒ SAFE_LOCAL, so turning
  //      internet off flips the whole runtime local everywhere at once.
  //   2. An EXPLICIT external-network intent. Three equivalent forms count:
  //        · an operator who EXPLICITLY enabled Online Mode (not the build's default-on
  //          permission that no action turned on — isInternetAccessExplicitlyEnabled), or
  //        · SOLOMON_ALLOW_EXTERNAL_NETWORK, or
  //        · a set SOLOMON_MODE.
  //      A runtime that has declared none of these stays SAFE_LOCAL (deny-by-default)
  //      even though the private-owner build defaults the Online Mode PERMISSION on —
  //      posture must never fail OPEN into STANDARD on the permission default alone.
  //      (The earlier refactor dropped this gate and deferred solely to the default-ON
  //      permission, which is what made SEC-01 / CDG-06 fail open.)
  // The owner launcher supplies gate (2) via SOLOMON_MODE + SOLOMON_ALLOW_EXTERNAL_NETWORK
  // (see desktop/main.mjs), and an operator toggling Online Mode supplies it via the
  // explicit-enable flag — so the packaged app reaches STANDARD once Online Mode is on,
  // while a bare/unconfigured runtime (or a test that clears the env without explicitly
  // enabling) stays fail-closed.
  if (!isInternetAccessEnabled()) return 'SAFE_LOCAL';
  if (
    isInternetAccessExplicitlyEnabled()
    || truthy(env.SOLOMON_ALLOW_EXTERNAL_NETWORK)
    || (env.SOLOMON_MODE ?? '').trim().length > 0
  ) {
    return 'STANDARD';
  }
  return 'SAFE_LOCAL';
}

export function isLocalhostHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

export function isLocalhostUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && isLocalhostHostname(url.hostname);
  } catch {
    return false;
  }
}

function approvedOutboundChannels(env: NodeJS.ProcessEnv = process.env): Set<string> {
  return new Set(
    (env.SOLOMON_APPROVED_OUTBOUND_CHANNELS ?? '')
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * Outbound-channel approval is ALWAYS explicit. There is no blanket default-approval of
 * research channels: an unapproved channel is blocked even in STANDARD posture, so a
 * STANDARD runtime never fails open into egress on posture alone (this is the invariant
 * SEC-02 and TGL-08 pin). The owner launcher approves the research/answer channels it
 * needs BY NAME (SOLOMON_APPROVED_OUTBOUND_CHANNELS in desktop/main.mjs) — the explicit,
 * auditable form of the same grant. These carry information IN (search discovery,
 * answer-model calls, plain GETs); the egress firewall still scans everything that leaves.
 */
export function outboundChannelApproved(channel: OutboundChannel, env: NodeJS.ProcessEnv = process.env): boolean {
  return approvedOutboundChannels(env).has(channel);
}

export function assertOutboundChannelAllowed(
  channel: OutboundChannel,
  destination: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (isLocalhostUrl(destination)) {
    return;
  }

  const mode = getNetworkPolicyMode(env);
  if (mode !== 'STANDARD') {
    throw new Error(`FAIL_CLOSED: Outbound channel "${channel}" is blocked in ${describeNetworkPolicy(mode)}.`);
  }
  if (!outboundChannelApproved(channel, env)) {
    throw new Error(`FAIL_CLOSED: Outbound channel "${channel}" is not explicitly approved for this runtime.`);
  }

  let url: URL;
  try {
    url = new URL(destination);
  } catch {
    throw new Error(`FAIL_CLOSED: Outbound destination for "${channel}" is not a valid URL.`);
  }
  if (url.protocol !== 'https:') {
    throw new Error(`FAIL_CLOSED: Outbound channel "${channel}" requires TLS and does not allow plaintext fallback.`);
  }
}

export function connectorAllowedByNetworkPolicy(
  connector: Pick<ConnectorConfig, 'type' | 'connectorType' | 'baseUrl'>,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const mode = getNetworkPolicyMode(env);
  if (mode === 'STANDARD') {
    if (connector.type === 'local') return true;
    if (connector.type === 'localhost-llm') return isLocalhostUrl(connector.baseUrl);
    return outboundChannelApproved('external-llm', env);
  }
  if (mode === 'OFFLINE') {
    return connector.type === 'local';
  }
  if (connector.type === 'local') return true;
  return connector.type === 'localhost-llm' && isLocalhostUrl(connector.baseUrl);
}

export function describeNetworkPolicy(mode: NetworkPolicyMode): string {
  switch (mode) {
    case 'OFFLINE':
      return 'offline mode';
    case 'SAFE_LOCAL':
      return 'safe local mode';
    default:
      return 'standard mode';
  }
}

export function networkPolicyBlockMessage(
  connector: Pick<ConnectorConfig, 'type' | 'label'>,
  env: NodeJS.ProcessEnv = process.env,
  action = 'connector',
): string {
  const mode = getNetworkPolicyMode(env);
  if (mode === 'OFFLINE') {
    return `Offline mode blocked this ${action}. Solomon Core is the only allowed reasoning path.`;
  }
  if (mode === 'SAFE_LOCAL') {
    return connector.type === 'localhost-llm'
      ? `Safe local mode requires a localhost-only endpoint. This ${action} is blocked until its base URL is localhost.`
      : `Safe local mode blocked this ${action}. Only Solomon Core and localhost-only LLM connectors are allowed.`;
  }
  return 'Network policy blocked this connector.';
}

export function buildPolicyBlockedHealth(
  connector: Pick<ConnectorConfig, 'id' | 'type' | 'connectorType' | 'label'>,
  message: string,
): ConnectorHealthResult {
  return {
    connectorId: connector.id,
    adapterType: connector.type,
    connectorType: connector.connectorType,
    connectorLabel: connector.label,
    providerId: connector.id,
    providerType: connector.type,
    providerLabel: connector.label,
    state: 'OFFLINE',
    checkedAt: new Date().toISOString(),
    message,
    issueKind: 'policy_blocked',
    displayLabel: 'Blocked by network policy',
    nextActionPlain: 'Change the runtime mode or use an allowed local connector.',
  };
}

