#!/usr/bin/env node
// Owner-facing command for the gate. `approve` needs a person at a terminal and the owner's private key file.
//   gate.mjs status  <gate-folder>
//   gate.mjs request <gate-folder> <tenant> <action> <subject.json>
//   gate.mjs approve <gate-folder> <nonce> <owner-private-key.pem>
//   gate.mjs run     <gate-folder> <tenant> <owner-public-key.pem> <stage-folder>   (local tool files only)
import { createPrivateKey, sign } from 'node:crypto';
import { constants, closeSync, fstatSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { inspect } from '../../lib/rea.mjs';
import { approvalBytes, createOwnerGate, subjectDigest } from './owner-gate.mjs';
import { fileRequest, gateStatus, readPrivateJson, runApproved, writeOnce } from './gated-runner.mjs';
import { createToolAcquisition } from './tool-acquisition.mjs';

async function approve(root, nonce, keyFile) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('Approval needs a person at a terminal.');
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(nonce ?? '')) throw Error('Name one request.');
  const { request, subject } = readPrivateJson(join(root, 'requests', `${nonce}.json`));
  if (request.nonce !== nonce || request.subjectSha256 !== subjectDigest(subject)) throw Error('The request does not match its subject.');
  console.log(`Action: ${request.action}\nExpires: ${new Date(request.expiresAt).toISOString()}\n${JSON.stringify(subject, null, 2)}`);
  const code = request.subjectSha256.slice(0, 8), rl = createInterface({ input: process.stdin, output: process.stdout });
  const typed = await rl.question(`Type ${code} to approve exactly this: `); rl.close();
  if (typed.trim() !== code) throw Error('Not approved.');
  const fd = openSync(keyFile, constants.O_RDONLY | constants.O_NOFOLLOW);
  let key;
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== process.getuid() || st.mode & 0o077) throw Error('The owner key must be readable by its owner only.');
    key = createPrivateKey(readFileSync(fd));
  } finally { closeSync(fd); }
  writeOnce(join(root, 'approvals', `${nonce}.json`), { ...request, signature: sign(null, approvalBytes(request), key).toString('base64url') });
  console.log('Approved once.');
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
  if (!root) throw Error('usage: gate.mjs status|request|approve|run <gate-folder> …');
  if (command === 'status') console.log(JSON.stringify(gateStatus({ root }), null, 1));
  else if (command === 'request') console.log(JSON.stringify(fileRequest({ root, tenant: rest[0], action: rest[1], subject: JSON.parse(readFileSync(rest[2], 'utf8')) }), null, 1));
  else if (command === 'approve') await approve(root, ...rest);
  else if (command === 'run') console.log(JSON.stringify(await run(root, ...rest), null, 1));
  else throw Error('usage: gate.mjs status|request|approve|run <gate-folder> …');
} catch (error) { console.error(error.message); process.exitCode = 1; }
