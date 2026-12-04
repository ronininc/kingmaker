import { Router, Request, Response } from 'express';
import { readFileSync } from 'fs';
import { getCertificate } from '../storage/certificates.js';
import { logger } from '../utils/logging.js';

export const certificatesRouter = Router();

function getTenantId(req: Request): string | null {
  return (req.headers['x-tenant-id'] as string) || (req.query.tenantId as string) || null;
}

// GET /api/certificates/:decisionId/json
certificatesRouter.get('/:decisionId/json', (req: Request, res: Response) => {
  const tenantId = getTenantId(req);
  if (!tenantId) return res.status(400).json({ error: 'tenantId required' });

  const cert = getCertificate(req.params.decisionId, tenantId);
  if (!cert) return res.status(404).json({ error: 'Certificate not found' });

  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="solomon-cert-${req.params.decisionId}.json"`);
  return res.status(200).send(cert.jsonPayload);
});

// GET /api/certificates/:decisionId/csv
certificatesRouter.get('/:decisionId/csv', (req: Request, res: Response) => {
  const tenantId = getTenantId(req);
  if (!tenantId) return res.status(400).json({ error: 'tenantId required' });

  const cert = getCertificate(req.params.decisionId, tenantId);
  if (!cert) return res.status(404).json({ error: 'Certificate not found' });

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="solomon-cert-${req.params.decisionId}.csv"`);
  return res.status(200).send(cert.csvPayload);
});

// GET /api/certificates/:decisionId/pdf
certificatesRouter.get('/:decisionId/pdf', (req: Request, res: Response) => {
  const tenantId = getTenantId(req);
  if (!tenantId) return res.status(400).json({ error: 'tenantId required' });

  const cert = getCertificate(req.params.decisionId, tenantId);
  if (!cert) return res.status(404).json({ error: 'Certificate not found' });
  if (!cert.pdfPath) return res.status(404).json({ error: 'PDF not generated for this certificate' });

  try {
    const pdf = readFileSync(cert.pdfPath);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="solomon-cert-${req.params.decisionId}.pdf"`);
    return res.status(200).send(pdf);
  } catch {
    logger.error('route:certificates', 'PDF file not found on disk', { path: cert.pdfPath });
    return res.status(404).json({ error: 'PDF file not available' });
  }
});

