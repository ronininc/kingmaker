// A portable, offline document from the exact checked Vite build. This
// doesn't register an HTML asset with the browser or grant app permissions.
import {createHash} from 'node:crypto';
import {lstat,readFile,realpath,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
const hash=(value,encoding='hex')=>createHash('sha256').update(value).digest(encoding);
const asset=/^assets\/[a-zA-Z0-9_-]+\.js$/;
const top=/^\/private\/tmp\/km-[A-Za-z0-9._-]+\/dist\/index\.html$/;

export async function exportOfflineAppPreview(output) {
 if(!top.test(output?.index??'')||!Array.isArray(output.files)||output.files.length!==2||
    hash(JSON.stringify(output.files))!==output.outputSha256)throw Error('verified two-file static output required');
 const dist=dirname(output.index),root=dirname(dist),values=new Map();
 if(await realpath(dist)!==dist||await realpath(root)!==root)throw Error('noncanonical preview location');
 const receipt=join(root,'behavior-receipt.json');
 const check=await lstat(receipt);
 if(!check.isFile()||check.size>4096)throw Error('invalid app behavior receipt');
 const behavior=JSON.parse(await readFile(receipt,'utf8'));
 if(behavior?.schema!=='kingmaker.static-app-behavior/1'||behavior.verified!==true||
    behavior.outputSha256!==output.outputSha256)throw Error('matching app behavior receipt required');
 for(const [name,size,digest] of output.files) {
  if((name!=='index.html'&&!asset.test(name))||values.has(name)||
     !Number.isSafeInteger(size)||size<1||size>1024*1024)throw Error('unsupported app preview component');
  const file=join(dist,name);
  if(await realpath(file)!==file)throw Error('linked preview component not allowed');
  const stat=await lstat(file);if(!stat.isFile()||stat.size!==size)throw Error('preview component changed');
  const bytes=await readFile(file);if(hash(bytes)!==digest)throw Error('preview component checksum mismatch');
  values.set(name,new TextDecoder('utf-8',{fatal:true}).decode(bytes));
 }
 const source=values.get('index.html');
 const tag=/<script type="module" crossorigin src="\/(assets\/[A-Za-z0-9_-]+\.js)"><\/script>/i;
 const script=source?.match(tag);
 const code=script&&values.get(script[1]);
 if(!code||/<\/script/i.test(code)||!/<head>/i.test(source)||!/<\/body>/i.test(source)||
    (source.match(/<script\b/gi)??[]).length!==1||/<meta\b[^>]*http-equiv/i.test(source))throw Error('unsupported app preview page');
 const csp="default-src 'none'; script-src 'sha256-"+hash(code,'base64')+
  "'; style-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'";
 const page=source.replace(/<head>/i,'<head><meta http-equiv="Content-Security-Policy" content="'+csp+'">')
   .replace(tag,'').replace(/<\/body>/i,()=>'<script>'+code+'</script></body>');
 const path=join(root,'app-preview.html');
 await writeFile(path,page,{flag:'wx',mode:0o600});
 return {path,sha256:hash(page),sourceOutputSha256:output.outputSha256,network:false};
}
