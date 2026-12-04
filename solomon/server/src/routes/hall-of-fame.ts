// LIVE PUBLIC ROUTE for Open Dev Hall of Fame + expansion telemetry (North Star Lock "Open Dev Hall of Fame
// / Public Idea Pot", now real). Read surface is public; the telemetry is GROUNDED — the capability-audit
// counts come from a SERVER-OWNED artifact the server reads (never from attacker-controlled query params),
// and are zero-with-an-honest-note when that artifact is absent, never fabricated. Public idea submission is
// size- and rate-limited before it can touch the durable store; the DRAWN/RELEASED lifecycle advances only
// through a ROOT-operator-gated, durably-recorded transition.
import { Router, type Request } from 'express';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createOpenDevIdea, createContributor, createFileOpenDev, createPublicExpansionTelemetry, markIdeaDrawn, markIdeaReleased, overlayIdeaTransitions, readIdeaTransitions, recordIdeaTransition, recordedIdeaEstimate, type Idea, type OpenDevLedger } from '../runtime/open-dev-hall-of-fame.js';
import { getRequestAuthenticatedSession } from '../runtime/account-auth.js';
import { drawIdeaIntoKingmakerLifecycle } from '../runtime/kingmaker-lifecycle-join.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';

/** The tenant an authenticated session belongs to (its home tenant); the local single-operator tenant when unset. */
function sessionTenantId(session: { account: { defaultTenantId?: string | null } }): string {
  const tenant = String(session.account.defaultTenantId ?? '').trim();
  return tenant || LOCAL_PRIMARY_TENANT;
}

let _od: OpenDevLedger | null = null;
function od(): OpenDevLedger { if (!_od) _od = createFileOpenDev(); return _od; }

// A finite, non-negative integer, or null when the value is not one (so a malformed audit is treated as
// "absent" — honest zero-with-a-note — rather than being coerced into a fabricated count).
const nonNegIntOrNull = (v: unknown): number | null => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null; };

// ── (a) Server-owned capability audit — the ONLY telemetry source (never query params) ──
function capabilityAuditFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.SOLOMON_CAPABILITY_AUDIT_FILE ? resolve(env.SOLOMON_CAPABILITY_AUDIT_FILE) : resolve(process.cwd(), 'artifacts', 'capability-audit.json');
}
function readServerOwnedAudit(): { proven: number; inProgress: number; missing: number } | null {
  try {
    const raw = JSON.parse(readFileSync(capabilityAuditFile(), 'utf8')) as Record<string, unknown>;
    const proven = nonNegIntOrNull(raw.proven);
    const inProgress = nonNegIntOrNull(raw.inProgress);
    const missing = nonNegIntOrNull(raw.missing);
    if (proven === null || inProgress === null || missing === null) return null;
    return { proven, inProgress, missing };
  } catch { return null; }
}

// ── (c) Durable, ROOT-gated lifecycle transitions — the update op the ledger lacks ──
// The durable transition store (read with truncated-line recovery, append-only, last write wins) now lives in
// the runtime (open-dev-hall-of-fame.ts) so the Kingmaker lifecycle join — a Vault release marking the idea
// RELEASED with contributor credit — and this ROOT route write the SAME record.
/** The ledger's ideas with the latest durable transition applied (last write wins) — so DRAWN/RELEASED counts advance. */
function overlaidIdeas(led: OpenDevLedger): Idea[] {
  return overlayIdeaTransitions(led.ideas(), readIdeaTransitions());
}

// ── (b) Submission caps + per-IP token bucket, enforced BEFORE anything is persisted ──
const FIELD_CAPS = { contributorId: 200, displayName: 200, organizationName: 200, title: 200, descriptionPlain: 4000 } as const;
const RATE = { capacity: 10, windowMs: 60_000 } as const; // 10 submissions / minute / IP
const buckets = new Map<string, { tokens: number; last: number }>();
function takeSubmissionToken(ip: string): boolean {
  const now = Date.now();
  const b = buckets.get(ip) ?? { tokens: RATE.capacity, last: now };
  b.tokens = Math.min(RATE.capacity, b.tokens + ((now - b.last) / RATE.windowMs) * RATE.capacity);
  b.last = now;
  if (b.tokens < 1) { buckets.set(ip, b); return false; }
  b.tokens -= 1; buckets.set(ip, b);
  return true;
}
function clientIp(req: Request): string { return req.ip || req.socket?.remoteAddress || 'unknown'; }

export const hallOfFameRouter = Router();

/** Public Hall of Fame + grounded expansion telemetry. Counts come from the server-owned audit only. */
hallOfFameRouter.get('/', (_req, res) => {
  const led = od();
  const ideas = overlaidIdeas(led);
  const releasedIdeas = ideas.filter((i) => i.status === 'RELEASED');
  const released = releasedIdeas.length;
  const activeIdea = ideas.find((i) => i.status === 'DRAWN');
  // Newest valid releasedAt across the RELEASED ideas (parseable timestamps only). Undefined when there has
  // been no release yet, so the telemetry omits the age honestly instead of reporting a fabricated 0.
  const lastReleasedAt = releasedIdeas
    .map((i) => i.releasedAt)
    .filter((r): r is string => typeof r === 'string' && Number.isFinite(Date.parse(r)))
    .sort()
    .pop();
  const audit = readServerOwnedAudit();
  const telemetry = createPublicExpansionTelemetry({
    generatedAt: new Date().toISOString(),
    audit: audit ?? { proven: 0, inProgress: 0, missing: 0 },
    publicContributionExpansionCount: released,
    lastReleasedAt,
    activeIdea,
    // The Kingmaker estimate recorded when the idea was drawn into the governed lifecycle — computed from
    // the real build queue (basis listed), or "Founder Review Pending" for RED. Absent = none recorded.
    activeIdeaEstimate: activeIdea ? recordedIdeaEstimate(readIdeaTransitions(), activeIdea.ideaId) : undefined,
    basisPlain: audit
      ? 'capability audit read from the server-owned artifact'
      : 'capability audit not available — counts are zero until a real server-owned audit is present (never fabricated)',
  });
  res.json({ hallOfFame: led.hallOfFame(), contributors: led.contributors().length, ideas: ideas.length, telemetry });
});

/** Submit an idea to the public pot. Unauthenticated but size- and rate-limited before it can persist. */
hallOfFameRouter.post('/idea', (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const displayName = str(b.displayName);
  const title = str(b.title);
  const organizationName = typeof b.organizationName === 'string' ? b.organizationName.trim() : '';
  const descriptionPlain = typeof b.descriptionPlain === 'string' ? b.descriptionPlain : '';
  if (!displayName || !title) { res.status(400).json({ error: 'displayName and title are required' }); return; }

  // Hall-of-Fame CREDIT identity is SERVER-OWNED, never a caller-supplied, reusable contributorId.
  // Before this, POST /idea trusted b.contributorId: an unauthenticated caller could submit under an
  // EXISTING contributor's id, the contributor insert was skipped as an apparent duplicate, and
  // withDerivedCounts() then counted the attacker's idea toward that contributor's permanent credit.
  // So the credit key is derived from the session: an authenticated submission is bound to its OWN
  // account (and accumulates legitimately across submissions); a guest gets a fresh id per submission,
  // which creates its own credited identity and can never target — or accumulate under — someone
  // else's. Any body.contributorId is ignored as identity (an anonymous guest has no verified identity
  // to accumulate under, which is the honest behavior).
  const session = getRequestAuthenticatedSession(req);
  const contributorId = session ? `acct:${session.account.id}` : `anon-${randomUUID()}`;

  // Per-field length caps — reject oversized submissions before the durable append (disk-exhaustion / event-loop guard).
  // contributorId is server-owned (bounded) and no longer checked here.
  const overCap = ([
    ['displayName', displayName, FIELD_CAPS.displayName],
    ['organizationName', organizationName, FIELD_CAPS.organizationName],
    ['title', title, FIELD_CAPS.title],
    ['descriptionPlain', descriptionPlain, FIELD_CAPS.descriptionPlain],
  ] as const).find(([, value, cap]) => value.length > cap);
  if (overCap) { res.status(413).json({ error: `${overCap[0]} exceeds the ${overCap[2]}-character limit` }); return; }

  // Per-IP token bucket — cap the submission rate before persisting.
  if (!takeSubmissionToken(clientIp(req))) { res.status(429).json({ error: 'submission rate limit exceeded — try again shortly' }); return; }

  const idea = createOpenDevIdea({
    ideaId: `idea-${randomUUID()}`,
    contributorId, displayName,
    organizationName: organizationName || undefined,
    title,
    descriptionPlain,
  });
  const led = od();
  led.addIdea(idea);
  // Register permanent contributor credit so the Hall of Fame is not empty after a real submission.
  // Idempotent by contributorId: a repeat submission from the same contributor must not append a
  // duplicate (the ledger's addContributor only appends), which would corrupt the credit count.
  if (!led.contributors().some((c) => c.contributorId === contributorId)) {
    led.addContributor(createContributor({
      contributorId,
      displayName,
      contributorType: organizationName ? 'COMPANY' : 'PERSON',
      organizationName: organizationName || undefined,
    }));
  }
  res.json({ idea });
});

/**
 * GOVERNED lifecycle transition — ROOT operator only, durably recorded, so DRAWN/RELEASED are not inert.
 * The router is mounted with optionalAuthSessionMiddleware, which populates the request session when a valid
 * ROOT session (or sovereign-local owner) is present; a guest request has none and is refused here.
 */
hallOfFameRouter.post('/idea/:ideaId/:transition', (req, res) => {
  const session = getRequestAuthenticatedSession(req);
  if (!session) { res.status(401).json({ error: 'authentication required' }); return; }
  if (session.account.role !== 'ROOT') { res.status(403).json({ error: 'ROOT operator role required for lifecycle transitions' }); return; }

  const kind = req.params.transition;
  if (kind !== 'draw' && kind !== 'release' && kind !== 'kingmaker-draw') { res.status(400).json({ error: 'transition must be "draw", "kingmaker-draw", or "release"' }); return; }

  const led = od();
  const idea = overlaidIdeas(led).find((i) => i.ideaId === req.params.ideaId);
  if (!idea) { res.status(404).json({ error: 'idea not found' }); return; }

  // Kingmaker draw: the idea enters the governed lifecycle (risk class → Founder Table | scope brief | build
  // queue) and the DRAWN transition records the operational estimate (or "Founder Review Pending" for RED).
  // Its RELEASED transition is then written by the Vault release, not by hand.
  if (kind === 'kingmaker-draw') {
    if (idea.status !== 'SUBMITTED' && idea.status !== 'ELIGIBLE_FOR_DRAW') { res.status(409).json({ error: `cannot draw an idea in status ${idea.status}` }); return; }
    try {
      // The lifecycle is tenant-scoped, so the tenant comes from the SAME authenticated session that authorised
      // the draw — never from an x-tenant-id header, which any caller can set to plant an idea (and its later
      // build, Vault link and release) in another tenant's lifecycle.
      const drawn = drawIdeaIntoKingmakerLifecycle({
        tenantId: sessionTenantId(session),
        idea,
        drawnBy: String(session.account.username ?? session.account.email ?? session.account.id ?? 'root'),
      });
      res.json({ idea: drawn.idea, tenantId: drawn.entered.lifecycle.tenantId, lifecycle: drawn.entered.lifecycle, riskClass: drawn.entered.riskClass, estimate: drawn.entered.estimate, announcementPlain: drawn.announcementPlain });
    } catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : 'kingmaker draw failed' }); }
    return;
  }

  const now = new Date().toISOString();
  let next: Idea;
  if (kind === 'draw') {
    if (idea.status !== 'SUBMITTED' && idea.status !== 'ELIGIBLE_FOR_DRAW') { res.status(409).json({ error: `cannot draw an idea in status ${idea.status}` }); return; }
    next = markIdeaDrawn(idea, now);
  } else {
    if (idea.status !== 'DRAWN') { res.status(409).json({ error: `cannot release an idea in status ${idea.status}` }); return; }
    next = markIdeaReleased(idea, now);
  }
  recordIdeaTransition(next);
  res.json({ idea: next });
});
