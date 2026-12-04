// MODEL ROUTER (LAN) — place a task, serve it where it was placed, and record the placement.
//
//   runPlacedTask({ kind, prompt, evidence })
//     1. read the hosts: a deep task re-probes a stale big host first (lan-hosts.ts); a voice task waits on
//        no probe at all;
//     2. placeTask() picks host + model + reason (lan-placement.ts, pure);
//     3. serve it: the edge through the EXISTING local path (runOllamaLocalReasoning, with its voice pin,
//        8 GB floor guard, load guard and heavy slot unchanged), a big host through lan-host-provider.ts with
//        the task's evidence attached;
//     4. audit it: every placement (served, refused, shed or failed) is written with the model, the host, the
//        kind and the reason. logger.audit always; the hash-chained ledger when the caller names its tenant.
//        Prompts, answers and host tokens are never recorded (a sha256 of the outbound prompt is).
//
// A big task whose host is down, too slow, or failing partway comes back not-ok with one plain operator
// line. It is never re-run on the edge model: a weak small-model answer posing as the deep one is
// exactly what this router exists to prevent. Nothing here reaches a cloud provider; the cloud overflow
// tiers stay where they were (reasoning-router.ts), behind their own gates.

import { createHash, randomUUID } from 'node:crypto';
import { runOllamaLocalReasoning } from '../ollama-local-provider.js';
import { heavyJobsDeferred } from '../memory-pressure-guardrail.js';
import { appendLedger } from '../../storage/ledger.js';
import { logger } from '../../utils/logging.js';
import {
  cachedLanHostStatuses, currentLanHostStatuses, lanOffloadSetting, loadLanHostRegistry, markLanHostUnreachable, readLanHostToken, verifyLanHosts,
  type LanHostConfig, type LanHostKind, type LanOffloadSource, type LanHostRole, type LanHostStatus, type LanProbeDeps, type RejectedLanHost,
} from './lan-hosts.js';
import { attachEvidence, runLanHostGeneration, type LanEvidenceItem } from './lan-host-provider.js';
import {
  bigHostFailedLine, isBigTaskKind, isPlacementTaskKind, payloadHeldLine, placeTask,
  type BigTaskKind, type Placement, type PlacementTaskKind,
} from './lan-placement.js';

export type { LanEvidenceItem } from './lan-host-provider.js';

export interface PlacementAuditContext { tenantId: string; userId: string }

export interface PlacedTaskInput {
  kind: PlacementTaskKind;
  prompt: string;
  /** Evidence the governance chain already cleared; attached to the prompt as fenced data. */
  evidence?: LanEvidenceItem[];
  system?: string;
  /** Short label for the audit record (e.g. 'decision-analysis'). */
  purpose?: string;
  timeoutMs?: number;
  maxTokens?: number;
  /** A model to prefer on the big host when it offers it. */
  preferredModel?: string;
  /** What the refusal line offers to do on this Mac instead. */
  edgeOffer?: string;
  audit?: PlacementAuditContext;
}

export type PlacementOutcome = 'served' | 'refused' | 'shed' | 'failed';

export interface PlacedTaskResult {
  ok: boolean;
  outcome: PlacementOutcome;
  placementId: string;
  kind: PlacementTaskKind;
  hostId: string | null;
  hostLabel: string | null;
  hostRole: LanHostRole | null;
  /** The model placement chose. */
  placedModel: string | null;
  /** The model that actually answered (the edge's guards may substitute a resident one); '' when none did. */
  model: string;
  response: string;
  reason: string;
  /** One plain line for the operator whenever the task did not run where it should have. */
  operatorLine: string | null;
  latencyMs: number;
  truncated?: boolean;
  error?: string;
}

/** What the audit trail holds for one placement. No prompt, no answer, no token. */
export interface PlacementRecord {
  placementId: string;
  at: string;
  kind: PlacementTaskKind;
  purpose: string;
  decision: Placement['decision'];
  outcome: PlacementOutcome;
  hostId: string | null;
  hostLabel: string | null;
  hostRole: LanHostRole | null;
  hostKind: LanHostKind | null;
  placedModel: string | null;
  servedModel: string | null;
  /** Which lane answered when the edge's own ladder escalated (reasoning-router tiers); 'lan' for a big host. */
  servedBy: string | null;
  reason: string;
  operatorLine: string | null;
  evidenceItems: number;
  promptSha256: string | null;
  latencyMs: number;
  error: string | null;
}

export interface PlacedTaskDeps {
  /** Edge generation (default: the existing local path). */
  edgeReasoner?: typeof runOllamaLocalReasoning;
  /** Probe seams (fetch / DNS lookup) for the reachability check before a big task. */
  probe?: LanProbeDeps;
  /** Generation fetch for big hosts (default: global fetch). */
  fetch?: typeof fetch;
  /** Host token reader (default: sealed storage). */
  token?: (hostId: string) => string;
  /** Mac memory pressure right now (default: the memory-pressure guardrail's heavy-job deferral). */
  memoryPressure?: () => boolean;
  env?: NodeJS.ProcessEnv;
}

/** Thrown by callers whose contract is "text or null" (decision-reasoner.ts) so the plain line reaches the operator. */
export class LanPlacementRefusedError extends Error {
  readonly code = 'LAN_PLACEMENT_REFUSED';
  constructor(readonly operatorLine: string) {
    super(operatorLine);
    this.name = 'LanPlacementRefusedError';
  }
}

// ── Audit ───────────────────────────────────────────────────────────────────────────────────────────

const RECENT_LIMIT = 50;
const recent: PlacementRecord[] = [];

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Write one placement: logger.audit always, the tenant's hash-chained ledger when `audit` names it. */
export function recordPlacement(record: PlacementRecord, audit?: PlacementAuditContext): void {
  recent.push(record);
  if (recent.length > RECENT_LIMIT) recent.splice(0, recent.length - RECENT_LIMIT);
  const where = record.hostLabel ? `${record.hostLabel} (${record.hostRole})` : 'no host';
  logger.audit('model-router-lan', `Placed ${record.kind} on ${where}, model ${record.servedModel || record.placedModel || 'none'}: ${record.outcome}`, record);
  if (!audit?.tenantId) return;
  try {
    appendLedger({
      tenantId: audit.tenantId,
      userId: audit.userId || 'system',
      recordType: 'ACTION',
      requestPayload: {
        kind: 'model_router.placement',
        origin: 'model-router-lan',
        placementId: record.placementId,
        taskKind: record.kind,
        purpose: record.purpose,
        decision: record.decision,
        hostId: record.hostId,
        hostLabel: record.hostLabel,
        hostRole: record.hostRole,
        hostKind: record.hostKind,
        placedModel: record.placedModel,
        reason: record.reason,
        evidenceItems: record.evidenceItems,
        promptSha256: record.promptSha256,
      },
      responsePayload: {
        status: record.outcome,
        servedModel: record.servedModel,
        servedBy: record.servedBy,
        latencyMs: record.latencyMs,
        operatorLine: record.operatorLine,
        error: record.error,
      },
    });
  } catch (error) {
    // The logger.audit line above already holds the placement; a ledger outage never fails the task.
    logger.warn('model-router-lan', 'Placement ledger append failed; the audit log line stands', { placementId: record.placementId, error: (error as Error)?.message });
  }
}

/** The most recent placements, newest last. */
export function recentPlacements(limit = 20): PlacementRecord[] {
  return recent.slice(-Math.max(1, limit));
}

// ── Placement + service ─────────────────────────────────────────────────────────────────────────────

function toRecord(result: PlacedTaskResult, placement: Placement, input: PlacedTaskInput, prompt: string, servedBy: string | null): PlacementRecord {
  return {
    placementId: result.placementId,
    at: new Date().toISOString(),
    kind: result.kind,
    purpose: input.purpose ?? 'unspecified',
    decision: placement.decision,
    outcome: result.outcome,
    hostId: result.hostId,
    hostLabel: result.hostLabel,
    hostRole: result.hostRole,
    hostKind: placement.host?.kind ?? null,
    placedModel: result.placedModel,
    servedModel: result.model || null,
    servedBy,
    reason: result.reason,
    operatorLine: result.operatorLine,
    evidenceItems: (input.evidence ?? []).filter((e) => e && String(e.text ?? '').trim()).length,
    promptSha256: prompt ? sha256(prompt) : null,
    latencyMs: result.latencyMs,
    error: result.error ?? null,
  };
}

/**
 * Place one task and serve it where it was placed. Never throws. A big task that no verified big host can
 * take returns ok:false with an operatorLine and is not run anywhere else.
 */
export async function runPlacedTask(input: PlacedTaskInput, deps: PlacedTaskDeps = {}): Promise<PlacedTaskResult> {
  const started = Date.now();
  const placementId = `plc-${randomUUID()}`;
  const env = deps.env ?? process.env;
  if (!isPlacementTaskKind(input.kind)) {
    return { ok: false, outcome: 'refused', placementId, kind: input.kind, hostId: null, hostLabel: null, hostRole: null, placedModel: null, model: '', response: '', reason: `unknown task kind "${String(input.kind)}"`, operatorLine: null, latencyMs: 0, error: 'unknown-task-kind' };
  }
  // A typed decision is scored, never generated: it is served by runtime/decide (decide()), so no prose can leak out.
  if (input.kind === 'decision') {
    return { ok: false, outcome: 'refused', placementId, kind: input.kind, hostId: null, hostLabel: null, hostRole: null, placedModel: null, model: '', response: '', reason: 'a typed decision is served by decide() (runtime/decide), not by generation', operatorLine: null, latencyMs: 0, error: 'use-decide' };
  }
  const big = isBigTaskKind(input.kind);
  const tokenOf = deps.token ?? readLanHostToken;
  const statuses = await currentLanHostStatuses({ refreshBig: big, deps: { fetch: deps.fetch, token: tokenOf, ...deps.probe }, env });
  const placement = placeTask({
    kind: input.kind,
    hosts: statuses,
    memoryPressure: (deps.memoryPressure ?? heavyJobsDeferred)(),
    preferredModel: input.preferredModel,
    edgeOffer: input.edgeOffer,
  });
  const prompt = attachEvidence(input.prompt, input.evidence);
  const head = {
    placementId, kind: input.kind,
    hostId: placement.host?.id ?? null, hostLabel: placement.host?.label ?? null, hostRole: placement.host?.role ?? null,
    placedModel: placement.model, reason: placement.reason,
  };
  let result: PlacedTaskResult;
  let servedBy: string | null = null;

  if (placement.decision !== 'place' || !placement.host) {
    result = { ...head, ok: false, outcome: placement.decision === 'shed' ? 'shed' : 'refused', model: '', response: '', operatorLine: placement.operatorLine, latencyMs: Date.now() - started };
  } else if (placement.host.role === 'edge') {
    // The edge is the existing local path, unchanged: its own guards may serve a resident model instead.
    const out = await (deps.edgeReasoner ?? runOllamaLocalReasoning)(prompt, { model: placement.model ?? undefined, timeoutMs: input.timeoutMs, maxTokens: input.maxTokens })
      .catch((error: unknown) => ({ ok: false, endpoint: '', model: placement.model ?? '', response: '', error: String((error as Error)?.message ?? error), completion: undefined }));
    const text = String(out?.response ?? '');
    const ok = !!out?.ok && text.trim().length > 0;
    servedBy = 'local';
    result = {
      ...head, ok, outcome: ok ? 'served' : 'failed', model: out?.model ?? '', response: ok ? text : '', operatorLine: null,
      latencyMs: Date.now() - started, ...(out?.completion === 'truncated' ? { truncated: true } : {}), ...(ok ? {} : { error: out?.error ?? 'empty answer from the edge model' }),
    };
  } else {
    const host = loadLanHostRegistry(env).hosts.find((h) => h.id === placement.host!.id);
    const kind = input.kind as BigTaskKind;
    if (!host) {
      result = { ...head, ok: false, outcome: 'refused', model: '', response: '', operatorLine: bigHostFailedLine(kind, placement.host.label, 'unreachable', input.edgeOffer), latencyMs: Date.now() - started, error: 'host left the registry before the task ran' };
    } else {
      const gen = await runLanHostGeneration(host, {
        model: placement.model ?? '',
        prompt,
        system: input.system,
        timeoutMs: input.timeoutMs,
        maxTokens: input.maxTokens,
        token: host.auth === 'sealed-token' ? tokenOf(host.id) : '',
        fetch: deps.fetch,
      });
      servedBy = 'lan';
      if (gen.ok) {
        result = { ...head, ok: true, outcome: 'served', model: gen.model, response: gen.response, operatorLine: null, latencyMs: Date.now() - started, ...(gen.truncated ? { truncated: true } : {}) };
      } else if (gen.held) {
        servedBy = null;
        result = { ...head, ok: false, outcome: 'refused', model: '', response: '', operatorLine: payloadHeldLine(kind, host.label, input.edgeOffer), latencyMs: Date.now() - started, error: gen.error };
      } else {
        // Gone since its last probe, too slow, or failing with a server error: remember it, so the next deep
        // task re-probes instead of trying it blind.
        if (gen.unreachable || (gen.httpStatus ?? 0) >= 500) markLanHostUnreachable(host, gen.error ?? 'failed mid-task');
        const how = gen.timedOut ? 'timeout' : gen.unreachable ? 'unreachable' : 'error';
        result = { ...head, ok: false, outcome: 'failed', model: gen.model, response: '', operatorLine: bigHostFailedLine(kind, host.label, how, input.edgeOffer), latencyMs: Date.now() - started, error: gen.error };
      }
    }
  }
  recordPlacement(toRecord(result, placement, input, prompt, servedBy), input.audit);
  return result;
}

/**
 * Record the placement of an EDGE task that was served by the reasoning ladder (reasoning-router.ts) rather
 * than by runPlacedTask. No network: the edge needs no probe, and the ladder already ran.
 */
export function recordEdgeLadderPlacement(input: {
  kind: PlacementTaskKind;
  purpose?: string;
  prompt: string;
  servedModel: string;
  servedBy: string;
  ok: boolean;
  latencyMs: number;
  error?: string;
  audit?: PlacementAuditContext;
}): void {
  const placement = placeTask({ kind: input.kind, hosts: cachedLanHostStatuses() });
  const escalated = input.servedBy !== 'local';
  recordPlacement({
    placementId: `plc-${randomUUID()}`,
    at: new Date().toISOString(),
    kind: input.kind,
    purpose: input.purpose ?? 'unspecified',
    decision: placement.decision,
    outcome: input.ok ? 'served' : 'failed',
    hostId: placement.host?.id ?? null,
    hostLabel: placement.host?.label ?? null,
    hostRole: placement.host?.role ?? null,
    hostKind: placement.host?.kind ?? null,
    placedModel: placement.model,
    servedModel: input.servedModel || null,
    servedBy: input.servedBy,
    reason: escalated ? `${placement.reason}; the local attempt fell short and the reasoning ladder's ${input.servedBy} tier answered` : placement.reason,
    operatorLine: null,
    evidenceItems: 0,
    promptSha256: input.prompt ? sha256(input.prompt) : null,
    latencyMs: input.latencyMs,
    error: input.error ?? null,
  }, input.audit);
}

// ── Status read ─────────────────────────────────────────────────────────────────────────────────────

export interface LanRouterStatus {
  /** The operator's switch: using other computers on the network is turned on. */
  enabled: boolean;
  /** Where the switch was read from (SOLOMON_LAN_OFFLOAD wins over the file; default is off). */
  enabledSource: LanOffloadSource;
  /** The switch is on and at least one big host is configured, so deep work is placed on the LAN. */
  engaged: boolean;
  /** Every configured big host, used or not (shown in Settings even while the switch is off). */
  configuredHosts: LanHostConfig[];
  /** Big hosts that answered their last probe. */
  verifiedBigHosts: string[];
  hosts: LanHostStatus[];
  rejected: RejectedLanHost[];
  recentPlacements: PlacementRecord[];
  checkedAt: string;
}

/** The operator's view: which hosts are configured, which are verified, what was refused and why, recent placements. */
export async function readLanRouterStatus(opts: { verify?: boolean; deps?: LanProbeDeps; env?: NodeJS.ProcessEnv } = {}): Promise<LanRouterStatus> {
  const env = opts.env ?? process.env;
  const { rejected, hosts: configured } = loadLanHostRegistry(env, { includeSwitchedOff: true });
  const setting = lanOffloadSetting(env);
  const hosts = opts.verify ? await verifyLanHosts(opts.deps, env) : cachedLanHostStatuses(env);
  return {
    enabled: setting.enabled,
    enabledSource: setting.source,
    engaged: hosts.some((h) => h.role === 'big'),
    configuredHosts: configured.filter((h) => h.role === 'big'),
    verifiedBigHosts: hosts.filter((h) => h.role === 'big' && h.reachable).map((h) => h.id),
    hosts,
    rejected,
    recentPlacements: recentPlacements(20),
    checkedAt: new Date().toISOString(),
  };
}

/** Tests only. */
export function __resetPlacementLog(): void { recent.length = 0; }
