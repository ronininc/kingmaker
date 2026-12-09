import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {createGitHubSharedAssetsRelay} from '../lib/github-shared-assets-relay.mjs';
const libs=['ronin-skill-library','kingmaker-brain-library'];
const source='https://github.com/vitejs/vite';
const bytes=Buffer.from('<title>Calculator</title>');
const packageSha256=createHash('sha256').update(bytes).digest('hex');
function seed(tamper=false){
 const calls=[],wire=new Map(),policy={};let now=1796800000000;
 const asset={library:libs[0],id:'calculator',version:'1.0.0',kind:'local-tool-plugin',state:'admitted',action:'build-static-app',
  sourceCommit:'a'.repeat(40),repository:source,packageSha256};
 for(const library of libs){
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const payload=Buffer.from(JSON.stringify({schema:'ronin.plugin-catalog/1',library,sequence:1,issuedAtMs:now-5000,expiresAtMs:now+5_000,
   entries:library===asset.library?[asset]:[]}));
  const signature=sign(null,Buffer.concat([Buffer.from('ronin.plugin-catalog/1\0'),payload]),privateKey);
  wire.set('fixture/'+library+'.json',Buffer.from(JSON.stringify({payload:payload.toString('base64'),signature:signature.toString('base64')})));
  policy[library]={repository:'ronininc/test-only',commit:'b'.repeat(40),root:'fixture',publicKeyPem:publicKey.export({type:'spki',format:'pem'}),allowedRepositories:[source]};
 }
 wire.set('fixture/packages/'+packageSha256+'.html',tamper?Buffer.from('different'):bytes);
 return {calls,asset,expire:()=>{now+=6000;},relay:createGitHubSharedAssetsRelay({ownerPolicy:policy,now:()=>now,readBlob:async req=>{
   calls.push(req);
   assert.equal(req.repository,'ronininc/test-only');assert.equal(req.commit,'b'.repeat(40));
   return wire.get(req.path);
  }})};
}
test('only pinned GitHub metadata fetched by refresh; explicit exact selection fetches the package',async()=>{
 const f=seed();
 await assert.rejects(f.relay.acquirePortable(f.asset),/latest/);
 assert.equal((await f.relay.refresh()).rowCount,1);
 assert.equal(f.calls.length,2);
 await assert.rejects(f.relay.acquirePortable({...f.asset,version:'2.0.0'}),/not admitted/);
 assert.equal(f.calls.length,2);
 assert.deepEqual(await f.relay.acquirePortable(f.asset),bytes);
 assert.equal(f.calls.length,3);
});
test('relay rejects a modified package and a stale approved record',async()=>{
 const f=seed(true);
 await f.relay.refresh();
 await assert.rejects(f.relay.acquirePortable(f.asset),/hash/);
 const other=seed();
 await other.relay.refresh();other.expire();
 await assert.rejects(other.relay.acquirePortable(other.asset),/metadata/);
 assert.equal(other.calls.length,2);
});
