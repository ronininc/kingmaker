import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reviewNpmRelease} from '../lib/repo-npm-release.mjs';
const sourceCommit='a'.repeat(40),releaseCommit='b'.repeat(40);
const declared={name:'vite',version:'8.4.2',command:'vite',entry:'bin/vite.js',manifestPath:'packages/vite/package.json'};
const reference={owner:'vitejs',repo:'vite'};
const root='https://registry.npmjs.org', attest=root+'/-/npm/v1/attestations/vite@8.4.2', metadata=root+'/vite/8.4.2';
const hash=Buffer.alloc(64,21), integrity='sha512-'+hash.toString('base64');
const fixture=(options={})=>{
 const p={
   name:'vite',version:'8.4.2',repository:{url:'git+https://github.com/vitejs/vite.git',directory:'packages/vite'},
   bin:{vite:'bin/vite.js'},dist:{integrity,tarball:root+'/vite/-/vite-8.4.2.tgz',attestations:{url:attest}},
 };
 for (const [key,value] of Object.entries(options.dist??{}))p.dist[key]=value;
 const predicateType='https://slsa.dev/provenance/v1';
 const data={predicateType,subject:[{name:'pkg:npm/vite@8.4.2',digest:{sha512:options.hash??hash.toString('hex')}}],
  predicate:{buildDefinition:{resolvedDependencies:[{uri:'git+https://github.com/vitejs/vite@refs/heads/main',
    digest:{gitCommit:options.commit??releaseCommit}}]}}};
 const responses=new Map([[metadata,p],[attest,{attestations:[{predicateType,bundle:{dsseEnvelope:{
   payload:Buffer.from(JSON.stringify(data)).toString('base64'),signatures:[{sig:'unverified-fixture'}]}}}]}]]);
 const seen=[];
 const fetchImpl=async (url,init)=>{seen.push(url);assert.equal(init.redirect,'error');assert.ok(responses.has(url));return Response.json(responses.get(url));};
 return {input:{declared,reference,sourceCommit,fetchImpl},seen};
};
test('inspects bounded metadata, not the executable archive, and detects source mismatch',async()=>{
 const {input,seen}=fixture();
 const r=await reviewNpmRelease(input);
 assert.deepEqual(seen,[metadata,attest]);assert.equal(r.state,'source-commit-mismatch');assert.equal(r.releaseCommit,releaseCommit);
 assert.equal(r.provenanceCryptographicallyVerified,false);assert.equal(r.executable,false);
});
test('matching source still cannot run until signatures are checked',async()=>{
 const {input}=fixture({commit:sourceCommit});const r=await reviewNpmRelease(input);
 assert.equal(r.state,'awaiting-signature-verification');assert.equal(r.executable,false);
});
test('unrelated digests and alternate download hosts cannot proceed',async()=>{
 const wrong=fixture({hash:'f'.repeat(128)});const r=await reviewNpmRelease(wrong.input);assert.equal(r.state,'held');
 const host=fixture({dist:{tarball:'https://example.com/vite.tgz'}});assert.equal((await reviewNpmRelease(host.input)).state,'held');
 assert.deepEqual(host.seen,[metadata]);
});
