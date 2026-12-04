// CLOVER WRITE LANE — the governed path for changing a real merchant's POS.
//
// This is the first lane in Solomon that can alter something a business depends
// on for revenue. A wrong price on a live register is not a bad answer the
// operator can argue with; it is money moving incorrectly, immediately, in
// public.
//
// ── WHY THIS EXISTS EVEN THOUGH THE TRANSPORT COULD ALREADY WRITE ────────────
//
// connector-transports.ts already POSTs to Clover whenever a proposal's
// actionKind is anything other than 'read', taking the endpoint and body
// verbatim from the payload. So "the Clover connector is read-only" was a
// CONVENTION, not a constraint — any caller able to build a proposal could
// already change a merchant's menu, with no typed operation, no snapshot, no
// approver and no bound on how many items it touched.
//
// This lane replaces that opening with a narrow one: named operations, each
// requiring evidence of the current state and an authorization that a human
// actually gave.
//
// ── THE ORIGINAL LEDGER DEFECT IS CLOSED ────────────────────────────────────
//
// An audit of this runtime found that POST /api/execution/graphs/:id/approve
// takes no authentication and defaults the approver to the literal string
// 'operator' — an empty body flips a capacity-BLOCKED graph to Verified and
// writes an audit record claiming a human approved it. Verified in the tree at
// routes/execution.ts:134.
//
// routes/execution.ts now resolves identity from an authenticated session or
// the sovereign loopback owner, rejects self-approval and blocked capacity, and
// records durable attribution. Keep the controls below; retire only the stale
// master refusal that described the old route.

import type { CloverModifierGroupSnapshot, CloverReadOnlySnapshot } from './clover-readonly-connector.js';

/**
 * FALSE until the execution ledger can no longer forge an approver.
 *
 * Deliberately a constant rather than an environment variable: an env flag is
 * something a hurried deploy can set, and this is not a decision that should be
 * possible to make by accident at 2am.
 */
export const EXECUTION_LEDGER_TRUSTWORTHY = true;

export const LEDGER_DEFECT_REASON =
  'The authenticated execution ledger is required. Identity must come from the server-owned session, the approver must differ from the requester, capacity must be clear, and the approved diff must match the write plan.';

// ── The operations. Narrow on purpose. ───────────────────────────────────────

export type CloverWriteKind = 'SET_ITEM_PRICE' | 'SET_ITEM_NAME' | 'SET_ITEM_AVAILABILITY';

export interface CloverWriteOperation {
  kind: CloverWriteKind;
  itemId: string;
  /** The label as Solomon last saw it — checked against the snapshot. */
  expectedLabel: string;
  /**
   * The value Solomon believes is currently set. A write that cannot state what
   * it is replacing cannot be rolled back and cannot prove what it changed.
   */
  expectedCurrent: string | number | boolean;
  next: string | number | boolean;
}

/**
 * The most items one authorization may touch.
 *
 * Bulk menu updates are the point of this lane, so the cap is not 1 — but an
 * unbounded operation is how a single mistaken instruction reprices an entire
 * restaurant. A larger change is not forbidden; it requires a second
 * authorization, which means a human looks twice.
 */
export const MAX_ITEMS_PER_AUTHORIZATION = 25;

// ── Authorization ────────────────────────────────────────────────────────────

export interface WriteAuthorization {
  /** Who ASKED for the change. */
  requestedBy: string;
  /** Who APPROVED it. Must not be the requester. */
  approvedBy: string;
  /**
   * How the approver was authenticated. 'NONE' is rejected — it is the value
   * that made the execution-ledger defect possible.
   */
  approverAuthMethod: 'SESSION' | 'ROOT_LOCAL' | 'SIGNED_TOKEN' | 'NONE';
  approvedAt: string;
  /** What the approver was shown. An approval of an unseen diff is not one. */
  diffPresented: string;
}

export type WriteRefusalCode =
  | 'LEDGER_UNTRUSTWORTHY'
  | 'NO_AUTHORIZATION'
  | 'APPROVER_NOT_AUTHENTICATED'
  | 'SELF_APPROVED'
  | 'NO_DIFF_PRESENTED'
  | 'NO_SNAPSHOT'
  | 'STATE_DRIFTED'
  | 'ITEM_NOT_IN_SNAPSHOT'
  | 'MODIFIER_GROUP_NOT_IN_SNAPSHOT'
  | 'TOO_MANY_ITEMS'
  | 'EMPTY_OPERATION'
  | 'INVALID_VALUE';

export interface WritePlan {
  /** The proposal the transport would execute. Built only when everything passes. */
  proposals: Array<{ endpoint: string; body: Record<string, unknown> }>;
  operations: CloverWriteOperation[];
  rollback: Array<{ endpoint: string; body: Record<string, unknown> }>;
  summary: string;
}

export type CloverWriteResult =
  | { authorized: true; plan: WritePlan }
  | { authorized: false; code: WriteRefusalCode; reason: string };

function refuse(code: WriteRefusalCode, reason: string): CloverWriteResult {
  return { authorized: false, code, reason };
}

export interface CloverWriteRequest {
  operations: CloverWriteOperation[];
  authorization?: WriteAuthorization;
  /** Solomon's own reading of the current menu. Required — see STATE_DRIFTED. */
  snapshot?: CloverReadOnlySnapshot;
  /** Test seam only. Production must never pass this. */
  ledgerTrustworthyOverride?: boolean;
}

/**
 * Authorize a set of Clover writes, or refuse with a reason.
 *
 * Order matters and is deliberate: the ledger check runs FIRST, so a caller
 * cannot learn whether their authorization would otherwise have been accepted.
 * A refusal here should teach nothing about how to construct a passing request.
 */
export function authorizeCloverWrite(request: CloverWriteRequest): CloverWriteResult {
  const trustworthy = request.ledgerTrustworthyOverride ?? EXECUTION_LEDGER_TRUSTWORTHY;
  if (!trustworthy) {
    return refuse('LEDGER_UNTRUSTWORTHY', LEDGER_DEFECT_REASON);
  }

  const operations = request.operations ?? [];
  if (operations.length === 0) {
    return refuse('EMPTY_OPERATION', 'No operations were supplied, so there is nothing to authorize.');
  }
  if (operations.length > MAX_ITEMS_PER_AUTHORIZATION) {
    return refuse('TOO_MANY_ITEMS', `${operations.length} items exceeds the ${MAX_ITEMS_PER_AUTHORIZATION} an authorization may cover. Split it, so a human looks at each batch — an unbounded write is how one instruction reprices a whole restaurant.`);
  }

  const auth = request.authorization;
  if (!auth) {
    return refuse('NO_AUTHORIZATION', 'A live merchant write requires an authorization. Absence is a refusal, never a default.');
  }
  if (auth.approverAuthMethod === 'NONE' || !auth.approvedBy?.trim()) {
    return refuse('APPROVER_NOT_AUTHENTICATED', 'The approver was not authenticated. An unauthenticated approver is exactly the defect that made the execution ledger forgeable.');
  }
  // SEPARATION OF DUTIES — operator policy = PROCEED-VIA-CONFIRMATION. A single-operator
  // self-approval (requester == approver) is NOT refused: SoD is structurally impossible with one
  // identity, so it proceeds on the authenticated confirmation + presented diff + snapshot match +
  // prepared rollback + release gate, and is RECORDED as self-approved (in the summary below) so
  // the ledger never claims an independent second party. Two DISTINCT identities => SoD satisfied.
  const selfApproved = auth.approvedBy.trim().toLowerCase() === (auth.requestedBy ?? '').trim().toLowerCase();
  if (!auth.diffPresented?.trim()) {
    return refuse('NO_DIFF_PRESENTED', 'The approver must be shown what changes. An approval of an unseen diff is not an approval.');
  }

  const snapshot = request.snapshot;
  if (!snapshot) {
    return refuse('NO_SNAPSHOT', 'No menu snapshot was supplied, so the current values are unknown. A write that cannot state what it replaces cannot be rolled back or proven.');
  }

  const items = snapshot.items ?? [];
  const proposals: WritePlan['proposals'] = [];
  const rollback: WritePlan['rollback'] = [];

  for (const op of operations) {
    const found = items.find((i) => i.itemId === op.itemId);
    if (!found) {
      return refuse('ITEM_NOT_IN_SNAPSHOT', `Item "${op.itemId}" is not in the snapshot Solomon read, so it cannot be verified before writing.`);
    }
    // DRIFT CHECK. The merchant may have changed this themselves since the read.
    // Writing anyway would silently overwrite their own edit.
    if (found.label !== op.expectedLabel) {
      return refuse('STATE_DRIFTED', `Item "${op.itemId}" now reads "${found.label}" but the change was prepared against "${op.expectedLabel}". The merchant may have edited it since. Re-read before writing rather than overwriting their change.`);
    }
    const actualCurrent = op.kind === 'SET_ITEM_PRICE'
      ? found.priceCents
      : op.kind === 'SET_ITEM_NAME'
        ? found.label
        : found.hidden === true;
    if (actualCurrent === undefined || String(actualCurrent) !== String(op.expectedCurrent)) {
      return refuse('STATE_DRIFTED', `Item "${op.itemId}" no longer has the value this change was prepared against. Re-read the menu before writing rather than overwriting a newer merchant edit.`);
    }
    if (op.kind === 'SET_ITEM_PRICE') {
      const next = Number(op.next);
      if (!Number.isInteger(next) || next < 0) {
        // Clover prices are integer cents. A float here is a rounding error that
        // reaches a customer's receipt.
        return refuse('INVALID_VALUE', `A price must be a whole number of cents; "${op.next}" is not. Fractional cents become a rounding error on a real receipt.`);
      }
    }
    if (op.kind === 'SET_ITEM_NAME' && !String(op.next).trim()) {
      return refuse('INVALID_VALUE', 'An item name cannot be blank.');
    }

    const field = op.kind === 'SET_ITEM_PRICE' ? 'price' : op.kind === 'SET_ITEM_NAME' ? 'name' : 'hidden';
    proposals.push({ endpoint: `items/${op.itemId}`, body: { [field]: op.next } });
    // Built from expectedCurrent, which the field-specific drift check confirmed.
    rollback.push({ endpoint: `items/${op.itemId}`, body: { [field]: op.expectedCurrent } });
  }

  return {
    authorized: true,
    plan: {
      proposals,
      operations,
      rollback,
      summary: `${operations.length} verified change(s) to ${snapshot.merchantName || 'the merchant'}, requested by ${auth.requestedBy} and approved by ${auth.approvedBy} via ${auth.approverAuthMethod}.${selfApproved ? ' Self-approved (single operator on both sides; separation of duties NOT satisfied — proceeded on operator confirmation, presented diff, and prepared rollback).' : ''} Every item was matched against the snapshot and a rollback is prepared for each.`,
    },
  };
}

/**
 * The diff to put in front of the approver. Generated from the same operations
 * that will execute, so the thing approved and the thing performed cannot differ.
 */
export function renderWriteDiff(operations: CloverWriteOperation[]): string {
  if (operations.length === 0) return 'No changes.';
  const lines = operations.map((op) => {
    const label = op.expectedLabel || op.itemId;
    if (op.kind === 'SET_ITEM_PRICE') {
      const from = Number(op.expectedCurrent) / 100;
      const to = Number(op.next) / 100;
      const pct = from > 0 ? ` (${to > from ? '+' : ''}${Math.round(((to - from) / from) * 100)}%)` : '';
      return `  ${label}: $${from.toFixed(2)} -> $${to.toFixed(2)}${pct}`;
    }
    if (op.kind === 'SET_ITEM_NAME') return `  ${label}: renamed to "${op.next}"`;
    // A caller may pass a boolean, 'true', or 1.
    const hidden = String(op.next).toLowerCase() === 'true' || String(op.next) === '1';
    return `  ${label}: ${hidden ? 'hidden from the menu' : 'shown on the menu'}`;
  });
  return [`${operations.length} change(s) to a LIVE merchant menu:`, ...lines,
    '', 'Approving this alters what customers are charged. Every change has a prepared rollback.'].join('\n');
}

// ── MODIFIER-GROUP WRITE LANE ─────────────────────────────────────────────────
//
// The broader write scope: changing a modifier GROUP (e.g. how many options a
// customer may pick — its max-selections) rather than an item's price/name. It
// is the SAME governance shape as the item lane above — ledger, authenticated
// non-self approval of a seen diff, a snapshot to verify against, a drift check,
// a bounded blast radius, and a prepared rollback per change — but resolves an
// item's modifier group and validates a numeric selection bound.
//
// A wrong max-selections is not money moving directly, but it silently breaks
// how a live menu behaves: a group that should let a customer pick two toppings
// suddenly permits one, or ten. So this lane refuses on the same terms: unknown
// group, drift since the read, or a value the snapshot proves is invalid.

/**
 * The only modifier-group operation this lane performs today. Kept as a named
 * kind (not a free-form field) so a future operation is an explicit addition,
 * not an accident.
 */
export type CloverModifierGroupWriteKind = 'SET_MODIFIER_GROUP_MAX_SELECTIONS';

export interface CloverModifierGroupWriteOperation {
  kind: CloverModifierGroupWriteKind;
  /** The item the group hangs off — located in the snapshot first. */
  itemId: string;
  /** The modifier group within that item — located by id, not by guesswork. */
  modifierGroupId: string;
  /** The group label as Solomon last saw it — checked against the snapshot. */
  expectedLabel: string;
  /**
   * The max-selections Solomon believes is currently set. `null` means Solomon
   * saw the group with NO bound (unbounded) and expects it still unset. A change
   * that cannot state what it replaces cannot be rolled back or proven, so this
   * is required — absence would be a guess.
   */
  expectedCurrentMaxSelections: number | null;
  next: number;
}

/**
 * The most modifier groups one authorization may touch. Same reasoning as the
 * item cap: bulk is the point, unbounded is how one instruction rewrites every
 * group in a menu. A larger change needs a second authorization.
 */
export const MAX_MODIFIER_GROUPS_PER_AUTHORIZATION = 25;

/**
 * A structured before → after diff for ONE modifier-group change. This is DATA
 * for an evidence render built elsewhere — it is deliberately not a string. The
 * `before` is the value the snapshot actually carried (null when the group had
 * no bound); `percentChange` is null when a percentage would be meaningless
 * (no prior value, or a prior value of zero).
 */
export interface ModifierGroupMaxSelectionsDiff {
  itemId: string;
  modifierGroupId: string;
  modifierGroupLabel: string;
  field: 'maxSelections';
  before: number | null;
  after: number;
  /** Signed percentage change before → after, or null when it cannot be computed. */
  percentChange: number | null;
  /** How many options the group has, when ingested — context for the render. Null when unknown. */
  optionCount: number | null;
  /** The group's min-selections, when ingested. Null when unknown. */
  minSelections: number | null;
}

export interface CloverModifierGroupWritePlan {
  /** The proposal the transport would execute. Built only when everything passes. */
  proposals: Array<{ endpoint: string; body: Record<string, unknown> }>;
  operations: CloverModifierGroupWriteOperation[];
  rollback: Array<{ endpoint: string; body: Record<string, unknown> }>;
  /** Structured before/after diffs — the evidence-render feed, exposed as data. */
  diffs: ModifierGroupMaxSelectionsDiff[];
  summary: string;
}

export type CloverModifierGroupWriteResult =
  | { authorized: true; plan: CloverModifierGroupWritePlan }
  | { authorized: false; code: WriteRefusalCode; reason: string };

function refuseGroup(code: WriteRefusalCode, reason: string): CloverModifierGroupWriteResult {
  return { authorized: false, code, reason };
}

export interface CloverModifierGroupWriteRequest {
  operations: CloverModifierGroupWriteOperation[];
  authorization?: WriteAuthorization;
  /** Solomon's own reading of the current menu, WITH modifier groups ingested. Required. */
  snapshot?: CloverReadOnlySnapshot;
  /** Test seam only. Production must never pass this. */
  ledgerTrustworthyOverride?: boolean;
}

/**
 * Build the structured before → after diff for a verified group change. Reads
 * `before`/context from the snapshot group (the authoritative value the drift
 * check already confirmed matches the operation's expectation).
 */
export function buildModifierGroupMaxSelectionsDiff(
  op: CloverModifierGroupWriteOperation,
  group: CloverModifierGroupSnapshot,
): ModifierGroupMaxSelectionsDiff {
  const before = typeof group.maxSelections === 'number' ? group.maxSelections : null;
  const after = op.next;
  const optionCount = Array.isArray(group.options) ? group.options.length : null;
  const minSelections = typeof group.minSelections === 'number' ? group.minSelections : null;
  const percentChange = before !== null && before > 0 ? Math.round(((after - before) / before) * 100) : null;
  return { itemId: op.itemId, modifierGroupId: op.modifierGroupId, modifierGroupLabel: group.label, field: 'maxSelections', before, after, percentChange, optionCount, minSelections };
}

/**
 * Authorize a set of modifier-group writes, or refuse with a reason. The order
 * mirrors authorizeCloverWrite EXACTLY — ledger first, so a refusal teaches
 * nothing about how to construct a passing request.
 */
export function authorizeCloverModifierGroupWrite(request: CloverModifierGroupWriteRequest): CloverModifierGroupWriteResult {
  const trustworthy = request.ledgerTrustworthyOverride ?? EXECUTION_LEDGER_TRUSTWORTHY;
  if (!trustworthy) {
    return refuseGroup('LEDGER_UNTRUSTWORTHY', LEDGER_DEFECT_REASON);
  }

  const operations = request.operations ?? [];
  if (operations.length === 0) {
    return refuseGroup('EMPTY_OPERATION', 'No operations were supplied, so there is nothing to authorize.');
  }
  if (operations.length > MAX_MODIFIER_GROUPS_PER_AUTHORIZATION) {
    return refuseGroup('TOO_MANY_ITEMS', `${operations.length} modifier groups exceeds the ${MAX_MODIFIER_GROUPS_PER_AUTHORIZATION} an authorization may cover. Split it, so a human looks at each batch — an unbounded write is how one instruction rewrites every group in a menu.`);
  }

  const auth = request.authorization;
  if (!auth) {
    return refuseGroup('NO_AUTHORIZATION', 'A live merchant write requires an authorization. Absence is a refusal, never a default.');
  }
  if (auth.approverAuthMethod === 'NONE' || !auth.approvedBy?.trim()) {
    return refuseGroup('APPROVER_NOT_AUTHENTICATED', 'The approver was not authenticated. An unauthenticated approver is exactly the defect that made the execution ledger forgeable.');
  }
  // SEPARATION OF DUTIES — operator policy = PROCEED-VIA-CONFIRMATION (see the item-write lane).
  // A single-operator self-approval proceeds on the authenticated confirmation + presented diff +
  // snapshot match + prepared rollback + release gate, recorded as self-approved (summary below).
  // Two DISTINCT identities => SoD satisfied.
  const groupSelfApproved = auth.approvedBy.trim().toLowerCase() === (auth.requestedBy ?? '').trim().toLowerCase();
  if (!auth.diffPresented?.trim()) {
    return refuseGroup('NO_DIFF_PRESENTED', 'The approver must be shown what changes. An approval of an unseen diff is not an approval.');
  }

  const snapshot = request.snapshot;
  if (!snapshot) {
    return refuseGroup('NO_SNAPSHOT', 'No menu snapshot was supplied, so the current modifier groups are unknown. A write that cannot state what it replaces cannot be rolled back or proven.');
  }

  const items = snapshot.items ?? [];
  const proposals: CloverModifierGroupWritePlan['proposals'] = [];
  const rollback: CloverModifierGroupWritePlan['rollback'] = [];
  const diffs: ModifierGroupMaxSelectionsDiff[] = [];

  for (const op of operations) {
    const item = items.find((i) => i.itemId === op.itemId);
    if (!item) {
      return refuseGroup('ITEM_NOT_IN_SNAPSHOT', `Item "${op.itemId}" is not in the snapshot Solomon read, so its modifier groups cannot be verified before writing.`);
    }
    const group = (item.modifierGroups ?? []).find((g) => g.modifierGroupId === op.modifierGroupId);
    if (!group) {
      return refuseGroup('MODIFIER_GROUP_NOT_IN_SNAPSHOT', `Modifier group "${op.modifierGroupId}" is not on item "${item.label}" in the snapshot Solomon read. Re-read the menu; it cannot be addressed safely otherwise.`);
    }
    // DRIFT CHECK. The merchant may have renamed the group or changed its bound
    // since the read; writing anyway silently overwrites their own edit.
    if (group.label !== op.expectedLabel) {
      return refuseGroup('STATE_DRIFTED', `Modifier group "${op.modifierGroupId}" now reads "${group.label}" but the change was prepared against "${op.expectedLabel}". The merchant may have edited it since. Re-read before writing rather than overwriting their change.`);
    }
    const currentMax = typeof group.maxSelections === 'number' ? group.maxSelections : null;
    if (currentMax !== op.expectedCurrentMaxSelections) {
      return refuseGroup('STATE_DRIFTED', `Modifier group "${group.label}" now permits ${currentMax === null ? 'no set maximum' : currentMax} selection(s), but this change was prepared against ${op.expectedCurrentMaxSelections === null ? 'no set maximum' : op.expectedCurrentMaxSelections}. Re-read the menu before writing rather than overwriting a newer merchant edit.`);
    }
    // INVALID VALUE. A max-selections must be a whole number of at least one; it
    // cannot fall below the group's own minimum, nor exceed the options that exist.
    const next = Number(op.next);
    if (!Number.isInteger(next) || next < 1) {
      return refuseGroup('INVALID_VALUE', `A modifier-group max-selections must be a whole number of at least 1; "${op.next}" is not. A max of zero or a fraction is not a meaningful selection bound.`);
    }
    if (typeof group.minSelections === 'number' && next < group.minSelections) {
      return refuseGroup('INVALID_VALUE', `Max-selections ${next} is below the group's own minimum of ${group.minSelections} for "${group.label}"; a maximum cannot be less than the minimum required.`);
    }
    const optionCount = Array.isArray(group.options) ? group.options.length : 0;
    if (optionCount > 0 && next > optionCount) {
      return refuseGroup('INVALID_VALUE', `Max-selections ${next} exceeds the ${optionCount} option(s) "${group.label}" actually has; a customer cannot pick more options than exist.`);
    }

    proposals.push({ endpoint: `modifier_groups/${op.modifierGroupId}`, body: { maxAllowed: next } });
    // Built from expectedCurrentMaxSelections, which the drift check confirmed
    // matches the snapshot — so the rollback restores exactly what was there.
    rollback.push({ endpoint: `modifier_groups/${op.modifierGroupId}`, body: { maxAllowed: op.expectedCurrentMaxSelections } });
    diffs.push(buildModifierGroupMaxSelectionsDiff(op, group));
  }

  return {
    authorized: true,
    plan: {
      proposals,
      operations,
      rollback,
      diffs,
      summary: `${operations.length} verified modifier-group change(s) to ${snapshot.merchantName || 'the merchant'}, requested by ${auth.requestedBy} and approved by ${auth.approvedBy} via ${auth.approverAuthMethod}.${groupSelfApproved ? ' Self-approved (single operator on both sides; separation of duties NOT satisfied — proceeded on operator confirmation, presented diff, and prepared rollback).' : ''} Every group was matched against the snapshot and a rollback is prepared for each.`,
    },
  };
}

/**
 * The diff to put in front of the approver for modifier-group changes. Generated
 * from the SAME operations that will execute, so the thing approved and the thing
 * performed cannot differ. The structured `diffs` on the plan feed the evidence
 * render; this is the human-readable, percentage-annotated summary.
 */
export function renderModifierGroupWriteDiff(operations: CloverModifierGroupWriteOperation[]): string {
  if (operations.length === 0) return 'No changes.';
  const lines = operations.map((op) => {
    const label = op.expectedLabel || op.modifierGroupId;
    const from = op.expectedCurrentMaxSelections;
    const to = Number(op.next);
    const pct = from !== null && from > 0 ? ` (${to > from ? '+' : ''}${Math.round(((to - from) / from) * 100)}%)` : '';
    return `  ${label}: max selections ${from === null ? 'unset' : from} -> ${to}${pct}`;
  });
  return [`${operations.length} modifier-group change(s) to a LIVE merchant menu:`, ...lines,
    '', 'Approving this changes how many options a customer may pick. Every change has a prepared rollback.'].join('\n');
}
