// OUTBOUND SNAPSHOT — the one read behind the owner's board, pill and SSE stream (slice 2, plan §3.1).
//
// A PURE READ. The stop is evaluated on the local window only (evaluateStopConditions over loadStopWindow) and
// checkAndTripOutbound is never called, so opening the board can never trip outbound. It makes no CRM call,
// writes no row and spends nothing. Shape: contracts/outbound-wire.ts (the app mirrors it).
//
// What it reports, all from the outbound tables:
//   • today's live batch (the unexpired one: it expires at the end of its local day, so this needs no zone), its
//     items numbered in batch order (voice "number N"), the frozen bodies
//     footer included, what was held out and why, the receipt, and who approved it (approval is not a send);
//   • the control (ARMED / STOPPED / TRIPPED) and the local bounce window as numerator/denominator;
//   • every declared segment test with its verdict, and how many items yesterday's never-approved batch held;
//   • the business zone the board shows times in, and a daily run that died mid-way (job-health.ts);
//   • slice 3: the CRM dispatch lane for the approved batch (dispatch-store.ts readDispatchSnapshot): each item's
//     dispatch state, the counts, the next slot, the hold, and when the CRM was last read. Never a CRM call.
import type { OutboundSnapshotWire, WireReceipt } from '../../../../contracts/outbound-wire.js';
import { getDb } from '../../storage/db.js';
import { logger } from '../../utils/logging.js';
import { emptyFunnel, funnelBySegment } from './attribution-ledger.js';
import { getOutboundConfig } from './config.js';
import { getOutboundControl } from './control.js';
import { outboundJobHealth } from './job-health.js';
import { TRAILING_STOP, evaluateKillRules, evaluateStopConditions, listSegmentTests, loadStopWindow, type KillRule } from './kill-rules.js';
import { emptyDispatchWire, readDispatchSnapshot } from './dispatch-store.js';
import { addDays, localDateOf } from './local-time.js';
import { getLiveBatch, type ActionReceipt, type OutreachBatch } from './outreach-batch.js';
import { ensureOutboundTables, outboundNow, parseJson, requireTenant, type Row } from './store.js';

/** The stored header of one batch (status, hash, approval), or null. Never the content. */
export function readBatchHeader(tenantId: string, batchId: string): { batchId: string; preparedFor: string; status: string; manifestHash: string; approvedBy: string | null; approvedAt: string | null } | null {
  requireTenant(tenantId);
  ensureOutboundTables();
  const row = getDb().prepare('SELECT batch_id, prepared_for, status, manifest_hash, approved_by, approved_at FROM ob_batches WHERE tenant_id = ? AND batch_id = ?').get(tenantId, batchId) as Row | undefined;
  if (!row) return null;
  return {
    batchId: String(row.batch_id), preparedFor: String(row.prepared_for), status: String(row.status), manifestHash: String(row.manifest_hash),
    approvedBy: row.approved_by == null ? null : String(row.approved_by), approvedAt: row.approved_at == null ? null : String(row.approved_at),
  };
}

function receipt(r: ActionReceipt): WireReceipt {
  return {
    leadEngineRunId: r?.leadEngineRunId ?? null,
    verifierChecks: Number(r?.verifierChecks) || 0,
    verifierCostMicros: Number(r?.verifierCostMicros) || 0,
    modelCalls: Number(r?.modelCalls) || 0,
    expected: r?.expected ? { basis: String(r.expected.basis), numerator: Number(r.expected.numerator) || 0, denominator: Number(r.expected.denominator) || 0 } : null,
  };
}

/** Why a BLOCKED_COMPLIANCE batch cannot be approved, in the board's capitals ('POSTAL ADDRESS NOT SET'). */
function blockedWhy(b: OutreachBatch): string | null {
  if (b.status !== 'BLOCKED_COMPLIANCE') return null;
  const s = b.senderIdentity ?? { fromName: '', postalAddress: '', unsubscribeLine: '' };
  const unset = [
    !String(s.postalAddress ?? '').trim() ? 'POSTAL ADDRESS' : null,
    !String(s.fromName ?? '').trim() ? 'FROM NAME' : null,
    !String(s.unsubscribeLine ?? '').trim() ? 'UNSUBSCRIBE LINE' : null,
  ].filter((x): x is string => x !== null);
  return unset.length ? `${unset.join(', ')} NOT SET` : 'UNSUBSCRIBE LINE MISSING FROM A DRAFT';
}

/** 'bounceRate > 3% (min 20)'. */
export function killRuleText(r: KillRule): string {
  return `${r.metric} ${r.op} ${Number((r.threshold * 100).toFixed(2))}% (min ${r.minSample})`;
}

function batchWire(tenantId: string, b: OutreachBatch): NonNullable<OutboundSnapshotWire['batch']> {
  const header = readBatchHeader(tenantId, b.batchId);
  return {
    batchId: b.batchId,
    preparedFor: b.preparedFor,
    status: b.status as 'STAGED' | 'BLOCKED_COMPLIANCE' | 'APPROVED',
    manifestHash: b.manifestHash,
    createdAt: b.createdAt,
    expiresAt: b.expiresAt,
    items: b.items.map((it, i) => ({
      number: i + 1,
      itemId: it.itemId,
      kind: it.kind,
      segmentId: it.segmentId,
      campaignId: it.campaignId,
      contactKey: it.contactKey,
      to: it.to,
      mailboxId: it.mailboxId ?? null,
      plannedAt: it.plannedAt ?? null,
      subject: it.subject,
      body: it.body,
      evidence: [...(it.evidence ?? [])].map(String),
      receipt: receipt(it.receipt),
    })),
    screenedOut: (b.screenedOut ?? []).map((h) => ({ contactKey: String(h.contactKey), address: h.address == null ? null : String(h.address), reason: String(h.reason) })),
    totals: { ...receipt(b.totals), leadEngineRuns: Number(b.totals?.leadEngineRuns) || 0 },
    senderIdentity: { fromName: b.senderIdentity.fromName, postalAddress: b.senderIdentity.postalAddress, unsubscribeLine: b.senderIdentity.unsubscribeLine },
    blockedWhy: blockedWhy(b),
    approvedBy: header?.approvedBy ?? null,
    approvedAt: header?.approvedAt ?? null,
  };
}

/** The live batch that has not expired yet (today's, in whatever zone it was frozen), or null. */
function currentLiveBatch(tenantId: string, now: string): OutreachBatch | null {
  const row = getDb().prepare("SELECT prepared_for FROM ob_batches WHERE tenant_id = ? AND status IN ('STAGED', 'BLOCKED_COMPLIANCE', 'APPROVED') AND expires_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .get(tenantId, now) as Row | undefined;
  return row ? getLiveBatch(tenantId, String(row.prepared_for)) : null;
}

/**
 * Every contact named in an unexpired live batch, any tenant: the to / contact key of each email and the contact
 * key / address of each held-out one. The voice router (tenant-less) uses it to tell "why is Bravo held back"
 * about the batch from the same words about anything else; it only decides the lane, never what is answered.
 */
export function liveBatchContacts(now: string = outboundNow()): string[] {
  ensureOutboundTables();
  const out: string[] = [];
  for (const row of getDb().prepare("SELECT batch_json FROM ob_batches WHERE status IN ('STAGED', 'BLOCKED_COMPLIANCE', 'APPROVED') AND expires_at >= ?").all(now) as Row[]) {
    const b = parseJson<{ items?: Array<{ to?: unknown; contactKey?: unknown }>; screenedOut?: Array<{ contactKey?: unknown; address?: unknown }> }>(row.batch_json, {});
    for (const it of b.items ?? []) out.push(String(it.to ?? ''), String(it.contactKey ?? ''));
    for (const h of b.screenedOut ?? []) out.push(String(h.contactKey ?? ''), String(h.address ?? ''));
  }
  return out.filter(Boolean);
}

/** Items in yesterday's batch (in the business zone) when it was never approved (it expired, or still reads STAGED / BLOCKED); else 0. */
function expiredYesterday(tenantId: string, now: string, timeZone: string | null): number {
  if (!timeZone) return 0;
  const yesterday = addDays(localDateOf(now, timeZone), -1);
  const rows = getDb().prepare("SELECT status, batch_json FROM ob_batches WHERE tenant_id = ? AND prepared_for = ? AND status IN ('STAGED', 'BLOCKED_COMPLIANCE', 'APPROVED', 'EXPIRED') ORDER BY created_at DESC, rowid DESC")
    .all(tenantId, yesterday) as Row[];
  if (!rows.length || rows.some((r) => String(r.status) === 'APPROVED')) return 0;
  return (parseJson<{ items?: unknown[] }>(rows[0]!.batch_json, {}).items ?? []).length;
}

function jobHealth(tenantId: string, now: string): OutboundSnapshotWire['stuck'] {
  try { return outboundJobHealth(tenantId, now); } catch { return null; }
}

/** Slice 3: the dispatch lane for the batch on screen, from the local tables only (never the CRM). Unreadable → empty. */
function dispatchBlock(tenantId: string, batch: OutboundSnapshotWire['batch'], now: string): OutboundSnapshotWire['dispatch'] {
  try { return readDispatchSnapshot(tenantId, batch, now); } catch { return emptyDispatchWire(); }
}

export function buildOutboundSnapshot(tenantId: string): OutboundSnapshotWire {
  requireTenant(tenantId);
  ensureOutboundTables();
  const now = outboundNow();
  const cfg = getOutboundConfig(tenantId);
  const control = getOutboundControl(tenantId);
  const verdict = evaluateStopConditions(loadStopWindow(tenantId, control.armedAt));

  let batch: OutboundSnapshotWire['batch'] = null;
  try {
    const live = currentLiveBatch(tenantId, now);
    batch = live ? batchWire(tenantId, live) : null;
  } catch (error) {
    // An unreadable batch is shown as no batch (it cannot be approved either); the read itself never fails.
    logger.warn('outbound', 'Live batch unreadable in snapshot', { tenantId, error: error instanceof Error ? error.message : String(error) });
  }

  const tests = listSegmentTests(tenantId).map((d) => {
    const f = funnelBySegment(tenantId, { since: d.declaredAt, campaignId: d.campaignId }).get(d.segmentId) ?? emptyFunnel();
    const v = evaluateKillRules(d, f);
    return {
      segmentId: d.segmentId,
      campaignId: d.campaignId,
      status: d.status,
      verdict: d.status === 'KILLED' ? 'KILL' as const : d.status === 'VOLUME_REACHED' ? 'VOLUME_REACHED' as const : v.verdict,
      sent: f.sent,
      testVolume: d.testVolume,
      rule: v.verdict === 'KILL' ? killRuleText(v.rule) : (d.rules.map(killRuleText).join(' / ') || null),
      positiveReplies: { numerator: f.positiveReplies, denominator: f.delivered },
    };
  });

  const tripped = control.state === 'TRIPPED';
  // Today in the business zone; with no zone known (arming is refused then), the live batch's own day, or ''.
  const preparedFor = cfg.timezone ? localDateOf(now, cfg.timezone) : batch?.preparedFor ?? '';
  return {
    schema: 'outbound-v1',
    generatedAt: now,
    preparedFor,
    configured: cfg.version > 0,
    config: { missing: cfg.missing, mailboxes: cfg.config?.mailboxes.length ?? 0, segments: cfg.config?.segments.length ?? 0, bookingLink: Boolean(cfg.config?.bookingLink) },
    control: { state: control.state, reason: control.reason, changedBy: control.changedBy, changedAt: control.changedAt, armedAt: control.armedAt },
    batch,
    stop: {
      tripped,
      reason: tripped ? control.reason : null,
      bounce: { numerator: verdict.bounce.numerator, denominator: verdict.bounce.denominator },
      complaints: verdict.complaints,
      window: TRAILING_STOP.window,
      maxBounceRate: TRAILING_STOP.maxBounceRate,
      absoluteBounces: TRAILING_STOP.absoluteBounces,
    },
    tests,
    expiredYesterday: expiredYesterday(tenantId, now, cfg.timezone),
    timezone: cfg.timezone,
    stuck: jobHealth(tenantId, now),
    dispatch: dispatchBlock(tenantId, batch, now),
  };
}
