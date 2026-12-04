#!/usr/bin/env node
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const configuredDataRoot = process.env.SOLOMON_DATA_DIR ? resolve(process.env.SOLOMON_DATA_DIR) : null;
const dataRoot = configuredDataRoot || (existsSync(join(root,'server','data','sqlite','solomon.db')) ? join(root,'server','data') : join(root,'data'));
const databasePath = join(dataRoot, 'sqlite', 'solomon.db');
const tenantId = String(process.argv[2] || 'primary').trim();
const requestedOutput = process.argv[3] || join(dataRoot, 'exports', 'soup', 'capability-receipts.jsonl');
const outputPath = isAbsolute(requestedOutput) ? requestedOutput : resolve(root, requestedOutput);
if (!/^[a-zA-Z0-9_-]{1,80}$/.test(tenantId)) throw new Error('INVALID_TENANT_ID');
if (!existsSync(databasePath)) throw new Error(`SOLOMON_DATABASE_NOT_FOUND:${databasePath}`);

const db = new DatabaseSync(databasePath, { readOnly:true });
const rows = db.prepare(`SELECT id, operationId, state, requestDigest, responseDigest, httpStatus,
  externalActionTaken, externalActionStatus, createdAt, updatedAt
  FROM capability_skill_invocations WHERE tenantId=? ORDER BY createdAt DESC LIMIT 1000`).all(tenantId);
db.close();
const records = rows.map((row) => ({
  prompt: `Audit connector attempt ${String(row.id)} for operation ${String(row.operationId)}.`,
  expected: `state=${String(row.state)}; operation=${String(row.operationId)}; http=${row.httpStatus ?? 'unknown'}`,
  category: 'solomon-capability-receipt', scoring: 'contains',
  source: 'Solomon governed capability ledger',
  metadata: {
    schemaVersion: 'solomon-soup-receipt-v1', tenantId, receiptId:String(row.id),
    requestDigest:String(row.requestDigest), responseDigest:row.responseDigest ? String(row.responseDigest) : null,
    externalActionTaken:Boolean(row.externalActionTaken), externalActionStatus:String(row.externalActionStatus),
    createdAt:String(row.createdAt), updatedAt:String(row.updatedAt),
    bodyIncluded:false, credentialIncluded:false, trainingEligible:false,
  },
}));
mkdirSync(dirname(outputPath), { recursive:true });
writeFileSync(outputPath, records.map(record=>JSON.stringify(record)).join('\n') + (records.length?'\n':''), { mode:0o600 });
console.log(JSON.stringify({ok:true,outputPath,records:records.length,trainingEligible:false,secretsExported:false}));
