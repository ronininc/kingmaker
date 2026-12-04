/**
 * Retrieval Service — builds a DecisionResponse for RETRIEVAL-intent queries.
 *
 * This is the only code path that executes when classifyIntent() returns
 * 'RETRIEVAL'. It reads from the ledger via the approved queryLedger()
 * adapter and returns a fully-formed DecisionResponse carrying a
 * RetrievalResult payload that the frontend renders as a RetrievalCard.
 *
 * RULES:
 *  - No writes to the ledger (retrieval is read-only)
 *  - No fabricated records — all data comes from real stored payloads
 *  - Empty results returned truthfully with count: 0
 *  - Export URLs point to /api/retrieval/export (served by retrieval route)
 */

import { createHash } from 'crypto';
import { parseRetrievalQuery }  from './retrieval-parser.js';
import { queryLedger }          from '../storage/ledger.js';
import type {
  DecisionRequest,
  DecisionResponse,
  RetrievalRecord,
  RetrievalResult,
} from '../../../contracts/types.js';

// ── Record parser ─────────────────────────────────────────────────────────────

function parseLedgerRecord(row: {
  id: string;
  requestPayload: string;
  responsePayload: string;
  timestamp: string;
  recordType: string;
  hash: string;
}): RetrievalRecord {
  let req:  Record<string, unknown> = {};
  let resp: Record<string, unknown> = {};
  try { req  = JSON.parse(row.requestPayload);  } catch { /* malformed — omit fields */ }
  try { resp = JSON.parse(row.responsePayload); } catch { /* malformed — omit fields */ }

  return {
    id:           row.id,
    decisionId:   (resp.decisionId as string)  ?? row.id,
    timestamp:    row.timestamp,
    framework:    (resp.framework as string)   ?? 'general',
    verdict:      (resp.verdict as string)     ?? '—',
    confidence:   typeof resp.confidence === 'number' ? resp.confidence : 0,
    query:        (req.query as string)        ?? '',
    policyStatus: (resp.policyStatus as string) ?? '—',
    recordType:   row.recordType,
    auditHash:    row.hash,
  };
}

// ── Main service function ─────────────────────────────────────────────────────

export async function buildRetrievalResponse(
  request: DecisionRequest,
): Promise<DecisionResponse> {

  const parsed            = parseRetrievalQuery(request.query ?? '');
  const effectiveTenantId = parsed.tenantOverride ?? request.tenantId;

  // ── Query ledger via approved storage path ────────────────────────────────
  const ledgerRows = queryLedger({
    tenantId:   effectiveTenantId,
    fromDate:   parsed.fromDate,
    toDate:     parsed.toDate,
    framework:  parsed.framework,
    textSearch: parsed.textSearch,
  });

  const records: RetrievalRecord[] = ledgerRows.map(parseLedgerRecord);
  const retrievalSeed = JSON.stringify({
    tenantId: effectiveTenantId,
    fromDate: parsed.fromDate,
    toDate: parsed.toDate,
    framework: parsed.framework ?? '',
    textSearch: parsed.textSearch ?? '',
    count: records.length,
    firstId: records[0]?.id ?? '',
    lastId: records[records.length - 1]?.id ?? '',
  });
  const retrievalFingerprint = createHash('sha256').update(retrievalSeed).digest('hex').slice(0, 16);
  const retrievalTimestamp = records[records.length - 1]?.timestamp ?? parsed.toDate;

  // ── Build export URLs ─────────────────────────────────────────────────────
  // URLs point to GET /api/retrieval/export — no state written here.
  const exportParams = new URLSearchParams({ tenantId: effectiveTenantId });
  exportParams.set('from', parsed.fromDate);
  exportParams.set('to',   parsed.toDate);
  if (parsed.framework)  exportParams.set('framework', parsed.framework);
  if (parsed.textSearch) exportParams.set('search',    parsed.textSearch);

  const exportBase = '/api/retrieval/export';

  const retrievalResult: RetrievalResult = {
    count:          records.length,
    fromDate:       parsed.fromDate,
    toDate:         parsed.toDate,
    tenantId:       effectiveTenantId,
    framework:      parsed.framework,
    textSearch:     parsed.textSearch,
    dateRangeLabel: parsed.dateRangeLabel,
    isDefaultRange: parsed.isDefaultRange,
    records,
    exportUrls: {
      json: `${exportBase}?${exportParams.toString()}&format=json`,
      csv:  `${exportBase}?${exportParams.toString()}&format=csv`,
      pdf:  `${exportBase}?${exportParams.toString()}&format=pdf`,
    },
  };

  // ── Build executive summary ───────────────────────────────────────────────
  let executiveSummary: string;
  let nextSteps: string[];

  if (records.length === 0) {
    executiveSummary =
      `No decision records found for tenant "${effectiveTenantId}" in ${parsed.dateRangeLabel}.` +
      (parsed.isDefaultRange
        ? ' No date range was specified — defaulting to last 30 days. Try a broader window or verify the tenant name.'
        : '');
    nextSteps = [
      'Submit a decision in the console to create your first audit record',
      'Adjust the date range — try "last 90 days" or a specific month',
      `Verify tenant name: currently querying "${effectiveTenantId}"`,
    ];
  } else {
    const frameworkNote = parsed.framework ? ` · Framework filter: ${parsed.framework}` : '';
    const searchNote    = parsed.textSearch ? ` · Keyword: "${parsed.textSearch}"` : '';
    executiveSummary =
      `Found ${records.length} decision record${records.length === 1 ? '' : 's'} ` +
      `for tenant "${effectiveTenantId}" in ${parsed.dateRangeLabel}.` +
      frameworkNote + searchNote +
      ' Download available as JSON, CSV, or PDF.';
    nextSteps = [
      'Download JSON for programmatic access to full decision payloads',
      'Download CSV for spreadsheet review and filtering',
      'Download PDF bundle for printed audit records or compliance submission',
    ];
  }

  // ── Return fully-formed DecisionResponse ──────────────────────────────────
  // Uses 'APPROVED' / 'PASSED' as neutral indicators — retrieval is not a
  // governed decision and carries no policy implications.
  return {
    decisionId:          `retrieval-${retrievalFingerprint}`,
    timestamp:           retrievalTimestamp,
    tenantId:            effectiveTenantId,
    userId:              request.userId,
    framework:           'retrieval',
    policyStatus:        'PASSED',
    confidence:          1.0,
    confidenceDrivers:   [
      'retrieval-intent',
      `${records.length}-records-found`,
      `date-range:${parsed.dateRangeLabel}`,
    ],
    verdict:             'APPROVED',
    providerDisplayName: 'Solomon Retrieval Engine',
    executiveSummary,
    nextSteps,
    keyRisks:            [],
    changeMindFactors:   [],
    reasoningTrace:      [],
    providerUsed:        'local',
    replayAvailable:     false,
    auditHash:           '',
    previousHash:        '',
    certificateExports:  { json: '', csv: '', pdf: '' },
    intentType:          'RETRIEVAL',
    retrievalResult,
  };
}

