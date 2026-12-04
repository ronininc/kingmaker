import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

// Mission Action Ledger — the governed, append-only record of every mission
// action Solomon proposes, has approved, executes, or fails to execute.
//
// It is an AUDIT ledger, not an executor. Recording an action here never
// performs it: the ledger only captures the governed lifecycle
// (PROPOSED → APPROVED → EXECUTED | FAILED | BLOCKED) so there is always a
// truthful trail. Every entry carries the truth flags — no auto-execution, an
// operator confirmation was required, and (for a write) it was audited. No raw
// secret is ever stored; only a reference.

export type MissionActionKind =
  | 'connector-send'
  | 'connector-apply'
  | 'terminal-command'
  | 'os-operate'
  | 'deploy'
  | 'codegen-write'
  | 'titan-export'
  | 'fabrication-plan';

export type MissionActionState = 'PROPOSED' | 'APPROVED' | 'EXECUTED' | 'BLOCKED' | 'FAILED' | 'CONFIG_REQUIRED';

export interface MissionActionRecord {
  actionId: string;
  tenantId: string;
  kind: MissionActionKind;
  adapterId: string | null;
  naturalLanguageRequest: string;
  state: MissionActionState;
  // Truthful lifecycle flags — every governed action must carry these.
  operatorConfirmed: boolean;
  auditRequired: true;
  noAutoExecution: true;
  noFakeReadiness: true;
  // Result is only ever populated by a real governed execution recorded
  // here; a PROPOSED/APPROVED action has result null.
  result: 'EXECUTED_OK' | 'EXECUTED_FAILED' | 'BLOCKED' | null;
  secretStored: false;
  secretReference: string | null;
  reason: string;
  createdAt: string;
  updatedAt: string;
}

interface StoreShape { actions: MissionActionRecord[]; }

const defaultStore = (): StoreShape => ({ actions: [] });
const now = () => new Date().toISOString();
const id = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

const CONFIRMED_STATES: MissionActionState[] = ['APPROVED', 'EXECUTED'];

export class MissionActionLedgerRuntime {
  private storePath: string;

  constructor(storePath = process.env.SOLOMON_MISSION_ACTION_LEDGER_STORE ?? '.test-runtime/mission-action-ledger-store.json') {
    this.storePath = resolve(storePath);
  }

  private read(): StoreShape {
    try { return JSON.parse(readFileSync(this.storePath, 'utf8')) as StoreShape; } catch { return defaultStore(); }
  }

  private write(store: StoreShape): void {
    mkdirSync(dirname(this.storePath), { recursive: true });
    writeFileSync(this.storePath, JSON.stringify(store, null, 2));
  }

  // Record a governed mission action. This never executes anything — it only
  // captures the governed lifecycle for audit. An unconfirmed action can only
  // be PROPOSED or CONFIG_REQUIRED; EXECUTED/APPROVED require operatorConfirmed.
  record(input: {
    tenantId?: string;
    kind: MissionActionKind;
    adapterId?: string | null;
    naturalLanguageRequest: string;
    state: MissionActionState;
    operatorConfirmed?: boolean;
    result?: MissionActionRecord['result'];
    secretReference?: string | null;
    reason?: string;
  }): MissionActionRecord {
    const store = this.read();
    const operatorConfirmed = Boolean(input.operatorConfirmed);
    // Fail closed: a state that implies confirmation cannot be recorded
    // without operatorConfirmed. Downgrade to PROPOSED and note it.
    const requestedState = input.state;
    const state: MissionActionState = CONFIRMED_STATES.includes(requestedState) && !operatorConfirmed ? 'PROPOSED' : requestedState;
    const downgraded = state !== requestedState;
    // Results are execution evidence, so proposed/approved/configuration-only
    // records must never retain a caller-supplied success or failure result.
    // This also clears forged execution evidence when a request is downgraded.
    const result = state === 'EXECUTED' || state === 'FAILED' || state === 'BLOCKED'
      ? (input.result ?? null)
      : null;
    const record: MissionActionRecord = {
      actionId: id('missionaction'),
      tenantId: input.tenantId ?? LOCAL_PRIMARY_TENANT,
      kind: input.kind,
      adapterId: input.adapterId ?? null,
      naturalLanguageRequest: String(input.naturalLanguageRequest ?? '').slice(0, 500),
      state,
      operatorConfirmed,
      auditRequired: true,
      noAutoExecution: true,
      noFakeReadiness: true,
      result,
      secretStored: false,
      secretReference: input.secretReference ?? null,
      reason: downgraded
        ? `Recorded as PROPOSED — a confirmed state was requested without operator confirmation, so it fails closed. ${input.reason ?? ''}`.trim()
        : (input.reason ?? 'Governed mission action recorded for audit. Recording does not execute the action.'),
      createdAt: now(),
      updatedAt: now(),
    };
    store.actions.unshift(record);
    this.write(store);
    return record;
  }

  // Test-only: clear the store so exact-count assertions are deterministic.
  resetForTests(): void {
    this.write(defaultStore());
  }

  list(tenantId = LOCAL_PRIMARY_TENANT, limit = 200): MissionActionRecord[] {
    return this.read().actions.filter((entry) => entry.tenantId === tenantId).slice(0, limit);
  }

  // A truthful summary for the deployment gate / UI: counts by state, and an
  // explicit assertion that nothing here was auto-executed.
  summary(tenantId = LOCAL_PRIMARY_TENANT): {
    total: number;
    byState: Record<string, number>;
    executed: number;
    noAutoExecution: true;
    noFakeReadiness: true;
    auditComplete: boolean;
  } {
    const actions = this.list(tenantId, 1000);
    const byState: Record<string, number> = {};
    for (const a of actions) byState[a.state] = (byState[a.state] ?? 0) + 1;
    const executed = actions.filter((a) => a.state === 'EXECUTED').length;
    // Every executed entry must have carried operator confirmation.
    const auditComplete = actions.filter((a) => a.state === 'EXECUTED').every((a) => a.operatorConfirmed && a.result !== null);
    return { total: actions.length, byState, executed, noAutoExecution: true, noFakeReadiness: true, auditComplete };
  }
}

export const MISSION_ACTION_LEDGER_CONTRACT = {
  purpose: 'Governed, append-only audit ledger of proposed/approved/executed/failed mission actions.',
  recordingIsNotExecution: true,
  noAutoExecution: true,
  operatorConfirmationRequiredForExecution: true,
  auditRequired: true,
  noFakeReadiness: true,
  noRawSecrets: true,
} as const;
