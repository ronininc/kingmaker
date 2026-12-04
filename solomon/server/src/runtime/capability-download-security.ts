import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { analyzeSuspectCode } from './twin-execution-sandbox.js';
import { detectOsSandbox, osSandboxUsable } from './os-command-sandbox.js';

const MAX_ENTRIES = 25_000;
const MAX_SCANNED_FILES = 300;
const MAX_FILE_BYTES = 512_000;
const SOURCE_SCAN_BATCH_SIZE = 12;
const SOURCE = /\.(?:[cm]?[jt]sx?|py|rb|go|rs|sh|bash|zsh|ps1|java|kt|swift|php)$/i;
// Model weight files smuggled inside an acquired archive are a distinct model-infection vector
// (Boundary 3): pickle-family formats (.pt/.bin/.pkl/.ckpt/…) execute code on deserialization,
// whereas .safetensors/.gguf are data-only. The source scanner above ignores these extensions,
// so weight files are enumerated separately here and pickle-family ones block ingestion.
const WEIGHT_FILE = /\.(?:safetensors|gguf|ggml|pt|pth|bin|ckpt|pkl|pickle|onnx|h5|tflite|joblib)$/i;
const UNSAFE_WEIGHT_FILE = /\.(?:pt|pth|bin|ckpt|pkl|pickle|joblib)$/i;

export interface CapabilityThreatReport {
  scanner: 'SOLOMON_THREAT_DETECTION_STATIC_SANDBOX_V1';
  archiveSha256: string;
  sandboxed: true;
  networkDenied: true;
  ingestionAllowed: boolean;
  entryCount: number;
  scannedFileCount: number;
  detections: string[];
  attackSurface: string[];
  /** Weight files found in the archive, and whether any use a code-execution-capable format. */
  weightFiles: string[];
  unsafeWeightFormat: boolean;
  truthBoundary: string;
}

function runFile(command: string, args: string[]): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => execFile(command, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 20_000 }, (error, stdout, stderr) => {
    resolve({ status: error ? 1 : 0, stdout: String(stdout || ''), stderr: String(stderr || error?.message || '') });
  }));
}

async function sandboxedTar(args: string[]) {
  const tar = '/usr/bin/tar';
  if (process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec')) {
    return runFile('/usr/bin/sandbox-exec', [
      '-p', '(version 1)(deny default)(allow process*)(allow file-read*)(deny network*)(deny file-write*)',
      tar, ...args,
    ]);
  }
  // Linux: the same no-network, no-write posture through bubblewrap. The whole host is bound
  // read-only (no write anywhere, like the macOS deny file-write*), the network namespace is empty.
  // When bwrap is absent — or present but refused user namespaces — tar never runs on the host:
  // the scan fails closed exactly as before.
  if (process.platform === 'linux' && linuxBwrapAvailable()) {
    const linuxTar = existsSync('/usr/bin/tar') ? '/usr/bin/tar' : '/bin/tar';
    return runFile('bwrap', [
      '--die-with-parent', '--unshare-net', '--unshare-pid', '--unshare-ipc',
      '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc',
      linuxTar, ...args,
    ]);
  }
  // Other platforms require a proven container/worker. A host tar invocation is
  // not silently relabelled as sandboxed.
  return { status: 1, stdout: '', stderr: 'HARDENED_ARCHIVE_SANDBOX_UNAVAILABLE' };
}

let bwrapChecked: boolean | null = null;
function linuxBwrapAvailable(): boolean {
  if (bwrapChecked === null) bwrapChecked = detectOsSandbox('linux') === 'linux-bwrap' && osSandboxUsable('linux-bwrap');
  return bwrapChecked;
}

export async function scanCapabilityArchive(archivePath: string): Promise<CapabilityThreatReport> {
  const archiveSha256 = createHash('sha256').update(readFileSync(archivePath)).digest('hex');
  const listed = await sandboxedTar(['-tzf', archivePath]);
  const detections: string[] = [];
  const attackSurface = ['archive parser', 'third-party source code', 'future dependency installation'];
  if (listed.status !== 0) detections.push(`ARCHIVE_SANDBOX_FAILED:${String(listed.stderr || '').trim().slice(0, 160)}`);
  const entries = String(listed.stdout || '').split(/\r?\n/).filter(Boolean);
  if (entries.length > MAX_ENTRIES) detections.push('ARCHIVE_ENTRY_LIMIT_EXCEEDED');
  for (const entry of entries) {
    if (entry.startsWith('/') || entry.split('/').includes('..') || entry.includes('\0')) detections.push(`UNSAFE_ARCHIVE_PATH:${entry.slice(0, 120)}`);
  }
  // Enumerate any model weight files and flag code-execution-capable (pickle-family) formats.
  const weightFiles = entries.filter((entry) => WEIGHT_FILE.test(entry) && !entry.endsWith('/'));
  const unsafeWeights = weightFiles.filter((entry) => UNSAFE_WEIGHT_FILE.test(entry));
  const unsafeWeightFormat = unsafeWeights.length > 0;
  for (const entry of unsafeWeights.slice(0, 25)) detections.push(`UNSAFE_MODEL_WEIGHT_FORMAT:${entry.slice(0, 120)}`);
  if (weightFiles.length > 0) attackSurface.push(`model weight files: ${weightFiles.length} (${unsafeWeights.length} code-execution-capable)`);

  const allCandidates = entries.filter((entry) => SOURCE.test(entry) && !entry.endsWith('/'));
  const candidates = allCandidates.slice(0, MAX_SCANNED_FILES);
  const behavior = new Set<string>();
  let scannedFileCount = 0;
  if (!detections.length) {
    // Launching one sandbox/tar process per file made the launch scout take
    // tens of minutes for ordinary repositories. Batch source reads under the
    // same deny-network/deny-write profile. Each batch is still bounded by the
    // exec maxBuffer and inspected in MAX_FILE_BYTES chunks, so this changes
    // process overhead—not the quarantine or promotion decision.
    for (let index = 0; index < candidates.length; index += SOURCE_SCAN_BATCH_SIZE) {
      const batch = candidates.slice(index, index + SOURCE_SCAN_BATCH_SIZE);
      const extracted = await sandboxedTar(['-xOzf', archivePath, ...batch]);
      if (extracted.status !== 0) { detections.push(`SOURCE_SCAN_FAILED:${batch[0]?.slice(0, 120) ?? 'unknown'}`); break; }
      const source = String(extracted.stdout || '');
      for (let offset = 0; offset < source.length; offset += MAX_FILE_BYTES) {
        const analysis = analyzeSuspectCode(source.slice(offset, offset + MAX_FILE_BYTES));
        for (const marker of analysis.markers) behavior.add(marker.id);
      }
      scannedFileCount += batch.length;
    }
  }
  if (allCandidates.length > MAX_SCANNED_FILES) detections.push('SOURCE_SCAN_FILE_LIMIT_EXCEEDED');
  for (const marker of behavior) attackSurface.push(`code behavior: ${marker}`);
  // Expected network/filesystem/process primitives are attack-surface findings,
  // not proof of malware. They require deeper compatibility sandboxing before
  // promotion, so automatic ingestion remains denied whenever they are present.
  const ingestionAllowed = detections.length === 0 && behavior.size === 0;
  return {
    scanner: 'SOLOMON_THREAT_DETECTION_STATIC_SANDBOX_V1', archiveSha256, sandboxed: true, networkDenied: true,
    ingestionAllowed, entryCount: entries.length, scannedFileCount, detections: [...detections, ...[...behavior].map((item) => `BEHAVIOR_REVIEW_REQUIRED:${item}`)],
    weightFiles, unsafeWeightFormat,
    attackSurface, truthBoundary: ingestionAllowed
      ? 'Archive mechanics and sampled source passed the bounded no-network static sandbox. Compatibility tests are still required before execution.'
      : 'Download remains quarantined. It cannot enter an engine or knowledge store until all threat findings pass deeper isolated analysis.',
  };
}
