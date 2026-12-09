import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import {mkdir,mkdtemp,realpath,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {verifyLauncherPortableInstall} from '../lib/verify-launcher-portable-install.mjs';
import {stageVerifiedLauncherPreview,openVerifiedAppPreview} from '../lib/app-preview-store.mjs';

test('only signed planned, intact, unexpired installed calculator is accepted',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'verified-launcher-install-')));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const installId='c'.repeat(32),relativePath=installId+'/calculator.html',path=join(root,relativePath),body=Buffer.from('<!doctype html><title>Calculator</title>');
 await mkdir(join(root,installId));await writeFile(path,body);
 const scope='ronin.plugin-install-receipt/1',now=1796800000000;
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const expected={library:'ronin-skill-library',id:'calculator-qa',version:'1.0.0',repository:'https://github.com/vitejs/vite',
  sourceCommit:'a'.repeat(40),catalogSha256:'b'.repeat(64),selectionNonce:randomUUID(),
  packageSha256:createHash('sha256').update(body).digest('hex')};
 const row={...expected,schema:scope,installId,relativePath,installedAtMs:now-1000,expiresAtMs:now+1000};
 const envelope=(patch,key=privateKey)=>{
  const raw=Buffer.from(JSON.stringify({...row,...patch}));
  return {payload:raw.toString('base64'),signature:sign(null,Buffer.concat([Buffer.from(scope+'\0'),raw]),key).toString('base64')};
 };
 const input={launcherKey:publicKey.export({type:'spki',format:'pem'}),installationRoot:root,expected,now};
 assert.equal((await verifyLauncherPortableInstall({...input,envelope:envelope({})})).path,path);
 await assert.rejects(verifyLauncherPortableInstall({...input,envelope:envelope({selectionNonce:randomUUID()})}),/selection/);
 await assert.rejects(verifyLauncherPortableInstall({...input,envelope:envelope({catalogSha256:'d'.repeat(64)})}),/selection/);
 await assert.rejects(verifyLauncherPortableInstall({...input,envelope:envelope({expiresAtMs:now})}),/expired/);
 await assert.rejects(verifyLauncherPortableInstall({...input,envelope:envelope({relativePath:'../calculator.html'})}),/invalid/);
 await assert.rejects(verifyLauncherPortableInstall({...input,envelope:envelope({},generateKeyPairSync('ed25519').privateKey)}),/signature/);
 await writeFile(path,'changed calculator');
 await assert.rejects(verifyLauncherPortableInstall({...input,envelope:envelope({})}),/bytes changed/);
 await writeFile(path,body);
 const appPath=join(root,installId,'app.html');
 await rename(path,appPath);
 const native=envelope({relativePath:installId+'/app.html'});
 assert.equal((await verifyLauncherPortableInstall({...input,envelope:native,lane:'native-portable'})).path,appPath);
 await assert.rejects(verifyLauncherPortableInstall({...input,envelope:native}),/invalid/);
 const state=join(root,'kingmaker-state'),conversation=randomUUID();
 await mkdir(state);
 const staged=await stageVerifiedLauncherPreview({state,conversation,expected:{...expected,conversation},launcherKey:input.launcherKey,
   installationRoot:root,envelope:native,lane:'native-portable',now});
 assert.equal(staged.origin,'launcher-portable-install');
 assert.equal((await openVerifiedAppPreview({state,conversation,source:'typed',text:'Open the latest verified app in K Browser'})).preview.sha256,expected.packageSha256);
 assert.equal((await openVerifiedAppPreview({state,conversation:randomUUID(),source:'typed',text:'Open the latest verified app in K Browser'})).preview,null);
 await assert.rejects(stageVerifiedLauncherPreview({state,conversation,expected:{...expected,conversation:randomUUID()},launcherKey:input.launcherKey,
   installationRoot:root,envelope:native,lane:'native-portable',now}),/identity/);
});
