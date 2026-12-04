import { createHash } from 'crypto';
import { createAnchor } from '../digital_twin/digital-twin-runtime.js';
import type { DigitalTwinAnchor, DigitalTwinObjectType, DigitalTwinStatus } from '../digital_twin/digital-twin-model.js';
import type { RealityConstructSource } from '../reality_engine/reality-model.js';

export type PerceptionStatus =
  | 'discovered' | 'retrieval_started' | 'retrieval_succeeded' | 'retrieval_retrying' | 'retrieval_fallback_started'
  | 'retrieval_failed' | 'normalization_succeeded' | 'normalization_failed' | 'render_succeeded'
  | 'render_failed' | 'twin_created' | 'anchors_created';

export interface PerceptionDiagnostics {
  adapter_used: string;
  source_reference: string;
  retrieval_attempts: number;
  redirects: string[];
  canonical_url?: string;
  content_type?: string;
  bytes_read?: number;
  parser_used: string;
  extraction_method: string;
  extraction_confidence: number;
  anchors_created: number;
  warnings: string[];
  failures: string[];
  fallback_attempts: string[];
  final_status: PerceptionStatus;
}

export interface PerceptionContext { tenantId: string; requestId?: string; timeoutMs?: number; }
export interface PerceptionResult { source: RealityConstructSource; diagnostics: PerceptionDiagnostics; statuses: PerceptionStatus[]; }
export interface PerceptionAdapter {
  adapter_id: string;
  supported_source_types: string[];
  canHandle(source: RealityConstructSource): boolean;
  retrieve(source: RealityConstructSource, context: PerceptionContext): Promise<PerceptionResult> | PerceptionResult;
  normalize(result: PerceptionResult): PerceptionResult;
  createDigitalTwin(result: PerceptionResult): RealityConstructSource;
  extractAnchors(source: RealityConstructSource): DigitalTwinAnchor[];
  diagnostics(result: PerceptionResult): PerceptionDiagnostics;
  fallbackSources(source: RealityConstructSource): RealityConstructSource[];
  confidence(result: PerceptionResult): number;
}

type PerceivedSource = RealityConstructSource & {
  perception_diagnostics?: PerceptionDiagnostics;
  adapter_confidence?: number;
  anchors?: DigitalTwinAnchor[];
  object_type?: DigitalTwinObjectType;
  render_status?: DigitalTwinStatus;
  normalization_status?: DigitalTwinStatus;
  canonical_url?: string;
};

function hash(value: string): string { return createHash('sha256').update(value).digest('hex').slice(0, 12); }
function text(value: unknown): string { return String(value ?? '').replace(/\r\n/g, '\n'); }
function stripTags(html: string): string { return html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim(); }
function normalizeUrl(value: string): string { try { const url = new URL(value); url.hash = ''; url.hostname = url.hostname.toLowerCase(); if ((url.protocol === 'https:' && url.port === '443') || (url.protocol === 'http:' && url.port === '80')) url.port = ''; return url.toString(); } catch { return value.trim(); } }
function lines(value: string): string[] { return text(value).split(/\n+/).map((line) => line.trim()).filter(Boolean); }
function diag(adapter: string, source: RealityConstructSource, patch: Partial<PerceptionDiagnostics> = {}): PerceptionDiagnostics { return { adapter_used: adapter, source_reference: source.source_reference, retrieval_attempts: 1, redirects: [], parser_used: adapter, extraction_method: `${adapter}_rules_v1`, extraction_confidence: 0.7, anchors_created: 0, warnings: [], failures: [], fallback_attempts: source.fallback_sources?.map((item) => item.source_reference) ?? [], final_status: 'discovered', ...patch }; }
function anchor(twinId: string, region_type: DigitalTwinAnchor['region_type'], text_span: string, index: number, extra: Partial<DigitalTwinAnchor> = {}): DigitalTwinAnchor { return createAnchor({ twin_id: twinId, region_type, text_span, row_index: extra.row_index ?? index + 1, column_name: extra.column_name, page_number: extra.page_number, heading_path: extra.heading_path, code_symbol: extra.code_symbol, table_id: extra.table_id, confidence: extra.confidence ?? 0.72 }); }
function predictedTwinId(tenantId: string, objectType: DigitalTwinObjectType, reference: string): string { return `twin_${tenantId}_${objectType}_${reference.toLowerCase().replace(/[^a-z0-9._:-]+/g, '-').replace(/^-|-$/g, '').slice(0, 120) || 'object'}`; }
function withAnchors(source: PerceivedSource, objectType: DigitalTwinObjectType, anchors: DigitalTwinAnchor[], diagnostics: PerceptionDiagnostics): PerceptionResult { const next = { ...source, object_type: objectType, anchors, perception_diagnostics: { ...diagnostics, anchors_created: anchors.length }, adapter_confidence: diagnostics.extraction_confidence }; return { source: next, diagnostics: next.perception_diagnostics!, statuses: ['normalization_succeeded', 'render_succeeded', 'anchors_created'] }; }

abstract class BaseAdapter implements PerceptionAdapter {
  abstract adapter_id: string;
  abstract supported_source_types: string[];
  canHandle(source: RealityConstructSource): boolean { return this.supported_source_types.some((type) => source.source_type.toLowerCase().includes(type) || source.source_reference.toLowerCase().includes(type)); }
  retrieve(source: RealityConstructSource): PerceptionResult { const diagnostics = diag(this.adapter_id, source); if (source.retrieval_status === 'failed' || !source.content?.trim()) { diagnostics.final_status = 'retrieval_failed'; diagnostics.failures.push(source.failure_reason || 'No readable content supplied to perception adapter.'); return { source: { ...source, retrieval_status: 'failed', perception_diagnostics: diagnostics } as PerceivedSource, diagnostics, statuses: ['discovered', 'retrieval_started', 'retrieval_failed'] }; } diagnostics.bytes_read = Buffer.byteLength(source.content); diagnostics.final_status = 'retrieval_succeeded'; return { source: { ...source, retrieval_status: 'ready', perception_diagnostics: diagnostics } as PerceivedSource, diagnostics, statuses: ['discovered', 'retrieval_started', 'retrieval_succeeded'] }; }
  normalize(result: PerceptionResult): PerceptionResult { return result; }
  createDigitalTwin(result: PerceptionResult): RealityConstructSource { return result.source; }
  abstract extractAnchors(source: RealityConstructSource): DigitalTwinAnchor[];
  diagnostics(result: PerceptionResult): PerceptionDiagnostics { return result.diagnostics; }
  fallbackSources(source: RealityConstructSource): RealityConstructSource[] { return source.fallback_sources ?? []; }
  confidence(result: PerceptionResult): number { return result.diagnostics.extraction_confidence; }
}

export class WebArticleAdapter extends BaseAdapter {
  adapter_id = 'web_article_adapter_v1'; supported_source_types = ['web', 'article', 'html', 'http://', 'https://'];
  canHandle(source: RealityConstructSource): boolean { return /^https?:\/\//i.test(source.source_reference) || /html|web|article/i.test(source.source_type); }
  normalize(result: PerceptionResult): PerceptionResult {
    if (result.source.retrieval_status === 'failed') return result;
    const html = text(result.source.content); const canonical = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)/i)?.[1] ?? normalizeUrl(result.source.source_reference); const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() || result.source.display_name;
    const chunks = [...html.matchAll(/<(h[1-6]|p|blockquote|li|td|th)[^>]*>([\s\S]*?)<\/\1>/gi)].map((match) => ({ tag: match[1].toLowerCase(), body: stripTags(match[2]) })).filter((item) => item.body);
    const content = [`Title: ${stripTags(title)}`, ...chunks.map((item) => item.body)].join('\n'); const twinId = predictedTwinId(result.source.source_id?.split(':')[0] || 'unknown', 'web_article', result.source.source_reference);
    const anchors = [anchor(twinId, 'heading', stripTags(title), 0), ...chunks.slice(0, 80).map((item, index) => anchor(twinId, item.tag.startsWith('h') ? 'heading' : item.tag === 'blockquote' ? 'paragraph' : item.tag === 'td' || item.tag === 'th' ? 'table_cell' : 'paragraph', item.body, index + 1))];
    const diagnostics = { ...result.diagnostics, canonical_url: canonical, content_type: 'text/html', parser_used: 'html_regex_surrogate', extraction_method: 'title_heading_paragraph_table_v1', extraction_confidence: chunks.length ? 0.78 : 0.45, final_status: 'render_succeeded' as PerceptionStatus };
    return withAnchors({ ...result.source, source_reference: canonical, display_name: stripTags(title), content, canonical_url: canonical }, 'web_article', anchors, diagnostics);
  }
  extractAnchors(source: RealityConstructSource): DigitalTwinAnchor[] { return (source as PerceivedSource).anchors ?? []; }
}

export class PdfDocumentAdapter extends BaseAdapter {
  adapter_id = 'pdf_document_adapter_v1'; supported_source_types = ['pdf', 'dissertation', 'research_paper'];
  normalize(result: PerceptionResult): PerceptionResult { if (result.source.retrieval_status === 'failed') return result; const content = text(result.source.content); const isPdf = /pdf/i.test(result.source.source_type) || /\.pdf($|\?)/i.test(result.source.source_reference); const objectType: DigitalTwinObjectType = /dissertation/i.test(result.source.source_type) ? 'dissertation' : /research/i.test(result.source.source_type) ? 'research_paper' : isPdf ? 'pdf' : 'document'; const pages = content.split(/\f|---\s*page\s*\d+\s*---/i).map((page) => page.trim()).filter(Boolean); const twinId = predictedTwinId('primary', objectType, result.source.source_reference); const anchors = (pages.length ? pages : [content]).flatMap((page, pageIndex) => lines(page).slice(0, 30).map((line, index) => anchor(twinId, index === 0 ? 'heading' : 'paragraph', line, index, { page_number: pageIndex + 1, bounding_box: { x: 0, y: 0, width: 0, height: 0 }, confidence: isPdf ? 0.62 : 0.7 }))); const diagnostics = { ...result.diagnostics, content_type: isPdf ? 'application/pdf-text-surrogate' : 'text/plain', parser_used: 'safe_text_pdf_surrogate', extraction_method: 'page_paragraph_surrogate_v1', extraction_confidence: anchors.length ? 0.62 : 0.25, warnings: isPdf ? ['PDF coordinates/OCR are deferred; text surrogate anchors are used.'] : [], final_status: anchors.length ? 'render_succeeded' as PerceptionStatus : 'render_failed' as PerceptionStatus }; return withAnchors({ ...result.source, content, render_status: anchors.length ? 'partial' : 'unavailable' }, objectType, anchors, diagnostics); }
  extractAnchors(source: RealityConstructSource): DigitalTwinAnchor[] { return (source as PerceivedSource).anchors ?? []; }
}

export class CodeDocsAdapter extends BaseAdapter {
  adapter_id = 'code_docs_adapter_v1'; supported_source_types = ['github', 'raw.githubusercontent.com', 'code', '.ts', '.js', '.py', '.md', 'markdown', 'api'];
  canHandle(source: RealityConstructSource): boolean { return /github|raw\.githubusercontent|\.([tj]sx?|py|rs|go|java|md)($|\?)/i.test(source.source_reference) || /code|markdown|api|docs/i.test(source.source_type); }
  normalize(result: PerceptionResult): PerceptionResult { if (result.source.retrieval_status === 'failed') return result; const content = text(result.source.content); const isMarkdown = /markdown|\.md($|\?)/i.test(`${result.source.source_type} ${result.source.source_reference}`); const isApi = /api|docs/i.test(result.source.source_type); const objectType: DigitalTwinObjectType = isApi ? 'api_reference' : 'code_file'; const twinId = predictedTwinId('primary', objectType, result.source.source_reference); const allLines = content.split('\n'); const anchors: DigitalTwinAnchor[] = []; allLines.forEach((line, index) => { const trimmed = line.trim(); if (!trimmed) return; if (isMarkdown && /^#{1,6}\s+/.test(trimmed)) anchors.push(anchor(twinId, 'heading', trimmed, index, { heading_path: [trimmed.replace(/^#+\s*/, '')] })); else if (/^(export\s+)?(async\s+)?function\s+|^class\s+|^export\s+class\s+/.test(trimmed)) anchors.push(anchor(twinId, 'code_symbol', trimmed, index, { code_symbol: trimmed.match(/(?:function|class)\s+([A-Za-z0-9_]+)/)?.[1] ?? trimmed.slice(0, 32) })); else if (/^```/.test(trimmed) || /^\s{2,}\S/.test(line)) anchors.push(anchor(twinId, 'code_block', trimmed, index)); else if (isMarkdown) anchors.push(anchor(twinId, 'paragraph', trimmed, index)); }); if (!anchors.length) anchors.push(...allLines.filter(Boolean).slice(0, 60).map((line, index) => anchor(twinId, 'code_block', line, index))); const diagnostics = { ...result.diagnostics, content_type: isMarkdown ? 'text/markdown' : 'text/plain', parser_used: 'code_markdown_regex', extraction_method: 'line_symbol_heading_v1', extraction_confidence: 0.76, final_status: 'render_succeeded' as PerceptionStatus }; return withAnchors({ ...result.source, content }, objectType, anchors.slice(0, 120), diagnostics); }
  extractAnchors(source: RealityConstructSource): DigitalTwinAnchor[] { return (source as PerceivedSource).anchors ?? []; }
}

export class StructuredRecordAdapter extends BaseAdapter {
  adapter_id = 'structured_record_adapter_v1'; supported_source_types = ['crm', 'email', 'merchant', 'project', 'install', 'repair', 'capacity', 'operational'];
  normalize(result: PerceptionResult): PerceptionResult { if (result.source.retrieval_status === 'failed') return result; const content = text(result.source.content); const objectType: DigitalTwinObjectType = /email/i.test(result.source.source_type) ? 'email' : /merchant/i.test(result.source.source_type) ? 'merchant' : /project/i.test(result.source.source_type) ? 'project' : /install/i.test(result.source.source_type) ? 'install' : /repair/i.test(result.source.source_type) ? 'repair_item' : /capacity/i.test(result.source.source_type) ? 'capacity_decision' : 'crm_record'; const twinId = predictedTwinId('primary', objectType, result.source.source_reference); const anchors = lines(content).slice(0, 100).map((line, index) => { const [key, ...rest] = line.split(':'); const field = rest.length ? key.trim() : undefined; return anchor(twinId, field ? 'crm_field' : objectType === 'email' ? 'email_thread' : 'paragraph', line, index, { column_name: field, confidence: field ? 0.8 : 0.68 }); }); const diagnostics = { ...result.diagnostics, content_type: 'text/operational-record', parser_used: 'field_line_parser', extraction_method: 'field_anchor_v1', extraction_confidence: 0.74, final_status: 'render_succeeded' as PerceptionStatus }; return withAnchors({ ...result.source, content }, objectType, anchors, diagnostics); }
  extractAnchors(source: RealityConstructSource): DigitalTwinAnchor[] { return (source as PerceivedSource).anchors ?? []; }
}

export class SpreadsheetAdapter extends BaseAdapter {
  adapter_id = 'spreadsheet_adapter_v1'; supported_source_types = ['csv', 'xlsx', 'spreadsheet', 'worksheet'];
  normalize(result: PerceptionResult): PerceptionResult { if (result.source.retrieval_status === 'failed') return result; const rows = text(result.source.content).split(/\n/).filter(Boolean).map((row) => row.split(/,|\t/).map((cell) => cell.trim())); const headers = rows[0] ?? []; const twinId = predictedTwinId('primary', 'spreadsheet', result.source.source_reference); const anchors: DigitalTwinAnchor[] = []; rows.slice(1, 101).forEach((row, rowIndex) => { anchors.push(anchor(twinId, 'spreadsheet_row', row.join(' | '), rowIndex, { row_index: rowIndex + 2 })); row.forEach((cell, cellIndex) => { if (cell) anchors.push(anchor(twinId, 'table_cell', cell, rowIndex, { row_index: rowIndex + 2, column_name: headers[cellIndex] || `Column ${cellIndex + 1}`, confidence: /^=/.test(cell) ? 0.58 : 0.76 })); }); }); const diagnostics = { ...result.diagnostics, content_type: 'text/spreadsheet-surrogate', parser_used: 'csv_tsv_grid_parser', extraction_method: 'row_cell_anchor_v1', extraction_confidence: rows.length > 1 ? 0.72 : 0.42, warnings: ['Merged-cell detection is limited in text-only spreadsheet perception.'], final_status: 'render_succeeded' as PerceptionStatus }; return withAnchors({ ...result.source, content: rows.map((row) => row.join(' | ')).join('\n') }, 'spreadsheet', anchors, diagnostics); }
  extractAnchors(source: RealityConstructSource): DigitalTwinAnchor[] { return (source as PerceivedSource).anchors ?? []; }
}

export class ImageDeferredAdapter extends BaseAdapter {
  adapter_id = 'image_deferred_adapter_v1'; supported_source_types = ['image', 'png', 'jpg', 'jpeg', 'screenshot', 'menu'];
  canHandle(source: RealityConstructSource): boolean { return /image|screenshot|menu|\.(png|jpe?g|webp)($|\?)/i.test(`${source.source_type} ${source.source_reference}`); }
  retrieve(source: RealityConstructSource): PerceptionResult { const diagnostics = diag(this.adapter_id, source, { content_type: 'image/*', parser_used: 'image_metadata_only', extraction_method: 'ocr_deferred_stub_v1', extraction_confidence: 0.2, warnings: ['OCR/image understanding deferred; manual transcript or OCR adapter required.'], final_status: 'render_failed' }); const content = source.content?.trim() || `Image-only source detected. Text extraction is deferred for ${source.source_reference}. Missing information: OCR or manual transcript.`; return { source: { ...source, content, retrieval_status: 'ready', render_status: 'partial', normalization_status: 'partial', perception_diagnostics: diagnostics, adapter_confidence: 0.2 } as PerceivedSource, diagnostics, statuses: ['discovered', 'retrieval_started', 'retrieval_succeeded', 'normalization_succeeded', 'render_failed'] }; }
  normalize(result: PerceptionResult): PerceptionResult { const twinId = predictedTwinId('primary', 'document', result.source.source_reference); const anchors = [anchor(twinId, 'figure', text(result.source.content), 0, { figure_id: hash(result.source.source_reference), confidence: 0.2 })]; return withAnchors({ ...result.source, render_status: 'partial', normalization_status: 'partial' } as PerceivedSource, 'document', anchors, result.diagnostics); }
  extractAnchors(source: RealityConstructSource): DigitalTwinAnchor[] { return (source as PerceivedSource).anchors ?? []; }
}

export const perceptionAdapters: PerceptionAdapter[] = [new ImageDeferredAdapter(), new SpreadsheetAdapter(), new StructuredRecordAdapter(), new CodeDocsAdapter(), new PdfDocumentAdapter(), new WebArticleAdapter()];
export function selectPerceptionAdapter(source: RealityConstructSource): PerceptionAdapter { return perceptionAdapters.find((adapter) => adapter.canHandle(source)) ?? new StructuredRecordAdapter(); }

export async function perceiveSource(source: RealityConstructSource, context: PerceptionContext): Promise<PerceptionResult> { const adapter = selectPerceptionAdapter(source); const retrieved = await adapter.retrieve(source, context); const normalized = adapter.normalize(retrieved); const perceived = adapter.createDigitalTwin(normalized) as PerceivedSource; const diagnostics = { ...adapter.diagnostics(normalized), adapter_used: adapter.adapter_id, anchors_created: (perceived.anchors ?? []).length, final_status: perceived.retrieval_status === 'failed' ? 'retrieval_failed' as PerceptionStatus : 'anchors_created' as PerceptionStatus }; return { source: { ...perceived, perception_diagnostics: diagnostics, adapter_confidence: adapter.confidence(normalized), fallback_sources: source.fallback_sources ? await Promise.all(source.fallback_sources.map(async (fallback) => (await perceiveSource(fallback, context)).source)) : undefined }, diagnostics, statuses: normalized.statuses }; }

export async function perceiveSources(input: { tenantId: string; sources: RealityConstructSource[]; requestId?: string }): Promise<{ sources: RealityConstructSource[]; diagnostics: PerceptionDiagnostics[] }> { const results = await Promise.all(input.sources.map((source) => perceiveSource(source, { tenantId: input.tenantId, requestId: input.requestId }))); return { sources: results.map((result) => result.source), diagnostics: results.map((result) => result.diagnostics) }; }
