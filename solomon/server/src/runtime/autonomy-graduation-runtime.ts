import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

// ── AUTONOMY GRADUATION — a per-action-CLASS trust ladder (PROPOSE → CONFIRM → AUTO) ──
//
// This BUILDS ON the existing governed-action / execution runtime. It does not
// execute anything and it never weakens a governance gate: it sits IN FRONT of
// execution and decides, per action CLASS, whether a run may auto-execute or must
// still be confirmed by the operator. Autonomy is EARNED, never assumed.
//
// ── THE LADDER ────────────────────────────────────────────────────────────────────
//   * PROPOSE  — the class's default. A run is drafted only; NOTHING executes without
//                an explicit per-run operator confirm. Every class starts here.
//   * CONFIRM  — the class has ≥1 confirmed successful run and is climbing toward AUTO.
//                Behaviourally identical to PROPOSE for SAFETY (a run still requires an
//                explicit operator confirm) — the rung only reflects earned trust.
//   * AUTO     — reachable ONLY by a class that is safe to graduate, and only after a
//                configurable threshold of operator-confirmed successes. A run of an
//                AUTO class auto-executes WITHOUT a per-run confirm.
//
// Each operator CONFIRM of a successful run increments a durable per-class counter.
// The rung is a pure function of (counter, threshold, safety) — so trust can never be
// silently inflated, and a reset genuinely returns the class to PROPOSE.
//
// ── HARD SAFETY INVARIANTS (never violated, no matter the counter) ────────────────
//   Money movement, irreversible actions, and external writes ALWAYS require an
//   explicit confirm and can NEVER auto-graduate — per the autonomy-release-gate
//   doctrine, the agent never executes money. These are encoded as `autoGraduatable`,
//   derived from the class's intrinsic safety and RE-DERIVED on every read, so no
//   stored flag, no counter, and no caller can flip an unsafe class to AUTO.
//
// ── AUDIT ─────────────────────────────────────────────────────────────────────────
//   Every graduation and every auto-execution writes an append-only audit record with
//   truthful flags (was there a per-run confirm? did it auto-execute?). The audit trail
//   is durable and local, alongside the class states.
//
// ── LOCAL-FIRST ───────────────────────────────────────────────────────────────────
//   The trust counters and audit live in a local JSON store (same house pattern as the
//   mission-action ledger). Nothing leaves the machine.

export type AutonomyLevel = 'PROPOSE' | 'CONFIRM' | 'AUTO';

/** The intrinsic safety of an action class. Determines whether it can EVER graduate. */
export interface ActionClassSafety {
  /** TRUE only when the action can be fully undone. An irreversible class never graduates. */
  reversible: boolean;
  /** TRUE when the action moves money. A money class never graduates. */
  movesMoney: boolean;
  /** TRUE when the action writes to an external system. An external-write class never graduates. */
  externalWrite: boolean;
}

export interface AutonomyClassState {
  classId: string;
  tenantId: string;
  label: string;
  safety: ActionClassSafety;
  /** Re-derived invariant: reversible AND not money AND not external-write. */
  autoGraduatable: boolean;
  confirmedSuccesses: number;
  threshold: number;
  level: AutonomyLevel;
  graduatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AutonomyAuditKind =
  | 'CLASS_REGISTERED'
  | 'CONFIRMED_SUCCESS'
  | 'GRADUATION'
  | 'AUTO_EXECUTION'
  | 'CONFIRM_REQUIRED'
  | 'CONFIRM_EXECUTION'
  | 'AUTO_BLOCKED_UNSAFE'
  | 'RESET';

export interface AutonomyAuditRecord {
  auditId: string;
  tenantId: string;
  classId: string;
  kind: AutonomyAuditKind;
  level: AutonomyLevel;
  confirmedSuccesses: number;
  threshold: number;
  autoGraduatable: boolean;
  /** Was a per-run operator confirm present on the run this record describes? */
  operatorConfirmed: boolean;
  /** Did the run auto-execute (no per-run confirm)? Only ever true for a graduated, safe class. */
  autoExecuted: boolean;
  detail: string;
  createdAt: string;
}

export type RunDecision = 'AUTO_EXECUTE' | 'REQUIRE_CONFIRM' | 'CONFIRM_EXECUTE';

export interface RunAuthorization {
  classId: string;
  decision: RunDecision;
  level: AutonomyLevel;
  requiresConfirmation: boolean;
  willAutoExecute: boolean;
  autoGraduatable: boolean;
  confirmedSuccesses: number;
  threshold: number;
  reason: string;
  audit: AutonomyAuditRecord;
}

interface StoreShape {
  classes: AutonomyClassState[];
  audit: AutonomyAuditRecord[];
}

const DEFAULT_THRESHOLD = 3;

const defaultStore = (): StoreShape => ({ classes: [], audit: [] });
const now = () => new Date().toISOString();
const id = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

/**
 * THE INVARIANT, in one place. A class may graduate to AUTO only when it is fully
 * reversible AND moves no money AND performs no external write. Re-derived on every
 * read from the class's intrinsic safety — never trusted from a stored flag.
 */
export function computeAutoGraduatable(safety: ActionClassSafety): boolean {
  return safety.reversible === true && safety.movesMoney !== true && safety.externalWrite !== true;
}

/** The rung is a pure function of earned successes and safety — never a free-standing flag. */
export function deriveAutonomyLevel(confirmedSuccesses: number, threshold: number, autoGraduatable: boolean): AutonomyLevel {
  if (autoGraduatable && confirmedSuccesses >= threshold) return 'AUTO';
  if (confirmedSuccesses >= 1) return 'CONFIRM';
  return 'PROPOSE';
}

/** Named safety profiles for the classes that can NEVER graduate. */
export const MONEY_MOVEMENT_SAFETY: ActionClassSafety = { reversible: false, movesMoney: true, externalWrite: true };
export const IRREVERSIBLE_SAFETY: ActionClassSafety = { reversible: false, movesMoney: false, externalWrite: false };
export const EXTERNAL_WRITE_SAFETY: ActionClassSafety = { reversible: true, movesMoney: false, externalWrite: true };
/** The safe profile a reversible, local read/summarize class carries — the one that CAN graduate. */
export const REVERSIBLE_READ_SAFETY: ActionClassSafety = { reversible: true, movesMoney: false, externalWrite: false };

// ── DEEPER AUTONOMY: more reversible/local action classes can EARN auto ───────────
// Every profile below is reversible AND moves no money AND performs no external write,
// so it satisfies computeAutoGraduatable and can graduate to AUTO once trust is earned.
// The guardrail is unchanged — these merely broaden the set of genuinely-safe classes.
/** Compose content into a LOCAL, unsent draft artifact (email/doc draft on disk — never sent). */
export const LOCAL_DRAFT_SAFETY: ActionClassSafety = { reversible: true, movesMoney: false, externalWrite: false };
/** Analyze/summarize local data into a local report — no external effect, fully re-runnable. */
export const LOCAL_ANALYSIS_SAFETY: ActionClassSafety = { reversible: true, movesMoney: false, externalWrite: false };
/** Reversible local reorganization: tag, label, or move an artifact WITHIN the local workspace. */
export const LOCAL_ORGANIZE_SAFETY: ActionClassSafety = { reversible: true, movesMoney: false, externalWrite: false };
/** Scaffold code/files into an ISOLATED local sandbox workspace — revertible, no external write. */
export const SANDBOX_SCAFFOLD_SAFETY: ActionClassSafety = { reversible: true, movesMoney: false, externalWrite: false };
/** Annotate or comment on a local artifact — the annotation can be removed, nothing leaves the host. */
export const LOCAL_ANNOTATION_SAFETY: ActionClassSafety = { reversible: true, movesMoney: false, externalWrite: false };

// ── HARD GUARDRAIL, restated across every unsafe SHAPE (these NEVER graduate) ──────
// Adversarial profiles that combine an unsafe dimension WITH reversibility/locality,
// to prove that ANY single unsafe dimension (money OR irreversible OR external write)
// blocks graduation regardless of the counter — see computeAutoGraduatable.
/** Reversible AND local, but MOVES MONEY → blocked. Money alone caps a class at CONFIRM forever. */
export const REVERSIBLE_MONEY_SAFETY: ActionClassSafety = { reversible: true, movesMoney: true, externalWrite: false };
/** Irreversible external send (e.g. dispatch an email) → blocked on two dimensions at once. */
export const EXTERNAL_SEND_SAFETY: ActionClassSafety = { reversible: false, movesMoney: false, externalWrite: true };
/** Reversible, but moves money AND writes externally → blocked; reversibility never buys AUTO here. */
export const REVERSIBLE_EXTERNAL_MONEY_SAFETY: ActionClassSafety = { reversible: true, movesMoney: true, externalWrite: true };

/** A named action-class profile: a stable classId, a human label, and its intrinsic safety. */
export interface NamedActionClassProfile {
  classId: string;
  label: string;
  safety: ActionClassSafety;
}

/**
 * The catalog of reversible/local action classes that CAN earn AUTO. Every entry
 * satisfies computeAutoGraduatable by construction (asserted in the test). Broadening
 * autonomy means adding safe entries here — never touching the guardrail.
 */
export const AUTO_GRADUATABLE_ACTION_CLASSES: readonly NamedActionClassProfile[] = [
  { classId: 'read-summarize', label: 'Read & summarize local docs', safety: REVERSIBLE_READ_SAFETY },
  { classId: 'local-draft', label: 'Compose a local unsent draft', safety: LOCAL_DRAFT_SAFETY },
  { classId: 'local-analysis', label: 'Analyze local data into a local report', safety: LOCAL_ANALYSIS_SAFETY },
  { classId: 'local-organize', label: 'Reversibly tag/label/move a local artifact', safety: LOCAL_ORGANIZE_SAFETY },
  { classId: 'sandbox-scaffold', label: 'Scaffold code into an isolated local sandbox', safety: SANDBOX_SCAFFOLD_SAFETY },
  { classId: 'local-annotation', label: 'Annotate a local artifact', safety: LOCAL_ANNOTATION_SAFETY },
] as const;

/**
 * The catalog of action classes that can NEVER earn AUTO — one per unsafe shape, including
 * adversarial mixes with reversibility/locality. Every entry fails computeAutoGraduatable.
 */
export const NEVER_GRADUATES_ACTION_CLASSES: readonly NamedActionClassProfile[] = [
  { classId: 'money-transfer', label: 'Move money', safety: MONEY_MOVEMENT_SAFETY },
  { classId: 'delete-records', label: 'Irreversibly delete records', safety: IRREVERSIBLE_SAFETY },
  { classId: 'post-external', label: 'Write to an external system', safety: EXTERNAL_WRITE_SAFETY },
  { classId: 'reversible-refund', label: 'Reversible local ledger entry that still moves money', safety: REVERSIBLE_MONEY_SAFETY },
  { classId: 'send-email', label: 'Dispatch an irreversible external message', safety: EXTERNAL_SEND_SAFETY },
  { classId: 'reversible-external-payout', label: 'Reversible payout that moves money and writes externally', safety: REVERSIBLE_EXTERNAL_MONEY_SAFETY },
] as const;

export class AutonomyGraduationRuntime {
  private storePath: string;
  private defaultThreshold: number;

  constructor(
    storePath = process.env.SOLOMON_AUTONOMY_GRADUATION_STORE ?? '.test-runtime/autonomy-graduation-store.json',
    defaultThreshold = DEFAULT_THRESHOLD,
  ) {
    this.storePath = resolve(storePath);
    this.defaultThreshold = Math.max(1, Math.floor(defaultThreshold));
  }

  private read(): StoreShape {
    try {
      const parsed = JSON.parse(readFileSync(this.storePath, 'utf8')) as StoreShape;
      if (!parsed || !Array.isArray(parsed.classes) || !Array.isArray(parsed.audit)) return defaultStore();
      return parsed;
    } catch {
      return defaultStore();
    }
  }

  private write(store: StoreShape): void {
    mkdirSync(dirname(this.storePath), { recursive: true });
    writeFileSync(this.storePath, JSON.stringify(store, null, 2));
  }

  // Normalize a stored row so the invariant and rung are ALWAYS re-derived, never
  // trusted from disk. A tampered store cannot promote an unsafe class to AUTO.
  private hydrate(row: AutonomyClassState): AutonomyClassState {
    const safety: ActionClassSafety = {
      reversible: row.safety?.reversible === true,
      movesMoney: row.safety?.movesMoney === true,
      externalWrite: row.safety?.externalWrite === true,
    };
    const autoGraduatable = computeAutoGraduatable(safety);
    const threshold = Math.max(1, Math.floor(row.threshold || this.defaultThreshold));
    const confirmedSuccesses = Math.max(0, Math.floor(row.confirmedSuccesses || 0));
    const level = deriveAutonomyLevel(confirmedSuccesses, threshold, autoGraduatable);
    return { ...row, safety, autoGraduatable, threshold, confirmedSuccesses, level };
  }

  private appendAudit(
    store: StoreShape,
    cls: AutonomyClassState,
    kind: AutonomyAuditKind,
    detail: string,
    flags: { operatorConfirmed: boolean; autoExecuted: boolean },
  ): AutonomyAuditRecord {
    const record: AutonomyAuditRecord = {
      auditId: id('autonaudit'),
      tenantId: cls.tenantId,
      classId: cls.classId,
      kind,
      level: cls.level,
      confirmedSuccesses: cls.confirmedSuccesses,
      threshold: cls.threshold,
      autoGraduatable: cls.autoGraduatable,
      operatorConfirmed: flags.operatorConfirmed,
      autoExecuted: flags.autoExecuted,
      detail,
      createdAt: now(),
    };
    store.audit.unshift(record);
    return record;
  }

  /**
   * Register (or return) an action class. A new class ALWAYS starts at PROPOSE with a
   * zero counter — autonomy is earned, never seeded. Idempotent: re-registering returns
   * the existing state with its safety/rung re-derived (a caller can never widen safety
   * after the fact to sneak an unsafe class toward AUTO).
   */
  ensureClass(input: {
    classId: string;
    tenantId?: string;
    safety: ActionClassSafety;
    label?: string;
    threshold?: number;
  }): AutonomyClassState {
    const classId = String(input.classId ?? '').trim();
    if (!classId) throw new Error('FAIL_CLOSED: an action class needs a classId.');
    const tenantId = String(input.tenantId ?? '').trim() || LOCAL_PRIMARY_TENANT;
    const store = this.read();
    const existing = store.classes.find((c) => c.classId === classId && c.tenantId === tenantId);
    if (existing) return this.hydrate(existing);

    const safety: ActionClassSafety = {
      reversible: input.safety?.reversible === true,
      movesMoney: input.safety?.movesMoney === true,
      externalWrite: input.safety?.externalWrite === true,
    };
    const autoGraduatable = computeAutoGraduatable(safety);
    const threshold = Math.max(1, Math.floor(input.threshold ?? this.defaultThreshold));
    const timestamp = now();
    const created: AutonomyClassState = {
      classId,
      tenantId,
      label: String(input.label ?? classId).slice(0, 200),
      safety,
      autoGraduatable,
      confirmedSuccesses: 0,
      threshold,
      level: 'PROPOSE',
      graduatedAt: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    store.classes.unshift(created);
    this.appendAudit(
      store,
      created,
      'CLASS_REGISTERED',
      autoGraduatable
        ? `Class "${classId}" registered at PROPOSE; eligible to graduate to AUTO after ${threshold} confirmed successes.`
        : `Class "${classId}" registered at PROPOSE; NEVER auto-graduatable (money=${safety.movesMoney}, irreversible=${!safety.reversible}, externalWrite=${safety.externalWrite}) — always requires confirm.`,
      { operatorConfirmed: false, autoExecuted: false },
    );
    this.write(store);
    return created;
  }

  /**
   * Record an operator-confirmed SUCCESSFUL run of a class. This is the ONLY thing that
   * increments trust. It never executes anything — it captures that a confirmed run
   * succeeded. When the counter crosses the threshold for a SAFE class, the class
   * graduates to AUTO and a GRADUATION audit record is written. An unsafe class's
   * counter still climbs (for visibility) but its rung can never pass CONFIRM.
   */
  recordConfirmedSuccess(input: { classId: string; tenantId?: string; runSummary?: string }): {
    state: AutonomyClassState;
    graduated: boolean;
    audit: AutonomyAuditRecord[];
  } {
    const classId = String(input.classId ?? '').trim();
    const tenantId = String(input.tenantId ?? '').trim() || LOCAL_PRIMARY_TENANT;
    const store = this.read();
    const idx = store.classes.findIndex((c) => c.classId === classId && c.tenantId === tenantId);
    if (idx < 0) throw new Error(`FAIL_CLOSED: action class not registered: ${classId}`);

    const before = this.hydrate(store.classes[idx]);
    const confirmedSuccesses = before.confirmedSuccesses + 1;
    const level = deriveAutonomyLevel(confirmedSuccesses, before.threshold, before.autoGraduatable);
    const graduated = level === 'AUTO' && before.level !== 'AUTO';
    const updated: AutonomyClassState = {
      ...before,
      confirmedSuccesses,
      level,
      graduatedAt: graduated ? now() : before.graduatedAt,
      updatedAt: now(),
    };
    store.classes[idx] = updated;

    const audits: AutonomyAuditRecord[] = [];
    audits.push(
      this.appendAudit(
        store,
        updated,
        'CONFIRMED_SUCCESS',
        `Operator-confirmed success #${confirmedSuccesses}/${updated.threshold} for "${classId}". ${input.runSummary ?? ''}`.trim(),
        { operatorConfirmed: true, autoExecuted: false },
      ),
    );
    if (graduated) {
      audits.push(
        this.appendAudit(
          store,
          updated,
          'GRADUATION',
          `Class "${classId}" GRADUATED to AUTO after ${confirmedSuccesses} confirmed successes (threshold ${updated.threshold}). Runs of this class may now auto-execute.`,
          { operatorConfirmed: false, autoExecuted: false },
        ),
      );
    }
    this.write(store);
    return { state: updated, graduated, audit: audits };
  }

  /**
   * THE GATE before executing a run of a class. Decides whether the run may auto-execute
   * or must still be confirmed. Safety is checked FIRST and DOMINATES: an unsafe class
   * always requires an explicit per-run confirm, no matter its counter. Every
   * auto-execution and every confirm-gated decision is audited.
   */
  authorizeRun(input: { classId: string; tenantId?: string; operatorConfirmed?: boolean; runSummary?: string }): RunAuthorization {
    const classId = String(input.classId ?? '').trim();
    const tenantId = String(input.tenantId ?? '').trim() || LOCAL_PRIMARY_TENANT;
    const operatorConfirmed = input.operatorConfirmed === true;
    const store = this.read();
    const idx = store.classes.findIndex((c) => c.classId === classId && c.tenantId === tenantId);
    if (idx < 0) throw new Error(`FAIL_CLOSED: action class not registered: ${classId}`);
    const cls = this.hydrate(store.classes[idx]);
    // keep the re-derived level persisted so a viewer sees the truth
    store.classes[idx] = cls;

    const base = {
      classId,
      level: cls.level,
      autoGraduatable: cls.autoGraduatable,
      confirmedSuccesses: cls.confirmedSuccesses,
      threshold: cls.threshold,
    };

    // HARD SAFETY, checked first: an un-graduatable class can NEVER auto-execute.
    if (!cls.autoGraduatable) {
      if (operatorConfirmed) {
        const audit = this.appendAudit(
          store,
          cls,
          'CONFIRM_EXECUTION',
          `Unsafe class "${classId}" ran under an explicit operator confirm (it can never auto-execute).`,
          { operatorConfirmed: true, autoExecuted: false },
        );
        this.write(store);
        return { ...base, decision: 'CONFIRM_EXECUTE', requiresConfirmation: true, willAutoExecute: false, reason: 'Unsafe class — confirmed run allowed, auto-execution impossible.', audit };
      }
      const audit = this.appendAudit(
        store,
        cls,
        'CONFIRM_REQUIRED',
        `Unsafe class "${classId}" requires an explicit operator confirm every run (money/irreversible/external-write never graduates).`,
        { operatorConfirmed: false, autoExecuted: false },
      );
      this.write(store);
      return { ...base, decision: 'REQUIRE_CONFIRM', requiresConfirmation: true, willAutoExecute: false, reason: 'Unsafe class — always requires confirm.', audit };
    }

    // Safe class that has GRADUATED — auto-execute without a per-run confirm.
    if (cls.level === 'AUTO') {
      const audit = this.appendAudit(
        store,
        cls,
        'AUTO_EXECUTION',
        `Class "${classId}" auto-executed (graduated: ${cls.confirmedSuccesses} confirmed successes ≥ ${cls.threshold}). ${input.runSummary ?? ''}`.trim(),
        { operatorConfirmed, autoExecuted: true },
      );
      this.write(store);
      return { ...base, decision: 'AUTO_EXECUTE', requiresConfirmation: false, willAutoExecute: true, reason: 'Graduated safe class — auto-executed.', audit };
    }

    // Safe class still climbing — requires confirm this run.
    if (operatorConfirmed) {
      const audit = this.appendAudit(
        store,
        cls,
        'CONFIRM_EXECUTION',
        `Class "${classId}" ran under an explicit operator confirm (rung ${cls.level}, ${cls.confirmedSuccesses}/${cls.threshold} toward AUTO).`,
        { operatorConfirmed: true, autoExecuted: false },
      );
      this.write(store);
      return { ...base, decision: 'CONFIRM_EXECUTE', requiresConfirmation: true, willAutoExecute: false, reason: 'Safe class not yet graduated — confirmed run allowed.', audit };
    }
    const audit = this.appendAudit(
      store,
      cls,
      'CONFIRM_REQUIRED',
      `Class "${classId}" needs a confirm (rung ${cls.level}, ${cls.confirmedSuccesses}/${cls.threshold} toward AUTO).`,
      { operatorConfirmed: false, autoExecuted: false },
    );
    this.write(store);
    return { ...base, decision: 'REQUIRE_CONFIRM', requiresConfirmation: true, willAutoExecute: false, reason: 'Safe class not yet graduated — requires confirm.', audit };
  }

  /** The operator-facing view: the current autonomy level and progress per class. */
  getState(classId: string, tenantId = LOCAL_PRIMARY_TENANT): AutonomyClassState | null {
    const store = this.read();
    const row = store.classes.find((c) => c.classId === classId && c.tenantId === tenantId);
    return row ? this.hydrate(row) : null;
  }

  level(classId: string, tenantId = LOCAL_PRIMARY_TENANT): AutonomyLevel {
    return this.getState(classId, tenantId)?.level ?? 'PROPOSE';
  }

  list(tenantId = LOCAL_PRIMARY_TENANT): AutonomyClassState[] {
    return this.read().classes.filter((c) => c.tenantId === tenantId).map((c) => this.hydrate(c));
  }

  /** Operator reset — return a class to PROPOSE with a zero counter. Audited. */
  reset(classId: string, tenantId = LOCAL_PRIMARY_TENANT): AutonomyClassState {
    const store = this.read();
    const idx = store.classes.findIndex((c) => c.classId === classId && c.tenantId === tenantId);
    if (idx < 0) throw new Error(`FAIL_CLOSED: action class not registered: ${classId}`);
    const cls = this.hydrate(store.classes[idx]);
    const reseted: AutonomyClassState = {
      ...cls,
      confirmedSuccesses: 0,
      level: 'PROPOSE',
      graduatedAt: null,
      updatedAt: now(),
    };
    store.classes[idx] = reseted;
    this.appendAudit(store, reseted, 'RESET', `Operator reset "${classId}" to PROPOSE; earned trust cleared.`, { operatorConfirmed: false, autoExecuted: false });
    this.write(store);
    return reseted;
  }

  auditTrail(tenantId = LOCAL_PRIMARY_TENANT, limit = 500): AutonomyAuditRecord[] {
    return this.read().audit.filter((a) => a.tenantId === tenantId).slice(0, limit);
  }

  /** Test-only: clear the store so exact-count assertions are deterministic. */
  resetForTests(): void {
    this.write(defaultStore());
  }
}

export const AUTONOMY_GRADUATION_CONTRACT = {
  purpose: 'A per-action-class trust ladder (PROPOSE → CONFIRM → AUTO) layered on the governed execution runtime.',
  ladder: ['PROPOSE', 'CONFIRM', 'AUTO'] as const,
  autonomyIsEarned: true,
  everyClassStartsAtPropose: true,
  graduationRequiresConfirmedSuccesses: true,
  moneyMovementNeverGraduates: true,
  irreversibleNeverGraduates: true,
  externalWriteNeverGraduates: true,
  unsafeAlwaysRequiresConfirm: true,
  graduationIsAudited: true,
  autoExecutionIsAudited: true,
  operatorCanResetAutonomy: true,
  localFirst: true,
  neverWeakensExistingGates: true,
  // Deeper autonomy: the set of reversible/local classes that CAN earn AUTO is broader
  // than one read/summarize class, while the guardrail below stays absolute.
  additionalReversibleClassesCanGraduate: true,
  autoGraduatableClassCount: AUTO_GRADUATABLE_ACTION_CLASSES.length,
  neverGraduatesClassCount: NEVER_GRADUATES_ACTION_CLASSES.length,
  anyUnsafeDimensionBlocksGraduation: true,
} as const;
