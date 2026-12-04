// LIVE ROUTE for the governed capability-acquisition loop. Mounted ROOT-gated (see index.ts): only the
// owner/an authorized agent triggers an acquisition. An agent that ran an extraction (following the
// native-capability-extraction skill) POSTs its MEASURED outcome here; the governed loop screens, scores,
// records, graduates, promotes to core, and queues a sanitized Kingmaker report. The loop never runs
// arbitrary code — this route accepts DATA (a measured ExtractionRun), not a function.
//
// F1: the sanitized outbox now has a PRODUCTION transport (governed-ks-channel.ts) instead of only
// accumulating forever. It stays OPT-IN (SOLOMON_KS_CHANNEL_ENABLED=1 + a join token + a peer URL) because
// most installations do not yet run a separate Kingmaker device — with nothing configured this route
// behaves exactly as before (reports queue, /flush honestly reports nothing was delivered).
import { Router, type Request, type Response } from 'express';
import { requireSessionBoundTenant, resolveApprovalIdentity, resolveApprovalTenant } from '../runtime/approval-identity.js';
import { sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { runAcquisition, flushOutbox, createFileLedger, createFileOutbox, type AcquisitionLedger, type KingmakerOutbox, type KingmakerTransport } from '../runtime/capability-acquisition-loop.js';
import { getSharedVault, type VaultStore } from '../runtime/capability-vault.js';
import { startKSLanNode, evaluateControlMessage, type KSLanNode } from '../runtime/governed-ks-channel.js';
import { createFilePeerPinStore } from '../runtime/mesh-lan-transport.js';
import { detectCapabilityGaps, recordUnsatisfiedCapabilityRequest, runCapabilityGapTrigger } from '../runtime/capability-gap-trigger.js';
import { listCapabilityGaps, resolveGapResources, type GapResolution } from '../runtime/capability-gap-specs.js';
import {
  STANDING_PERMISSION_STEPS,
  StandingPermissionError,
  getStandingCapabilitySearchPermission,
  grantStandingCapabilitySearchPermission,
  revokeStandingCapabilitySearchPermission,
} from '../runtime/capability-search-permission.js';

let _ledger: AcquisitionLedger | null = null;
let _outbox: KingmakerOutbox | null = null;
function store(): { ledger: AcquisitionLedger; outbox: KingmakerOutbox; vault: VaultStore } {
  if (!_ledger || !_outbox) { _ledger = createFileLedger(); _outbox = createFileOutbox(); }
  // The Vault is the ONE process-wide handle shared with /api/vault and the build worker — never a private copy.
  return { ledger: _ledger, outbox: _outbox, vault: getSharedVault() };
}
const installationId = (): string => process.env.SOLOMON_INSTALLATION_ID || 'local';

// ── F1: the live K↔S channel — a Solomon-side LAN node that pairs with a configured Kingmaker peer.
// Lazily started (never dials out unless a flush is actually requested) and started at most once; a
// failed pair attempt is remembered so every request does not retry a dead/misconfigured peer.
let _ksNode: KSLanNode | null = null;
let _ksNodeError: string | null = null;
async function ksNode(): Promise<KSLanNode | null> {
  if (_ksNode || _ksNodeError) return _ksNode;
  if (process.env.SOLOMON_KS_CHANNEL_ENABLED !== '1') return null;
  const joinToken = process.env.SOLOMON_KS_JOIN_TOKEN || '';
  const kingmakerUrl = process.env.SOLOMON_KS_KINGMAKER_URL || '';
  if (!joinToken || !kingmakerUrl) {
    _ksNodeError = 'SOLOMON_KS_CHANNEL_ENABLED=1 requires SOLOMON_KS_JOIN_TOKEN and SOLOMON_KS_KINGMAKER_URL';
    return null;
  }
  try {
    const node = await startKSLanNode({
      role: 'SOLOMON',
      port: process.env.SOLOMON_KS_PORT ? Number(process.env.SOLOMON_KS_PORT) : 0,
      joinToken,
      pinStore: process.env.SOLOMON_KS_PIN_PATH ? createFilePeerPinStore(process.env.SOLOMON_KS_PIN_PATH) : undefined,
      onLog: (m) => console.log(`[ks-channel] ${m}`),
    });
    // K→S control: governed by the SAME one-veto doctrine as everywhere else in Solomon (F1).
    node.onControl((msg) => evaluateControlMessage(msg));
    await node.pairWith(kingmakerUrl);
    _ksNode = node;
  } catch (error) {
    _ksNodeError = error instanceof Error ? error.message : 'K↔S channel pairing failed';
  }
  return _ksNode;
}

export const capabilityAcquisitionRouter = Router();

/** Status — which capabilities have graduated to core, how many sanitized reports await Kingmaker, and
 *  whether a live K↔S channel is paired. */
capabilityAcquisitionRouter.get('/', async (_req, res) => {
  const { ledger, outbox } = store();
  const core = ledger.coreCapabilities();
  const node = await ksNode();
  res.json({
    installationId: installationId(), coreCapabilities: core, coreCount: core.length, kingmakerOutboxDepth: outbox.depth(),
    ksChannel: node ? { paired: true, role: node.role } : { paired: false, note: _ksNodeError ?? 'not configured (SOLOMON_KS_CHANNEL_ENABLED unset)' },
  });
});

/** Record a measured acquisition run and drive it through the governed lifecycle. */
capabilityAcquisitionRouter.post('/record', async (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const capabilityId = typeof b.capabilityId === 'string' ? b.capabilityId.trim() : '';
  // Idempotency key for THIS measured run: a retry after a lost response MUST reuse it, so one real run is
  // recorded once (Codex 3827111206) — five re-deliveries no longer satisfy the five-run clean streak.
  const measurementId = typeof b.measurementId === 'string' ? b.measurementId.trim() : '';
  const sourceText = typeof b.sourceText === 'string' ? b.sourceText : '';
  const run = b.run;
  if (!capabilityId || !measurementId || !sourceText || typeof run !== 'object' || run === null) { res.status(400).json({ error: 'capabilityId, measurementId, sourceText, and a measured run object are required' }); return; }
  // The measured run's OWN capabilityId must match the outer one — a run measured for a DIFFERENT capability
  // must never be scored/graduated/federated under this one (Codex 3827111209).
  const runCapabilityId = typeof (run as { capabilityId?: unknown }).capabilityId === 'string' ? String((run as { capabilityId: string }).capabilityId).trim() : '';
  if (runCapabilityId !== capabilityId) { res.status(400).json({ error: `run.capabilityId "${runCapabilityId || '(missing)'}" must match capabilityId "${capabilityId}"` }); return; }
  try {
    const { ledger, outbox, vault } = store();
    const result = await runAcquisition({
      capabilityId,
      measurementId,
      name: typeof b.name === 'string' ? b.name : capabilityId,
      category: typeof b.category === 'string' ? b.category : 'general',
      sourceText,
      requestedRecursiveImprovement: Boolean(b.requestedRecursiveImprovement),
      requestedSourceMutation: Boolean(b.requestedSourceMutation),
      contributorWatermark: typeof b.contributorWatermark === 'string' ? b.contributorWatermark : undefined,
      acquire: async () => run as any,
    }, { ledger, outbox, installationId: installationId(), vault });
    res.json(result);
  } catch (error) { res.status(500).json({ error: error instanceof Error ? error.message : 'acquisition failed' }); }
});

/** The sanitized S→K queue awaiting a Kingmaker consumer. A production transport now exists
 *  (governed-ks-channel.ts, F1) — see POST /flush; until a peer is configured/paired, reports accumulate
 *  here exactly as before. */
capabilityAcquisitionRouter.get('/outbox', (_req, res) => {
  const { outbox } = store();
  res.json({ pending: outbox.pending(), depth: outbox.depth(), note: 'Sanitized abilities/blocks only — no payloads. POST /flush delivers them once a Kingmaker peer is configured (SOLOMON_KS_CHANNEL_ENABLED=1).' });
});

/** F1: ship the queued sanitized reports over the live K↔S channel. With no peer configured/paired this
 *  is a safe no-op (nothing delivered, nothing lost — the outbox still holds everything). */
capabilityAcquisitionRouter.post('/flush', async (_req, res) => {
  const { outbox } = store();
  const node = await ksNode();
  if (!node) {
    res.json({ delivered: 0, pending: outbox.depth(), channel: 'NOT_CONFIGURED', note: _ksNodeError ?? 'set SOLOMON_KS_CHANNEL_ENABLED=1 (+ SOLOMON_KS_JOIN_TOKEN, SOLOMON_KS_KINGMAKER_URL) to wire a live Kingmaker peer' });
    return;
  }
  const transport: KingmakerTransport = (items) => node.sendSanitizedAlerts(items);
  try {
    const result = await flushOutbox(outbox, transport);
    res.json({ ...result, channel: 'LAN', peer: process.env.SOLOMON_KS_KINGMAKER_URL });
  } catch (error) { res.status(502).json({ error: error instanceof Error ? error.message : 'flush failed', channel: 'LAN' }); }
});

// ── Capability GAP TRIGGER (capability-gap-trigger.ts) ─────────────────────────
// The deterministic front door of acquisition: repeated unsatisfied capability requests → a governed build
// proposal → a Kingmaker lifecycle item routed by risk class. It never runs acquisition itself (RED parks at
// Founder Review Pending; GREEN enqueues a build program; YELLOW waits for a distinct approver).
// The tenant is the ROOT session's OWN tenant (requireSessionBoundTenant — the same session the ROOT gate admitted),
// never an x-tenant-id header or body/query tenantId: naming another tenant is refused 403 TENANT_ACCESS_DENIED, so a
// ROOT homed in one tenant cannot read, signal or scan another tenant's gaps (a scan enters lifecycle items there).
function gapTenant(req: Request): string {
  return requireSessionBoundTenant(req, { includeBody: true, includeQuery: true });
}

function sendGapError(res: Response, error: unknown, fallback: string): void {
  if (sendTenantAccessDenied(res, error)) return;
  res.status(400).json({ error: error instanceof Error ? error.message : fallback });
}

/** Record one unsatisfied capability request (the neutral capability label only — never request text). */
capabilityAcquisitionRouter.post('/gaps/signal', (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const capability = typeof b.capability === 'string' ? b.capability : '';
  if (!capability.trim()) { res.status(400).json({ error: 'capability is required' }); return; }
  try {
    res.json(recordUnsatisfiedCapabilityRequest({ tenantId: gapTenant(req), capability, userId: resolveApprovalIdentity(req)?.approverId ?? 'root-operator', surface: typeof b.surface === 'string' ? b.surface : undefined }));
  } catch (error) { sendGapError(res, error, 'gap signal failed'); }
});

/** Current gaps over threshold (read-only). */
capabilityAcquisitionRouter.get('/gaps', (req, res) => {
  const threshold = Number(req.query.threshold);
  try { res.json({ gaps: detectCapabilityGaps({ tenantId: gapTenant(req), threshold: Number.isFinite(threshold) ? threshold : undefined }) }); }
  catch (error) { sendGapError(res, error, 'gap detection failed'); }
});

/** What the scan response says about how a gap was (or was not) resolved to a GitHub candidate. */
function resolutionView(resolution: GapResolution | undefined): Record<string, unknown> | null {
  if (!resolution) return null;
  const c = resolution.candidate;
  return {
    specKey: resolution.specKey,
    status: resolution.status,
    why: resolution.why,
    searchSource: resolution.searchSource,
    candidate: c ? {
      fullName: c.fullName,
      url: c.url,
      pinnedSha: c.pinnedSha,
      spdx: c.spdx,
      licenceClass: c.licenceClass,
      score: c.score,
      stars: c.stars,
      pushedAt: c.pushedAt,
      archived: c.archived,
      inactive: c.inactive,
      openAdvisories: c.openAdvisories.map((a) => ({ id: a.id, severity: a.severity, source: a.source, url: a.url })),
      snapshotSha256: c.snapshotSha256,
    } : null,
  };
}

/**
 * Run the trigger: each new gap becomes a proposal and a risk-classed Kingmaker lifecycle item.
 * First an async pre-phase resolves each gap that has a searchable GapSpec to a pinned GitHub candidate (a fresh
 * saved search run, or a new search only when the github-capability-search channel is approved AND either the
 * body says search: true — the operator's explicit request — or the owner's standing permission covers it).
 * Gaps it cannot resolve keep the native clean-room default, and each outcome says why.
 */
capabilityAcquisitionRouter.post('/gaps/scan', async (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  try {
    const tenantId = gapTenant(req);
    const threshold = typeof b.threshold === 'number' ? b.threshold : undefined;
    const registeredSkillIds = store().ledger.coreCapabilities().map((c) => c.id);
    const actorId = resolveApprovalIdentity(req)?.approverId;
    const resolved = await resolveGapResources({ tenantId, threshold, operatorRequested: b.search === true && Boolean(actorId), actorId });
    const byKey = new Map(resolved.resolutions.map((r) => [r.capabilityKey, r]));
    const outcomes = runCapabilityGapTrigger({ tenantId, threshold, registeredSkillIds, resourceFor: resolved.resourceFor, provenanceFor: resolved.provenanceFor });
    res.json({
      search: { authority: resolved.authority, why: resolved.networkWhy },
      outcomes: outcomes.map((o) => {
        const resolution = byKey.get(o.gap.capabilityKey);
        return {
          gap: o.gap, proposal: o.proposal, riskClass: o.lifecycle?.riskClass ?? null, lifecycle: o.lifecycle?.lifecycle ?? null, skippedReason: o.skippedReason ?? null, acquisitionStarted: o.acquisitionStarted,
          resourceSource: resolution?.resource ? 'github' : 'native',
          resolution: resolutionView(resolution) ?? { status: 'NOT_RESOLVED', why: 'This gap appeared after the scan began; it keeps the native clean-room default.' },
        };
      }),
    });
  } catch (error) { sendGapError(res, error, 'gap scan failed'); }
});

// ── Capability search: gap specs + the owner's standing permission ─────────────
// GET /gaps/specs lists Solomon's known gaps: searchable GapSpecs, and the gaps that need a test from the owner
// (never searched). The standing permission lets steps 1–5 (gaps, search, research, trial, build) run without a
// per-run request; it is OFF until the owner gives it and NEVER covers activation, which stays a per-capability
// tap. Granting or revoking is the owner's act: the session's own identity with role ROOT or OWNER is recorded,
// never a name from the body.

const OWNER_ROLES = new Set(['ROOT', 'OWNER']);

class OwnerRequiredError extends Error {}

function ownerActor(req: Request): { tenantId: string; ownerId: string } {
  const tenantId = gapTenant(req);
  const binding = resolveApprovalTenant(req);
  if (!binding || !OWNER_ROLES.has(binding.role.toUpperCase())) {
    throw new OwnerRequiredError('FAIL_CLOSED: only the owner (an authenticated ROOT or OWNER session) may change the standing capability search permission.');
  }
  return { tenantId, ownerId: binding.identity.approverId };
}

function sendPermissionError(res: Response, error: unknown, fallback: string): void {
  if (error instanceof OwnerRequiredError) { res.status(403).json({ error: error.message }); return; }
  if (error instanceof StandingPermissionError) { res.status(400).json({ error: error.message }); return; }
  sendGapError(res, error, fallback);
}

capabilityAcquisitionRouter.get('/gaps/specs', (req, res) => {
  const threshold = Number(req.query.threshold);
  try { res.json(listCapabilityGaps({ tenantId: gapTenant(req), threshold: Number.isFinite(threshold) ? threshold : undefined })); }
  catch (error) { sendGapError(res, error, 'gap spec listing failed'); }
});

capabilityAcquisitionRouter.get('/search/permission', (req, res) => {
  try { res.json(getStandingCapabilitySearchPermission(gapTenant(req))); }
  catch (error) { sendPermissionError(res, error, 'permission read failed'); }
});

/** Grant (or replace) the standing permission. Body scope: any of gaps, search, research, trial, build (default: all five). */
capabilityAcquisitionRouter.post('/search/permission', (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  try {
    const { tenantId, ownerId } = ownerActor(req);
    const scope = b.scope === undefined ? [...STANDING_PERMISSION_STEPS] : b.scope;
    if (!Array.isArray(scope)) throw new StandingPermissionError('scope must be a list of capability search steps.');
    res.json(grantStandingCapabilitySearchPermission({ tenantId, grantedBy: ownerId, scope: scope as string[] }));
  } catch (error) { sendPermissionError(res, error, 'permission grant failed'); }
});

capabilityAcquisitionRouter.delete('/search/permission', (req, res) => {
  try {
    const { tenantId, ownerId } = ownerActor(req);
    res.json(revokeStandingCapabilitySearchPermission({ tenantId, revokedBy: ownerId }));
  } catch (error) { sendPermissionError(res, error, 'permission revoke failed'); }
});
