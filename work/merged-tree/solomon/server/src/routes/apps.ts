// LIVE ROUTE for the natively-extracted app capabilities (SOLOMON_APPS "extract native, retire Python").
// This is the integration step: the appforge (app-builder) and leadengine (lead-generation) capabilities
// were extracted into the governed spine and proven at the module level; mounting them here makes them
// REACHABLE in the running server (extraction != integration) and pulls them into the reality-gate
// compile-closure. Every capability runs through Solomon's governed lanes (local-first inference for
// appforge; the governed SSRF-safe fetch lane for leadengine's OSM egress).
import { Router, type Request, type Response, type NextFunction } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { planAppSpec, type StructuredGenerator } from '../apps/appforge/app-spec-planner.js';
import { runBuild, runLedgeredBuild, type DeployAdapter } from '../apps/appforge/forge-orchestrator.js';
import { RunLedger, PendingRunLimitError, InsufficientCreditError, IdempotencyKeyReusedError, type RunRow } from '../apps/appforge/run-ledger.js';
import { runPipeline } from '../apps/leadengine/pipeline.js';
import { exportLeadsCsv } from '../apps/leadengine/export.js';
import { resolvePack } from '../apps/leadengine/packs.js';
import type { JsonFetcher } from '../apps/leadengine/discovery.js';
import { leadRunFingerprint, runLedgeredLeadRun } from '../apps/leadengine/ledgered-run.js';
import { quarantineDistressList, type DistressListProof } from '../apps/leadengine/distress-upload.js';
import { loadAppendages } from '../apps/appendage-registry.js';
import { getRequestAuthenticatedSession } from '../runtime/account-auth.js';
import { requireBuildingTier, UPGRADE_URL } from '../runtime/runtime-tier.js';
import { resolveTenantPaymentEntitlement } from '../runtime/payment-entitlement-runtime.js';
import { getDataRoot } from '../utils/runtime-paths.js';
import { logger } from '../utils/logging.js';

export const appsRouter = Router();

const asString = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

// The leadengine overrides (enrichTopN / finalLeadCount) both index the candidate pipeline via slice(0, n):
// enrichTopN bounds how many candidates get the (costly) DNS/enrichment sweep, finalLeadCount bounds the
// paid deliverable. A raw Number.isFinite() check let malformed values through — finalLeadCount:0 slices to an
// empty (but 200) paid CSV, and enrichTopN:-1 makes slice(0,-1) enrich nearly the whole seeded universe
// (hundreds of unintended DNS ops). Both must be positive integers with a sane upper bound. The bound is set
// well above the pipeline's defaults (enrichTopN 150, finalLeadCount 100) and the OSM seedTarget (~400) so a
// legitimate large run still passes, while an unbounded/degenerate override is rejected.
export const LEAD_COUNT_MAX = 1000;
export interface LeadCountValidation { ok: boolean; value?: number; error?: string }
/** Validate an OPTIONAL positive-integer lead-count override. Absent → ok with no value (pipeline default
 *  applies). Present values must be a finite integer in [1..LEAD_COUNT_MAX]; 0, negative, fractional, NaN,
 *  or oversized → not ok (the route turns this into a 400) rather than a silent empty/unbounded run. */
export function validateLeadCountOverride(field: string, raw: unknown): LeadCountValidation {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  const n = Number(raw);
  if (!Number.isFinite(n)) return { ok: false, error: `${field} must be a finite number` };
  if (!Number.isInteger(n)) return { ok: false, error: `${field} must be a whole integer` };
  if (n < 1) return { ok: false, error: `${field} must be at least 1` };
  if (n > LEAD_COUNT_MAX) return { ok: false, error: `${field} must not exceed ${LEAD_COUNT_MAX}` };
  return { ok: true, value: n };
}

// The artifact producers (appforge /build → ZIP, leadengine /run → CSV) are PAID standalone
// products (App Forge, Lead Engine). The router is mounted with optionalAuthSessionMiddleware
// (guests welcome for the inventory + plan), so these two routes carry their own gate: they
// hand back a downloadable artifact, and an unauthenticated guest must NOT obtain one directly
// from the main server. This mirrors the sibling building engines (codegen/fabrication), which
// ride requireBuildingTier — but because those routes also alter no protected artifact, the
// artifact producers additionally require a resolved account session (the mount's optional-auth
// leaves req.solomonAuthSession set only when a real session — or the sovereign-local owner —
// was resolved). Order: auth first (401 guest), then the paid-tier entitlement (402 free tier).
function requireEntitledSession(req: Request, res: Response, next: NextFunction): void {
  const session = getRequestAuthenticatedSession(req);
  if (!session) {
    res.status(401).json({
      ok: false,
      error: 'auth_required',
      message: 'This is a paid Solomon product. Sign in with an entitled account to run it.',
      upgradeUrl: UPGRADE_URL,
    });
    return;
  }
  next();
}

// Tenant PAYMENT-ENTITLEMENT gate. requireEntitledSession only proves a session exists and
// requireBuildingTier only checks the DEPLOYMENT-WIDE runtime tier (an env capability) — NEITHER verifies
// the TENANT'S payment contract. So when SOLOMON_ENFORCE_PAYMENT_ENTITLEMENTS=1 (a hosted SaaS deployment),
// an authenticated tenant whose contract is inactive/suspended could still obtain the App Forge ZIP / Lead
// Engine CSV for free. Mirror the evaluation lane (entitlement-engine): resolve the tenant's entitlement and
// refuse 402 when it is not ACTIVE. Off (local/dev, the default) it is a no-op, exactly like the eval lane.
export function requireTenantPaymentEntitlement(req: Request, res: Response, next: NextFunction): void {
  if (process.env.SOLOMON_ENFORCE_PAYMENT_ENTITLEMENTS !== '1') { next(); return; }
  const tenantId = getRequestAuthenticatedSession(req)?.account?.defaultTenantId ?? '';
  try {
    const entitlement = resolveTenantPaymentEntitlement(tenantId);
    if (!entitlement.entitled) {
      res.status(402).json({ ok: false, error: 'payment_entitlement_required', state: entitlement.state, message: 'This tenant has no active payment entitlement for this product.', upgradeUrl: UPGRADE_URL });
      return;
    }
  } catch {
    res.status(402).json({ ok: false, error: 'payment_entitlement_unproven', message: "Could not verify this tenant's payment entitlement.", upgradeUrl: UPGRADE_URL });
    return;
  }
  next();
}

/** Inventory of the natively-extracted app capabilities + the still-discovered appendage manifests. */
appsRouter.get('/', (_req, res) => {
  let appendages: Array<{ id: string; name: string }> = [];
  try { appendages = loadAppendages().registered.map((r) => ({ id: r.manifest.id, name: r.manifest.name })); } catch { appendages = []; }
  res.json({
    capabilities: [
      { app: 'appforge', capability: 'app-builder', native: true, endpoints: ['POST /api/apps/appforge/plan', 'POST /api/apps/appforge/build'] },
      { app: 'leadengine', capability: 'lead-generation', native: true, endpoints: ['POST /api/apps/leadengine/run'] },
    ],
    credits: { ledgerEnabled: creditLedgerEnabled(), endpoints: ['GET /api/apps/credits', 'POST /api/apps/credits/grant (ROOT)'] },
    appendages,
  });
});

// ── Anonymous planning limiter — /appforge/plan is guest-reachable and each call runs a local model
// (up to 20s, large prompts). Left unbounded, a flood of concurrent planAppSpec calls saturates the
// local inference lane. A guest still gets to try one plan; beyond a small per-IP token bucket, OR when
// the global in-flight cap is already reached, we shed load with 429 (mirrors hall-of-fame's per-IP bucket).
const PLAN_RATE = { capacity: 3, windowMs: 60_000 } as const; // 3 plans / minute / IP
const planBuckets = new Map<string, { tokens: number; last: number }>();
function takePlanToken(ip: string): boolean {
  const now = Date.now();
  const b = planBuckets.get(ip) ?? { tokens: PLAN_RATE.capacity, last: now };
  b.tokens = Math.min(PLAN_RATE.capacity, b.tokens + ((now - b.last) / PLAN_RATE.windowMs) * PLAN_RATE.capacity);
  b.last = now;
  if (b.tokens < 1) { planBuckets.set(ip, b); return false; }
  b.tokens -= 1; planBuckets.set(ip, b);
  return true;
}
const PLAN_MAX_INFLIGHT = 4; // global cap on concurrent local-model planning runs
let planInFlight = 0;
function planClientIp(req: Request): string { return req.ip || req.socket?.remoteAddress || 'unknown'; }

// ── Bounded concurrency for the PAID ARTIFACT PRODUCERS (/appforge/build → ZIP, /leadengine/run → CSV).
// Each starts a heavy job INLINE: a local-model app build, or a DNS-heavy lead pipeline. The anonymous
// planner caps itself (above), but these paid routes did not — so one entitled account firing concurrent
// requests could launch enough simultaneous local-model builds / hundreds-of-DNS lead runs to saturate the
// shared box (bypassing the standalone apps' own bounded worker queues). Global + per-principal in-flight
// caps; over the cap the route sheds with 429 BEFORE the job starts. Env-tunable.
const ARTIFACT_MAX_INFLIGHT = Number(process.env.APPS_ARTIFACT_MAX_INFLIGHT) || 4;               // global
const ARTIFACT_MAX_INFLIGHT_PER_PRINCIPAL = Number(process.env.APPS_ARTIFACT_MAX_INFLIGHT_PER_PRINCIPAL) || 1;
let artifactInFlight = 0;
const artifactInFlightByPrincipal = new Map<string, number>();

/** The principal a concurrency slot is charged to: the authenticated account (these routes require one),
 *  falling back to the client IP so the cap can never key every caller to a single bucket. */
function artifactPrincipal(req: Request): string {
  const session = getRequestAuthenticatedSession(req);
  const accountId = session?.account?.id;
  return accountId ? `acct:${accountId}` : `ip:${req.ip || req.socket?.remoteAddress || 'unknown'}`;
}

/** Try to take one artifact-lane slot for `principal`; false when the global OR per-principal cap is hit. */
function tryAcquireArtifactSlot(principal: string): boolean {
  if (artifactInFlight >= ARTIFACT_MAX_INFLIGHT) return false;
  if ((artifactInFlightByPrincipal.get(principal) ?? 0) >= ARTIFACT_MAX_INFLIGHT_PER_PRINCIPAL) return false;
  artifactInFlight += 1;
  artifactInFlightByPrincipal.set(principal, (artifactInFlightByPrincipal.get(principal) ?? 0) + 1);
  return true;
}

function releaseArtifactSlot(principal: string): void {
  artifactInFlight = Math.max(0, artifactInFlight - 1);
  const remaining = (artifactInFlightByPrincipal.get(principal) ?? 0) - 1;
  if (remaining > 0) artifactInFlightByPrincipal.set(principal, remaining);
  else artifactInFlightByPrincipal.delete(principal);
}

/** Test-only hooks for the artifact-lane limiter (drive/reset without running a real heavy build). */
export const __artifactLane = {
  tryAcquire: tryAcquireArtifactSlot,
  release: releaseArtifactSlot,
  reset(): void { artifactInFlight = 0; artifactInFlightByPrincipal.clear(); },
  caps: { global: ARTIFACT_MAX_INFLIGHT, perPrincipal: ARTIFACT_MAX_INFLIGHT_PER_PRINCIPAL },
};

// ── Per-run CREDIT LEDGER for the paid producers (SOLOMON_APPS_CREDIT_LEDGER=1; default OFF) ─────────────
// The in-memory limiter above bounds CONCURRENCY; it charges nothing. The ledger (apps/appforge/run-ledger.ts,
// one SQLite file per product under <data>/sqlite/apps/) makes each paid run cost exactly one credit:
//   • debit per run, atomically, at reservation — a refused reservation (402 purchase_required, 429
//     too_many_pending_runs from the DURABLE pending caps) charges nothing and runs nothing;
//   • a run that fails (thrown build, FCRA block, empty acquisition) is refunded EXACTLY once;
//   • an `Idempotency-Key` header makes a retry return the ORIGINAL run (its stored artifact when still
//     retained) — never a second debit, never a second run. Keys are scoped to the ACCOUNT (two accounts of
//     one tenant never share a key) and bound to the request: the same key with a different prompt / lead
//     request is refused 422 IDEMPOTENCY_KEY_REUSED, never answered with the first request's artifact;
//   • every committed run carries a hash-verified provenance record, returned with the artifact;
//   • every credit movement is a hash-chained ledger event, and the route writes an AUDIT line with the
//     tenant, account and run id.
// Charging is an operator BILLING decision, so the flag defaults OFF: with it off the routes behave exactly as
// before and every response says credits are not being charged. Subscribers are tenant-scoped
// (`tenant:<defaultTenantId>`); the device owner (ROOT) is metered as admin (recorded, never debited).
export type CreditProduct = 'appforge' | 'leadengine';

export function creditLedgerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SOLOMON_APPS_CREDIT_LEDGER === '1';
}

export const CREDITS_OFF_NOTICE = Object.freeze({
  ledgerEnabled: false,
  charged: false,
  message: 'Credits are not being charged: the per-run credit ledger is off (SOLOMON_APPS_CREDIT_LEDGER is not 1). Turning charging on is an operator billing decision.',
});

const _ledgers = new Map<CreditProduct, RunLedger>();

function artifactDir(product: CreditProduct): string {
  const dir = join(getDataRoot(), 'apps', `${product}-artifacts`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function artifactPath(product: CreditProduct, ref: string): string {
  if (!/^[0-9a-f-]{36}\.(zip|csv)$/.test(ref)) throw new Error('ARTIFACT_REF_INVALID');
  return join(artifactDir(product), ref);
}

function diskArtifacts(product: CreditProduct, ext: 'zip' | 'csv') {
  return {
    put: (runId: string, bytes: Uint8Array): string => { const ref = `${runId}.${ext}`; writeFileSync(artifactPath(product, ref), bytes, { mode: 0o600 }); return ref; },
    delete: (ref: string): void => { rmSync(artifactPath(product, ref), { force: true }); },
  };
}

/** The product's ledger. Opened once; on open, restart recovery refunds every run a restart interrupted. */
export function appsCreditLedger(product: CreditProduct): RunLedger {
  const existing = _ledgers.get(product);
  if (existing) return existing;
  const ledger = new RunLedger({
    product,
    evictArtifact: (run) => { if (run.artifactRef) { try { rmSync(artifactPath(product, run.artifactRef), { force: true }); } catch { /* best-effort */ } } },
  });
  // Runs execute INLINE in the HTTP request, so after a restart nothing is still running and nothing queued can
  // be resumed: 'running' → error + refund (reconcile), and a never-started 'queued' row is failed + refunded too.
  const recovered = ledger.reconcile();
  for (const queued of recovered.resubmit) ledger.fail(queued.runId, 'Run never started before a server restart; credit refunded.');
  if (recovered.interrupted.length || recovered.resubmit.length) {
    logger.audit('apps', 'Credit ledger restart recovery', { product, interrupted: recovered.interrupted.length, neverStarted: recovered.resubmit.length });
  }
  _ledgers.set(product, ledger);
  return ledger;
}

/** Test-only: close + forget the ledgers (so a proof can reopen them against a fresh data dir or restart). */
export const __appsCreditLedgerForTests = {
  reset(): void { for (const ledger of _ledgers.values()) { try { ledger.close(); } catch { /* already closed */ } } _ledgers.clear(); },
};

interface CreditSubject { subscriberId: string; admin: boolean; tenantId: string | null; accountId: string }

const safeId = (value: unknown): string => String(value ?? '').trim().replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, 120);

/** Who a run is charged to. Tenant-scoped; ROOT (the device owner / operator) is metered as admin. */
function creditSubject(req: Request): CreditSubject {
  const account = getRequestAuthenticatedSession(req)?.account;
  const accountId = safeId(account?.id) || 'unknown';
  const tenantId = safeId(account?.defaultTenantId) || null;
  if (account?.role === 'ROOT') return { subscriberId: `operator:${accountId}`, admin: true, tenantId, accountId };
  return { subscriberId: tenantId ? `tenant:${tenantId}` : `account:${accountId}`, admin: false, tenantId, accountId };
}

function readIdempotencyKey(req: Request): { ok: true; key: string | null } | { ok: false; error: string } {
  const raw = req.get('idempotency-key');
  if (raw === undefined) return { ok: true, key: null };
  const key = raw.trim();
  if (!/^[A-Za-z0-9._:-]{8,80}$/.test(key)) return { ok: false, error: 'Idempotency-Key must be 8-80 characters of [A-Za-z0-9._:-].' };
  return { ok: true, key };
}

/** The ledger-side key: the client's Idempotency-Key scoped to the calling ACCOUNT (the ledger scopes keys per
 *  subscriber = tenant; without this, another account of the same tenant reusing a key would be handed this
 *  account's run and artifact). Hashed so it fits the ledger's key column. */
function accountScopedKey(subject: CreditSubject, key: string | null): string | null {
  if (!key) return null;
  return `acct:${createHash('sha256').update(`${subject.accountId}\u0000${key}`).digest('hex')}`;
}

/** 422 for an Idempotency-Key reused with a different request (nothing run, nothing charged). */
function keyReused(res: Response, product: CreditProduct, ledger: RunLedger, subject: CreditSubject, error: IdempotencyKeyReusedError): void {
  auditRun(product, 'idempotency key reused with a different request (refused)', subject, null, { existingRunId: error.runId });
  res.status(422).json({ ok: false, error: 'IDEMPOTENCY_KEY_REUSED', message: 'This Idempotency-Key was already used for a different request. Send a new key for a new request; nothing was run or charged.', credits: creditsPayload(ledger, subject, null, false) });
}

function creditsPayload(ledger: RunLedger, subject: CreditSubject, run: RunRow | null, chargedThisRequest: boolean) {
  return {
    ledgerEnabled: true,
    admin: subject.admin,
    subscriberId: subject.subscriberId,
    runId: run?.id ?? null,
    chargedThisRequest,
    runCharged: Boolean(run?.creditDebited) && !run?.creditRefunded,
    refunded: Boolean(run?.creditRefunded),
    balance: subject.admin ? null : ledger.balance(subject.subscriberId),
  };
}

function auditRun(product: CreditProduct, event: string, subject: CreditSubject, run: RunRow | null, extra: Record<string, unknown> = {}): void {
  logger.audit('apps', `Credit ledger: ${event}`, { product, tenantId: subject.tenantId, accountId: subject.accountId, subscriberId: subject.subscriberId, runId: run?.id ?? null, debited: run?.creditDebited ?? false, refunded: run?.creditRefunded ?? false, ...extra });
}

/** Answer an Idempotency-Key retry from the ORIGINAL run — nothing is re-run or re-charged. */
function replayRun(res: Response, product: CreditProduct, ledger: RunLedger, subject: CreditSubject, run: RunRow): void {
  const credits = creditsPayload(ledger, subject, run, false);
  const provenance = ledger.provenance(run.id);
  auditRun(product, 'idempotent replay', subject, run, { status: run.status });
  if (run.status === 'queued' || run.status === 'running') { res.status(409).json({ ok: false, state: 'RUN_IN_PROGRESS', reused: true, runId: run.id, credits }); return; }
  if (run.status === 'error') { res.status(409).json({ ok: false, state: 'RUN_FAILED', reused: true, runId: run.id, message: run.message, credits }); return; }
  if (run.evicted || !run.artifactRef) { res.status(410).json({ ok: false, state: 'ARTIFACT_EVICTED', reused: true, runId: run.id, provenance, credits }); return; }
  let bytes: Buffer;
  try { bytes = readFileSync(artifactPath(product, run.artifactRef)); }
  catch { res.status(410).json({ ok: false, state: 'ARTIFACT_EVICTED', reused: true, runId: run.id, provenance, credits }); return; }
  if (!provenance || !ledger.verifyProvenance(run.id) || createHash('sha256').update(bytes).digest('hex') !== provenance.artifactSha256) {
    res.status(500).json({ ok: false, state: 'ARTIFACT_INTEGRITY_FAILED', reused: true, runId: run.id, credits });
    return;
  }
  res.json({ ok: true, reused: true, runId: run.id, appName: run.appName, provenance, credits, [product === 'appforge' ? 'zipBase64' : 'csvBase64']: bytes.toString('base64') });
}

/** The caller's balances (tenant-scoped). */
appsRouter.get('/credits', requireEntitledSession, (req, res) => {
  if (!creditLedgerEnabled()) { res.json({ ...CREDITS_OFF_NOTICE }); return; }
  const subject = creditSubject(req);
  const products = Object.fromEntries((['appforge', 'leadengine'] as const).map((product) => {
    const ledger = appsCreditLedger(product);
    return [product, { balance: subject.admin ? null : ledger.balance(subject.subscriberId), pending: ledger.pendingCounts(subject.subscriberId).subscriber, caps: ledger.caps }];
  }));
  res.json({ ledgerEnabled: true, subscriberId: subject.subscriberId, admin: subject.admin, products });
});

/** ROOT-only credit grant (the operator records a verified payment). Audited + hash-chained. */
appsRouter.post('/credits/grant', requireEntitledSession, (req, res) => {
  const session = getRequestAuthenticatedSession(req);
  if (session?.account?.role !== 'ROOT') { res.status(403).json({ ok: false, error: 'root_required', message: 'Only the operator (ROOT) can grant credits.' }); return; }
  const product = asString(req.body?.product) as CreditProduct;
  const tenantId = asString(req.body?.tenantId);
  const credits = Number(req.body?.credits);
  if (product !== 'appforge' && product !== 'leadengine') { res.status(400).json({ ok: false, error: 'product must be appforge or leadengine' }); return; }
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(tenantId)) { res.status(400).json({ ok: false, error: 'tenantId is required' }); return; }
  if (!Number.isInteger(credits) || credits < 1 || credits > 100_000) { res.status(400).json({ ok: false, error: 'credits must be an integer in [1..100000]' }); return; }
  const subscriberId = `tenant:${tenantId}`;
  const balance = appsCreditLedger(product).grantCredits(subscriberId, credits);
  logger.audit('apps', 'Credit ledger: grant', { product, tenantId, subscriberId, credits, balance, grantedBy: safeId(session.account.id) });
  res.json({ ok: true, product, subscriberId, balance, ledgerEnabled: creditLedgerEnabled() });
});

// ── Test seams (hermetic proofs only; production never sets them) ─────────────────────────────────────
export interface AppsRouteSeams {
  /** Lead Engine discovery / Assessor transport (defaults to the governed SSRF-safe fetch lane). */
  leadFetchJson?: JsonFetcher;
  /** App Forge Stage-1 generator (defaults to the governed local-first lane). */
  buildPlan?: StructuredGenerator;
  /** App Forge deploy seam (defaults to "not configured"). */
  buildDeploy?: DeployAdapter | null;
}
let _seams: AppsRouteSeams = {};
export function __setAppsRouteSeamsForTests(seams: AppsRouteSeams | null): void { _seams = seams ?? {}; }

/** appforge Stage 1 — natural-language prompt → app-spec, via the governed local-first inference lane. */
appsRouter.post('/appforge/plan', async (req, res) => {
  const prompt = asString(req.body?.prompt);
  if (!prompt) { res.status(400).json({ error: 'prompt is required' }); return; }
  // Bound anonymous load on the shared local inference lane: per-IP rate first, then the global in-flight cap.
  if (!takePlanToken(planClientIp(req))) { res.status(429).json({ error: 'plan rate limit exceeded — try again shortly' }); return; }
  if (planInFlight >= PLAN_MAX_INFLIGHT) { res.status(429).json({ error: 'planner busy — too many concurrent plans, try again shortly' }); return; }
  planInFlight += 1;
  try {
    const r = await planAppSpec({ prompt, timeoutMs: 20000 });
    res.json({ source: r.source, providerLane: r.providerLane, model: r.model, latencyMs: r.latencyMs, note: r.note, spec: r.spec });
  } catch (error) { res.status(500).json({ error: error instanceof Error ? error.message : 'plan failed' }); }
  finally { planInFlight -= 1; }
});

/** appforge full build — plan → generate → package. Hermetic by default (built-in codegen, local storage). */
appsRouter.post('/appforge/build', requireEntitledSession, requireBuildingTier, requireTenantPaymentEntitlement, async (req, res) => {
  const prompt = asString(req.body?.prompt);
  if (!prompt) { res.status(400).json({ error: 'prompt is required' }); return; }
  if (creditLedgerEnabled()) { await ledgeredAppforgeBuild(req, res, prompt); return; }
  // Shed load BEFORE starting the (heavy, local-model) build: global + per-principal in-flight caps.
  const principal = artifactPrincipal(req);
  if (!tryAcquireArtifactSlot(principal)) {
    res.status(429).json({ ok: false, state: 'ARTIFACT_LANE_BUSY', error: 'too many concurrent builds — try again shortly' });
    return;
  }
  try {
    const r = await runBuild({ prompt, timeoutMs: 20000, plan: _seams.buildPlan, deploy: _seams.buildDeploy });
    res.json({
      appName: r.appName,
      planSource: r.planSource,
      providerLane: r.planProviderLane,
      codegenEngine: r.codegenEngine,
      baas: r.baas,
      steps: r.steps,
      files: r.files.map((f) => ({ path: f.path, bytes: Buffer.byteLength(f.contents) })),
      publicUrl: r.publicUrl,
      zipBase64: Buffer.from(r.zip).toString('base64'),
      credits: CREDITS_OFF_NOTICE,
    });
  } catch (error) { res.status(500).json({ error: error instanceof Error ? error.message : 'build failed', credits: CREDITS_OFF_NOTICE }); }
  finally { releaseArtifactSlot(principal); }
});

/** The ledgered (charged) App Forge build — reached only when SOLOMON_APPS_CREDIT_LEDGER=1. */
async function ledgeredAppforgeBuild(req: Request, res: Response, prompt: string): Promise<void> {
  const keyCheck = readIdempotencyKey(req);
  if (!keyCheck.ok) { res.status(400).json({ ok: false, error: keyCheck.error }); return; }
  const ledger = appsCreditLedger('appforge');
  const subject = creditSubject(req);
  if (subject.admin) ledger.ensureAdmin(subject.subscriberId);
  const idempotencyKey = accountScopedKey(subject, keyCheck.key);
  let existing: RunRow | null;
  try { existing = ledger.lookup(subject.subscriberId, idempotencyKey, prompt); }
  catch (error) { if (error instanceof IdempotencyKeyReusedError) { keyReused(res, 'appforge', ledger, subject, error); return; } throw error; }
  if (existing) { replayRun(res, 'appforge', ledger, subject, existing); return; }
  const principal = artifactPrincipal(req);
  if (!tryAcquireArtifactSlot(principal)) {
    res.status(429).json({ ok: false, state: 'ARTIFACT_LANE_BUSY', error: 'too many concurrent builds — try again shortly', credits: creditsPayload(ledger, subject, null, false) });
    return;
  }
  const reserved: { run: RunRow | null } = { run: null };
  try {
    const outcome = await runLedgeredBuild({
      ledger, subscriberId: subject.subscriberId, prompt, idempotencyKey, timeoutMs: 20000,
      plan: _seams.buildPlan, deploy: _seams.buildDeploy, artifacts: diskArtifacts('appforge', 'zip'),
      onReserved: (run) => { reserved.run = run; auditRun('appforge', subject.admin ? 'reserved (admin, unmetered)' : 'debit', subject, run); },
    });
    if (outcome.reused) { replayRun(res, 'appforge', ledger, subject, outcome.run); return; }
    const r = outcome.result!;
    auditRun('appforge', 'committed', subject, outcome.run, { artifactSha256: outcome.provenance?.artifactSha256 ?? null });
    res.json({
      appName: r.appName,
      planSource: r.planSource,
      providerLane: r.planProviderLane,
      codegenEngine: r.codegenEngine,
      baas: r.baas,
      steps: r.steps,
      files: r.files.map((f) => ({ path: f.path, bytes: Buffer.byteLength(f.contents) })),
      publicUrl: r.publicUrl,
      zipBase64: Buffer.from(r.zip).toString('base64'),
      runId: outcome.run.id,
      provenance: outcome.provenance,
      credits: creditsPayload(ledger, subject, outcome.run, !subject.admin),
    });
  } catch (error) {
    // A concurrent request that used the same key for a different prompt won the reservation first.
    if (error instanceof IdempotencyKeyReusedError) { keyReused(res, 'appforge', ledger, subject, error); return; }
    if (error instanceof PendingRunLimitError) {
      res.status(429).json({ ok: false, state: 'TOO_MANY_PENDING_RUNS', error: 'too_many_pending_runs', scope: error.scope, credits: creditsPayload(ledger, subject, null, false) });
      return;
    }
    if (error instanceof InsufficientCreditError) {
      res.status(402).json({ ok: false, error: 'purchase_required', message: 'No App Forge credits left for this tenant. Nothing was built or charged.', upgradeUrl: UPGRADE_URL, credits: creditsPayload(ledger, subject, null, false) });
      return;
    }
    const run = reserved.run ? ledger.get(reserved.run.id) : null;
    auditRun('appforge', 'failed + refunded', subject, run, { error: error instanceof Error ? error.message : String(error) });
    res.status(500).json({ error: error instanceof Error ? error.message : 'build failed', runId: run?.id ?? null, credits: creditsPayload(ledger, subject, run, false) });
  } finally { releaseArtifactSlot(principal); }
}

/** leadengine full pipeline — FCRA gate → seed(OSM) → cheap-score → enrich → money-score → compliance → rank.
 *  OSM egress rides the governed SSRF-safe fetch lane; an FCRA-regulated intent is refused (422).
 *  Residential (real-estate) runs may carry an operator-exported county distress list (`distressCsv`, CSV
 *  text, bounded): it goes through the upload quarantine and only the promoted derivative reaches the
 *  pipeline (apps/leadengine/distress-upload.ts). With SOLOMON_APPS_CREDIT_LEDGER=1 the run is charged
 *  through the credit ledger (apps/leadengine/ledgered-run.ts). */
appsRouter.post('/leadengine/run', requireEntitledSession, requireBuildingTier, requireTenantPaymentEntitlement, async (req, res) => {
  const yourBusiness = asString(req.body?.yourBusiness);
  const target = asString(req.body?.target);
  const area = asString(req.body?.area);
  if (!yourBusiness || !target || !area) { res.status(400).json({ error: 'yourBusiness, target, and area are required' }); return; }
  const enrichCheck = validateLeadCountOverride('enrichTopN', req.body?.enrichTopN);
  if (!enrichCheck.ok) { res.status(400).json({ error: enrichCheck.error }); return; }
  const finalCheck = validateLeadCountOverride('finalLeadCount', req.body?.finalLeadCount);
  if (!finalCheck.ok) { res.status(400).json({ error: finalCheck.error }); return; }
  const enrichTopN = enrichCheck.value;
  const finalLeadCount = finalCheck.value;
  const industryOverride = asString(req.body?.industryOverride) || undefined;
  const dealValueDriver = asString(req.body?.dealValueDriver) || undefined;

  // Distress list: validated up front (shape + applicability), quarantined after the lane slot is held.
  const distressRaw = req.body?.distressCsv;
  const hasDistress = distressRaw !== undefined && distressRaw !== null;
  if (hasDistress) {
    if (typeof distressRaw !== 'string') { res.status(400).json({ ok: false, error: 'DISTRESS_LIST_INVALID', message: 'distressCsv must be CSV text.' }); return; }
    if (resolvePack(yourBusiness, target, industryOverride).universe?.source !== 'assessor-maricopa') {
      res.status(400).json({ ok: false, error: 'DISTRESS_LIST_NOT_APPLICABLE', message: 'A distress list only applies to the residential real-estate motion (motivated-seller runs).' });
      return;
    }
  }

  const ledgerOn = creditLedgerEnabled();
  const keyCheck = ledgerOn ? readIdempotencyKey(req) : { ok: true as const, key: null };
  if (!keyCheck.ok) { res.status(400).json({ ok: false, error: keyCheck.error }); return; }
  const ledger = ledgerOn ? appsCreditLedger('leadengine') : null;
  const subject = ledgerOn ? creditSubject(req) : null;
  // The request's identity for idempotency: every lead input plus the hash of the distress list AS UPLOADED
  // (known before quarantine), the same fingerprint runLedgeredLeadRun reserves under.
  const distressSourceSha256 = hasDistress ? createHash('sha256').update(distressRaw as string).digest('hex') : null;
  const idempotencyKey = subject ? accountScopedKey(subject, keyCheck.key) : null;
  if (ledger && subject) {
    if (subject.admin) ledger.ensureAdmin(subject.subscriberId);
    let existing: RunRow | null;
    try { existing = ledger.lookup(subject.subscriberId, idempotencyKey, leadRunFingerprint({ yourBusiness, target, area, industryOverride, dealValueDriver, enrichTopN, finalLeadCount }, distressSourceSha256)); }
    catch (error) { if (error instanceof IdempotencyKeyReusedError) { keyReused(res, 'leadengine', ledger, subject, error); return; } throw error; }
    if (existing) { replayRun(res, 'leadengine', ledger, subject, existing); return; }
  }
  const creditsFor = (run: RunRow | null, charged: boolean) => (ledger && subject ? creditsPayload(ledger, subject, run, charged) : CREDITS_OFF_NOTICE);

  // Shed load BEFORE starting the (DNS-heavy) pipeline: same global + per-principal in-flight caps as build.
  const principal = artifactPrincipal(req);
  if (!tryAcquireArtifactSlot(principal)) {
    res.status(429).json({ ok: false, state: 'ARTIFACT_LANE_BUSY', error: 'too many concurrent runs — try again shortly', credits: creditsFor(null, false) });
    return;
  }
  const reserved: { run: RunRow | null } = { run: null };
  try {
    let distressCsv: string | undefined;
    let distressList: DistressListProof | null = null;
    if (hasDistress) {
      const tenantId = safeId(getRequestAuthenticatedSession(req)?.account?.defaultTenantId) || 'primary';
      const q = await quarantineDistressList({ tenantId, csvText: distressRaw as string, filename: asString(req.body?.distressFilename) || undefined });
      logger.audit('apps', q.ok ? 'Distress list promoted from quarantine' : 'Distress list refused', { tenantId, ok: q.ok, sourceSha256: q.ok ? q.proof.sourceSha256 : q.sourceSha256 ?? null, error: q.ok ? null : q.error });
      if (!q.ok) { res.status(q.status).json({ ok: false, error: q.error, message: q.message, indicators: q.indicators ?? [], credits: creditsFor(null, false) }); return; }
      distressCsv = q.csvText;
      distressList = q.proof;
    }
    const pipeline = { yourBusiness, target, area, industryOverride, dealValueDriver, enrichTopN, finalLeadCount, distressCsv, fetchJson: _seams.leadFetchJson };

    if (!ledger || !subject) {
      const r = await runPipeline({ ...pipeline, runId: `route-${randomUUID()}` });
      if (r.blocked) { res.status(422).json({ blocked: true, reason: r.blockReason, credits: CREDITS_OFF_NOTICE }); return; }
      // A terminal acquisition failure (e.g. an OSM outage yielding zero candidates) is NOT a produced
      // lead set — return 502 with the coverage reason instead of a 200 zero-lead CSV the customer paid for.
      if (r.acquisitionFailed) { res.status(502).json({ acquisitionFailed: true, reason: r.acquisitionFailureReason, coverageNotes: r.coverageNotes, credits: CREDITS_OFF_NOTICE }); return; }
      res.json({
        industry: r.industry,
        coverageNotes: r.coverageNotes,
        leadCount: r.leads.length,
        leads: r.leads.map((l) => ({ businessName: l.businessName, moneyScore: l.moneyScore, tier: l.tier, reachabilityStatus: l.reachabilityStatus, phone: l.phone, emails: l.emails, website: l.website })),
        csvBase64: Buffer.from(exportLeadsCsv(r.leads)).toString('base64'),
        ...(distressList ? { distressList } : {}),
        credits: CREDITS_OFF_NOTICE,
      });
      return;
    }

    const outcome = await runLedgeredLeadRun({
      ledger, subscriberId: subject.subscriberId, idempotencyKey, pipeline,
      artifacts: diskArtifacts('leadengine', 'csv'), distressListSha256: distressList?.derivativeSha256 ?? null, distressSourceSha256,
      onReserved: (run) => { reserved.run = run; auditRun('leadengine', subject.admin ? 'reserved (admin, unmetered)' : 'debit', subject, run); },
    });
    if (outcome.reused) { replayRun(res, 'leadengine', ledger, subject, outcome.run); return; }
    const r = outcome.result!;
    if (r.blocked) { auditRun('leadengine', 'blocked + refunded', subject, outcome.run); res.status(422).json({ blocked: true, reason: r.blockReason, runId: outcome.run.id, credits: creditsPayload(ledger, subject, outcome.run, false) }); return; }
    if (r.acquisitionFailed) { auditRun('leadengine', 'acquisition failed + refunded', subject, outcome.run); res.status(502).json({ acquisitionFailed: true, reason: r.acquisitionFailureReason, coverageNotes: r.coverageNotes, runId: outcome.run.id, credits: creditsPayload(ledger, subject, outcome.run, false) }); return; }
    auditRun('leadengine', 'committed', subject, outcome.run, { artifactSha256: outcome.provenance?.artifactSha256 ?? null });
    res.json({
      industry: r.industry,
      coverageNotes: r.coverageNotes,
      leadCount: r.leads.length,
      leads: r.leads.map((l) => ({ businessName: l.businessName, moneyScore: l.moneyScore, tier: l.tier, reachabilityStatus: l.reachabilityStatus, phone: l.phone, emails: l.emails, website: l.website })),
      csvBase64: Buffer.from(outcome.csv ?? '').toString('base64'),
      ...(distressList ? { distressList } : {}),
      runId: outcome.run.id,
      provenance: outcome.provenance,
      credits: creditsPayload(ledger, subject, outcome.run, !subject.admin),
    });
  } catch (error) {
    if (ledger && subject && error instanceof IdempotencyKeyReusedError) { keyReused(res, 'leadengine', ledger, subject, error); return; }
    if (ledger && subject && error instanceof PendingRunLimitError) {
      res.status(429).json({ ok: false, state: 'TOO_MANY_PENDING_RUNS', error: 'too_many_pending_runs', scope: error.scope, credits: creditsPayload(ledger, subject, null, false) });
      return;
    }
    if (ledger && subject && error instanceof InsufficientCreditError) {
      res.status(402).json({ ok: false, error: 'purchase_required', message: 'No Lead Engine credits left for this tenant. Nothing was run or charged.', upgradeUrl: UPGRADE_URL, credits: creditsPayload(ledger, subject, null, false) });
      return;
    }
    const run = ledger && reserved.run ? ledger.get(reserved.run.id) : null;
    if (ledger && subject && run) auditRun('leadengine', 'failed + refunded', subject, run, { error: error instanceof Error ? error.message : String(error) });
    res.status(500).json({ error: error instanceof Error ? error.message : 'run failed', runId: run?.id ?? null, credits: creditsFor(run, false) });
  }
  finally { releaseArtifactSlot(principal); }
});
