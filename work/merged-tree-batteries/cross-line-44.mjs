// cross-line-44.mjs — Plan 0.1 acceptance: a package wrapped by the PUBLIC armor
// line opens inside the SHIPPED 4.4 unit and vice versa, byte-identical.
// Public line: ~/workspace/scripture-armor-v2/armor.mjs (== ronininc/scripture-armor @ 6085fcec)
// Shipped unit: the unpacked 4.4 payload tar (/tmp/km44-payload/sol-ghost/scripture-armor/armor.mjs)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pub = await import('/home/hatch/workspace/scripture-armor-v2/armor.mjs');
const unit = await import('/tmp/km44-payload/sol-ghost/scripture-armor/armor.mjs');
const payload = await import('/tmp/km44-payload/sol-ghost/lib/payload.mjs');

// Deep self-check of the unpacked payload (independent of the builder's own proof)
const root = '/tmp/km44-payload/sol-ghost';
const chk = payload.checkPayload(root, { deep: true });
console.log(`PAYLOAD DEEP CHECK: ok=${chk.ok} version=${chk.version} files checked=${chk.checked} missing=${chk.missing.length} changed=${chk.changed.length}`);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'km44-x-'));
const P = pub.createIdentity(path.join(tmp, 'P'), 'public-line');
const U = unit.createIdentity(path.join(tmp, 'U'), 'shipped-unit');
const msg = Buffer.from('kingmaker 4.4 cross-line round-trip — the quick brown fox 0123456789');

// Direction 1: public seals to unit; unit opens.
{
  const peerU = pub.parsePublicBlock(pub.publicBlock(U));
  const { text } = pub.sealPlaintext(msg, P, peerU);
  const parsed = unit.parseScriptureFile(text);
  const fk = unit.unsealFileKey(U, parsed.frame);
  const plain = unit.openSealedFile(fk, parsed.frame, unit.armorDecode(parsed.body, Buffer.from(parsed.frame.armor_seed, 'base64')));
  console.log(`PUBLIC -> UNIT: opened, plaintext byte-identical = ${Buffer.compare(plain, msg) === 0}`);
}
// Direction 2: unit seals to public; public opens.
{
  const peerP = unit.parsePublicBlock(unit.publicBlock(P));
  const { text } = unit.sealPlaintext(msg, U, peerP);
  const parsed = pub.parseScriptureFile(text);
  const fk = pub.unsealFileKey(P, parsed.frame);
  const plain = pub.openSealedFile(fk, parsed.frame, pub.armorDecode(parsed.body, Buffer.from(parsed.frame.armor_seed, 'base64')));
  console.log(`UNIT -> PUBLIC: opened, plaintext byte-identical = ${Buffer.compare(plain, msg) === 0}`);
}
