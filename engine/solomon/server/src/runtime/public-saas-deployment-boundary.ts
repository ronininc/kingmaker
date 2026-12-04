import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { isIP } from 'node:net';
import { timingSafeEqual } from 'node:crypto';
import { authSessionMiddleware, getRequestAuthenticatedSession } from './account-auth.js';
import { isLoopbackHost } from './runtime-exposure.js';

export type PublicSaasBoundaryStatus = 'DISABLED' | 'IMPLEMENTED_CONFIGURED' | 'CONFIGURATION_BLOCKED';

export interface PublicSaasDeploymentBoundaryConfig {
  enabled: boolean;
  profile: 'local' | 'public-saas';
  status: PublicSaasBoundaryStatus;
  publicOrigin: string | null;
  publicHost: string | null;
  bindHost: string;
  trustedProxyHops: number;
  ingressToken: string | null;
  allowedOrigins: string[];
  paymentEntitlementEnforced: boolean;
  requestBodyLimit: string;
  globalRequestsPerMinute: number;
  loginAttemptsPerMinute: number;
  blockers: string[];
  livePublicIngressVerified: false;
}

type Environment = Record<string, string | undefined>;

function numberSetting(value: string | undefined, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number(value ?? fallback);
  return Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : -1;
}

function publicOrigin(value: string | undefined): { origin: string; host: string } | null {
  try {
    const parsed = new URL(String(value ?? '').trim());
    const hostname = parsed.hostname.toLowerCase();
    if (
      parsed.protocol !== 'https:'
      || parsed.username
      || parsed.password
      || parsed.pathname !== '/'
      || parsed.search
      || parsed.hash
      || hostname === 'localhost'
      || hostname.endsWith('.local')
      || hostname.endsWith('.internal')
      || isIP(hostname) !== 0
      || !hostname.includes('.')
    ) return null;
    return { origin: parsed.origin, host: parsed.host.toLowerCase() };
  } catch {
    return null;
  }
}

function configuredOrigins(value: string | undefined): string[] {
  return [...new Set(String(value ?? '').split(',').map((item) => item.trim()).filter(Boolean))];
}

function ingressTokenReady(token: string): boolean {
  if (token.length < 48 || token.length > 512) return false;
  if (/placeholder|change[-_ ]?me|example|default|public|password|secret/i.test(token)) return false;
  return new Set(token).size >= 16;
}

export function resolvePublicSaasDeploymentBoundary(env: Environment = process.env): PublicSaasDeploymentBoundaryConfig {
  const enabled = String(env.SOLOMON_DEPLOYMENT_PROFILE ?? '').trim().toLowerCase() === 'public-saas';
  const bindHost = String(env.SOLOMON_BIND_HOST ?? env.HOST ?? '127.0.0.1').trim() || '127.0.0.1';
  const trustedProxyHops = numberSetting(env.SOLOMON_TRUST_PROXY_HOPS, 1, 1, 1);
  const origin = publicOrigin(env.SOLOMON_PUBLIC_BASE_URL);
  const allowedOrigins = configuredOrigins(env.CORS_ORIGINS);
  const ingressToken = String(env.SOLOMON_PUBLIC_INGRESS_TOKEN ?? '').trim();
  const globalRequestsPerMinute = numberSetting(env.SOLOMON_PUBLIC_RATE_LIMIT_PER_MINUTE, 600, 10, 10_000);
  const loginAttemptsPerMinute = numberSetting(env.SOLOMON_PUBLIC_LOGIN_RATE_LIMIT_PER_MINUTE, 20, 2, 120);
  const paymentEntitlementEnforced = env.SOLOMON_ENFORCE_PAYMENT_ENTITLEMENTS === '1';
  const blockers = enabled ? [
    env.SOLOMON_MODE === 'production' ? null : 'PUBLIC_SAAS_PRODUCTION_MODE_REQUIRED',
    isLoopbackHost(bindHost) ? null : 'PUBLIC_SAAS_ORIGIN_BIND_MUST_REMAIN_LOOPBACK',
    origin ? null : 'PUBLIC_SAAS_BASE_URL_MUST_BE_PUBLIC_HTTPS_ORIGIN',
    trustedProxyHops === 1 ? null : 'PUBLIC_SAAS_EXACTLY_ONE_TRUSTED_PROXY_HOP_REQUIRED',
    ingressTokenReady(ingressToken) ? null : 'PUBLIC_SAAS_HIGH_ENTROPY_INGRESS_TOKEN_REQUIRED',
    origin && allowedOrigins.includes(origin.origin) ? null : 'PUBLIC_SAAS_CORS_MUST_INCLUDE_PUBLIC_ORIGIN',
    allowedOrigins.length > 0 && allowedOrigins.every((item) => publicOrigin(item)?.origin === item)
      ? null
      : 'PUBLIC_SAAS_CORS_ORIGINS_MUST_BE_EXPLICIT_HTTPS_ORIGINS',
    paymentEntitlementEnforced ? null : 'PUBLIC_SAAS_PAYMENT_ENTITLEMENT_ENFORCEMENT_REQUIRED',
    globalRequestsPerMinute > 0 ? null : 'PUBLIC_SAAS_RATE_LIMIT_INVALID',
    loginAttemptsPerMinute > 0 ? null : 'PUBLIC_SAAS_LOGIN_RATE_LIMIT_INVALID',
  ].filter((item): item is string => Boolean(item)) : [];

  return {
    enabled,
    profile: enabled ? 'public-saas' : 'local',
    status: !enabled ? 'DISABLED' : blockers.length ? 'CONFIGURATION_BLOCKED' : 'IMPLEMENTED_CONFIGURED',
    publicOrigin: origin?.origin ?? null,
    publicHost: origin?.host ?? null,
    bindHost,
    trustedProxyHops,
    ingressToken: ingressTokenReady(ingressToken) ? ingressToken : null,
    allowedOrigins,
    paymentEntitlementEnforced,
    requestBodyLimit: '512kb',
    globalRequestsPerMinute,
    loginAttemptsPerMinute,
    blockers,
    livePublicIngressVerified: false,
  };
}

export function assertPublicSaasDeploymentBoundary(config = resolvePublicSaasDeploymentBoundary()): PublicSaasDeploymentBoundaryConfig {
  if (config.enabled && config.blockers.length) {
    throw new Error(`FAIL_CLOSED: Public SaaS deployment configuration blocked: ${config.blockers.join(', ')}`);
  }
  return config;
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function loopbackSocket(value: string | undefined): boolean {
  const address = String(value ?? '').toLowerCase();
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function rejectIngress(res: Response): Response {
  return res.status(403).set('Cache-Control', 'no-store').json({
    ok: false,
    error: 'PUBLIC_INGRESS_REJECTED',
    retryable: false,
  });
}

export function publicSaasIngressBoundary(config: PublicSaasDeploymentBoundaryConfig): RequestHandler {
  return (req, res, next) => {
    if (!config.enabled) return next();
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    const token = String(req.header('x-solomon-ingress-token') ?? '');
    const forwardedProto = String(req.header('x-forwarded-proto') ?? '').toLowerCase();
    const forwardedHost = String(req.header('x-forwarded-host') ?? '').toLowerCase();
    const forwardedFor = String(req.header('x-forwarded-for') ?? '').trim();
    const origin = req.header('origin');
    const verified = Boolean(
      config.ingressToken
      && safeEqual(token, config.ingressToken)
      && loopbackSocket(req.socket.remoteAddress)
      && forwardedProto === 'https'
      && forwardedHost === config.publicHost
      && forwardedFor.length > 0
      && !forwardedFor.includes(',')
      && (!origin || config.allowedOrigins.includes(origin))
      && !req.header('forwarded')
    );
    if (!verified) return rejectIngress(res);
    delete req.headers['x-solomon-ingress-token'];
    res.locals.publicSaasIngressVerified = true;
    return next();
  };
}

interface RateRecord { windowStartedAt: number; count: number }

export function publicSaasRateLimitBoundary(config: PublicSaasDeploymentBoundaryConfig, now: () => number = Date.now): RequestHandler {
  const records = new Map<string, RateRecord>();
  return (req, res, next) => {
    if (!config.enabled) return next();
    const client = String(req.header('x-forwarded-for') ?? 'unknown');
    const login = req.path === '/api/auth/login';
    const group = login ? 'login' : 'global';
    const limit = login ? config.loginAttemptsPerMinute : config.globalRequestsPerMinute;
    const key = `${group}:${client}`;
    const currentTime = now();
    const existing = records.get(key);
    const record = !existing || currentTime - existing.windowStartedAt >= 60_000
      ? { windowStartedAt: currentTime, count: 0 }
      : existing;
    record.count += 1;
    records.set(key, record);
    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, limit - record.count)));
    if (record.count > limit) {
      const retryAfter = Math.max(1, Math.ceil((record.windowStartedAt + 60_000 - currentTime) / 1000));
      return res.status(429).set('Retry-After', String(retryAfter)).set('Cache-Control', 'no-store').json({
        ok: false,
        error: 'PUBLIC_RATE_LIMITED',
        retryable: true,
      });
    }
    if (records.size > 10_000) {
      for (const [recordKey, item] of records) if (currentTime - item.windowStartedAt >= 60_000) records.delete(recordKey);
    }
    return next();
  };
}

function publicAnonymousPath(req: Request): boolean {
  if ((req.method === 'GET' || req.method === 'HEAD') && req.path === '/api/health') return true;
  if (req.method === 'GET' && req.path === '/api/auth/status') return true;
  if (req.method === 'POST' && req.path === '/api/auth/login') return true;
  if ((req.method === 'GET' || req.method === 'POST') && req.path === '/api/connector-oauth-callback') return true;
  return false;
}

function webhookPath(req: Request): boolean {
  return req.method === 'POST'
    && (req.path.startsWith('/api/processor-webhooks/') || req.path.startsWith('/api/payment-entitlement-webhooks/'));
}

export function publicSaasApiAuthBoundary(config: PublicSaasDeploymentBoundaryConfig): RequestHandler {
  return (req, res, next) => {
    if (!config.enabled) return next();
    if (webhookPath(req) || publicAnonymousPath(req)) return next();
    if (req.path === '/api/auth/bootstrap') {
      return res.status(403).set('Cache-Control', 'no-store').json({ ok: false, error: 'PUBLIC_BOOTSTRAP_DISABLED' });
    }
    if (!req.path.startsWith('/api/') && !req.path.startsWith('/evidence-screenshots/')) return next();
    return authSessionMiddleware(req, res, next);
  };
}

export function publicSaasJsonBoundary(config: PublicSaasDeploymentBoundaryConfig): RequestHandler {
  const parser = express.json({ limit: config.requestBodyLimit, strict: true, type: 'application/json' });
  return (req, res, next) => {
    if (!config.enabled || webhookPath(req) || req.path === '/api/connector-oauth-callback') return next();
    return parser(req, res, next);
  };
}

function requestedTenants(req: Request): string[] {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
  return [req.header('x-tenant-id'), req.query?.tenantId, body.tenantId, body.tenant_id, body.tenant]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim());
}

export function publicSaasTenantBoundary(config: PublicSaasDeploymentBoundaryConfig): RequestHandler {
  return (req, res, next) => {
    if (!config.enabled || webhookPath(req) || publicAnonymousPath(req)) return next();
    const session = getRequestAuthenticatedSession(req);
    if (!session) return res.status(401).json({ ok: false, error: 'PUBLIC_SESSION_REQUIRED' });
    const tenantId = String(session.account.defaultTenantId ?? '').trim();
    if (!tenantId || requestedTenants(req).some((candidate) => candidate !== tenantId)) {
      return res.status(403).set('Cache-Control', 'no-store').json({ ok: false, error: 'PUBLIC_TENANT_MISMATCH' });
    }
    req.headers['x-tenant-id'] = tenantId;
    if (req.body && typeof req.body === 'object' && !Array.isArray(req.body) && !Object.prototype.hasOwnProperty.call(req.body, 'tenantId')) {
      Object.defineProperty(req.body, 'tenantId', { value: tenantId, enumerable: false, writable: false, configurable: false });
    }
    res.locals.publicSaasTenantId = tenantId;
    return next();
  };
}
