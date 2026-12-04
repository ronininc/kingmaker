import { readFileSync } from 'fs';
import { inflateRawSync } from 'zlib';
import type { FileCatalogEntry } from '../storage/file-catalog.js';
import { createOperationalObject, type OperationalEntityType, type OperationalObject } from './operational-objects.js';
import { persistOperationalObjects } from '../storage/evidence-runtime.js';


interface WorkbookRow { sheet: string; rowIndex: number; row: Record<string, string> }

function unzipEntries(buffer: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  let offset = 0;
  while (offset < buffer.length - 30) {
    if (buffer.readUInt32LE(offset) !== 0x04034b50) { offset += 1; continue; }
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const fileNameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const name = buffer.subarray(offset + 30, offset + 30 + fileNameLength).toString('utf8');
    const dataStart = offset + 30 + fileNameLength + extraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    if (name && compressedSize > 0) entries.set(name, method === 8 ? inflateRawSync(compressed) : compressed);
    offset = dataStart + compressedSize;
  }
  return entries;
}

function xmlText(value: string): string {
  return value.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
}

function parseSharedStrings(xml: string): string[] {
  return [...xml.matchAll(/<si[\s\S]*?<\/si>/g)].map((match) => xmlText(match[0]));
}

function parseWorkbookSheets(entries: Map<string, Buffer>): Array<{ name: string; path: string }> {
  const workbook = entries.get('xl/workbook.xml')?.toString('utf8') ?? '';
  const rels = entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';
  const relMap = new Map([...rels.matchAll(/<Relationship[^>]+Id="([^"]+)"[^>]+Target="([^"]+)"/g)].map((match) => [match[1], `xl/${match[2].replace(/^\//, '')}`]));
  return [...workbook.matchAll(/<sheet[^>]+name="([^"]+)"[^>]+r:id="([^"]+)"/g)].map((match) => ({ name: match[1], path: relMap.get(match[2]) ?? '' })).filter((sheet) => sheet.path);
}

function parseWorksheetRows(xml: string, shared: string[]): string[][] {
  return [...xml.matchAll(/<row[^>]*>[\s\S]*?<\/row>/g)].map((rowMatch) => [...rowMatch[0].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)].map((cellMatch) => {
    const attrs = cellMatch[1];
    const value = /<v>([\s\S]*?)<\/v>/.exec(cellMatch[2])?.[1] ?? '';
    if (/t="s"/.test(attrs)) return shared[Number(value)] ?? '';
    return xmlText(value || cellMatch[2]);
  }));
}

function parseXlsxWorkbook(entry: FileCatalogEntry): WorkbookRow[] {
  if (!entry.storedPath || !entry.filename.toLowerCase().endsWith('.xlsx')) return [];
  const entries = unzipEntries(readFileSync(entry.storedPath));
  const shared = parseSharedStrings(entries.get('xl/sharedStrings.xml')?.toString('utf8') ?? '');
  const workbookRows: WorkbookRow[] = [];
  for (const sheet of parseWorkbookSheets(entries)) {
    const rows = parseWorksheetRows(entries.get(sheet.path)?.toString('utf8') ?? '', shared).filter((row) => row.some(Boolean));
    if (rows.length < 2) continue;
    const headers = rows[0].map((header, index) => (header || `column_${index + 1}`).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
    rows.slice(1).forEach((cells, index) => {
      const row: Record<string, string> = {};
      headers.forEach((header, cellIndex) => { row[header] = cells[cellIndex] ?? ''; });
      workbookRows.push({ sheet: sheet.name, rowIndex: index + 2, row });
    });
  }
  return workbookRows;
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    if (char === ',' && !quoted) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

function parseTable(text: string): Array<Record<string, string>> {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 500);
  if (lines.length < 2) return [];
  const headers = splitCsvLine(lines[0]).map((header) => header.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
  return lines.slice(1).map((line) => {
    const cells = splitCsvLine(line);
    const row: Record<string, string> = {};
    headers.forEach((header, index) => { row[header || `column_${index + 1}`] = cells[index] ?? ''; });
    return row;
  });
}

function inferEntityType(row: Record<string, string>, filename: string): OperationalEntityType {
  const keys = Object.keys(row).join(' ');
  const haystack = `${filename} ${keys} ${Object.values(row).join(' ')}`.toLowerCase();
  if (/merchant|business|customer|account/.test(haystack)) return 'Merchant';
  if (/prospect|lead/.test(haystack)) return 'Prospect';
  if (/project|job/.test(haystack)) return 'Project';
  if (/install|deployment|site/.test(haystack)) return 'Install';
  if (/risk|blocker|issue/.test(haystack)) return 'Risk';
  if (/follow.?up|callback/.test(haystack)) return 'FollowUp';
  if (/task|todo|owner/.test(haystack)) return 'Task';
  if (/revenue|amount|cash|invoice|deal/.test(haystack)) return 'RevenueEvent';
  if (/repair|bug|broken/.test(haystack)) return 'RepairItem';
  return 'SourceRecord';
}

function displayName(row: Record<string, string>, index: number): string {
  return row.display_name || row.name || row.merchant || row.customer || row.business || row.company || row.prospect || row.project || row.task || row.title || `Uploaded row ${index + 1}`;
}

export function operationalObjectsFromUploadedFile(entry: FileCatalogEntry): OperationalObject[] {
  const workbookRows = parseXlsxWorkbook(entry);
  const text = entry.extractedText || entry.extractedSummary || '';
  const rows = workbookRows.length > 0 ? workbookRows.map((item) => item.row) : parseTable(text);
  const source = `upload:${entry.id}:${entry.filename}`;
  if (rows.length === 0) {
    return entry.extractedSummary
      ? [createOperationalObject({ entity_type: 'SourceRecord', display_name: entry.filename, source_reference: source, notes: entry.extractedSummary, retrieval_keywords: entry.extractedSummary.toLowerCase().split(/\W+/).filter(Boolean).slice(0, 50), confidence: 0.55 })]
      : [];
  }
  return rows.map((row, index) => {
    const workbookRow = workbookRows[index];
    const name = displayName(row, index);
    const stable = `${entry.id}:${index}:${name}`.toLowerCase().replace(/[^a-z0-9._:-]+/g, '-');
    const type = inferEntityType(row, entry.filename);
    return createOperationalObject({
      entity_id: `${type.toLowerCase()}:${stable}`,
      entity_type: type,
      display_name: name,
      source_reference: workbookRow ? `${source}:sheet:${workbookRow.sheet}:row:${workbookRow.rowIndex}` : source,
      notes: Object.entries(row).map(([key, value]) => `${key}: ${value}`).join('; '),
      retrieval_keywords: Object.values(row).join(' ').toLowerCase().split(/\W+/).filter(Boolean).slice(0, 80),
      confidence: type === 'SourceRecord' ? 0.58 : 0.74,
    });
  });
}

export function persistOperationalObjectsFromUpload(tenantId: string, entry: FileCatalogEntry): OperationalObject[] {
  const objects = operationalObjectsFromUploadedFile(entry);
  if (objects.length > 0) persistOperationalObjects(tenantId, objects);
  return objects;
}
