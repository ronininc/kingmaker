/**
 * Text Extractor — pulls structured text from supported document and data formats.
 *
 * HONEST SCOPE:
 *   CSV/TSV        — headers + up to 50 rows, column/row summary
 *   XLSX/XLS       — cataloged only until a safer spreadsheet parser is approved
 *   JSON           — structure + key paths
 *   XML            — tag-stripped text content
 *   TXT/MD/YAML    — raw text, first 8 000 chars
 *   PDF            — text layer via PDFParse (v2 class API); text-layer PDFs only
 *   DOCX           — raw text via mammoth; OOXML (.docx) only
 *
 * Returns a Promise<ExtractionResult> with:
 *   extracted  = true  → full content extracted  (→ EXTRACTED)
 *   partial    = true  → partial content / metadata only (→ PARTIALLY_EXTRACTED)
 *   both false         → extraction failed / unavailable  (→ FAILED or CATALOGED_ONLY)
 */

export interface ExtractionResult {
  extracted:         boolean;
  partial:           boolean;
  text:              string | null;
  summary:           string | null;
  parseNotes:        string;
  structuredMetadata?: Record<string, unknown>;
}

const MAX_TEXT = 8_000;
const MAX_ROWS = 50;

// ── Helpers ──────────────────────────────────────────────────────────────────

function ok(text: string, summary: string, parseNotes: string, meta?: Record<string, unknown>): ExtractionResult {
  return { extracted: true, partial: false, text, summary, parseNotes, structuredMetadata: meta };
}

function partial(text: string | null, summary: string, parseNotes: string, meta?: Record<string, unknown>): ExtractionResult {
  return { extracted: false, partial: true, text, summary, parseNotes, structuredMetadata: meta };
}

function fail(parseNotes: string): ExtractionResult {
  return { extracted: false, partial: false, text: null, summary: null, parseNotes };
}

// ── CSV / TSV ─────────────────────────────────────────────────────────────────

function parseCsvLine(line: string, sep: string): string[] {
  const cols: string[] = [];
  let cur = ''; let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuote && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuote = !inQuote;
    } else if (ch === sep && !inQuote) {
      cols.push(cur.trim()); cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

function extractCsv(content: string, sep: string): ExtractionResult {
  const lines = content.split(/\r?\n/).filter(l => l.trim().length > 0);
  if (lines.length === 0) return fail('Empty CSV file');
  const headers = parseCsvLine(lines[0], sep);
  const sampleRows = lines.slice(1, MAX_ROWS + 1).map(l => parseCsvLine(l, sep));
  const rowCount = lines.length - 1;
  const rowLines = sampleRows.map((row, rowIndex) => {
    const fields = headers.map((header, colIndex) => {
      const label = header?.trim() || `column_${colIndex + 1}`;
      return `${label}: ${row[colIndex] ?? ''}`;
    });
    return `Row ${rowIndex + 1}: ${fields.join(' | ')}`;
  });
  const textLines = [`Columns (${headers.length}): ${headers.join(', ')}`, `Rows: ${rowCount} total (showing first ${Math.min(rowCount, MAX_ROWS)})`, '', ...rowLines];
  const text = textLines.join('\n').slice(0, MAX_TEXT);
  const numericCols = headers.filter((_, ci) => { const vals = sampleRows.map(r => r[ci]).filter(Boolean); return vals.length > 0 && vals.every(v => !isNaN(parseFloat(v))); });
  const summary = `File has ${headers.length} columns and ${rowCount} rows. Columns: ${headers.slice(0, 8).join(', ')}${headers.length > 8 ? '…' : ''}. ${numericCols.length > 0 ? `Numeric columns: ${numericCols.slice(0, 4).join(', ')}.` : ''}`;
  return ok(text, summary, `Parsed ${rowCount} rows, ${headers.length} columns`, { rowCount, colCount: headers.length });
}

// ── JSON ──────────────────────────────────────────────────────────────────────

function summarizeJson(val: unknown, depth = 0): string {
  if (depth > 2) return typeof val === 'object' ? '{…}' : String(val);
  if (Array.isArray(val)) return `[${val.length} items${val.length > 0 ? ': ' + summarizeJson(val[0], depth + 1) : ''}]`;
  if (typeof val === 'object' && val !== null) {
    const keys = Object.keys(val as object);
    const preview = keys.slice(0, 6).map(k => `${k}: ${summarizeJson((val as Record<string, unknown>)[k], depth + 1)}`);
    return `{${preview.join(', ')}${keys.length > 6 ? ', …' : ''}}`;
  }
  return String(val);
}

function extractJson(content: string): ExtractionResult {
  let parsed: unknown;
  try { parsed = JSON.parse(content); } catch (e) { return fail(`JSON parse error: ${(e as Error).message}`); }
  const text = JSON.stringify(parsed, null, 2).slice(0, MAX_TEXT);
  const topKeys = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? Object.keys(parsed as object) : [];
  const summary = Array.isArray(parsed)
    ? `JSON array with ${(parsed as unknown[]).length} items. First item shape: ${summarizeJson((parsed as unknown[])[0])}`
    : `JSON object with ${topKeys.length} top-level keys: ${topKeys.slice(0, 8).join(', ')}${topKeys.length > 8 ? '…' : ''}`;
  return ok(text, summary, `JSON parsed: ${Array.isArray(parsed) ? 'array' : typeof parsed}`);
}

// ── XML ───────────────────────────────────────────────────────────────────────

function extractXml(content: string): ExtractionResult {
  // Strip XML/HTML tags to get text content; normalize whitespace
  const stripped = content.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#?\w+;/g, ' ').replace(/\s+/g, ' ').trim();
  if (stripped.length < 10) return fail('XML file contained no readable text content');
  const text = stripped.slice(0, MAX_TEXT);
  const rootMatch = content.match(/<([a-zA-Z][a-zA-Z0-9:_-]*)/);
  const rootTag = rootMatch?.[1] ?? 'unknown';
  const tagCount = (content.match(/<[a-zA-Z]/g) ?? []).length;
  const summary = `XML document, root element <${rootTag}>, ~${tagCount} tags. Content preview: ${text.slice(0, 200)}`;
  return ok(text, summary.slice(0, 500), `XML text-stripped: ${tagCount} tags, ${text.length} chars`);
}

// ── Plain Text / Markdown / YAML ──────────────────────────────────────────────

function extractPlainText(content: string, label: string): ExtractionResult {
  const text = content.slice(0, MAX_TEXT);
  const words = text.split(/\s+/).length;
  const lines = text.split('\n').length;
  const summary = `${label}: ${lines} lines, ~${words} words. Preview: ${text.slice(0, 200).replace(/\n/g, ' ')}…`;
  return ok(text, summary, `Read ${text.length} chars (limit ${MAX_TEXT})`);
}

// ── RTF ───────────────────────────────────────────────────────────────────────
// Strip RTF control words to recover plain text

function extractRtf(content: string): ExtractionResult {
  // Remove RTF control words (\word or \word123), groups {}, and non-printable chars
  let text = content
    .replace(/\\[a-z]+[-]?\d*\s?/gi, ' ')   // control words
    .replace(/\\\*\\[a-z]+/gi, '')           // extended control words
    .replace(/[{}\\]/g, ' ')                 // braces and backslashes
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TEXT);

  if (text.length < 20) return fail('RTF file: could not recover readable text after stripping control words');
  const words = text.split(/\s+/).length;
  return ok(text, `RTF document: ~${words} words. Preview: ${text.slice(0, 200)}…`, `RTF control-word stripped: ${text.length} chars`);
}

// ── PDF ───────────────────────────────────────────────────────────────────────

async function extractPdf(buffer: Buffer): Promise<ExtractionResult> {
  // Dynamically import pdf-parse (class-based API v2)
  let PDFParse: { new(opts: { data: Buffer }): { getText(): Promise<{ text: string; total: number }>; getInfo(): Promise<{ total: number; info?: Record<string, unknown> }> } };
  try {
    const mod = await import('pdf-parse');
    // @ts-expect-error — pdf-parse v2 exports PDFParse class
    PDFParse = mod.PDFParse ?? mod.default?.PDFParse;
    if (!PDFParse) throw new Error('PDFParse class not found in module exports');
  } catch (e) {
    return fail(`PDF parser unavailable: ${(e as Error).message}`);
  }

  let pageCount = 0;
  let infoData: Record<string, unknown> = {};
  let rawText = '';

  try {
    const parser = new PDFParse({ data: buffer });

    // Get info (page count + metadata)
    try {
      const info = await parser.getInfo();
      pageCount = info.total;
      if (info.info) infoData = info.info as Record<string, unknown>;
    } catch (_) {
      // Info fetch failed — not fatal
    }

    // Get text
    try {
      const result = await parser.getText();
      rawText = result.text ?? '';
      if (pageCount === 0) pageCount = result.total;
    } catch (e) {
      // Text extraction failed — return partial with metadata
      const authorStr = infoData['Author'] ? ` by ${infoData['Author']}` : '';
      const titleStr  = infoData['Title']  ? ` "${infoData['Title']}"` : '';
      return partial(
        null,
        `PDF${titleStr}${authorStr}: ${pageCount} page(s). Text extraction failed (may be scanned/image PDF).`,
        `PDF text extraction error: ${(e as Error).message}`,
        { pageCount, info: infoData, hasTextLayer: false },
      );
    }
  } catch (e) {
    return fail(`PDF load failed: ${(e as Error).message}`);
  }

  const cleaned = rawText.replace(/\s+/g, ' ').trim();

  if (cleaned.length < 50) {
    // Parser ran but extracted nearly nothing — likely a scanned PDF
    const titleStr  = infoData['Title']  ? ` "${infoData['Title']}"` : '';
    return partial(
      cleaned.length > 0 ? cleaned : null,
      `PDF${titleStr}: ${pageCount} page(s). Little or no text layer found — likely a scanned/image PDF. Metadata stored.`,
      `PDF parsed ${pageCount} pages but only ${cleaned.length} chars extracted — likely image-based PDF`,
      { pageCount, info: infoData, hasTextLayer: false },
    );
  }

  const text = cleaned.slice(0, MAX_TEXT);
  const words = text.split(/\s+/).length;
  const titleStr  = infoData['Title']  ? ` "${infoData['Title']}"` : '';
  const authorStr = infoData['Author'] ? ` — ${infoData['Author']}` : '';
  const summary = `PDF${titleStr}${authorStr}: ${pageCount} page(s), ~${words} words. Preview: ${text.slice(0, 200)}…`.slice(0, 500);
  return ok(text, summary, `PDF text extracted: ${pageCount} pages, ${words} words`, { pageCount, info: infoData, hasTextLayer: true });
}

// ── DOCX ─────────────────────────────────────────────────────────────────────

async function extractDocx(buffer: Buffer): Promise<ExtractionResult> {
  let mammoth: { extractRawText(input: { buffer: Buffer }): Promise<{ value: string; messages: Array<{ type: string; message: string }> }> };
  try {
    const mod = await import('mammoth');
    mammoth = mod.default ?? mod;
  } catch (e) {
    return fail(`DOCX parser unavailable: ${(e as Error).message}`);
  }

  let result: { value: string; messages: Array<{ type: string; message: string }> };
  try {
    result = await mammoth.extractRawText({ buffer });
  } catch (e) {
    return fail(`DOCX extraction failed: ${(e as Error).message}`);
  }

  const raw = result.value ?? '';
  const warnings = result.messages.filter(m => m.type === 'warning').slice(0, 3).map(m => m.message);

  if (raw.trim().length < 20) {
    return partial(null, 'DOCX document: no readable text found (may be image-only or protected)', 'DOCX parsed but returned empty text', { hasText: false });
  }

  const text = raw.slice(0, MAX_TEXT);
  const words = text.split(/\s+/).length;
  const lines = text.split('\n').length;
  const summary = `DOCX document: ${lines} paragraphs, ~${words} words. Preview: ${text.slice(0, 200).replace(/\n/g, ' ')}…`.slice(0, 500);
  const notes = `DOCX extracted: ${words} words` + (warnings.length > 0 ? `. Warnings: ${warnings.join('; ')}` : '');
  return ok(text, summary, notes, { wordCount: words, warnings: warnings.length });
}

// ── Main dispatcher ───────────────────────────────────────────────────────────

export async function extractText(content: Buffer, mimeType: string, filename: string): Promise<ExtractionResult> {
  const lower = filename.toLowerCase();

  // PDF
  if (lower.endsWith('.pdf') || mimeType === 'application/pdf') {
    return extractPdf(content);
  }

  // DOCX
  if (lower.endsWith('.docx') ||
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return extractDocx(content);
  }

  // RTF
  if (lower.endsWith('.rtf') || mimeType === 'application/rtf' || mimeType === 'text/rtf') {
    return extractRtf(content.toString('latin1'));
  }

  // XML
  if (lower.endsWith('.xml') || mimeType === 'application/xml' || mimeType === 'text/xml') {
    return extractXml(content.toString('utf8'));
  }

  // CSV / TSV
  if (mimeType === 'text/csv' || lower.endsWith('.csv')) return extractCsv(content.toString('utf8'), ',');
  if (mimeType === 'text/tab-separated-values' || lower.endsWith('.tsv')) return extractCsv(content.toString('utf8'), '\t');

  // JSON
  if (mimeType === 'application/json' || lower.endsWith('.json')) return extractJson(content.toString('utf8'));

  // Plain text / Markdown / YAML
  if (mimeType.startsWith('text/') || lower.endsWith('.txt') || lower.endsWith('.md') ||
      lower.endsWith('.yaml') || lower.endsWith('.yml')) {
    const label = lower.endsWith('.md') ? 'Markdown' : (lower.endsWith('.yaml') || lower.endsWith('.yml')) ? 'YAML' : 'Text';
    return extractPlainText(content.toString('utf8'), label);
  }

  // Binary / unsupported by text path
  return fail(`Binary format (${mimeType}) — use metadata extraction path`);
}

