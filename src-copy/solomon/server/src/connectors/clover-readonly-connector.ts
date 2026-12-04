export type CloverMerchantIdStatus = 'CONFIGURED' | 'DISCOVERED' | 'NOT_CONFIGURED' | 'UNKNOWN';
export type CloverMenuReadStatus = 'NOT_RUN' | 'READ_READY' | 'READ_SUCCEEDED' | 'READ_FAILED_CLOSED' | 'CONNECTOR_NOT_CONFIGURED' | 'BLOCKED_CREDENTIALS_NOT_CONFIGURED';
export type CloverMenuMatchStatus = 'NOT_SEARCHED' | 'FOUND_EXACT' | 'FOUND_FUZZY' | 'AMBIGUOUS' | 'NOT_FOUND' | 'SNAPSHOT_UNAVAILABLE';
export type CloverMenuValidationStatus = 'NOT_VALIDATED' | 'VALIDATED_AGAINST_CONNECTOR_STATE' | 'VALIDATED_AGAINST_FIXTURE_STATE' | 'NEEDS_CONNECTOR_SNAPSHOT' | 'AMBIGUOUS_TARGET' | 'TARGET_ITEM_NOT_FOUND' | 'MODIFIER_GROUP_NOT_FOUND' | 'CAPABILITY_NOT_PROVEN' | 'FAILED_CLOSED';
export type CloverDryRunDiffStatus = 'NOT_READY' | 'DRY_RUN_READY' | 'DRY_RUN_BLOCKED_SNAPSHOT_UNAVAILABLE' | 'DRY_RUN_BLOCKED_AMBIGUOUS_TARGET' | 'DRY_RUN_BLOCKED_TARGET_NOT_FOUND' | 'DRY_RUN_BLOCKED_CAPABILITY_NOT_PROVEN' | 'FAILED_CLOSED';

export interface CloverModifierOptionSnapshot { label: string; optionId?: string; /** The modifier's up-charge in integer cents, when the read carried it. Optional so existing snapshots are unchanged and a missing price is never fabricated as 0. */ priceCents?: number; }
export interface CloverModifierGroupSnapshot { label: string; modifierGroupId?: string; maxSelections?: number; minSelections?: number; options: CloverModifierOptionSnapshot[]; customizableAnyOptions?: boolean; }
export interface CloverMenuItemSnapshot {
  label: string;
  itemId?: string;
  modifierGroups: CloverModifierGroupSnapshot[];
  /** Price in integer cents, when the read carried it. Optional so existing snapshots are unchanged. */
  priceCents?: number;
  /** Whether the item is hidden from the customer-facing menu. */
  hidden?: boolean;
}

export interface CloverReadOnlySnapshot {
  snapshotId: string;
  workspaceProfileId?: string;
  merchantName: string;
  merchantIdStatus: CloverMerchantIdStatus;
  menuReadStatus: CloverMenuReadStatus;
  items: CloverMenuItemSnapshot[];
  rawConnectorPayloadStored: false;
  rawSecretsStored: false;
  writeEnabled: false;
  applyEnabled: false;
  fixtureMode?: boolean;
  liveCloverIngestionClaimed: false;
}

export interface CloverValidatedMenuTarget {
  merchantName: string;
  merchantIdStatus: CloverMerchantIdStatus;
  targetItemLabel: string;
  targetItemMatchStatus: CloverMenuMatchStatus;
  targetItemId?: string;
  targetModifierGroupLabel: string;
  targetModifierGroupMatchStatus: CloverMenuMatchStatus;
  targetModifierGroupId?: string;
  targetOptionLabels: string[];
  targetOptionIds?: string[];
  currentMaxSelections?: number;
  requestedMaxSelections: number;
  customizableAnyOptions: boolean;
  validationStatus: CloverMenuValidationStatus;
  rawConnectorPayloadStored: false;
  fabricatedTargetIds: false;
  googleEvidenceValidatedCloverState: false;
  applyEnabled: false;
  fixtureMode?: boolean;
  liveCloverIngestionClaimed: false;
}

export interface CloverValidatedDryRunDiff {
  diffId: string;
  merchantName: string;
  sourceSnapshotId: string;
  targetItemLabel: string;
  targetItemId?: string;
  targetModifierGroupLabel: string;
  targetModifierGroupId?: string;
  operation: 'UPDATE_MODIFIER_GROUP_MAX_SELECTIONS';
  currentState: { maxSelections?: number; minSelections?: number; optionLabels: string[]; optionCount?: number };
  proposedState: { maxSelections: 3; customizableAnyOptions: true; optionLabels: string[]; optionCount?: number };
  validationStatus: CloverMenuValidationStatus;
  diffStatus: CloverDryRunDiffStatus;
  rollbackPlan: { available: boolean; summary: string; previousMaxSelections?: number };
  executionAllowed: false;
  confirmationRequired: true;
  auditRequired: true;
  rawConnectorPayloadStored: false;
  applyEnabled: false;
  controlledValidationReadinessClaimed: false;
  googleEvidenceValidatedCloverState: false;
  fixtureMode?: boolean;
  liveCloverIngestionClaimed: false;
}
