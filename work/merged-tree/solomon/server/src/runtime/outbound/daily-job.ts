// DAILY OUTBOUND JOB — find → screen → draft → plan → freeze → stage, then STOP and wait for the owner.
//
// Order (architecture §5.7): evaluate the trailing stop first; do nothing unless the owner has ARMED
// outbound; one batch per day (ALREADY_STAGED). Each of at most two segments needs an ACTIVE pre-declared
// test, a kill verdict that is not KILL, and test volume left. Then the Lead Engine finds leads (in-process
// through the FindLeads seam, never the paid HTTP route), every lead is screened (cheap rules first, the
// verifier only for what survives them), composed with a no-model template, capped by the remaining test
// volume, and pending reply drafts go first. The planner gives each item a mailbox and a slot; whatever
// does not fit today is held out with its reason. Nothing is transmitted and nothing is approved here.
//
// Where this is stricter than the architecture text:
//   • the remaining-volume cap is applied BEFORE the verifier call, so a lead beyond the cap is reported
//     TEST_VOLUME_EXHAUSTED without paying to verify it ("never paid for an address a cheaper rule excludes");
//   • the FCRA intended-use screen runs before findLeads, so an injected finder cannot skip it;
//   • a preparedFor whose local day has already ended is refused (PREPARED_FOR_IN_THE_PAST) before any
//     Lead Engine run or verifier spend: its batch could only ever expire;
//   • a (segment, campaign) listed twice runs once (DUPLICATE_SEGMENT), so it cannot double its volume cap;
//   • reply drafts are claimed first: a draft already carried by a live batch is skipped, and its address is
//     queued before any cold lead is screened, so one address never appears twice in a batch;
//   • an item id hashes the address too, so two inboxes under one contact key (two locations, one domain)
//     are two touches, never one id twice.
//
// Slice 3: every staged item carries fromAddress (the address of the mailbox the planner gave it) and a fresh
// unsubscribeToken (24 random bytes, hex), and the freeze builds the footer link from the configured
// unsubscribeBaseUrl. A paid verifier is capped per run (verifierCap, the owner's verifier.maxChecksPerRun): once the
// cap is spent, a candidate the free rules let through is held out VERIFIER_CAP_REACHED without a call.
//
// Scheduled path (registerOutboundJobs): the CRM deliverability readout is fetched on every run through a
// getter; no getter, an undefined readout or a failing read all mean null ("cannot see deliverability"),
// which trips the stop. preparedFor is today's date in the tenant's business zone, from the clock, and the
// next run is the next 05:45 local in that zone strictly after now (DST-correct; slice 2 replaced the fixed
// −07:00 day with the tenant's IANA zone, local-time.ts). Slice 2: the handler checks ARMED first, so a
// STOPPED or TRIPPED tenant is never read from the CRM and never tripped (it is checked again after the CRM
// read, so a stop during the read is not turned into a trip); the per-tenant config comes from loadRunConfig
// when one is registered (the production tick), and a tenant without one fails with OUTBOUND_NOT_CONFIGURED.
//
// 8 GB host: segments run one after another, the Lead Engine enriches at most 30 and keeps 20.
import { randomBytes } from 'node:crypto';
import type { ScheduledJobRecord } from '../../../../contracts/types.js';
import { screenIntendedUse } from '../../apps/leadengine/compliance.js';
import type { LeadRecord } from '../../apps/leadengine/lead-record.js';
import type { RunResult } from '../../apps/leadengine/pipeline.js';
import { getDb } from '../../storage/db.js';
import { sha256 } from '../../utils/hashing.js';
import { registerScheduledJobHandler } from '../control-plane/scheduled-job-handlers.js';
import type { RevenueReadiness } from '../revenue-operator.js';
import { emptyFunnel, funnelBySegment } from './attribution-ledger.js';
import { getOutboundControl } from './control.js';
import { checkAndTripOutbound, closeSegmentTest, evaluateKillRules, getSegmentTest } from './kill-rules.js';
import { planSendSchedule, type MailboxConfig } from './mailbox-planner.js';
import { freezeOutreachBatch, getLiveBatch, headerSafe, liveBatchItemIds, stageOutreachBatch, type ActionReceipt, type OutreachBatch, type OutreachItem, type SenderIdentity } from './outreach-batch.js';
import { listPendingReplyDrafts } from './reply-router.js';
import { addDays, endOfLocalDay, isValidTimeZone, localDateOf, localWallTimeMs, requireTimeZone, startOfLocalDay } from './local-time.js';
import { outboundLedger, outboundNow, outboundTransaction, requireTenant, type Row } from './store.js';
import { crmReplyIngested, outboundDispatchRunning } from './dispatch-store.js';
import { addressDomain, loadEligibilityContext, needsVerification, normalizeAddress, screenSendEligibility, type Candidate, type EligibilityContext } from './suppression.js';

export const OUTBOUND_DAILY_JOB_TYPE = 'outbound.daily-stage';
export const DAILY_JOB_LIMITS = { maxSegmentsPerRun: 2, enrichTopN: 30, finalLeadCount: 20 } as const;
/** The daily run: 05:45 local time in the tenant's business zone. */
export const OUTBOUND_DAILY_RUN_MINUTE = 5 * 60 + 45;

export interface SegmentPlan { segmentId: string; campaignId: string; target: string; area: string; industryOverride?: string }

export type FindLeads = (r: { runId: string; yourBusiness: string; target: string; area: string; industryOverride?: string; enrichTopN: number; finalLeadCount: number })
  => Promise<Pick<RunResult, 'leads' | 'blocked' | 'blockReason' | 'acquisitionFailed' | 'acquisitionFailureReason' | 'coverageNotes'>>;
export type VerifyEmail = (address: string) => Promise<{ verdict: Candidate['verifier']; costMicros: number; source: string }>;
export type ComposeDraft = (lead: LeadRecord, seg: SegmentPlan) => { subject: string; body: string; evidence: string[] } | null;

export interface DailyJobDeps {
  findLeads?: FindLeads;
  verifyEmail?: VerifyEmail;
  composeDraft?: ComposeDraft;
  mailboxes: MailboxConfig[];
  senderIdentity: SenderIdentity;
  /** The CRM's deliverability readout, when the caller has one. null = asked, nothing reported (trips). */
  crmDeliverability?: RevenueReadiness['deliverability'];
  /** Slice 3: the https base the footer's unsubscribe link is built on (config unsubscribeBaseUrl). */
  unsubscribeBaseUrl?: string | null;
  /** Slice 3: at most this many verifier calls in one run; the rest are held VERIFIER_CAP_REACHED. Absent = no cap. */
  verifierCap?: number;
  /**
   * Slice 3: a BOOKING_REPLY is staged only when the reply it answers came through the CRM (its CRM reply event was
   * ingested); any other is held out THREAD_NOT_FROM_CRM and its draft discarded (the CRM can send an answer only
   * under its own reply, and refuses the WHOLE batch for one that is not). Absent = on whenever the CRM dispatch lane
   * is (SOLOMON_OUTBOUND_DISPATCH=1, or the lane running); off, slice 2's staging is unchanged.
   */
  requireCrmThread?: boolean;
}

export interface DailyJobResult {
  ran: boolean;
  reason: 'OK' | 'OUTBOUND_STOPPED' | 'STOP_CONDITION_TRIPPED' | 'ALREADY_STAGED' | 'NOTHING_ELIGIBLE' | 'PREPARED_FOR_IN_THE_PAST';
  batch: OutreachBatch | null;
  perSegment: Array<{ segmentId: string; found: number; eligible: number; staged: number; excluded: Record<string, number> }>;
}

/** One tenant's run settings, read per run (slice 2: from the owner's outbound config). `timezone` is the IANA zone of the business day. */
export interface OutboundRunConfig { yourBusiness: string; segments: SegmentPlan[]; mailboxes: MailboxConfig[]; senderIdentity: SenderIdentity; timezone: string; unsubscribeBaseUrl?: string | null }

/** What the scheduled path needs: the job deps, with the CRM readout fetched fresh on every run. */
export interface OutboundJobRegistration extends Omit<DailyJobDeps, 'crmDeliverability' | 'mailboxes' | 'senderIdentity'> {
  /** Static settings for the payload path (yourBusiness and segments in the job payload). Unused with loadRunConfig. */
  mailboxes?: MailboxConfig[];
  senderIdentity?: SenderIdentity;
  /** The tenant's own settings, read per run. null → the job fails with OUTBOUND_NOT_CONFIGURED. */
  loadRunConfig?: (tenantId: string) => OutboundRunConfig | null;
  /** Called per run with the job's tenant. Absent, undefined or throwing → null: the CRM cannot be seen, so the stop trips. */
  readCrmDeliverability?: (tenantId: string) => RevenueReadiness['deliverability'] | undefined | Promise<RevenueReadiness['deliverability'] | undefined>;
  /**
   * Slice 3: a fresh verifier for one run (its own per-run counter) and its cap, or null (no verifier: every verdict
   * is unknown). Called per run; it wins over a static verifyEmail. Throwing reads as null.
   */
  verifierFor?: (tenantId: string) => { verifyEmail: VerifyEmail; cap: number } | null;
}

/** The next 05:45 local in `timeZone` strictly after `now` (DST-correct: 05:45 on the clock, both sides of a change). */
export function nextOutboundDailyRunAt(now: string, timeZone: string): string {
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error('INVALID_NOW');
  const zone = requireTimeZone(timeZone);
  const today = localDateOf(new Date(nowMs).toISOString(), zone);
  let candidate = localWallTimeMs(today, OUTBOUND_DAILY_RUN_MINUTE, zone);
  if (candidate <= nowMs) candidate = localWallTimeMs(addDays(today, 1), OUTBOUND_DAILY_RUN_MINUTE, zone);
  return new Date(candidate).toISOString();
}

// ── default seams ────────────────────────────────────────────────────────────────────────────────
/** In-process Lead Engine. Loaded lazily so this module opens no network path until a run asks for one. */
export const defaultFindLeads: FindLeads = async (r) => {
  const { runPipeline } = await import('../../apps/leadengine/pipeline.js');
  const res = await runPipeline({ runId: r.runId, yourBusiness: r.yourBusiness, target: r.target, area: r.area, industryOverride: r.industryOverride, enrichTopN: r.enrichTopN, finalLeadCount: r.finalLeadCount });
  return { leads: res.leads, blocked: res.blocked, blockReason: res.blockReason, acquisitionFailed: res.acquisitionFailed, acquisitionFailureReason: res.acquisitionFailureReason, coverageNotes: res.coverageNotes };
};

/**
 * No-model first touch. It states only what a provenance stamp backs (the business name, and its website
 * when stamped) plus our own segment plan. No stamp on the name → no draft.
 */
export const defaultComposeDraft: ComposeDraft = (lead, seg) => {
  const stampOf = (field: string) => (lead.provenance ?? []).find((p) => p.field === field) ?? null;
  const nameStamp = stampOf('businessName');
  // Lead data is untrusted: a name like "Evil Co\r\nBcc: …" must never carry a line break into a subject.
  const name = headerSafe(lead.businessName);
  const target = headerSafe(seg.target);
  const area = headerSafe(seg.area);
  if (!nameStamp || !name || name === 'Unknown' || !target || !area) return null;
  const siteStamp = stampOf('website');
  const site = siteStamp && headerSafe(lead.website) ? headerSafe(lead.website) : null;
  const evidence = [`businessName from ${nameStamp.source}${nameStamp.url ? ` ${nameStamp.url}` : ''}`];
  if (site && siteStamp) evidence.push(`website from ${siteStamp.source}${siteStamp.url ? ` ${siteStamp.url}` : ''}`);
  return {
    subject: `A question for ${name}`,
    body: [
      `Hi ${name} team,`,
      '',
      `I came across ${name}${site ? ` (${site})` : ''} while looking at ${target} in ${area}.`,
      '',
      'Would a short call next week be useful to see whether we can help? If not, no reply is needed.',
    ].join('\n'),
    evidence,
  };
};

// ── helpers ──────────────────────────────────────────────────────────────────────────────────────
const VERDICTS: readonly Candidate['verifier'][] = ['deliverable', 'risky', 'undeliverable', 'unknown'];

function candidateFrom(lead: LeadRecord): Candidate {
  const emails = (Array.isArray(lead.emails) ? lead.emails : []).map((e) => String(e).trim().toLowerCase()).filter(Boolean);
  const pattern = new Set((Array.isArray(lead.patternEmails) ? lead.patternEmails : []).map((e) => String(e).trim().toLowerCase()));
  const verified = new Set((Array.isArray(lead.verifiedEmails) ? lead.verifiedEmails : []).map((e) => String(e).trim().toLowerCase()));
  const observed = emails.filter((e) => !pattern.has(e));
  // One address per lead: never fall through to a second inbox at a business that refused the first.
  const pick = observed.find((e) => verified.has(e)) ?? observed[0] ?? emails.find((e) => pattern.has(e)) ?? [...pattern][0] ?? null;
  const contactKey = lead.osmId ? `osm:${lead.osmId}` : lead.domain ? `domain:${String(lead.domain).toLowerCase()}` : `name:${String(lead.businessName ?? 'unknown').trim().toLowerCase()}`;
  return { contactKey, address: pick, observed: pick !== null && observed.includes(pick), verifier: 'unknown' };
}

function suppressionReason(address: string | null, ctx: EligibilityContext): string | null {
  if (!address) return 'INVALID_SYNTAX';
  const s = ctx.suppressed.get(address);
  if (s) return `SUPPRESSED_${s}`;
  if (ctx.suppressedDomains.has(addressDomain(address))) return 'SUPPRESSED_DOMAIN';
  return null;
}

function laterIso(a: string, b: string): string { return Date.parse(a) >= Date.parse(b) ? a : b; }

function decision(tenantId: string, status: string, detail: Record<string, unknown>): void {
  outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.daily-stage', detail, status });
}

// ── the job ──────────────────────────────────────────────────────────────────────────────────────
/** `timezone` is the tenant's business zone: preparedFor is a day in it, and the batch expires at that day's end. */
export async function runDailyOutboundJob(i: { tenantId: string; preparedFor: string; timezone: string; yourBusiness: string; segments: SegmentPlan[] }, deps: DailyJobDeps): Promise<DailyJobResult> {
  requireTenant(i.tenantId);
  const zone = requireTimeZone(i.timezone);
  const dayEnds = endOfLocalDay(i.preparedFor, zone); // validates the date
  const tenantId = i.tenantId;
  const now = outboundNow();
  if (Date.parse(dayEnds) < Date.parse(now)) {
    decision(tenantId, 'PREPARED_FOR_IN_THE_PAST', { preparedFor: i.preparedFor, dayEnded: dayEnds, now });
    return { ran: false, reason: 'PREPARED_FOR_IN_THE_PAST', batch: null, perSegment: [] };
  }

  checkAndTripOutbound(tenantId, deps.crmDeliverability);
  const control = getOutboundControl(tenantId);
  if (control.state !== 'ARMED') {
    const reason = control.state === 'TRIPPED' ? 'STOP_CONDITION_TRIPPED' : 'OUTBOUND_STOPPED';
    decision(tenantId, reason, { preparedFor: i.preparedFor, control: control.state, controlReason: control.reason });
    return { ran: false, reason, batch: null, perSegment: [] };
  }
  const live = getLiveBatch(tenantId, i.preparedFor);
  if (live) return { ran: false, reason: 'ALREADY_STAGED', batch: live, perSegment: [] };

  const ctx = loadEligibilityContext(tenantId, now);
  const queued = new Set(ctx.queued);
  const screenCtx: EligibilityContext = { ...ctx, queued };
  const declined = ctx.declined ?? new Set<string>();
  const findLeads = deps.findLeads ?? defaultFindLeads;
  const compose = deps.composeDraft ?? defaultComposeDraft;

  const totals: ActionReceipt & { leadEngineRuns: number } = { leadEngineRunId: null, verifierChecks: 0, verifierCostMicros: 0, modelCalls: 0, expected: null, leadEngineRuns: 0 };
  const runIds: string[] = [];
  const perSegment: DailyJobResult['perSegment'] = [];
  const segKey = (segmentId: string, campaignId: string): string => `${segmentId}\u0000${campaignId}`;
  const entryBySegment = new Map<string, DailyJobResult['perSegment'][number]>();
  const screenedOut: OutreachBatch['screenedOut'] = [];
  const firstTouches: OutreachItem[] = [];

  // Warm replies go first and claim their addresses before any cold lead is screened. They skip the
  // verifier (the person wrote to us) but never suppression or a later "not interested" / "not now".
  const replyItems: OutreachItem[] = [];
  const spokenFor = liveBatchItemIds(tenantId, now);
  const requireCrmThread = deps.requireCrmThread ?? (outboundDispatchRunning() || process.env.SOLOMON_OUTBOUND_DISPATCH === '1');
  for (const draft of listPendingReplyDrafts(tenantId)) {
    const address = normalizeAddress(draft.to);
    if (spokenFor.has(draft.itemId)) {
      // Another live batch already carries this draft; it stays pending in case that batch expires.
      screenedOut.push({ contactKey: draft.contactKey, address: draft.to, reason: 'ALREADY_QUEUED' });
      continue;
    }
    // Only an answer under a reply the CRM reported can go through the CRM lane; one that cannot never enters the
    // batch, so it can never make the CRM refuse the rest.
    const blocked = (requireCrmThread && draft.kind === 'BOOKING_REPLY' && !crmReplyIngested(tenantId, draft.threadRef) ? 'THREAD_NOT_FROM_CRM' : null)
      ?? suppressionReason(address, ctx) ?? (declined.has(address!) ? 'RECENTLY_CONTACTED' : null);
    if (blocked) {
      screenedOut.push({ contactKey: draft.contactKey, address: draft.to, reason: blocked });
      outboundTransaction('outbound.draft.discard', () => {
        const changes = Number(getDb().prepare("UPDATE ob_drafts SET status = 'DISCARDED' WHERE tenant_id = ? AND draft_id = ? AND status = 'PENDING'").run(tenantId, draft.itemId).changes ?? 0);
        if (changes === 1) outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.draft.discarded', detail: { draftId: draft.itemId, reason: blocked } });
      });
      continue;
    }
    if (queued.has(address!)) {
      screenedOut.push({ contactKey: draft.contactKey, address: draft.to, reason: 'ALREADY_QUEUED' });
      continue;
    }
    queued.add(address!);
    replyItems.push({ ...draft, to: address!, mailboxId: null, plannedAt: null });
  }

  const verify = async (address: string): Promise<{ verdict: Candidate['verifier']; costMicros: number; source: string }> => {
    if (!deps.verifyEmail) return { verdict: 'unknown', costMicros: 0, source: 'no verifier configured' };
    totals.verifierChecks += 1;
    try {
      const v = await deps.verifyEmail(address);
      const verdict = VERDICTS.includes(v?.verdict) ? v.verdict : 'unknown';
      const costMicros = Number.isFinite(v?.costMicros) && v.costMicros > 0 ? Math.round(v.costMicros) : 0;
      totals.verifierCostMicros += costMicros;
      return { verdict, costMicros, source: String(v?.source ?? 'verifier') };
    } catch {
      return { verdict: 'unknown', costMicros: 0, source: 'verifier failed' };
    }
  };

  let unique = 0;
  for (const seg of i.segments ?? []) {
    const entry = { segmentId: String(seg.segmentId), found: 0, eligible: 0, staged: 0, excluded: {} as Record<string, number> };
    perSegment.push(entry);
    const bump = (reason: string): void => { entry.excluded[reason] = (entry.excluded[reason] ?? 0) + 1; };
    const key = segKey(String(seg.segmentId), String(seg.campaignId));
    // A (segment, campaign) listed twice runs once: a second pass would find more leads under the same cap.
    if (entryBySegment.has(key)) { bump('DUPLICATE_SEGMENT'); continue; }
    entryBySegment.set(key, entry);
    unique += 1;
    if (unique > DAILY_JOB_LIMITS.maxSegmentsPerRun) { bump('SEGMENT_LIMIT_REACHED'); continue; }

    const decl = getSegmentTest(tenantId, seg.segmentId, seg.campaignId);
    if (!decl) { bump('NO_DECLARED_TEST'); continue; }
    if (decl.status === 'KILLED') { bump('SEGMENT_KILLED'); continue; }
    if (decl.status === 'VOLUME_REACHED') { bump('TEST_VOLUME_EXHAUSTED'); continue; }
    const funnel = funnelBySegment(tenantId, { since: decl.declaredAt, campaignId: seg.campaignId }).get(seg.segmentId) ?? emptyFunnel();
    const verdict = evaluateKillRules(decl, funnel);
    if (verdict.verdict === 'KILL') {
      closeSegmentTest(tenantId, seg.segmentId, seg.campaignId, 'KILLED', { metric: verdict.rule.metric, op: verdict.rule.op, threshold: verdict.rule.threshold, numerator: verdict.observed.numerator, denominator: verdict.observed.denominator });
      bump('SEGMENT_KILLED');
      continue;
    }
    if (verdict.verdict === 'VOLUME_REACHED') {
      closeSegmentTest(tenantId, seg.segmentId, seg.campaignId, 'VOLUME_REACHED', { sent: funnel.sent, testVolume: decl.testVolume });
      bump('TEST_VOLUME_EXHAUSTED');
      continue;
    }
    const remaining = decl.testVolume - funnel.sent;

    if (screenIntendedUse(i.yourBusiness, seg.target).blocked) {
      bump('LEAD_ENGINE_BLOCKED');
      outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.find', detail: { segmentId: seg.segmentId, campaignId: seg.campaignId, refused: 'FCRA intended-use screen' }, status: 'BLOCKED' });
      continue;
    }

    const runId = `outbound-${i.preparedFor}-${seg.segmentId}`;
    let found: Awaited<ReturnType<FindLeads>>;
    try {
      found = await findLeads({ runId, yourBusiness: i.yourBusiness, target: seg.target, area: seg.area, industryOverride: seg.industryOverride, enrichTopN: DAILY_JOB_LIMITS.enrichTopN, finalLeadCount: DAILY_JOB_LIMITS.finalLeadCount });
    } catch (error) {
      bump('LEAD_ENGINE_ERROR');
      outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.find', detail: { segmentId: seg.segmentId, campaignId: seg.campaignId, runId, error: error instanceof Error ? error.message : String(error) }, status: 'ERROR' });
      continue;
    }
    totals.leadEngineRuns += 1;
    runIds.push(runId);
    const leads = Array.isArray(found?.leads) ? found.leads.slice(0, DAILY_JOB_LIMITS.finalLeadCount) : [];
    outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.find',
      detail: { segmentId: seg.segmentId, campaignId: seg.campaignId, runId, found: leads.length, blocked: Boolean(found?.blocked), acquisitionFailed: Boolean(found?.acquisitionFailed) } });
    if (found?.blocked) { bump('LEAD_ENGINE_BLOCKED'); continue; }
    if (found?.acquisitionFailed) { bump('LEAD_ENGINE_ACQUISITION_FAILED'); continue; }
    entry.found = leads.length;

    const expected = funnel.delivered > 0
      ? { basis: `${seg.segmentId}/${seg.campaignId} positive replies per delivered (ledger)`, numerator: funnel.positiveReplies, denominator: funnel.delivered }
      : null;
    let accepted = 0;
    for (const lead of leads) {
      const candidate = candidateFrom(lead);
      const hold = (reason: string): void => { bump(reason); screenedOut.push({ contactKey: candidate.contactKey, address: candidate.address, reason }); };
      if (!needsVerification(candidate, screenCtx)) {
        const cheap = screenSendEligibility(candidate, screenCtx);
        hold(cheap.eligible ? 'SCREEN_INCONSISTENT' : cheap.reason);
        continue;
      }
      if (accepted >= remaining) { hold('TEST_VOLUME_EXHAUSTED'); continue; }
      // The paid check is capped per run; a capped candidate is never guessed at, it is held out.
      if (deps.verifyEmail && deps.verifierCap !== undefined && totals.verifierChecks >= Math.max(0, Math.floor(Number(deps.verifierCap) || 0))) { hold('VERIFIER_CAP_REACHED'); continue; }
      const address = normalizeAddress(candidate.address)!;
      const checked = await verify(address);
      const screen = screenSendEligibility({ ...candidate, verifier: checked.verdict }, screenCtx);
      if (!screen.eligible) { hold(screen.reason); continue; }
      entry.eligible += 1;
      let draft: ReturnType<ComposeDraft> = null;
      try { draft = compose(lead, seg); } catch { draft = null; }
      if (!draft || !String(draft.subject ?? '').trim() || !String(draft.body ?? '').trim()) { hold('NO_DRAFT'); continue; }
      queued.add(screen.address);
      accepted += 1;
      firstTouches.push({
        // The address is part of the id: two inboxes under one contact key are two touches.
        itemId: `obt_${sha256({ tenantId, segmentId: seg.segmentId, campaignId: seg.campaignId, contactKey: candidate.contactKey, address: screen.address, kind: 'FIRST_TOUCH', preparedFor: i.preparedFor }).slice(0, 20)}`,
        kind: 'FIRST_TOUCH',
        segmentId: seg.segmentId,
        campaignId: seg.campaignId,
        contactKey: candidate.contactKey,
        to: screen.address,
        mailboxId: null,
        plannedAt: null,
        subject: String(draft.subject).trim(),
        body: String(draft.body),
        inReplyToTouchId: null,
        evidence: [...(Array.isArray(draft.evidence) ? draft.evidence.map(String) : []), `verifier (${checked.source}): deliverable`, `screen: not suppressed, not contacted in 90 days, not already queued`],
        receipt: { leadEngineRunId: runId, verifierChecks: 1, verifierCostMicros: checked.costMicros, modelCalls: 0, expected },
      });
    }
  }

  const candidates = [...replyItems, ...firstTouches];
  const nothing = (): DailyJobResult => {
    decision(tenantId, 'NOTHING_ELIGIBLE', { preparedFor: i.preparedFor, perSegment, screenedOut: screenedOut.length, totals });
    return { ran: true, reason: 'NOTHING_ELIGIBLE', batch: null, perSegment };
  };
  if (!candidates.length) return nothing();

  // Plan today's slots. Anything the caps or the window cannot fit is held out, not carried over.
  const planNow = laterIso(now, startOfLocalDay(i.preparedFor, zone));
  const historySince = new Date(Date.parse(planNow) - 2 * 86_400_000).toISOString();
  const sentHistory = (getDb().prepare("SELECT mailbox_id, occurred_at FROM ob_events WHERE tenant_id = ? AND kind = 'SENT' AND mailbox_id IS NOT NULL AND occurred_at >= ?")
    .all(tenantId, historySince) as Row[]).map((r) => ({ mailboxId: String(r.mailbox_id), sentAt: String(r.occurred_at) }));
  const plan = planSendSchedule({ items: candidates.map((c) => ({ itemId: c.itemId })), mailboxes: deps.mailboxes ?? [], sentHistory, now: planNow, timeZone: zone });
  const slotById = new Map(plan.slots.map((s) => [s.itemId, s]));
  const deferredById = new Map(plan.deferred.map((d) => [d.itemId, d.reason]));
  const items: OutreachItem[] = [];
  const addressOf = new Map((deps.mailboxes ?? []).map((m) => [String(m.mailboxId), normalizeAddress(m.address)]));
  for (const c of candidates) {
    const slot = slotById.get(c.itemId);
    const entry = c.kind === 'FIRST_TOUCH' ? entryBySegment.get(segKey(c.segmentId, c.campaignId)) : undefined;
    if (slot) {
      // Slice 3: who sends it and its own working opt-out are inside the hash the owner approves.
      items.push({ ...c, mailboxId: slot.mailboxId, plannedAt: slot.plannedAt, fromAddress: addressOf.get(slot.mailboxId) ?? null, unsubscribeToken: randomBytes(24).toString('hex') });
      if (entry) entry.staged += 1;
      continue;
    }
    const reason = deferredById.get(c.itemId) ?? 'NO_MAILBOX';
    screenedOut.push({ contactKey: c.contactKey, address: c.to, reason });
    if (entry) entry.excluded[reason] = (entry.excluded[reason] ?? 0) + 1;
  }
  if (!items.length) return nothing();

  totals.leadEngineRunId = runIds.length ? runIds.join(',') : null;
  const frozen = freezeOutreachBatch({ tenantId, preparedFor: i.preparedFor, timezone: zone, items, screenedOut, senderIdentity: deps.senderIdentity, totals, unsubscribeBaseUrl: deps.unsubscribeBaseUrl ?? null });
  let staged: OutreachBatch;
  try {
    staged = stageOutreachBatch(frozen);
  } catch (error) {
    // Another run staged today's batch first: the unique live-batch index refused the second.
    const winner = getLiveBatch(tenantId, i.preparedFor);
    if (winner) return { ran: false, reason: 'ALREADY_STAGED', batch: winner, perSegment };
    throw error;
  }
  decision(tenantId, 'OK', { preparedFor: i.preparedFor, batchId: staged.batchId, status: staged.status, manifestHash: staged.manifestHash, items: staged.items.length, perSegment, totals });
  return { ran: true, reason: 'OK', batch: staged, perSegment };
}

/** True (and the skip is written to the ledger) when the tenant is not ARMED: nothing is read, nothing trips. */
function skippedUnlessArmed(tenantId: string): boolean {
  const control = getOutboundControl(tenantId);
  if (control.state === 'ARMED') return false;
  decision(tenantId, control.state === 'TRIPPED' ? 'STOP_CONDITION_TRIPPED' : 'OUTBOUND_STOPPED', { control: control.state, controlReason: control.reason, crmRead: false });
  return true;
}

function segmentsValid(segments: SegmentPlan[]): boolean {
  return segments.length > 0 && segments.every((s) => s && ['segmentId', 'campaignId', 'target', 'area'].every((k) => String((s as unknown as Record<string, unknown>)[k] ?? '').trim()));
}

/**
 * Registers OUTBOUND_DAILY_JOB_TYPE with the scheduled-job registry, with its daily cadence. The production
 * tick (runtime/outbound-daily-tick.ts, slice 2) registers it with loadRunConfig. Each run reads the CRM
 * deliverability fresh for the job's tenant; a missing readout is null (trips).
 */
export function registerOutboundJobs(reg: OutboundJobRegistration): void {
  const { readCrmDeliverability, loadRunConfig, mailboxes, senderIdentity, verifierFor, ...seams } = reg;
  registerScheduledJobHandler(OUTBOUND_DAILY_JOB_TYPE, {
    handler: async (job: ScheduledJobRecord) => {
      if (skippedUnlessArmed(job.tenantId)) return;
      let run: OutboundRunConfig;
      if (loadRunConfig) {
        const loaded = loadRunConfig(job.tenantId);
        if (!loaded || !String(loaded.yourBusiness ?? '').trim() || !segmentsValid(loaded.segments ?? []) || !isValidTimeZone(loaded.timezone)) throw new Error('OUTBOUND_NOT_CONFIGURED');
        run = loaded;
      } else {
        const p = (job.payload ?? {}) as Record<string, unknown>;
        const yourBusiness = String(p.yourBusiness ?? '').trim();
        const segments = Array.isArray(p.segments) ? (p.segments as SegmentPlan[]) : [];
        if (!yourBusiness || !segmentsValid(segments)) throw new Error('OUTBOUND_JOB_PAYLOAD_INVALID');
        // The payload path's business day is the zone the job was scheduled in; there is no default zone.
        if (!mailboxes || !senderIdentity || !isValidTimeZone(job.timezone)) throw new Error('OUTBOUND_NOT_CONFIGURED');
        run = { yourBusiness, segments, mailboxes, senderIdentity, timezone: job.timezone };
      }
      // Today in the tenant's zone, from the clock: a late or recurring job must never prepare a day that has passed.
      const preparedFor = localDateOf(outboundNow(), run.timezone);
      let crmDeliverability: RevenueReadiness['deliverability'] = null;
      try { crmDeliverability = (await readCrmDeliverability?.(job.tenantId)) ?? null; } catch { crmDeliverability = null; }
      // The owner may have stopped outbound while the CRM was being read: that stop stands, never a trip.
      if (skippedUnlessArmed(job.tenantId)) return;
      // Slice 3: a per-run verifier (its own counter) and cap; none → the static seam, if any, uncapped.
      let perRun: { verifyEmail: VerifyEmail; cap: number } | null = null;
      try { perRun = verifierFor?.(job.tenantId) ?? null; } catch { perRun = null; }
      const verifier = perRun ? { verifyEmail: perRun.verifyEmail, verifierCap: perRun.cap } : {};
      await runDailyOutboundJob({ tenantId: job.tenantId, preparedFor, timezone: run.timezone, yourBusiness: run.yourBusiness, segments: run.segments },
        { ...seams, ...verifier, mailboxes: run.mailboxes, senderIdentity: run.senderIdentity, crmDeliverability, unsubscribeBaseUrl: run.unsubscribeBaseUrl ?? null });
    },
    // 05:45 local in the tenant's current zone (its config), else the zone the job was scheduled in.
    nextRunAt: (job, now) => {
      let zone: string | null = null;
      try { zone = loadRunConfig?.(job.tenantId)?.timezone ?? null; } catch { zone = null; }
      return nextOutboundDailyRunAt(now, isValidTimeZone(zone) ? zone : job.timezone);
    },
  });
}
