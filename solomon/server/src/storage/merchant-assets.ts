import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { MerchantAssetSummary } from '../../../contracts/types.js';
import { getGovernanceStorage } from './db.js';
import { canonicalJson } from '../utils/canonical-json.js';
import { generateId } from '../utils/ids.js';
import { chainedHash, GENESIS_HASH } from '../utils/hashing.js';
import { logger } from '../utils/logging.js';
import { getMerchantAssetsDir } from '../utils/runtime-paths.js';
import { normalizeTenantId } from '../runtime/tenant-context.js';

export interface MerchantAssetInput {
  contentHash: string;
  assetKind: 'document' | 'image';
  categoryId: string;
  categoryLabel: string;
  fileName: string;
  relativePath: string;
  originalFolderLabel: string;
  fileType: string;
  mimeType: string | null;
  sizeBytes: number;
  sourcePath: string;
  snippetText?: string | null;
  metadata: Record<string, unknown>;
}

const MERCHANT_SUBJECT_ID = 'merchant-runtime';

interface MerchantAssetRow {
  id: string;
  contentHash: string;
  assetKind: 'document' | 'image';
  categoryId: string;
  categoryLabel: string;
  fileName: string;
  relativePath: string;
  originalFolderLabel: string;
  fileType: string;
  mimeType: string | null;
  sizeBytes: number;
  storagePath: string;
  snippetText: string | null;
  metadataJson: string;
  createdAt: string;
  updatedAt: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function storageSubdir(kind: 'document' | 'image'): string {
  const dir = join(getMerchantAssetsDir(), kind === 'image' ? 'images' : 'documents');
  mkdirSync(dir, { recursive: true });
  return dir;
}

function safeExtension(fileName: string, fileType: string): string {
  const ext = extname(fileName).toLowerCase();
  if (ext) return ext;
  return fileType ? `.${fileType.toLowerCase()}` : '';
}

function lastMerchantSetupHash(db: DatabaseSync, tenantId: string): string {
  const row = db.prepare(`
    SELECT hash
    FROM merchant_setup_events
    WHERE tenantId = ?
    ORDER BY timestamp DESC, id DESC
    LIMIT 1
  `).get(tenantId) as { hash: string } | undefined;
  return row?.hash ?? GENESIS_HASH;
}

export function appendMerchantSetupEvent(
  tenantIdInput: string,
  sessionId: string,
  eventType: string,
  payload: Record<string, unknown>,
): void {
  const tenantId = normalizeTenantId(tenantIdInput);
  const timestamp = nowIso();
  getGovernanceStorage().transaction('appendMerchantSetupEvent', (db) => {
    const previousHash = lastMerchantSetupHash(db, tenantId);
    const id = generateId('msaevt');
    const eventPayload = {
      id,
      tenantId,
      sessionId,
      eventType,
      payload,
      timestamp,
    };
    const hash = chainedHash(previousHash, eventPayload);
    db.prepare(`
      INSERT INTO merchant_setup_events (
        id,
        tenantId,
        sessionId,
        eventType,
        payloadJson,
        timestamp,
        hash,
        previousHash
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      tenantId,
      sessionId,
      eventType,
      canonicalJson(payload),
      timestamp,
      hash,
      previousHash,
    );
  });
}

export function storeMerchantAssets(tenantIdInput: string, inputs: MerchantAssetInput[]): {
  importedDocuments: number;
  importedImages: number;
  skippedDuplicates: number;
  storedContentHashes: string[];
} {
  const tenantId = normalizeTenantId(tenantIdInput);
  if (inputs.length === 0) {
    return {
      importedDocuments: 0,
      importedImages: 0,
      skippedDuplicates: 0,
      storedContentHashes: [],
    };
  }

  let importedDocuments = 0;
  let importedImages = 0;
  let skippedDuplicates = 0;
  const storedContentHashes: string[] = [];
  const timestamp = nowIso();

  getGovernanceStorage().transaction('storeMerchantAssets', (db) => {
    const existing = db.prepare(`
      SELECT contentHash
      FROM merchant_assets
      WHERE tenantId = ? AND contentHash = ?
      LIMIT 1
    `);
    const insert = db.prepare(`
      INSERT INTO merchant_assets (
        id,
        tenantId,
        contentHash,
        assetKind,
        categoryId,
        categoryLabel,
        fileName,
        relativePath,
        originalFolderLabel,
        fileType,
        mimeType,
        sizeBytes,
        storagePath,
        snippetText,
        metadataJson,
        createdAt,
        updatedAt
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const input of inputs) {
      const alreadyStored = existing.get(tenantId, input.contentHash) as { contentHash: string } | undefined;
      if (alreadyStored) {
        skippedDuplicates += 1;
        continue;
      }

      const extension = safeExtension(input.fileName, input.fileType);
      const targetDir = storageSubdir(input.assetKind);
      const targetName = `${input.contentHash}${extension}`;
      const targetPath = join(targetDir, targetName);
      if (!existsSync(targetPath)) {
        copyFileSync(input.sourcePath, targetPath);
      }

      insert.run(
        generateId('masset'),
        tenantId,
        input.contentHash,
        input.assetKind,
        input.categoryId,
        input.categoryLabel,
        input.fileName,
        input.relativePath,
        input.originalFolderLabel,
        input.fileType,
        input.mimeType,
        input.sizeBytes,
        targetPath,
        input.snippetText ?? null,
        canonicalJson(input.metadata),
        timestamp,
        timestamp,
      );
      storedContentHashes.push(input.contentHash);

      if (input.assetKind === 'image') {
        importedImages += 1;
      } else {
        importedDocuments += 1;
      }
    }
  });

  logger.audit('merchant-assets', 'Merchant assets stored', {
    tenantId,
    importedDocuments,
    importedImages,
    skippedDuplicates,
  });

  return { importedDocuments, importedImages, skippedDuplicates, storedContentHashes };
}

export function getMerchantAssetSummary(tenantIdInput: string): MerchantAssetSummary {
  const tenantId = normalizeTenantId(tenantIdInput);
  return getGovernanceStorage().read('getMerchantAssetSummary', (db) => {
    const rows = db.prepare(`
      SELECT categoryId, categoryLabel, assetKind, COUNT(*) AS total
      FROM merchant_assets
      WHERE tenantId = ?
      GROUP BY categoryId, categoryLabel, assetKind
      ORDER BY total DESC, categoryLabel ASC
    `).all(tenantId) as Array<{ categoryId: string; categoryLabel: string; assetKind: string; total: number }>;

    const totals = db.prepare(`
      SELECT
        COUNT(*) AS totalAssets,
        SUM(CASE WHEN assetKind = 'document' THEN 1 ELSE 0 END) AS totalDocuments,
        SUM(CASE WHEN assetKind = 'image' THEN 1 ELSE 0 END) AS totalImages,
        MAX(createdAt) AS lastImportedAt
      FROM merchant_assets
      WHERE tenantId = ?
    `).get(tenantId) as {
      totalAssets: number | null;
      totalDocuments: number | null;
      totalImages: number | null;
      lastImportedAt: string | null;
    };

    const totalAssets = totals.totalAssets ?? 0;
    const totalDocuments = totals.totalDocuments ?? 0;
    const totalImages = totals.totalImages ?? 0;

    return {
      totalAssets,
      totalDocuments,
      totalImages,
      categoryCounts: rows.map((row) => ({
        categoryId: row.categoryId,
        label: row.categoryLabel,
        count: Number(row.total),
      })),
      lastImportedAt: totals.lastImportedAt ?? null,
      summaryPlain: totalAssets > 0
        ? `I have ${totalDocuments} approved documents and ${totalImages} approved images saved for merchant setup.`
        : 'No approved setup materials have been imported yet.',
    };
  });
}

export function resetMerchantAssetState(tenantIdInput: string): void {
  const tenantId = normalizeTenantId(tenantIdInput);
  getGovernanceStorage().transaction('resetMerchantAssetState', (db) => {
    db.prepare('DELETE FROM merchant_assets WHERE tenantId = ?').run(tenantId);
    db.prepare('DELETE FROM merchant_setup_events WHERE tenantId = ?').run(tenantId);
    db.prepare(`
      DELETE FROM personal_data_records
      WHERE tenantId = ?
        AND subjectUserId = ?
        AND sourceLabel IN ('merchant_document_asset', 'merchant_image_asset')
    `).run(tenantId, MERCHANT_SUBJECT_ID);
  });

  logger.audit('merchant-assets', 'Merchant setup asset state reset', {
    tenantId,
    subjectUserId: MERCHANT_SUBJECT_ID,
  });
}

