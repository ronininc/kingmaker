import type { FirstRunPhase, FirstRunState } from '../../../contracts/types.js';
import { getDb, withFailClosed } from './db.js';
import { logger } from '../utils/logging.js';
import { isFabricationOnlyEdition } from '../runtime/edition-profile.js';
import { resolveRuntimeSurface } from '../runtime/runtime-surface.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getDataRoot } from '../utils/runtime-paths.js';
import { sealKeyFirstRunNotice } from './sealed-storage.js';

const FIRST_RUN_ROW_ID = 'runtime';
export const CURRENT_TERMS_VERSION = '2026-04-05';

interface FirstRunRow {
  id: string;
  installed: number;
  installedAt: string | null;
  termsAccepted: number;
  termsAcceptedAt: string | null;
  termsVersion: string;
  onboardingComplete: number;
  onboardingCompletedAt: string | null;
  setupAccelerationComplete: number;
  setupAccelerationCompletedAt: string | null;
  firstConnectorConfigured: number;
  firstConnectorId: string | null;
  firstActivationTimestamp: string | null;
  lastUpdatedAt: string;
}

function currentTimestamp(): string {
  return new Date().toISOString();
}

function ensureFirstRunRow(): void {
  withFailClosed('ensureFirstRunRow', () => {
    const db = getDb();
    db.prepare(`
      INSERT OR IGNORE INTO first_run_state (
        id,
        installed,
        installedAt,
        termsAccepted,
        termsAcceptedAt,
        termsVersion,
        onboardingComplete,
        onboardingCompletedAt,
        setupAccelerationComplete,
        setupAccelerationCompletedAt,
        firstConnectorConfigured,
        firstConnectorId,
        firstActivationTimestamp,
        lastUpdatedAt
      )
      VALUES (?, 0, NULL, 0, NULL, '', 0, NULL, 0, NULL, 0, NULL, NULL, ?)
    `).run(FIRST_RUN_ROW_ID, currentTimestamp());
  });
}

function readRow(): FirstRunRow {
  ensureFirstRunRow();
  const db = getDb();
  const row = db.prepare(`
    SELECT * FROM first_run_state WHERE id = ?
  `).get(FIRST_RUN_ROW_ID) as FirstRunRow | undefined;

  if (!row) {
    throw new Error('FAIL_CLOSED: First-run state row is missing.');
  }
  return row;
}

function resolvePhase(row: FirstRunRow): FirstRunPhase {
  const termsAccepted = row.termsAccepted === 1 && row.termsVersion === CURRENT_TERMS_VERSION;
  if (row.installed !== 1) return 'first_run';
  if (!termsAccepted) return 'post_install_pre_terms';
  if (row.onboardingComplete !== 1) return 'post_terms_pre_onboarding';
  if (row.setupAccelerationComplete !== 1) {
    return 'post_onboarding_setup_acceleration';
  }
  return 'fully_activated';
}

function installSummaryPlain(row: FirstRunRow, phase: FirstRunPhase): string {
  if (phase === 'first_run') {
    return 'I have not been installed on this device yet.';
  }
  if (phase === 'post_install_pre_terms') {
    return 'I am installed, but the terms still need to be accepted.';
  }
  if (phase === 'post_terms_pre_onboarding') {
    return 'I am installed and ready for first service setup.';
  }
  if (phase === 'post_onboarding_setup_acceleration') {
    return 'I am ready for merchant business setup and optional setup acceleration.';
  }
  if (row.firstConnectorConfigured === 1) {
    return 'I am installed and your first connector is ready.';
  }
  return 'I am installed and running in safe local mode.';
}

function nextStepPlain(row: FirstRunRow, phase: FirstRunPhase): string {
  if (phase === 'first_run') {
    return 'Start the install to prepare Solomon on this device.';
  }
  if (phase === 'post_install_pre_terms') {
    return 'Read the terms and accept them to continue.';
  }
  if (phase === 'post_terms_pre_onboarding') {
    return 'Choose Customer Version, Auto Configure Setup, or Manual Setup to continue.';
  }
  if (phase === 'post_onboarding_setup_acceleration') {
    return 'Add your business basics, then choose whether Solomon should review approved folders for setup materials.';
  }
  if (row.firstConnectorConfigured === 1) {
    return 'The full operator workspace is ready.';
  }
  return 'The full operator workspace is ready in local safe mode.';
}

function mapState(row: FirstRunRow): FirstRunState {
  const phase = resolvePhase(row);
  const termsAccepted = row.termsAccepted === 1 && row.termsVersion === CURRENT_TERMS_VERSION;

  return {
    installed: row.installed === 1,
    installedAt: row.installedAt,
    termsAccepted,
    termsAcceptedAt: termsAccepted ? row.termsAcceptedAt : null,
    termsVersion: CURRENT_TERMS_VERSION,
    onboardingComplete: row.onboardingComplete === 1,
    onboardingCompletedAt: row.onboardingCompletedAt,
    setupAccelerationComplete: row.setupAccelerationComplete === 1,
    setupAccelerationCompletedAt: row.setupAccelerationCompletedAt,
    firstConnectorConfigured: row.firstConnectorConfigured === 1,
    firstConnectorId: row.firstConnectorId,
    firstActivationTimestamp: row.firstActivationTimestamp,
    currentPhase: phase,
    locked: phase !== 'fully_activated',
    installSummaryPlain: installSummaryPlain(row, phase),
    nextStepPlain: nextStepPlain(row, phase),
  };
}

function fabricationEditionState(): FirstRunState {
  return {
    installed: true,
    installedAt: null,
    termsAccepted: true,
    termsAcceptedAt: null,
    termsVersion: CURRENT_TERMS_VERSION,
    onboardingComplete: true,
    onboardingCompletedAt: null,
    setupAccelerationComplete: true,
    setupAccelerationCompletedAt: null,
    firstConnectorConfigured: false,
    firstConnectorId: null,
    firstActivationTimestamp: null,
    currentPhase: 'fully_activated',
    locked: false,
    installSummaryPlain: 'Fabrication Edition ships without merchant onboarding and is ready for governed fabrication work after ROOT authentication.',
    nextStepPlain: 'Sign in as ROOT to open the fabrication workspace.',
  };
}

export function getFirstRunState(): FirstRunState {
  return withFailClosed('getFirstRunState', () => (
    isFabricationOnlyEdition()
      ? fabricationEditionState()
      : mapState(readRow())
  ));
}

export function markInstalled(): FirstRunState {
  return withFailClosed('markInstalled', () => {
    if (isFabricationOnlyEdition()) return fabricationEditionState();
    const db = getDb();
    const row = readRow();
    const installedAt = row.installedAt ?? currentTimestamp();
    db.prepare(`
      UPDATE first_run_state
      SET installed = 1,
          installedAt = ?,
          lastUpdatedAt = ?
      WHERE id = ?
    `).run(installedAt, currentTimestamp(), FIRST_RUN_ROW_ID);

    logger.audit('first-run', 'Install state marked complete', { installedAt });
    return getFirstRunState();
  });
}

export function acceptTerms(): FirstRunState {
  return withFailClosed('acceptTerms', () => {
    if (isFabricationOnlyEdition()) return fabricationEditionState();
    const db = getDb();
    readRow();
    const acceptedAt = currentTimestamp();
    db.prepare(`
      UPDATE first_run_state
      SET installed = 1,
          installedAt = COALESCE(installedAt, ?),
          termsAccepted = 1,
          termsAcceptedAt = ?,
          termsVersion = ?,
          lastUpdatedAt = ?
      WHERE id = ?
    `).run(acceptedAt, acceptedAt, CURRENT_TERMS_VERSION, acceptedAt, FIRST_RUN_ROW_ID);

    logger.audit('first-run', 'Terms accepted', {
      termsVersion: CURRENT_TERMS_VERSION,
      acceptedAt,
    });
    return getFirstRunState();
  });
}

export function completeOnboarding(params: {
  firstConnectorConfigured: boolean;
  firstConnectorId?: string | null;
  startupPath?: 'customer' | 'auto-config' | 'manual';
}): FirstRunState {
  return withFailClosed('completeOnboarding', () => {
    if (isFabricationOnlyEdition()) return fabricationEditionState();
    const db = getDb();
    const completedAt = currentTimestamp();
    const row = readRow();
    if (!(row.termsAccepted === 1 && row.termsVersion === CURRENT_TERMS_VERSION)) {
      throw new Error('FAIL_CLOSED: Terms must be accepted before onboarding can be completed.');
    }
    const shouldSetActivation = params.firstConnectorConfigured && row.firstActivationTimestamp === null;
    const activationTimestamp = shouldSetActivation ? completedAt : row.firstActivationTimestamp;
    const connectorId = params.firstConnectorConfigured
      ? (params.firstConnectorId?.trim() || row.firstConnectorId)
      : row.firstConnectorId;
    if (params.firstConnectorConfigured && !connectorId) {
      throw new Error('FAIL_CLOSED: A connector id is required when onboarding completes with a connector.');
    }
    const startupPath = params.startupPath ?? 'manual';
    const setupAccelerationComplete = startupPath !== 'auto-config';
    const setupAccelerationCompletedAt = setupAccelerationComplete ? completedAt : null;

    db.prepare(`
      UPDATE first_run_state
      SET installed = 1,
          installedAt = COALESCE(installedAt, ?),
          onboardingComplete = 1,
          onboardingCompletedAt = ?,
          setupAccelerationComplete = ?,
          setupAccelerationCompletedAt = ?,
          firstConnectorConfigured = CASE WHEN ? THEN 1 ELSE firstConnectorConfigured END,
          firstConnectorId = CASE WHEN ? THEN ? ELSE firstConnectorId END,
          firstActivationTimestamp = CASE WHEN ? THEN ? ELSE firstActivationTimestamp END,
          lastUpdatedAt = ?
      WHERE id = ?
    `).run(
      completedAt,
      completedAt,
      setupAccelerationComplete ? 1 : 0,
      setupAccelerationCompletedAt,
      params.firstConnectorConfigured ? 1 : 0,
      params.firstConnectorConfigured ? 1 : 0,
      connectorId ?? null,
      shouldSetActivation ? 1 : 0,
      activationTimestamp ?? null,
      completedAt,
      FIRST_RUN_ROW_ID,
    );

    logger.audit('first-run', 'Onboarding completed', {
      onboardingCompletedAt: completedAt,
      firstConnectorConfigured: params.firstConnectorConfigured,
      firstConnectorId: connectorId ?? null,
      startupPath,
      setupAccelerationComplete,
      runtimeSurface: resolveRuntimeSurface(),
    });
    return getFirstRunState();
  });
}

export function completeSetupAcceleration(): FirstRunState {
  return withFailClosed('completeSetupAcceleration', () => {
    if (isFabricationOnlyEdition()) return fabricationEditionState();
    const db = getDb();
    const row = readRow();
    if (row.onboardingComplete !== 1) {
      throw new Error('FAIL_CLOSED: Merchant setup acceleration cannot complete before onboarding is complete.');
    }

    const completedAt = currentTimestamp();
    db.prepare(`
      UPDATE first_run_state
      SET setupAccelerationComplete = 1,
          setupAccelerationCompletedAt = ?,
          lastUpdatedAt = ?
      WHERE id = ?
    `).run(completedAt, completedAt, FIRST_RUN_ROW_ID);

    logger.audit('first-run', 'Merchant setup acceleration completed', {
      completedAt,
      runtimeSurface: resolveRuntimeSurface(),
    });

    return getFirstRunState();
  });
}

export function recordFirstConnectorActivation(connectorId: string): FirstRunState {
  return withFailClosed('recordFirstConnectorActivation', () => {
    if (isFabricationOnlyEdition()) return fabricationEditionState();
    const trimmedId = connectorId.trim();
    if (!trimmedId) {
      throw new Error('FAIL_CLOSED: First connector activation requires a connector id.');
    }

    const db = getDb();
    const row = readRow();
    const activatedAt = row.firstActivationTimestamp ?? currentTimestamp();

    db.prepare(`
      UPDATE first_run_state
      SET installed = CASE WHEN installed = 1 THEN installed ELSE 1 END,
          installedAt = COALESCE(installedAt, ?),
          firstConnectorConfigured = 1,
          firstConnectorId = COALESCE(firstConnectorId, ?),
          firstActivationTimestamp = COALESCE(firstActivationTimestamp, ?),
          lastUpdatedAt = ?
      WHERE id = ?
    `).run(activatedAt, trimmedId, activatedAt, currentTimestamp(), FIRST_RUN_ROW_ID);

    logger.audit('first-run', 'First connector activation recorded', {
      connectorId: trimmedId,
      activatedAt,
    });
    return getFirstRunState();
  });
}

export function resetFirstRunState(): FirstRunState {
  return withFailClosed('resetFirstRunState', () => {
    if (isFabricationOnlyEdition()) return fabricationEditionState();
    const db = getDb();
    readRow();
    db.prepare(`
      UPDATE first_run_state
      SET installed = 0,
          installedAt = NULL,
          termsAccepted = 0,
          termsAcceptedAt = NULL,
          termsVersion = '',
          onboardingComplete = 0,
          onboardingCompletedAt = NULL,
          setupAccelerationComplete = 0,
          setupAccelerationCompletedAt = NULL,
          firstConnectorConfigured = 0,
          firstConnectorId = NULL,
          firstActivationTimestamp = NULL,
          lastUpdatedAt = ?
      WHERE id = ?
    `).run(currentTimestamp(), FIRST_RUN_ROW_ID);

    logger.audit('first-run', 'First-run state reset to initial state');
    return getFirstRunState();
  });
}


// ── First-run sealing-key notice (shown once in the first-run UI, until acknowledged) ──────────────
// The text is sealed-storage's firstRunSealKeyNotice (one source of truth with `npm run setup`). The
// acknowledgement is per key file: a different key file (e.g. after a restore) shows the notice again.

function sealKeyNoticeAckPath(): string {
  return join(getDataRoot(), 'first-run', 'seal-key-notice-ack.json');
}

function readSealKeyNoticeAck(): { keyFile: string; acknowledgedAt: string } | null {
  try {
    const parsed = JSON.parse(readFileSync(sealKeyNoticeAckPath(), 'utf8'));
    return parsed && typeof parsed.keyFile === 'string' && typeof parsed.acknowledgedAt === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

export interface FirstRunSealKeyNoticeState {
  /** Show it now: the notice applies and the owner has not acknowledged it for this key file. */
  show: boolean;
  text: string | null;
  keyFile: string;
  acknowledgedAt: string | null;
}

export function getSealKeyNoticeState(): FirstRunSealKeyNoticeState {
  const notice = sealKeyFirstRunNotice();
  const ack = readSealKeyNoticeAck();
  const acknowledgedAt = ack && ack.keyFile === notice.keyFile ? ack.acknowledgedAt : null;
  return { show: notice.applies && !acknowledgedAt, text: notice.applies ? notice.text : null, keyFile: notice.keyFile, acknowledgedAt };
}

export function acknowledgeSealKeyNotice(): FirstRunSealKeyNoticeState {
  const notice = sealKeyFirstRunNotice();
  const path = sealKeyNoticeAckPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ keyFile: notice.keyFile, acknowledgedAt: currentTimestamp() }), { encoding: 'utf8', mode: 0o600 });
  logger.audit('first-run', 'Sealing-key backup notice acknowledged', { keyFile: notice.keyFile });
  return getSealKeyNoticeState();
}

/**
 * "Show keys folder" for the sealing-key notice: open the folder that holds the sealing key in the OS file manager so
 * the owner can back it up themselves. It only OPENS the folder (Finder / Explorer / the desktop's file manager) —
 * it never reads, copies or moves key material. No shell: execFile with the path as one argument.
 */
export function sealKeyFolderRevealCommand(keyFile: string, platform: NodeJS.Platform | string): { cmd: string; args: string[]; folder: string } | null {
  const folder = dirname(keyFile);
  if (platform === 'darwin') return { cmd: 'open', args: [folder], folder };
  if (platform === 'win32') return { cmd: 'explorer.exe', args: [folder], folder };
  if (platform === 'linux') return { cmd: 'xdg-open', args: [folder], folder };
  return null;
}

export async function revealSealKeyFolder(deps: {
  platform?: NodeJS.Platform | string;
  keyFile?: string;
  run?: (cmd: string, args: string[]) => Promise<void>;
} = {}): Promise<{ ok: boolean; folder: string; error?: string }> {
  const keyFile = deps.keyFile ?? getSealKeyNoticeState().keyFile;
  const how = sealKeyFolderRevealCommand(keyFile, deps.platform ?? process.platform);
  if (!how) return { ok: false, folder: dirname(keyFile), error: 'This platform has no file manager Solomon can open — copy the folder path instead.' };
  const run = deps.run ?? (async (cmd: string, args: string[]) => {
    const { execFile } = await import('node:child_process');
    await new Promise<void>((resolve, reject) => {
      execFile(cmd, args, { timeout: 10_000 }, (error) => {
        // explorer.exe exits 1 even when it opened the folder.
        if (error && !(cmd === 'explorer.exe' && (error as { code?: unknown }).code === 1)) reject(error); else resolve();
      });
    });
  });
  try {
    await run(how.cmd, how.args);
    logger.audit('first-run', 'Sealing-key folder shown to the owner', { folder: how.folder });
    return { ok: true, folder: how.folder };
  } catch (error) {
    return { ok: false, folder: how.folder, error: error instanceof Error ? error.message : String(error) };
  }
}
