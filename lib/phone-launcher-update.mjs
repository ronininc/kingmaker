// The phone never spawns an installer. A separately signed release approval and
// the enrolled phone's proof are sent to the independent local Launcher service.
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { verifyRuntimeApproval, verifyInstanceRuntimeApproval } from './ability-pipeline.mjs';
import { compareVersions, runningVersion } from './update.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const deviceId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
const pin = (path, kind) => {
  const stat = lstatSync(path);
  if (!stat[kind]() || stat.uid !== process.getuid() || (stat.mode & 0o077))
    throw new Error('Private Launcher path required');
};
function privateJson(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.uid !== process.getuid() || (s.mode & 0o077) || !s.size || s.size > 16384)
      throw new Error('Private phone update settings required');
    return JSON.parse(readFileSync(fd,'utf8'));
  } finally { closeSync(fd); }
}
function connectLauncher() {
  const directory = join(homedir(), '.kingmaker-update-ipc');
  const path = join(directory, 'update.sock');
  pin(directory, 'isDirectory'); pin(path, 'isSocket');
  const socket = createConnection(path);
  let pending = null, buffer = '', failed = false;
  function fail(error) {
    failed = true;
    if (pending) { const {reject,timer} = pending; pending = null; clearTimeout(timer); reject(error); }
    socket.destroy();
  }
  socket.setEncoding('utf8');
  socket.on('error', fail);
  socket.on('end', () => fail(new Error('Launcher closed update connection')));
  socket.on('data', chunk => {
    buffer += chunk;
    if (buffer.length > 16384 || !pending) return fail(new Error('Invalid Launcher frame'));
    const i = buffer.indexOf('\n');
    if (i < 0) return;
    if (i !== buffer.length - 1) return fail(new Error('Unexpected additional Launcher frames'));
    const { resolve, reject, timer } = pending; pending = null; clearTimeout(timer);
    try { const value = JSON.parse(buffer.slice(0,i)); buffer = ''; resolve(value); }
    catch (e) { reject(e); fail(e); }
  });
  return {
    close: () => fail(new Error('Phone update offer closed')),
    request(message, timeout) {
      if (failed || pending) return Promise.reject(new Error('Launcher connection is not available'));
      return new Promise((resolve,reject) => {
        const timer = setTimeout(() => fail(new Error('Launcher response timed out')), timeout);
        pending = {resolve,reject,timer};
        socket.write(JSON.stringify(message)+'\n');
      });
    },
  };
}

export function configurePhoneLauncherUpdate(state, { edition = runningVersion(), now = Date.now } = {}) {
  if (process.platform !== 'darwin') return null;
  const path = join(state, 'phone-launcher-update.json');
  function settings() {
    let c;
    try { c=privateJson(join(state,'phone-launcher-enrollment.json')); }
    catch(e){ if(e?.code!=='ENOENT')throw e; c=privateJson(path); }
    if(c.schema==='kingmaker.phone-launcher-update/2'){
      try{c={...c,approval:privateJson(join(state,'phone-launcher-approval.json'))};}
      catch(e){if(e?.code!=='ENOENT')throw e;}
    }
    const origin = new URL(c.origin);
    const scoped=c.schema==='kingmaker.phone-launcher-update/2';
    const legacy=c.schema==='kingmaker.phone-launcher-update/1' && c.ownerId===undefined && c.instanceId===undefined;
    if ((!legacy && (!scoped || !/^[A-Za-z0-9_.-]{1,128}$/.test(c.ownerId??'') || !/^[a-f0-9]{32}$/.test(c.instanceId??''))) || origin.origin !== c.origin ||
        origin.protocol !== 'https:' || !/^[a-f0-9]{6}$/.test(c.pairedDeviceId ?? '') || !deviceId(c.deviceId)) throw Error('Phone update is not configured');
    return c;
  }
  let initial;
  try { initial = settings(); } catch { return null; }
  const origin = initial.origin;
  const expired = () => new Error('Release approval is expired or was replaced');
  let waiting, busy = false;
  function disarm() {
    if (!waiting) return;
    clearTimeout(waiting.timer);
    waiting.client.close(); waiting = null;
  }
  function enrolled(context) {
    const c = settings();
    if (context.pairedDeviceId !== c.pairedDeviceId || c.origin !== origin || c.instanceId !== initial.instanceId || c.ownerId !== initial.ownerId)
      throw Error('This phone is not enrolled for updates');
    return c;
  }
  const verified = c => c.instanceId ? verifyInstanceRuntimeApproval(c.approval,c.trust,c) : verifyRuntimeApproval(c.approval,c.trust);
  const scope = c => c.instanceId ? {instanceId:c.instanceId} : {};
  function approved(context) {
    const c = enrolled(context);
    const p = c.approval?.payload;
    const time = Date.parse(p?.approvedAt);
    if (!hex(p?.manifestSha256) || !/^[0-9]+(?:\.[0-9]+){2}$/.test(p?.version ?? '') ||
        compareVersions(p.version,edition) !== 1 || !Number.isFinite(time) || time > now()+5000 ||
        now()-time >= 120000 || !verified(c)) throw expired();
    return c;
  }
  const signedPhoneUpdate = Object.freeze({
    async availableTo(context) { try { enrolled(context); return true; } catch { return false; } },
    async offer(context) {
      const c = approved(context);
      if (busy) throw Error('Another phone update is being processed');
      busy = true; disarm();
      let client;
      try {
        client = connectLauncher();
        const reply = await client.request({op:'challenge',...scope(c)}, 3500);
        if (reply?.ok !== true || !hex(reply.nonce)) throw Error('Invalid Launcher challenge');
        const challenge = randomBytes(24).toString('base64url');
        const expiresAt = Math.min(now()+90000, Date.parse(c.approval.payload.approvedAt)+120000);
        if (expiresAt <= now()) throw expired();
        const approvalDigest = digest(JSON.stringify(c.approval.payload,Object.keys(c.approval.payload).sort()));
        waiting = {client, challenge, expiresAt, c, approvalDigest, timer:setTimeout(disarm,expiresAt-now())};
        return {available:true,challenge,expiresAt,version:c.approval.payload.version,digest:c.approval.payload.manifestSha256,
          proofNonce:reply.nonce,approvalDigest,deviceId:c.deviceId};
      } catch (err) { client?.close(); throw err; }
      finally { busy = false; }
    },
    async status(context, {transaction} = {}) {
      const c = enrolled(context);
      const payload = c.approval?.payload;
      if (!hex(transaction) || !verified(c) ||
          transaction !== digest(JSON.stringify(payload, Object.keys(payload).sort()))) throw Error('Unknown update transaction');
      const client = connectLauncher();
      try {
        const result = await client.request({op:'status',transaction,...scope(c)}, 3500);
        if (result?.ok !== true || !['installed','failed','pending_or_interrupted','unknown'].includes(result.status))
          throw Error('Invalid Launcher receipt');
        return {status:result.status, installed:result.status==='installed' && edition===payload.version, runningVersion:edition};
      } finally {client.close();}
    },
    async confirm(context, reply) {
      const c = approved(context), w = waiting;
      if (busy || !w || w.expiresAt<=now() || w.challenge!==reply?.challenge || c.deviceId!==w.c.deviceId ||
          c.approval.sig!==w.c.approval.sig || reply.version!==w.c.approval.payload.version ||
          reply.digest!==w.c.approval.payload.manifestSha256 ||
          typeof reply.deviceSig!=='string' || !/^[A-Za-z0-9+/]{86}==$/.test(reply.deviceSig))
        throw Error('Exact enrolled phone proof required');
      waiting = null; clearTimeout(w.timer); busy = true;
      try {
        const result = await w.client.request({op:'apply',approval:c.approval,deviceId:c.deviceId,deviceSig:reply.deviceSig}, 90000);
        if (result?.ok !== true || result.accepted !== true || result.transaction !== w.approvalDigest)
          throw Error('Launcher did not accept the exact update');
        return {started:true,transaction:result.transaction};
      } finally { w.client.close(); busy = false; }
    }
  });
  return {signedPhoneUpdate,signedPhoneOrigin:origin};
}
