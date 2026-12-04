import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import express from 'express';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { MissionActionLedgerRuntime, MISSION_ACTION_LEDGER_CONTRACT, type MissionActionKind, type MissionActionState } from '../runtime/mission-action-ledger-runtime.js';

// Mission Action Ledger API. Read the governed action trail, or record a
// governed action for audit. Recording NEVER executes the action — execution
// lives behind the connector/runtime governed path. Fails closed.
export const missionActionLedgerRouter = express.Router();
missionActionLedgerRouter.use(express.json({ limit: '1mb' }));

const runtime = new MissionActionLedgerRuntime();

// #127 tenant edge: resolve through the hardened bound resolver (guest 'primary' for the local owner).
// Returns null AFTER sending a 403 when a foreign/unknown tenant is named — the handler must stop, so a
// caller can never read or record another tenant's ledger via a body/query/header value (the old
// `x-tenant-id ?? query ?? body ?? primary` fallback silently honored any string).
function resolveTenant(req: express.Request, res: express.Response): string | null {
  try {
    return requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true, guestTenantId: LOCAL_PRIMARY_TENANT });
  } catch (error) {
    sendTenantAccessDenied(res, error);
    return null;
  }
}

const KINDS: MissionActionKind[] = ['connector-send', 'connector-apply', 'terminal-command', 'os-operate', 'deploy', 'codegen-write', 'titan-export', 'fabrication-plan'];
const STATES: MissionActionState[] = ['PROPOSED', 'APPROVED', 'EXECUTED', 'BLOCKED', 'FAILED', 'CONFIG_REQUIRED'];

missionActionLedgerRouter.get('/contract', (_req, res) => res.json({ ok: true, data: MISSION_ACTION_LEDGER_CONTRACT }));

missionActionLedgerRouter.post('/test/reset', (_req, res) => {
  if (process.env.NODE_ENV !== 'test') return res.status(403).json({ ok: false, error: 'TEST_ONLY' });
  runtime.resetForTests();
  res.json({ ok: true, data: { reset: true } });
});

missionActionLedgerRouter.get('/actions', (req, res) => {
  const tenantId = resolveTenant(req, res);
  if (tenantId === null) return;
  res.json({ ok: true, ...MISSION_ACTION_LEDGER_CONTRACT, data: { actions: runtime.list(tenantId), summary: runtime.summary(tenantId) } });
});

missionActionLedgerRouter.get('/summary', (req, res) => {
  const tenantId = resolveTenant(req, res);
  if (tenantId === null) return;
  res.json({ ok: true, ...MISSION_ACTION_LEDGER_CONTRACT, data: runtime.summary(tenantId) });
});

missionActionLedgerRouter.post('/actions', (req, res) => {
  const tenantId = resolveTenant(req, res);
  if (tenantId === null) return;
  const kind = KINDS.includes(req.body?.kind) ? (req.body.kind as MissionActionKind) : null;
  const state = STATES.includes(req.body?.state) ? (req.body.state as MissionActionState) : 'PROPOSED';
  if (!kind) {
    return res.status(400).json({ ok: false, error: 'MISSION_ACTION_KIND_REQUIRED', noAutoExecution: true, allowedKinds: KINDS });
  }
  // Recording is not execution. The runtime fails closed if a confirmed state
  // is requested without operatorConfirmed.
  const record = runtime.record({
    tenantId,
    kind,
    adapterId: typeof req.body?.adapterId === 'string' ? req.body.adapterId : null,
    naturalLanguageRequest: String(req.body?.naturalLanguageRequest ?? req.body?.command ?? ''),
    state,
    operatorConfirmed: req.body?.operatorConfirmed === true,
    result: ['EXECUTED_OK', 'EXECUTED_FAILED', 'BLOCKED'].includes(req.body?.result) ? req.body.result : null,
    secretReference: typeof req.body?.secretReference === 'string' ? req.body.secretReference : null,
    reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
  });
  res.status(201).json({ ok: true, ...MISSION_ACTION_LEDGER_CONTRACT, data: { action: record } });
});
