// Optional Studio-only binding. The existing bar key gates access to the
// listener, but only the separate pinned owner signature authorizes a job.
import { createPublicKey } from 'node:crypto';
import { constants, lstatSync, openSync, readFileSync, fstatSync, closeSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { createStudioWebsiteIssuer } from './studio-hermes-website-binding.mjs';
import { runLocalHermesWebsite } from './studio-hermes-local-transport.mjs';

function privatePath(path, predicate) {
  const stat = lstatSync(path);
  if (!predicate(stat) || stat.uid !== process.getuid() || (stat.mode & 0o077))
    throw Error('STUDIO_WEBSITE_UNSAFE_LOCAL_PATH');
}
function loadConfig(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size > 16384)
      throw Error('STUDIO_WEBSITE_UNSAFE_CONFIGURATION');
    return JSON.parse(readFileSync(fd,'utf8'));
  } finally { closeSync(fd); }
}
function observerTransport(directory, socketPath, payload, signal) {
  privatePath(directory,s => s.isDirectory());
  privatePath(socketPath,s => s.isSocket());
  return new Promise((resolve,reject) => {
    const body = JSON.stringify(payload);
    const req = request({
      socketPath, path: '/v1/observe-hermes-website', method: 'POST',
      signal, headers: {'content-type':'application/json','content-length':Buffer.byteLength(body)}, agent: false,
    }, res => {
      if (res.statusCode !== 200) { res.destroy(); reject(Error('STUDIO_WEBSITE_OBSERVER_REFUSED')); return; }
      let bytes = 0; const chunks = [];
      res.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 16384) { req.destroy(Error('STUDIO_WEBSITE_OBSERVER_RESPONSE_TOO_LARGE')); return; }
        chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks))); } catch (e) { reject(e); } });
    });
    const timer = setTimeout(() => req.destroy(Error('STUDIO_WEBSITE_OBSERVER_TIMEOUT')), 10000);
    req.on('close', () => clearTimeout(timer));
    req.on('error',reject);
    req.end(body);
  });
}

export function createStudioWebsiteInbox(state) {
  const directory = join(state, 'studio-website');
  const socketPath = join(directory, 'observer.sock');
  let issuer, approvalConfig;
  return async ({ text, approval }) => {
    privatePath(directory,s => s.isDirectory());
    privatePath(socketPath,s => s.isSocket()); // no inference if the observer is absent
    const config = loadConfig(join(directory,'authority.json'));
    if (config.scope !== 'website-draft-only') throw Error('STUDIO_WEBSITE_NOT_CONFIGURED');
    const scope = JSON.stringify(config);
    if (issuer && approvalConfig !== scope) throw Error('STUDIO_WEBSITE_AUTHORITY_CHANGED_RESTART_REQUIRED');
    if (!issuer) {
      issuer = createStudioWebsiteIssuer({
        ...Object.fromEntries(['instanceId','tenantId'].map(key => [key,config[key]])),
        queuePath: join(directory,'jobs.sqlite'),
        approvalKey: createPublicKey(config.approvalPublicKey),
        observerKey: createPublicKey(config.observerPublicKey),
        runNative: runLocalHermesWebsite,
        observe: ({signal,...payload}) => observerTransport(directory,socketPath,payload,signal),
      });
      approvalConfig = scope;
    }
    return issuer.issue({text,approval});
  };
}
