// Connector capability readiness route — server truth for the UI.
//
// The UI must consume THIS endpoint for per-capability readiness, never infer
// readiness from configuration. Every snapshot here is produced by the
// capability-readiness state machine, which cannot report a live-verified state
// for a fixture and cannot report READY for a merely-configured capability.
//
// The registered capabilities below are genuinely probe-backed:
//   - local.evidence.read  : reads a file that must exist (hermetic, live)
//   - local.evidence.write : write path stays gated until a governed dry-run
//                            actually writes+deletes a temp file (hermetic, live)
//   - github.read          : REAL GET api.github.com/user with a vaulted token;
//                            no token => NOT_CONFIGURED, bad token => BLOCKED(auth)
//   - google.workspace.read: REAL Gmail profile call with a vaulted OAuth grant;
//                            no grant => NOT_CONFIGURED (connect via OAuth flow)
//   - saas.stripe.read     : REAL GET api.stripe.com/v1/account with a vaulted key
//   - saas.stripe.write    : same auth proven, write path stays WRITE_GATED_UNPROVEN
//   - clover.menu.read     : REAL GET {base}/v3/merchants/{id}/items with a vaulted
//                            token+merchant id; env resolved fail-closed (sandbox/prod)
//   - ollama.reasoning.read: a REAL transport probe against local Ollama; its
//                            outcome is honest (may be ERROR when Ollama is down)

import { isSeatConfigured, probeSeat } from '../runtime/ronin-seats.js';
import express, { Router } from 'express';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  type CapabilityDescriptor,
  type CapabilityReadinessSnapshot,
  type ProbeOutcome,
  deriveCapabilityReadiness,
  probeCapabilityReadiness,
  recordCapabilityReadiness,
  listCapabilityReadiness,
  summarizeCapabilityReadiness,
  resetCapabilityReadinessStore,
  resetConnectorBreakers,
} from '../connectors/capability-readiness.js';
import { getOllamaLocalProviderStatus } from '../runtime/ollama-local-provider.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { requireRoles } from '../runtime/account-auth.js';
import { setKeyHandoffProbe } from '../runtime/api-key-handoff.js';
import {
  isGithubConfigured,
  isStripeConfigured,
  isGoogleWorkspaceConfigured,
  isGoogleServiceConfigured,
  isCloverConfigured,
  isRoninCrmConfiguredFor,
  probeGithubRead,
  probeRoninCrmRead,
  probeStripeRead,
  probeStripeWrite,
  probeGoogleWorkspaceRead,
  probeGoogleServiceRead,
  probeCloverMenuRead,
  storeGithubCredential,
  storeStripeCredential,
  storeCloverCredential,
} from '../connectors/live-capability-probes.js';

export const connectorCapabilityReadinessRouter = Router();

const truth = {
  configurationIsNotReadiness: true,
  mockNeverLiveVerified: true,
  writeAlwaysGated: true,
  noFakeReadiness: true,
  serverTruthOnly: true,
};

const tenant = (req: express.Request): string => String(req.res?.locals.connectorTenantId ?? '');

function safeAsync<T>(res: express.Response, fn: () => Promise<T>) {
  return fn()
    .then((data) => res.json({ ok: true, ...truth, data }))
    .catch((error) =>
      res.status(400).json({
        ok: false,
        ...truth,
        error: error instanceof Error ? error.message : 'CAPABILITY_READINESS_FAILED',
      }),
    );
}

function safe<T>(res: express.Response, fn: () => T) {
  try {
    res.json({ ok: true, ...truth, data: fn() });
  } catch (error) {
    res.status(400).json({
      ok: false,
      ...truth,
      error: error instanceof Error ? error.message : 'CAPABILITY_READINESS_FAILED',
    });
  }
}

interface RegisteredCapability {
  descriptor: (tenantId: string) => CapabilityDescriptor;
  /**
   * Live configured-state check against the governed vault. For live connectors
   * this is a real vault lookup, never a static `true` — configuration is not
   * readiness, but "no credential sealed" must still read as NOT_CONFIGURED.
   */
  configured: (tenantId: string) => boolean;
  /** Live probe. `governedDryRun` proves a write path when requested. */
  probe: (governedDryRun: boolean, tenantId: string) => Promise<ProbeOutcome>;
  /**
   * Optional per-capability probe timeout. Live external probes (GitHub, Stripe,
   * Google) need more than the 1.5s default meant for hermetic local checks.
   */
  timeoutMs?: number;
}

// A file the server tree always ships with — a real, hermetic read target.
const READ_TARGET = path.resolve(process.cwd(), 'package.json');
const WRITE_DIR = process.env.SOLOMON_DATA_DIR
  ? path.resolve(process.env.SOLOMON_DATA_DIR)
  : path.join(os.tmpdir(), 'solomon-capability-readiness');

// Kingmaker's three seats — REAL, read-only probes: configured := the seat's own token is sealed in its own vault slot;
// a probe only reads (it never approves, docks or sends a heartbeat).
const KINGMAKER_SEAT_CAPABILITIES: Record<string, RegisteredCapability> = {
  // Kingmaker's approver seat (runtime/ronin-seats.ts) — REAL, read-only: configured := its own token is sealed in its
  // own vault slot; the probe only reads (it never approves, docks or sends a heartbeat).
  'ronin.approver.read': {
    descriptor: (tenantId) => ({ connectorId: 'ronin-approver', capabilityId: 'ronin.approver.read', kind: 'read', lane: 'live', adapterVersion: 'ronin-crm-mcp@approver', tenantId, ttlMs: 300_000 }),
    configured: (tenantId) => isSeatConfigured('approver', tenantId),
    probe: (_governedDryRun, tenantId) => probeSeat('approver', tenantId),
    timeoutMs: 12_000,
  },
  // Kingmaker's seeker seat (runtime/ronin-seats.ts) — REAL, read-only: configured := its own token is sealed in its
  // own vault slot; the probe only reads (it never approves, docks or sends a heartbeat).
  'ronin.seeker.read': {
    descriptor: (tenantId) => ({ connectorId: 'ronin-seeker', capabilityId: 'ronin.seeker.read', kind: 'read', lane: 'live', adapterVersion: 'ronin-crm@seeker', tenantId, ttlMs: 300_000 }),
    configured: (tenantId) => isSeatConfigured('seeker', tenantId),
    probe: (_governedDryRun, tenantId) => probeSeat('seeker', tenantId),
    timeoutMs: 12_000,
  },
  // Kingmaker's local seat (runtime/ronin-seats.ts) — REAL, read-only: configured := its own token is sealed in its
  // own vault slot; the probe only reads (it never approves, docks or sends a heartbeat).
  'ronin.local.capital': {
    descriptor: (tenantId) => ({ connectorId: 'ronin-local', capabilityId: 'ronin.local.capital', kind: 'read', lane: 'live', adapterVersion: 'ronin-crm-mcp@capital', tenantId, ttlMs: 300_000 }),
    configured: (tenantId) => isSeatConfigured('local', tenantId),
    probe: (_governedDryRun, tenantId) => probeSeat('local', tenantId),
    timeoutMs: 12_000,
  },
};

const REGISTRY: Record<string, RegisteredCapability> = {
  'local.evidence.read': {
    descriptor: (tenantId) => ({
      connectorId: 'local-evidence',
      capabilityId: 'local.evidence.read',
      kind: 'read',
      lane: 'live',
      adapterVersion: 'local-evidence@1.0.0',
      tenantId,
      ttlMs: 60_000,
    }),
    configured: () => true,
    probe: async () => {
      const started = Date.now();
      await fs.access(READ_TARGET);
      const stat = await fs.stat(READ_TARGET);
      return {
        verdict: stat.size > 0 ? 'ok' : 'degraded',
        latencyMs: Date.now() - started,
        dimension: 'transport',
        scopesVerified: ['fs.read'],
      };
    },
  },
  'local.evidence.write': {
    descriptor: (tenantId) => ({
      connectorId: 'local-evidence',
      capabilityId: 'local.evidence.write',
      kind: 'write',
      lane: 'live',
      adapterVersion: 'local-evidence@1.0.0',
      tenantId,
      ttlMs: 60_000,
    }),
    configured: () => true,
    probe: async (governedDryRun: boolean) => {
      const started = Date.now();
      // Transport/auth is always exercised; the WRITE PATH is only proven when a
      // governed dry-run is explicitly requested. Without it, the capability
      // stays WRITE_GATED_UNPROVEN even though the connector is reachable.
      if (!governedDryRun) {
        return { verdict: 'ok', latencyMs: Date.now() - started, dimension: 'transport', writeProven: false };
      }
      await fs.mkdir(WRITE_DIR, { recursive: true });
      const probeFile = path.join(WRITE_DIR, `dryrun-${process.pid}-${started}.tmp`);
      await fs.writeFile(probeFile, 'governed-dry-run');
      await fs.rm(probeFile, { force: true });
      return {
        verdict: 'ok',
        latencyMs: Date.now() - started,
        dimension: 'transport',
        writeProven: true,
        scopesVerified: ['fs.write'],
      };
    },
  },
  // GitHub read — REAL. configured := a GitHub token is sealed in the governed
  // vault; the probe makes a live GET https://api.github.com/user with it. No
  // token → NOT_CONFIGURED (awaiting a credential). Invalid token → BLOCKED(auth).
  'github.read': {
    descriptor: (tenantId) => ({
      connectorId: 'github',
      capabilityId: 'github.read',
      kind: 'read',
      lane: 'live',
      adapterVersion: 'github-api@2022-11-28',
      tenantId,
      ttlMs: 300_000,
    }),
    configured: (tenantId) => isGithubConfigured(tenantId),
    probe: (_governedDryRun, tenantId) => probeGithubRead(tenantId),
    timeoutMs: 8_000,
  },
  // Ronin CRM read — REAL. configured := the owner tenant has a Solomon CRM token sealed
  // in the vault (the key handoff: "connect my CRM"); the probe runs one MCP
  // situation_report (aggregate counts, no contact data) against ronininc.org/mcp/solomon.
  'ronin.crm.read': {
    descriptor: (tenantId) => ({
      connectorId: 'ronin-crm',
      capabilityId: 'ronin.crm.read',
      kind: 'read',
      lane: 'live',
      adapterVersion: 'ronin-crm-mcp@solomon',
      tenantId,
      ttlMs: 300_000,
    }),
    configured: (tenantId) => isRoninCrmConfiguredFor(tenantId),
    probe: (_governedDryRun, tenantId) => probeRoninCrmRead(tenantId),
    timeoutMs: 12_000,
  },
  // Kingmaker's seats on the operator's CRM (runtime/ronin-seats.ts): listed only when Kingmaker launched this core
  // (SOLOMON_KINGMAKER_SEATS=1), so a plain TSS install does not show three Kingmaker-only connectors to set up.
  ...(process.env.SOLOMON_KINGMAKER_SEATS === '1' ? KINGMAKER_SEAT_CAPABILITIES : {}),
  // Clover menu read — REAL. configured := a Clover credential (API token +
  // merchant id + environment) is sealed in the vault; the probe calls
  // GET {base}/v3/merchants/{merchantId}/items with it, against the fail-closed
  // sandbox/production host resolved from the sealed environment.
  'clover.menu.read': {
    descriptor: (tenantId) => ({
      connectorId: 'clover',
      capabilityId: 'clover.menu.read',
      kind: 'read',
      lane: 'live',
      adapterVersion: 'clover-api@v3',
      tenantId,
      ttlMs: 300_000,
    }),
    configured: (tenantId) => isCloverConfigured(tenantId),
    probe: (_governedDryRun, tenantId) => probeCloverMenuRead(tenantId),
    timeoutMs: 8_000,
  },
  // Google Workspace read — REAL. configured := a validated OAuth grant with the
  // required read scopes is vaulted (getGoogleWorkspaceVaultStatus); the probe
  // reads a live auto-refreshing access token and calls the Gmail profile API.
  // Connect via the OAuth flow at /api/connector-orchestration/oauth.
  'google.workspace.read': {
    descriptor: (tenantId) => ({
      connectorId: 'google-workspace',
      capabilityId: 'google.workspace.read',
      kind: 'read',
      lane: 'live',
      adapterVersion: 'gmail-oauth@v1',
      tenantId,
      ttlMs: 300_000,
    }),
    configured: (tenantId) => isGoogleWorkspaceConfigured(tenantId),
    probe: (_governedDryRun, tenantId) => probeGoogleWorkspaceRead(tenantId),
    timeoutMs: 10_000,
  },
  ...Object.fromEntries((['google_drive', 'google_calendar'] as const).map(serviceId => {
    const capabilityId = serviceId === 'google_drive' ? 'google.drive.read' : 'google.calendar.read';
    return [capabilityId, {
      descriptor: (tenantId: string) => ({ connectorId: serviceId, capabilityId, kind: 'read' as const, lane: 'live' as const,
        adapterVersion: 'google-read@v1', tenantId, ttlMs: 300_000 }),
      configured: (tenantId: string) => isGoogleServiceConfigured(tenantId, serviceId),
      probe: (_governedDryRun: boolean, tenantId: string) => probeGoogleServiceRead(tenantId, serviceId),
      timeoutMs: 10_000,
    }];
  })),
  // Stripe read — REAL. configured := a Stripe secret key is sealed in the vault;
  // the probe calls GET https://api.stripe.com/v1/account with it.
  'saas.stripe.read': {
    descriptor: (tenantId) => ({
      connectorId: 'stripe',
      capabilityId: 'saas.stripe.read',
      kind: 'read',
      lane: 'live',
      adapterVersion: 'stripe-api@2024-06-20',
      tenantId,
      ttlMs: 120_000,
    }),
    configured: (tenantId) => isStripeConfigured(tenantId),
    probe: (_governedDryRun, tenantId) => probeStripeRead(tenantId),
    timeoutMs: 8_000,
  },
  // Stripe write — REAL auth, gated write. The same account read proves
  // transport/auth; the write path stays WRITE_GATED_UNPROVEN (Solomon never
  // executes a real Stripe write to "prove" readiness).
  'saas.stripe.write': {
    descriptor: (tenantId) => ({
      connectorId: 'stripe',
      capabilityId: 'saas.stripe.write',
      kind: 'write',
      lane: 'live',
      adapterVersion: 'stripe-api@2024-06-20',
      tenantId,
      ttlMs: 120_000,
    }),
    configured: (tenantId) => isStripeConfigured(tenantId),
    probe: (governedDryRun, tenantId) => probeStripeWrite(tenantId, governedDryRun),
    timeoutMs: 8_000,
  },
  'ollama.reasoning.read': {
    descriptor: (tenantId) => ({
      connectorId: 'ollama-local',
      capabilityId: 'ollama.reasoning.read',
      kind: 'read',
      lane: 'live',
      adapterVersion: 'ollama-local@1',
      tenantId,
      ttlMs: 15_000,
    }),
    configured: () => true,
    probe: async () => {
      const started = Date.now();
      const status = await getOllamaLocalProviderStatus({ timeoutMs: 4000 });
      if (status.ok) {
        return { verdict: 'ok', latencyMs: Date.now() - started, dimension: 'transport', scopesVerified: status.models.slice(0, 3) };
      }
      return {
        verdict: 'error',
        latencyMs: Date.now() - started,
        dimension: 'transport',
        error: status.error ?? 'Ollama local provider unavailable',
      };
    },
  },
};

/**
 * Probe one registered capability live and record the snapshot — the same path
 * POST /probe takes, shared with the API-key handoff's "connect and test" step so
 * a handoff result and the readiness panel can never disagree.
 */
export async function probeAndRecordCapability(tenantId: string, capabilityId: string, governedDryRun = false) {
  const reg = REGISTRY[capabilityId];
  if (!reg) throw new Error(`Unknown capability: ${capabilityId}`);
  const snapshot = await probeCapabilityReadiness(
    reg.descriptor(tenantId),
    reg.configured(tenantId),
    () => reg.probe(governedDryRun, tenantId),
    { timeoutMs: reg.timeoutMs },
  );
  return recordCapabilityReadiness(snapshot);
}

setKeyHandoffProbe(async (tenantId, capabilityId) => {
  const snapshot = await probeAndRecordCapability(tenantId, capabilityId);
  return { state: snapshot.state, dimension: snapshot.dimension, error: snapshot.error };
});

/** Pre-probe view: what each capability reports BEFORE any live probe runs. */
function preProbeSnapshot(tenantId: string, capabilityId: string) {
  const reg = REGISTRY[capabilityId];
  return deriveCapabilityReadiness({ descriptor: reg.descriptor(tenantId), configured: reg.configured(tenantId) });
}

/**
 * Every registered capability as it stands right now, read-only (no probe runs): the latest recorded probe while
 * the capability is still configured, otherwise the pre-probe truth (a credential removed since the last probe
 * reads NOT_CONFIGURED again). The conversation's connector-status lane answers from this
 * (runtime/connector-status-report.ts), so a spoken answer and this panel read the same registry.
 */
export function listConnectorCapabilityReadiness(tenantId: string): CapabilityReadinessSnapshot[] {
  const recorded = new Map(listCapabilityReadiness(tenantId).map((s) => [s.capabilityId, s]));
  return Object.keys(REGISTRY).map((id) => {
    const pre = preProbeSnapshot(tenantId, id);
    const last = recorded.get(id);
    return pre.configured && last?.configured ? last : pre;
  });
}

connectorCapabilityReadinessRouter.get('/contract', (_req, res) =>
  safe(res, () => ({
    ...truth,
    states: [
      'NOT_CONFIGURED', 'CONFIGURED_UNVERIFIED', 'VERIFYING', 'VERIFIED_READ',
      'WRITE_GATED_UNPROVEN', 'VERIFIED_WRITE_GATED', 'STALE', 'DEGRADED',
      'BLOCKED', 'ERROR', 'DEMO_FIXTURE',
    ],
    capabilities: Object.keys(REGISTRY),
  })),
);

// Pre-probe truth: configured => CONFIGURED_UNVERIFIED, mock => DEMO_FIXTURE,
// unconfigured => NOT_CONFIGURED. Demonstrates the "configuration is not
// readiness" invariant through the wire.
connectorCapabilityReadinessRouter.use((req, res, next) => {
  try {
    const bound = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    // Reject conflicting selectors too; a body must not shadow a hostile header or query.
    for (const requested of [req.header('x-tenant-id'), req.query.tenantId, req.body?.tenantId]) {
      if (requested !== undefined && String(requested).trim() !== bound) {
        return res.status(403).json({ ok: false, error: 'TENANT_ACCESS_DENIED' });
      }
    }
    res.locals.connectorTenantId = bound;
    next();
  } catch (error) { if (!sendTenantAccessDenied(res, error)) next(error); }
});

connectorCapabilityReadinessRouter.get('/capabilities', (req, res) =>
  safe(res, () => Object.keys(REGISTRY).map((id) => preProbeSnapshot(tenant(req), id))),
);

connectorCapabilityReadinessRouter.get('/snapshot', (req, res) =>
  safe(res, () => summarizeCapabilityReadiness(tenant(req))),
);

connectorCapabilityReadinessRouter.post('/probe', (req, res) =>
  safeAsync(res, async () => {
    const capabilityId = String(req.body?.capabilityId ?? '');
    const reg = REGISTRY[capabilityId];
    if (!reg) throw new Error(`Unknown capability: ${capabilityId}`);
    return probeAndRecordCapability(tenant(req), capabilityId, req.body?.governedDryRun === true);
  }),
);

// Seal a single-secret credential (GitHub token / Stripe key) for a live
// capability, then return the pre-probe snapshot — now CONFIGURED_UNVERIFIED.
// Configuration is still NOT readiness: the operator probes to verify. Google
// Workspace is OAuth, not a single secret, so it is routed to the OAuth flow.
connectorCapabilityReadinessRouter.post('/credential', requireRoles(['ROOT']), (req, res) =>
  safe(res, () => {
    if (req.body?.operatorConfirmed !== true) throw new Error('OPERATOR_CONFIRMATION_REQUIRED');
    const tenantId = tenant(req);
    const capabilityId = String(req.body?.capabilityId ?? '');
    const secret = String(req.body?.secret ?? '');
    if (capabilityId === 'github.read') {
      storeGithubCredential({ tenantId, token: secret, actorId: 'connector-operator' });
    } else if (capabilityId === 'saas.stripe.read' || capabilityId === 'saas.stripe.write') {
      storeStripeCredential({ tenantId, apiKey: secret, actorId: 'connector-operator' });
    } else if (capabilityId === 'clover.menu.read') {
      storeCloverCredential({
        tenantId,
        apiToken: secret,
        merchantId: String(req.body?.merchantId ?? ''),
        environment: String(req.body?.environment ?? ''),
        actorId: 'connector-operator',
      });
    } else {
      throw new Error(
        `Capability "${capabilityId || '(none)'}" does not accept a single-secret credential here. ` +
          'Google Workspace uses the OAuth flow at /api/connector-orchestration/oauth.',
      );
    }
    return { stored: true, clearTextReturned: false, snapshot: preProbeSnapshot(tenantId, capabilityId) };
  }),
);

connectorCapabilityReadinessRouter.post('/test/reset', requireRoles(['ROOT']), (_req, res, next) => {
  if (process.env.NODE_ENV !== 'test') return res.status(404).json({ ok: false, error: 'NOT_FOUND' });
  next();
}, (_req, res) =>
  safe(res, () => {
    resetCapabilityReadinessStore();
    resetConnectorBreakers();
    return { reset: true };
  }),
);

// Named export list for symmetry with other routers' consumption sites.
export const CAPABILITY_READINESS_ROUTE = '/api/connector-capability-readiness';
