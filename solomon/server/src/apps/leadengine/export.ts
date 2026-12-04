// NATIVE EXTRACTION — leadengine's export, native in Solomon's spine. Ports
// apps/leadengine/backend/app/export/xlsx.py. One row per lead, ranked by MoneyScore, with the "why"
// columns (StackedSignals, sub-scores, source links) so the score is auditable. Unknown fields render as
// "Unknown", never blank-faked.
//
// The .xlsx is built as real OOXML SpreadsheetML packaged with our dependency-free zip-store (no openpyxl /
// archiver dependency): an "All Leads" sheet + Tier A/B/C sheets, tier-colored tabs. CSV is emitted too.
//
// SECURITY (ported verbatim): a cell whose text begins with = + - @ TAB CR is treated as a formula by
// Excel/Sheets/LibreOffice. Untrusted OSM-scraped strings are neutralized by prefixing an apostrophe so the
// value renders as inert text — one scraped field can neither smuggle a live formula nor abort the export.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LeadRecord } from './lead-record.js';
import { packageZip } from '../zip-store.js';

const FORMULA_TRIGGERS = ['=', '+', '-', '@', '\t', '\r'];
// XML 1.0 illegal control chars (mirrors openpyxl's ILLEGAL_CHARACTERS_RE): C0 controls except \t \n \r.
// eslint-disable-next-line no-control-regex
const ILLEGAL_XML = /[\x00-\x08\x0B\x0C\x0E-\x1F]/g;

export function cleanCell(value: unknown): string | number {
  if (typeof value === 'number') return value;
  let s = String(value ?? '').replace(ILLEGAL_XML, '');
  if (FORMULA_TRIGGERS.some((t) => s.startsWith(t))) s = "'" + s; // neutralize formula injection
  return s;
}

export const COLUMNS: Array<[string, number]> = [
  ['Rank', 6], ['MoneyScore', 12], ['Tier', 6], ['Business', 34], ['Owner', 20], ['Contact Name', 20],
  ['Phone', 18], ['Line Type', 12], ['Email (verified)', 30], ['Email (found)', 30], ['Website', 30],
  ['Socials', 30], ['Address', 40], ['City', 16], ['AbilityToPay', 34], ['Reachability', 18],
  ['StackedSignals', 60], ['ComplianceFlags', 30], ['Coverage/Flags', 30], ['Source Links', 50],
];

export function rowValues(rank: number, rec: LeadRecord): Array<string | number> {
  const complianceFlags = ((rec.compliance as { flags?: string[] })?.flags) ?? [];
  const raw: Array<string | number> = [
    rank,
    rec.moneyScore,
    rec.tier,
    rec.businessName,
    rec.ownerName,
    rec.contactName,
    rec.phone || 'Unknown',
    rec.phoneLineType,
    rec.verifiedEmails.join(', ') || 'Unknown',
    rec.emails.join(', ') || 'Unknown',
    rec.website || 'Unknown',
    Object.entries(rec.socials).map(([k, v]) => `${k}:${v}`).join(', ') || 'Unknown',
    rec.address,
    rec.city || 'Unknown',
    rec.abilityEstimate,
    rec.reachabilityStatus,
    [rec.securityAngle, rec.signals.join(' | ')].filter(Boolean).join(' | ') || '—',
    complianceFlags.join(', ') || '—',
    rec.flags.join(', ') || '—',
    rec.bestSourceLinks().join(' ') || '—',
  ];
  return raw.map(cleanCell);
}

// ── CSV ──────────────────────────────────────────────────────────────────────
function csvField(value: string | number): string {
  const s = String(value);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function exportLeadsCsv(records: LeadRecord[]): string {
  const ranked = [...records].sort((a, b) => b.moneyScore - a.moneyScore);
  const lines = [COLUMNS.map(([t]) => csvField(t)).join(',')];
  ranked.forEach((rec, i) => lines.push(rowValues(i + 1, rec).map(csvField).join(',')));
  return lines.join('\r\n') + '\r\n';
}

// ── XLSX (OOXML SpreadsheetML) ────────────────────────────────────────────────
const xmlEscape = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function colLetter(n: number): string { // 1 → A
  let s = '';
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function cellXml(col: number, rowNum: number, value: string | number): string {
  const ref = `${colLetter(col)}${rowNum}`;
  if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}"><v>${value}</v></c>`;
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(String(value))}</t></is></c>`;
}

function sheetXml(rows: Array<Array<string | number>>, tabColorRgb?: string): string {
  const sheetPr = tabColorRgb ? `<sheetPr><tabColor rgb="${tabColorRgb}"/></sheetPr>` : '';
  const rowsXml = rows.map((cells, ri) => {
    const r = ri + 1;
    return `<row r="${r}">${cells.map((v, ci) => cellXml(ci + 1, r, v)).join('')}</row>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${sheetPr}<sheetData>${rowsXml}</sheetData></worksheet>`;
}

const TIER_TAB = { A: 'FF1E7A46', B: 'FFB9902E', C: 'FF5A5A5A' } as const;

export function exportLeadsXlsx(records: LeadRecord[]): Uint8Array {
  const ranked = [...records].sort((a, b) => b.moneyScore - a.moneyScore);
  const header = COLUMNS.map(([t]) => t);

  const allRows: Array<Array<string | number>> = [header, ...ranked.map((rec, i) => rowValues(i + 1, rec))];
  const sheets: Array<{ name: string; xml: string }> = [{ name: 'All Leads', xml: sheetXml(allRows) }];
  for (const tier of ['A', 'B', 'C'] as const) {
    const rows: Array<Array<string | number>> = [header];
    let rank = 1;
    for (const rec of ranked) if (rec.tier === tier) rows.push(rowValues(rank++, rec));
    sheets.push({ name: `Tier ${tier}`, xml: sheetXml(rows, TIER_TAB[tier]) });
  }

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`;
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`;

  const files = [
    { path: '[Content_Types].xml', contents: contentTypes },
    { path: '_rels/.rels', contents: rootRels },
    { path: 'xl/workbook.xml', contents: workbook },
    { path: 'xl/_rels/workbook.xml.rels', contents: workbookRels },
    ...sheets.map((s, i) => ({ path: `xl/worksheets/sheet${i + 1}.xml`, contents: s.xml })),
  ];
  return packageZip(files);
}

export interface ExportResult { xlsxPath: string; csvPath: string }

/** Write both artifacts to a directory (mirrors export_leads). Returns their paths. */
export function exportLeads(records: LeadRecord[], outDir: string, runId: string): ExportResult {
  mkdirSync(outDir, { recursive: true });
  const xlsxPath = join(outDir, `leads-${runId}.xlsx`);
  const csvPath = join(outDir, `leads-${runId}.csv`);
  writeFileSync(xlsxPath, exportLeadsXlsx(records));
  writeFileSync(csvPath, exportLeadsCsv(records), 'utf8');
  return { xlsxPath, csvPath };
}
