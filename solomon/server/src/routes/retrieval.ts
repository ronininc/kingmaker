/**
 * Retrieval Route — GET /api/retrieval and GET /api/retrieval/export
 *
 * Provides direct HTTP access to the retrieval layer for tooling, scripts,
 * and the export download flow triggered by RetrievalCard download buttons.
 *
 * All data comes from queryLedger() — the approved storage adapter path.
 * No writes occur here. No fabricated records are returned.
 *
 * Export formats:
 *   json — full JSON payload with metadata header; Content-Disposition: attachment
 *   csv  — flat CSV with comment-style metadata header; Content-Disposition: attachment
 *   pdf  — A4 PDF bundle with table of records; generated on-demand via pdfkit
 */

import { Router, Request, Response } from 'express';
import PDFDocument                    from 'pdfkit';
import { queryLedger, verifyTenantChain } from '../storage/ledger.js';
import { logger }                     from '../utils/logging.js';
import type { RetrievalRecord }       from '../../../contracts/types.js';

export const retrievalRouter = Router();

// ── Helpers ───────────────────────────────────────────────────────────────────

function getTenantId(req: Request): string | null {
  return (req.headers['x-tenant-id'] as string) || (req.query.tenantId as string) || null;
}

/**
 * Unpack raw LedgerRecords into presentation-ready RetrievalRecords.
 * JSON parse errors in individual payloads are silently skipped —
 * a malformed record omits its parsed fields but is still included.
 */
function unpackRecords(rows: {
  id: string;
  requestPayload: string;
  responsePayload: string;
  timestamp: string;
  recordType: string;
  hash: string;
}[]): RetrievalRecord[] {
  return rows.map((r) => {
    let req:  Record<string, unknown> = {};
    let resp: Record<string, unknown> = {};
    try { req  = JSON.parse(r.requestPayload);  } catch { /* ignored */ }
    try { resp = JSON.parse(r.responsePayload); } catch { /* ignored */ }

    return {
      id:           r.id,
      decisionId:   (resp.decisionId  as string)  ?? r.id,
      timestamp:    r.timestamp,
      framework:    (resp.framework   as string)  ?? 'general',
      verdict:      (resp.verdict     as string)  ?? '—',
      confidence:   typeof resp.confidence === 'number' ? resp.confidence : 0,
      query:        (req.query        as string)  ?? '',
      policyStatus: (resp.policyStatus as string) ?? '—',
      recordType:   r.recordType,
      auditHash:    r.hash,
    };
  });
}

// ── CSV builder ───────────────────────────────────────────────────────────────

function buildCsv(
  records: RetrievalRecord[],
  meta: { tenantId: string; from: string; to: string },
): string {
  const lines: string[] = [
    '# Solomon Audit Export',
    `# Tenant: ${meta.tenantId}`,
    `# From: ${meta.from}`,
    `# To: ${meta.to}`,
    `# Count: ${records.length}`,
    `# Exported: ${new Date().toISOString()}`,
    '',
    'decisionId,timestamp,framework,verdict,confidence,policyStatus,recordType,auditHash,query',
  ];

  for (const r of records) {
    const row = [
      `"${r.decisionId}"`,
      `"${r.timestamp}"`,
      `"${r.framework}"`,
      `"${r.verdict}"`,
      `"${r.confidence.toFixed(4)}"`,
      `"${r.policyStatus}"`,
      `"${r.recordType}"`,
      `"${r.auditHash}"`,
      `"${(r.query ?? '').replace(/"/g, '""')}"`,
    ].join(',');
    lines.push(row);
  }

  return lines.join('\n');
}

// ── PDF builder ───────────────────────────────────────────────────────────────

function buildPdf(
  records: RetrievalRecord[],
  meta: { tenantId: string; dateLabel: string },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc    = new PDFDocument({ margin: 45, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data',  (c: Buffer) => chunks.push(c));
    doc.on('end',   () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // ── Cover header ──────────────────────────────────────────────────────
    doc.fontSize(15)
       .fillColor('#111111')
       .text('SOLOMON AUDIT EXPORT', { align: 'center' });
    doc.moveDown(0.35);
    doc.fontSize(9).fillColor('#666666');
    doc.text(
      `Tenant: ${meta.tenantId}  ·  ${meta.dateLabel}  ·  ${records.length} record${records.length === 1 ? '' : 's'}`,
      { align: 'center' },
    );
    doc.text(`Exported: ${new Date().toISOString()}`, { align: 'center' });
    doc.moveDown(0.8);

    // Divider
    doc.strokeColor('#cccccc').lineWidth(0.5)
       .moveTo(45, doc.y).lineTo(550, doc.y).stroke();
    doc.moveDown(0.5);

    if (records.length === 0) {
      doc.fontSize(11).fillColor('#888888')
         .text('No records matched the specified criteria.', { align: 'center' });
      doc.end();
      return;
    }

    // ── Column header row ─────────────────────────────────────────────────
    const C = { id: 45, ts: 160, fw: 253, vd: 323, cf: 393, qs: 430 };
    const hY = doc.y;
    doc.fontSize(7).fillColor('#999999');
    doc.text('DECISION ID',  C.id, hY, { width: 110 });
    doc.text('TIMESTAMP',    C.ts, hY, { width: 88 });
    doc.text('FRAMEWORK',    C.fw, hY, { width: 65 });
    doc.text('VERDICT',      C.vd, hY, { width: 65 });
    doc.text('CONF',         C.cf, hY, { width: 33 });
    doc.text('QUERY',        C.qs, hY, { width: 122 });
    doc.moveDown(0.3);
    doc.strokeColor('#aaaaaa').lineWidth(0.3)
       .moveTo(45, doc.y).lineTo(550, doc.y).stroke();
    doc.moveDown(0.4);

    // ── Records ───────────────────────────────────────────────────────────
    for (const r of records) {
      if (doc.y > 730) {
        doc.addPage();
        doc.fontSize(7).fillColor('#bbbbbb')
           .text(`${meta.tenantId} — ${meta.dateLabel} (continued)`, { align: 'right' });
        doc.moveDown(0.4);
      }

      const rowY = doc.y;
      const verdictColor =
        r.verdict === 'APPROVED'   ? '#2a7a40' :
        r.verdict === 'CONDITIONS' ? '#8a5a00' :
        r.verdict === 'ESCALATED'  ? '#6a4a00' :
        r.verdict === 'BLOCKED'    ? '#8a2020' : '#555555';

      doc.fontSize(7).fillColor('#222222');
      doc.text(r.decisionId.slice(0, 20),                     C.id, rowY, { width: 110 });
      doc.text(r.timestamp.slice(0, 16).replace('T', ' '),    C.ts, rowY, { width: 88 });
      doc.text(r.framework,                                    C.fw, rowY, { width: 65 });
      doc.fillColor(verdictColor)
         .text(r.verdict,                                      C.vd, rowY, { width: 65 });
      doc.fillColor('#222222')
         .text(`${(r.confidence * 100).toFixed(0)}%`,         C.cf, rowY, { width: 33 });
      const qs = (r.query ?? '').slice(0, 62) + ((r.query ?? '').length > 62 ? '…' : '');
      doc.fillColor('#555555')
         .text(qs,                                             C.qs, rowY, { width: 122 });
      doc.moveDown(0.7);

      // Row separator
      doc.strokeColor('#eeeeee').lineWidth(0.15)
         .moveTo(45, doc.y - 2).lineTo(550, doc.y - 2).stroke();
    }

    // ── Footer ─────────────────────────────────────────────────────────────
    //
    // THE TAMPER-EVIDENT CLAIM MUST BE EARNED, NOT PRINTED.
    //
    // This footer asserted "Tamper-evident" unconditionally on every exported PDF while calling no
    // verifier at all. That is the worst place in the product for an unearned assurance: the export
    // is the artifact an operator hands to somebody else, and the whole point of the sentence is to
    // tell that person the records were checked. It is now derived from a real chain verification
    // for this tenant, and says so plainly when the chain does not verify.
    const chain = verifyTenantChain(meta.tenantId);
    const footer = chain.valid
      ? 'Solomon AI Decision Runtime · Append-only hash-chained ledger export · Chain verified at export'
      : `Solomon AI Decision Runtime · Append-only ledger export · CHAIN VERIFICATION FAILED (${chain.brokenAt.length} record${chain.brokenAt.length === 1 ? '' : 's'}) — do not rely on this export as proof`;
    doc.fontSize(6).fillColor(chain.valid ? '#bbbbbb' : '#cc3333')
       .text(footer, 45, 788, { align: 'center', width: 505 });

    doc.end();
  });
}

// ── GET /api/retrieval — query records ───────────────────────────────────────
//
// Returns JSON with matching records. Does NOT trigger a file download.
// Use /api/retrieval/export for downloadable files.
retrievalRouter.get('/', (req: Request, res: Response) => {
  const tenantId = getTenantId(req);
  if (!tenantId) {
    return res.status(400).json({
      ok: false,
      message: 'tenantId required (x-tenant-id header or ?tenantId= query parameter)',
    });
  }

  const from      = (req.query.from      as string) || undefined;
  const to        = (req.query.to        as string) || undefined;
  const framework = (req.query.framework as string) || undefined;
  const search    = (req.query.search    as string) || undefined;
  const limit     = Math.min(parseInt((req.query.limit as string) ?? '200', 10), 1000);

  const rows    = queryLedger({ tenantId, fromDate: from, toDate: to, framework, textSearch: search, limit });
  const records = unpackRecords(rows);

  logger.info('route:retrieval', 'Query executed', {
    tenantId, from: from ?? 'all', to: to ?? 'now', count: records.length,
  });

  return res.status(200).json({
    ok:   true,
    data: { tenantId, from: from ?? null, to: to ?? null, framework: framework ?? null, search: search ?? null, count: records.length, records },
  });
});

// ── GET /api/retrieval/export — download filtered records ─────────────────────
//
// Triggers a file download in the browser. format must be json | csv | pdf.
// All records are fetched fresh from the ledger on each request — no caching.
retrievalRouter.get('/export', async (req: Request, res: Response) => {
  const tenantId = getTenantId(req);
  if (!tenantId) {
    return res.status(400).json({ ok: false, message: 'tenantId required' });
  }

  const format = ((req.query.format as string) ?? 'json').toLowerCase();
  if (!['json', 'csv', 'pdf'].includes(format)) {
    return res.status(400).json({ ok: false, message: 'format must be json, csv, or pdf' });
  }

  const from      = (req.query.from      as string) || undefined;
  const to        = (req.query.to        as string) || undefined;
  const framework = (req.query.framework as string) || undefined;
  const search    = (req.query.search    as string) || undefined;

  const rows      = queryLedger({ tenantId, fromDate: from, toDate: to, framework, textSearch: search });
  const records   = unpackRecords(rows);

  const fromStr   = from ? from.slice(0, 10) : 'all';
  const toStr     = to   ? to.slice(0, 10)   : new Date().toISOString().slice(0, 10);
  const dateLabel = from || to ? `${fromStr}-to-${toStr}` : 'all-time';
  const filename  = `solomon-audit-${tenantId}-${dateLabel}`;

  logger.info('route:retrieval', 'Export request', { tenantId, format, count: records.length });

  // ── JSON export ───────────────────────────────────────────────────────────
  if (format === 'json') {
    const payload = JSON.stringify({
      exportedAt:  new Date().toISOString(),
      tenantId,
      fromDate:    from    ?? null,
      toDate:      to      ?? null,
      framework:   framework ?? null,
      textSearch:  search  ?? null,
      count:       records.length,
      records,
    }, null, 2);

    res.setHeader('Content-Type',        'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}.json"`);
    return res.status(200).send(payload);
  }

  // ── CSV export ────────────────────────────────────────────────────────────
  if (format === 'csv') {
    const csv = buildCsv(records, {
      tenantId,
      from: from ?? 'all',
      to:   to   ?? new Date().toISOString(),
    });

    res.setHeader('Content-Type',        'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}.csv"`);
    return res.status(200).send(csv);
  }

  // ── PDF export ────────────────────────────────────────────────────────────
  if (format === 'pdf') {
    try {
      const pdf = await buildPdf(records, {
        tenantId,
        dateLabel: from || to ? `${fromStr} to ${toStr}` : 'All time',
      });

      res.setHeader('Content-Type',        'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}.pdf"`);
      return res.status(200).send(pdf);
    } catch (err) {
      logger.error('route:retrieval', 'PDF generation failed', (err as Error).message);
      return res.status(500).json({ ok: false, message: `PDF generation failed: ${(err as Error).message}` });
    }
  }

  return res.status(400).json({ ok: false, message: 'Unhandled format' });
});

