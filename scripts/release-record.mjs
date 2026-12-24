// The signed list of everything a release publishes: ronin.kingmaker-release-record/1. The site offers a download only
// when this list verifies against the pinned release key and names every uploaded file with its exact size and SHA-256.
// (RSA PKCS#1 v1.5 over SHA-256, which is what the site checks; the manifest's own signature is RSA-PSS.)
import { createHash, createPublicKey, createSign, createVerify } from 'node:crypto';
import { createReadStream, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { RELEASE_PUBLIC_KEY_PEM } from '../lib/release-pubkey.mjs';

export const RECORD_FILE = 'kingmaker-release-record.json';
export const RECORD_SIG_FILE = `${RECORD_FILE}.sig`;
const SCHEMA = 'ronin.kingmaker-release-record/1';

async function describe(path) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(path)) { size += chunk.length; hash.update(chunk); }
  if (!size || size !== statSync(path).size) throw new Error(`${basename(path)} is empty or changed while it was read`);
  return { name: basename(path), size, sha256: hash.digest('hex') };
}

/** Does this private key belong to the pinned release key? */
export function isReleaseKey(privatePem, publicPem = RELEASE_PUBLIC_KEY_PEM) {
  try {
    const spki = (pem) => createPublicKey(pem).export({ type: 'spki', format: 'der' });
    return spki(privatePem).equals(spki(publicPem));
  } catch { return false; }
}

export async function writeReleaseRecord({ repo, tag, dir, paths, privatePem }) {
  const assets = [];
  for (const path of paths) assets.push(await describe(path));
  assets.sort((a, b) => a.name.localeCompare(b.name));
  if (new Set(assets.map((a) => a.name)).size !== assets.length) throw new Error('two files in the release have the same name');
  const bytes = Buffer.from(`${JSON.stringify({ schema: SCHEMA, repo, tag, assets }, null, 2)}\n`);
  writeFileSync(join(dir, RECORD_FILE), bytes);
  writeFileSync(join(dir, RECORD_SIG_FILE), `${createSign('RSA-SHA256').update(bytes).sign(privatePem, 'base64')}\n`);
  return assets;
}

/** [] when the record is signed by the release key and lists exactly `assets` ({ name, size, sha256 }). */
export function releaseRecordProblems({ bytes, signature, repo, tag, assets, publicPem = RELEASE_PUBLIC_KEY_PEM }) {
  if (!createVerify('RSA-SHA256').update(bytes).verify(publicPem, String(signature).trim(), 'base64')) return ['the release record is not signed by the pinned release key'];
  const record = JSON.parse(bytes);
  if (record.schema !== SCHEMA || record.repo !== repo || record.tag !== tag) return ['the release record is for another release'];
  const listed = new Map((record.assets ?? []).map((a) => [a.name, a]));
  const out = assets.filter((a) => listed.get(a.name)?.size !== a.size || listed.get(a.name)?.sha256 !== a.sha256).map((a) => `the release record does not match ${a.name}`);
  if (listed.size !== assets.length) out.push('the release record does not list exactly the files in this release');
  return out;
}
