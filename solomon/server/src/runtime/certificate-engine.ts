import { join } from 'path';
import { mkdirSync } from 'fs';
import PDFDocument from 'pdfkit';
import { createWriteStream } from 'fs';
import type { Certificate, Verdict, PolicyStatus, ProviderReasoningResult } from '../../../contracts/types.js';
import { logger } from '../utils/logging.js';
import { getExportsDir } from '../utils/runtime-paths.js';

const EXPORTS_DIR = getExportsDir();
mkdirSync(EXPORTS_DIR, { recursive: true });

export function buildCertificate(params: {
  decisionId: string;
  timestamp: string;
  tenantId: string;
  framework: string;
  verdict: Verdict;
  confidence: number;
  policyStatus: PolicyStatus;
  auditHash: string;
  previousHash: string;
  replayAvailable: boolean;
  providerUsed: string;
  providerDisplayName: string;
  executiveSummary: string;
}): Certificate {
  return {
    decisionId: params.decisionId,
    timestamp: params.timestamp,
    tenantId: params.tenantId,
    framework: params.framework,
    verdict: params.verdict,
    confidence: params.confidence,
    policyStatus: params.policyStatus,
    auditHash: params.auditHash,
    previousHash: params.previousHash,
    replayAvailable: params.replayAvailable,
    providerUsed: params.providerUsed,
    providerDisplayName: params.providerDisplayName,
    executiveSummary: params.executiveSummary,
  };
}

export function exportJson(cert: Certificate): string {
  return JSON.stringify(cert, null, 2);
}

export function exportCsv(cert: Certificate): string {
  const headers = [
    'decisionId', 'timestamp', 'tenantId', 'framework', 'verdict',
    'confidence', 'policyStatus', 'auditHash', 'previousHash',
    'replayAvailable', 'providerUsed', 'providerDisplayName',
  ];
  const values = headers.map((h) => {
    const v = (cert as any)[h];
    if (typeof v === 'string' && (v.includes(',') || v.includes('"') || v.includes('\n'))) {
      return `"${v.replace(/"/g, '""')}"`;
    }
    return String(v);
  });
  return headers.join(',') + '\n' + values.join(',') + '\n';
}

export async function exportPdf(cert: Certificate, aiResult?: Partial<ProviderReasoningResult>): Promise<string> {
  const filename = `${cert.decisionId}.pdf`;
  const outPath = join(EXPORTS_DIR, filename);

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    const stream = createWriteStream(outPath);
    doc.pipe(stream);

    // ── Header ────────────────────────────────────────────────────────────
    doc.fontSize(22).font('Helvetica-Bold').fillColor('#1a1a2e').text('SOLOMON', { align: 'center' });
    doc.fontSize(9).font('Helvetica').fillColor('#888').text('Governance Decision Runtime', { align: 'center' });
    doc.moveDown(0.3);
    doc.fontSize(13).font('Helvetica-Bold').fillColor('#1a1a2e').text('Decision Certificate', { align: 'center' });
    doc.moveDown(0.2);
    doc.moveTo(50, doc.y).lineTo(545, doc.y).strokeColor('#e0e0e0').stroke();
    doc.moveDown(0.8);

    // ── Verdict block ─────────────────────────────────────────────────────
    const verdictColor = { APPROVED: '#2e7d32', CONDITIONS: '#e65100', ESCALATED: '#f57c00', BLOCKED: '#c62828' }[cert.verdict] ?? '#333';
    doc.rect(50, doc.y, 495, 40).fillColor(verdictColor + '18').fill();
    const yBefore = doc.y;
    doc.fillColor(verdictColor).fontSize(15).font('Helvetica-Bold')
      .text(`VERDICT: ${cert.verdict}`, 62, yBefore + 12, { continued: true });
    doc.fillColor('#666').fontSize(10).font('Helvetica')
      .text(`  ·  Policy: ${cert.policyStatus}  ·  Confidence: ${(cert.confidence * 100).toFixed(1)}%`, { align: 'right' });
    doc.moveDown(1.2);

    // ── Executive Summary ─────────────────────────────────────────────────
    if (cert.executiveSummary) {
      section(doc, 'Executive Summary');
      doc.fontSize(10).font('Helvetica').fillColor('#222')
        .text(cert.executiveSummary, { lineGap: 3 });
      doc.moveDown(0.6);
    }

    // ── Decision Identity ─────────────────────────────────────────────────
    section(doc, 'Decision Identity');
    field(doc, 'Decision ID', cert.decisionId);
    field(doc, 'Timestamp', cert.timestamp);
    field(doc, 'Tenant ID', cert.tenantId);
    field(doc, 'Framework', cert.framework);
    field(doc, 'Runtime Layer', cert.providerDisplayName);
    doc.moveDown(0.5);

    // ── Key Risks ─────────────────────────────────────────────────────────
    if (aiResult?.keyRisks && aiResult.keyRisks.length > 0) {
      section(doc, 'Key Risks');
      aiResult.keyRisks.forEach((risk) => {
        doc.fontSize(9).font('Helvetica').fillColor('#333')
          .text(`• ${risk}`, { indent: 8, lineGap: 2 });
      });
      doc.moveDown(0.5);
    }

    // ── Next Steps ────────────────────────────────────────────────────────
    if (aiResult?.nextSteps && aiResult.nextSteps.length > 0) {
      section(doc, 'Required Actions');
      aiResult.nextSteps.forEach((step, i) => {
        doc.fontSize(9).font('Helvetica').fillColor('#333')
          .text(`${i + 1}. ${step}`, { indent: 8, lineGap: 2 });
      });
      doc.moveDown(0.5);
    }

    // ── Change Mind Factors ───────────────────────────────────────────────
    if (aiResult?.changeMindFactors && aiResult.changeMindFactors.length > 0) {
      section(doc, 'Conditions That Would Change This Verdict');
      aiResult.changeMindFactors.forEach((factor) => {
        doc.fontSize(9).font('Helvetica').fillColor('#555')
          .text(`→ ${factor}`, { indent: 8, lineGap: 2 });
      });
      doc.moveDown(0.5);
    }

    // ── Audit Integrity ───────────────────────────────────────────────────
    section(doc, 'Audit Integrity');
    field(doc, 'Audit Hash (SHA-256)', cert.auditHash);
    field(doc, 'Previous Hash', cert.previousHash);
    field(doc, 'Replay Available', cert.replayAvailable ? 'YES' : 'NO');
    doc.moveDown(1);

    // ── Footer ────────────────────────────────────────────────────────────
    doc.fontSize(8).fillColor('#aaa')
      .text(`Generated by Solomon Governance Runtime — ${new Date().toISOString()}`, { align: 'center' });
    doc.text('This certificate is cryptographically linked to an immutable audit ledger.', { align: 'center' });

    doc.end();
    stream.on('finish', () => {
      logger.info('certificate-engine', 'PDF generated', { path: outPath });
      resolve(outPath);
    });
    stream.on('error', reject);
  });
}

function section(doc: PDFKit.PDFDocument, title: string): void {
  doc.fontSize(10).font('Helvetica-Bold').fillColor('#1a1a2e').text(title.toUpperCase());
  doc.moveTo(50, doc.y + 2).lineTo(545, doc.y + 2).strokeColor('#ddd').stroke();
  doc.moveDown(0.3);
}

function field(doc: PDFKit.PDFDocument, label: string, value: string): void {
  doc.fontSize(9).font('Helvetica-Bold').fillColor('#666').text(label + ': ', { continued: true });
  doc.font('Helvetica').fillColor('#222').text(value);
}

