// CLOVER FIX-BY-REPLICATION — "ok fix them based on the way we have done it in the past for our
// merchants" made real, scoped to MODIFIER-GROUP MAX-SELECTIONS (the one Clover write op that
// already exists and self-verifies: 'set-modifier-group-max-selections' in
// connectors/login-portal-registry.ts). Flow:
//   read FLAGSHIP config → read TARGET config → deterministic diff → PROPOSAL through the
//   existing connector-orchestration lane → operator APPROVES → execution drives
//   driveGovernedWrite per change with a per-change receipt on the comms ledger ('clover' OUT).
// NOTHING executes without the approve step; every failure names the operator's exact fix;
// selector drift fails closed — configuration is never invented.

import {
  readThroughGovernedSession,
  driveGovernedWrite,
  type GovernedWriteResult,
} from './governed-browser-write-runtime.js';
import { getPortalAdapter } from '../connectors/login-portal-registry.js';
import { sharedConnectorOrchestrationRuntime, type ConnectorProposal } from './connector-orchestration-runtime.js';
import { appendCommsEvent } from './comms-ledger.js';
import { normalizeTenantId } from './tenant-context.js';
import { logger } from '../utils/logging.js';

// Best-known web-dashboard path for the inventory Modifier Groups listing. The governed read is
// domain-fenced to clover.com either way; if Clover moves the page the read fails closed with a
// named detail (see parseModifierGroupRows) rather than inventing configuration.
const MODIFIER_GROUPS_URL = 'https://www.clover.com/inventory/modifier-groups';

export interface ModifierGroupConfig { groupName: string; maxSelections: number; editUrl: string | null }

export interface ModifierGroupReadResult {
  ok: boolean;
  status: 'READ_OK' | 'READ_SESSION_REQUIRED' | 'READ_BROWSER_UNAVAILABLE' | 'READ_FAILED' | 'PARSE_FAILED';
  account: string;
  groups: ModifierGroupConfig[];
  landedUrl: string | null;
  detail: string;
}

interface RawRow { cells: string[]; href: string | null }

const normalizeName = (name: string): string => name.trim().replace(/\s+/g, ' ');
const nameKey = (name: string): string => normalizeName(name).toLowerCase();
const isIntCell = (cell: string): boolean => /^\d{1,3}$/.test(cell.trim());

/**
 * Pure, deterministic parser for the scraped listing rows — fixture-testable. Two lanes:
 *  1. HEADER-MAPPED (authoritative): a header row names both a group/name column and a max
 *     column ("Max", "Max selections", "Max allowed", "Maximum"...) — columns are mapped exactly.
 *  2. SINGLE-NUMERIC-COLUMN fallback: no header, but every data row has EXACTLY ONE integer
 *     column at the same index — unambiguous, so it cannot be a min/max mix-up.
 * Anything else FAILS CLOSED with a named detail: selector drift must never invent config.
 */
export function parseModifierGroupRows(rows: RawRow[]): { ok: boolean; groups: ModifierGroupConfig[]; method: 'header' | 'single-numeric-column' | null; detail: string } {
  const cleaned = (rows ?? []).filter((row) => Array.isArray(row?.cells) && row.cells.some((cell) => String(cell ?? '').trim().length > 0));
  if (cleaned.length === 0) {
    return { ok: false, groups: [], method: null, detail: 'The page carried no table/grid rows — the modifier-groups listing did not render (selector drift or a login/landing page). Open Inventory → Modifier Groups in the Clover portal window and retry; no configuration was invented.' };
  }

  const collect = (dataRows: RawRow[], nameIdx: number, maxIdx: number): ModifierGroupConfig[] => {
    const seen = new Set<string>();
    const groups: ModifierGroupConfig[] = [];
    for (const row of dataRows) {
      const name = normalizeName(String(row.cells[nameIdx] ?? ''));
      const maxRaw = String(row.cells[maxIdx] ?? '').trim();
      if (!name || isIntCell(name) || !isIntCell(maxRaw)) continue;
      const key = nameKey(name);
      if (seen.has(key)) continue; // deterministic: first occurrence wins
      seen.add(key);
      groups.push({ groupName: name, maxSelections: Number(maxRaw), editUrl: row.href && /clover\.com/i.test(row.href) ? row.href : null });
    }
    return groups.sort((a, b) => a.groupName.localeCompare(b.groupName));
  };

  // Lane 1: header-mapped.
  for (let i = 0; i < cleaned.length; i += 1) {
    const header = cleaned[i]!.cells.map((cell) => String(cell ?? '').trim());
    const nameIdx = header.findIndex((cell) => /^(name|group|modifier group|group name)$/i.test(cell) || /\b(group|name)\b/i.test(cell) && cell.length <= 24 && !/max|min|price|item/i.test(cell));
    const maxIdx = header.findIndex((cell) => /\bmax(imum)?\b/i.test(cell) && !/\bmin/i.test(cell));
    if (nameIdx >= 0 && maxIdx >= 0 && nameIdx !== maxIdx) {
      const groups = collect(cleaned.slice(i + 1), nameIdx, maxIdx);
      if (groups.length > 0) return { ok: true, groups, method: 'header', detail: `Parsed ${groups.length} modifier group(s) via the header-mapped columns "${header[nameIdx]}" / "${header[maxIdx]}".` };
    }
  }

  // Lane 2: single-numeric-column fallback — only when EVERY multi-cell row agrees on ONE
  // integer column index (unambiguous by construction).
  const dataRows = cleaned.filter((row) => row.cells.filter((cell) => String(cell ?? '').trim()).length >= 2);
  if (dataRows.length > 0) {
    const intIdxPerRow = dataRows.map((row) => {
      const idxs = row.cells.map((cell, idx) => (isIntCell(String(cell ?? '')) ? idx : -1)).filter((idx) => idx >= 0);
      return idxs.length === 1 ? idxs[0]! : -1;
    });
    const first = intIdxPerRow[0]!;
    if (first >= 0 && intIdxPerRow.every((idx) => idx === first)) {
      const nameIdx = dataRows[0]!.cells.findIndex((cell, idx) => idx !== first && String(cell ?? '').trim().length > 0 && !isIntCell(String(cell ?? '')));
      if (nameIdx >= 0) {
        const groups = collect(dataRows, nameIdx, first);
        if (groups.length > 0) return { ok: true, groups, method: 'single-numeric-column', detail: `Parsed ${groups.length} modifier group(s) via the unambiguous single numeric column (no header present).` };
      }
    }
  }

  return { ok: false, groups: [], method: null, detail: 'Rows rendered but no Name + Max column pair was recognizable (a header naming "Max" is missing and the numeric columns are ambiguous) — Clover\'s listing layout drifted. The reader in clover-replication.ts needs its column mapping updated; no configuration was invented.' };
}

/** GOVERNED READ of one account's modifier-group configuration {groupName, maxSelections}.
 *  Read-only, domain-fenced, session-required — no live session fails closed with the session
 *  lane's own honest reason (which names the fix: open the portal, sign in once). */
export async function readModifierGroupConfig(input: { tenantId: string; account: string; userId?: string }): Promise<ModifierGroupReadResult> {
  const tenantId = normalizeTenantId(input.tenantId);
  const account = String(input.account ?? '').trim() || 'default';
  const adapter = getPortalAdapter('clover');
  if (!adapter) return { ok: false, status: 'READ_FAILED', account, groups: [], landedUrl: null, detail: 'Clover portal adapter is not registered.' };

  const read = await readThroughGovernedSession<RawRow[]>({
    provider: 'clover', adapter, tenantId, account, domain: '', userId: input.userId,
    url: MODIFIER_GROUPS_URL,
    read: async (page: any) => {
      // Snapshot generic table/grid rows (text + first link only) — parsing stays server-side
      // and deterministic. Runs in the BROWSER; DOM is reached via globalThis so server-side
      // tsc (no DOM lib) stays clean.
      return page.evaluate(() => {
        const g: any = globalThis as any;
        const doc = g.document;
        if (!doc) return [];
        const out: Array<{ cells: string[]; href: string | null }> = [];
        const harvest = (rowEls: any[], cellSelector: string) => {
          for (const row of rowEls.slice(0, 400)) {
            const cells = Array.from(row.querySelectorAll(cellSelector)).map((cell: any) => String(cell.textContent || '').trim()).slice(0, 12);
            const link = row.querySelector('a[href]');
            if (cells.some((cell: string) => cell)) out.push({ cells, href: link ? String(link.href) : null });
          }
        };
        harvest(Array.from(doc.querySelectorAll('table tr')), 'th,td');
        if (out.length === 0) harvest(Array.from(doc.querySelectorAll('[role="row"]')), '[role="columnheader"],[role="cell"],[role="gridcell"]');
        return out.slice(0, 400);
      });
    },
  });

  if (!read.ok || read.data === null) {
    return { ok: false, status: read.status, account, groups: [], landedUrl: read.landedUrl, detail: read.reason };
  }
  const parsed = parseModifierGroupRows(read.data);
  if (!parsed.ok) return { ok: false, status: 'PARSE_FAILED', account, groups: [], landedUrl: read.landedUrl, detail: parsed.detail };
  return { ok: true, status: 'READ_OK', account, groups: parsed.groups, landedUrl: read.landedUrl, detail: parsed.detail };
}

export interface ReplicationChange { groupName: string; from: number; to: number; editUrl: string | null }
export interface ReplicationDiff {
  changes: ReplicationChange[];
  missingFromTarget: string[]; // flagship groups the target does not have — creation is OUT of scope, named honestly
  extraInTarget: string[];     // target groups the flagship does not have — left untouched, named
  matching: number;
}

/** Deterministic diff: for every flagship group present on the target (by normalized name) whose
 *  max-selections differs, one {groupName, from, to}. Pure function — fixture-testable. */
export function diffAgainstFlagship(flagshipConfig: ModifierGroupConfig[], targetConfig: ModifierGroupConfig[]): ReplicationDiff {
  const targetByKey = new Map<string, ModifierGroupConfig>();
  for (const group of targetConfig) {
    const key = nameKey(group.groupName);
    if (!targetByKey.has(key)) targetByKey.set(key, group);
  }
  const flagshipKeys = new Set<string>();
  const changes: ReplicationChange[] = [];
  const missingFromTarget: string[] = [];
  let matching = 0;
  const seen = new Set<string>();
  for (const flagship of flagshipConfig) {
    const key = nameKey(flagship.groupName);
    if (seen.has(key)) continue;
    seen.add(key);
    flagshipKeys.add(key);
    const target = targetByKey.get(key);
    if (!target) { missingFromTarget.push(normalizeName(flagship.groupName)); continue; }
    if (target.maxSelections === flagship.maxSelections) { matching += 1; continue; }
    changes.push({ groupName: normalizeName(target.groupName), from: target.maxSelections, to: flagship.maxSelections, editUrl: target.editUrl });
  }
  const extraInTarget = [...targetByKey.entries()].filter(([key]) => !flagshipKeys.has(key)).map(([, group]) => normalizeName(group.groupName));
  return {
    changes: changes.sort((a, b) => a.groupName.localeCompare(b.groupName)),
    missingFromTarget: missingFromTarget.sort((a, b) => a.localeCompare(b)),
    extraInTarget: extraInTarget.sort((a, b) => a.localeCompare(b)),
    matching,
  };
}

export interface ReplicationProposalResult {
  status: 'PROPOSED' | 'NO_DRIFT' | 'READ_FAILED' | 'REFUSED';
  spoken: string;
  flagshipAccount: string;
  targetAccount: string;
  diff: ReplicationDiff | null;
  flagshipRead: ModifierGroupReadResult | null;
  targetRead: ModifierGroupReadResult | null;
  proposalId: string | null;
  detail: string;
}

/** Read flagship + target, diff, and create a proposal through the EXISTING connector-
 *  orchestration lane. NEVER executes — the operator must approve (POST
 *  /api/connector-orchestration/proposals/:id/approve) and then explicitly execute. */
export async function proposeReplication(input: { tenantId: string; userId: string; flagshipAccount: string; targetAccount: string }): Promise<ReplicationProposalResult> {
  const tenantId = normalizeTenantId(input.tenantId);
  const flagshipAccount = String(input.flagshipAccount ?? '').trim();
  const targetAccount = String(input.targetAccount ?? '').trim();
  const base = { flagshipAccount, targetAccount, diff: null, flagshipRead: null, targetRead: null, proposalId: null };
  if (!flagshipAccount || !targetAccount) {
    return { ...base, status: 'REFUSED', spoken: 'I need both accounts named.', detail: 'Pass flagshipAccount and targetAccount (the portal-session account keys).' };
  }
  if (flagshipAccount === targetAccount) {
    return { ...base, status: 'REFUSED', spoken: 'Flagship and target are the same account — nothing to replicate.', detail: 'flagshipAccount and targetAccount must differ.' };
  }

  const flagshipRead = await readModifierGroupConfig({ tenantId, account: flagshipAccount, userId: input.userId });
  if (!flagshipRead.ok) {
    return { ...base, flagshipRead, status: 'READ_FAILED', spoken: `I could not read the flagship account: ${flagshipRead.detail}`, detail: flagshipRead.detail };
  }
  const targetRead = await readModifierGroupConfig({ tenantId, account: targetAccount, userId: input.userId });
  if (!targetRead.ok) {
    return { ...base, flagshipRead, targetRead, status: 'READ_FAILED', spoken: `I could not read the target account: ${targetRead.detail}`, detail: targetRead.detail };
  }

  const diff = diffAgainstFlagship(flagshipRead.groups, targetRead.groups);
  if (diff.changes.length === 0) {
    const extras = diff.missingFromTarget.length > 0 ? ` ${diff.missingFromTarget.length} flagship group(s) are missing on the target — creating groups is out of scope for this lane.` : '';
    return { ...base, flagshipRead, targetRead, diff, status: 'NO_DRIFT', spoken: `${targetAccount} already matches the flagship on max-selections (${diff.matching} group(s) checked).${extras}`, detail: `No max-selections drift between ${flagshipAccount} and ${targetAccount}.` };
  }

  const proposal = sharedConnectorOrchestrationRuntime.createProposal({
    tenantId,
    adapterId: 'clover',
    actionKind: 'apply',
    naturalLanguageRequest: `Replicate flagship ${flagshipAccount} modifier-group max-selections onto ${targetAccount}: ${diff.changes.map((change) => `${change.groupName} ${change.from}→${change.to}`).join(', ')}`.slice(0, 500),
    payload: {
      kind: 'clover-replication',
      providerServiceId: 'clover',
      providerActionId: 'applyMenuChanges',
      flagshipAccount,
      targetAccount,
      changes: diff.changes,
      rollbackPlan: diff.changes.map((change) => `Set ${change.groupName} max-selections back to ${change.from} on ${targetAccount}`),
    },
    owner: String(input.userId ?? '').trim() || 'operator',
    resources: diff.changes.map((change) => `modifier-group:${change.groupName}`),
    blockers: [],
  });

  logger.info('clover-replication', `proposed ${diff.changes.length} change(s) ${flagshipAccount} → ${targetAccount}`, { proposalId: proposal.proposalId });
  return {
    ...base,
    flagshipRead, targetRead, diff,
    proposalId: proposal.proposalId,
    status: 'PROPOSED',
    spoken: `${diff.changes.length} modifier group(s) on ${targetAccount} differ from the flagship. I drafted the fix — approve the proposal and I will drive it through the governed portal.`,
    detail: `Proposal ${proposal.proposalId} created (state PROPOSED). Approve via POST /api/connector-orchestration/proposals/${proposal.proposalId}/approve {operatorConfirmed:true}, then execute via POST /api/comms/clover/replicate/${proposal.proposalId}/execute {operatorConfirmed:true}. Nothing runs until then.`,
  };
}

export interface ReplicationExecuteResult {
  status: 'EXECUTED' | 'REFUSED';
  spoken: string;
  proposalId: string;
  applied: number;
  failed: number;
  results: Array<{ groupName: string; from: number; to: number; outcome: 'APPLIED' | 'FAILED'; detail: string; landedUrl: string | null }>;
  detail: string;
}

function validChange(value: unknown): value is ReplicationChange {
  const change = value as ReplicationChange;
  return Boolean(change) && typeof change.groupName === 'string' && change.groupName.trim().length > 0
    && Number.isInteger(change.from) && Number.isInteger(change.to) && change.to >= 1
    && (change.editUrl === null || typeof change.editUrl === 'string');
}

/** EXECUTE an APPROVED replication proposal: flip it APPROVED→EXECUTED FIRST (at-most-once —
 *  the proposal state machine is the replay guard), then drive one governed write per change
 *  through the self-verifying 'set-modifier-group-max-selections' op, appending a per-change
 *  receipt to the comms ledger as a 'clover' OUT event. Refuses, with the exact fix named,
 *  when the proposal is missing, not this lane's, or NOT APPROVED. */
export async function executeReplicationProposal(input: { tenantId: string; userId: string; proposalId: string; operatorConfirmed: boolean }): Promise<ReplicationExecuteResult> {
  const tenantId = normalizeTenantId(input.tenantId);
  const proposalId = String(input.proposalId ?? '').trim();
  const refuse = (spoken: string, detail: string): ReplicationExecuteResult => ({ status: 'REFUSED', spoken, proposalId, applied: 0, failed: 0, results: [], detail });

  if (input.operatorConfirmed !== true) {
    return refuse('Executing replication drives real Clover writes — I need your explicit confirmation.', 'Pass operatorConfirmed:true to execute an APPROVED replication proposal.');
  }
  const proposal: ConnectorProposal | null = sharedConnectorOrchestrationRuntime.getProposal(tenantId, proposalId);
  if (!proposal) return refuse('I cannot find that replication proposal.', `No proposal ${proposalId} for this tenant. Create one via POST /api/comms/clover/replicate first.`);
  const payload = proposal.payload as { kind?: unknown; targetAccount?: unknown; flagshipAccount?: unknown; changes?: unknown };
  if (proposal.adapterId !== 'clover' || payload.kind !== 'clover-replication') {
    return refuse('That proposal is not a Clover replication.', `Proposal ${proposalId} was not created by the replication lane; this executor only drives clover-replication proposals.`);
  }
  if (proposal.state !== 'APPROVED') {
    return refuse(
      proposal.state === 'EXECUTED' ? 'That replication already ran — receipts are on the ledger.' : 'That proposal is not approved yet — nothing was written.',
      proposal.state === 'PROPOSED'
        ? `Proposal ${proposalId} is PROPOSED. Approve it first: POST /api/connector-orchestration/proposals/${proposalId}/approve {operatorConfirmed:true}, then re-run this execute.`
        : `Proposal ${proposalId} is ${proposal.state}; only an APPROVED proposal executes, and each proposal executes at most once.`,
    );
  }
  const targetAccount = String(payload.targetAccount ?? '').trim();
  const changes = Array.isArray(payload.changes) ? payload.changes : [];
  if (!targetAccount || changes.length === 0 || !changes.every(validChange)) {
    return refuse('That proposal\'s change list is malformed — nothing was written.', `Proposal ${proposalId} carries no valid {groupName, from, to} changes; re-propose via POST /api/comms/clover/replicate.`);
  }
  const adapter = getPortalAdapter('clover');
  if (!adapter) return refuse('The Clover portal adapter is missing.', 'Clover portal adapter is not registered.');

  // AT-MOST-ONCE: consume the approval BEFORE driving any external write. A crash mid-run
  // leaves receipts for what ran; the fix is a fresh propose→diff (it shows remaining drift).
  sharedConnectorOrchestrationRuntime.completeExternalExecution({
    tenantId, proposalId,
    summary: `Clover replication executing through the governed login portal: ${changes.length} modifier-group max-selections change(s) onto ${targetAccount}.`,
  });

  const results: ReplicationExecuteResult['results'] = [];
  let applied = 0;
  let failed = 0;
  for (const change of changes as ReplicationChange[]) {
    let write: GovernedWriteResult;
    try {
      write = await driveGovernedWrite({
        provider: 'clover', adapter,
        action: 'set-modifier-group-max-selections',
        params: { maxSelections: change.to, adminUrl: change.editUrl ?? '', groupName: change.groupName },
        domain: '', account: targetAccount,
        tenantId, userId: input.userId, operatorConfirmed: true,
      });
    } catch (error) {
      write = { provider: 'clover', account: targetAccount, action: 'set-modifier-group-max-selections', status: 'WRITE_FAILED', applied: false, landedUrl: null, reason: error instanceof Error ? error.message : String(error), auditRecordId: null, auditHash: null };
    }
    const outcome = write.applied ? 'APPLIED' as const : 'FAILED' as const;
    if (write.applied) applied += 1; else failed += 1;
    results.push({ groupName: change.groupName, from: change.from, to: change.to, outcome, detail: write.reason.slice(0, 200), landedUrl: write.landedUrl });
    // Per-change receipt on the comms ledger — the report surfaces exactly what was done.
    appendCommsEvent({
      tenantId, channel: 'clover', direction: 'OUT',
      contactHandle: targetAccount, contactLabel: `Clover ${targetAccount}`,
      threadKey: `clover-replication:${proposalId}`,
      summary: `replication ${change.groupName}: max ${change.from}→${change.to} — ${outcome === 'APPLIED' ? `landed (${write.landedUrl ?? 'verified'})` : `failed: ${write.reason.slice(0, 160)}`}`,
      state: 'NEW',
    });
  }

  logger.info('clover-replication', `executed proposal ${proposalId}: ${applied} applied, ${failed} failed of ${changes.length}`);
  const parts: string[] = [];
  if (applied > 0) parts.push(`Applied ${applied} change${applied === 1 ? '' : 's'} on ${targetAccount}.`);
  if (failed > 0) parts.push(`${failed} did not land — the reasons are on the receipts.`);
  return {
    status: 'EXECUTED', spoken: parts.join(' ') || 'Nothing ran.',
    proposalId, applied, failed, results,
    detail: `Proposal ${proposalId} consumed (EXECUTED); ${applied}/${changes.length} change(s) verified landed. Receipts appended to the comms ledger as 'clover' OUT events.`,
  };
}
