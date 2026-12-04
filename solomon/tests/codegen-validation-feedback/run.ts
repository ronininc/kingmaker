import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conciseValidationError } from '../../server/src/runtime/codegen-validation-feedback.js';
const root=mkdtempSync(join(tmpdir(),'codegen-feedback-'));
const test=join(root,'broken.test.mjs');
writeFileSync(test,"import test from 'node:test'; test('loads',()=>{ throw new ReferenceError('missingFixtureSymbol is not defined'); });");
let message='';
try { execFileSync(process.execPath,[test],{stdio:'pipe',timeout:10000}); }
catch(error) {message=conciseValidationError(error,root);}
assert.match(message,/missingFixtureSymbol is not defined/);
assert.doesNotMatch(message,/Command failed/);
assert.equal(conciseValidationError(new Error(`TypeError: invalid file ${root}/broken.js`),root),'TypeError: invalid file <generated-project>/broken.js');
assert.ok(conciseValidationError(new Error('x'.repeat(5000)),root).length<=700);
console.log('PASS real TAP stdout failure reaches model repair; candidate paths redacted and feedback bounded');
