import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import type { RuntimeUpdateManifest, RuntimeUpdatePayloadStatus, RuntimeUpdateSubmission } from '../../../contracts/types.js';
import { getBuildIdentity } from '../utils/build-identity.js';
import { getRuntimePayloadBackupDir, getRuntimeRoot, getUpdatesDir } from '../utils/runtime-paths.js';
import { RUNTIME_VERSION } from '../config/constants.js';

export const UPDATE_MANIFEST_FILENAME = 'solomon-update-manifest.json';

export interface RuntimeUpdateVerificationResult {
  manifest: RuntimeUpdateManifest;
  manifestPath: string;
  payloadPath: string;
  runtimeHash: string;
}

function sha256Buffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function isDirectory(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}

function walkDir(root: string, current = root): string[] {
  const entries = readdirSync(current, { withFileTypes: true });
  const paths: string[] = [];
  for (const entry of entries) {
    const full = join(current, entry.name);
    if (entry.isDirectory()) {
      paths.push(...walkDir(root, full));
      continue;
    }
    paths.push(relative(root, full));
  }
  return paths.sort();
}

export function hashRuntimePayload(root: string): string {
  if (!isDirectory(root)) {
    throw new Error(`FAIL_CLOSED: Runtime payload root is missing: ${root}`);
  }
  const hash = createHash('sha256');
  const files = walkDir(root).filter((path) => !path.replace(/\\/g, '/').endsWith(`/${UPDATE_MANIFEST_FILENAME}`) && path !== UPDATE_MANIFEST_FILENAME);
  for (const relativePath of files) {
    const normalizedPath = relativePath.replace(/\\/g, '/');
    hash.update(normalizedPath, 'utf8');
    hash.update('\n', 'utf8');
    hash.update(readFileSync(join(root, relativePath)));
    hash.update('\n', 'utf8');
  }
  return hash.digest('hex');
}

export function resolveCurrentRuntimePayloadRoot(): string {
  const explicit = (process.env.SOLOMON_UPDATE_PAYLOAD_ROOT ?? '').trim();
  if (explicit) return resolve(explicit);

  const runtimeRoot = getRuntimeRoot();
  if (existsSync(join(runtimeRoot, 'runtime-manifest.json')) && existsSync(join(runtimeRoot, 'server', 'index.mjs'))) {
    return runtimeRoot;
  }

  const packagedCandidate = join(runtimeRoot, '..', 'desktop', 'build', 'runtime');
  if (existsSync(join(packagedCandidate, 'runtime-manifest.json'))) {
    return packagedCandidate;
  }

  return runtimeRoot;
}

function readManifest(path: string): RuntimeUpdateManifest {
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as RuntimeUpdateManifest;
  if (!manifest || typeof manifest !== 'object') {
    throw new Error(`FAIL_CLOSED: Update manifest at ${path} is malformed.`);
  }
  if (!manifest.buildId || !manifest.version || !manifest.runtimeHash || !manifest.timestamp || !manifest.compatibility) {
    throw new Error(`FAIL_CLOSED: Update manifest at ${path} is missing required fields.`);
  }
  return manifest;
}

function compatibilityMatches(manifest: RuntimeUpdateManifest): boolean {
  return manifest.compatibility.minRuntimeVersion <= RUNTIME_VERSION
    && manifest.compatibility.maxRuntimeVersion >= RUNTIME_VERSION;
}

function manifestPathFromSubmission(submission: RuntimeUpdateSubmission): string {
  if (!submission.manifestPath?.trim()) {
    throw new Error('FAIL_CLOSED: Runtime update manifestPath is required for governed update staging.');
  }
  const manifestPath = resolve(submission.manifestPath.trim());
  if (!existsSync(manifestPath)) {
    throw new Error(`FAIL_CLOSED: Runtime update manifest not found at ${manifestPath}`);
  }
  return manifestPath;
}

export function verifyRuntimeUpdateSubmission(submission: RuntimeUpdateSubmission): RuntimeUpdateVerificationResult {
  const manifestPath = manifestPathFromSubmission(submission);
  const manifest = readManifest(manifestPath);
  const payloadPath = resolve(submission.payloadPath?.trim() || dirname(manifestPath));
  if (!isDirectory(payloadPath)) {
    throw new Error(`FAIL_CLOSED: Runtime update payload root is missing at ${payloadPath}`);
  }
  const runtimeHash = hashRuntimePayload(payloadPath);
  if (manifest.runtimeHash !== runtimeHash) {
    throw new Error('FAIL_CLOSED: Runtime update payload hash does not match the signed manifest.');
  }
  if (!compatibilityMatches(manifest)) {
    throw new Error(`FAIL_CLOSED: Runtime update payload is incompatible with runtime version ${RUNTIME_VERSION}.`);
  }
  return {
    manifest,
    manifestPath,
    payloadPath,
    runtimeHash,
  };
}

export function currentRuntimePayloadStatus(): RuntimeUpdatePayloadStatus {
  const payloadRoot = resolveCurrentRuntimePayloadRoot();
  const manifestPath = existsSync(join(payloadRoot, UPDATE_MANIFEST_FILENAME))
    ? join(payloadRoot, UPDATE_MANIFEST_FILENAME)
    : null;

  let currentManifest: RuntimeUpdateManifest | null = null;
  let currentRuntimeHash = '';
  let currentVerified = false;
  let currentVerificationMessage = 'Runtime payload manifest is missing.';

  try {
    currentRuntimeHash = hashRuntimePayload(payloadRoot);
    if (manifestPath) {
      currentManifest = readManifest(manifestPath);
      currentVerified = currentManifest.runtimeHash === currentRuntimeHash && compatibilityMatches(currentManifest);
      currentVerificationMessage = currentVerified
        ? 'Runtime payload hash and compatibility match the manifest.'
        : 'Runtime payload hash or compatibility does not match the manifest.';
    } else {
      currentVerificationMessage = 'Runtime payload manifest is missing.';
    }
  } catch (error) {
    currentVerificationMessage = (error as Error).message;
  }

  return {
    payloadRoot,
    currentBuildId: currentManifest?.buildId ?? getBuildIdentity().buildId,
    currentRuntimeHash,
    currentManifestPath: manifestPath,
    currentManifest,
    currentVerified,
    currentVerificationMessage,
  };
}

export function generateRuntimeUpdateManifest(payloadRoot: string, outputPath: string): RuntimeUpdateManifest {
  const buildIdentity = getBuildIdentity();
  const manifest: RuntimeUpdateManifest = {
    buildId: buildIdentity.buildId,
    version: buildIdentity.version,
    runtimeHash: hashRuntimePayload(payloadRoot),
    timestamp: new Date().toISOString(),
    compatibility: {
      minRuntimeVersion: RUNTIME_VERSION,
      maxRuntimeVersion: RUNTIME_VERSION,
    },
  };
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}

export function stageRuntimeUpdatePayload(updateId: string, verification: RuntimeUpdateVerificationResult): { stageDir: string; manifestPath: string; payloadPath: string } {
  const stageDir = join(getUpdatesDir(), 'staged-runtime', updateId);
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });
  const stagedPayloadRoot = join(stageDir, 'payload');
  cpSync(verification.payloadPath, stagedPayloadRoot, { recursive: true, force: true });
  const stagedManifestPath = join(stageDir, UPDATE_MANIFEST_FILENAME);
  cpSync(verification.manifestPath, stagedManifestPath, { force: true });
  return {
    stageDir,
    manifestPath: stagedManifestPath,
    payloadPath: stagedPayloadRoot,
  };
}

export function backupCurrentRuntimePayload(updateId: string): string {
  const payloadRoot = resolveCurrentRuntimePayloadRoot();
  const backupDir = join(getRuntimePayloadBackupDir(), updateId);
  rmSync(backupDir, { recursive: true, force: true });
  mkdirSync(dirname(backupDir), { recursive: true });
  cpSync(payloadRoot, backupDir, { recursive: true, force: true });
  const backupManifestPath = join(backupDir, UPDATE_MANIFEST_FILENAME);
  if (!existsSync(backupManifestPath)) {
    generateRuntimeUpdateManifest(backupDir, backupManifestPath);
  }
  return backupDir;
}

export function applyRuntimePayload(payloadPath: string): string {
  const targetRoot = resolveCurrentRuntimePayloadRoot();
  const manifestPath = join(payloadPath, UPDATE_MANIFEST_FILENAME);
  if (!existsSync(manifestPath)) {
    throw new Error(`FAIL_CLOSED: Staged runtime payload is missing ${UPDATE_MANIFEST_FILENAME}.`);
  }
  const verification = verifyRuntimeUpdateSubmission({ manifestPath, payloadPath });
  rmSync(targetRoot, { recursive: true, force: true });
  mkdirSync(dirname(targetRoot), { recursive: true });
  cpSync(payloadPath, targetRoot, { recursive: true, force: true });
  return verification.runtimeHash;
}

