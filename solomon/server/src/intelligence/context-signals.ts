/**
 * Context Signals — extracts financial/operational signals from uploaded file text
 * and produces a structured annotation that the local provider can parse.
 *
 * HOW IT WORKS:
 *   The local (Solomon Core) provider extracts signals from the raw query string
 *   using regex patterns. This module reads text from uploaded files, finds
 *   recognizable financial metrics, and builds an annotation string in the exact
 *   format those patterns match. The annotation is appended to the query before
 *   the provider call, causing the provider to see real data-derived signals.
 *
 * HONESTY CLAUSE:
 *   Only signals found in the uploaded text are extracted.
 *   Nothing is invented. If no signals are found, the annotation is empty.
 *   The annotation is labeled "[Uploaded context:]" so it is traceable in logs.
 */

export interface ContextSignals {
  monthlyRevenue:  number | null;
  annualRevenue:   number | null;
  runwayMonths:    number | null;
  headcount:       number | null;
  /** Compact annotation string appended to query. Empty string if no signals. */
  queryAnnotation: string;
  /** How many distinct signal types were extracted. */
  signalCount: number;
}

export interface ContextFieldSource {
  id: string;
  filename: string;
  status: 'EXTRACTED' | 'PARTIALLY_EXTRACTED' | 'CATALOGED_ONLY';
}

export interface ContextExtractedField {
  [key: string]: unknown;
  sourceId?: string;
  sourceName?: string;
  field: string;
  value: string;
  confidence: number;
  extractionState: 'EXTRACTED' | 'PARTIALLY_EXTRACTED';
}

export interface ContextIgnoredField {
  [key: string]: unknown;
  sourceId?: string;
  sourceName?: string;
  field: string;
  reason: string;
}

export interface ContextFieldSummary {
  uploadedSourceIds: string[];
  extractedFields: ContextExtractedField[];
  ignoredFields: ContextIgnoredField[];
  partialExtractionUsed: boolean;
}

// ── Parsers ──────────────────────────────────────────────────────────────────

function parseMoneyValue(raw: string): number {
  const clean = raw.replace(/[$,]/g, '').trim();
  const m = clean.match(/^([\d.]+)\s*([kKmMbB]?)$/);
  if (!m) return 0;
  const n = parseFloat(m[1]);
  const suffix = m[2].toLowerCase();
  return suffix === 'k' ? n * 1_000 :
         suffix === 'm' ? n * 1_000_000 :
         suffix === 'b' ? n * 1_000_000_000 : n;
}

function findFirst(text: string, patterns: RegExp[]): string | null {
  for (const pat of patterns) {
    const m = text.match(pat);
    if (m?.[1]) return m[1];
  }
  return null;
}

function normalizeFieldName(raw: string): string {
  return raw
    .trim()
    .replace(/^row\s+\d+\s*/i, '')
    .replace(/[^\w\s/-]/g, '')
    .replace(/\s+/g, '_')
    .replace(/-+/g, '_')
    .toLowerCase();
}

function isUsefulField(field: string, value: string): boolean {
  if (!field || !value.trim()) return false;
  if (['file', 'columns', 'rows', 'end_uploaded_context'].includes(field)) return false;
  if (field.length > 60 || value.length > 180) return false;
  return /(?:revenue|mrr|arr|sales|lead|no_show|show|close|margin|spend|budget|runway|cash|headcount|employee|customer|repeat|retention|churn|ticket|follow_up|crm|pipeline|source|conversion|cpl|cac|ltv|profit|cost)/i.test(field);
}

function sourceForFilename(files: ContextFieldSource[], filename: string | null): ContextFieldSource | undefined {
  if (!filename) return files.find((file) => file.status !== 'CATALOGED_ONLY') ?? files[0];
  return files.find((file) => file.filename === filename) ?? files.find((file) => filename.includes(file.filename));
}

function addField(
  fields: ContextExtractedField[],
  field: string,
  value: string,
  source: ContextFieldSource | undefined,
  confidence = 0.78,
): void {
  const cleanField = normalizeFieldName(field);
  const cleanValue = value.trim();
  if (!isUsefulField(cleanField, cleanValue)) return;
  const key = `${source?.id ?? 'unknown'}:${cleanField}:${cleanValue.toLowerCase()}`;
  const exists = fields.some((item) => `${item.sourceId ?? 'unknown'}:${item.field}:${item.value.toLowerCase()}` === key);
  if (exists) return;
  fields.push({
    sourceId: source?.id,
    sourceName: source?.filename,
    field: cleanField,
    value: cleanValue,
    confidence,
    extractionState: source?.status === 'PARTIALLY_EXTRACTED' ? 'PARTIALLY_EXTRACTED' : 'EXTRACTED',
  });
}

// ── Extractors ────────────────────────────────────────────────────────────────

function extractMonthlyRevenue(text: string): number | null {
  const raw = findFirst(text, [
    // Prose / inline formats
    /(?:monthly[_\s]revenue|mrr|monthly[_\s]income)[:\s=,|]+\$?([\d,]+(?:\.\d+)?[kKmM]?)/i,
    /\$([\d,]+(?:\.\d+)?[kKmM]?)\s+(?:monthly[_\s]revenue|mrr|per[_\s]month)/i,
    /revenue[:\s=,|]+\$?([\d,]+(?:\.\d+)?[kKmM]?)\s*(?:\/\s*mo|per\s+month|monthly)/i,
    // Structured table format (XLSX/CSV key-value rows):
    // e.g. "Metric: monthly_revenue | Value: 42000 ..."
    // Scan to first bare number on the same line after the metric name.
    /monthly[_\s]revenue[^\n]*?\b(\d[\d,]*(?:\.\d+)?[kKmM]?)\b/i,
  ]);
  return raw ? parseMoneyValue(raw) : null;
}

function extractAnnualRevenue(text: string): number | null {
  const raw = findFirst(text, [
    // Prose / inline formats
    /(?:annual[_\s]revenue|arr|yearly[_\s]revenue)[:\s=,|]+\$?([\d,]+(?:\.\d+)?[kKmM]?)/i,
    /\$([\d,]+(?:\.\d+)?[kKmM]?)\s+(?:annual[_\s]revenue|arr|per[_\s]year|annually)/i,
    /revenue[:\s=,|]+\$?([\d,]+(?:\.\d+)?[kKmM]?)\s*(?:\/\s*yr|per\s+year|annual)/i,
    // Structured table format
    /annual[_\s]revenue[^\n]*?\b(\d[\d,]*(?:\.\d+)?[kKmM]?)\b/i,
    /\barr[^\n]*?\b(\d[\d,]*(?:\.\d+)?[kKmM]?)\b/i,
  ]);
  return raw ? parseMoneyValue(raw) : null;
}

function extractRunway(text: string): number | null {
  const raw = findFirst(text, [
    // Prose / inline formats
    /(?:runway|cash[_\s]runway|cash[_\s]reserves?)[:\s=,|]+(\d+)\s*(?:months?|mo)/i,
    /(\d+)[_\s-]month[_\s](?:runway|cash|reserve)/i,
    /(\d+)\s*months?\s+(?:of\s+)?(?:runway|cash[_\s]reserve)/i,
    /runway[:\s=,|]+(\d+)/i,
    // Structured table format: "Metric: runway | Value: 14 | Period: months"
    /runway[^\n]*?\b(\d+)\b/i,
  ]);
  return raw ? parseInt(raw, 10) : null;
}

function extractHeadcount(text: string): number | null {
  const raw = findFirst(text, [
    // Prose / inline formats
    /(?:headcount|employees|team[_\s]size|staff)[:\s=,|]+(\d+)/i,
    /(\d+)\s+(?:employees|staff|team\s+members|full[_\s]time)/i,
    /team[_\s]of[_\s](\d+)/i,
    // Structured table format: "Metric: headcount | Value: 18"
    /headcount[^\n]*?\b(\d+)\b/i,
  ]);
  return raw ? parseInt(raw, 10) : null;
}

// ── Format helpers that match local-provider regex patterns exactly ───────────

function fmtMoney(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000)     return `$${Math.round(n / 1_000)}k`;
  return `$${Math.round(n)}`;
}

// ── Main entry point ─────────────────────────────────────────────────────────

export function extractContextSignals(contextText: string): ContextSignals {
  if (!contextText.trim()) {
    return { monthlyRevenue: null, annualRevenue: null, runwayMonths: null, headcount: null, queryAnnotation: '', signalCount: 0 };
  }

  const monthlyRevenue = extractMonthlyRevenue(contextText);
  const annualRevenue  = extractAnnualRevenue(contextText);
  const runwayMonths   = extractRunway(contextText);
  const headcount      = extractHeadcount(contextText);

  const parts: string[] = [];

  // Produce annotation in exact format that local provider regex patterns match:
  // - "monthly revenue is $X" → matched by: /monthly\s+revenue\s+(?:of\s+|is\s+)?\$[\d,]+/i
  // - "runway of X months"    → matched by: /(?:runway)[^.?!\n]{0,20}?(\d+)\s*months?/i
  if (monthlyRevenue !== null && monthlyRevenue > 0) {
    parts.push(`monthly revenue is ${fmtMoney(monthlyRevenue)}`);
  } else if (annualRevenue !== null && annualRevenue > 0) {
    parts.push(`annual revenue is ${fmtMoney(annualRevenue)}`);
  }
  if (runwayMonths !== null && runwayMonths > 0) {
    parts.push(`runway of ${runwayMonths} months`);
  }
  if (headcount !== null && headcount > 0) {
    parts.push(`${headcount} employees`);
  }

  const signalCount = parts.length;
  const queryAnnotation = signalCount > 0
    ? ` [Uploaded context: ${parts.join(', ')}]`
    : '';

  return { monthlyRevenue, annualRevenue, runwayMonths, headcount, queryAnnotation, signalCount };
}

export function extractContextFieldSummary(
  contextText: string,
  files: ContextFieldSource[] = [],
): ContextFieldSummary {
  const extractedFields: ContextExtractedField[] = [];
  const ignoredFields: ContextIgnoredField[] = [];
  const uploadedSourceIds = files.map((file) => file.id);
  const partialExtractionUsed = files.some((file) => file.status === 'PARTIALLY_EXTRACTED');

  let currentFilename: string | null = null;
  for (const rawLine of contextText.split(/\r?\n/)) {
    const fileMatch = rawLine.match(/^===\s*File:\s*(.+?)(?:\s*\((?:partial|metadata only)\))?\s*===$/i);
    if (fileMatch?.[1]) {
      currentFilename = fileMatch[1].trim();
      continue;
    }

    const source = sourceForFilename(files, currentFilename);
    const fieldLine = rawLine.replace(/^Row\s+\d+\s*:\s*/i, '');
    for (const segment of fieldLine.split('|')) {
      const pair = segment.match(/\b([^:]{2,60}):\s*([^|]+)$/);
      if (!pair?.[1] || !pair?.[2]) continue;
      addField(extractedFields, pair[1], pair[2], source);
    }
  }

  const signals = extractContextSignals(contextText);
  const defaultSource = files.find((file) => file.status !== 'CATALOGED_ONLY') ?? files[0];
  if (signals.monthlyRevenue !== null) addField(extractedFields, 'monthly_revenue', String(signals.monthlyRevenue), defaultSource, 0.86);
  if (signals.annualRevenue !== null) addField(extractedFields, 'annual_revenue', String(signals.annualRevenue), defaultSource, 0.86);
  if (signals.runwayMonths !== null) addField(extractedFields, 'runway_months', String(signals.runwayMonths), defaultSource, 0.84);
  if (signals.headcount !== null) addField(extractedFields, 'headcount', String(signals.headcount), defaultSource, 0.84);

  for (const file of files) {
    const hasField = extractedFields.some((field) => field.sourceId === file.id);
    if (file.status === 'CATALOGED_ONLY') {
      ignoredFields.push({
        sourceId: file.id,
        sourceName: file.filename,
        field: 'content',
        reason: 'File was cataloged but no supported extractor produced usable text.',
      });
      continue;
    }
    if (file.status === 'PARTIALLY_EXTRACTED') {
      ignoredFields.push({
        sourceId: file.id,
        sourceName: file.filename,
        field: 'full_content',
        reason: 'Partial extraction used; unavailable content was not used for reasoning.',
      });
    }
    if (!hasField) {
      ignoredFields.push({
        sourceId: file.id,
        sourceName: file.filename,
        field: 'structured_fields',
        reason: 'No recognized business fields were extracted from this file.',
      });
    }
  }

  return {
    uploadedSourceIds,
    extractedFields,
    ignoredFields,
    partialExtractionUsed,
  };
}

