#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { initDb } from '../../server/src/storage/db.js';
import {
  getFileCatalogEntry,
  insertFileCatalog,
  updateFileCatalogStatus,
} from '../../server/src/storage/file-catalog.js';

initDb();

const suffix = `${Date.now()}-${process.pid}`;
const ownerTenant = `file-owner-${suffix}`;
const otherTenant = `file-other-${suffix}`;
const fileId = `file-${suffix}`;
const uploadedAt = new Date().toISOString();

insertFileCatalog({
  id: fileId,
  tenantId: ownerTenant,
  userId: 'owner-user',
  filename: 'tenant-private.txt',
  storedPath: '/not-used/tenant-private.txt',
  extension: '.txt',
  mimeType: 'text/plain',
  sizeBytes: 14,
  sha256: `sha-${suffix}`,
  uploadedAt,
  updatedAt: uploadedAt,
  ingestionStatus: 'EXTRACTED',
  extractedText: 'private record',
  extractedSummary: 'Private tenant record',
  parseNotes: null,
  parserVersion: 'v1-owner',
  structuredMetadata: null,
});

assert.equal(getFileCatalogEntry(otherTenant, fileId), null, 'another tenant cannot read the file record');

updateFileCatalogStatus(
  otherTenant,
  fileId,
  'FAILED',
  null,
  null,
  'cross-tenant mutation attempt',
  'v0-other-tenant',
  null,
);

const ownerRecord = getFileCatalogEntry(ownerTenant, fileId);
assert.ok(ownerRecord, 'the owning tenant can read its file record');
assert.equal(ownerRecord.ingestionStatus, 'EXTRACTED', 'another tenant cannot change ingestion status');
assert.equal(ownerRecord.parserVersion, 'v1-owner', 'another tenant cannot replace parser metadata');

console.log('FILE CATALOG TENANCY: 3/3 PASSED');
