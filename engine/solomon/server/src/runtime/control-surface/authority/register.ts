// REGISTER THE AUTHORITY SPINE (WP1). One call wires the process-wide control-surface authority into the
// shared registry: CS_KEYS.principal (PrincipalVerifier), .effect (EffectModel), .broker (ActionBroker),
// .gate (ToolGate) and .events (ControlEventBus). It then runs the boot expiry (nothing PENDING survives a
// restart) and registers the built-in continuations 'comms-release', 'pursue', 'capability-activation',
// 'bot-orders', 'station-tap' and 'file-cleanup' (lazily imported, so booting the spine never loads the comms
// watchers or the route-dispatch graph).
//
// Other packages register their own continuations against the registered broker: 'agent' (WP2),
// 'mac-control' (WP3), 'mcp-add-stdio' (WP4).

import {
  CS_KEYS, registerControlService,
  type ContinuationResult, type ActionProposal, type Principal, type ToolProvider,
} from '../contracts.js';
import type { AutonomyGraduationRuntime } from '../../autonomy-graduation-runtime.js';
import type { AuthenticatedSession } from '../../../storage/auth-accounts.js';
import { logger } from '../../../utils/logging.js';
import { createAutonomyBridge } from './autonomy-bridge.js';
import { createActionBroker, type DefaultActionBroker } from './broker.js';
import { createControlAudit, type ControlAudit, type LedgerAppend } from './control-audit.js';
import { createEffectModel, type DefaultEffectModel } from './effect-model.js';
import { createControlEventBus, type InProcessControlEventBus } from './event-bus.js';
import { createPrincipalVerifier, type DefaultPrincipalVerifier } from './principal-verifier.js';
import { ProposalStore } from './proposal-store.js';
import { TenantRateLimiter } from './rate-limit.js';
import { createToolGate, type DefaultToolGate } from './tool-gate.js';

export { localProcessMutationGuard } from './local-guard.js';

export interface AuthoritySpineOptions {
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  appendLedger?: LedgerAppend;
  autonomy?: AutonomyGraduationRuntime | null;
  resolveSession?: (token: string) => AuthenticatedSession | null;
  providers?: () => ToolProvider[];
  randomIndex?: (max: number) => number;
  /** Periodic expiry sweep (publishes EXPIRED events for the UI). Default: on outside NODE_ENV=test. */
  startTimers?: boolean;
  /** Run the boot expiry. Default true. */
  bootExpiry?: boolean;
}

export interface AuthoritySpine {
  verifier: DefaultPrincipalVerifier;
  effect: DefaultEffectModel;
  events: InProcessControlEventBus;
  audit: ControlAudit;
  store: ProposalStore;
  rateLimiter: TenantRateLimiter;
  broker: DefaultActionBroker;
  gate: DefaultToolGate;
  boot: { expiredProposals: number; voidedApprovals: number; tenants: string[] } | null;
  stop(): void;
}

type LazyContinuation = (proposal: ActionProposal, approvalId: string, principal: Principal, ctx?: { signal: AbortSignal }) => Promise<ContinuationResult>;

let current: AuthoritySpine | null = null;

export function registerAuthoritySpine(opts: AuthoritySpineOptions = {}): AuthoritySpine {
  current?.stop();
  const now = opts.now ?? (() => Date.now());
  const nowIso = () => new Date(now()).toISOString();
  const env = () => opts.env ?? process.env;

  const verifier = createPrincipalVerifier({ env: opts.env, now, resolveSession: opts.resolveSession });
  const effect = createEffectModel({ env });
  const events = createControlEventBus();
  const audit = createControlAudit({ append: opts.appendLedger });
  const store = new ProposalStore(nowIso);
  const rateLimiter = new TenantRateLimiter(now);
  const autonomy = createAutonomyBridge(opts.autonomy ?? null);
  const broker = createActionBroker({ store, audit, events, rateLimiter, autonomy, verifier: () => verifier, now, env, providers: opts.providers, randomIndex: opts.randomIndex });
  const gate = createToolGate({ broker: () => broker, effect: () => effect, audit, events, nowIso, providers: opts.providers });

  registerControlService(CS_KEYS.principal, verifier);
  registerControlService(CS_KEYS.effect, effect);
  registerControlService(CS_KEYS.broker, broker);
  registerControlService(CS_KEYS.gate, gate);
  registerControlService(CS_KEYS.events, events);

  // Built-in continuations (lazy: the heavy modules load on the first confirmed release/hop only).
  const commsRelease: LazyContinuation = async (p, a, pr, ctx) => (await import('../../comms-autopilot.js')).commsReleaseContinuation(p, a, pr, ctx);
  const pursueHop: LazyContinuation = async (p, a, pr, ctx) => (await import('../../pursuit-conductor.js')).pursueHopContinuation(p, a, pr, ctx);
  // The owner's confirmed capability activation: approves the capability's STAGED Vault entry as the owner.
  const capabilityActivation: LazyContinuation = async (p, a, pr) => (await import('../../capability-activation-continuation.js')).capabilityActivationContinuation(p, a, pr);
  // The owner's confirmed order to a CRM bot (start a paused belt, approve batches at the review gate).
  const botOrder: LazyContinuation = async (p, a, pr, ctx) => (await import('../../solomon-bot-orders.js')).runConfirmedBotOrder(p, a, pr, ctx);
  broker.registerContinuation('comms-release', commsRelease);
  broker.registerContinuation('pursue', pursueHop);
  broker.registerContinuation('capability-activation', capabilityActivation);
  broker.registerContinuation('bot-orders', botOrder);
  // The owner's confirmed press of a CRM Station's own Approve in Solomon's browser (station-tap.ts): one exact button.
  const stationTap: LazyContinuation = async (p, a, pr) => (await import('../../station-tap.js')).stationTapContinuation(p, a, pr);
  broker.registerContinuation('station-tap', stationTap);
  // The owner's confirmed file cleanup step (move to the To Delete folder; or a local program's staged-folder proposal).
  const fileCleanup: LazyContinuation = async (p, a, pr, ctx) => (await import('../providers/files/cleanup-turn.js')).runConfirmedFileCleanup(p, a, pr, ctx);
  broker.registerContinuation('file-cleanup', fileCleanup);
  // The owner's confirmed upload of his own files into his Google Drive (the read-back files, account and folder, once).
  const filesIntoDrive: LazyContinuation = async (p, a, pr, ctx) => (await import('../providers/drive/drive-turn.js')).runConfirmedDriveUpload(p, a, pr, ctx);
  broker.registerContinuation('files-into-drive', filesIntoDrive);
  // The owner's confirmed model-trial action (adopt a measured model for a role on this device, or reject a trial model).
  const modelTrial: LazyContinuation = async (p, a, pr) => (await import('../../model-trials/model-trial-lane.js')).runConfirmedModelTrialAction(p, a, pr);
  broker.registerContinuation('model-trials', modelTrial);
  // The owner's yes to start a background studio project, or to install one app for it (studio-project/runner.ts).
  const studioProject: LazyContinuation = async (p, a, pr) => (await import('../../studio-project/runner.js')).studioProjectContinuation(p, a, pr);
  broker.registerContinuation('studio-project', studioProject);

  let boot: AuthoritySpine['boot'] = null;
  if (opts.bootExpiry !== false) {
    try {
      boot = store.expireAtBoot();
      for (const tenantId of boot.tenants) {
        audit.record({ tenantId, userId: 'system', event: 'boot_expired', status: 'EXPIRED', reason: 'process_restart' });
      }
    } catch (error) {
      logger.error('control-surface', 'boot expiry failed — pending proposals from before the restart could not be expired', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  let timer: ReturnType<typeof setInterval> | null = null;
  const wantTimers = opts.startTimers ?? process.env.NODE_ENV !== 'test';
  if (wantTimers) {
    timer = setInterval(() => { try { broker.sweepExpired(); } catch { /* the next sweep retries */ } }, 5_000);
    (timer as { unref?: () => void }).unref?.();
  }

  const spine: AuthoritySpine = {
    verifier, effect, events, audit, store, rateLimiter, broker, gate, boot,
    stop() { if (timer) clearInterval(timer); timer = null; },
  };
  current = spine;
  logger.info('control-surface', 'authority spine registered', { bootExpired: boot?.expiredProposals ?? 0, bootVoided: boot?.voidedApprovals ?? 0, enforced: Boolean(env().SOLOMON_VOICE_ATTESTATION_KEY || env().SOLOMON_DESKTOP_CONTROL_NONCE || env().SOLOMON_CS_ENFORCE === '1') });
  return spine;
}

export function currentAuthoritySpine(): AuthoritySpine | null { return current; }
