// Publisher-side transaction and verification for the Launcher's draw set.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { basename } from 'node:path';
import { openSealedReleaseManifest, sealReleaseManifest } from './release-manifest-seal.mjs';

const PRODUCTS = ['launcher', 'kingmaker', 'scripture-armor'];
const SCHEMA = 'ronin.sealed-release-set/1';
const SHA256 = /^[a-f0-9]{64}$/;

async function artifactHash(path) {
  const digest = createHash('sha256');
  for await (const block of createReadStream(path)) digest.update(block);
  return digest.digest('hex');
}

export async function describeReleaseSet({ tag, artifacts }) {
  if (!/^v?[0-9][a-zA-Z0-9.-]{0,63}$/.test(tag) || /^v?4\.5\.3$/.test(tag)) {
    throw Error('RELEASE_SET_CANDIDATE_TAG_REQUIRED');
  }
  if (!artifacts || Object.keys(artifacts).length !== PRODUCTS.length
      || PRODUCTS.some(product => typeof artifacts[product] !== 'string')) {
    throw Error('RELEASE_SET_INCOMPLETE');
  }
  const records = {};
  const releaseHashSet = {};
  for (const product of PRODUCTS) {
    const path = artifacts[product];
    records[product] = basename(path);
    releaseHashSet[product] = await artifactHash(path);
  }
  if (new Set(Object.values(records)).size !== PRODUCTS.length) throw Error('RELEASE_SET_DUPLICATE_ASSET_NAME');
  return { schema: SCHEMA, tag, artifacts: records, releaseHashSet };
}

export async function stageSealedReleaseSet({ tag, artifacts, signerIdentity, scratchRoot }) {
  const manifestText = JSON.stringify(await describeReleaseSet({ tag, artifacts }), null, 2) + '\n';
  const seal = sealReleaseManifest(manifestText, { signerIdentity, scratchRoot });
  return { manifestText, sealedText: seal.sealedText, escrowText: seal.escrowText, pin: seal.pin };
}

export async function verifySealedReleaseSet({ manifestText, sealedText, escrowText, pin, expectedSigner, artifacts, scratchRoot }) {
  if (!SHA256.test(expectedSigner ?? '') || pin?.signerSignFp !== expectedSigner) {
    throw Error('RELEASE_SET_SIGNER_PIN_MISMATCH');
  }
  const opened = openSealedReleaseManifest({ sealedText, escrowText, pin }, scratchRoot);
  if (opened.manifestText !== manifestText) throw Error('RELEASE_SET_SEAL_MISMATCH');
  const doc = JSON.parse(manifestText);
  if (doc.schema !== SCHEMA || !doc.releaseHashSet || !doc.artifacts
      || Object.keys(doc.releaseHashSet).length !== PRODUCTS.length
      || Object.keys(doc.artifacts).length !== PRODUCTS.length
      || !artifacts || Object.keys(artifacts).length !== PRODUCTS.length) {
    throw Error('RELEASE_SET_INCOMPLETE');
  }
  for (const product of PRODUCTS) {
    const path = artifacts[product];
    if (typeof path !== 'string' || basename(path) !== doc.artifacts[product]
        || !SHA256.test(doc.releaseHashSet[product] ?? '')
        || await artifactHash(path) !== doc.releaseHashSet[product]) {
      throw Error(`RELEASE_SET_HASH_MISMATCH: ${product}`);
    }
  }
  return { tag: doc.tag, releaseHashSet: doc.releaseHashSet, sealSha256: createHash('sha256').update(sealedText).digest('hex') };
}
