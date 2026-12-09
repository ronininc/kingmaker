import {createHash, createPublicKey, verify} from 'node:crypto';
import {open, realpath} from 'node:fs/promises';
import {constants as fs} from 'node:fs';
import {isAbsolute, join} from 'node:path';

const SCHEMA='ronin.plugin-install-receipt/1';
const SCOPE=Buffer.from(SCHEMA+'\0');
const MAX_RECEIPT=4096, MAX_HTML=256*1024;
const sha256=b=>createHash('sha256').update(b).digest('hex');
const NONCE=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SHA=/^[a-f0-9]{64}$/;
const ID=/^[a-f0-9]{32}$/;
const str=(s,re)=>typeof s==='string'&&re.test(s);
function decode(s, max){
 if(typeof s!=='string'||s.length>Math.ceil(max/3)*4)throw Error('invalid receipt encoding');
 const b=Buffer.from(s,'base64');
 if(b.length>max||s!==b.toString('base64'))throw Error('invalid receipt encoding');
 return b;
}

// Accept only expected selection data obtained by the host from the verified
// catalog, not fields furnished by a webpage, package, prompt, or Launcher.
export async function verifyLauncherPortableInstall({envelope,launcherKey,installationRoot,expected,lane='calculator-qa',now=Date.now()}={}) {
 if(typeof installationRoot!=='string'||!isAbsolute(installationRoot)||
    !str(expected?.selectionNonce,NONCE)||!str(expected?.catalogSha256,SHA)||
    !str(expected?.packageSha256,SHA))throw Error('missing trusted portable install expectation');
 const basename=lane==='native-portable'?'app.html':lane==='calculator-qa'?'calculator.html':null;
 if(!basename)throw Error('unsupported installation lane');
 const payload=decode(envelope?.payload,MAX_RECEIPT), sig=decode(envelope?.signature,64);
 const key=createPublicKey(launcherKey);
 if(key.asymmetricKeyType!=='ed25519'||sig.length!==64||
    !verify(null,Buffer.concat([SCOPE,payload]),key,sig))throw Error('Launcher receipt signature rejected');
 const row=JSON.parse(payload.toString('utf8'));
 for(const field of ['library','id','version','repository','sourceCommit','packageSha256','catalogSha256','selectionNonce'])
  if(typeof row[field]!=='string'||row[field]!==expected[field])throw Error('Launcher receipt does not match the selection');
 if(row.schema!==SCHEMA||!str(row.installId,ID)||row.relativePath!==row.installId+'/'+basename||
    !Number.isSafeInteger(row.installedAtMs)||!Number.isSafeInteger(row.expiresAtMs)||
    row.installedAtMs>now||row.expiresAtMs<=now||row.expiresAtMs-row.installedAtMs>600_000)
  throw Error('invalid or expired Launcher receipt');
 const canonicalRoot=await realpath(installationRoot);
 if(canonicalRoot!==installationRoot)throw Error('portable install root not canonical');
 const path=join(canonicalRoot,row.relativePath);
 if(await realpath(path)!==path)throw Error('portable installed path not canonical');
 const handle=await open(path,fs.O_RDONLY|fs.O_NOFOLLOW|fs.O_NONBLOCK);
 try {
  const st=await handle.stat();
  if(!st.isFile()||st.size<1||st.size>MAX_HTML)throw Error('invalid portable installed file');
  const bytes=Buffer.alloc(st.size+1);
  let offset=0;
  while(offset<bytes.length){
   const read=await handle.read(bytes,offset,bytes.length-offset,null);
   if(!read.bytesRead)break;
   offset+=read.bytesRead;
  }
  if(offset!==st.size||sha256(bytes.subarray(0,offset))!==expected.packageSha256)
   throw Error('portable installed bytes changed');
  return {installationId:row.installId, path, packageSha256:row.packageSha256};
 } finally {await handle.close();}
}
