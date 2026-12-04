const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

export interface RuntimeExposurePosture {
  bindHost: string;
  loopbackOnly: boolean;
  publicNetworkExposureAllowed: false;
  publicSaasReady: false;
  status: 'LOOPBACK_ONLY' | 'NON_LOOPBACK_BLOCKED';
  blockers: string[];
  operatorInstructions: string[];
}

export function isLoopbackHost(value: string): boolean {
  const host = value.trim().toLowerCase();
  return LOOPBACK_HOSTS.has(host);
}

export function resolveServerBindHost(): string {
  return (process.env.SOLOMON_BIND_HOST ?? process.env.HOST ?? '127.0.0.1').trim() || '127.0.0.1';
}

export function resolveRuntimeExposurePosture(bindHost = resolveServerBindHost()): RuntimeExposurePosture {
  const loopbackOnly = isLoopbackHost(bindHost);
  return {
    bindHost,
    loopbackOnly,
    publicNetworkExposureAllowed: false,
    publicSaasReady: false,
    status: loopbackOnly ? 'LOOPBACK_ONLY' : 'NON_LOOPBACK_BLOCKED',
    blockers: loopbackOnly
      ? []
      : [
          `RUNTIME_BIND_HOST_NOT_LOOPBACK:${bindHost}`,
          'PUBLIC_SAAS_READY_FALSE',
        ],
    operatorInstructions: [
      'Local customer runtime must bind to 127.0.0.1, localhost, or ::1.',
      'Do not expose optional-auth local runtime routes to a public interface.',
      'Public SaaS requires a separate hardened deployment boundary with auth, RBAC, tenant provisioning, payment entitlement, and connector permission gates proven first.',
    ],
  };
}

export function assertSafeRuntimeBindHost(bindHost = resolveServerBindHost()): RuntimeExposurePosture {
  const posture = resolveRuntimeExposurePosture(bindHost);
  if (!posture.loopbackOnly) {
    throw new Error(`FAIL_CLOSED: Solomon local runtime refuses non-loopback bind host "${bindHost}".`);
  }
  return posture;
}
