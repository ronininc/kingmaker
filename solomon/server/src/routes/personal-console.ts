import express from 'express';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildDonatitaCloverSnapshotFixture, buildValidatedDryRunDiff, buildValidatedMenuTarget } from '../connectors/clover-menu-snapshot-diff.js';

type SourceType = 'PROJECT_TWIN' | 'VOICE_RUNTIME' | 'MERCHANT_OPS' | 'GOOGLE_EVIDENCE' | 'CLOVER_DRY_RUN' | 'BACK_BURNER' | 'CONTROLLED_COMMANDS' | 'SCREENSHOT_GALLERY';
type SourceStatus = 'NOT_REQUESTED' | 'REQUESTING' | 'AVAILABLE' | 'PARTIAL' | 'UNAVAILABLE' | 'CONFIG_HOLD' | 'FAILED_CLOSED';

export const personalConsoleRouter = express.Router();

const now = () => new Date().toISOString();

function source(input: { sourceType: SourceType; status: SourceStatus; liveRuntimeBacked?: boolean; fixtureBacked?: boolean; summary: string; unavailableReason?: string; evidencePacketId?: string }) {
  return {
    sourceId: `personal-console-${input.sourceType.toLowerCase().replace(/_/g, '-')}`,
    sourceType: input.sourceType,
    status: input.status,
    liveRuntimeBacked: Boolean(input.liveRuntimeBacked),
    fixtureBacked: Boolean(input.fixtureBacked),
    lastCheckedAt: now(),
    evidencePacketId: input.evidencePacketId,
    summary: input.summary,
    unavailableReason: input.unavailableReason,
    rawContentStored: false,
    rawSecretsStored: false,
    writeEnabled: false,
    applyEnabled: false,
    autoExecutionAllowed: false,
    controlledValidationReadinessClaimed: false,
  };
}

function screenshotGallerySource() {
  const manifestPath = resolve(process.cwd(), 'docs/interface-snapshots/interface-snapshot-manifest.json');
  if (!existsSync(manifestPath)) {
    return source({ sourceType: 'SCREENSHOT_GALLERY', status: 'UNAVAILABLE', summary: 'Screenshot gallery manifest is unavailable; no screenshot state is fabricated.', unavailableReason: 'docs/interface-snapshots/interface-snapshot-manifest.json not found.' });
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { screenshots?: Array<{ captured?: boolean; captureMode?: string }> };
  const count = manifest.screenshots?.length ?? 0;
  const captured = manifest.screenshots?.filter((entry) => entry.captured).length ?? 0;
  return source({ sourceType: 'SCREENSHOT_GALLERY', status: captured > 0 ? 'PARTIAL' : 'AVAILABLE', liveRuntimeBacked: true, summary: `Screenshot gallery manifest detected with ${count} interface entries and ${captured} browser-rendered PNG captures. Browser-rendered PNG capture may remain unavailable in Codex/Linux.`, evidencePacketId: 'docs-interface-snapshot-manifest' });
}

function cloverFixtureSources() {
  const snapshot = buildDonatitaCloverSnapshotFixture();
  const target = buildValidatedMenuTarget(snapshot, { targetItemLabel: 'chilaquiles', targetModifierGroupLabel: 'proteins', requestedMaxSelections: 3, customizableAnyOptions: true });
  const diff = buildValidatedDryRunDiff(snapshot, target, { requestedMaxSelections: 3, customizableAnyOptions: true });
  return {
    merchantOps: source({ sourceType: 'MERCHANT_OPS', status: 'AVAILABLE', fixtureBacked: true, summary: `Merchant Ops fixture path available for ${target.merchantName}; validation=${target.validationStatus}; no live Clover connector claim.`, evidencePacketId: target.validationStatus }),
    clover: source({ sourceType: 'CLOVER_DRY_RUN', status: diff.diffStatus === 'DRY_RUN_READY' ? 'AVAILABLE' : 'PARTIAL', fixtureBacked: true, summary: `Clover dry-run fixture diff ${diff.diffId} status=${diff.diffStatus}; executionAllowed=${diff.executionAllowed}; applyEnabled=${diff.applyEnabled}.`, evidencePacketId: diff.diffId }),
  };
}

personalConsoleRouter.get('/runtime-bridge', (_req, res) => {
  const checkedAt = now();
  const { merchantOps, clover } = cloverFixtureSources();
  const sources = [
    source({ sourceType: 'PROJECT_TWIN', status: 'CONFIG_HOLD', summary: 'Active Project Twin summary is config-held unless a current shell session provides an activeProjectTwinId; no Project Twin state is fabricated.', unavailableReason: 'No active Project Twin id supplied to this read-only bridge.' }),
    source({ sourceType: 'VOICE_RUNTIME', status: 'PARTIAL', liveRuntimeBacked: true, summary: 'Voice runtime proof routes exist; diagnostics remain bounded to aggregate/no-token proof state and do not persist raw audio or raw transcripts by default.', evidencePacketId: 'voice-runtime-proof-diagnostics' }),
    merchantOps,
    source({ sourceType: 'GOOGLE_EVIDENCE', status: 'CONFIG_HOLD', summary: 'Google Workspace evidence bridge model is present, but this runtime bridge does not call live Google connectors or claim live connector state.', unavailableReason: 'Live Google connector read not requested or proven by this bridge.' }),
    clover,
    source({ sourceType: 'BACK_BURNER', status: 'CONFIG_HOLD', summary: 'Back Burner review packet visibility is config-held until an active Project Twin runtime packet is loaded; no idle work is started.', unavailableReason: 'No active Project Twin Back Burner packet supplied.' }),
    source({ sourceType: 'CONTROLLED_COMMANDS', status: 'CONFIG_HOLD', summary: 'Controlled command registry is visible as governed configuration only; this bridge does not execute commands or mutate device state.', unavailableReason: 'Execution is intentionally disabled/config-held from this read-only summary.' }),
    screenshotGallerySource(),
  ];
  res.json({ ok: true, data: {
    bridgeId: 'personal-console-runtime-bridge',
    sources,
    activeMerchantContext: 'Doña Tita / Donatita fixture context only; not live Clover state.',
    voiceProofSummary: sources.find((entry) => entry.sourceType === 'VOICE_RUNTIME')?.summary,
    googleEvidenceSummary: sources.find((entry) => entry.sourceType === 'GOOGLE_EVIDENCE')?.summary,
    cloverDryRunSummary: clover.summary,
    backBurnerSummary: sources.find((entry) => entry.sourceType === 'BACK_BURNER')?.summary,
    controlledCommandSummary: sources.find((entry) => entry.sourceType === 'CONTROLLED_COMMANDS')?.summary,
    screenshotGallerySummary: sources.find((entry) => entry.sourceType === 'SCREENSHOT_GALLERY')?.summary,
    checkedAt,
    truthBoundaries: { readOnlyBridge: true, noAutoExecution: true, noConnectorWrites: true, noRawAudioStorage: true, noRawTranscriptStorageByDefault: true, noControlledValidationReadinessClaim: true },
  } });
});
