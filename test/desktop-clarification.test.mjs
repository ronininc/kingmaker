import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createDesktopClarification} from '../lib/desktop-clarification.mjs';

const calculator='Build me a simple calculator app. Before you build it, ask me what kind of calculator would be most useful. If you need a capability you do not have, look for suitable open-source tools and let me choose before you download or run one. Build it yourself, run its tests, and show me the working calculator in the browser.';
const use=(gate,text,conversation='qa-chat',source='typed')=>gate({text,conversation,source});

test('asks before dispatch, resumes the full brief once in the same chat',()=>{
  const gate=createDesktopClarification();
  assert.equal(use(gate,calculator).message,'Before I start, what kind of calculator would be most useful?');
  assert.equal(use(gate,'A basic calculator','other-chat'),null);
  assert.equal(use(gate,'yes').kind,'ask');
  assert.equal(use(gate,'Search elsewhere').kind,'ask');
  assert.deepEqual(use(gate,'A basic calculator, please'),{kind:'resume',text:'Build me a simple calculator app. If you need a capability you do not have, look for suitable open-source tools and let me choose before you download or run one. Build it yourself, run its tests, and show me the working calculator in the browser.\nOwner’s answer to “what kind of calculator would be most useful”: A basic calculator, please'});
  assert.equal(use(gate,'A basic calculator'),null);
});
test('expires or cancels a held brief, ignores job turns and unrelated commands',()=>{
  let time=0; const gate=createDesktopClarification({now:()=>time});
  assert.equal(use(gate,calculator,'qa-chat','job'),null);
  assert.equal(use(gate,'Build a calculator and run its tests.'),null);
  use(gate,calculator);
  assert.equal(use(gate,'cancel').kind,'cancel');
  assert.equal(use(gate,'A basic calculator'),null);
  use(gate,calculator); time=16*60_000;
  assert.equal(use(gate,'A basic calculator'),null);
});
test('native typed lane asks before any classified dispatch and does not split the resumed brief',()=>{
  const cli=readFileSync(new URL('../lib/cli.mjs',import.meta.url),'utf8');
  const typed=cli.slice(cli.indexOf('const clarification ='),cli.indexOf('const githubToolSearch ='));
  assert.match(typed,/await session\.say\(clarification\.message\); emit\('idle'\); return;[\s\S]*const intent = classifyInbound/);
  assert.match(cli,/const chainSteps = clarification\?\.kind !== 'resume'.*splitInstructionChain\(text\)/);
});
