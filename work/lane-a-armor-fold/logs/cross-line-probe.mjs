import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const pub = await import(process.env.LANE + '/folded/scripture-armor/armor.mjs');
const merged = await import(process.env.LANE + '/merged/scripture-armor/armor.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-a-x-'));
const A = pub.createIdentity(path.join(tmp,'A'), 'A');
const B = pub.createIdentity(path.join(tmp,'B'), 'B');
const peerB = pub.parsePublicBlock(pub.publicBlock(B));
const { text } = pub.sealPlaintext(Buffer.from('cross-check'), A, peerB);
const parsed = pub.parseScriptureFile(text);
try { pub.unsealFileKey(B.sealPriv, parsed.frame); console.log('BARE_KEY: opened (unexpected)'); }
catch(e){ console.log('BARE_KEY_REFUSED:', e.message); }
const fk = pub.unsealFileKey(B, parsed.frame);
console.log('IDENTITY_OBJECT: unsealed ok, plaintext match =', pub.openSealedFile(fk, parsed.frame, pub.armorDecode(parsed.body, Buffer.from(parsed.frame.armor_seed,'base64'))).toString()==='cross-check');
// merged-line (classical) peer block into public seal
const C = merged.createIdentity(path.join(tmp,'C'), 'C');
const mergedBlockText = merged.publicBlock(C);
try { const pb = pub.parsePublicBlock(mergedBlockText); pub.sealPlaintext(Buffer.from('x'), A, pb); console.log('MERGED_BLOCK_SEAL: sealed (unexpected)'); }
catch(e){ console.log('MERGED_BLOCK_SEAL_REFUSED:', e.message); }
// public loadIdentity auto-migration of a merged identity dir
const C2 = pub.loadIdentity(path.join(tmp,'C'));
console.log('MERGED_IDENTITY_DIR_PUBLIC_LOAD: loaded, kemPub present =', !!C2.kemPub, ', signFp unchanged =', C2.signFp===C.signFp, ', sealFp unchanged =', C2.sealFp===C.sealFp);
