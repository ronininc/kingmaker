/**
 * Shared Context — builds an injected context block from uploaded files.
 *
 * Queries the file catalog for a tenant's recently processed files and
 * produces a compact context string for injection into provider calls.
 *
 * Contribution model by status:
 *   EXTRACTED            — full extracted text injected
 *   PARTIALLY_EXTRACTED  — summary + structured metadata notes injected
 *   CATALOGED_ONLY       — appears in manifest only, no injected content
 *   FAILED / REJECTED    — excluded from context entirely
 *
 * HONESTY CLAUSE:
 *   Nothing is fabricated. Only signals found in uploaded text are surfaced.
 *   Local (Solomon Core) provider reads annotation signals only;
 *   external providers (Anthropic, OpenAI) receive the full text block.
 *   This distinction is labeled in the returned ContextBlock.
 */
import { getFilesForContext } from '../storage/file-catalog.js';
import type { FileCatalogEntry } from '../storage/file-catalog.js';

export interface ContextFile {
  id:       string;
  filename: string;
  summary:  string;
  status:   'EXTRACTED' | 'PARTIALLY_EXTRACTED' | 'CATALOGED_ONLY';
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
  extractionStatus: string;
}

export interface SharedContextBlock {
  /** True if at least one file has injected text content. */
  hasContent:      boolean;
  /** Manifest of all referenced files (EXTRACTED + PARTIALLY_EXTRACTED + CATALOGED_ONLY). */
  files:           ContextFile[];
  /** Full text block for external providers. Empty string if no content. */
  contextText:     string;
  /** True if any partially-extracted file has fabrication-relevant geometry data. */
  hasFabricationContext: boolean;
  /** Human-readable note about local-mode limitations. */
  localModeCaveat: string;
}

const MAX_CONTEXT_PER_FILE = 2_000;
const MAX_TOTAL_CONTEXT    = 10_000;

/** Build a human-readable summary line for a partially-extracted (metadata-only) file. */
function partialSummaryLine(f: FileCatalogEntry): string {
  const meta = f.structuredMetadata;
  if (!meta) return f.extractedSummary ?? `${f.filename} (partial)`;

  const parts: string[] = [];

  // Image dimensions
  if (typeof meta.width === 'number' && typeof meta.height === 'number') {
    parts.push(`${meta.width}×${meta.height}px`);
  }
  // Color space
  if (typeof meta.colorSpace === 'string') parts.push(meta.colorSpace);
  if (typeof meta.variant === 'string')    parts.push(meta.variant);

  // Fabrication geometry
  if (typeof meta.triangleCount === 'number') parts.push(`${meta.triangleCount.toLocaleString()} triangles`);
  if (typeof meta.vertexCount   === 'number') parts.push(`${meta.vertexCount.toLocaleString()} vertices`);
  if (typeof meta.faceCount     === 'number') parts.push(`${meta.faceCount.toLocaleString()} faces`);
  if (typeof meta.entityCount   === 'number') parts.push(`${meta.entityCount.toLocaleString()} DXF entities`);

  // PDF
  if (typeof meta.pageCount === 'number') parts.push(`${meta.pageCount} pages`);

  // ZIP
  if (typeof meta.fileCount === 'number') parts.push(`${meta.fileCount} files in archive`);

  // Video/audio
  if (typeof meta.format === 'string') parts.push(meta.format);

  const label = f.extractedSummary ?? f.filename;
  return parts.length > 0 ? `${label}: ${parts.join(', ')}` : label;
}

export function buildSharedContext(tenantId: string): SharedContextBlock {
  const files = getFilesForContext(tenantId, 10);

  if (files.length === 0) {
    return {
      hasContent:           false,
      files:                [],
      contextText:          '',
      hasFabricationContext: false,
      localModeCaveat:      'No uploaded files in context.',
    };
  }

  const contextParts: string[] = [];
  const manifest: ContextFile[] = [];
  let totalChars = 0;
  let hasFabricationContext = false;

  for (const f of files) {
    const statusKey = f.ingestionStatus as ContextFile['status'];

    // EXTRACTED: inject full text
    if (f.ingestionStatus === 'EXTRACTED' && f.extractedText) {
      manifest.push({
        id:       f.id,
        filename: f.filename,
        summary:  f.extractedSummary ?? f.filename,
        status:   'EXTRACTED',
        mimeType: f.mimeType,
        sizeBytes: f.sizeBytes,
        uploadedAt: f.uploadedAt,
        extractionStatus: f.ingestionStatus,
      });
      const chunk     = f.extractedText.slice(0, MAX_CONTEXT_PER_FILE);
      const remaining = MAX_TOTAL_CONTEXT - totalChars;
      if (remaining > 100) {
        const safe = chunk.slice(0, remaining);
        contextParts.push(`=== File: ${f.filename} ===\n${safe}\n`);
        totalChars += safe.length;
      }

    // PARTIALLY_EXTRACTED: inject metadata summary
    } else if (f.ingestionStatus === 'PARTIALLY_EXTRACTED') {
      const summary = partialSummaryLine(f);
      manifest.push({
        id:       f.id,
        filename: f.filename,
        summary,
        status:   'PARTIALLY_EXTRACTED',
        mimeType: f.mimeType,
        sizeBytes: f.sizeBytes,
        uploadedAt: f.uploadedAt,
        extractionStatus: f.ingestionStatus,
      });

      // If there's partial text (e.g. scanned PDF first page), inject it
      if (f.extractedText) {
        const remaining = MAX_TOTAL_CONTEXT - totalChars;
        if (remaining > 100) {
          const safe = f.extractedText.slice(0, Math.min(MAX_CONTEXT_PER_FILE, remaining));
          contextParts.push(`=== File: ${f.filename} (partial) ===\n${safe}\n`);
          totalChars += safe.length;
        }
      } else {
        // Inject metadata summary as a note
        const remaining = MAX_TOTAL_CONTEXT - totalChars;
        if (remaining > 100) {
          contextParts.push(`=== File: ${f.filename} (metadata only) ===\n${summary}\n`);
          totalChars += summary.length;
        }
      }

      // Check for fabrication relevance
      if (f.structuredMetadata?.fabricationRelevant === true) {
        hasFabricationContext = true;
      }

    // CATALOGED_ONLY: manifest entry only, no injected text
    } else if (f.ingestionStatus === 'CATALOGED_ONLY') {
      manifest.push({
        id:       f.id,
        filename: f.filename,
        summary:  f.extractedSummary ?? `${f.filename} (cataloged)`,
        status:   'CATALOGED_ONLY',
        mimeType: f.mimeType,
        sizeBytes: f.sizeBytes,
        uploadedAt: f.uploadedAt,
        extractionStatus: f.ingestionStatus,
      });
    }
  }

  const hasContent = contextParts.length > 0;

  let contextText = '';
  if (hasContent) {
    contextText = `--- UPLOADED BUSINESS CONTEXT (${contextParts.length} file(s)) ---\n\n${contextParts.join('\n')}\n--- END UPLOADED CONTEXT ---`;

    // Append fabrication note if any geometry files present
    if (hasFabricationContext) {
      const fabricationFiles = files.filter(f =>
        f.structuredMetadata?.fabricationRelevant === true,
      );
      const geomLines = fabricationFiles.map(f => {
        const meta = f.structuredMetadata ?? {};
        const dims: string[] = [];
        if (typeof meta.triangleCount === 'number') dims.push(`${meta.triangleCount.toLocaleString()} triangles`);
        if (typeof meta.vertexCount   === 'number') dims.push(`${meta.vertexCount.toLocaleString()} vertices`);
        if (typeof meta.faceCount     === 'number') dims.push(`${meta.faceCount.toLocaleString()} faces`);
        if (typeof meta.entityCount   === 'number') dims.push(`${meta.entityCount.toLocaleString()} DXF entities`);
        if (typeof meta.schema        === 'string') dims.push(`schema: ${meta.schema}`);
        return `  ${f.filename}: ${dims.join(', ') || 'fabrication geometry file'}`;
      });
      contextText += `\n\n--- FABRICATION GEOMETRY FILES ---\n${geomLines.join('\n')}\n--- END FABRICATION CONTEXT ---`;
    }
  }

  return {
    hasContent,
    files:    manifest,
    contextText,
    hasFabricationContext,
    localModeCaveat: hasContent
      ? 'Uploaded context available. External AI providers (Anthropic, OpenAI) will use this data in reasoning. ' +
        'Local (Solomon Core) mode acknowledges this context exists but its deterministic rule engine does not perform free-form reasoning over it.'
      : 'Uploaded files present but none have extractable content. Context not injected.',
  };
}

