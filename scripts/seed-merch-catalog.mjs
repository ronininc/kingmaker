#!/usr/bin/env node
// scripts/seed-merch-catalog.mjs — create the merch launch set (lib/merch-catalog.mjs) as DRAFT
// product records in a real office store. Usage:
//   node scripts/seed-merch-catalog.mjs <office-store-dir>
// The catalog root is the store's marketplace/ folder (the one representation every stage
// reads). Records that already exist are skipped and named, never duplicated. Creating records
// publishes nothing and orders nothing: listings stay drafts until the gated stages run.
import { join } from 'node:path';
import { seedMerchCatalog } from '../lib/merch.mjs';

const storeDir = process.argv[2];
if (!storeDir) {
  console.error('usage: node scripts/seed-merch-catalog.mjs <office-store-dir>');
  process.exit(2);
}
const root = join(storeDir, 'marketplace');
const { created, skipped } = seedMerchCatalog(root);
console.log(JSON.stringify({ root, created, skipped }, null, 2));
