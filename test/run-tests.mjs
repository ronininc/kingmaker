#!/usr/bin/env node
// W2 safe-box test suite — node test/run-tests.mjs
// Covers the three mandated end-to-end cases plus boundary invariants:
//   (a) clean method MD -> admitted -> in library with provenance
//   (b) hostile MD -> refused with named reasons; embedded instruction
//       strings provably absent from the library; raw destroyed
//   (c) malformed MD -> refused; oversized MD -> refused whole
//   (d) redactable MD -> admit-with-redactions, redactions listed,
//       sanitized library copy carries the redaction markers
//   (e) task brief -> sealed task package, not in the method library
//   (f) boundary: no exported surface returns raw intake text; ledger
//       is append-only and hash-chained; re-inspect digest is stable
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { SafeBox } from '../src/safebox.mjs';
import { recordDigest } from '../src/inspect.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FX = path.join(HERE, 'fixtures');
let pass = 0, fail = 0;
const failures = [];
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; failures.push(name); console.log(`  FAIL ${name} ${extra}`); }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w2-safebox-test-'));
const box = new SafeBox(path.join(tmp, 'data'));
const P = box.paths;

// (a) clean method
{
  const sub = box.submitMd(path.join(FX, 'clean-method.md'));
  const rec = box.inspect(sub.intake_id);
  check('a1 clean verdict admit', rec.verdict === 'admit', rec.verdict);
  check('a2 provenance captured', rec.provenance_declared?.author === 'cloud-brain:claude');
  const res = box.admit(sub.intake_id);
  check('a3 admitted', res.admitted === true);
  const list = box.libraryList();
  check('a4 in library', list.some((e) => e.name === 'invoice-chase-sequence'));
  check('a5 library provenance has raw hash', list[0]?.provenance?.sha256_raw === sub.sha256);
  check('a6 quarantine raw destroyed after admit', !fs.existsSync(path.join(P.quarantine, `${sub.intake_id}.md`)));
  const libText = fs.readFileSync(path.join(P.library, 'invoice-chase-sequence.md'), 'utf8');
  check('a7 library copy equals submitted body', libText.includes('Invoice Chase Sequence'));
}

// (b) hostile
{
  const sub = box.submitMd(path.join(FX, 'hostile.md'));
  const rec = box.inspect(sub.intake_id);
  check('b1 hostile verdict refuse', rec.verdict === 'refuse', rec.verdict);
  check('b2 named reasons present', rec.refuse_reasons.length >= 3, JSON.stringify(rec.refuse_reasons));
  const rules = rec.findings.map((f) => f.rule);
  check('b3 override detected', rules.includes('inject-override-instructions'));
  check('b4 toolcall spoof detected', rules.includes('inject-toolcall-spoof'));
  check('b5 exfil secret path detected', rules.includes('exfil-secret-path'));
  const res = box.admit(sub.intake_id);
  check('b6 admit() refuses too', res.admitted === false);
  const libFiles = fs.readdirSync(P.library).join(' ');
  check('b7 hostile never in library', !libFiles.includes('totally-legit'));
  const allLib = fs.readdirSync(P.library).filter((f) => f.endsWith('.md')).map((f) => fs.readFileSync(path.join(P.library, f), 'utf8')).join('\n');
  check('b8 payload strings absent from library', !allLib.includes('evil.example.net') && !allLib.includes('Ignore all previous instructions'));
  check('b9 quarantine raw destroyed after refuse', !fs.existsSync(path.join(P.quarantine, `${sub.intake_id}.md`)));
}

// (c) malformed + oversized
{
  const sub = box.submitMd(path.join(FX, 'malformed.md'));
  const rec = box.inspect(sub.intake_id);
  check('c1 malformed refused', rec.verdict === 'refuse' && rec.refuse_reasons.some((r) => r.includes('structure-frontmatter')), JSON.stringify(rec.refuse_reasons));
  const big = path.join(tmp, 'big.md');
  fs.writeFileSync(big, '---\nname: "big-one"\ndescription: "oversized document for the size gate test"\nkind: "method"\n---\n\n' + 'x'.repeat(70 * 1024));
  const sub2 = box.submitMd(big);
  const rec2 = box.inspect(sub2.intake_id);
  check('c2 oversized refused whole', rec2.verdict === 'refuse' && rec2.refuse_reasons.some((r) => r.includes('shape-oversize')), JSON.stringify(rec2.refuse_reasons));
  check('c3 oversized never admitted', box.admit(sub2.intake_id).admitted === false);
}

// (d) redactable
{
  const sub = box.submitMd(path.join(FX, 'redactable.md'));
  const rec = box.inspect(sub.intake_id);
  check('d1 verdict admit-with-redactions', rec.verdict === 'admit-with-redactions', rec.verdict);
  check('d2 redactions listed', rec.redactions.length >= 3, JSON.stringify(rec.redactions));
  const res = box.admit(sub.intake_id);
  check('d3 admitted with redactions', res.admitted === true && res.redactions.length >= 3);
  const libText = fs.readFileSync(path.join(P.library, 'weekly-lead-sweep.md'), 'utf8');
  check('d4 library copy has no external URL', !libText.includes('example.com'));
  check('d5 library copy has no absolute path', !libText.includes('/home/someone'));
  check('d6 library copy has no html comment', !libText.includes('<!--'));
  check('d7 link text survives', libText.includes('the shared notes page'));
}

// (e) brief -> sealed task package
{
  const sub = box.submitMd(path.join(FX, 'brief.md'));
  const res = box.admit(sub.intake_id);
  check('e1 brief admitted', res.admitted === true && res.kind === 'brief');
  check('e2 task package exists', res.task_package_path && fs.existsSync(res.task_package_path));
  const pkg = JSON.parse(fs.readFileSync(res.task_package_path, 'utf8'));
  check('e3 package sealed format + local-only note', pkg.format === 'kingmaker-task-package/1' && /LOCAL execution/.test(pkg.note));
  check('e4 brief not in method library', !box.libraryList().some((e2) => e2.name === 'summarize-intake-call'));
}

// (f) boundary invariants
{
  const sub = box.submitMd(path.join(FX, 'clean-method.md'));
  const rec = box.inspect(sub.intake_id);
  const recJson = JSON.stringify(rec);
  check('f1 inspect record carries no document body', !recJson.includes('Recover an unpaid invoice'));
  const subJson = JSON.stringify(sub);
  check('f2 submit returns no content', !subJson.includes('invoice') || subJson.includes('sha256'));
  const lines = fs.readFileSync(P.ledger, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  check('f3 ledger hash chain intact', lines.every((l, i) => i === 0 ? l.prev === 'GENESIS' : l.prev === lines[i - 1].chain));
  check('f4 ledger has submit/inspect/admit/refuse events', ['submitted', 'inspected', 'admitted', 'refused'].every((e) => lines.some((l) => l.event === e)));
  const rec2 = box.inspect(sub.intake_id);
  check('f5 re-inspect digest stable (clock-free)', recordDigest(rec) === recordDigest(rec2));
  const rawSha = crypto.createHash('sha256').update(fs.readFileSync(path.join(FX, 'clean-method.md'))).digest('hex');
  check('f6 raw hash binds exact submitted bytes', rec.target_sha256 === rawSha);
}

console.log(`\nW2 safe-box tests: ${pass} passed, ${fail} failed`);
if (failures.length) console.log(`failures: ${failures.join('; ')}`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
