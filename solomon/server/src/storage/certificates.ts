import { getDb, withFailClosed } from './db.js';
import { certId } from '../utils/ids.js';
import { logger } from '../utils/logging.js';

export interface CertificateRecord {
  id: string;
  decisionId: string;
  tenantId: string;
  jsonPayload: string;
  csvPayload: string;
  pdfPath: string | null;
  createdAt: string;
}

export function storeCertificate(params: {
  decisionId: string;
  tenantId: string;
  jsonPayload: string;
  csvPayload: string;
  pdfPath?: string;
}): CertificateRecord {
  return withFailClosed('storeCertificate', () => {
    const db = getDb();
    const id = certId();
    const createdAt = new Date().toISOString();

    db.prepare(`
      INSERT OR REPLACE INTO certificates
        (id, decisionId, tenantId, jsonPayload, csvPayload, pdfPath, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, params.decisionId, params.tenantId, params.jsonPayload, params.csvPayload, params.pdfPath ?? null, createdAt);

    logger.audit('certificates', 'Certificate stored', { id, decisionId: params.decisionId });
    return getCertificate(params.decisionId, params.tenantId)!;
  });
}

export function getCertificate(decisionId: string, tenantId: string): CertificateRecord | null {
  const db = getDb();
  const row = db.prepare(`SELECT * FROM certificates WHERE decisionId = ? AND tenantId = ?`)
    .get(decisionId, tenantId) as CertificateRecord | undefined;
  return row ?? null;
}

