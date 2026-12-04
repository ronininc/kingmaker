#!/usr/bin/env tsx
/**
 * FABRICATION TENANT PATH ISOLATION (Codex 3827697495)
 *
 * generateManifoldSpec/generateManifoldEnclosure write previews to
 *   <fabricationPreviewDir>/<safeTenantSegment(tenantId)>/<safeTenantSegment(artifactId)>/cad
 * and later source validation treats that directory as the TENANT BOUNDARY. safeTenantSegment used
 * to be pure character replacement (`[^a-zA-Z0-9_-]+` → `-`), which is LOSSY: two distinct raw ids
 * can sanitize to the same segment — `acme/a` and `acme-a` both become `acme-a` — mapping two
 * tenants (or two artifacts) into ONE directory. A preview from one tenant could then overwrite or
 * be read as the other's mesh. The fix binds each segment to a digest of the RAW id.
 *
 * FTPI-01  distinct raw ids that sanitize to the same string get DIFFERENT segments (the collision)
 * FTPI-02  the same raw id is deterministic (a tenant reuses its own directory)
 * FTPI-03  the segment is filesystem-safe (only [A-Za-z0-9_-])
 * FTPI-04  distinct artifact ids that sanitize equal also get different segments
 *
 * GATE SENSITIVITY: revert to `String(value||fallback).replace(...).slice(...)` and FTPI-01/04 flip
 * (both colliding inputs return the identical segment).
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/fabrication-tenant-path-isolation/run.ts
 */
import assert from 'node:assert/strict';
import { safeTenantSegment } from '../../server/src/runtime/fabrication-manifold.js';

let passed = 0;

// FTPI-01: the exact collision Codex named — `acme/a` vs `acme-a`.
const a = safeTenantSegment('acme/a', 'default', 80);
const b = safeTenantSegment('acme-a', 'default', 80);
assert.notEqual(a, b, `distinct tenants 'acme/a' and 'acme-a' must map to different segments (got ${a} == ${b})`);
// A few more shapes that all sanitize to the same 'x-y'.
const shapes = ['x/y', 'x-y', 'x.y', 'x y', 'x@y'].map((s) => safeTenantSegment(s, 'default', 80));
assert.equal(new Set(shapes).size, shapes.length, `five distinct raw ids that sanitize identically must yield five distinct segments (got ${JSON.stringify(shapes)})`);
console.log('PASS FTPI-01 distinct raw ids sanitizing to the same string get different segments');
passed += 1;

// FTPI-02: deterministic — same raw id → same segment (own directory is reused, not multiplied).
assert.equal(safeTenantSegment('acme/a', 'default', 80), a, 'the same raw id must be deterministic');
console.log('PASS FTPI-02 the same raw id is deterministic');
passed += 1;

// FTPI-03: every produced segment is a single safe path component.
for (const seg of [a, b, ...shapes, safeTenantSegment('', 'default', 80), safeTenantSegment('../../etc/passwd', 'spec', 100)]) {
  assert.match(seg, /^[A-Za-z0-9_-]+$/, `segment must be filesystem-safe: ${seg}`);
}
// A path-traversal attempt cannot escape its component (no slashes / dots survive).
assert.ok(!safeTenantSegment('../../etc/passwd', 'spec', 100).includes('/') && !safeTenantSegment('../../etc/passwd', 'spec', 100).includes('..'), 'traversal characters are stripped');
console.log('PASS FTPI-03 segments are single filesystem-safe path components (traversal stripped)');
passed += 1;

// FTPI-04: artifact ids collide the same way — they must separate too.
const artA = safeTenantSegment('report/v1', 'spec', 100);
const artB = safeTenantSegment('report-v1', 'spec', 100);
assert.notEqual(artA, artB, `distinct artifact ids 'report/v1' and 'report-v1' must map to different segments (got ${artA} == ${artB})`);
console.log('PASS FTPI-04 distinct artifact ids sanitizing equal get different segments');
passed += 1;

console.log(`\nFABRICATION_TENANT_PATH_ISOLATION PASS (${passed}/4)`);
if (passed !== 4) process.exit(1);
