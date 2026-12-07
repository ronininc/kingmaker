#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadBundleIdentity } from '../lib/armor-bundle.mjs';
import { describeReleaseSet, stageSealedReleaseSet, verifySealedReleaseSet } from '../lib/sealed-release-set.mjs';

const args = process.argv.slice(2);
if (args[0] === '--preflight' && args.length === 5) {
  const [, tag, launcher, kingmaker, armor] = args;
  try {
    console.log(JSON.stringify(await describeReleaseSet({
      tag, artifacts: { launcher, kingmaker, 'scripture-armor': armor },
    })));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
} else if (args.length !== 7 || args[0] === '--preflight') {
  console.error('Usage: node scripts/stage-sealed-release-set.mjs --preflight <candidate-tag> <launcher-archive> <kingmaker-archive> <armor-archive>');
  console.error('Usage: node scripts/stage-sealed-release-set.mjs <candidate-tag> <new-output-dir> <signer-dir> <trusted-signer-fingerprint> <launcher-archive> <kingmaker-archive> <armor-archive>');
  process.exitCode = 2;
} else {
  const [tag, outDir, signerDir, expectedSigner, launcher, kingmaker, armor] = args;
  const artifacts = { launcher, kingmaker, 'scripture-armor': armor };
  try {
    const signerIdentity = loadBundleIdentity(signerDir);
    if (!signerIdentity || signerIdentity.signFp !== expectedSigner) throw Error('RELEASE_SET_SIGNER_PIN_MISMATCH');
    const set = await stageSealedReleaseSet({ tag, artifacts, signerIdentity });
    const receipt = await verifySealedReleaseSet({ ...set, expectedSigner, artifacts });
    await mkdir(outDir, { mode: 0o700 });
    const files = [
      ['release-set.json', set.manifestText],
      ['release-set.json.scripture', set.sealedText],
      ['release-set.key.scripture', set.escrowText],
      ['release-set-pin.json', JSON.stringify(set.pin, null, 2) + '\n'],
    ];
    for (const [name, value] of files) await writeFile(join(outDir, name), value, { flag: 'wx' });
    console.log(JSON.stringify(receipt));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
