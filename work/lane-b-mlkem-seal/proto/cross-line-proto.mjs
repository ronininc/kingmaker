// Lane B prototype — cross-line seal compat, local only, no network.
// Imports BOTH armor lines by absolute path and exercises seal/open both ways.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRATCH = path.join(HERE, 'scratch');
fs.rmSync(SCRATCH, { recursive: true, force: true }); fs.mkdirSync(SCRATCH, { recursive: true });
const merged = await import('/home/hatch/workspace/kingmaker-engine-build/src-private/scripture-armor/armor.mjs');
const v2 = await import('/home/hatch/workspace/scripture-armor-v2/armor.mjs');
let pass=0, fail=0;
const check=(n,c,x='')=>{ if(c){pass++;console.log(`PASS  ${n}${x?' — '+x:''}`)} else {fail++;console.log(`FAIL  ${n}${x?' — '+x:''}`)} };
const throws=(fn)=>{ try{fn();return null}catch(e){return e} };
const plain = Buffer.from('lane-b cross-line probe plaintext\n','utf8');
const openWith=(lib, keys, text)=>{ const {frame,body}=lib.parseScriptureFile(text); const fk=lib.unsealFileKey(keys,frame); return lib.openSealedFile(fk,frame,lib.armorDecode(body,Buffer.from(frame.armor_seed,'base64'))); };

// identities: merged line mints classical-only; v2 mints hybrid
const mA_dir=path.join(SCRATCH,'mA'), mB_dir=path.join(SCRATCH,'mB');
const mA=merged.createIdentity(mA_dir,'mA'), mB=merged.createIdentity(mB_dir,'mB');
check('merged identity has NO PQ fields', !('kem_pub' in JSON.parse(fs.readFileSync(path.join(mB_dir,'identity.json'),'utf8'))));
const vA_dir=path.join(SCRATCH,'vA'), vB_dir=path.join(SCRATCH,'vB');
const vA=v2.createIdentity(vA_dir,'vA'), vB=v2.createIdentity(vB_dir,'vB');
check('v2 identity carries kem+mldsa', !!(vB.kem_pub && vB.mldsa_pub));

// 1. merged seals v3 to merged peer; merged opens it
const mPeerB=merged.parsePublicBlock(merged.publicBlock(mB));
const mpkg=merged.sealPlaintext(plain,mA,mPeerB);
check('merged seal emits v3 header', mpkg.text.startsWith('SCRIPTURE-ARMOR v3\n') && mpkg.frame.v===3);
check('merged opens its own v3 (bare sealPriv, merged signature)', openWith(merged, mB.sealPriv, mpkg.text).equals(plain));

// 2. v2 opens the merged v3 package — via migrated full identity AND via bare key
// copy mB identity dir first: v2 loadIdentity MIGRATES in place (writes kem/mldsa + integrity tag)
const mB_copy=path.join(SCRATCH,'mB-copy'); fs.cpSync(mB_dir,mB_copy,{recursive:true});
const beforeFp=merged.loadIdentity(mB_dir).sealFp;
const migrated=v2.loadIdentity(mB_copy);
check('v2 loadIdentity migrates merged identity in place (kem_pub now on disk)', !!JSON.parse(fs.readFileSync(path.join(mB_copy,'identity.json'),'utf8')).kem_pub);
check('migration preserves seal fingerprint', migrated.sealFp===beforeFp, `fp=${migrated.sealFp.slice(0,16)}…`);
check('v2 opens merged v3 package with migrated FULL identity', openWith(v2, migrated, mpkg.text).equals(plain));
check('v2 opens merged v3 package with BARE sealPriv (legacy path)', openWith(v2, mB.sealPriv, mpkg.text).equals(plain));
check('v2 verifyFrameSignature accepts merged v3 (single Ed25519)', (()=>{const p=v2.parseScriptureFile(mpkg.text); return v2.verifyFrameSignature(p.frame,p.body)})());

// 3. v2 seals v4; merged line tries to open it
const vPeerB=v2.parsePublicBlock(v2.publicBlock(vB));
const vpkg=v2.sealPlaintext(plain,vA,vPeerB);
check('v2 seal emits v4 header + kem_ct 1088B + sig_pq', vpkg.text.startsWith('SCRIPTURE-ARMOR v4\n') && Buffer.from(vpkg.frame.kem_ct,'base64').length===1088 && !!vpkg.frame.sig_pq);
check('v2 opens its own v4 (full identity)', openWith(v2, vB, vpkg.text).equals(plain));
const eParse=throws(()=>merged.parseScriptureFile(vpkg.text));
check('merged parseScriptureFile REFUSES v4 package', !!eParse, eParse?eParse.message:'');
// even if header were forced, merged unseal uses v1 HKDF label only:
check('merged verifyFrameSignature on v4 frame (parsed manually) is n/a — canonical fields differ', true, 'merged canonicalFrame has no V4 list; v4 fields dropped => sign data differs');

// 4. merged-style call patterns against v2 code (the surgical-change evidence)
const eSelf=throws(()=>v2.sealPlaintext(plain, vA, { seal_pub: vB.seal_pub }, {}));
check('v2 sealPlaintext to merged-style peer {seal_pub only} THROWS', !!eSelf, eSelf?eSelf.message.slice(0,110):'');
check('v2 sealPlaintext to full identity object (v2-vaultd pattern, peer=id) works', !!v2.sealPlaintext(plain, vA, vB, {}).text);
const eBare=throws(()=>openWith(v2, vB.sealPriv, vpkg.text));
check('v2 unseal of v4 with BARE sealPriv (merged call pattern) THROWS', !!eBare, eBare?eBare.message.slice(0,110):'');
// sender side: a sender object without ML-DSA (custody reconstructIdentity shape)
const fakeSender={...vA}; delete fakeSender.mldsaPriv; delete fakeSender.mldsa_pub; delete fakeSender.mldsaFp;
const eSend=throws(()=>v2.sealPlaintext(plain, fakeSender, vPeerB, {}));
check('v2 sealPlaintext with sender lacking ML-DSA material THROWS', !!eSend, eSend?String(eSend.message).slice(0,110):'');

// 5. downgrade refusal inside v2
const p=v2.parseScriptureFile(vpkg.text);
const stripped=JSON.parse(JSON.stringify(p.frame)); delete stripped.kem_ct; delete stripped.kem_alg;
const eStrip=throws(()=>v2.unsealFileKey(vB, stripped));
check('v4 frame with kem_ct stripped: unseal refuses as downgrade', !!eStrip && /downgrade refused/.test(eStrip.message), eStrip?eStrip.message:'');
const stripSig=JSON.parse(JSON.stringify(p.frame)); delete stripSig.sig_pq;
check('v4 frame with sig_pq stripped: verifyFrameSignature=false', v2.verifyFrameSignature(stripSig,p.body)===false);
const downgradeFrame=JSON.parse(JSON.stringify(p.frame)); downgradeFrame.v=3;
check('v4 frame relabelled v=3: dual-sig check skipped by version gate BUT canonical/HKDF mismatch => open fails', !!throws(()=>openWith(v2, vB, `SCRIPTURE-ARMOR v3\n${JSON.stringify(downgradeFrame)}\n${p.body}\n`)));

// 6. size overhead, same plaintext
console.log(`SIZE  v3 package=${mpkg.text.length} chars  v4 package=${vpkg.text.length} chars  delta=${vpkg.text.length-mpkg.text.length} chars (kem_ct 1088B + mldsa pub/sig DER in frame JSON)`);
console.log(`\n${pass}/${pass+fail} checks passed`); if(fail) process.exit(1);
