// A published archive's identity is separate from a repository's default branch.
// Registry JSON is data. This module neither fetches archives nor grants execution.
const registry = 'https://registry.npmjs.org';
const fullName = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const version = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/;
const sha = /^[a-f0-9]{40}$/;
const sri = /^sha512-([A-Za-z0-9+/]{86}==)$/;
const provenanceType = 'https://slsa.dev/provenance/v1';
const unavailable = (reason) => ({state:'held',reason,executable:false});

function withDeadline(){
  return AbortSignal.timeout(12_000);
}
async function json(url,{fetchImpl,signal,limit}) {
  const response=await fetchImpl(url,{signal,redirect:'error',headers:{accept:'application/json'}});
  const reader=response.body?.getReader();
  if(!response.ok||!reader) {
    await reader?.cancel();
    throw Error('registry metadata unavailable: '+response.status);
  }
  const pieces=[];let bytes=0;
  try {
    while (true) {
      const {value,done}=await reader.read();
      if(done)break;
      bytes+=value.byteLength;
      if(bytes>limit)throw Error('registry metadata exceeded size limit');
      pieces.push(value);
    }
    return JSON.parse(Buffer.concat(pieces).toString('utf8'));
  } catch(e) {
    try {await reader.cancel();} catch {}
    throw e;
  } finally {
    reader.releaseLock();
  }
}

export async function reviewNpmRelease({declared,reference,sourceCommit,fetchImpl=fetch}={}) {
  const name=declared?.name;
  const tag=declared?.version;
  if(typeof name!=='string'||!fullName.test(name)||!version.test(tag??'')||
     !sha.test(sourceCommit??'')||typeof reference?.owner!=='string'||typeof reference?.repo!=='string'||
     !/^[a-z0-9_.-]{1,100}$/i.test(reference.owner)||!/^[a-z0-9_.-]{1,100}$/i.test(reference.repo)) {
    return unavailable('expected a simple npm name, exact version and GitHub commit');
  }
  const prefix=('/'+reference.owner+'/'+reference.repo).toLowerCase();
  const signal=withDeadline();
  try {
    const entry=await json(registry+'/'+name+'/'+tag,{fetchImpl,signal,limit:131_072});
    const match=sri.exec(entry?.dist?.integrity??'');
    const source=new URL(String(entry?.repository?.url??'').replace(/^git\+/, ''));
    const expectedTar=registry+'/'+name+'/-/'+name+'-'+tag+'.tgz';
    const expectedAttest=registry+'/-/npm/v1/attestations/'+name+'@'+tag;
    const bin=(typeof entry?.bin==='string'?entry.bin:entry?.bin?.[declared.command])?.replace(/^\.\//,'');
    const expectedDir=declared.manifestPath.includes('/')?declared.manifestPath.slice(0,-'/package.json'.length):'';
    if(entry.name!==name||entry.version!==tag||!match||entry.dist.tarball!==expectedTar||
       source.origin!=='https://github.com'||source.username||source.password||source.search||source.hash||
       source.pathname.toLowerCase().replace(/\.git$/,'')!==prefix||
       (entry.repository.directory??'')!==expectedDir||bin!==declared.entry) {
      return unavailable('published package identity or CLI differs from the reviewed repository interface');
    }
    const digest=Buffer.from(match[1],'base64').toString('hex');
    const base={package:name,version:tag,tarball:expectedTar,integrity:entry.dist.integrity,sourceCommit,executable:false};
    if(entry.dist?.attestations?.url!==expectedAttest)return {...base,state:'held',reason:'published source attestation required'};
    const doc=await json(expectedAttest,{fetchImpl,signal,limit:262_144});
    const att=doc.attestations?.find?.(a=>a?.predicateType===provenanceType);
    const envelope=att?.bundle?.dsseEnvelope;
    if(typeof envelope?.payload!=='string'||envelope.payload.length>65_536||!envelope.signatures?.length) {
      return {...base,state:'held',reason:'no bounded provenance statement'};
    }
    const statement=JSON.parse(Buffer.from(envelope.payload,'base64'));
    const uri='git+https://github.com'+prefix+'@';
    const dep=statement.predicate?.buildDefinition?.resolvedDependencies?.find?.(d=>
      typeof d?.uri==='string'&&d.uri.toLowerCase().startsWith(uri+'refs/')&&sha.test(d.digest?.gitCommit??''));
    if(statement.predicateType!==provenanceType||!dep||
       !statement.subject?.some?.(s=>s.name==='pkg:npm/'+name+'@'+tag&&s.digest?.sha512===digest)){
      return {...base,state:'held',reason:'provenance statement does not match package digest and source repository'};
    }
    const releaseCommit=dep.digest.gitCommit;
    return {...base,releaseCommit,attestationUrl:expectedAttest,
      provenanceCryptographicallyVerified:false,
      state:releaseCommit===sourceCommit?'awaiting-signature-verification':'source-commit-mismatch',
      reason:releaseCommit===sourceCommit
        ?'Verify the signed release provenance before any installation.'
        :'The installed package must be reviewed at its release commit, not the moving default branch.'};
  } catch(e) {
    return unavailable(String(e?.message??'registry review failed').slice(0,160));
  }
}
