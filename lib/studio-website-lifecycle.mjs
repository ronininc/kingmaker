import { fork } from 'node:child_process';
import { constants, lstatSync, openSync, fstatSync, readFileSync, closeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { requireStudioBinding } from './studio-bind.mjs';

export function studioPrivatePath(path, predicate) {
  const st = lstatSync(path);
  if (!predicate(st) || st.uid !== process.getuid() || (st.mode & 0o077))
    throw Error('STUDIO_WEBSITE_PRIVATE_PATH_REQUIRED');
}
export function readStudioRoleFile(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.uid !== process.getuid() || (s.mode & 0o077) || s.size > 16384)
      throw Error('STUDIO_WEBSITE_PRIVATE_FILE_REQUIRED');
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}
const localPath = name => fileURLToPath(new URL(name, import.meta.url));
const executable = {
  provider: localPath('./studio-native-provider-witness.mjs'),
  signer: localPath('./studio-native-evidence-signer.mjs'),
};

function startRole(role, directory, log) {
  const entry = executable[role] ?? localPath('./studio-website-role-process.mjs');
  const args = executable[role] ? [directory] : [role,directory];
  const child = fork(entry,args,{
    execArgv:[],stdio:['ignore','ignore','ignore','ipc'],
    env:{PATH:'/usr/bin:/bin',HOME:process.env.HOME ?? '/var/empty',ELECTRON_RUN_AS_NODE:'1'},
  });
  // Keep the parent in control of these processes, but do not leak signer
  // errors, private paths, keys or drafts into the normal engine log.
  let exited=false;
  const exitedPromise=new Promise(resolve=>child.once('exit',()=>{exited=true;resolve();}));
  let stopping=false;
  const ready=new Promise((resolve,reject)=>{
    const fail=()=>reject(Error('STUDIO_WEBSITE_ROLE_UNAVAILABLE'));
    const timeout=setTimeout(fail,6000);
    child.on('error',fail);
    child.once('exit',fail);
    child.on('message',message=>{
      if (message==='ready'){clearTimeout(timeout);resolve();}
      if (message==='failed'){clearTimeout(timeout);fail();}
    });
    child.once('exit',()=>clearTimeout(timeout));
  });
  child.once('exit',()=>{ if(!stopping) log('studio_website_role_exit',{role}); });
  return {
    ready,
    onExit(fn){child.once('exit',fn);},
    async stop(){
      stopping=true;
      if(exited||!child.pid)return;
      if(child.connected) child.send('stop',()=>{});
      const kill=setTimeout(()=>{if(!exited)child.kill('SIGTERM');},1500);
      const force=setTimeout(()=>{if(!exited)child.kill('SIGKILL');},2500);
      await exitedPromise;
      clearTimeout(kill);clearTimeout(force);
    },
  };
}

// The owner can preserve an external provider and signer, or opt into the
// packaged separate processes. They validate their own role keys and facts;
// Kingmaker starts and stops them but does not load their private keys.
export async function startStudioWebsiteRoles(state,log=()=>{}) {
  const directory=join(state,'studio-website');
  let cfg;
  try {
    studioPrivatePath(directory,s=>s.isDirectory());
    cfg=JSON.parse(readStudioRoleFile(join(directory,'authority.json')));
  } catch(e) {
    if(e.code==='ENOENT')return null;
    throw e;
  }
  if(cfg.managedWebsiteRoles!==true)return null;
  // Run-time gate: the Studio website roles start only with a valid local binding receipt for hermes.
  try { requireStudioBinding(state, 'hermes'); } catch { return null; }
  const nativeRoles = cfg.managedNativeRoleProcesses === true;
  if (!nativeRoles) {
    studioPrivatePath(join(directory,'provider.sock'),s=>s.isSocket());
    studioPrivatePath(join(directory,'signer.sock'),s=>s.isSocket());
  }
  const roles=[];
  let shutdown;
  const stop=()=>shutdown??=(async()=>{for(const role of [...roles].reverse())await role.stop();})();
  try {
    const order = nativeRoles ? ['provider','signer','renderer','observer'] : ['renderer','observer'];
    for (const name of order) {
      const role=startRole(name,directory,log);
      roles.push(role);
      await role.ready;
      if(shutdown)throw Error('STUDIO_WEBSITE_ROLE_EXITED');
      role.onExit(()=>{void stop();});
    }
    return {stop};
  } catch(e) {await stop();throw e;}
}
