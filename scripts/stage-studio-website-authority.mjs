// Creates a release-local role bundle. Never writes the active Kingmaker state,
// installs trust, creates an owner approval key, or starts a worker.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
const { values: a } = parseArgs({options:Object.fromEntries(
  ['staging-root','owner-public-key','owner-key-sha256','instance','tenant','capture-sha256','kev-candidate','kev-signer','kev-facts']
    .map(k=>[k,{type:'string'}])
)});
const hex = /^[a-f0-9]{64}$/;
const id = /^[A-Za-z0-9_-]{8,80}$/;
const hash = bytes=>createHash('sha256').update(bytes).digest('hex');
const pem = k => k.export({type:'spki',format:'pem'});
const der = k => k.export({type:'spki',format:'der'});
function readLocal(path, limit, secret=false) {
  if (!isAbsolute(path ?? '') || realpathSync(path)!==path) throw Error('Absolute canonical file required');
  const fd = openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const s=fstatSync(fd);
    if(!s.isFile()||s.uid!==process.getuid()||(s.mode & (secret?0o077:0o022))||!s.size||s.size>limit)
      throw Error('Untrusted or oversized local input');
    return readFileSync(fd);
  } finally { closeSync(fd); }
}
const root = a['staging-root'];
if (!isAbsolute(root??'') || resolve(root)!==root || realpathSync(root)!==root || !root.endsWith('/studio-website-staging'))
  throw Error('Use a dedicated private studio-website-staging directory');
const st = lstatSync(root);
if (!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o077)) throw Error('Private staging root required');
if (!id.test(a.instance??'') || !id.test(a.tenant??'') || !hex.test(a['capture-sha256']??''))
  throw Error('Explicit Studio instance, tenant, and exact signed capture digest required');
const ownerBytes=readLocal(a['owner-public-key'],8192);
if(!/^-----BEGIN PUBLIC KEY-----\r?\n/.test(ownerBytes.toString('ascii'))) throw Error('Owner public key only');
const owner=createPublicKey(ownerBytes);
if(owner.asymmetricKeyType!=='ed25519'||hash(der(owner))!==a['owner-key-sha256'])
  throw Error('Owner approval key fingerprint mismatch');
const authorities = [
  ['native-provider-signing-key.pem','nativeProviderObserverPublicKey'],
  ['observer-signing-key.pem','observerPublicKey'],
  ['renderer-signing-key.pem','rendererPublicKey'],
];
const cfg={scope:'website-draft-only',instanceId:a.instance,tenantId:a.tenant,
  managedWebsiteRoles:true,managedNativeRoleProcesses:true,managedSerial:true,
  approvalPublicKey:pem(owner),captureHelperSha256:a['capture-sha256']};
const outputs = [];
if (['kev-candidate','kev-signer','kev-facts'].some(k=>a[k])) {
  const staged=JSON.parse(readLocal(a['kev-candidate'],16384,true));
  const keyBytes=readLocal(a['kev-signer'],8192,true);
  const key=createPrivateKey(JSON.parse(keyBytes).privateKey);
  const pub=createPublicKey(key);
  const expected=staged.kevPreview;
  if(key.asymmetricKeyType!=='ed25519'||der(owner).equals(der(pub)) ||
     expected?.enabled!==false || expected.scope!=='website-preview-advisory-only' ||
     !der(pub).equals(der(createPublicKey(expected.leasePublicKey))) ||
     !a['kev-facts']?.trim() || Buffer.byteLength(a['kev-facts'])>1536)
    throw Error('Invalid staged Kev role');
  const runtime=expected.runtime;
  for(const [path,pin,limit] of [[runtime.launcher,runtime.launcherSha,256*1024],
      [join(runtime.launcher,'../offline_worker.py'),runtime.workerSha,256*1024],
      [runtime.python,runtime.pythonSha,64*1024*1024]]) {
    if(!hex.test(pin??'')||hash(readLocal(path,limit))!==pin) throw Error('Kev runtime pin mismatch');
  }
  cfg.kevPreview={enabled:true,scope:expected.scope,leasePublicKey:pem(pub),runtime,localWebsiteFacts:a['kev-facts']};
  outputs.push(['kev-intake-signer.json',keyBytes]);
}
for (const [file,name] of authorities) {
  const pair=generateKeyPairSync('ed25519');
  cfg[name]=pem(pair.publicKey);
  outputs.push([file,pair.privateKey.export({type:'pkcs8',format:'pem'})]);
}
const destination=join(root,'studio-website');
mkdirSync(destination,{mode:0o700});
for (const [file,content] of outputs)
  writeFileSync(join(destination,file),content,{mode:0o600,flag:'wx'});
writeFileSync(join(destination,'authority.json'),JSON.stringify(cfg,null,2)+'\n',{mode:0o600,flag:'wx'});
console.log(JSON.stringify({staged:true,assignedOwner:a['owner-key-sha256'],kevStaged:!!cfg.kevPreview,activated:false}));
