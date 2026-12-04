import type { CloverMenuItemSnapshot, CloverModifierGroupSnapshot, CloverReadOnlySnapshot, CloverValidatedDryRunDiff, CloverValidatedMenuTarget } from './clover-readonly-connector.js';

export interface CloverMenuIntent { merchantName?: string; targetItemLabel: string; targetModifierGroupLabel: string; requestedMaxSelections?: number; customizableAnyOptions?: boolean; googleEvidenceBundle?: unknown; }
export interface CloverDesiredChange { requestedMaxSelections?: 3; customizableAnyOptions?: true; }

type Match<T> = { status: CloverValidatedMenuTarget['targetItemMatchStatus']; candidate?: T };

export function normalizeMenuLabel(label: string): string {
  return String(label ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function findByLabel<T extends { label: string }>(items: T[], label: string): Match<T> {
  const normalized = normalizeMenuLabel(label);
  const exact = items.filter((item) => normalizeMenuLabel(item.label) === normalized);
  if (exact.length === 1) return { status: 'FOUND_EXACT', candidate: exact[0] };
  if (exact.length > 1) return { status: 'AMBIGUOUS' };
  const fuzzy = items.filter((item) => normalizeMenuLabel(item.label).includes(normalized) || normalized.includes(normalizeMenuLabel(item.label)));
  if (fuzzy.length === 1) return { status: 'FOUND_FUZZY', candidate: fuzzy[0] };
  if (fuzzy.length > 1) return { status: 'AMBIGUOUS' };
  return { status: 'NOT_FOUND' };
}

export function findMenuItemInSnapshot(snapshot: CloverReadOnlySnapshot | null | undefined, targetItemLabel: string): Match<CloverMenuItemSnapshot> {
  if (!snapshot) return { status: 'SNAPSHOT_UNAVAILABLE' };
  return findByLabel(snapshot.items, targetItemLabel);
}

export function findModifierGroupForItem(snapshot: CloverReadOnlySnapshot | null | undefined, item: CloverMenuItemSnapshot | undefined, targetModifierGroupLabel: string): Match<CloverModifierGroupSnapshot> {
  if (!snapshot || !item) return { status: 'SNAPSHOT_UNAVAILABLE' };
  return findByLabel(item.modifierGroups, targetModifierGroupLabel);
}

function blockedTarget(status: CloverValidatedMenuTarget['validationStatus'], intent: CloverMenuIntent, snapshot?: CloverReadOnlySnapshot | null, itemStatus: CloverValidatedMenuTarget['targetItemMatchStatus'] = 'SNAPSHOT_UNAVAILABLE', groupStatus: CloverValidatedMenuTarget['targetModifierGroupMatchStatus'] = 'SNAPSHOT_UNAVAILABLE'): CloverValidatedMenuTarget {
  return { merchantName: snapshot?.merchantName ?? intent.merchantName ?? 'Unknown merchant', merchantIdStatus: snapshot?.merchantIdStatus ?? 'UNKNOWN', targetItemLabel: intent.targetItemLabel, targetItemMatchStatus: itemStatus, targetModifierGroupLabel: intent.targetModifierGroupLabel, targetModifierGroupMatchStatus: groupStatus, targetOptionLabels: [], requestedMaxSelections: intent.requestedMaxSelections ?? 3, customizableAnyOptions: intent.customizableAnyOptions ?? true, validationStatus: status, rawConnectorPayloadStored: false, fabricatedTargetIds: false, googleEvidenceValidatedCloverState: false, applyEnabled: false, fixtureMode: snapshot?.fixtureMode, liveCloverIngestionClaimed: false };
}

export function buildValidatedMenuTarget(snapshot: CloverReadOnlySnapshot | null | undefined, intent: CloverMenuIntent): CloverValidatedMenuTarget {
  if (!snapshot) return blockedTarget('NEEDS_CONNECTOR_SNAPSHOT', intent, null);
  if (snapshot.menuReadStatus !== 'READ_SUCCEEDED' && snapshot.menuReadStatus !== 'READ_READY') return blockedTarget('NEEDS_CONNECTOR_SNAPSHOT', intent, snapshot);
  const itemMatch = findMenuItemInSnapshot(snapshot, intent.targetItemLabel);
  if (itemMatch.status === 'AMBIGUOUS') return blockedTarget('AMBIGUOUS_TARGET', intent, snapshot, itemMatch.status);
  if (itemMatch.status === 'NOT_FOUND') return blockedTarget('TARGET_ITEM_NOT_FOUND', intent, snapshot, itemMatch.status);
  if (!itemMatch.candidate) return blockedTarget('NEEDS_CONNECTOR_SNAPSHOT', intent, snapshot, itemMatch.status);
  const groupMatch = findModifierGroupForItem(snapshot, itemMatch.candidate, intent.targetModifierGroupLabel);
  if (groupMatch.status === 'AMBIGUOUS') return blockedTarget('AMBIGUOUS_TARGET', intent, snapshot, itemMatch.status, groupMatch.status);
  if (groupMatch.status === 'NOT_FOUND') return blockedTarget('MODIFIER_GROUP_NOT_FOUND', intent, snapshot, itemMatch.status, groupMatch.status);
  if (!groupMatch.candidate) return blockedTarget('MODIFIER_GROUP_NOT_FOUND', intent, snapshot, itemMatch.status, groupMatch.status);
  return { merchantName: snapshot.merchantName, merchantIdStatus: snapshot.merchantIdStatus, targetItemLabel: itemMatch.candidate.label, targetItemMatchStatus: itemMatch.status, targetItemId: itemMatch.candidate.itemId, targetModifierGroupLabel: groupMatch.candidate.label, targetModifierGroupMatchStatus: groupMatch.status, targetModifierGroupId: groupMatch.candidate.modifierGroupId, targetOptionLabels: groupMatch.candidate.options.map((option) => option.label), targetOptionIds: groupMatch.candidate.options.map((option) => option.optionId).filter((id): id is string => Boolean(id)), currentMaxSelections: groupMatch.candidate.maxSelections, requestedMaxSelections: intent.requestedMaxSelections ?? 3, customizableAnyOptions: intent.customizableAnyOptions ?? true, validationStatus: snapshot.fixtureMode ? 'VALIDATED_AGAINST_FIXTURE_STATE' : 'VALIDATED_AGAINST_CONNECTOR_STATE', rawConnectorPayloadStored: false, fabricatedTargetIds: false, googleEvidenceValidatedCloverState: false, applyEnabled: false, fixtureMode: snapshot.fixtureMode, liveCloverIngestionClaimed: false };
}

export function buildValidatedDryRunDiff(snapshot: CloverReadOnlySnapshot | null | undefined, validatedTarget: CloverValidatedMenuTarget, desiredChange: CloverDesiredChange = {}): CloverValidatedDryRunDiff {
  const ready = validatedTarget.validationStatus === 'VALIDATED_AGAINST_FIXTURE_STATE' || validatedTarget.validationStatus === 'VALIDATED_AGAINST_CONNECTOR_STATE';
  const blockedStatus = validatedTarget.validationStatus === 'AMBIGUOUS_TARGET' ? 'DRY_RUN_BLOCKED_AMBIGUOUS_TARGET' : validatedTarget.validationStatus === 'TARGET_ITEM_NOT_FOUND' || validatedTarget.validationStatus === 'MODIFIER_GROUP_NOT_FOUND' ? 'DRY_RUN_BLOCKED_TARGET_NOT_FOUND' : validatedTarget.validationStatus === 'CAPABILITY_NOT_PROVEN' ? 'DRY_RUN_BLOCKED_CAPABILITY_NOT_PROVEN' : validatedTarget.validationStatus === 'FAILED_CLOSED' ? 'FAILED_CLOSED' : 'DRY_RUN_BLOCKED_SNAPSHOT_UNAVAILABLE';
  const optionLabels = validatedTarget.targetOptionLabels;
  return { diffId: `clover_dry_run_diff_${Date.now().toString(36)}`, merchantName: validatedTarget.merchantName, sourceSnapshotId: snapshot?.snapshotId ?? 'snapshot-unavailable', targetItemLabel: validatedTarget.targetItemLabel, targetItemId: validatedTarget.targetItemId, targetModifierGroupLabel: validatedTarget.targetModifierGroupLabel, targetModifierGroupId: validatedTarget.targetModifierGroupId, operation: 'UPDATE_MODIFIER_GROUP_MAX_SELECTIONS', currentState: { maxSelections: validatedTarget.currentMaxSelections, optionLabels, optionCount: optionLabels.length }, proposedState: { maxSelections: desiredChange.requestedMaxSelections ?? 3, customizableAnyOptions: desiredChange.customizableAnyOptions ?? true, optionLabels, optionCount: optionLabels.length }, validationStatus: validatedTarget.validationStatus, diffStatus: ready ? 'DRY_RUN_READY' : blockedStatus, rollbackPlan: { available: ready, summary: ready ? `Rollback would restore previous maxSelections=${validatedTarget.currentMaxSelections ?? 'unknown'} for ${validatedTarget.targetModifierGroupLabel}.` : 'Rollback unavailable because the dry-run diff is blocked before validation.', previousMaxSelections: validatedTarget.currentMaxSelections }, executionAllowed: false, confirmationRequired: true, auditRequired: true, rawConnectorPayloadStored: false, applyEnabled: false, controlledValidationReadinessClaimed: false, googleEvidenceValidatedCloverState: false, fixtureMode: validatedTarget.fixtureMode, liveCloverIngestionClaimed: false };
}

export function buildDonatitaCloverSnapshotFixture(): CloverReadOnlySnapshot {
  return { snapshotId: 'fixture-clover-snapshot-donatita-menu', merchantName: 'Doña Tita / Donatita', merchantIdStatus: 'DISCOVERED', menuReadStatus: 'READ_SUCCEEDED', rawConnectorPayloadStored: false, rawSecretsStored: false, writeEnabled: false, applyEnabled: false, fixtureMode: true, liveCloverIngestionClaimed: false, items: [{ label: 'chilaquiles', itemId: 'fixture-clover-item-chilaquiles', modifierGroups: [{ label: 'proteins', modifierGroupId: 'fixture-clover-modifier-group-proteins', maxSelections: 1, minSelections: 0, customizableAnyOptions: true, options: ['chicken', 'steak', 'pork', 'chorizo', 'vegetarian'].map((label) => ({ label, optionId: `fixture-clover-option-${label}` })) }] }] };
}
