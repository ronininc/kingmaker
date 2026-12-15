// Studio-only fixed MCP session for host-generated primitives; never registers
// Sculta's broad eval/tx/inspect/export surface in the general MCP hub.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';

const pins=JSON.parse(await readFile(new URL('../catalog/docks/sculta-runtime-sha256.json',import.meta.url),'utf8'));
const sha=b=>createHash('sha256').update(b).digest('hex');
const q=JSON.stringify;
async function pinnedFile(path, expected, max) {
 if(await realpath(path)!==path)throw Error('SCULTA_RUNTIME_REDIRECT');
 const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try {
   const st=await handle.stat();
   if(!st.isFile()||st.size>max||st.mode&0o022||![0,process.getuid()].includes(st.uid)||
     sha(await handle.readFile())!==expected)throw Error('SCULTA_RUNTIME_HASH_MISMATCH');
 } finally { await handle.close(); }
}
function boundedMcp(child, source) {
 return new Promise((resolve,reject)=>{
  let phase=0,total=0,line='';
  const fail=()=>{ child.kill('SIGKILL');clearTimeout(timer);reject(Error('SCULTA_MCP_PROTOCOL_FAILED')); };
  const timer=setTimeout(fail,28000);
  const send=(id,method,params)=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  child.stdin.on('error',fail);
  child.on('error',fail);
  child.on('close',code=>{clearTimeout(timer); if(code===0&&phase===3)resolve();else fail();});
  child.stdout.setEncoding('utf8').on('data',chunk=>{
    total+=Buffer.byteLength(chunk); if(total>192*1024){fail();return;}
    line+=chunk;
    let pos;
    while((pos=line.indexOf('\n'))>=0) {
      const raw=line.slice(0,pos);line=line.slice(pos+1);
      if(!raw.trim())continue;
      let r;
      try{ r=JSON.parse(raw); }catch{fail();return;}
      if(r?.jsonrpc!=='2.0'||r.id!==phase+1||r.error){fail();return;}
      if(phase===0&&r.result?.serverInfo?.name==='sculta-mcp'&&r.result.serverInfo.version==='0.4.7'&&
         r.result.protocolVersion==='2024-11-05'){phase=1;send(2,'tools/list',{});continue;}
      if(phase===1){
        const tools=r.result?.tools;
        const props=Array.isArray(tools)?tools.find(t=>t?.name==='eval')?.inputSchema?.properties:null;
        if(!props||props.code?.type!=='string'||props.strict?.type!=='boolean'||props.out?.type!=='array'||
           props.out.items?.type!=='string'||props.part?.type!=='string'){fail();return;}
        phase=2;
        send(3,'tools/call',{name:'eval',arguments:{code:source,strict:true,out:['part.glb'],part:'part'}});
        continue;
      }
      if(phase===2&&r.result?.isError!==true&&Array.isArray(r.result?.content)&&
          r.result.content.every(c=>c?.type==='text'&&typeof c.text==='string'&&!/^ERR:/m.test(c.text))){
        phase=3;
        child.stdin.end();
        continue;
      }
      fail();return;
    }
  });
  send(1,'initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'kingmaker-sculta-geometry',version:'1'}});
 });
}

// The app's owner-owned extension binding chooses packageRoot, Node and its hash;
// no job/model request can supply these values. macOS only, no unsandboxed fallback.
export function createScultaIsolatedRunner({packageRoot,nodePath,nodeSha256}={}) {
 if(process.platform!=='darwin'||typeof packageRoot!=='string'||!isAbsolute(packageRoot)||
    typeof nodePath!=='string'||!isAbsolute(nodePath)||!(/^[a-f0-9]{64}$/.test(nodeSha256??'')))
   throw Error('SCULTA_OWNER_PINNED_INSTALL_REQUIRED');
 return async ({cwd,source})=>{
    if(!/^part = (?:box\(\d{1,2}\.\d{5}, \d{1,2}\.\d{5}, \d{1,2}\.\d{5}\)|cyl\(\d{1,2}\.\d{5}, \d{1,2}\.\d{5}\))\n$/.test(source)||
       await realpath(cwd)!==cwd||await realpath(packageRoot)!==packageRoot)throw Error('SCULTA_FIXED_PRIMITIVE_REQUIRED');
    const dir=await lstat(cwd);
    if(!dir.isDirectory()||dir.mode&0o077||dir.uid!==process.getuid())throw Error('SCULTA_PRIVATE_JOB_ROOT_REQUIRED');
    await pinnedFile(nodePath,nodeSha256,160*1024*1024);
    for(const [name,digest] of Object.entries(pins))await pinnedFile(join(packageRoot,name),digest,8*1024*1024);
    const profile=[
      '(version 1)(allow default)(deny network*)(deny process-fork)(deny process-exec)(deny file-write*)',
      '(deny file-read-data)',
      '(allow file-read-data (subpath "/System/Library") (subpath "/usr/lib") (literal "/dev/null") (literal "/dev/urandom"))',
      '(allow process-exec (literal '+q(nodePath)+'))',
      '(allow file-read-data (literal '+q(nodePath)+') (subpath '+q(cwd)+') '+Object.keys(pins)
        .map(name=>'(literal '+q(join(packageRoot,name))+')').join(' ')+')',
      '(allow file-write* (subpath '+q(cwd)+') (literal "/dev/null"))',
    ].join('');
    const child=spawn('/usr/bin/sandbox-exec',['-p',profile,nodePath,join(packageRoot,'bin','sculta-mcp.mjs'),'--root',cwd],
      {cwd,shell:false,env:{PATH:'/usr/bin:/bin',HOME:cwd,TMPDIR:cwd,LC_ALL:'C'},stdio:['pipe','pipe','ignore']});
    await boundedMcp(child,source);
 };
}
