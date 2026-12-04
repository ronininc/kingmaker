import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, parse, relative, resolve, sep } from 'node:path';
import type {
  MerchantDependencySummary,
  MerchantDiscoveryFile,
  MerchantDiscoveryGroup,
  MerchantSetupAccelerationBootstrap,
  MerchantSetupAccelerationDiscovery,
  MerchantSetupAccelerationImportResult,
  MerchantSetupAccelerationMode,
  MerchantSetupSuggestedFolder,
} from '../../../contracts/types.js';
import { getDb, withFailClosed } from '../storage/db.js';
import { completeSetupAcceleration, getFirstRunState } from '../storage/first-run.js';
import { getMerchantAssetSummary, appendMerchantSetupEvent, storeMerchantAssets, type MerchantAssetInput } from '../storage/merchant-assets.js';
import { getMerchantProfile, merchantProfileReady } from '../storage/merchant-profile.js';
import { ingestPersonalData } from '../storage/personal-data.js';
import { canonicalJson } from '../utils/canonical-json.js';
import { sha256 } from '../utils/hashing.js';
import { logger } from '../utils/logging.js';
import { normalizeTenantId } from './tenant-context.js';

const SUPPORTED_DOCUMENT_TYPES = ['pdf', 'docx', 'txt', 'csv', 'xlsx', 'json'];
const SUPPORTED_IMAGE_TYPES = ['png', 'jpg', 'jpeg', 'webp'];
const MAX_FOLDERS = 8;
const MAX_FILES = 200;
const MAX_DEPTH = 5;
const MAX_TEXT_BYTES = 64_000;
const MAX_IMAGE_PREVIEW_BYTES = 350_000;
const MERCHANT_SUBJECT_ID = 'merchant-runtime';
const EXCLUDED_DIRECTORY_NAMES = new Set([
  'node_modules',
  '.vite',
  'dist',
  'build',
  'out',
  'coverage',
  '.git',
  '.cache',
  'cache',
  'tmp',
  'temp',
  '__pycache__',
  '.next',
  '.nuxt',
  '.parcel-cache',
]);
const EXCLUDED_FILE_NAMES = new Set([
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'npm-shrinkwrap.json',
  'solomon-build.json',
]);
const EXCLUDED_FILE_PREFIXES = [
  'tsconfig',
  'vite.config',
  'webpack.config',
  'rollup.config',
  'eslint',
  'prettier',
  'electron-builder',
];
const DEV_NOISE_KEYWORDS = [
  'node modules',
  'dependency',
  'dependencies',
  'devdependencies',
  'typescript',
  'tsconfig',
  'vite',
  'webpack',
  'rollup',
  'eslint',
  'prettier',
  'package lock',
  'pnpm',
  'yarn',
  'source map',
  'electron builder',
];
const SOLOMON_REPO_NAME_MARKERS = [
  'green - solomon dev tree',
  'solomon dev tree',
];
const SOLOMON_INTERNAL_SEGMENTS = [
  '/app/src/',
  '/app/public/',
  '/app/node_modules/',
  '/server/src/',
  '/server/dist/',
  '/server/node_modules/',
  '/desktop/build/',
  '/desktop/dist/',
  '/contracts/',
  '/tests/',
  '/node_modules/',
  '/.vite/',
  '/dist/',
  '/build/',
];

type DiscoveryKind = 'document' | 'image';

interface DiscoveryCandidateInternal extends MerchantDiscoveryFile {
  sourcePath: string;
  contentHash: string;
  mimeType: string | null;
}

interface DiscoverySession {
  sessionId: string;
  tenantId: string;
  mode: MerchantSetupAccelerationMode;
  createdAt: string;
  folders: MerchantSetupSuggestedFolder[];
  candidates: DiscoveryCandidateInternal[];
}

interface CategoryRule {
  id: string;
  label: string;
  kind: DiscoveryKind;
  keywords: string[];
}

function setDiscoverySession(session: DiscoverySession): void {
  withFailClosed('setDiscoverySession', () => {
    getDb().prepare(`
      INSERT OR REPLACE INTO setup_discovery_sessions (sessionId, tenantId, payloadJson, createdAt)
      VALUES (?, ?, ?, ?)
    `).run(session.sessionId, session.tenantId, JSON.stringify(session), session.createdAt);
  });
}

function getDiscoverySession(tenantIdInput: string, sessionId: string): DiscoverySession | null {
  const tenantId = normalizeTenantId(tenantIdInput);
  return withFailClosed('getDiscoverySession', () => {
    const row = getDb().prepare(`
      SELECT payloadJson FROM setup_discovery_sessions WHERE sessionId = ? AND tenantId = ?
    `).get(sessionId, tenantId) as { payloadJson: string } | undefined;
    if (!row) return null;
    return JSON.parse(row.payloadJson) as DiscoverySession;
  });
}

function deleteDiscoverySession(tenantIdInput: string, sessionId: string): void {
  const tenantId = normalizeTenantId(tenantIdInput);
  withFailClosed('deleteDiscoverySession', () => {
    getDb().prepare(`DELETE FROM setup_discovery_sessions WHERE sessionId = ? AND tenantId = ?`).run(sessionId, tenantId);
  });
}

const CATEGORY_RULES: CategoryRule[] = [
  { id: 'business_identity', label: 'Business Identity', kind: 'document', keywords: ['about', 'company', 'brand', 'identity', 'overview', 'profile'] },
  { id: 'service_descriptions', label: 'Service Descriptions', kind: 'document', keywords: ['service', 'services', 'offering', 'capability', 'proposal'] },
  { id: 'menus_catalogs', label: 'Menus Or Catalogs', kind: 'document', keywords: ['menu', 'catalog', 'inventory', 'product', 'products'] },
  { id: 'invoices_receipts', label: 'Invoices Or Receipts', kind: 'document', keywords: ['invoice', 'receipt', 'bill', 'payment', 'transaction'] },
  { id: 'pricing_sheets', label: 'Pricing Sheets', kind: 'document', keywords: ['pricing', 'price', 'prices', 'quote', 'estimate', 'pricing sheet'] },
  { id: 'customer_exports', label: 'Customer Exports', kind: 'document', keywords: ['customer', 'client', 'crm', 'contacts', 'subscribers', 'leads'] },
  { id: 'sops_policies', label: 'SOPs And Policies', kind: 'document', keywords: ['sop', 'policy', 'policies', 'handbook', 'procedure', 'guide'] },
  { id: 'scheduling_documents', label: 'Scheduling Documents', kind: 'document', keywords: ['schedule', 'calendar', 'booking', 'appointments', 'roster'] },
  { id: 'sales_summaries', label: 'Sales Summaries', kind: 'document', keywords: ['sales', 'revenue', 'performance', 'summary', 'forecast'] },
  { id: 'operational_notes', label: 'Operational Notes', kind: 'document', keywords: ['notes', 'operations', 'primary', 'checklist', 'tasks'] },
  { id: 'logos_branding', label: 'Logos And Branding', kind: 'image', keywords: ['logo', 'brand', 'branding', 'mark', 'badge'] },
  { id: 'menus_signage', label: 'Menus Or Signage', kind: 'image', keywords: ['menu', 'sign', 'signage', 'board'] },
  { id: 'price_boards', label: 'Price Boards', kind: 'image', keywords: ['price', 'pricing', 'menu board', 'price board'] },
  { id: 'product_photos', label: 'Product Photos', kind: 'image', keywords: ['product', 'products', 'item', 'catalog'] },
  { id: 'storefront_photos', label: 'Storefront Photos', kind: 'image', keywords: ['storefront', 'store', 'front', 'exterior', 'location'] },
  { id: 'service_examples', label: 'Service Examples', kind: 'image', keywords: ['service', 'before', 'after', 'portfolio', 'example'] },
  { id: 'marketing_materials', label: 'Marketing Materials', kind: 'image', keywords: ['flyer', 'brochure', 'promo', 'campaign', 'ad'] },
  { id: 'business_cards', label: 'Business Cards', kind: 'image', keywords: ['business card', 'contact card'] },
  { id: 'receipts_invoices', label: 'Receipts Or Invoices', kind: 'image', keywords: ['receipt', 'invoice', 'bill'] },
];

const BUSINESS_SIGNAL_KEYWORDS = [...new Set(CATEGORY_RULES.flatMap((rule) => rule.keywords))];

function nowIso(): string {
  return new Date().toISOString();
}

function shortLabelFromPath(folderPath: string): string {
  const base = basename(folderPath);
  return base || folderPath;
}

function approvedSetupHome(): string {
  const override = (process.env.SOLOMON_SMOKE_APPROVED_ROOT ?? '').trim();
  if (override) {
    return resolve(override);
  }
  return resolve(homedir());
}

function normalizeFolder(folderPath: string): string {
  if (!folderPath || typeof folderPath !== 'string') {
    throw new Error('FAIL_CLOSED: Approved folder paths must be non-empty strings.');
  }
  if (!isAbsolute(folderPath)) {
    throw new Error('FAIL_CLOSED: Approved folder paths must be absolute.');
  }
  const resolved = resolve(folderPath);
  const home = approvedSetupHome();
  if (!existsSync(resolved)) {
    throw new Error(`FAIL_CLOSED: Approved folder does not exist: ${resolved}`);
  }
  if (resolved === parse(resolved).root || resolved === home) {
    throw new Error('FAIL_CLOSED: Broad root-level folder scans are not allowed.');
  }
  return resolved;
}

function buildSuggestedFolders(): MerchantSetupSuggestedFolder[] {
  const home = approvedSetupHome();
  const candidates = [
    { id: 'desktop', label: 'Desktop', description: 'Common place for quick exports and business files.', path: resolve(home, 'Desktop') },
    { id: 'documents', label: 'Documents', description: 'Common place for policies, SOPs, and saved reports.', path: resolve(home, 'Documents') },
    { id: 'downloads', label: 'Downloads', description: 'Common place for invoices, exports, and downloaded reports.', path: resolve(home, 'Downloads') },
  ];

  return candidates
    .filter((candidate) => existsSync(candidate.path))
    .map((candidate) => ({ ...candidate, isDefault: true }));
}

function determineKind(extension: string): DiscoveryKind | null {
  if (SUPPORTED_DOCUMENT_TYPES.includes(extension)) return 'document';
  if (SUPPORTED_IMAGE_TYPES.includes(extension)) return 'image';
  return null;
}

function normalizeMatchText(value: string): string {
  return value.toLowerCase().replace(/[_\-]+/g, ' ').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function keywordMatches(haystack: string, keyword: string): boolean {
  const normalizedKeyword = normalizeMatchText(keyword);
  if (!normalizedKeyword) return false;
  const boundarySafe = normalizedKeyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(^|\\b)${boundarySafe}(\\b|$)`, 'i').test(haystack);
}

function countKeywordMatches(haystack: string, keywords: string[]): number {
  return keywords.reduce((count, keyword) => count + (keywordMatches(haystack, keyword) ? 1 : 0), 0);
}

function shouldSkipDirectory(entryName: string): boolean {
  return EXCLUDED_DIRECTORY_NAMES.has(entryName.trim().toLowerCase());
}

function shouldSkipFileName(fileName: string): boolean {
  const normalized = fileName.trim().toLowerCase();
  if (EXCLUDED_FILE_NAMES.has(normalized)) return true;
  return EXCLUDED_FILE_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

function looksLikeSolomonInternal(fullPath: string, relativePath: string): boolean {
  const normalizedFull = fullPath.toLowerCase().replace(/\\/g, '/');
  const normalizedRelative = relativePath.toLowerCase().replace(/\\/g, '/');
  const hasRepoName = SOLOMON_REPO_NAME_MARKERS.some((marker) => normalizedFull.includes(marker));
  if (!hasRepoName) return false;
  return SOLOMON_INTERNAL_SEGMENTS.some((marker) => normalizedRelative.includes(marker) || normalizedFull.includes(marker));
}

function isPlausibleMerchantMaterial(
  kind: DiscoveryKind,
  sourcePath: string,
  relativePath: string,
  fileName: string,
  snippet: string | null,
): boolean {
  if (shouldSkipFileName(fileName)) return false;
  if (looksLikeSolomonInternal(sourcePath, relativePath)) return false;

  const normalizedHaystack = normalizeMatchText(`${fileName} ${relativePath} ${snippet ?? ''}`);
  const businessSignals = countKeywordMatches(normalizedHaystack, BUSINESS_SIGNAL_KEYWORDS);
  const devSignals = countKeywordMatches(normalizedHaystack, DEV_NOISE_KEYWORDS);

  if (devSignals > 0 && businessSignals === 0) {
    return false;
  }

  if (businessSignals > 0) {
    return true;
  }

  return kind === 'document'
    ? keywordMatches(normalizedHaystack, 'report') || keywordMatches(normalizedHaystack, 'export') || keywordMatches(normalizedHaystack, 'budget')
    : false;
}

function mimeTypeFor(extension: string): string | null {
  const lookup: Record<string, string> = {
    pdf: 'application/pdf',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    txt: 'text/plain',
    csv: 'text/csv',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    json: 'application/json',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
  };
  return lookup[extension] ?? null;
}

function collectFiles(folderPath: string, files: string[], depth = 0): void {
  if (depth > MAX_DEPTH || files.length >= MAX_FILES) return;
  const entries = readdirSync(folderPath, { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name));

  for (const entry of entries) {
    if (files.length >= MAX_FILES) return;
    const fullPath = resolve(folderPath, entry.name);
    if (entry.isDirectory()) {
      if (shouldSkipDirectory(entry.name)) continue;
      collectFiles(fullPath, files, depth + 1);
      continue;
    }
    if (!entry.isFile()) continue;
    if (shouldSkipFileName(entry.name)) continue;
    files.push(fullPath);
  }
}

function readTextSnippet(sourcePath: string, extension: string): string | null {
  if (!['txt', 'csv', 'json'].includes(extension)) return null;
  const raw = readFileSync(sourcePath, { encoding: 'utf8' }).slice(0, MAX_TEXT_BYTES).trim();
  if (!raw) return null;
  if (extension === 'json') {
    try {
      const parsed = JSON.parse(raw);
      return canonicalJson(parsed).slice(0, 360);
    } catch {
      return raw.slice(0, 360);
    }
  }
  return raw.replace(/\s+/g, ' ').slice(0, 360);
}

function readImagePreview(sourcePath: string, extension: string, sizeBytes: number): string | null {
  if (sizeBytes > MAX_IMAGE_PREVIEW_BYTES) return null;
  const mimeType = mimeTypeFor(extension);
  if (!mimeType?.startsWith('image/')) return null;
  const buffer = readFileSync(sourcePath);
  return `data:${mimeType};base64,${buffer.toString('base64')}`;
}

function confidenceFromScore(score: number): {
  confidence: 'high' | 'medium' | 'low';
  framing: string;
} {
  if (score >= 6) {
    return { confidence: 'high', framing: 'High confidence from repeated file and folder signals.' };
  }
  if (score >= 3) {
    return { confidence: 'medium', framing: 'Medium confidence from matching folder or file naming signals.' };
  }
  return { confidence: 'low', framing: 'Low confidence. I am grouping this conservatively from limited signals.' };
}

function classifyCandidate(kind: DiscoveryKind, fileName: string, relativePath: string, snippet: string | null): {
  categoryId: string;
  categoryLabel: string;
  confidence: 'high' | 'medium' | 'low';
  confidenceFraming: string;
  reasonPlain: string;
} {
  const haystack = normalizeMatchText(`${fileName} ${relativePath} ${snippet ?? ''}`);
  let best: CategoryRule | null = null;
  let bestScore = 0;
  let bestKeyword = '';

  for (const rule of CATEGORY_RULES.filter((entry) => entry.kind === kind)) {
    let score = 0;
    let matched = '';
    for (const keyword of rule.keywords) {
      if (!keywordMatches(haystack, keyword)) continue;
      score += snippet && snippet.toLowerCase().includes(keyword) ? 3 : 2;
      if (!matched) matched = keyword;
    }
    if (score > bestScore || (score === bestScore && best && rule.label.localeCompare(best.label) < 0)) {
      best = rule;
      bestScore = score;
      bestKeyword = matched;
    }
  }

  if (!best) {
    return kind === 'image'
      ? {
        categoryId: 'general_business_images',
        categoryLabel: 'General Business Images',
        confidence: 'low',
        confidenceFraming: 'Low confidence. I am storing this as a general business image.',
        reasonPlain: 'No strong image-category signal was found, so Solomon kept this in a general business image group.',
      }
      : {
        categoryId: 'general_business_material',
        categoryLabel: 'General Business Materials',
        confidence: 'low',
        confidenceFraming: 'Low confidence. I am storing this as a general business material.',
        reasonPlain: 'No strong document-category signal was found, so Solomon kept this in a general business material group.',
      };
  }

  const confidence = confidenceFromScore(bestScore);
  return {
    categoryId: best.id,
    categoryLabel: best.label,
    confidence: confidence.confidence,
    confidenceFraming: confidence.framing,
    reasonPlain: bestKeyword
      ? `Matched the "${best.label}" group because the file or folder includes "${bestKeyword}".`
      : `Matched the "${best.label}" group from deterministic business-file heuristics.`,
  };
}

function makeFileId(folderPath: string, filePath: string, sizeBytes: number, modifiedAt: number): string {
  return `msf_${sha256({ folderPath, filePath, sizeBytes, modifiedAt }).slice(0, 20)}`;
}

function makeContentHash(sourcePath: string): string {
  const hash = createHash('sha256');
  hash.update(readFileSync(sourcePath));
  return hash.digest('hex');
}

function makeSessionId(mode: MerchantSetupAccelerationMode, folders: MerchantSetupSuggestedFolder[], fileIds: string[]): string {
  return `mss_${sha256({
    mode,
    folders: folders.map((folder) => folder.path),
    fileIds,
  }).slice(0, 24)}`;
}

function normalizeSelectedFolders(folders: Array<{ path: string; label?: string; description?: string; isDefault?: boolean }>): MerchantSetupSuggestedFolder[] {
  if (!Array.isArray(folders) || folders.length === 0) {
    throw new Error('FAIL_CLOSED: At least one approved folder is required.');
  }
  if (folders.length > MAX_FOLDERS) {
    throw new Error(`FAIL_CLOSED: No more than ${MAX_FOLDERS} approved folders may be scanned at once.`);
  }

  const deduped = new Map<string, MerchantSetupSuggestedFolder>();
  for (const folder of folders) {
    const path = normalizeFolder(folder.path);
    deduped.set(path.toLowerCase(), {
      id: sha256(path).slice(0, 12),
      label: folder.label?.trim() || shortLabelFromPath(path),
      description: folder.description?.trim() || 'Merchant-approved folder for setup acceleration.',
      path,
      isDefault: Boolean(folder.isDefault),
    });
  }

  return [...deduped.values()].sort((left, right) => left.label.localeCompare(right.label));
}

function buildDiscoveryCandidate(
  folder: MerchantSetupSuggestedFolder,
  sourcePath: string,
): DiscoveryCandidateInternal | null {
  const stat = statSync(sourcePath);
  const extension = extname(sourcePath).slice(1).toLowerCase();
  const kind = determineKind(extension);
  if (!kind) return null;
  const snippet = readTextSnippet(sourcePath, extension);
  const relativePath = relative(folder.path, sourcePath).split(sep).join('/');
  if (!isPlausibleMerchantMaterial(kind, sourcePath, relativePath, basename(sourcePath), snippet)) {
    return null;
  }
  const classification = classifyCandidate(kind, basename(sourcePath), relativePath, snippet);
  const previewDataUrl = kind === 'image'
    ? readImagePreview(sourcePath, extension, stat.size)
    : null;

  return {
    id: makeFileId(folder.path, sourcePath, stat.size, stat.mtimeMs),
    kind,
    fileName: basename(sourcePath),
    fileType: extension,
    folderLabel: folder.label,
    relativePath,
    sizeBytes: stat.size,
    categoryId: classification.categoryId,
    categoryLabel: classification.categoryLabel,
    confidence: classification.confidence,
    confidenceFraming: classification.confidenceFraming,
    reasonPlain: classification.reasonPlain,
    analysisMode: snippet ? 'content_and_path' : 'path_only',
    snippetPlain: snippet,
    previewDataUrl,
    sourcePath,
    contentHash: makeContentHash(sourcePath),
    mimeType: mimeTypeFor(extension),
  };
}

function limitationsPlain(candidates: DiscoveryCandidateInternal[]): string {
  const pathOnlyDocumentTypes = [...new Set(
    candidates
      .filter((candidate) => candidate.analysisMode === 'path_only' && candidate.kind === 'document')
      .map((candidate) => candidate.fileType),
  )];

  if (pathOnlyDocumentTypes.length > 0) {
    return `PDF, DOCX, and XLSX files are indexed from safe file and folder signals in this build. I do not claim deep text extraction or OCR for those files here.`;
  }
  return 'I am using only supported local parsing paths and approved file metadata in this setup flow.';
}

function toGroups(candidates: DiscoveryCandidateInternal[]): MerchantDiscoveryGroup[] {
  const grouped = new Map<string, MerchantDiscoveryGroup>();
  for (const candidate of candidates) {
    const key = `${candidate.kind}:${candidate.categoryId}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        id: key,
        kind: candidate.kind,
        label: candidate.categoryLabel,
        confidenceFraming: candidate.confidenceFraming,
        fileCount: 0,
        files: [],
      });
    }
    const current = grouped.get(key)!;
    current.fileCount += 1;
    current.files.push(candidate);
  }

  return [...grouped.values()]
    .map((group) => ({
      ...group,
      files: group.files.sort((left, right) => left.relativePath.localeCompare(right.relativePath)),
      confidenceFraming: group.files.some((file) => file.confidence === 'high')
        ? 'This group has at least one high-confidence match.'
        : group.files.some((file) => file.confidence === 'medium')
          ? 'This group is based on medium-confidence setup signals.'
          : 'This group uses conservative low-confidence file and folder signals.',
    }))
    .sort((left, right) => left.label.localeCompare(right.label));
}

function ingestAssetContext(tenantIdInput: string, candidate: DiscoveryCandidateInternal): void {
  const tenantId = normalizeTenantId(tenantIdInput);
  const record = {
    fileName: candidate.fileName,
    fileType: candidate.fileType,
    folderLabel: candidate.folderLabel,
    relativePath: candidate.relativePath,
    categoryId: candidate.categoryId,
    categoryLabel: candidate.categoryLabel,
    confidence: candidate.confidence,
    analysisMode: candidate.analysisMode,
    snippet: candidate.snippetPlain ?? null,
    importedAt: nowIso(),
  };

  ingestPersonalData({
    tenantId,
    subjectUserId: MERCHANT_SUBJECT_ID,
    sourceLabel: candidate.kind === 'image' ? 'merchant_image_asset' : 'merchant_document_asset',
    schemaName: candidate.kind === 'image' ? 'merchant_image_asset' : 'merchant_document_asset',
    format: 'json',
    payload: { records: [record] },
  });
}

export function buildMerchantDependencySummary(): MerchantDependencySummary {
  return {
    postgresRequired: false,
    runtimeStorage: 'Packaged Solomon uses its managed local SQLite runtime plus governed local asset storage.',
    guidancePlain: 'No extra PostgreSQL install is required for packaged merchant use.',
    cleanMachineAssumptionPlain: 'A clean packaged install still needs normal file-system access for the approved-folder scan and its local runtime home.',
  };
}

export function buildMerchantSetupAccelerationBootstrap(tenantIdInput: string): MerchantSetupAccelerationBootstrap {
  const tenantId = normalizeTenantId(tenantIdInput);
  return {
    suggestedFolders: buildSuggestedFolders(),
    dependencySummary: buildMerchantDependencySummary(),
    assetSummary: getMerchantAssetSummary(tenantId),
    supportedDocumentTypes: [...SUPPORTED_DOCUMENT_TYPES],
    supportedImageTypes: [...SUPPORTED_IMAGE_TYPES],
    nextStepPlain: 'Choose basic setup, approved-folder auto configure, business images, or both. Nothing is imported until you approve it.',
  };
}

export function discoverMerchantSetupMaterials(input: {
  tenantId: string;
  mode: MerchantSetupAccelerationMode;
  folders: Array<{ path: string; label?: string; description?: string; isDefault?: boolean }>;
}): MerchantSetupAccelerationDiscovery {
  const tenantId = normalizeTenantId(input.tenantId);
  const mode = input.mode;
  if (!['documents', 'images', 'both'].includes(mode)) {
    throw new Error('FAIL_CLOSED: Unsupported setup acceleration mode.');
  }

  const folders = normalizeSelectedFolders(input.folders);
  const allFiles: string[] = [];
  for (const folder of folders) {
    collectFiles(folder.path, allFiles, 0);
  }

  const ignoredFileTypes = new Set<string>();
  const candidates: DiscoveryCandidateInternal[] = [];
  for (const filePath of [...new Set(allFiles)].sort((left, right) => left.localeCompare(right))) {
    const folder = folders.find((candidateFolder) => filePath.startsWith(candidateFolder.path + sep) || filePath === candidateFolder.path);
    if (!folder) continue;
    const extension = extname(filePath).slice(1).toLowerCase();
    const kind = determineKind(extension);
    if (!kind) {
      if (extension) ignoredFileTypes.add(extension);
      continue;
    }
    if (mode === 'documents' && kind !== 'document') continue;
    if (mode === 'images' && kind !== 'image') continue;
    const candidate = buildDiscoveryCandidate(folder, filePath);
    if (candidate) {
      candidates.push(candidate);
    }
  }

  const sessionId = makeSessionId(mode, folders, candidates.map((candidate) => candidate.id));
  const session: DiscoverySession = {
    sessionId,
    tenantId,
    mode,
    createdAt: nowIso(),
    folders,
    candidates,
  };
  setDiscoverySession(session);

  appendMerchantSetupEvent(tenantId, sessionId, 'discovered', {
    mode,
    folders: folders.map((folder) => ({ label: folder.label, path: folder.path })),
    candidateCount: candidates.length,
    ignoredFileTypes: [...ignoredFileTypes].sort(),
  });

  logger.audit('merchant-setup', 'Approved folders scanned for merchant setup acceleration', {
    sessionId,
    mode,
    folderCount: folders.length,
    candidateCount: candidates.length,
  });

  return {
    sessionId,
    mode,
    groups: toGroups(candidates),
    ignoredFileTypes: [...ignoredFileTypes].sort(),
    ignoredCount: [...ignoredFileTypes].length,
    approvalRequired: true,
    analysisLimitationsPlain: limitationsPlain(candidates),
    reviewSummaryPlain: candidates.length > 0
      ? `Solomon grouped ${candidates.length} approved files for review. Nothing has been imported yet.`
      : 'No supported files were found in the approved folders.',
    nextStepPlain: candidates.length > 0
      ? 'Review the groups, uncheck anything you do not want, and approve the files you want Solomon to import.'
      : 'You can pick a different folder set or continue with basic setup.',
  };
}

export function approveMerchantSetupMaterials(input: {
  tenantId: string;
  sessionId: string;
  approvedFileIds: string[];
}): MerchantSetupAccelerationImportResult {
  const tenantId = normalizeTenantId(input.tenantId);
  const session = getDiscoverySession(tenantId, input.sessionId);
  if (!session) {
    throw new Error('FAIL_CLOSED: Merchant setup discovery session is missing or expired.');
  }
  const profile = getMerchantProfile();
  if (!merchantProfileReady(profile)) {
    throw new Error('FAIL_CLOSED: Business onboarding must be saved before setup acceleration can be approved.');
  }
  const approvedSet = new Set((input.approvedFileIds ?? []).map((value) => value.trim()).filter(Boolean));
  if (approvedSet.size === 0) {
    throw new Error('FAIL_CLOSED: At least one discovered file must be approved before import can continue.');
  }

  const approvedCandidates = session.candidates.filter((candidate) => approvedSet.has(candidate.id));
  if (approvedCandidates.length === 0) {
    throw new Error('FAIL_CLOSED: Approved file selection does not match the discovery session.');
  }

  const stored = storeMerchantAssets(tenantId, approvedCandidates.map((candidate): MerchantAssetInput => ({
    contentHash: candidate.contentHash,
    assetKind: candidate.kind,
    categoryId: candidate.categoryId,
    categoryLabel: candidate.categoryLabel,
    fileName: candidate.fileName,
    relativePath: candidate.relativePath,
    originalFolderLabel: candidate.folderLabel,
    fileType: candidate.fileType,
    mimeType: candidate.mimeType,
    sizeBytes: candidate.sizeBytes,
    sourcePath: candidate.sourcePath,
    snippetText: candidate.snippetPlain ?? null,
    metadata: {
      confidence: candidate.confidence,
      confidenceFraming: candidate.confidenceFraming,
      reasonPlain: candidate.reasonPlain,
      analysisMode: candidate.analysisMode,
      sessionId: session.sessionId,
    },
  })));

  const storedHashes = new Set(stored.storedContentHashes);
  for (const candidate of approvedCandidates) {
    if (!storedHashes.has(candidate.contentHash)) continue;
    ingestAssetContext(tenantId, candidate);
  }

  appendMerchantSetupEvent(tenantId, session.sessionId, 'approved', {
    approvedFileIds: [...approvedSet].sort(),
    importedDocuments: stored.importedDocuments,
    importedImages: stored.importedImages,
    skippedDuplicates: stored.skippedDuplicates,
  });

  completeSetupAcceleration();
  const assetSummary = getMerchantAssetSummary(tenantId);
  deleteDiscoverySession(tenantId, session.sessionId);

  return {
    importedDocuments: stored.importedDocuments,
    importedImages: stored.importedImages,
    skippedDuplicates: stored.skippedDuplicates,
    assetSummary,
    message: `Solomon imported ${stored.importedDocuments} documents and ${stored.importedImages} images from your approved folders.`,
  };
}

export function skipMerchantSetupAcceleration(tenantIdInput: string, reason: 'basic' | 'no-files' = 'basic'): {
  firstRunState: ReturnType<typeof getFirstRunState>;
  message: string;
} {
  const tenantId = normalizeTenantId(tenantIdInput);
  const profile = getMerchantProfile();
  if (!merchantProfileReady(profile)) {
    throw new Error('FAIL_CLOSED: Business onboarding must be saved before setup acceleration can be skipped.');
  }
  appendMerchantSetupEvent(tenantId, 'merchant-setup-skip', 'skipped', { reason });
  const firstRunState = completeSetupAcceleration();
  return {
    firstRunState,
    message: 'Setup acceleration was skipped. I am ready for the merchant dashboard.',
  };
}

