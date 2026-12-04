// PRE-DECLARED TESTS, KILL RULES AND THE TRAILING STOP.
//
// A segment test is declared BEFORE its first send: hypothesis, volume and kill rules, hashed and
// immutable. A rule is judged only once its denominator reaches minSample, so ten sends never "prove"
// anything; the first rule that fires (in declared order) kills the segment. Results can never shape the
// rules: declaring after any SENT for (segment, campaign) is refused.
//
// The trailing stop is the deliverability breaker for the whole tenant. Over the last ≤50 sends since the
// owner last armed, it trips on: (≥20 sends and hard-bounce rate > 3%), or ≥3 hard bounces, or ≥1 provider
// complaint (an ARF/CRM report, never a complaint read from typed reply text), or the CRM saying sending is
// not safe (sendsHoldReason; unknown is not safe). Tripping is safety-
// increasing and automatic; re-arming is the owner's, with the trip reason read back (control.ts).
import { getDb } from '../../storage/db.js';
import { sha256 } from '../../utils/hashing.js';
import { sendsHoldReason, type RevenueReadiness } from '../revenue-operator.js';
import { hasSentFor, rate, type FunnelCounts, type Rate } from './attribution-ledger.js';
import { getOutboundControl, tripOutbound } from './control.js';
import { ensureOutboundTables, outboundLedger, outboundNow, outboundTransaction, parseJson, requireTenant, type Row } from './store.js';

export interface KillRule { metric: 'bounceRate' | 'complaintRate' | 'unsubscribeRate' | 'positiveReplyRate'; op: '>' | '<'; threshold: number; minSample: number }

export interface TestDeclaration {
  tenantId: string;
  segmentId: string;
  campaignId: string;
  hypothesis: string;
  testVolume: number;
  rules: KillRule[];
  declaredBy: string;
  declaredAt: string;
  declarationHash: string;
}

export type SegmentTestStatus = 'ACTIVE' | 'KILLED' | 'VOLUME_REACHED';

export type KillVerdict =
  | { verdict: 'INSUFFICIENT_SAMPLE'; sent: number; needed: number }
  | { verdict: 'KILL'; rule: KillRule; observed: Rate }
  | { verdict: 'CONTINUE'; remaining: number }
  | { verdict: 'VOLUME_REACHED' };

export const MAX_TEST_VOLUME = 500;
const METRICS: readonly KillRule['metric'][] = ['bounceRate', 'complaintRate', 'unsubscribeRate', 'positiveReplyRate'];

function validRule(r: KillRule): boolean {
  return Boolean(r) && METRICS.includes(r.metric) && (r.op === '>' || r.op === '<')
    && Number.isFinite(r.threshold) && r.threshold >= 0 && r.threshold <= 1
    && Number.isInteger(r.minSample) && r.minSample >= 1;
}

function declarationHash(d: Omit<TestDeclaration, 'declarationHash'>): string {
  return sha256({ tenantId: d.tenantId, segmentId: d.segmentId, campaignId: d.campaignId, hypothesis: d.hypothesis, testVolume: d.testVolume, rules: d.rules, declaredBy: d.declaredBy, declaredAt: d.declaredAt });
}

export function declareSegmentTest(d: Omit<TestDeclaration, 'declaredAt' | 'declarationHash'>): TestDeclaration {
  requireTenant(d.tenantId);
  const segmentId = String(d.segmentId ?? '').trim();
  const campaignId = String(d.campaignId ?? '').trim();
  if (!segmentId || !campaignId) throw new Error('DECLARATION_NEEDS_SEGMENT_AND_CAMPAIGN');
  const declaredBy = String(d.declaredBy ?? '').trim();
  if (!declaredBy) throw new Error('DECLARATION_REQUIRES_A_NAMED_HUMAN');
  const hypothesis = String(d.hypothesis ?? '').trim();
  if (!hypothesis) throw new Error('HYPOTHESIS_REQUIRED');
  if (!Number.isInteger(d.testVolume) || d.testVolume < 1 || d.testVolume > MAX_TEST_VOLUME) throw new Error('TEST_VOLUME_OUT_OF_RANGE');
  if (!Array.isArray(d.rules) || d.rules.length === 0) throw new Error('NO_KILL_RULES');
  if (!d.rules.every(validRule)) throw new Error('INVALID_KILL_RULE');
  // A test whose whole volume is below every rule's sample floor can never be judged, so it can never kill.
  if (d.testVolume < Math.min(...d.rules.map((r) => r.minSample))) throw new Error('TEST_VOLUME_BELOW_MIN_SAMPLE');
  if (getSegmentTest(d.tenantId, segmentId, campaignId)) throw new Error('DECLARATION_IMMUTABLE');
  if (hasSentFor(d.tenantId, segmentId, campaignId)) throw new Error('DECLARATION_AFTER_RESULTS');

  const base = {
    tenantId: d.tenantId, segmentId, campaignId, hypothesis, testVolume: d.testVolume,
    rules: d.rules.map((r) => ({ metric: r.metric, op: r.op, threshold: r.threshold, minSample: r.minSample })),
    declaredBy, declaredAt: outboundNow(),
  };
  const decl: TestDeclaration = { ...base, declarationHash: declarationHash(base) };
  const inserted = outboundTransaction('outbound.test.declare', () => {
    const changes = Number(getDb().prepare(`INSERT INTO ob_tests (tenant_id, segment_id, campaign_id, decl_json, declaration_hash, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?) ON CONFLICT(tenant_id, segment_id, campaign_id) DO NOTHING`)
      .run(decl.tenantId, segmentId, campaignId, JSON.stringify(decl), decl.declarationHash, decl.declaredAt).changes ?? 0);
    if (changes === 1) {
      outboundLedger({ tenantId: decl.tenantId, userId: declaredBy, recordType: 'DECISION', kind: 'outbound.test.declared',
        detail: { segmentId, campaignId, testVolume: decl.testVolume, rules: decl.rules, declarationHash: decl.declarationHash } });
    }
    return changes === 1;
  });
  if (!inserted) throw new Error('DECLARATION_IMMUTABLE');
  return decl;
}

/** The stored declaration, its hash re-verified. A row whose hash no longer matches reads as absent (fail closed). */
export function getSegmentTest(tenantId: string, segmentId: string, campaignId: string): (TestDeclaration & { status: SegmentTestStatus }) | null {
  requireTenant(tenantId);
  ensureOutboundTables();
  const row = getDb().prepare('SELECT * FROM ob_tests WHERE tenant_id = ? AND segment_id = ? AND campaign_id = ?').get(tenantId, segmentId, campaignId) as Row | undefined;
  if (!row) return null;
  const decl = parseJson<TestDeclaration | null>(row.decl_json, null);
  if (!decl || !Array.isArray(decl.rules)) return null;
  const { declarationHash: stored, ...rest } = decl;
  if (stored !== String(row.declaration_hash) || declarationHash(rest) !== stored) return null;
  const status = String(row.status) as SegmentTestStatus;
  return { ...decl, status: status === 'KILLED' || status === 'VOLUME_REACHED' ? status : 'ACTIVE' };
}

/** Every declared test for the tenant, oldest first, each read through getSegmentTest (a tampered row is left out). */
export function listSegmentTests(tenantId: string): Array<TestDeclaration & { status: SegmentTestStatus }> {
  requireTenant(tenantId);
  ensureOutboundTables();
  const rows = getDb().prepare('SELECT segment_id, campaign_id FROM ob_tests WHERE tenant_id = ? ORDER BY created_at ASC, rowid ASC').all(tenantId) as Row[];
  return rows.map((r) => getSegmentTest(tenantId, String(r.segment_id), String(r.campaign_id))).filter((t): t is TestDeclaration & { status: SegmentTestStatus } => t !== null);
}

/** ACTIVE → KILLED / VOLUME_REACHED. One way: a killed segment stays killed even if later data looks better. */
export function closeSegmentTest(tenantId: string, segmentId: string, campaignId: string, status: 'KILLED' | 'VOLUME_REACHED', detail: Record<string, unknown>): void {
  outboundTransaction('outbound.test.close', () => {
    const changes = Number(getDb().prepare("UPDATE ob_tests SET status = ? WHERE tenant_id = ? AND segment_id = ? AND campaign_id = ? AND status = 'ACTIVE'")
      .run(status, tenantId, segmentId, campaignId).changes ?? 0);
    if (changes === 1) outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: status === 'KILLED' ? 'outbound.test.killed' : 'outbound.test.volume-reached', detail: { segmentId, campaignId, ...detail } });
  });
}

function observedRate(metric: KillRule['metric'], f: FunnelCounts): Rate {
  switch (metric) {
    case 'bounceRate': return rate(f.bounced, f.sent);
    case 'complaintRate': return rate(f.complained, f.delivered);
    case 'unsubscribeRate': return rate(f.unsubscribed, f.delivered);
    case 'positiveReplyRate': return rate(f.positiveReplies, f.delivered);
    default: return rate(0, 0);
  }
}

/** Pure. KILL (first judged rule that fires) → VOLUME_REACHED → INSUFFICIENT_SAMPLE (no rule judged yet) → CONTINUE. */
export function evaluateKillRules(d: TestDeclaration, f: FunnelCounts): KillVerdict {
  let anyJudged = false;
  for (const rule of d.rules) {
    const observed = observedRate(rule.metric, f);
    if (observed.denominator < rule.minSample || observed.value === null) continue;
    anyJudged = true;
    const fires = rule.op === '>' ? observed.value > rule.threshold : observed.value < rule.threshold;
    if (fires) return { verdict: 'KILL', rule, observed };
  }
  if (f.sent >= d.testVolume) return { verdict: 'VOLUME_REACHED' };
  if (!anyJudged) return { verdict: 'INSUFFICIENT_SAMPLE', sent: f.sent, needed: Math.min(...d.rules.map((r) => r.minSample)) };
  return { verdict: 'CONTINUE', remaining: d.testVolume - f.sent };
}

// ── trailing stop ─────────────────────────────────────────────────────────────────────────────────
export const TRAILING_STOP = { window: 50, maxBounceRate: 0.03, minSample: 20, absoluteBounces: 3, absoluteComplaints: 1 } as const;

function readinessFrom(crm: RevenueReadiness['deliverability']): RevenueReadiness {
  return { source: 'revenue_readiness', workflow: { state: 'unknown' }, daemons: [], deliverability: crm, payments: null, google: null, campaigns: [], approvals: {}, wholesaleBatch: null, blockers: [], note: null };
}

/**
 * Pure. `recent` is oldest → newest; only the last 50 count. `crm` undefined means no CRM readout was
 * supplied (local window only); `null` means the CRM was asked and reported no deliverability, which trips.
 */
export function evaluateStopConditions(recent: Array<{ bounced: boolean; complained: boolean }>, crm?: RevenueReadiness['deliverability']): { tripped: boolean; reason: string | null; bounce: Rate; complaints: number } {
  const window = (recent ?? []).slice(-TRAILING_STOP.window);
  const sent = window.length;
  const bounces = window.filter((r) => r.bounced === true).length;
  const complaints = window.filter((r) => r.complained === true).length;
  const bounce = rate(bounces, sent);
  let reason: string | null = null;
  if (sent >= TRAILING_STOP.minSample && bounce.value !== null && bounce.value > TRAILING_STOP.maxBounceRate) {
    reason = `hard-bounce rate ${bounces}/${sent} is above ${TRAILING_STOP.maxBounceRate * 100}% over the last ${sent} sends`;
  } else if (bounces >= TRAILING_STOP.absoluteBounces) {
    reason = `${bounces} hard bounces in the last ${sent} sends (the limit is ${TRAILING_STOP.absoluteBounces})`;
  } else if (complaints >= TRAILING_STOP.absoluteComplaints) {
    reason = `${complaints} spam complaint${complaints === 1 ? '' : 's'} in the last ${sent} sends`;
  } else if (crm !== undefined) {
    // A sender pause (a Gmail rate limit: minutes to hours) is pacing, not danger: it holds sending where sending
    // happens (dispatch G5, SENDER_PAUSED) and never trips the stop. The verifier and the breaker still do.
    const hold = sendsHoldReason(readinessFrom(crm ? { ...crm, sendPausedUntil: null } : crm));
    if (hold) reason = `the CRM says sending is not safe: ${hold}`;
  }
  return { tripped: reason !== null, reason, bounce, complaints };
}

/**
 * The last ≤50 SENT touches since armedAt, oldest first, each marked bounced (hard) / complained. A bounce
 * or complaint links to its send by touch, or by address when the provider event carried no touch.
 * "Complained" means a PROVIDER complaint (a COMPLAINED row from an ARF report or the CRM). A complaint the
 * reply router read from typed text (REPLIED/COMPLAINT) suppresses that address but never counts here:
 * a rule can misread one sentence, and that must never halt all sending.
 */
export function loadStopWindow(tenantId: string, since: string | null): Array<{ bounced: boolean; complained: boolean }> {
  ensureOutboundTables();
  const rows = getDb().prepare(`SELECT
      EXISTS (SELECT 1 FROM ob_events b WHERE b.tenant_id = s.tenant_id AND b.kind = 'BOUNCED' AND b.reply_disposition = 'BOUNCE_HARD'
        AND ((s.touch_id IS NOT NULL AND b.touch_id = s.touch_id) OR (b.touch_id IS NULL AND b.address IS NOT NULL AND b.address = s.address AND b.occurred_at >= s.occurred_at))) AS bounced,
      EXISTS (SELECT 1 FROM ob_events c WHERE c.tenant_id = s.tenant_id AND c.kind = 'COMPLAINED'
        AND ((s.touch_id IS NOT NULL AND c.touch_id = s.touch_id) OR (c.touch_id IS NULL AND c.address IS NOT NULL AND c.address = s.address AND c.occurred_at >= s.occurred_at))) AS complained
    FROM ob_events s WHERE s.tenant_id = ? AND s.kind = 'SENT' AND s.occurred_at >= ?
    ORDER BY s.occurred_at DESC, s.rowid DESC LIMIT ?`).all(tenantId, since ?? '', TRAILING_STOP.window) as Row[];
  return rows.reverse().map((r) => ({ bounced: Number(r.bounced) === 1, complained: Number(r.complained) === 1 }));
}

/** Evaluate the stop on the ledger (window since armedAt) and trip the control when it fires. */
export function checkAndTripOutbound(tenantId: string, crm?: RevenueReadiness['deliverability']): ReturnType<typeof evaluateStopConditions> {
  requireTenant(tenantId);
  const control = getOutboundControl(tenantId);
  const verdict = evaluateStopConditions(loadStopWindow(tenantId, control.armedAt), crm);
  if (verdict.tripped && control.state !== 'TRIPPED') {
    outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.stop-condition',
      detail: { reason: verdict.reason, bounced: verdict.bounce.numerator, sent: verdict.bounce.denominator, complaints: verdict.complaints, crmSupplied: crm !== undefined, from: control.state } });
    tripOutbound(tenantId, verdict.reason ?? 'stop condition tripped');
  }
  return verdict;
}
