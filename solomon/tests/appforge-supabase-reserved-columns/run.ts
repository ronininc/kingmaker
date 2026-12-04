#!/usr/bin/env tsx
/**
 * APPFORGE SUPABASE RESERVED COLUMNS (Codex 3827697489)
 *
 * renderSupabaseMigrations always declares the system columns id / owner_id / created_at, then appended
 * EVERY spec field — so a valid spec whose field slugs to one of those emitted a DUPLICATE PostgreSQL
 * column and the bundled 0001_init.sql failed on `supabase db push`. The fix mirrors the standalone Python
 * generator (baas_supabase.py): skip a spec field that slugs to id/created_at (the system column IS that
 * field), and deterministically rename any other reserved collision (e.g. owner_id → owner_id_1).
 *
 *   ARC-01  no duplicate column names in the generated CREATE TABLE
 *   ARC-02  a spec field slugging to `id` / `created_at` is skipped (system column covers it)
 *   ARC-03  a spec field slugging to `owner_id` is renamed owner_id_1 (kept, not dropped, not duplicated)
 *   ARC-04  ordinary fields are unaffected
 *
 * GATE SENSITIVITY: revert to `cols.push('"'+fld.slug+'" …')` for every field and ARC-01/02/03 flip
 * (duplicate id/owner_id/created_at columns reappear).
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/appforge-supabase-reserved-columns/run.ts
 */
import assert from 'node:assert/strict';
import { renderSupabaseMigrations } from '../../server/src/apps/appforge/adapters.js';

// Field names chosen so their slugs collide with the system columns: "id"→id, "owner id"→owner_id,
// "created at"→created_at, plus an ordinary field.
const spec = {
  name: 'Reserved Columns App',
  entities: [{
    name: 'Ticket',
    fields: [
      { name: 'id', type: 'string' },
      { name: 'owner id', type: 'string' },
      { name: 'created at', type: 'date' },
      { name: 'title', type: 'string', required: true },
    ],
  }],
} as unknown as Parameters<typeof renderSupabaseMigrations>[0];

// Pull the column identifiers out of the `create table "ticket" ( … )` block.
function tableColumns(sql: string): string[] {
  const m = sql.match(/create table if not exists "ticket" \(([\s\S]*?)\n\);/i);
  assert.ok(m, 'the ticket table must be present in the migration');
  return m![1].split('\n').map((line) => {
    const t = line.trim();
    const id = t.match(/^"([^"]+)"/) ?? t.match(/^([a-z0-9_]+)\b/i);
    return id ? id[1] : '';
  }).filter(Boolean);
}

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void { assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`); console.log(`PASS ${label}`); passed += 1; }

const sql = renderSupabaseMigrations(spec);
const cols = tableColumns(sql);

// ARC-01: no duplicate column names — the exact defect that broke `supabase db push`.
check('ARC-01 the CREATE TABLE has no duplicate column names', new Set(cols).size === cols.length, `cols=${JSON.stringify(cols)}`);

// ARC-02: id / created_at appear exactly once (the system column; the spec field was skipped).
check('ARC-02 `id` appears exactly once', cols.filter((c) => c === 'id').length === 1, `cols=${JSON.stringify(cols)}`);
check('ARC-02b `created_at` appears exactly once', cols.filter((c) => c === 'created_at').length === 1, `cols=${JSON.stringify(cols)}`);

// ARC-03: owner_id is the system column (once), and the colliding spec field is renamed owner_id_1 (kept).
check('ARC-03 `owner_id` appears exactly once (system column)', cols.filter((c) => c === 'owner_id').length === 1, `cols=${JSON.stringify(cols)}`);
check('ARC-03b the colliding owner-id field is renamed owner_id_1 (kept, not dropped)', cols.includes('owner_id_1'), `cols=${JSON.stringify(cols)}`);

// ARC-04: an ordinary field is emitted unchanged.
check('ARC-04 an ordinary field (title) is present', cols.includes('title'), `cols=${JSON.stringify(cols)}`);

// ── 63-byte PostgreSQL identifier bound (Codex 3827862718). Two long entity names sharing the same first
// 63 bytes truncate to the SAME table and the SAME `<table>_owner_all` policy inside Postgres, so the
// second entity targets the first table and its create policy fails as a duplicate. Every emitted table
// and policy identifier must be ≤63 bytes and distinct. ──
const longSpec = {
  name: 'Long Identifiers App',
  entities: [
    { name: 'a'.repeat(70), fields: [{ name: 'title', type: 'string' }] },
    { name: 'a'.repeat(63) + 'b'.repeat(7), fields: [{ name: 'title', type: 'string' }] },
  ],
} as unknown as Parameters<typeof renderSupabaseMigrations>[0];
const longSql = renderSupabaseMigrations(longSpec);
const tableIds = [...longSql.matchAll(/create table if not exists "([^"]+)"/g)].map((m) => m[1]);
const policyIds = [...longSql.matchAll(/create policy "([^"]+)"/g)].map((m) => m[1]);
const bytes = (s: string): number => Buffer.byteLength(s, 'utf8');

check('ARC-05 two entities are emitted (both tables present)', tableIds.length === 2 && policyIds.length === 2, `tables=${tableIds.length} policies=${policyIds.length}`);
check('ARC-06 every table identifier is ≤63 bytes', tableIds.every((t) => bytes(t) <= 63), `bytes=${JSON.stringify(tableIds.map(bytes))}`);
check('ARC-07 every policy identifier is ≤63 bytes', policyIds.every((p) => bytes(p) <= 63), `bytes=${JSON.stringify(policyIds.map(bytes))}`);
check('ARC-08 the two table identifiers are distinct after bounding (no truncation collision)', new Set(tableIds).size === 2, `tables=${JSON.stringify(tableIds)}`);
check('ARC-09 the two policy identifiers are distinct after bounding', new Set(policyIds).size === 2, `policies=${JSON.stringify(policyIds)}`);
// And a short entity name is passed through unchanged (no needless digest suffix).
const shortSql = renderSupabaseMigrations({ name: 'x', entities: [{ name: 'ticket', fields: [{ name: 'title', type: 'string' }] }] } as unknown as Parameters<typeof renderSupabaseMigrations>[0]);
check('ARC-10 a short entity keeps its plain identifier', /create table if not exists "ticket"/.test(shortSql) && /create policy "ticket_owner_all"/.test(shortSql), 'short names untouched');

console.log(`\nAPPFORGE_SUPABASE_RESERVED_COLUMNS PASS (${passed} checks)`);
if (passed !== 12) process.exit(1);
