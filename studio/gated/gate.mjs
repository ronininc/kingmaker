#!/usr/bin/env node
// Command for the gate. The owner answers with a button (here or in the Kingmaker app) or aloud in the app.
//   gate.mjs status  <gate-folder>
//   gate.mjs request <gate-folder> <tenant> <action> <subject.json>
//   gate.mjs ask     <gate-folder> <nonce> [owner-private-key.pem]
//   gate.mjs run     <gate-folder> <tenant> <owner-public-key.pem> <stage-folder>   (local tool files only)
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { askOwner } from '../../lib/ask-owner.mjs';
import { inspect } from '../../lib/rea.mjs';
import { ownerKey, readQuestion, recordAnswer } from '../../lib/ask-gate.mjs';
import { createOwnerGate } from './owner-gate.mjs';
import { fileRequest, gateStatus, runApproved } from './gated-runner.mjs';
import { createToolAcquisition } from './tool-acquisition.mjs';

/** Asks with real buttons. Return presses No; there is no way to answer by passing text. */
async function answer(root, nonce, keyFile) {
  const question = readQuestion(root, nonce);
  if (!gateStatus({ root }).some(row => row.nonce === nonce && row.state === 'waiting-for-owner')) throw Error('That request is not waiting for an answer.');
  const said = await askOwner({ title: question.title, body: question.body, yes: 'Approve once', no: 'No' });
  if (said.answer === 'unanswerable') throw Error('There is no screen here to ask on. Answer it in the Kingmaker app, by button or by voice.');
  if (said.answer === 'timeout') throw Error('No answer. Nothing was approved.');
  console.log(recordAnswer({ root, question, keyFile: keyFile ?? ownerKey(`${root.replace(/\/+$/, '')}-key`), word: said.answer, by: said.by }) === 'approved' ? 'Approved once.' : 'Declined.');
}
async function run(root, tenant, publicKeyFile, stageRoot) {
  mkdirSync(stageRoot, { recursive: true, mode: 0o700 });
  const gate = createOwnerGate({ ownerPublicKey: readFileSync(publicKeyFile), tenant, ledgerPath: join(root, 'spent.sqlite') });
  try {
    return await runApproved({ root, gate, handlers: { 'tool-acquire': createToolAcquisition({ stageRoot,
      fetchBytes: async source => { if (!source.startsWith('file:')) throw Error('This command stages local files only.'); return readFileSync(fileURLToPath(source)); },
      // A scan that read nothing is not a clean scan.
      inspect: async artifact => { const seen = inspect([artifact]); return seen.scanned > 0 ? seen : { verdict: 'unread' }; } }) } });
  } finally { gate.close(); }
}
try {
  const [command, root, ...rest] = process.argv.slice(2);
  if (!root) throw Error('usage: gate.mjs status|request|ask|run <gate-folder> …');
  if (command === 'status') console.log(JSON.stringify(gateStatus({ root }), null, 1));
  else if (command === 'request') console.log(JSON.stringify(fileRequest({ root, tenant: rest[0], action: rest[1], subject: JSON.parse(readFileSync(rest[2], 'utf8')) }), null, 1));
  else if (command === 'ask') await answer(root, ...rest);
  else if (command === 'run') console.log(JSON.stringify(await run(root, ...rest), null, 1));
  else throw Error('usage: gate.mjs status|request|ask|run <gate-folder> …');
} catch (error) { console.error(error.message); process.exitCode = 1; }
