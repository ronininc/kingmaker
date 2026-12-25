#!/usr/bin/env node
// Read-only identity for the exact app that went through acceptance.
// This records bytes/modes, not trust, installation, notarization or behavior.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAYLOAD_SCHEMA } from '../lib/payload.mjs';
import { treeHash } from './release-gate.mjs';

const schema = 'kingmaker.candidate-receipt/1';
const runtimePrefix = 'Contents/Resources/sol-ghost/';
const hex = /^[a-f0-9]{64}$/;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** `tree`: the app's treeHash, when the caller has just taken it. */
export function candidateReceipt(app, tree = treeHash(app)) {
  const { hash, files, entries } = tree;
  const byPath = new Map(entries.map(e => [e.rel, e]));
  function requireFile(path, executable = false) {
    const e = byPath.get(path);
    if (!e || e.type !== 'file' || !e.size || (executable && !(e.mode & 0o111))) throw Error(`candidate is missing an admitted ${executable ? 'executable ' : ''}file: ${path}`);
    return e;
  }
  const wrapper = requireFile('Contents/MacOS/Kingmaker', true);
  const engine = requireFile('Contents/MacOS/KingmakerEngine', true);
  const resourceArchive = requireFile('Contents/Resources/app.asar');
  const plist = requireFile('Contents/Info.plist');
  const manifest = requireFile(runtimePrefix + 'payload.json');
  if (manifest.size > 16 * 1024 * 1024) throw Error('candidate payload manifest exceeds its size limit');
  const bytes = readFileSync(join(app, manifest.rel));
  if (sha256(bytes) !== manifest.sha256) throw Error('payload manifest changed while fingerprinting');
  const m = JSON.parse(bytes);
  if (m.schema !== PAYLOAD_SCHEMA || typeof m.version !== 'string' || !m.version || !Array.isArray(m.files)
      || !m.files.length || m.files.length !== m.count) throw Error('invalid candidate payload manifest');
  const seen = new Set();
  for (const f of m.files) {
    if (typeof f.path !== 'string' || f.path.includes('\\') || f.path.split('/').some(x => x === '' || x === '.' || x === '..')
        || f.path === 'payload.json' || seen.has(f.path) || !Number.isSafeInteger(f.size) || f.size < 0 || !hex.test(f.sha256)) {
      throw Error('invalid or duplicate candidate payload path/hash');
    }
    seen.add(f.path);
    const e = byPath.get(runtimePrefix + f.path);
    if (!e || e.type !== 'file' || e.sha256 !== f.sha256 || e.size !== f.size) throw Error(`candidate payload differs from its manifest: ${f.path}`);
  }
  for (const e of entries) {
    if (e.rel.startsWith(runtimePrefix) && e.type !== 'directory' && e.rel !== manifest.rel
        && !seen.has(e.rel.slice(runtimePrefix.length))) throw Error('candidate payload contains an unlisted entry');
  }
  for (const path of ['package.json', 'bin/kingmaker', 'lib/cli.mjs']) {
    if (!seen.has(path)) throw Error(`candidate manifest omits ${path}`);
  }
  requireFile(runtimePrefix + 'bin/kingmaker', true);
  return {
    schema, scope: 'exact-app-bytes-and-modes-only',
    version: m.version, appTreeSha256: hash, files,
    nativeWrapperSha256: wrapper.sha256, engineExecutableSha256: engine.sha256,
    packedLauncherSha256: resourceArchive.sha256, infoPlistSha256: plist.sha256,
    payloadManifestSha256: manifest.sha256, payloadFiles: seen.size,
  };
}

export function verifyCandidateReceipt(app, expected) {
  if (!expected || expected.schema !== schema || expected.scope !== 'exact-app-bytes-and-modes-only'
      || !hex.test(expected.appTreeSha256)) throw Error('invalid expected candidate receipt');
  const actual = candidateReceipt(app);
  const differing = Object.keys(actual).filter(key => actual[key] !== expected[key]);
  return { ok: differing.length === 0, differing, actual };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, app, receipt, ...extra] = process.argv.slice(2);
  if (!app || extra.length || !((command === 'describe' && !receipt) || (command === 'verify' && receipt))) {
    console.error('usage: release-candidate-receipt.mjs describe <app> | verify <app> <receipt.json>');
    process.exitCode = 2;
  } else {
    try {
      const result = command === 'describe' ? candidateReceipt(app) : verifyCandidateReceipt(app, JSON.parse(readFileSync(receipt, 'utf8')));
      console.log(JSON.stringify(result, null, 2));
      if (result.ok === false) process.exitCode = 1;
    } catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
