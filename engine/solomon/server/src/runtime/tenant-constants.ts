/**
 * Canonical local-first tenant identity.
 *
 * Solomon's Aug 2 flagship is a local-first, single-operator runtime: each device
 * hosts exactly one operator, whose governed data lives under this tenant. This is
 * the ONE governed source of that default. Runtime paths must reference this
 * constant instead of a bare per-call-site tenant string, so the default is
 * explicit and auditable rather than a silent scattered fallback.
 *
 * Multi-tenant / server-side isolation (public SaaS) is a separate, deferred concern
 * gated independently; it is NOT implied or provided by this constant.
 */
export const LOCAL_PRIMARY_TENANT = 'primary';
