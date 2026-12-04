#!/usr/bin/env tsx
/**
 * Seeds the database with demo tenants and sample data.
 * Run before first demo: cd server && npm run seed
 */
import 'dotenv/config';
import { initDb } from '../src/storage/db.js';
import { createTenant } from '../src/storage/tenants.js';

initDb();

const tenants = [
  { id: 'demo',           name: 'Demo Tenant',            mode: 'standard' as const },
  { id: 'meeting',        name: 'Meeting Tenant',          mode: 'standard' as const },
  { id: 'strict-demo',    name: 'Strict Demo Tenant',      mode: 'strict'   as const },
  { id: 'restricted-demo',name: 'Restricted Demo Tenant',  mode: 'restricted' as const },
];

for (const t of tenants) {
  createTenant(t.id, t.name, t.mode);
  console.log(`  ✓ Tenant: ${t.id} (${t.mode})`);
}

console.log('\n  Database seeded.\n  Start server: npm run dev\n');
