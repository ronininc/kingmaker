#!/usr/bin/env tsx
// CODEGEN-DRAFT-FIRST — minimal input yields a first draft, not a spec interrogation.
//
// The operator: "telling codegen to build features doesn't work — it wants more info. That
// basic context ingestion should be enough for a first draft, and it's not." planCodegen used
// to demand a ≥4-word "sentence of specification" for any fresh build, so "build a dashboard"
// was answered with "What should it do?" instead of a draft. codegenNeedsSpec now asks ONLY
// when there is no buildable subject at all; a surface noun, an active project, or a full
// sentence of intent drafts immediately. (Reaching CodeGen enters the engine with no extra
// confirmation — routeRequiresConfirmation gates only 'unknown' — so a false here == a draft.)

import assert from 'node:assert/strict';
import { codegenNeedsSpec } from '../../server/src/runtime/route-dispatch.js';

let passed = 0;
function check(label: string, cond: boolean): void {
  assert.ok(cond, `FAIL ${label}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

function main(): void {
  // Fresh builds WITH a buildable subject → draft immediately (no spec question).
  for (const said of [
    'build a dashboard',              // 3 words, but a subject is present
    'make me an admin portal',
    'build a running NIC dashboard',
    'spin up a CLI',
    'create a landing page',
  ]) {
    check(`DF drafts a subject-bearing build without asking: "${said}"`, codegenNeedsSpec(said, false) === false);
  }

  // A REVISE of an active project never needs a fresh spec, however terse.
  check('DF a terse revise against an active project drafts ("hide the tagline")',
    codegenNeedsSpec('hide the tagline', true) === false);
  check('DF even a one-word revise against an active project drafts ("darker")',
    codegenNeedsSpec('darker', true) === false);

  // Only a SUBJECT-LESS short build still asks — there is genuinely nothing to draft.
  check('DF a bare "build" with no subject still asks', codegenNeedsSpec('build', false) === true);
  check('DF "build me something" (no subject) still asks', codegenNeedsSpec('build me something', false) === true);
  check('DF "do it" with no subject and no active project still asks', codegenNeedsSpec('do it', false) === true);

  // A full sentence of intent with no recognized noun still drafts (4+ words of spec).
  check('DF a 4+ word intent drafts even without a catalogued surface noun',
    codegenNeedsSpec('build a fleet telemetry cockpit', false) === false);

  console.log(`\ncodegen-draft-first ${passed}/11`);
  if (passed !== 11) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== CODEGEN-DRAFT-FIRST: PASS ===');
}

main();
