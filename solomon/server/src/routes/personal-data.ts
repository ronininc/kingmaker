import { Router, Request, Response } from 'express';
import { createSystemConnectorAdapter } from '../providers/system-connectors.js';
import { assertTenantExists } from '../storage/tenants.js';
import {
  verifyPersonalDataChain,
} from '../storage/personal-data.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { assertTokenOnlyPaymentPayload } from '../runtime/payment-account-data-boundary.js';

export const personalDataRouter = Router();

async function getPersonalDataConnector() {
  return createSystemConnectorAdapter('personal-data-server', {
    id: 'personal-data-server-internal',
    label: 'Personal Data Server',
  });
}

personalDataRouter.get('/summary', (req: Request, res: Response) => {
  void (async () => {
    try {
      const tenantId = typeof req.query.tenantId === 'string' ? req.query.tenantId.trim() : '';
      const userId = typeof req.query.userId === 'string' ? req.query.userId.trim() : '';
      if (!tenantId) {
        return res.status(400).json({ ok: false, message: 'tenantId query parameter is required' });
      }

      assertTenantExists(tenantId);
      const connector = await getPersonalDataConnector();
      const result = await connector.execute({
        intent: 'lookup',
        capability: 'analytics_query',
        payload: { tenantId, subjectUserId: userId || undefined, limit: 25 },
        requireStructuredJson: false,
        requireToolCalling: false,
        allowImageInput: false,
        allowStreaming: false,
      });
      const summary = result.normalized.normalizedPayload as {
        tenantId: string;
        subjectUserId: string;
        totalRecords: number;
        latestIngestionAt?: string;
        sourceLabels: string[];
        schemaNames: string[];
        recentRecords: Array<Record<string, unknown>>;
      };
      assertTokenOnlyPaymentPayload({ tenantId, surface: 'personal-data-summary', payload: summary, actorId: 'personal-data-server' });
      const dataTypes = [...new Set(summary.recentRecords.flatMap((record) =>
        Object.values(record).map((value) => value === null ? 'null' : typeof value),
      ))];

      return res.json({
        ok: true,
        data: {
          tenantId: summary.tenantId,
          subjectUserId: summary.subjectUserId,
          recordCount: summary.totalRecords,
          dataTypes,
          lastUpdated: summary.latestIngestionAt ?? null,
          sourceLabels: summary.sourceLabels,
          schemaNames: summary.schemaNames,
          exampleEntries: summary.recentRecords,
        },
      });
    } catch (error) {
      const normalized = normalizeDeterministicError(error);
      return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
    }
  })();
});

personalDataRouter.get('/', (req: Request, res: Response) => {
  void (async () => {
    try {
      const tenantId = typeof req.query.tenantId === 'string' ? req.query.tenantId.trim() : '';
      const userId = typeof req.query.userId === 'string' ? req.query.userId.trim() : '';
      if (!tenantId) {
        return res.status(400).json({ ok: false, message: 'tenantId query parameter is required' });
      }

      assertTenantExists(tenantId);
      const connector = await getPersonalDataConnector();
      const result = await connector.execute({
        intent: 'lookup',
        capability: 'retrieval',
        payload: { tenantId, subjectUserId: userId || undefined, limit: 25 },
        requireStructuredJson: false,
        requireToolCalling: false,
        allowImageInput: false,
        allowStreaming: false,
      });
      const summary = result.normalized.normalizedPayload as Record<string, unknown>;
      assertTokenOnlyPaymentPayload({ tenantId, surface: 'personal-data-read', payload: summary, actorId: 'personal-data-server' });
      const chain = verifyPersonalDataChain(tenantId);

      return res.json({
        ok: true,
        data: {
          ...summary,
          chainValid: chain.valid,
          chainBrokenAt: chain.brokenAt,
        },
      });
    } catch (error) {
      const normalized = normalizeDeterministicError(error);
      return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
    }
  })();
});

personalDataRouter.post('/ingest', (req: Request, res: Response) => {
  void (async () => {
    try {
      const body = req.body as {
        tenantId?: string;
        subjectUserId?: string;
        sourceLabel?: string;
        schemaName?: string;
        format?: 'json' | 'csv';
        payload?: unknown;
      };

      const tenantId = typeof body.tenantId === 'string' ? body.tenantId.trim() : '';
      if (!tenantId) {
        return res.status(400).json({ ok: false, message: 'tenantId is required' });
      }

      assertTenantExists(tenantId);
      assertTokenOnlyPaymentPayload({ tenantId, surface: 'personal-data-ingest', payload: body.payload, actorId: 'personal-data-server' });
      const parser = createSystemConnectorAdapter('file-ingest', {
        id: 'file-ingest-internal',
        label: 'Structured File Ingest',
      });
      const parsed = await parser.execute({
        intent: 'ingest',
        capability: 'file_parse',
        payload: {
          format: body.format ?? 'json',
          payload: body.payload,
        },
        requireStructuredJson: false,
        requireToolCalling: false,
        allowImageInput: false,
        allowStreaming: false,
      });

      const connector = await getPersonalDataConnector();
      assertTokenOnlyPaymentPayload({ tenantId, surface: 'personal-data-parsed-ingest', payload: parsed.normalized.normalizedPayload, actorId: 'personal-data-server' });
      const ingestResult = await connector.execute({
        intent: 'ingest',
        capability: 'record_write',
        payload: {
          tenantId,
          subjectUserId: typeof body.subjectUserId === 'string' ? body.subjectUserId.trim() : '',
          sourceLabel: body.sourceLabel ?? '',
          schemaName: body.schemaName,
          format: body.format ?? 'json',
          payload: {
            records: (parsed.normalized.normalizedPayload as { records: unknown[] }).records,
          },
        },
        requireStructuredJson: false,
        requireToolCalling: false,
        allowImageInput: false,
        allowStreaming: false,
      });

      const summaryConnector = await getPersonalDataConnector();
      const summaryResult = await summaryConnector.execute({
        intent: 'lookup',
        capability: 'analytics_query',
        payload: {
          tenantId,
          subjectUserId: typeof body.subjectUserId === 'string' ? body.subjectUserId.trim() || undefined : undefined,
          limit: 25,
        },
        requireStructuredJson: false,
        requireToolCalling: false,
        allowImageInput: false,
        allowStreaming: false,
      });
      const summary = summaryResult.normalized.normalizedPayload as { totalRecords: number; latestIngestionAt?: string };

      return res.status(200).json({
        ok: true,
        data: {
          ...(ingestResult.normalized.normalizedPayload as Record<string, unknown>),
          totalRecords: summary.totalRecords,
          latestIngestionAt: summary.latestIngestionAt,
        },
      });
    } catch (error) {
      const normalized = normalizeDeterministicError(error);
      return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
    }
  })();
});
