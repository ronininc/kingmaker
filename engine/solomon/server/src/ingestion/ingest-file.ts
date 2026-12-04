/**
 * Ingest File - orchestrates upload -> hash -> duplicate-check -> type-detect ->
 * extract -> catalog.
 *
 * Called immediately after the file lands on disk via multer.
 * The catalog entry is created first (PENDING), then updated after extraction.
 *
 * Status mapping:
 *   TEXT_EXTRACTABLE     + extracted=true  -> EXTRACTED
 *   TEXT_EXTRACTABLE     + partial=true    -> PARTIALLY_EXTRACTED
 *   TEXT_EXTRACTABLE     + neither         -> FAILED
 *   METADATA_EXTRACTABLE + hasUsefulMeta   -> PARTIALLY_EXTRACTED
 *   METADATA_EXTRACTABLE + no useful meta  -> CATALOGED_ONLY
 *   CATALOGED_ONLY capability              -> CATALOGED_ONLY
 *
 * Extraction failure sets status to FAILED but does NOT throw - the file
 * remains cataloged so subsequent queries can still reference its metadata.
 */
import { createHash } from 'crypto';
import { readFileSync, unlinkSync } from 'fs';
import { basename, extname } from 'path';
import { detectType } from './type-detector.js';
import { extractText } from './text-extractor.js';
import { extractBinaryMetadata } from './metadata-extractor.js';
import { extractMediaEvidence, type MediaEvidenceResult } from './media-evidence-extractor.js';
import {
  insertFileCatalog,
  updateFileCatalogStatus,
  findDuplicateByHash,
  type FileCatalogEntry,
} from '../storage/file-catalog.js';
import { recordKnowledgeFromFile } from '../runtime/knowledge-engine.js';
import { indexMemoryForSemanticRecall } from '../runtime/semantic-memory-recall.js';
import { recordGlobalLearningSignal, recordRuntimeMetric } from '../storage/global-learning.js';
import { logger } from '../utils/logging.js';
import { doclingLocalStatus, extractPromotedDocument } from '../runtime/docling-local-adapter.js';

let _counter = 0;
const CURRENT_PARSER_VERSION = 'v3-local-media-evidence-2026-07-21';

function catalogId(): string {
  const ts = Date.now().toString(36);
  const seq = (++_counter).toString(36).padStart(4, '0');
  return `fc_${ts}_${seq}`;
}

export interface IngestResult {
  entry: FileCatalogEntry;
  success: boolean;
  notes: string;
  isDuplicate: boolean;
}

function trackIngestionOutcome(input: {
  status: FileCatalogEntry['ingestionStatus'];
  capability: 'TEXT_EXTRACTABLE' | 'METADATA_EXTRACTABLE' | 'CATALOGED_ONLY';
  extension: string;
  mimeType: string;
  isDuplicate: boolean;
  parserVersion: string;
  metadataKeys: number;
  hadExtractedText: boolean;
}): void {
  recordRuntimeMetric({
    metricName: 'ingestion.outcome',
    metricScope: 'ingestion',
    metricValue: 1,
    classification: 'LOCAL_ONLY',
    dimensions: {
      status: input.status,
      capability: input.capability,
      extension: input.extension,
      mimeType: input.mimeType,
      isDuplicate: input.isDuplicate,
      parserVersion: input.parserVersion,
    },
  });

  recordGlobalLearningSignal({
    classification: 'NON_PROPRIETARY_GLOBAL',
    signalType: 'ingestion_outcome',
    sourceArea: 'ingestion',
    payload: {
      status: input.status,
      capability: input.capability,
      extension: input.extension,
      mimeType: input.mimeType,
      isDuplicate: input.isDuplicate,
      parserVersion: input.parserVersion,
      metadataKeys: input.metadataKeys,
      hadExtractedText: input.hadExtractedText,
    },
  });
}

function safelyDeleteDuplicateTempFile(path: string): void {
  try {
    unlinkSync(path);
  } catch (err) {
    logger.warn('ingest', 'Could not delete duplicate temp file', {
      path,
      error: (err as Error).message,
    });
  }
}

export async function ingestFile(params: {
  filePath: string;
  filename: string;
  sizeBytes: number;
  tenantId: string;
  userId: string;
  preserveDuplicateSource?: boolean;
  promotionReceiptId?: string;
}): Promise<IngestResult> {
  const { filePath, filename, sizeBytes, tenantId, userId, preserveDuplicateSource = false, promotionReceiptId } = params;
  const id = catalogId();
  const uploadedAt = new Date().toISOString();
  const safe = basename(filename);
  const extension = extname(safe).toLowerCase();

  let buffer: Buffer;
  try {
    buffer = readFileSync(filePath);
  } catch (err) {
    throw new Error(`FAIL_CLOSED: Could not read uploaded file: ${(err as Error).message}`);
  }

  const sha256 = createHash('sha256').update(buffer).digest('hex');
  const existing = findDuplicateByHash(tenantId, sha256);
  const isDuplicate = existing != null;

  const detection = detectType(safe);
  const targetId = existing?.id ?? id;
  const targetPath = existing?.storedPath ?? filePath;
  const targetUploadedAt = existing?.uploadedAt ?? uploadedAt;

  const pending: FileCatalogEntry = {
    id: targetId,
    tenantId,
    userId,
    filename: safe,
    storedPath: targetPath,
    extension,
    mimeType: detection.mimeType,
    sizeBytes,
    sha256,
    uploadedAt: targetUploadedAt,
    updatedAt: uploadedAt,
    ingestionStatus: 'PENDING',
    extractedText: null,
    extractedSummary: null,
    parseNotes: detection.note,
    parserVersion: CURRENT_PARSER_VERSION,
    structuredMetadata: null,
    tags: [],
  };

  if (!existing) {
    insertFileCatalog(pending);
  } else {
    logger.info('ingest', 'Duplicate file detected - refreshing existing catalog entry with current parser', {
      id: existing.id,
      filename: safe,
      tenantId,
      previousStatus: existing.ingestionStatus,
      previousParserVersion: existing.parserVersion,
    });
  }

  let finalStatus: FileCatalogEntry['ingestionStatus'] = 'CATALOGED_ONLY';
  let notes = detection.note;
  let metadata: Record<string, unknown> | null = null;
  let extractedText: string | null = null;
  let extractedSummary: string | null = null;
  let parserVersion = CURRENT_PARSER_VERSION;

  if (detection.capability === 'TEXT_EXTRACTABLE') {
    try {
      const result = await extractText(buffer, detection.mimeType, safe);
      metadata = result.structuredMetadata ?? null;
      extractedText = result.text;
      extractedSummary = result.summary;

      if (result.extracted) {
        finalStatus = 'EXTRACTED';
        notes = result.parseNotes;
        updateFileCatalogStatus(
          tenantId,
          targetId,
          'EXTRACTED',
          result.text,
          result.summary,
          result.parseNotes,
          CURRENT_PARSER_VERSION,
          metadata,
        );
        logger.info('ingest', 'File fully extracted', { id: targetId, filename: safe, tenantId, parseNotes: result.parseNotes });
      } else if (result.partial) {
        finalStatus = 'PARTIALLY_EXTRACTED';
        notes = result.parseNotes;
        updateFileCatalogStatus(
          tenantId,
          targetId,
          'PARTIALLY_EXTRACTED',
          result.text,
          result.summary,
          result.parseNotes,
          CURRENT_PARSER_VERSION,
          metadata,
        );
        logger.info('ingest', 'File partially extracted', { id: targetId, filename: safe, tenantId, parseNotes: result.parseNotes });
      } else {
        finalStatus = 'FAILED';
        notes = result.parseNotes;
        extractedText = null;
        extractedSummary = null;
        updateFileCatalogStatus(
          tenantId,
          targetId,
          'FAILED',
          null,
          null,
          result.parseNotes,
          CURRENT_PARSER_VERSION,
          null,
        );
        logger.warn('ingest', 'Extraction failed', { id: targetId, filename: safe, notes: result.parseNotes });
      }
    } catch (err) {
      finalStatus = 'FAILED';
      notes = `Extraction threw: ${(err as Error).message}`;
      extractedText = null;
      extractedSummary = null;
      metadata = null;
      updateFileCatalogStatus(
        tenantId,
        targetId,
        'FAILED',
        null,
        null,
        notes,
        CURRENT_PARSER_VERSION,
        null,
      );
      logger.warn('ingest', 'Extraction threw', { id: targetId, filename: safe, error: notes });
    }
  } else if (detection.capability === 'METADATA_EXTRACTABLE') {
    try {
      const isMedia = detection.mimeType.startsWith('video/') || detection.mimeType.startsWith('audio/');
      const result = isMedia
        ? await extractMediaEvidence({
          filePath: targetPath,
          filename: safe,
          mimeType: detection.mimeType,
          sizeBytes,
          tenantId,
          fileId: targetId,
        })
        : extractBinaryMetadata(buffer, safe, detection.mimeType, sizeBytes);
      metadata = result.metadata;
      extractedSummary = result.summary;
      extractedText = isMedia ? (result as MediaEvidenceResult).extractedText : null;

      if (result.hasUsefulMetadata) {
        finalStatus = 'PARTIALLY_EXTRACTED';
        notes = result.parseNotes ?? result.summary;
        updateFileCatalogStatus(
          tenantId,
          targetId,
          'PARTIALLY_EXTRACTED',
          extractedText,
          result.summary,
          notes,
          CURRENT_PARSER_VERSION,
          metadata,
        );
        logger.info('ingest', 'Binary metadata extracted', { id: targetId, filename: safe, tenantId, summary: result.summary });
      } else {
        finalStatus = 'CATALOGED_ONLY';
        notes = detection.note;
        extractedSummary = null;
        metadata = null;
        updateFileCatalogStatus(
          tenantId,
          targetId,
          'CATALOGED_ONLY',
          null,
          null,
          notes,
          CURRENT_PARSER_VERSION,
          null,
        );
        logger.info('ingest', 'File cataloged (binary, no useful metadata)', { id: targetId, filename: safe, tenantId });
      }
    } catch (err) {
      finalStatus = 'CATALOGED_ONLY';
      notes = `Metadata extraction threw: ${(err as Error).message}`;
      extractedSummary = null;
      metadata = null;
      updateFileCatalogStatus(
        tenantId,
        targetId,
        'CATALOGED_ONLY',
        null,
        null,
        notes,
        CURRENT_PARSER_VERSION,
        null,
      );
      logger.warn('ingest', 'Binary metadata extraction threw', { id: targetId, filename: safe, error: notes });
    }
  } else {
    finalStatus = 'CATALOGED_ONLY';
    updateFileCatalogStatus(
      tenantId,
      targetId,
      'CATALOGED_ONLY',
      null,
      null,
      detection.note,
      CURRENT_PARSER_VERSION,
      null,
    );
    logger.info('ingest', 'File cataloged (no extraction path)', { id: targetId, filename: safe, tenantId });
  }

  // The built-in extractor remains the fast path. Docling is a local,
  // network-denied structural fallback for a signed clean derivative; it does
  // not touch raw quarantine bytes or delay already-successful extraction.
  if (detection.capability === 'TEXT_EXTRACTABLE' && finalStatus !== 'EXTRACTED' && promotionReceiptId && doclingLocalStatus().installed) {
    try {
      const receipt=await extractPromotedDocument({sourcePath:targetPath,promotionReceiptId});
      const doclingText=readFileSync(receipt.outputPath,'utf8').trim().slice(0,2_000_000);
      if(doclingText){
        finalStatus='EXTRACTED'; extractedText=doclingText; extractedSummary=doclingText.replace(/\s+/g,' ').slice(0,500);
        notes=`Docling local structured extraction; receipt ${receipt.receiptId}`; metadata={...(metadata??{}),doclingReceipt:{receiptId:receipt.receiptId,sourceSha256:receipt.sourceSha256,outputSha256:receipt.outputSha256,keyId:receipt.keyId,signature:receipt.signature,networkDenied:receipt.networkDenied}};
        parserVersion='v4-docling-local';
        updateFileCatalogStatus(tenantId,targetId,'EXTRACTED',extractedText,extractedSummary,notes,parserVersion,metadata);
      }
    } catch(error) {
      logger.warn('ingest','Docling local fallback unavailable; retaining truthful primary extraction state',{id:targetId,filename:safe,error:(error as Error).message});
    }
  }

  if (existing && !preserveDuplicateSource) {
    safelyDeleteDuplicateTempFile(filePath);
  }

  trackIngestionOutcome({
    status: finalStatus,
    capability: detection.capability,
    extension,
    mimeType: detection.mimeType,
    isDuplicate,
    parserVersion,
    metadataKeys: metadata ? Object.keys(metadata).length : 0,
    hadExtractedText: Boolean(extractedText),
  });

  const entry: FileCatalogEntry = {
    ...pending,
    ingestionStatus: finalStatus,
    updatedAt: new Date().toISOString(),
    extractedText,
    extractedSummary,
    parseNotes: notes,
    parserVersion,
    structuredMetadata: metadata,
  };

  const success =
    finalStatus === 'EXTRACTED' ||
    finalStatus === 'PARTIALLY_EXTRACTED' ||
    finalStatus === 'CATALOGED_ONLY';

  if (success && !isDuplicate) {
    let normalizedMemory: ReturnType<typeof recordKnowledgeFromFile> = null;
    try {
      normalizedMemory = recordKnowledgeFromFile(entry);
      if (normalizedMemory) {
        logger.audit('ingest', 'File normalized into governed knowledge memory', {
          fileId: entry.id,
          memoryId: normalizedMemory.memoryId,
          auditEventId: normalizedMemory.auditEventId,
          tenantId,
        });
      }
    } catch (err) {
      logger.failClosed('ingest', 'Knowledge normalization failed after file catalog write', err);
      throw new Error(`FAIL_CLOSED: Knowledge normalization failed: ${(err as Error).message}`);
    }

    // Wires the uploaded-file recall path into the existing local vector engine.
    // Best-effort: the file catalog entry and its normalized memory are already
    // durably persisted above, so an embedding hiccup here must not fail the
    // upload — recall degrades to the existing lexical fallback.
    if (normalizedMemory) {
      await indexMemoryForSemanticRecall(normalizedMemory, entry.userId);
    }
  }

  return {
    entry,
    success,
    notes,
    isDuplicate,
  };
}
