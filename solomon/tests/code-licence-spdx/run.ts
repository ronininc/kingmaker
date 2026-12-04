#!/usr/bin/env tsx
// CODE LICENCE GATE — SPDX EXPRESSIONS (table-driven).
//
// Registries publish SPDX expressions, and prefix-matching them was dangerously wrong in BOTH
// directions: "MIT AND GPL-3.0-only" read as MIT (a GPL obligation silently dropped → a sale that
// should have been refused was cleared) and "GPL-3.0-only OR MIT" read as GPL (a sellable choice
// refused). Each row states the expected class and bundlability; the gate must match every row.

import assert from 'node:assert/strict';
import { classifyCodeLicence, clearCodeForSale, isSpdxExpression, parseSpdxExpression, type CodeLicenceClass } from '../../server/src/runtime/code-licence-gate.js';

const TEXT = 'Permission is hereby granted, free of charge, to any person obtaining a copy...';

interface Row { licence: string; cls: CodeLicenceClass; bundlable: boolean; separateProcess?: boolean; noText?: boolean; mentions?: RegExp; why: string }

const ROWS: Row[] = [
  // Single identifiers keep their historical meaning.
  { licence: 'MIT', cls: 'PERMISSIVE_NOTICE', bundlable: true, why: 'plain MIT is unchanged' },
  { licence: '(MIT)', cls: 'PERMISSIVE_NOTICE', bundlable: true, why: 'a parenthesised single id is unchanged' },
  { licence: 'GNU General Public License v3 or later', cls: 'COPYLEFT_BLOCKS', bundlable: false, why: 'lower-case prose "or" is NOT an SPDX operator' },
  // OR — the licensee chooses; the least restrictive KNOWN option wins.
  { licence: 'MIT OR Apache-2.0', cls: 'PERMISSIVE_NOTICE', bundlable: true, mentions: /Dual-licensed: using the MIT option/, why: 'dual permissive → the lighter notice' },
  { licence: 'GPL-3.0-only OR MIT', cls: 'PERMISSIVE_NOTICE', bundlable: true, why: 'a GPL-or-MIT choice is sellable under MIT (was wrongly refused)' },
  { licence: '(GPL-2.0-only OR LGPL-2.1-only)', cls: 'WEAK_COPYLEFT_BLOCKS', bundlable: false, why: 'both options are copyleft → the weaker one, still blocked' },
  { licence: 'Rokojori-Indie OR MIT', cls: 'PERMISSIVE_NOTICE', bundlable: true, why: 'an unread option never beats a read one' },
  { licence: 'Rokojori-Indie OR Some-Other-EULA', cls: 'UNKNOWN_BLOCKS', bundlable: false, mentions: /Rokojori-Indie/, why: 'no readable option → unknown, blocked' },
  // AND — every obligation applies; the most restrictive wins.
  { licence: 'MIT AND GPL-3.0-only', cls: 'COPYLEFT_BLOCKS', bundlable: false, why: 'MIT AND GPL is GPL (was wrongly cleared as MIT)' },
  { licence: 'MIT AND Apache-2.0', cls: 'PERMISSIVE_NOTICE_FILE', bundlable: true, mentions: /Apache-2\.0 licence/, why: 'both notices apply; Apache NOTICE file is the stricter' },
  { licence: 'MIT AND Rokojori-Indie', cls: 'UNKNOWN_BLOCKS', bundlable: false, why: 'an unread licence anywhere in a conjunction blocks' },
  { licence: 'CC0-1.0 AND MIT', cls: 'PERMISSIVE_NOTICE', bundlable: true, why: 'public domain AND MIT still owes the MIT notice' },
  // Precedence and parentheses: AND binds tighter than OR.
  { licence: 'MIT OR GPL-3.0-only AND BSD-3-Clause', cls: 'PERMISSIVE_NOTICE', bundlable: true, why: 'MIT OR (GPL AND BSD) → choose MIT' },
  { licence: '(MIT OR GPL-3.0-only) AND AGPL-3.0-only', cls: 'COPYLEFT_BLOCKS', bundlable: false, why: '(choice) AND AGPL → AGPL obligation always applies' },
  { licence: '((Apache-2.0 OR MIT) AND (BSD-2-Clause OR GPL-2.0-only))', cls: 'PERMISSIVE_NOTICE', bundlable: true, why: 'nested choices resolve to the permissive pair' },
  // WITH — exceptions only add permissions; never relied on to clear copyleft.
  { licence: 'GPL-2.0-only WITH Classpath-exception-2.0', cls: 'COPYLEFT_BLOCKS', bundlable: false, mentions: /recognised linking exception/, why: 'a linking exception is recorded but does not clear bundled GPL' },
  { licence: 'GPL-2.0-only WITH Classpath-exception-2.0', cls: 'COPYLEFT_BLOCKS', bundlable: true, separateProcess: true, why: 'across a process boundary it is usable, as ffmpeg is' },
  { licence: 'Apache-2.0 WITH LLVM-exception', cls: 'PERMISSIVE_NOTICE_FILE', bundlable: true, mentions: /only adds permissions/, why: 'LLVM exception on Apache stays Apache' },
  { licence: 'MIT WITH Made-Up-exception', cls: 'PERMISSIVE_NOTICE', bundlable: true, mentions: /does not recognise/, why: 'an unknown exception is ignored, not relied on' },
  // Malformed expressions are UNKNOWN, never read as their first word.
  { licence: 'MIT OR', cls: 'UNKNOWN_BLOCKS', bundlable: false, mentions: /does not parse/, why: 'dangling operator' },
  { licence: '(MIT OR Apache-2.0', cls: 'UNKNOWN_BLOCKS', bundlable: false, mentions: /UNBALANCED_PARENTHESES/, why: 'unbalanced parentheses' },
  { licence: 'MIT WITH', cls: 'UNKNOWN_BLOCKS', bundlable: false, mentions: /WITH_WITHOUT_EXCEPTION/, why: 'WITH without an exception' },
  { licence: '(MIT OR Apache-2.0) WITH LLVM-exception', cls: 'UNKNOWN_BLOCKS', bundlable: false, mentions: /WITH_ON_COMPOUND/, why: 'WITH applies to a single licence only' },
  // The notice obligation still needs the text for a permissive result.
  { licence: 'MIT OR Apache-2.0', cls: 'PERMISSIVE_NOTICE', bundlable: false, noText: true, mentions: /never captured|licence text/i, why: 'permissive but no captured text → cannot discharge the notice' },
];

function main(): void {
  console.log('\n=== CODE LICENCE SPDX ===');
  let passed = 0;
  ROWS.forEach((row, index) => {
    const verdict = classifyCodeLicence({
      id: `dep-${index}`, name: `dep-${index}`, licence: row.licence,
      ...(row.noText ? {} : { licenceText: TEXT }),
      ...(row.separateProcess ? { separateProcess: true } : {}),
    });
    const text = `${verdict.obligation} ${verdict.problem ?? ''}`;
    const ok = verdict.class === row.cls && verdict.bundlable === row.bundlable && (!row.mentions || row.mentions.test(text));
    assert.ok(ok, `FAIL SPDX-${String(index + 1).padStart(2, '0')} "${row.licence}" expected ${row.cls}/${row.bundlable} got ${verdict.class}/${verdict.bundlable} :: ${text}`);
    console.log(`PASS SPDX-${String(index + 1).padStart(2, '0')} ${JSON.stringify(row.licence)} → ${row.cls}${row.bundlable ? ' (bundlable)' : ' (blocked)'} — ${row.why}`);
    passed += 1;
  });

  // Parser shape + detection.
  const parsed = parseSpdxExpression('MIT OR (Apache-2.0 AND BSD-3-Clause)');
  assert.ok(parsed.ok && parsed.node.kind === 'or' && parsed.node.right.kind === 'and', 'FAIL SPDX-P1 parser precedence/parentheses');
  console.log('PASS SPDX-P1 the parser builds OR( MIT, AND(Apache-2.0, BSD-3-Clause) )');
  passed += 1;
  assert.ok(isSpdxExpression('MIT OR Apache-2.0') && !isSpdxExpression('GNU General Public License v3 or later') && !isSpdxExpression('MIT'), 'FAIL SPDX-P2 detection');
  console.log('PASS SPDX-P2 only upper-case SPDX operators mark an expression');
  passed += 1;

  // The gate blocks a real sale on the formerly-misread conjunction.
  const clearance = clearCodeForSale([
    { id: 'a', name: 'dual-lib', licence: 'MIT OR Apache-2.0', licenceText: TEXT },
    { id: 'b', name: 'mixed-lib', licence: 'MIT AND GPL-3.0-only', licenceText: TEXT },
  ], 'Game');
  assert.ok(!clearance.clear && clearance.blockers.length === 1 && clearance.blockers[0].dependency.id === 'b' && clearance.noticeFile === '', 'FAIL SPDX-G1');
  console.log('PASS SPDX-G1 a sale with "MIT AND GPL-3.0-only" inside is BLOCKED (the dual-licensed dep is not)');
  passed += 1;

  const total = ROWS.length + 3;
  console.log(`\ncode licence spdx ${passed}/${total}`);
  if (passed !== total) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== CODE LICENCE SPDX: PASS ===');
}

main();
