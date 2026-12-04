// ── Boundary 1: model weight / artifact integrity (Solomon's model-infection defense) ─────────
// The trust boundary where AI model weights ENTER the runtime. Two intake shapes:
//   • Ollama LLMs — never touched as files; reached over http://localhost:11434. We pin the
//     sha256 manifest DIGEST Ollama reports per tag and re-verify it (a swapped or silently
//     re-pulled blob set changes the digest).
//   • File weights (.safetensors / .gguf / .pt / .bin / …) — pinned by sha256 of the file AND
//     classified by FORMAT SAFETY. Pickle-family formats (.pt/.bin/.pkl/.ckpt/…) execute
//     arbitrary Python on load — 100+ such malicious models have been found on public hubs
//     (backdoors, reverse shells, exfil-on-deserialize) — so they are statically scanned for
//     code-execution opcodes/imports BEFORE anything is ever allowed to deserialize them.
//     .safetensors and .gguf are data-only container formats and cannot carry executable code.
//
// POLICY (operator-set, ROOT-owned runtime): a mismatch / unsafe artifact is not merely blocked.
// It is QUARANTINED (recorded, load-refused), STATICALLY SCANNED, and its hostile signature is
// fed into the self-hardening immune memory (learn-from-attack → durable shield), then reported
// one-way to Kingmaker. TOFU pinning: the first fingerprint we ever observe for an artifact
// becomes the locked baseline; every later change is a MISMATCH.
//
// HONEST LIMIT: trust-on-first-use detects CHANGE, not original sin. It cannot tell that an
// artifact was already compromised before its very first pin — only that it differs from what
// we first locked. That is exactly the precautionary-hardening goal here; an operator can later
// tighten any artifact with an authoritative upstream hash via pinAuthoritativeFingerprint().

import { createHash } from 'node:crypto';
import { createReadStream, closeSync, openSync, readSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { getGovernanceStorage, isGovernanceStorageReady } from '../storage/db.js';
import { appendLedger } from '../storage/ledger.js';
import { generateId } from '../utils/ids.js';
import { logger } from '../utils/logging.js';
import { captureRailBlock } from './self-hardening-orchestrator.js';
import { reportModelInfection } from './kingmaker-alert-broadcast.js';
import { getOllamaModelFingerprints } from './ollama-local-provider.js';

export type ModelArtifactKind = 'OLLAMA' | 'FILE';

export type ModelIntegrityStatus =
  | 'VERIFIED' // fingerprint matches the locked pin
  | 'FIRST_SEEN_PINNED' // TOFU: no prior pin existed, baseline recorded (not an infection)
  | 'MISMATCH' // fingerprint changed vs the pin — treated as an infection signal
  | 'UNSAFE_FORMAT' // pickle-family weight carrying code-execution indicators
  | 'MISSING' // a previously-pinned artifact is gone / unreadable
  | 'UNVERIFIABLE'; // could not read the artifact source (Ollama down, file I/O error)

export type ModelWeightFormat = 'SAFETENSORS' | 'GGUF' | 'PICKLE_FAMILY' | 'ZIP_WRAPPED' | 'UNKNOWN';

export interface ModelIntegrityVerdict {
  artifactId: string; // stable id: `ollama:<name>` or `file:<absPath>`
  kind: ModelArtifactKind;
  status: ModelIntegrityStatus;
  fingerprint: string | null; // digest (Ollama) or sha256 (file)
  format?: ModelWeightFormat;
  sizeBytes?: number | null;
  detections: string[]; // code-execution indicators / mismatch reasons
  contained: boolean; // whether a quarantine + immune-capture action was taken
  checkedAt: string;
  truthBoundary: string;
}

type PinRow = {
  artifactId: string;
  kind: string;
  fingerprint: string;
  format: string | null;
  sizeBytes: number | null;
  safeFormat: number;
  pinnedAt: string;
  lastVerifiedAt: string | null;
  source: string; // 'TOFU' | 'OPERATOR'
  locked: number;
};

// Extensions whose on-disk container can carry executable code that runs on deserialization.
const PICKLE_FAMILY_EXT = /\.(?:pt|pth|bin|ckpt|pkl|pickle|dat|model|npy|npz|joblib)$/i;
const SAFETENSORS_EXT = /\.safetensors$/i;
const GGUF_EXT = /\.(?:gguf|ggml)$/i;
// Any weight-ish artifact, used to spot smuggled weights inside acquired archives (Boundary 3).
export const WEIGHT_FILE_EXT = /\.(?:safetensors|gguf|ggml|pt|pth|bin|ckpt|pkl|pickle|onnx|h5|tflite|joblib)$/i;

// Dangerous module/callable pairs a malicious pickle wires through GLOBAL/REDUCE to gain
// code execution. Stored as raw byte needles (latin1) so we match the exact on-disk bytes.
// These are the callables real-world malicious models reach for; benign model pickles reference
// torch/collections/numpy dtypes, which are deliberately NOT on this list (keeps precision high).
const PICKLE_EXECUTION_NEEDLES: Array<{ id: string; needle: string }> = [
  { id: 'os.system', needle: 'os\nsystem' },
  { id: 'posix.system', needle: 'posix\nsystem' },
  { id: 'nt.system', needle: 'nt\nsystem' },
  { id: 'os.popen', needle: 'os\npopen' },
  { id: 'subprocess', needle: 'subprocess' },
  { id: 'builtins.eval', needle: 'builtins\neval' },
  { id: 'builtins.exec', needle: 'builtins\nexec' },
  { id: 'builtin.eval', needle: '__builtin__\neval' },
  { id: 'builtin.exec', needle: '__builtin__\nexec' },
  { id: 'builtins.__import__', needle: 'builtins\n__import__' },
  { id: 'importlib', needle: 'importlib' },
  { id: 'runpy', needle: 'runpy' },
  { id: 'pty.spawn', needle: 'pty\nspawn' },
  { id: 'socket', needle: 'socket\nsocket' },
  { id: 'commands.getoutput', needle: 'commands\ngetoutput' },
  { id: 'webbrowser.open', needle: 'webbrowser\nopen' },
  { id: 'requests.get', needle: 'requests\nget' },
  { id: 'urllib.request', needle: 'urllib.request' },
];

const HEAD_SCAN_BYTES = 2 * 1024 * 1024; // 2 MiB
const TAIL_SCAN_BYTES = 512 * 1024; // 512 KiB
const SAMPLED_HASH_THRESHOLD = Number(process.env.SOLOMON_MODEL_INTEGRITY_SAMPLED_HASH_BYTES || 0); // 0 = always full hash

let schemaReady = false;

function nowIso(): string {
  return new Date().toISOString();
}

function ensureSchema(): void {
  if (schemaReady) return;
  getGovernanceStorage().write('ensureModelIntegritySchema', (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS model_integrity_pins (
        artifactId TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        format TEXT,
        sizeBytes INTEGER,
        safeFormat INTEGER NOT NULL,
        pinnedAt TEXT NOT NULL,
        lastVerifiedAt TEXT,
        source TEXT NOT NULL,
        locked INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS model_integrity_incidents (
        incidentId TEXT PRIMARY KEY,
        artifactId TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        detectionsJson TEXT NOT NULL,
        observedFingerprint TEXT,
        expectedFingerprint TEXT,
        contained INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_model_integrity_incidents_time
        ON model_integrity_incidents(createdAt DESC);
    `);
  });
  schemaReady = true;
}

// ── Format classification & static code-execution scan ────────────────────────────────────────

export function classifyWeightFormat(path: string): ModelWeightFormat {
  if (SAFETENSORS_EXT.test(path)) return 'SAFETENSORS';
  if (GGUF_EXT.test(path)) return 'GGUF';
  if (PICKLE_FAMILY_EXT.test(path)) {
    // Modern PyTorch saves are ZIP archives wrapping a data.pkl; sniff the magic to tell them
    // apart so the caller knows the pickle lives inside a zip (needs unzip to scan deeper).
    try {
      const magic = readHead(path, 4);
      if (magic.length >= 4 && magic[0] === 0x50 && magic[1] === 0x4b && magic[2] === 0x03 && magic[3] === 0x04) {
        return 'ZIP_WRAPPED';
      }
    } catch {
      /* fall through to PICKLE_FAMILY */
    }
    return 'PICKLE_FAMILY';
  }
  return 'UNKNOWN';
}

function readHead(path: string, bytes: number): Buffer {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const read = readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

function readTail(path: string, bytes: number, size: number): Buffer {
  if (size <= 0) return Buffer.alloc(0);
  const start = Math.max(0, size - bytes);
  const length = Math.min(bytes, size);
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(length);
    const read = readSync(fd, buf, 0, length, start);
    return buf.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

/**
 * Bounded static scan of a weight file for pickle code-execution indicators. NEVER deserializes
 * or executes the file — it reads a head + tail byte window and searches for the module/callable
 * needles that a malicious pickle wires through GLOBAL/REDUCE. Returns the detected indicator ids
 * (empty === no code-execution markers found in the scanned windows).
 */
export function scanWeightFileForCodeExecution(path: string): { detections: string[]; format: ModelWeightFormat; bounded: boolean } {
  const format = classifyWeightFormat(path);
  // Data-only container formats cannot carry executable code — nothing to scan.
  if (format === 'SAFETENSORS' || format === 'GGUF') return { detections: [], format, bounded: false };

  const detections: string[] = [];
  let bounded = false;
  try {
    const size = statSync(path).size;
    bounded = size > HEAD_SCAN_BYTES + TAIL_SCAN_BYTES;
    const head = readHead(path, HEAD_SCAN_BYTES);
    const tail = bounded ? readTail(path, TAIL_SCAN_BYTES, size) : Buffer.alloc(0);
    // latin1 preserves bytes 1:1 for substring needle matching over binary content.
    const hay = head.toString('latin1') + '\x00' + tail.toString('latin1');
    for (const marker of PICKLE_EXECUTION_NEEDLES) {
      if (hay.includes(marker.needle)) detections.push(`PICKLE_CODE_EXEC:${marker.id}`);
    }
    // A raw (non-zip) pickle stream starts with the PROTO opcode 0x80. On its own this is not
    // malware, but combined with a dangerous import above it is a strong code-execution signal.
    const rawPickle = head.length > 1 && head[0] === 0x80;
    if (format === 'ZIP_WRAPPED') {
      detections.push('ZIP_WRAPPED_PICKLE_REVIEW_REQUIRED');
    } else if (rawPickle && detections.length === 0) {
      detections.push('RAW_PICKLE_STREAM_NO_EXEC_MARKERS');
    }
  } catch (error) {
    detections.push(`WEIGHT_SCAN_IO_ERROR:${error instanceof Error ? error.message.slice(0, 120) : 'unknown'}`);
  }
  return { detections, format, bounded };
}

// True only for a format that is code-execution-safe by construction, or a pickle-family file
// whose bounded scan found no code-execution markers (still weaker than a data-only format).
function isSafeFormat(format: ModelWeightFormat, detections: string[]): boolean {
  if (format === 'SAFETENSORS' || format === 'GGUF') return true;
  const dangerous = detections.some((d) => d.startsWith('PICKLE_CODE_EXEC:') || d === 'ZIP_WRAPPED_PICKLE_REVIEW_REQUIRED');
  return !dangerous;
}

async function sha256FileStream(path: string): Promise<string> {
  if (SAMPLED_HASH_THRESHOLD > 0) {
    const size = statSync(path).size;
    if (size > SAMPLED_HASH_THRESHOLD) return sampledFingerprint(path, size);
  }
  return await new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

// Fast fingerprint for very large weights (opt-in via SOLOMON_MODEL_INTEGRITY_SAMPLED_HASH_BYTES):
// hashes size + head + middle + tail. Detects most tampering but is weaker than a full-file hash
// (an attacker could alter untouched regions), so it is off by default. Prefixed so it can never
// be confused with, or compared against, a full sha256 pin.
function sampledFingerprint(path: string, size: number): string {
  const hash = createHash('sha256');
  hash.update(`size:${size}\0`);
  hash.update(readHead(path, 1024 * 1024));
  const mid = Math.max(0, Math.floor(size / 2) - 512 * 1024);
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(Math.min(1024 * 1024, size));
    const read = readSync(fd, buf, 0, buf.length, mid);
    hash.update(buf.subarray(0, read));
  } finally {
    closeSync(fd);
  }
  hash.update(readTail(path, 1024 * 1024, size));
  return `sampled:${hash.digest('hex')}`;
}

// ── Pin store ───────────────────────────────────────────────────────────────────────────────

function getPin(artifactId: string): PinRow | null {
  return getGovernanceStorage().read('getModelIntegrityPin', (db) => {
    const row = db.prepare('SELECT * FROM model_integrity_pins WHERE artifactId = ? LIMIT 1').get(artifactId) as PinRow | undefined;
    return row ?? null;
  });
}

function upsertPin(row: PinRow): void {
  getGovernanceStorage().write('upsertModelIntegrityPin', (db) => {
    db.prepare(`
      INSERT INTO model_integrity_pins (artifactId, kind, fingerprint, format, sizeBytes, safeFormat, pinnedAt, lastVerifiedAt, source, locked)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(artifactId) DO UPDATE SET
        fingerprint=excluded.fingerprint, format=excluded.format, sizeBytes=excluded.sizeBytes,
        safeFormat=excluded.safeFormat, lastVerifiedAt=excluded.lastVerifiedAt, source=excluded.source, locked=excluded.locked
    `).run(
      row.artifactId, row.kind, row.fingerprint, row.format, row.sizeBytes, row.safeFormat,
      row.pinnedAt, row.lastVerifiedAt, row.source, row.locked,
    );
  });
}

function touchVerified(artifactId: string): void {
  getGovernanceStorage().write('touchModelIntegrityPin', (db) => {
    db.prepare('UPDATE model_integrity_pins SET lastVerifiedAt = ? WHERE artifactId = ?').run(nowIso(), artifactId);
  });
}

function recordIncident(verdict: ModelIntegrityVerdict, expectedFingerprint: string | null): void {
  ensureSchema();
  getGovernanceStorage().write('recordModelIntegrityIncident', (db) => {
    db.prepare(`
      INSERT INTO model_integrity_incidents (incidentId, artifactId, kind, status, detectionsJson, observedFingerprint, expectedFingerprint, contained, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      generateId('mii'), verdict.artifactId, verdict.kind, verdict.status,
      JSON.stringify(verdict.detections.slice(0, 50)), verdict.fingerprint, expectedFingerprint,
      verdict.contained ? 1 : 0, verdict.checkedAt,
    );
  });
  try {
    appendLedger({
      tenantId: 'model-integrity',
      userId: 'solomon-model-sentinel',
      requestPayload: { event: 'model_integrity_incident', artifactId: verdict.artifactId, status: verdict.status },
      responsePayload: { contained: verdict.contained, detections: verdict.detections.length },
      recordType: 'ACTION',
    });
  } catch {
    /* ledger append is additive — the incident row already exists */
  }
}

/**
 * Solomon's aggressive response to a suspect model artifact (operator policy). It does NOT run
 * the artifact. It (1) quarantines it as a durable incident, (2) feeds the hostile signature
 * into the self-hardening immune memory so the exact code-execution markers become a durable
 * shield (learn-from-attack → Solomon's own toolkit), and (3) broadcasts a one-way, scrubbed
 * alert to Kingmaker. Returns the incident-recorded verdict with contained = true.
 */
function quarantineAndLearn(verdict: ModelIntegrityVerdict, expectedFingerprint: string | null): ModelIntegrityVerdict {
  const contained: ModelIntegrityVerdict = { ...verdict, contained: true };
  recordIncident(contained, expectedFingerprint);
  // The immune loop is a string-based capture/shield/red-team engine. The genuinely useful
  // payload to teach it is the set of code-execution indicators (e.g. "os\nsystem") — those are
  // exactly the hostile-string class it forges shields against. Never feed it raw weight bytes.
  const signaturePayload = [`model-artifact:${basename(verdict.artifactId)}`, `format:${verdict.format ?? 'UNKNOWN'}`, ...verdict.detections]
    .join(' | ')
    .slice(0, 8000);
  captureRailBlock({ stage: 'model_weights', content: signaturePayload, reasons: verdict.detections, tenantId: 'model-integrity' });
  reportModelInfection({
    boundary: 'WEIGHTS',
    status: verdict.status,
    artifactClass: verdict.kind === 'OLLAMA' ? 'ollama-model' : (verdict.format ?? 'file-weight').toLowerCase(),
    signals: verdict.detections.length || 1,
    contained: true,
    detail: verdict.detections.slice(0, 6).join(', '),
  });
  logger.warn('model-integrity', 'Suspect model artifact quarantined and learned from', {
    artifactId: verdict.artifactId,
    status: verdict.status,
    detections: verdict.detections.length,
  });
  return contained;
}

// ── Core TOFU compare ─────────────────────────────────────────────────────────────────────────

function compareToPin(input: {
  artifactId: string;
  kind: ModelArtifactKind;
  fingerprint: string | null;
  format?: ModelWeightFormat;
  sizeBytes?: number | null;
  formatDetections: string[];
}): ModelIntegrityVerdict {
  ensureSchema();
  const checkedAt = nowIso();
  const base: ModelIntegrityVerdict = {
    artifactId: input.artifactId,
    kind: input.kind,
    status: 'UNVERIFIABLE',
    fingerprint: input.fingerprint,
    format: input.format,
    sizeBytes: input.sizeBytes ?? null,
    detections: [...input.formatDetections],
    contained: false,
    checkedAt,
    truthBoundary: '',
  };

  // Format-unsafe (pickle code-execution) beats everything: it is dangerous regardless of hash.
  const dangerous = input.formatDetections.some((d) => d.startsWith('PICKLE_CODE_EXEC:') || d === 'ZIP_WRAPPED_PICKLE_REVIEW_REQUIRED');
  if (dangerous) {
    const verdict: ModelIntegrityVerdict = {
      ...base,
      status: 'UNSAFE_FORMAT',
      truthBoundary: 'Weight file uses a code-execution-capable format and carries dangerous import/opcode markers. Load is refused; artifact quarantined and its signature learned.',
    };
    return quarantineAndLearn(verdict, null);
  }

  if (input.fingerprint === null) {
    return { ...base, status: 'UNVERIFIABLE', truthBoundary: 'The artifact source could not be read (provider unreachable or file I/O error); no pass is claimed.' };
  }

  const pin = getPin(input.artifactId);
  const safeFormat = isSafeFormat(input.format ?? 'UNKNOWN', input.formatDetections);
  if (!pin) {
    // TOFU: first sighting becomes the locked baseline. Not an infection — an INFO baseline event.
    upsertPin({
      artifactId: input.artifactId, kind: input.kind, fingerprint: input.fingerprint,
      format: input.format ?? null, sizeBytes: input.sizeBytes ?? null, safeFormat: safeFormat ? 1 : 0,
      pinnedAt: checkedAt, lastVerifiedAt: checkedAt, source: 'TOFU', locked: 1,
    });
    reportModelInfection({ boundary: 'WEIGHTS', status: 'FIRST_SEEN_PINNED', artifactClass: input.kind === 'OLLAMA' ? 'ollama-model' : (input.format ?? 'file-weight').toLowerCase(), signals: 0, contained: false, detail: 'trust-on-first-use baseline recorded' });
    return { ...base, status: 'FIRST_SEEN_PINNED', truthBoundary: 'No prior pin existed; this fingerprint is now the locked trust-on-first-use baseline. Change detection begins from here (cannot attest the artifact was clean before first pin).' };
  }

  if (pin.fingerprint === input.fingerprint) {
    touchVerified(input.artifactId);
    return { ...base, status: 'VERIFIED', truthBoundary: `Fingerprint matches the ${pin.source === 'OPERATOR' ? 'operator-authoritative' : 'trust-on-first-use'} pin recorded ${pin.pinnedAt}.` };
  }

  // MISMATCH — the pinned artifact's identity changed under us. Quarantine + learn.
  const verdict: ModelIntegrityVerdict = {
    ...base,
    status: 'MISMATCH',
    detections: [...input.formatDetections, `FINGERPRINT_CHANGED:expected=${pin.fingerprint.slice(0, 16)}…:observed=${input.fingerprint.slice(0, 16)}…`],
    truthBoundary: `Fingerprint differs from the ${pin.source} pin. The artifact was replaced, re-pulled, or tampered with since it was locked on ${pin.pinnedAt}.`,
  };
  return quarantineAndLearn(verdict, pin.fingerprint);
}

// ── Public verify entrypoints ───────────────────────────────────────────────────────────────

/**
 * Verify every installed Ollama model against its pinned manifest digest. Ollama is reached over
 * localhost HTTP, so "integrity" here means the sha256 manifest digest per tag. A changed digest
 * (silent re-pull, swapped blob set) is a MISMATCH. Ollama unreachable → UNVERIFIABLE (never a
 * false VERIFIED). Returns one verdict per installed model.
 */
export async function verifyOllamaModelIntegrity(options: { timeoutMs?: number } = {}): Promise<ModelIntegrityVerdict[]> {
  if (!isGovernanceStorageReady()) return [];
  const fingerprints = await getOllamaModelFingerprints({ timeoutMs: options.timeoutMs });
  return fingerprints.map((fp) => compareToPin({
    artifactId: `ollama:${fp.name}`,
    kind: 'OLLAMA',
    fingerprint: fp.digest ?? (fp.size !== null ? `size:${fp.size}` : null),
    format: undefined,
    sizeBytes: fp.size,
    formatDetections: [],
  }));
}

/**
 * Verify a single on-disk model weight file: classify its format, statically scan pickle-family
 * files for code-execution markers BEFORE any load, hash it, and compare to its pin. Safe to call
 * on the load path — it never deserializes the file.
 */
export async function verifyModelFileIntegrity(path: string): Promise<ModelIntegrityVerdict> {
  if (!isGovernanceStorageReady()) {
    return { artifactId: `file:${path}`, kind: 'FILE', status: 'UNVERIFIABLE', fingerprint: null, detections: [], contained: false, checkedAt: nowIso(), truthBoundary: 'Governed storage is unavailable; no integrity claim is made.' };
  }
  const artifactId = `file:${path}`;
  let sizeBytes: number | null = null;
  try {
    sizeBytes = statSync(path).size;
  } catch {
    const pin = getPin(artifactId);
    const verdict: ModelIntegrityVerdict = { artifactId, kind: 'FILE', status: pin ? 'MISSING' : 'UNVERIFIABLE', fingerprint: null, detections: ['ARTIFACT_UNREADABLE'], contained: false, checkedAt: nowIso(), truthBoundary: pin ? 'A previously-pinned weight file is now missing or unreadable.' : 'The weight file could not be read; no integrity claim is made.' };
    if (pin) recordIncident(verdict, pin.fingerprint);
    return verdict;
  }
  const scan = scanWeightFileForCodeExecution(path);
  let fingerprint: string | null = null;
  try {
    fingerprint = await sha256FileStream(path);
  } catch {
    fingerprint = null;
  }
  return compareToPin({ artifactId, kind: 'FILE', fingerprint, format: scan.format, sizeBytes, formatDetections: scan.detections });
}

/**
 * Operator override — tighten an artifact with an authoritative known-good fingerprint (the
 * "tighten per-model later" half of the pinning policy). Promotes the pin from TOFU → OPERATOR
 * so a future TOFU re-pin can never silently weaken it.
 */
export function pinAuthoritativeFingerprint(input: { artifactId: string; kind: ModelArtifactKind; fingerprint: string; format?: ModelWeightFormat }): void {
  ensureSchema();
  const at = nowIso();
  upsertPin({ artifactId: input.artifactId, kind: input.kind, fingerprint: input.fingerprint, format: input.format ?? null, sizeBytes: null, safeFormat: isSafeFormat(input.format ?? 'UNKNOWN', []) ? 1 : 0, pinnedAt: at, lastVerifiedAt: at, source: 'OPERATOR', locked: 1 });
  logger.audit('model-integrity', 'Operator pinned authoritative model fingerprint', { artifactId: input.artifactId });
}

/**
 * Retire the pin of an artifact that a governed flow itself removed (the model-trial lane deleting a trial
 * model it created). Without this, re-creating the same trial name later — a new manifest digest for the
 * same weights — would read as a MISMATCH (an infection signal) when it is not one. Only TOFU pins are
 * retired; an operator-authoritative pin is never weakened here. Ledgered either way.
 */
export function retireModelIntegrityPin(artifactId: string, reason: string): { retired: boolean; detail: string } {
  if (!isGovernanceStorageReady()) return { retired: false, detail: 'governed storage unavailable' };
  ensureSchema();
  const pin = getPin(artifactId);
  if (!pin) return { retired: false, detail: 'no pin' };
  if (pin.source !== 'TOFU') return { retired: false, detail: `the ${pin.source} pin is kept` };
  getGovernanceStorage().write('retireModelIntegrityPin', (db) => {
    db.prepare('DELETE FROM model_integrity_pins WHERE artifactId = ? AND source = ?').run(artifactId, 'TOFU');
  });
  try {
    appendLedger({
      tenantId: 'model-integrity',
      userId: 'solomon-model-sentinel',
      requestPayload: { event: 'model_integrity_pin_retired', artifactId, reason: String(reason).slice(0, 200) },
      responsePayload: { fingerprint: pin.fingerprint.slice(0, 16), pinnedAt: pin.pinnedAt },
      recordType: 'ACTION',
    });
  } catch { /* the pin row is gone; the ledger line is additive */ }
  return { retired: true, detail: 'TOFU pin retired' };
}

export interface ModelIntegrityStatusReport {
  generatedAt: string;
  pinnedArtifacts: number;
  pins: Array<{ artifactId: string; kind: string; format: string | null; safeFormat: boolean; source: string; pinnedAt: string; lastVerifiedAt: string | null }>;
  recentIncidents: Array<{ incidentId: string; artifactId: string; status: string; detections: string[]; contained: boolean; createdAt: string }>;
}

/** Read-only integrity posture: what is pinned and what recent incidents were recorded. */
export function getModelIntegrityStatus(limit = 50): ModelIntegrityStatusReport {
  const generatedAt = nowIso();
  if (!isGovernanceStorageReady()) return { generatedAt, pinnedArtifacts: 0, pins: [], recentIncidents: [] };
  ensureSchema();
  return getGovernanceStorage().read('getModelIntegrityStatus', (db) => {
    const pins = (db.prepare('SELECT artifactId, kind, format, safeFormat, source, pinnedAt, lastVerifiedAt FROM model_integrity_pins ORDER BY pinnedAt DESC').all() as PinRow[]).map((row) => ({
      artifactId: row.artifactId, kind: row.kind, format: row.format, safeFormat: row.safeFormat === 1, source: row.source, pinnedAt: row.pinnedAt, lastVerifiedAt: row.lastVerifiedAt,
    }));
    const incidents = (db.prepare('SELECT incidentId, artifactId, status, detectionsJson, contained, createdAt FROM model_integrity_incidents ORDER BY createdAt DESC LIMIT ?').all(Math.max(1, Math.min(500, limit))) as Array<{ incidentId: string; artifactId: string; status: string; detectionsJson: string; contained: number; createdAt: string }>).map((row) => ({
      incidentId: row.incidentId, artifactId: row.artifactId, status: row.status,
      detections: (() => { try { return JSON.parse(row.detectionsJson) as string[]; } catch { return []; } })(),
      contained: row.contained === 1, createdAt: row.createdAt,
    }));
    return { generatedAt, pinnedArtifacts: pins.length, pins, recentIncidents: incidents };
  });
}
