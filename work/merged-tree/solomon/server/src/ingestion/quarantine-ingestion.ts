import { execFile } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { basename, extname, join, relative, resolve, sep } from 'node:path';
import { homedir, platform } from 'node:os';
import { canonicalJson } from '../utils/canonical-json.js';
import { getDataRoot } from '../utils/runtime-paths.js';
import { inspectPaymentAccountData } from '../runtime/payment-account-data-boundary.js';
import { describeHeavyRefusal } from '../runtime/heavy-job-admission.js';
import { paceChild, runPacedHeavyJob, runningTimeout } from '../runtime/paced-heavy-job.js';
import { HEAVY_JOB_RAM_ESTIMATES_MB } from '../runtime/heavy-slot-manager.js';

const ANALYZER_VERSION = 'quarantine-ingestion-v1';
const MAX_SOURCE_BYTES = 1024 * 1024 * 1024;
const MAX_STATIC_SCAN_BYTES = 64 * 1024 * 1024;
const MAX_PASSIVE_TEXT_BYTES = 32 * 1024 * 1024;
const CANONICALIZER_TIMEOUT_MS = 90_000;
const RECEIPT_DOMAIN = 'solomon-upload-promotion-receipt-v1\n';
const ANALYSIS_DOMAIN = 'solomon-upload-analysis-record-v1\n';

const PASSIVE_TEXT_EXTENSIONS = new Set(['.txt', '.csv', '.json', '.md', '.yaml', '.yml']);
const PASSIVE_CAD_EXTENSIONS = new Set(['.step', '.stp', '.obj', '.dxf']);

export const QUARANTINE_INGESTION_TRUTH_CONTRACT = Object.freeze({
  name: 'DEFENSIVE_UPLOAD_QUARANTINE_PRIMITIVE',
  version: ANALYZER_VERSION,
  guarantees: [
    'The original upload is copied into a tenant-derived quarantine directory before analysis.',
    'Original upload bytes are never executed and are never promoted as an ingestible artifact.',
    'External canonicalizers run only behind an available kernel-enforced network and filesystem boundary with a scrubbed environment.',
    'A promoted artifact is a decoded and re-encoded derivative with a tenant- and digest-bound HMAC receipt.',
    'Every returned disposition has a signed analysis record persisted beside the quarantined source.',
    'Archives, active content, executable content, type mismatches, incomplete scans, unsupported formats, and parser failures remain quarantined.',
    'Passive text and CAD containing payment account data are blocked before derivative promotion or catalog ingestion.',
  ],
  limitations: [
    'Static signatures and decode/re-encode do not prove the absence of a novel zero-day.',
    'Image low-bit quantization disrupts common pixel-channel payloads but cannot prove the absence of every steganographic message.',
    'This primitive emits a defensive signal; it does not attribute an attacker or impose an automatic permanent ban.',
    'The caller must protect and rotate the receipt-signing key and durably retain receipts where required.',
    'No malware sample is detonated. Dynamic behavior analysis belongs in a separately attested disposable sandbox.',
    'Passive CAD normalization proves bounded UTF-8 text and strips/rejects known external references; it does not prove CAD semantic validity or parser safety.',
    'A blocked raw upload remains in the governed quarantine retention boundary; retention and secure-deletion policy remain part of external PCI scoping.',
  ],
  automaticExternalAction: false,
  connectorAccess: false,
  credentialAccessByCanonicalizer: false,
});

type MagicKind =
  | 'image/png'
  | 'image/jpeg'
  | 'image/gif'
  | 'image/webp'
  | 'image/svg+xml'
  | 'video/mp4'
  | 'audio/wav'
  | 'audio/mpeg'
  | 'application/pdf'
  | 'application/zip'
  | 'application/gzip'
  | 'application/x-executable'
  | 'text/html'
  | 'text/plain'
  | 'unknown';

export interface QuarantineIndicator {
  code: string;
  severity: 'INFO' | 'SUSPICIOUS' | 'BLOCKING';
  detail: string;
}

export interface IsolationEvidence {
  adapter: 'MACOS_SANDBOX_EXEC' | 'LINUX_BWRAP' | 'LINUX_UNSHARE' | 'LINUX_UNSHARE_INSUFFICIENT' | 'UNAVAILABLE';
  kernelNetworkIsolationProven: boolean;
  filesystemBoundaryProven: boolean;
  environmentScrubbed: boolean;
  detail: string;
}

export interface PromotionReceiptPayload {
  receiptId: string;
  tenantId: string;
  sourceSha256: string;
  derivativeSha256: string;
  derivativeRef: string;
  analyzerVersion: string;
  isolation: IsolationEvidence;
  transformations: string[];
  promotedAt: string;
}

export interface SignedPromotionReceipt {
  algorithm: 'HMAC-SHA256';
  keyId: string;
  payload: PromotionReceiptPayload;
  signature: string;
}

export interface AnalysisRecordPayload {
  analysisId: string;
  tenantId: string;
  sourceSha256: string;
  sourceBytes: number;
  declaredExtension: string;
  detectedMagic: MagicKind;
  scanComplete: boolean;
  disposition: 'PROMOTED_DERIVATIVE' | 'QUARANTINED';
  indicatorCodes: string[];
  isolation: IsolationEvidence;
  derivativeRef: string | null;
  derivativeSha256: string | null;
  analyzerVersion: string;
  analyzedAt: string;
}

export interface SignedAnalysisRecord {
  algorithm: 'HMAC-SHA256';
  keyId: string;
  payload: AnalysisRecordPayload;
  signature: string;
}

export interface DefensiveUploadSignal {
  signalType: 'SUSPICIOUS_UPLOAD_QUARANTINED';
  tenantId: string;
  sourceSha256: string;
  indicators: string[];
  disposition: 'QUARANTINED';
  automaticBanRecommended: false;
  networkActionTaken: false;
  detail: string;
}

export interface QuarantineIngestionResult {
  status: 'PROMOTED_DERIVATIVE' | 'QUARANTINED';
  tenantId: string;
  originalFilename: string;
  quarantineRef: string;
  sourceSha256: string;
  sourceBytes: number;
  declaredExtension: string;
  detectedMagic: MagicKind;
  scanComplete: boolean;
  indicators: QuarantineIndicator[];
  isolation: IsolationEvidence;
  derivativeRef: string | null;
  derivativeSha256: string | null;
  receipt: SignedPromotionReceipt | null;
  analysisRecordRef: string;
  analysisRecord: SignedAnalysisRecord;
  defensiveSignal: DefensiveUploadSignal | null;
  sourceExecuted: false;
  externalNetworkAvailableToAnalyzer: false;
  truthContract: typeof QUARANTINE_INGESTION_TRUTH_CONTRACT;
}

export interface QuarantineIngestionInput {
  tenantId: string;
  sourcePath: string;
  originalFilename: string;
  receiptSigningKey: Buffer | string;
  receiptKeyId: string;
  now?: () => Date;
  canonicalizerTimeoutMs?: number;
}

interface CopiedSource {
  absolutePath: string;
  ref: string;
  sha256: string;
  bytes: number;
  scanBytes: Buffer;
  scanComplete: boolean;
}

interface CanonicalizationPlan {
  family: 'IMAGE' | 'VIDEO' | 'AUDIO' | 'PASSIVE_TEXT' | 'PASSIVE_CAD';
  tool: 'FFMPEG' | 'PYTHON3';
  extension: '.png' | '.mp4' | '.m4a' | '.txt' | '.json' | '.csv' | '.step' | '.stp' | '.obj' | '.dxf';
  transformations: string[];
  toolArgs: (input: string, output: string, canonicalizerScript: string | null) => string[];
}

function safeTenantKey(tenantId: string): string {
  const normalized = tenantId.trim();
  if (!normalized || normalized.length > 256) throw new Error('QUARANTINE_TENANT_ID_INVALID');
  return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 32);
}

function safeOriginalName(name: string): string {
  const safe = basename(name).replace(/[\u0000-\u001f\u007f]/g, '_').slice(0, 240);
  return safe || 'unnamed-upload';
}

function artifactRef(absolutePath: string): string {
  const root = resolve(getDataRoot());
  const absolute = resolve(absolutePath);
  if (absolute !== root && !absolute.startsWith(`${root}${sep}`)) throw new Error('QUARANTINE_ARTIFACT_OUTSIDE_DATA_ROOT');
  return relative(root, absolute).replace(/\\/g, '/');
}

function copySourceIntoQuarantine(input: QuarantineIngestionInput): CopiedSource {
  const tenantKey = safeTenantKey(input.tenantId);
  const quarantineDirectory = join(getDataRoot(), 'ingestion-quarantine', tenantKey);
  mkdirSync(quarantineDirectory, { recursive: true, mode: 0o700 });
  chmodSync(quarantineDirectory, 0o700);

  const destination = join(quarantineDirectory, `${randomUUID()}.blob`);
  let sourceFd: number | null = null;
  let destinationFd: number | null = null;
  const hash = createHash('sha256');
  const scanParts: Buffer[] = [];
  let scanned = 0;
  let copied = 0;

  try {
    sourceFd = openSync(resolve(input.sourcePath), fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    const sourceStat = fstatSync(sourceFd);
    if (!sourceStat.isFile()) throw new Error('QUARANTINE_SOURCE_NOT_REGULAR_FILE');
    if (sourceStat.size <= 0) throw new Error('QUARANTINE_SOURCE_EMPTY');
    if (sourceStat.size > MAX_SOURCE_BYTES) throw new Error('QUARANTINE_SOURCE_TOO_LARGE');

    destinationFd = openSync(destination, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o600);
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    while (true) {
      const count = readSync(sourceFd, buffer, 0, buffer.length, null);
      if (count === 0) break;
      const chunk = buffer.subarray(0, count);
      hash.update(chunk);
      let offset = 0;
      while (offset < count) offset += writeSync(destinationFd, chunk, offset, count - offset);
      copied += count;
      if (scanned < MAX_STATIC_SCAN_BYTES) {
        const retain = Math.min(count, MAX_STATIC_SCAN_BYTES - scanned);
        scanParts.push(Buffer.from(chunk.subarray(0, retain)));
        scanned += retain;
      }
    }
    if (copied !== sourceStat.size) throw new Error('QUARANTINE_SOURCE_CHANGED_DURING_COPY');
  } catch (error) {
    rmSync(destination, { force: true });
    throw error;
  } finally {
    if (destinationFd !== null) closeSync(destinationFd);
    if (sourceFd !== null) closeSync(sourceFd);
  }

  chmodSync(destination, 0o400);
  return {
    absolutePath: destination,
    ref: artifactRef(destination),
    sha256: hash.digest('hex'),
    bytes: copied,
    scanBytes: Buffer.concat(scanParts),
    scanComplete: copied <= MAX_STATIC_SCAN_BYTES,
  };
}

function startsWith(bytes: Buffer, signature: number[], offset = 0): boolean {
  return signature.every((value, index) => bytes[offset + index] === value);
}

function textPreview(bytes: Buffer): string {
  return bytes.toString('utf8').replace(/\u0000/g, '');
}

function detectMagic(bytes: Buffer): MagicKind {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (bytes.subarray(0, 6).toString('ascii') === 'GIF87a' || bytes.subarray(0, 6).toString('ascii') === 'GIF89a') return 'image/gif';
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WAVE') return 'audio/wav';
  if (bytes.subarray(4, 8).toString('ascii') === 'ftyp') return 'video/mp4';
  if (bytes.subarray(0, 3).toString('ascii') === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (bytes.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWith(bytes, [0x50, 0x4b, 0x05, 0x06]) || startsWith(bytes, [0x50, 0x4b, 0x07, 0x08])) return 'application/zip';
  if (startsWith(bytes, [0x1f, 0x8b])) return 'application/gzip';
  if (startsWith(bytes, [0x7f, 0x45, 0x4c, 0x46]) || startsWith(bytes, [0x4d, 0x5a]) || startsWith(bytes, [0xcf, 0xfa, 0xed, 0xfe]) || startsWith(bytes, [0xfe, 0xed, 0xfa, 0xcf])) return 'application/x-executable';

  const preview = textPreview(bytes.subarray(0, Math.min(bytes.length, 256 * 1024))).trimStart();
  if (/^<svg(?:\s|>)/i.test(preview)) return 'image/svg+xml';
  if (/^(?:<!doctype\s+html|<html(?:\s|>))/i.test(preview)) return 'text/html';
  if (bytes.length > 0 && !bytes.subarray(0, Math.min(bytes.length, 64 * 1024)).includes(0)) return 'text/plain';
  return 'unknown';
}

const EXTENSION_MAGIC: Record<string, MagicKind[]> = {
  '.png': ['image/png'], '.jpg': ['image/jpeg'], '.jpeg': ['image/jpeg'], '.gif': ['image/gif'], '.webp': ['image/webp'],
  '.svg': ['image/svg+xml'], '.mp4': ['video/mp4'], '.mov': ['video/mp4'], '.m4v': ['video/mp4'], '.wav': ['audio/wav'],
  '.mp3': ['audio/mpeg'], '.pdf': ['application/pdf'], '.zip': ['application/zip'], '.gz': ['application/gzip'],
  '.html': ['text/html'], '.htm': ['text/html'], '.txt': ['text/plain'], '.md': ['text/plain'], '.csv': ['text/plain'],
  '.json': ['text/plain'], '.yaml': ['text/plain'], '.yml': ['text/plain'], '.xml': ['text/plain'], '.js': ['text/plain'], '.ts': ['text/plain'],
  '.step': ['text/plain'], '.stp': ['text/plain'], '.obj': ['text/plain'], '.dxf': ['text/plain'],
  '.exe': ['application/x-executable'], '.dll': ['application/x-executable'], '.dylib': ['application/x-executable'], '.so': ['application/x-executable'],
};

function findIndicators(bytes: Buffer, extension: string, magic: MagicKind, scanComplete: boolean): QuarantineIndicator[] {
  const indicators: QuarantineIndicator[] = [];
  const expected = EXTENSION_MAGIC[extension];
  if (!scanComplete) indicators.push({ code: 'STATIC_SCAN_INCOMPLETE', severity: 'BLOCKING', detail: `Static scan is capped at ${MAX_STATIC_SCAN_BYTES} bytes.` });
  if (!expected) indicators.push({ code: 'UNSUPPORTED_EXTENSION', severity: 'BLOCKING', detail: `No promotion policy exists for extension ${extension || '(none)'}.` });
  else if (!expected.includes(magic)) indicators.push({ code: 'EXTENSION_MAGIC_MISMATCH', severity: 'BLOCKING', detail: `Extension ${extension} does not match detected ${magic}.` });
  if ((PASSIVE_TEXT_EXTENSIONS.has(extension) || PASSIVE_CAD_EXTENSIONS.has(extension)) && bytes.length > MAX_PASSIVE_TEXT_BYTES) {
    indicators.push({ code: 'PASSIVE_TEXT_TOO_LARGE', severity: 'BLOCKING', detail: `Passive text/CAD promotion is capped at ${MAX_PASSIVE_TEXT_BYTES} bytes.` });
  }
  if (magic === 'text/plain' && (PASSIVE_TEXT_EXTENSIONS.has(extension) || PASSIVE_CAD_EXTENSIONS.has(extension))) {
    const paymentData = inspectPaymentAccountData(textPreview(bytes), {
      maxStringBytes: MAX_PASSIVE_TEXT_BYTES,
      maxTotalStringBytes: MAX_PASSIVE_TEXT_BYTES,
    });
    if (!paymentData.allowed) {
      const scanBlocked = paymentData.decision === 'BOUNDARY_SCAN_BLOCKED';
      indicators.push({
        code: scanBlocked ? 'PAYMENT_ACCOUNT_DATA_SCAN_INCOMPLETE' : 'PAYMENT_ACCOUNT_DATA_DETECTED',
        severity: 'BLOCKING',
        detail: scanBlocked
          ? 'Payment-account-data inspection could not complete within its bounded policy; the upload cannot be promoted.'
          : `Payment account data class(es) ${paymentData.violationClasses.join(', ')} are not eligible for upload promotion.`,
      });
    }
  }

  if (magic === 'application/x-executable') indicators.push({ code: 'EXECUTABLE_CONTENT', severity: 'BLOCKING', detail: 'Executable magic is never eligible for ingestion.' });
  if (magic === 'application/zip' || magic === 'application/gzip') indicators.push({ code: 'ARCHIVE_CONTENT', severity: 'BLOCKING', detail: 'Archives require a separate bounded unpacking policy and remain quarantined.' });
  if (magic === 'application/pdf') indicators.push({ code: 'UNSUPPORTED_COMPLEX_DOCUMENT', severity: 'BLOCKING', detail: 'PDF parser isolation and active-object removal are not implemented in this primitive.' });
  const passiveTextPolicy = magic === 'text/plain' && (PASSIVE_TEXT_EXTENSIONS.has(extension) || PASSIVE_CAD_EXTENSIONS.has(extension));
  if (magic === 'image/svg+xml' || magic === 'text/html' || (magic === 'text/plain' && !passiveTextPolicy) || magic === 'unknown') {
    indicators.push({ code: 'NO_SAFE_DERIVATIVE_POLICY', severity: 'BLOCKING', detail: `Detected ${magic} is not eligible for binary derivative promotion.` });
  }

  const latin = bytes.toString('latin1');
  const activePatterns: Array<[string, RegExp]> = [
    ['EMBEDDED_SCRIPT', /<script\b|javascript\s*:|\bon(?:load|error|click|focus|mouseover)\s*=/i],
    ['PDF_ACTIVE_OBJECT', /\/(?:JavaScript|JS|OpenAction|AA|Launch|RichMedia|EmbeddedFile)\b/i],
    ['SHELL_OR_EXEC_MARKER', /(?:^|[\r\n])\s*#!\s*\/(?:bin|usr\/bin)\/|\b(?:powershell|cmd\.exe)\b/i],
    ['OFFICE_MACRO_MARKER', /vbaProject\.bin|_VBA_PROJECT|word\/vbaData\.xml/i],
  ];
  for (const [code, pattern] of activePatterns) {
    if (pattern.test(latin)) indicators.push({ code, severity: 'BLOCKING', detail: `${code.replace(/_/g, ' ').toLowerCase()} detected in quarantined bytes.` });
  }
  if (/(?:https?|ftp|file|smb|data)\s*:\/\//i.test(latin)) {
    const activeReference = magic === 'image/svg+xml' || magic === 'text/html' || PASSIVE_CAD_EXTENSIONS.has(extension);
    indicators.push({ code: 'EXTERNAL_RESOURCE_REFERENCE', severity: activeReference ? 'BLOCKING' : 'INFO', detail: activeReference ? 'An externally resolvable reference is not admitted in this format.' : 'A URL remains passive text; no fetch is performed by quarantine or promotion.' });
  }

  const embeddedSignatures: Array<[string, Buffer]> = [
    ['EMBEDDED_ZIP_SIGNATURE', Buffer.from([0x50, 0x4b, 0x03, 0x04])],
    ['EMBEDDED_PDF_SIGNATURE', Buffer.from('%PDF-', 'ascii')],
    ['EMBEDDED_PE_SIGNATURE', Buffer.from('MZ', 'ascii')],
    ['EMBEDDED_ELF_SIGNATURE', Buffer.from([0x7f, 0x45, 0x4c, 0x46])],
  ];
  if (magic.startsWith('image/') || magic.startsWith('video/') || magic.startsWith('audio/')) {
    for (const [code, signature] of embeddedSignatures) {
      const position = bytes.indexOf(signature, 16);
      if (position >= 0) indicators.push({ code, severity: 'BLOCKING', detail: `A second format signature occurs at byte ${position}.` });
    }
  }

  if (magic === 'image/png') {
    const iend = bytes.indexOf(Buffer.from([0x49, 0x45, 0x4e, 0x44]));
    if (iend < 0) indicators.push({ code: 'PNG_STRUCTURE_INCOMPLETE', severity: 'BLOCKING', detail: 'PNG IEND chunk was not found.' });
    else if (iend + 8 < bytes.length) indicators.push({ code: 'TRAILING_CONTAINER_PAYLOAD', severity: 'BLOCKING', detail: 'Bytes follow the PNG terminal chunk.' });
  }
  if (magic === 'image/jpeg') {
    const eoi = bytes.lastIndexOf(Buffer.from([0xff, 0xd9]));
    if (eoi < 0) indicators.push({ code: 'JPEG_STRUCTURE_INCOMPLETE', severity: 'BLOCKING', detail: 'JPEG EOI marker was not found.' });
    else if (eoi + 2 < bytes.length) indicators.push({ code: 'TRAILING_CONTAINER_PAYLOAD', severity: 'BLOCKING', detail: 'Bytes follow the JPEG terminal marker.' });
  }

  return indicators.filter((indicator, index, all) => all.findIndex((candidate) => candidate.code === indicator.code) === index);
}

const PASSIVE_CANONICALIZER_SCRIPT = String.raw`import csv, io, json, os, sys, unicodedata
MAX_BYTES = 32 * 1024 * 1024
kind, source, target = sys.argv[1:4]
with open(source, 'rb') as handle:
    raw = handle.read(MAX_BYTES + 1)
if len(raw) > MAX_BYTES:
    raise ValueError('PASSIVE_TEXT_TOO_LARGE')
text = raw.decode('utf-8-sig', 'strict')
if any(ord(ch) < 32 and ch not in '\n\r\t' for ch in text):
    raise ValueError('PASSIVE_TEXT_CONTROL_CHARACTER')
text = unicodedata.normalize('NFC', text.replace('\r\n', '\n').replace('\r', '\n'))
lower = text.lower()
if kind in ('.step', '.stp') and any(marker in lower for marker in ('document_file', 'external_reference', 'http://', 'https://', 'file://')):
    raise ValueError('CAD_EXTERNAL_REFERENCE')
if kind == '.obj' and any(line.lstrip().lower().startswith(('mtllib ', 'call ')) for line in text.splitlines()):
    raise ValueError('CAD_EXTERNAL_REFERENCE')
if kind == '.dxf' and any(marker in lower for marker in ('imagedef', 'pdfdefinition', 'dwfdefinition', 'dgndefinition', 'hyperlinkbase', 'http://', 'https://', 'file://')):
    raise ValueError('CAD_EXTERNAL_REFERENCE')
if kind == '.json':
    value = json.loads(text)
    nodes = 0
    def inspect(item, depth=0):
        global nodes
        nodes += 1
        if depth > 64 or nodes > 1000000:
            raise ValueError('JSON_COMPLEXITY_LIMIT')
        if isinstance(item, dict):
            if any(key in ('__proto__', 'prototype', 'constructor') for key in item):
                raise ValueError('JSON_DANGEROUS_KEY')
            for child in item.values(): inspect(child, depth + 1)
        elif isinstance(item, list):
            for child in item: inspect(child, depth + 1)
    inspect(value)
    output = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')) + '\n'
elif kind == '.csv':
    source_rows = csv.reader(io.StringIO(text, newline=''))
    target_buffer = io.StringIO(newline='')
    writer = csv.writer(target_buffer, lineterminator='\n')
    rows = 0
    for row in source_rows:
        rows += 1
        if rows > 1000000 or len(row) > 16384 or any(len(cell) > 1000000 for cell in row):
            raise ValueError('CSV_COMPLEXITY_LIMIT')
        writer.writerow([("'" + cell) if cell.lstrip().startswith(('=', '+', '-', '@')) else cell for cell in row])
    output = target_buffer.getvalue()
else:
    output = text if text.endswith('\n') else text + '\n'
encoded = output.encode('utf-8', 'strict')
if len(encoded) > MAX_BYTES:
    raise ValueError('PASSIVE_DERIVATIVE_TOO_LARGE')
fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
with os.fdopen(fd, 'wb') as handle:
    handle.write(encoded)
    handle.flush()
    os.fsync(handle.fileno())
`;

function canonicalizationPlan(magic: MagicKind, extension: string): CanonicalizationPlan | null {
  if (magic === 'image/png' || magic === 'image/jpeg' || magic === 'image/gif' || magic === 'image/webp') {
    return {
      family: 'IMAGE',
      tool: 'FFMPEG',
      extension: '.png',
      transformations: ['DECODE_REENCODE', 'METADATA_STRIPPED', 'ALPHA_REMOVED', 'PIXEL_LOW_BITS_QUANTIZED', 'SINGLE_FRAME_ONLY'],
      toolArgs: (input, output) => ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-i', input, '-map_metadata', '-1', '-map_chapters', '-1', '-frames:v', '1', '-vf', 'format=rgb24,lutrgb=r=floor(val/4)*4:g=floor(val/4)*4:b=floor(val/4)*4', '-f', 'image2', output],
    };
  }
  if (magic === 'video/mp4') {
    return {
      family: 'VIDEO',
      tool: 'FFMPEG',
      extension: '.mp4',
      transformations: ['DECODE_REENCODE', 'METADATA_STRIPPED', 'CHAPTERS_STRIPPED', 'H264_YUV420P', 'AAC_AUDIO'],
      toolArgs: (input, output) => ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-i', input, '-map_metadata', '-1', '-map_chapters', '-1', '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', output],
    };
  }
  if (magic === 'audio/wav' || magic === 'audio/mpeg') {
    return {
      family: 'AUDIO',
      tool: 'FFMPEG',
      extension: '.m4a',
      transformations: ['DECODE_REENCODE', 'METADATA_STRIPPED', 'CHAPTERS_STRIPPED', 'AAC_AUDIO'],
      toolArgs: (input, output) => ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-i', input, '-map_metadata', '-1', '-map_chapters', '-1', '-vn', '-c:a', 'aac', '-b:a', '192k', output],
    };
  }
  if (magic === 'text/plain' && (PASSIVE_TEXT_EXTENSIONS.has(extension) || PASSIVE_CAD_EXTENSIONS.has(extension))) {
    const outputExtension = extension === '.json' ? '.json' : extension === '.csv' ? '.csv' : PASSIVE_CAD_EXTENSIONS.has(extension) ? extension as '.step' | '.stp' | '.obj' | '.dxf' : '.txt';
    return {
      family: PASSIVE_CAD_EXTENSIONS.has(extension) ? 'PASSIVE_CAD' : 'PASSIVE_TEXT',
      tool: 'PYTHON3',
      extension: outputExtension,
      transformations: extension === '.csv'
        ? ['STRICT_UTF8', 'UNICODE_NFC', 'LINE_ENDINGS_NORMALIZED', 'SPREADSHEET_FORMULAS_NEUTRALIZED', 'PASSIVE_DATA_ONLY']
        : extension === '.json'
          ? ['STRICT_UTF8', 'JSON_PARSED', 'DANGEROUS_KEYS_REJECTED', 'CANONICAL_JSON', 'PASSIVE_DATA_ONLY']
          : PASSIVE_CAD_EXTENSIONS.has(extension)
            ? ['STRICT_UTF8', 'UNICODE_NFC', 'LINE_ENDINGS_NORMALIZED', 'KNOWN_EXTERNAL_REFERENCES_REJECTED', 'PASSIVE_CAD_TEXT_ONLY']
            : ['STRICT_UTF8', 'UNICODE_NFC', 'LINE_ENDINGS_NORMALIZED', 'ACTIVE_MARKERS_REJECTED', 'PASSIVE_TEXT_ONLY'],
      toolArgs: (input, output, script) => {
        if (!script) throw new Error('PASSIVE_CANONICALIZER_SCRIPT_REQUIRED');
        return ['-I', '-S', script, extension, input, output];
      },
    };
  }
  return null;
}

function resolveCanonicalizer(tool: CanonicalizationPlan['tool']): string | null {
  const candidates = tool === 'PYTHON3'
    ? ['/usr/bin/python3']
    : platform() === 'linux'
      ? ['/usr/bin/ffmpeg']
      : ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'];
  for (const candidate of candidates) {
    try {
      const path = realpathSync(candidate);
      if (existsSync(path)) return path;
    } catch {
      // Absence is represented truthfully by a null result.
    }
  }
  return null;
}

function run(command: string, args: string[], options: { cwd: string; timeoutMs: number }): Promise<{ code: number; stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = execFile(command, args, {
      cwd: options.cwd,
      maxBuffer: 1024 * 1024,
      env: { PATH: '/usr/bin:/bin', HOME: options.cwd, TMPDIR: options.cwd, LANG: 'C', LC_ALL: 'C' },
      windowsHide: true,
    }, (error, _stdout, stderr) => { timer.clear(); resolvePromise({ code: typeof error?.code === 'number' ? error.code : error ? 1 : 0, stderr: String(stderr ?? '').slice(0, 1000) }); });
    // sandbox-exec execs the tool in place, so pacing its pid paces the canonicalizer. Running-time timeout:
    // inside a paced job, time the pacer held it paused does not count.
    paceChild(child);
    const timer = runningTimeout(child, options.timeoutMs, () => child.kill('SIGTERM'));
  });
}

function schemeLiteral(value: string): string {
  return JSON.stringify(value);
}

function resolveSystemBinary(candidates: string[]): string | null {
  for (const candidate of candidates) {
    try {
      const path = realpathSync(candidate);
      if (existsSync(path)) return path;
    } catch {
      // A missing candidate is represented truthfully by continuing the search.
    }
  }
  return null;
}

// A single-quoted POSIX-shell literal. The quarantine/staging paths are composed
// only from a system temp root plus hex tenant and UUID segments, but any path
// carrying a single quote is rejected so an operator-configured data root can
// never break out of the quoting and inject shell.
function shellSingleQuote(value: string): string {
  if (value.includes("'")) throw new Error('QUARANTINE_SANDBOX_PATH_UNSAFE');
  return `'${value}'`;
}

interface LinuxUnshareTools {
  unshare: string;
  sh: string;
  trueBin: string;
  mount: string;
  umount: string;
  pivotRoot: string;
}

function resolveLinuxUnshareTools(): LinuxUnshareTools | null {
  const unshare = resolveSystemBinary(['/usr/bin/unshare', '/bin/unshare']);
  const sh = resolveSystemBinary(['/bin/sh', '/usr/bin/sh']);
  const trueBin = resolveSystemBinary(['/usr/bin/true', '/bin/true']);
  const mount = resolveSystemBinary(['/usr/bin/mount', '/bin/mount']);
  const umount = resolveSystemBinary(['/usr/bin/umount', '/bin/umount']);
  const pivotRoot = resolveSystemBinary(['/usr/sbin/pivot_root', '/sbin/pivot_root', '/usr/bin/pivot_root']);
  if (!unshare || !sh || !trueBin || !mount || !umount || !pivotRoot) return null;
  return { unshare, sh, trueBin, mount, umount, pivotRoot };
}

const LINUX_UNSHARE_NAMESPACE_FLAGS = ['--user', '--map-root-user', '--mount', '--net', '--pid', '--fork'];

// Bootstrap executed as PID 1 inside the unshared user+mount+net+pid namespaces.
// It builds a fresh minimal root on a private tmpfs (only read-only system
// runtime, the single quarantined source, /dev/null, /dev/urandom, and the
// read-write derivative staging directory are mounted), pivots into it, detaches
// the old root, then execs the canonicalizer. Because the network namespace is
// empty, the canonicalizer has no route to any host; because the root is a
// sealed tmpfs, it cannot read connector stores or credentials or write outside
// staging. If any step fails the script exits non-zero before the canonicalizer
// runs, so a derivative is only ever produced under a proven boundary.
function buildLinuxUnshareBootstrap(tools: LinuxUnshareTools, newRoot: string, source: string, stage: string): string {
  const nr = shellSingleQuote(newRoot);
  const src = shellSingleQuote(source);
  const st = shellSingleQuote(stage);
  return [
    `NEWROOT=${nr}`,
    `${tools.mount} -t tmpfs tmpfs "$NEWROOT" || exit 91`,
    'mkdir -p "$NEWROOT/usr" "$NEWROOT/lib" "$NEWROOT/lib64" "$NEWROOT/bin" "$NEWROOT/proc" "$NEWROOT/dev" "$NEWROOT/work/output" "$NEWROOT/oldroot" || exit 92',
    ': > "$NEWROOT/work/source.blob" || exit 92',
    ': > "$NEWROOT/dev/null" || exit 92',
    ': > "$NEWROOT/dev/urandom" || exit 92',
    `for d in /usr /lib /lib64 /bin; do if [ -e "$d" ]; then ${tools.mount} --bind "$d" "$NEWROOT$d" && ${tools.mount} -o remount,ro,bind "$NEWROOT$d" || exit 93; fi; done`,
    `${tools.mount} --bind /dev/null "$NEWROOT/dev/null" || exit 94`,
    `${tools.mount} --bind /dev/urandom "$NEWROOT/dev/urandom" || exit 94`,
    `${tools.mount} --bind ${src} "$NEWROOT/work/source.blob" && ${tools.mount} -o remount,ro,bind "$NEWROOT/work/source.blob" || exit 95`,
    `${tools.mount} --bind ${st} "$NEWROOT/work/output" || exit 96`,
    'cd "$NEWROOT" || exit 97',
    `${tools.pivotRoot} . oldroot || exit 98`,
    'cd / || exit 99',
    `${tools.mount} -t proc proc /proc 2>/dev/null`,
    `${tools.umount} -l /oldroot 2>/dev/null`,
    'exec "$@"',
    '',
  ].join('\n');
}

async function isolationFor(source: string, workingDirectory: string, ffmpeg: string): Promise<{ evidence: IsolationEvidence; command: string | null; argsPrefix: string[] }> {
  if (platform() === 'darwin' && existsSync('/usr/bin/sandbox-exec')) {
    const probe = await run('/usr/bin/sandbox-exec', ['-p', '(version 1) (allow default) (deny network*)', '/usr/bin/true'], { cwd: workingDirectory, timeoutMs: 5_000 });
    if (probe.code !== 0) return { evidence: { adapter: 'UNAVAILABLE', kernelNetworkIsolationProven: false, filesystemBoundaryProven: false, environmentScrubbed: true, detail: 'macOS sandbox-exec exists but its deny-network policy could not be applied.' }, command: null, argsPrefix: [] };
    // Broad user/private roots protect connector stores and credentials. The
    // literal source and staging rules below are more specific exceptions.
    // Do not add getDataRoot() as an overlapping nested deny: sandbox-exec
    // resolves that more-specific deny ahead of the literal source exception.
    const protectedRoots = [...new Set([homedir(), '/private/var/folders'].filter((path) => path && existsSync(path)).map((path) => realpathSync(path)))];
    const canonicalDataRoot = realpathSync(getDataRoot());
    const dataRootProtected = protectedRoots.some((root) => canonicalDataRoot === root || canonicalDataRoot.startsWith(`${root}${sep}`));
    if (!dataRootProtected) {
      return { evidence: { adapter: 'UNAVAILABLE', kernelNetworkIsolationProven: false, filesystemBoundaryProven: false, environmentScrubbed: true, detail: 'The configured data root is outside macOS protected user/private roots, so connector and credential isolation cannot be proven.' }, command: null, argsPrefix: [] };
    }
    const policy = [
      '(version 1)',
      '(allow default)',
      '(deny network*)',
      '(deny file-write*)',
      ...protectedRoots.map((path) => `(deny file-read* (subpath ${schemeLiteral(path)}))`),
      `(allow file-read* (literal ${schemeLiteral(source)}))`,
      `(allow file-read* file-write* (subpath ${schemeLiteral(workingDirectory)}))`,
    ].join('\n');
    return {
      evidence: { adapter: 'MACOS_SANDBOX_EXEC', kernelNetworkIsolationProven: true, filesystemBoundaryProven: true, environmentScrubbed: true, detail: 'sandbox-exec denies every network operation and every write outside derivative staging; user/data roots are unreadable except for the single quarantined source and staging directory.' },
      command: '/usr/bin/sandbox-exec',
      argsPrefix: ['-p', policy, ffmpeg],
    };
  }

  if (platform() === 'linux') {
    const bwrap = ['/usr/bin/bwrap', '/bin/bwrap'].find(existsSync);
    if (bwrap) {
      const probeArgs = ['--unshare-all', '--new-session', '--die-with-parent'];
      for (const directory of ['/usr', '/lib', '/lib64']) if (existsSync(directory)) probeArgs.push('--ro-bind', directory, directory);
      probeArgs.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--', '/usr/bin/true');
      const probe = await run(bwrap, probeArgs, { cwd: workingDirectory, timeoutMs: 5_000 });
      if (probe.code === 0) {
        const prefix = ['--unshare-all', '--new-session', '--die-with-parent'];
        for (const directory of ['/usr', '/lib', '/lib64']) if (existsSync(directory)) prefix.push('--ro-bind', directory, directory);
        prefix.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--dir', '/work', '--ro-bind', source, '/work/source.blob', '--bind', workingDirectory, '/work/output', '--chdir', '/work/output', '--', ffmpeg);
        return { evidence: { adapter: 'LINUX_BWRAP', kernelNetworkIsolationProven: true, filesystemBoundaryProven: true, environmentScrubbed: true, detail: 'bubblewrap unshares the network and all other namespaces; only system runtime files, one source file, and derivative staging are mounted.' }, command: bwrap, argsPrefix: prefix };
      }
    }
    const unshareTools = resolveLinuxUnshareTools();
    if (unshareTools) {
      const newRoot = join(workingDirectory, '.sandbox-root');
      mkdirSync(newRoot, { recursive: false, mode: 0o700 });
      const bootstrapPath = join(workingDirectory, 'sandbox-boot.sh');
      writeFileSync(bootstrapPath, buildLinuxUnshareBootstrap(unshareTools, newRoot, source, workingDirectory), { encoding: 'utf8', mode: 0o500, flag: 'wx' });
      chmodSync(bootstrapPath, 0o500);
      const argsPrefix = [...LINUX_UNSHARE_NAMESPACE_FLAGS, unshareTools.sh, bootstrapPath, ffmpeg];
      // Prove the entire mechanism on this host before admitting a canonicalizer:
      // create the namespaces, build and pivot into the sealed root, and exit via
      // /bin/true. Success means the network namespace is empty and the filesystem
      // boundary holds; only then is kernel isolation claimed.
      const probe = await run(unshareTools.unshare, [...LINUX_UNSHARE_NAMESPACE_FLAGS, unshareTools.sh, bootstrapPath, unshareTools.trueBin], { cwd: workingDirectory, timeoutMs: 5_000 });
      if (probe.code === 0) {
        return { evidence: { adapter: 'LINUX_UNSHARE', kernelNetworkIsolationProven: true, filesystemBoundaryProven: true, environmentScrubbed: true, detail: 'unshare enters private user, mount, network, and pid namespaces; a tmpfs root exposes only read-only system runtime, one read-only source, and read-write derivative staging, and the empty network namespace has no route to any host.' }, command: unshareTools.unshare, argsPrefix };
      }
      return { evidence: { adapter: 'LINUX_UNSHARE_INSUFFICIENT', kernelNetworkIsolationProven: false, filesystemBoundaryProven: false, environmentScrubbed: true, detail: `unshare is present but the namespace + pivot_root probe failed on this host (code ${probe.code}); canonicalization fails closed.` }, command: null, argsPrefix: [] };
    }
    if (existsSync('/usr/bin/unshare') || existsSync('/bin/unshare')) {
      return { evidence: { adapter: 'LINUX_UNSHARE_INSUFFICIENT', kernelNetworkIsolationProven: false, filesystemBoundaryProven: false, environmentScrubbed: true, detail: 'unshare is present, but this runtime has not proven both a private network namespace and a sealed filesystem; canonicalization fails closed.' }, command: null, argsPrefix: [] };
    }
  }
  return { evidence: { adapter: 'UNAVAILABLE', kernelNetworkIsolationProven: false, filesystemBoundaryProven: false, environmentScrubbed: true, detail: 'No supported kernel isolation adapter is available; external canonicalization fails closed.' }, command: null, argsPrefix: [] };
}

function signingKey(value: Buffer | string): Buffer {
  const key = Buffer.isBuffer(value) ? Buffer.from(value) : Buffer.from(value, 'utf8');
  if (key.length < 32) throw new Error('QUARANTINE_RECEIPT_KEY_TOO_SHORT');
  return key;
}

function signReceipt(payload: PromotionReceiptPayload, keyId: string, key: Buffer): SignedPromotionReceipt {
  if (!keyId.trim()) throw new Error('QUARANTINE_RECEIPT_KEY_ID_REQUIRED');
  return { algorithm: 'HMAC-SHA256', keyId, payload, signature: createHmac('sha256', key).update(`${RECEIPT_DOMAIN}${keyId}\n${canonicalJson(payload)}`, 'utf8').digest('base64url') };
}

export function verifyPromotionReceipt(receipt: SignedPromotionReceipt, receiptSigningKey: Buffer | string): boolean {
  try {
    if (receipt.algorithm !== 'HMAC-SHA256' || !receipt.keyId) return false;
    const expected = createHmac('sha256', signingKey(receiptSigningKey)).update(`${RECEIPT_DOMAIN}${receipt.keyId}\n${canonicalJson(receipt.payload)}`, 'utf8').digest();
    const actual = Buffer.from(receipt.signature, 'base64url');
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function signAnalysisRecord(payload: AnalysisRecordPayload, keyId: string, key: Buffer): SignedAnalysisRecord {
  return { algorithm: 'HMAC-SHA256', keyId, payload, signature: createHmac('sha256', key).update(`${ANALYSIS_DOMAIN}${keyId}\n${canonicalJson(payload)}`, 'utf8').digest('base64url') };
}

export function verifyAnalysisRecord(record: SignedAnalysisRecord, receiptSigningKey: Buffer | string): boolean {
  try {
    if (record.algorithm !== 'HMAC-SHA256' || !record.keyId) return false;
    const expected = createHmac('sha256', signingKey(receiptSigningKey)).update(`${ANALYSIS_DOMAIN}${record.keyId}\n${canonicalJson(record.payload)}`, 'utf8').digest();
    const actual = Buffer.from(record.signature, 'base64url');
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function persistAnalysisRecord(copied: CopiedSource, payload: AnalysisRecordPayload, keyId: string, key: Buffer): { ref: string; record: SignedAnalysisRecord } {
  const record = signAnalysisRecord(payload, keyId, key);
  const path = `${copied.absolutePath}.analysis.json`;
  try {
    writeFileSync(path, canonicalJson(record), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    chmodSync(path, 0o400);
  } catch (error) {
    rmSync(path, { force: true });
    throw new Error(`QUARANTINE_ANALYSIS_RECORD_WRITE_FAILED:${(error as Error).message}`);
  }
  return { ref: artifactRef(path), record };
}

function sourceHash(path: string): { sha256: string; bytes: number } {
  const fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  const hash = createHash('sha256');
  let bytes = 0;
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    while (true) {
      const count = readSync(fd, buffer, 0, buffer.length, null);
      if (count === 0) break;
      hash.update(buffer.subarray(0, count));
      bytes += count;
    }
  } finally {
    closeSync(fd);
  }
  return { sha256: hash.digest('hex'), bytes };
}

function quarantinedResult(input: QuarantineIngestionInput, copied: CopiedSource, magic: MagicKind, extension: string, indicators: QuarantineIndicator[], isolation: IsolationEvidence, key: Buffer): QuarantineIngestionResult {
  const nonAttributionIndicators = new Set([
    'UNSUPPORTED_EXTENSION', 'NO_SAFE_DERIVATIVE_POLICY', 'ARCHIVE_CONTENT', 'UNSUPPORTED_COMPLEX_DOCUMENT',
    'CANONICALIZER_UNAVAILABLE', 'CANONICALIZER_FAILED', 'CANONICALIZER_EMPTY_OUTPUT', 'KERNEL_ISOLATION_UNPROVEN',
    'RECEIPT_AUTHORITY_UNAVAILABLE',
  ]);
  const suspiciousCodes = indicators.filter((indicator) => indicator.severity !== 'INFO' && !nonAttributionIndicators.has(indicator.code)).map((indicator) => indicator.code);
  const analysis = persistAnalysisRecord(copied, {
    analysisId: randomUUID(), tenantId: input.tenantId, sourceSha256: copied.sha256, sourceBytes: copied.bytes,
    declaredExtension: extension, detectedMagic: magic, scanComplete: copied.scanComplete, disposition: 'QUARANTINED',
    indicatorCodes: indicators.map((indicator) => indicator.code), isolation, derivativeRef: null, derivativeSha256: null,
    analyzerVersion: ANALYZER_VERSION, analyzedAt: (input.now?.() ?? new Date()).toISOString(),
  }, input.receiptKeyId, key);
  return {
    status: 'QUARANTINED', tenantId: input.tenantId, originalFilename: safeOriginalName(input.originalFilename), quarantineRef: copied.ref,
    sourceSha256: copied.sha256, sourceBytes: copied.bytes, declaredExtension: extension, detectedMagic: magic, scanComplete: copied.scanComplete,
    indicators, isolation, derivativeRef: null, derivativeSha256: null, receipt: null, analysisRecordRef: analysis.ref, analysisRecord: analysis.record,
    defensiveSignal: suspiciousCodes.length ? { signalType: 'SUSPICIOUS_UPLOAD_QUARANTINED', tenantId: input.tenantId, sourceSha256: copied.sha256, indicators: suspiciousCodes, disposition: 'QUARANTINED', automaticBanRecommended: false, networkActionTaken: false, detail: 'Suspicious bytes remain isolated. Attribution and enforcement require separate corroborated governance.' } : null,
    sourceExecuted: false, externalNetworkAvailableToAnalyzer: false, truthContract: QUARANTINE_INGESTION_TRUTH_CONTRACT,
  };
}

export async function quarantineAndAnalyzeUpload(input: QuarantineIngestionInput): Promise<QuarantineIngestionResult> {
  const key = signingKey(input.receiptSigningKey);
  if (!input.receiptKeyId.trim()) throw new Error('QUARANTINE_RECEIPT_KEY_ID_REQUIRED');
  const copied = copySourceIntoQuarantine(input);
  const extension = extname(safeOriginalName(input.originalFilename)).toLowerCase();
  const magic = detectMagic(copied.scanBytes);
  const indicators = findIndicators(copied.scanBytes, extension, magic, copied.scanComplete);
  const noIsolation: IsolationEvidence = { adapter: 'UNAVAILABLE', kernelNetworkIsolationProven: false, filesystemBoundaryProven: false, environmentScrubbed: true, detail: 'No external parser was admitted.' };
  const plan = canonicalizationPlan(magic, extension);
  const sanitizableMedia = Boolean(plan && (plan.family === 'IMAGE' || plan.family === 'VIDEO' || plan.family === 'AUDIO'));
  // Media with embedded/trailing payload markers is not admitted raw, but it may
  // still be decoded and rebuilt inside the kernel sandbox. The rebuilt pixels /
  // frames / samples are scanned again; only that derivative can ever progress.
  if (indicators.some((indicator) => indicator.severity === 'BLOCKING') && !sanitizableMedia) return quarantinedResult(input, copied, magic, extension, indicators, noIsolation, key);

  if (!plan) {
    indicators.push({ code: 'NO_SAFE_DERIVATIVE_POLICY', severity: 'BLOCKING', detail: `No derivative policy exists for ${magic}.` });
    return quarantinedResult(input, copied, magic, extension, indicators, noIsolation, key);
  }
  const canonicalizer = resolveCanonicalizer(plan.tool);
  if (!canonicalizer) {
    indicators.push({ code: 'CANONICALIZER_UNAVAILABLE', severity: 'BLOCKING', detail: `${plan.tool.toLowerCase()} was not resolved from an allowlisted absolute path.` });
    return quarantinedResult(input, copied, magic, extension, indicators, noIsolation, key);
  }

  const tenantKey = safeTenantKey(input.tenantId);
  const stage = join(getDataRoot(), 'ingestion-quarantine', tenantKey, `derivative-${randomUUID()}`);
  mkdirSync(stage, { recursive: false, mode: 0o700 });
  let stagedOutput = join(stage, `output-0${plan.extension}`);
  const canonicalizerScript = plan.tool === 'PYTHON3' ? join(stage, 'passive-canonicalizer.py') : null;
  if (canonicalizerScript) {
    writeFileSync(canonicalizerScript, PASSIVE_CANONICALIZER_SCRIPT, { encoding: 'utf8', mode: 0o400, flag: 'wx' });
    chmodSync(canonicalizerScript, 0o400);
  }
  // sandbox-exec evaluates canonical paths. On macOS /var is a symlink to
  // /private/var, so lexical paths would not match literal allow rules.
  const isolatedSource = realpathSync(copied.absolutePath);
  const isolatedStage = realpathSync(stage);
  const isolation = await isolationFor(isolatedSource, isolatedStage, canonicalizer);
  if (!isolation.command || !isolation.evidence.kernelNetworkIsolationProven || !isolation.evidence.filesystemBoundaryProven) {
    rmSync(stage, { recursive: true, force: true });
    indicators.push({ code: 'KERNEL_ISOLATION_UNPROVEN', severity: 'BLOCKING', detail: isolation.evidence.detail });
    return quarantinedResult(input, copied, magic, extension, indicators, isolation.evidence, key);
  }

  // Both Linux kernel adapters (bubblewrap and the unshare + pivot_root sandbox)
  // expose the source and derivative staging under a fixed /work mount, so the
  // canonicalizer is invoked with the same in-sandbox paths for either adapter.
  const workMapped = isolation.evidence.adapter === 'LINUX_BWRAP' || isolation.evidence.adapter === 'LINUX_UNSHARE';
  const sandboxInput = workMapped ? '/work/source.blob' : isolatedSource;
  let sandboxOutput = workMapped ? `/work/output/output-0${plan.extension}` : stagedOutput;
  const sandboxScript = canonicalizerScript
    ? workMapped ? '/work/output/passive-canonicalizer.py' : join(isolatedStage, 'passive-canonicalizer.py')
    : null;
  let currentInput = sandboxInput;
  let defenseIterations = 0;
  let derivativeSafe = false;
  let executed = { code: 1, stderr: '' };
  for (let iteration = 0; iteration < 3; iteration += 1) {
    defenseIterations = iteration + 1;
    stagedOutput = join(stage, `output-${iteration}${plan.extension}`);
    sandboxOutput = workMapped ? `/work/output/output-${iteration}${plan.extension}` : stagedOutput;
    const toolArgs = [...isolation.argsPrefix, ...plan.toolArgs(currentInput, sandboxOutput, sandboxScript)];
    const timeoutMs = Math.max(1_000, Math.min(input.canonicalizerTimeoutMs ?? CANONICALIZER_TIMEOUT_MS, CANONICALIZER_TIMEOUT_MS));
    if (plan.tool === 'FFMPEG' && isolation.command) {
      const command = isolation.command;
      // The ffmpeg decode+re-encode is an ffmpeg-encode job in the shared 8GB budget, paced (a busy Mac slows
      // it, never refuses it). A refusal that remains (CONFIG_HOLD) reads as a failed canonicalization
      // (fail-closed: the derivative is never released unverified).
      const admitted = await runPacedHeavyJob(
        { kind: 'ffmpeg-encode', estimatedMb: HEAVY_JOB_RAM_ESTIMATES_MB.ffmpegEncode, owner: 'quarantine-ingestion:canonicalize' },
        () => run(command, toolArgs, { cwd: isolatedStage, timeoutMs }),
      );
      executed = admitted.ok ? admitted.value : { code: 1, stderr: describeHeavyRefusal(admitted.refusal).slice(0, 1000) };
    } else {
      executed = await run(isolation.command, toolArgs, { cwd: isolatedStage, timeoutMs });
    }
    if (executed.code !== 0 || !existsSync(stagedOutput)) break;
    const rebuilt = readFileSync(stagedOutput);
    const rebuiltMagic = detectMagic(rebuilt.subarray(0, MAX_STATIC_SCAN_BYTES));
    const rebuiltIndicators = findIndicators(rebuilt.subarray(0, MAX_STATIC_SCAN_BYTES), plan.extension, rebuiltMagic, rebuilt.length <= MAX_STATIC_SCAN_BYTES);
    if (!rebuiltIndicators.some((indicator) => indicator.severity === 'BLOCKING')) { derivativeSafe = true; break; }
    indicators.push(...rebuiltIndicators.map((indicator) => ({ ...indicator, code: `REPLAY_${iteration + 1}_${indicator.code}` })));
    currentInput = workMapped ? sandboxOutput : stagedOutput;
  }
  const canonicalizerFailed = executed.code !== 0 || !existsSync(stagedOutput);
  if (canonicalizerFailed || !derivativeSafe) {
    rmSync(stage, { recursive: true, force: true });
    indicators.push({ code: canonicalizerFailed ? 'CANONICALIZER_FAILED' : 'DEFENSE_REPLAY_EXHAUSTED', severity: 'BLOCKING', detail: canonicalizerFailed ? `Sandboxed ${plan.family.toLowerCase()} canonicalizer failed; no derivative was promoted.${executed.stderr ? ` Diagnostic: ${executed.stderr.replaceAll(copied.absolutePath, '[QUARANTINED_SOURCE]').slice(0, 240)}` : ''}` : 'Three sandboxed rebuild-and-rescan passes did not produce a safe derivative. The source remains quarantined until the user discards it or a stronger defense is available.' });
    return quarantinedResult(input, copied, magic, extension, indicators, isolation.evidence, key);
  }

  const derivative = sourceHash(stagedOutput);
  if (derivative.bytes <= 0) {
    rmSync(stage, { recursive: true, force: true });
    indicators.push({ code: 'CANONICALIZER_EMPTY_OUTPUT', severity: 'BLOCKING', detail: 'Sandboxed canonicalizer produced no bytes.' });
    return quarantinedResult(input, copied, magic, extension, indicators, isolation.evidence, key);
  }

  const promotedDirectory = join(getDataRoot(), 'ingestion-promoted', tenantKey);
  mkdirSync(promotedDirectory, { recursive: true, mode: 0o700 });
  chmodSync(promotedDirectory, 0o700);
  const promotedPath = join(promotedDirectory, `${randomUUID()}${plan.extension}`);
  renameSync(stagedOutput, promotedPath);
  chmodSync(promotedPath, 0o400);
  rmSync(stage, { recursive: true, force: true });
  const derivativeRef = artifactRef(promotedPath);
  const payload: PromotionReceiptPayload = {
    receiptId: randomUUID(), tenantId: input.tenantId, sourceSha256: copied.sha256, derivativeSha256: derivative.sha256,
    derivativeRef, analyzerVersion: ANALYZER_VERSION, isolation: isolation.evidence, transformations: [...plan.transformations, `DEFENSE_REPLAY_ITERATIONS_${defenseIterations}`],
    promotedAt: (input.now?.() ?? new Date()).toISOString(),
  };
  const receipt = signReceipt(payload, input.receiptKeyId, key);
  const receiptPath = `${promotedPath}.receipt.json`;
  try {
    writeFileSync(receiptPath, canonicalJson(receipt), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    chmodSync(receiptPath, 0o400);
  } catch (error) {
    rmSync(promotedPath, { force: true });
    rmSync(receiptPath, { force: true });
    throw new Error(`QUARANTINE_PROMOTION_RECEIPT_WRITE_FAILED:${(error as Error).message}`);
  }

  let analysis: { ref: string; record: SignedAnalysisRecord };
  try {
    analysis = persistAnalysisRecord(copied, {
      analysisId: randomUUID(), tenantId: input.tenantId, sourceSha256: copied.sha256, sourceBytes: copied.bytes,
      declaredExtension: extension, detectedMagic: magic, scanComplete: copied.scanComplete, disposition: 'PROMOTED_DERIVATIVE',
      indicatorCodes: indicators.map((indicator) => indicator.code), isolation: isolation.evidence, derivativeRef, derivativeSha256: derivative.sha256,
      analyzerVersion: ANALYZER_VERSION, analyzedAt: (input.now?.() ?? new Date()).toISOString(),
    }, input.receiptKeyId, key);
  } catch (error) {
    rmSync(promotedPath, { force: true });
    rmSync(receiptPath, { force: true });
    throw error;
  }

  return {
    status: 'PROMOTED_DERIVATIVE', tenantId: input.tenantId, originalFilename: safeOriginalName(input.originalFilename), quarantineRef: copied.ref,
    sourceSha256: copied.sha256, sourceBytes: copied.bytes, declaredExtension: extension, detectedMagic: magic, scanComplete: copied.scanComplete,
    indicators, isolation: isolation.evidence, derivativeRef, derivativeSha256: derivative.sha256, receipt, analysisRecordRef: analysis.ref, analysisRecord: analysis.record, defensiveSignal: null,
    sourceExecuted: false, externalNetworkAvailableToAnalyzer: false, truthContract: QUARANTINE_INGESTION_TRUTH_CONTRACT,
  };
}
