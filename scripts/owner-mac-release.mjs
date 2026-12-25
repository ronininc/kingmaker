#!/usr/bin/env node
// Local macOS release operator. Never imports or uploads private key material.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { readFile, lstat, realpath, mkdtemp, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { verifyParts, issuanceProblems } from '../lib/release-manifest.mjs';
import { verifyManifestBytes } from '../lib/release-signing.mjs';
import { RELEASE_PUBLIC_KEY_PEM } from '../lib/release-pubkey.mjs';
import { verifyCandidateReceipt } from './release-candidate-receipt.mjs';
import { verifyStagedRelease, treeHash } from './release-gate.mjs';
import { RECORD_FILE, RECORD_SIG_FILE, releaseRecordProblems } from './release-record.mjs';
const exec=promisify(execFile);
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const repo='ronininc/Kingmaker';
const manifestName='kingmaker-manifest.json', sigName=manifestName+'.sig';
const clean=/^[A-Za-z0-9][A-Za-z0-9._-]{0,160}$/;
const tagPattern=/^v(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const inside=(parent,child)=>{const p=relative(parent,child);return p===''||(!p.startsWith('..')&&!p.startsWith('/'));};
const bad=message=>{throw new Error(message);};
async function exactFile(dir,name){
 if(!clean.test(name)||name.includes('..'))bad('Invalid asset filename');
 const p=join(dir,name), st=await lstat(p);
 if(!st.isFile()||await realpath(p)!==p||st.size<1)bad('Asset must be a nonempty regular file: '+name);
 return { name,p,size:st.size };
}
async function hash(p){
 const h=createHash('sha256'); for await(const b of createReadStream(p))h.update(b);return h.digest('hex');
}
export function compareTags(a,b){
 if(!tagPattern.test(a)||!tagPattern.test(b))bad('Expected stable vMAJOR.MINOR.PATCH tags');
 const av=a.slice(1).split('.').map(Number),bv=b.slice(1).split('.').map(Number);
 return av[0]-bv[0]||av[1]-bv[1]||av[2]-bv[2];
}
export function checkAssetReceipt(expected,actual){
 if(!Array.isArray(actual)||expected.length!==actual.length)bad('Draft asset count differs from the verified local set');
 const by=new Map(actual.map(x=>[x.name,x]));
 if(by.size!==actual.length)bad('Duplicate remote asset name');
 for(const a of expected){
  const b=by.get(a.name);
  if(!b||b.state!=='uploaded'||a.size!==b.size||b.digest!=='sha256:'+a.sha256)bad('Draft asset failed byte read-back: '+a.name);
 }
}
async function tool(cmd,args,opts={}){
 try{return (await exec(cmd,args,{maxBuffer:1024*1024,timeout:10*60*1000,...opts})).stdout.trim();}
 catch {bad(`${basename(cmd)} failed while running ${args.slice(0,2).join(' ')}; no promotion will continue`);}
}
async function checkOrSign(dir,mode,manifest,{run,publicKey}){
 const mf=join(dir,manifestName);
 if(mode==='sign'){
  const location=process.env.KINGMAKER_RELEASE_SIGNING_KEY;
  if(!location)bad('Set KINGMAKER_RELEASE_SIGNING_KEY to the existing local offline signing key path. Do not paste the key.');
  const stat=await lstat(location), p=await realpath(location);
  if(!stat.isFile()||(stat.mode&0o077)!==0||stat.uid!==process.getuid()||inside(root,p)||inside(dir,p))bad('The owner-only signing key must live outside source and release folders.');
  await run(process.execPath,[join(root,'scripts/kingmaker-release-sign.mjs'),'sign','--manifest',mf,'--key',p]);
 }
 const sig=await exactFile(dir,sigName);
 if(sig.size>16384||!verifyManifestBytes(manifest,await readFile(sig.p,'utf8'),publicKey))bad('Manifest has no valid signature under the pinned Ronin release key');
 return sig;
}
// The app is a Kingmaker.app, or "parts": then it is taken out of the release itself and has to be the one in the receipt.
// One unpacked copy is enough that way, and everything below looks at the very bytes that ship. The second argument is
// for tests; the command line cannot set it.
export async function workflow(args,tools={}){
 const stage=args[2]==='parts'?join(await realpath(args[1]),'.gate-stage'):null;
 try{return await release(args,stage,tools);}finally{if(stage)await rm(stage,{recursive:true,force:true});}
}
async function release([mode,dirArg,appArg,launcherArg,notesArg,acceptanceArg,...rest],stage,{platform=process.platform,run=tool,publicKey=RELEASE_PUBLIC_KEY_PEM,probe,print=console.log}){
 if(platform!=='darwin'||rest.length||!['check','sign','publish'].includes(mode)||![dirArg,appArg,launcherArg,notesArg,acceptanceArg].every(Boolean))bad('Usage: node scripts/owner-mac-release.mjs check|sign|publish <release-dir> <Kingmaker.app | parts> <Ronin Launcher.app | none> <notes-file> <native-acceptance.json>');
 const dir=await realpath(dirArg), launcher=launcherArg==='none'?null:await realpath(launcherArg);
 let app=stage?null:await realpath(appArg);
 const mf=await exactFile(dir,manifestName);
 if(mf.size>1048576)bad('Manifest exceeds the release format bound');
 const bytes=await readFile(mf.p), m=JSON.parse(bytes);
 if(!tagPattern.test(m.tag)||m.tag!=='v'+m.version)bad('Release manifest tag/version mismatch');
 // Kingmaker stands alone; the Launcher is private. The argument and the manifest must agree on whether one is here.
 if(Boolean(m.launcher)!==Boolean(launcher))bad(m.launcher?'This release pins a Launcher: name its app':'This release carries no Launcher: pass none');
 const issuance=issuanceProblems(m,{required:true});
 if(issuance.length)bad(issuance.join('; '));
 const identity=JSON.parse(await readFile(join(root,'lib/release-identity.json'),'utf8'));
 const devPins=(identity.alsoAccepted??[]).filter(x=>typeof x.name==='string'&&x.name.startsWith('Developer ID Application:')&&/^[a-f0-9]{40}$/i.test(x.sha1??'')).map(x=>'certificate leaf = H\"'+x.sha1+'\"');
 if(!devPins.length)bad('No pinned Developer ID identity is configured');
 const proof=JSON.parse(await readFile(acceptanceArg,'utf8'));
 if(!['ronin.kingmaker.production-acceptance/1','ronin.kingmaker.owner-staging/1'].includes(proof.schema)||proof.tag!==m.tag)bad('Candidate proof does not match the intended release');
 if(mode==='publish'&&(proof.schema!=='ronin.kingmaker.production-acceptance/1'||
  (launcher?proof.launcherInstall:proof.standaloneInstall)!==true||proof.macAppLaunch!==true||proof.uniqueDevicePairing!==true||proof.relaunch!==true))bad('Fresh install, native relaunch, and distinct device pairing acceptance are required before publication');
 for(const pin of m.parts)await exactFile(dir,pin.name);
 const gate=async(more)=>{
  const result=await verifyStagedRelease({manifest:m,partsDir:dir,requireIssuance:true,expectedAppTreeSha256:proof.candidate?.appTreeSha256,probe,...more});
  if(!result.ok)bad(result.problems.join('; '));
  return result.checks.extracted.app;
 };
 if(stage){await rm(stage,{recursive:true,force:true});app=await gate({stageDir:stage,keepStage:true});}
 for(const [p,id] of [[app,'com.ronininc.solghost'],...(launcher?[[launcher,'org.ronininc.launcher']]:[])]){
  if(!p.endsWith('.app'))bad('Expected actual app bundles');
  await run('/usr/bin/codesign',['--verify','--deep','--strict','-R=identifier "'+id+'" and anchor apple generic and ('+devPins.join(' or ')+')',p]);
  await run('/usr/bin/xcrun',['stapler','validate',p]);
  await run('/usr/sbin/spctl',['-a','-vv','-t','execute',p]);
 }
 if(compareTags(m.tag,'v4.6.0')>=0){
  if(launcher){
   const launcherVersion=await run('/usr/libexec/PlistBuddy',['-c','Print :CFBundleShortVersionString',join(launcher,'Contents','Info.plist')]);
   if(compareTags('v'+launcherVersion,'v0.3.23')<0)bad('This release needs Launcher 0.3.23 or newer for per-install identity');
  }
  const helper=join(app,'Contents','MacOS','KingmakerInstallIdentity');
  const st=await lstat(helper);
  if(!st.isFile()||!(st.mode&0o111)||await realpath(helper)!==helper)bad('The sealed native device identity helper is required');
  await run('/usr/bin/codesign',['--verify','--strict','-R=identifier "com.ronininc.solghost.install-identity" and anchor apple generic and ('+devPins.join(' or ')+')',helper]);
 }
 const verified=verifyCandidateReceipt(app,proof.candidate);
 if(!verified.ok)bad('Acceptance receipt describes different app bytes');
 const l=launcher?await exactFile(dir,m.launcher.archive):null;
 if(l){
  if(l.size!==m.launcher.size||await hash(l.p)!==m.launcher.sha256||
     proof.launcherArchiveSha256!==m.launcher.sha256)bad('Launcher archive differs from its manifest or acceptance receipt');
  if(m.launcher.url)bad('Use the paired Launcher ZIP from this release, not an unrelated URL');
 }
 const mid=await realpath(await mkdtemp(join(tmpdir(),'kingmaker-release-preflight-')));
 try{
  if(l){
  const listing=await run('/usr/bin/tar',['-tf',l.p]);
  if(!listing||listing.split('\n').some(x=>!x.startsWith('Ronin Launcher.app/')||x.split('/').includes('..')))bad('Launcher ZIP must contain only the expected app tree');
  const wrapped=join(mid,'launcher');
  await run('/usr/bin/ditto',['-x','-k',l.p,wrapped]);
  const unpacked=join(wrapped,'Ronin Launcher.app');
  if(await realpath(unpacked)!==unpacked||treeHash(unpacked).hash!==treeHash(launcher).hash)bad('Launcher ZIP does not reproduce the accepted app');
  await run('/usr/bin/codesign',['--verify','--deep','--strict',unpacked]);
  }
  if(!stage)await gate({sourceApp:app,stageDir:join(mid,'stage')});
 }finally{await rm(mid,{recursive:true,force:true});}
 if(stage)await rm(stage,{recursive:true,force:true}); // not needed any more, and the upload takes long
 const sig=await checkOrSign(dir,mode,bytes,{run,publicKey});
 const assets=[mf,sig,...(l?[l]:[])];
 for(const pin of m.parts)assets.push(await exactFile(dir,pin.name));
 for(const a of assets){if(a.size>=2147483648)bad('GitHub asset is too large: '+a.name);a.sha256=await hash(a.p);}
 // The installer people download, the checksums, and the signed list the site needs before it offers any of it.
 const dmgName=`Kingmaker-Installer-${m.tag}.dmg`;
 if(mode==='publish'||existsSync(join(dir,dmgName))){
  const dmg=await exactFile(dir,dmgName);
  await run('/usr/bin/codesign',['--verify','--strict','-R=anchor apple generic and ('+devPins.join(' or ')+')',dmg.p]);
  await run('/usr/bin/xcrun',['stapler','validate',dmg.p]);
  const listed=[dmg,await exactFile(dir,'SHA256SUMS')];
  const record=[await exactFile(dir,RECORD_FILE),await exactFile(dir,RECORD_SIG_FILE)];
  for(const a of [...listed,...record])a.sha256=await hash(a.p);
  assets.push(...listed);
  const wrong=releaseRecordProblems({bytes:await readFile(record[0].p),signature:await readFile(record[1].p,'utf8'),repo,tag:m.tag,assets});
  if(wrong.length)bad(wrong.join('; '));
  assets.push(...record);
 }
 if(mode!=='publish'){print(`${m.tag} verified locally. Nothing uploaded or published.`);return;}
 const notes=await realpath(notesArg);
 if(!(await lstat(notes)).isFile())bad('Expected explicit release notes file');
 if(process.env.KINGMAKER_CONFIRM_PUBLISH!==m.tag)bad('Set KINGMAKER_CONFIRM_PUBLISH to the exact tag for a production publish');
 const latest=await run('gh',['api',`repos/${repo}/releases/latest`,'--jq','.tag_name']);
 if(compareTags(m.tag,latest)<=0)bad('Refusing an equal or older production release');
 const tag=await run('gh',['api',`repos/${repo}/git/ref/tags/${m.tag}`,'--jq','.object | [.type,.sha]|@tsv']);
 const [type,sha]=tag.split(/\s+/);
 const commit=type==='commit'?sha:type==='tag'?await run('gh',['api',`repos/${repo}/git/tags/${sha}`,'--jq','.object.sha']):null;
 if(commit!==m.issuance.tree.commit)bad('GitHub release tag does not identify the accepted source commit');
 // A failed upload stays a draft; never overwrite existing assets, nor flip latest early.
 await run('gh',['release','create',m.tag,'--repo',repo,'--draft','--verify-tag','--title','Kingmaker '+m.version,'--notes-file',notes,...assets.map(a=>a.p)],{timeout:6*60*60*1000});
 const draft=JSON.parse(await run('gh',['api',`repos/${repo}/releases`,'--paginate','--slurp','--jq',`[.[][] | select(.tag_name=="${m.tag}" and .draft == true)][0]`]));
 if(!Number.isSafeInteger(draft?.id)||!draft.draft)bad('Cannot read back the draft');
 checkAssetReceipt(assets,draft.assets);
 const before=await run('gh',['api',`repos/${repo}/releases/latest`,'--jq','.tag_name']);
 if(compareTags(m.tag,before)<=0)bad('A newer release appeared while staging; draft remains unpublished');
 await run('gh',['release','edit',m.tag,'--repo',repo,'--draft=false','--latest']);
 const live=JSON.parse(await run('gh',['api',`repos/${repo}/releases/latest`]));
 if(live.tag_name!==m.tag||live.draft||live.prerelease)bad('Production read-back disagrees; inspect GitHub release state');
 checkAssetReceipt(assets,live.assets);
 print(`Production feed serves ${m.tag}; signed assets verified. The site offers it once its own check of the signed release record passes.`);
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))workflow(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
