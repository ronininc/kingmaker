/**
 * Type Detector — determines MIME type and parser capability from filename.
 *
 * Honest about what can actually be extracted vs cataloged-only.
 * Extension-based routing; no magic-bytes sniffing.
 *
 * Capability values:
 *   TEXT_EXTRACTABLE     — a parse library can produce readable text
 *   METADATA_EXTRACTABLE — binary format: dimensions/counts extractable, no text
 *   CATALOGED_ONLY       — stored and referenced; no extraction path available
 */

export type ParseCapability =
  | 'TEXT_EXTRACTABLE'
  | 'METADATA_EXTRACTABLE'
  | 'CATALOGED_ONLY';

export interface TypeDetection {
  mimeType:   string;
  capability: ParseCapability;
  /** Human-readable note about what will happen to this file. */
  note: string;
}

const EXT_MAP: Record<string, { mime: string; capability: ParseCapability; note: string }> = {

  // ── TEXT_EXTRACTABLE ─────────────────────────────────────────────────────
  // Full text content can be read and injected into reasoning

  '.csv':  { mime: 'text/csv',
             capability: 'TEXT_EXTRACTABLE',
             note: 'CSV: headers + all rows extracted and summarized' },
  '.tsv':  { mime: 'text/tab-separated-values',
             capability: 'TEXT_EXTRACTABLE',
             note: 'TSV: headers + all rows extracted and summarized' },
  '.xlsx': { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
             capability: 'CATALOGED_ONLY',
             note: 'XLSX: cataloged only until the spreadsheet parser security risk is resolved' },
  '.xls':  { mime: 'application/vnd.ms-excel',
             capability: 'CATALOGED_ONLY',
             note: 'XLS: cataloged only until the spreadsheet parser security risk is resolved' },
  '.json': { mime: 'application/json',
             capability: 'TEXT_EXTRACTABLE',
             note: 'JSON: structure extracted and summarized' },
  '.txt':  { mime: 'text/plain',
             capability: 'TEXT_EXTRACTABLE',
             note: 'Plain text: read as-is (first 8 000 chars)' },
  '.md':   { mime: 'text/markdown',
             capability: 'TEXT_EXTRACTABLE',
             note: 'Markdown: read as-is (first 8 000 chars)' },
  '.yaml': { mime: 'text/yaml',
             capability: 'TEXT_EXTRACTABLE',
             note: 'YAML: read as-is (first 8 000 chars)' },
  '.yml':  { mime: 'text/yaml',
             capability: 'TEXT_EXTRACTABLE',
             note: 'YAML: read as-is (first 8 000 chars)' },
  '.xml':  { mime: 'application/xml',
             capability: 'TEXT_EXTRACTABLE',
             note: 'XML: tags stripped, text content extracted' },
  '.html': { mime: 'text/html',
             capability: 'TEXT_EXTRACTABLE',
             note: 'HTML: tags stripped, visible text extracted' },
  '.htm':  { mime: 'text/html',
             capability: 'TEXT_EXTRACTABLE',
             note: 'HTML: tags stripped, visible text extracted' },
  '.rtf':  { mime: 'application/rtf',
             capability: 'TEXT_EXTRACTABLE',
             note: 'RTF: control codes stripped, plain text extracted' },
  '.pdf':  { mime: 'application/pdf',
             capability: 'TEXT_EXTRACTABLE',
             note: 'PDF: text layer extracted via pdf-parse; scanned PDFs yield metadata only' },
  '.docx': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
             capability: 'TEXT_EXTRACTABLE',
             note: 'DOCX: full paragraph text extracted via mammoth' },

  // ── METADATA_EXTRACTABLE ─────────────────────────────────────────────────
  // Binary format — no readable text, but dimensions/counts can be read
  // from the file header without external libraries

  '.png':  { mime: 'image/png',
             capability: 'METADATA_EXTRACTABLE',
             note: 'PNG: dimensions extracted from IHDR chunk' },
  '.jpg':  { mime: 'image/jpeg',
             capability: 'METADATA_EXTRACTABLE',
             note: 'JPEG: dimensions extracted from SOF marker' },
  '.jpeg': { mime: 'image/jpeg',
             capability: 'METADATA_EXTRACTABLE',
             note: 'JPEG: dimensions extracted from SOF marker' },
  '.gif':  { mime: 'image/gif',
             capability: 'METADATA_EXTRACTABLE',
             note: 'GIF: version, dimensions extracted from header' },
  '.webp': { mime: 'image/webp',
             capability: 'METADATA_EXTRACTABLE',
             note: 'WebP: variant and dimensions extracted from VP8 header' },
  '.bmp':  { mime: 'image/bmp',
             capability: 'METADATA_EXTRACTABLE',
             note: 'BMP: dimensions extracted from file header' },
  '.svg':  { mime: 'image/svg+xml',
             capability: 'TEXT_EXTRACTABLE',
             note: 'SVG: XML text extracted (viewBox and title preserved)' },
  '.mp4':  { mime: 'video/mp4',
             capability: 'METADATA_EXTRACTABLE',
             note: 'Video: local stream metadata and bounded frame evidence extracted when ffmpeg is installed' },
  '.mov':  { mime: 'video/quicktime',
             capability: 'METADATA_EXTRACTABLE',
             note: 'Video: local stream metadata and bounded frame evidence extracted when ffmpeg is installed' },
  '.avi':  { mime: 'video/x-msvideo',
             capability: 'METADATA_EXTRACTABLE',
             note: 'Video: local stream metadata and bounded frame evidence extracted when ffmpeg is installed' },
  '.webm': { mime: 'video/webm',
             capability: 'METADATA_EXTRACTABLE',
             note: 'Video: local stream metadata and bounded frame evidence extracted when ffmpeg is installed' },
  '.mp3':  { mime: 'audio/mpeg',
             capability: 'METADATA_EXTRACTABLE',
             note: 'Audio: local stream metadata extracted and locally transcribed when an STT lane is installed' },
  '.wav':  { mime: 'audio/wav',
             capability: 'METADATA_EXTRACTABLE',
             note: 'Audio: local stream metadata extracted and locally transcribed when an STT lane is installed' },
  '.stl':  { mime: 'model/stl',
             capability: 'METADATA_EXTRACTABLE',
             note: 'STL: triangle count extracted (fabrication-relevant geometry)' },
  '.obj':  { mime: 'model/obj',
             capability: 'METADATA_EXTRACTABLE',
             note: 'OBJ: vertex and face counts extracted (fabrication-relevant geometry)' },
  '.dxf':  { mime: 'image/vnd.dxf',
             capability: 'METADATA_EXTRACTABLE',
             note: 'DXF: header version and entity count extracted (CAD/fabrication)' },
  '.step': { mime: 'model/step',
             capability: 'METADATA_EXTRACTABLE',
             note: 'STEP: schema and product data extracted (fabrication-relevant)' },
  '.stp':  { mime: 'model/step',
             capability: 'METADATA_EXTRACTABLE',
             note: 'STEP: schema and product data extracted (fabrication-relevant)' },
  '.zip':  { mime: 'application/zip',
             capability: 'METADATA_EXTRACTABLE',
             note: 'ZIP: file count extracted from central directory' },
  '.gz':   { mime: 'application/gzip',
             capability: 'METADATA_EXTRACTABLE',
             note: 'Archive: format and size recorded' },

  // ── CATALOGED_ONLY ───────────────────────────────────────────────────────
  // Stored and referenced but no extraction path currently available

  '.doc':  { mime: 'application/msword',
             capability: 'CATALOGED_ONLY',
             note: 'Legacy DOC (binary Word 97-2003): no extraction path — upgrade to DOCX for text extraction' },
  '.ppt':  { mime: 'application/vnd.ms-powerpoint',
             capability: 'CATALOGED_ONLY',
             note: 'Legacy PPT: no extraction path — cataloged only' },
  '.pptx': { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
             capability: 'CATALOGED_ONLY',
             note: 'PowerPoint: no extraction path — cataloged only' },
  '.xps':  { mime: 'application/oxps',
             capability: 'CATALOGED_ONLY',
             note: 'XPS: no extraction path — cataloged only' },
  '.exe':  { mime: 'application/octet-stream',
             capability: 'CATALOGED_ONLY',
             note: 'Executable: not accepted — cataloged only' },
  '.dll':  { mime: 'application/octet-stream',
             capability: 'CATALOGED_ONLY',
             note: 'Binary library: not accepted — cataloged only' },
};

export function detectType(filename: string): TypeDetection {
  const lower = filename.toLowerCase();
  const dot   = lower.lastIndexOf('.');
  const ext   = dot >= 0 ? lower.slice(dot) : '';

  const entry = EXT_MAP[ext];
  if (entry) {
    return { mimeType: entry.mime, capability: entry.capability, note: entry.note };
  }

  return {
    mimeType:   'application/octet-stream',
    capability: 'CATALOGED_ONLY',
    note:       `Unknown extension "${ext}" — cataloged without extraction`,
  };
}
