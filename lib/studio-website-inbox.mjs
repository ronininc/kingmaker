// Optional Studio-only binding. The existing bar key gates access to the
// listener, but only the separate pinned owner signature authorizes a job.
import { createPublicKey } from 'node:crypto';
import { constants, lstatSync, openSync, readFileSync, fstatSync, closeSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { createStudioWebsiteIssuer } from './studio-hermes-website-binding.mjs';
import { runLocalHermesWebsite } from './studio-hermes-local-transport.mjs';
import { createWebsiteKevCheckpoint } from './studio-components/website-kev-advisory.mjs';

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
function observerTransport(directory, socketPath, payload, signal, route = '/v1/observe-hermes-website') {
  privatePath(directory,s => s.isDirectory());
  privatePath(socketPath,s => s.isSocket());
  return new Promise((resolve,reject) => {
    const body = JSON.stringify(payload);
    const req = request({
      socketPath, path: route, method: 'POST',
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

// The companion is independently provisioned by the Studio owner. The engine
// never mints owner signatures or assumes an available slot from an idle display.
function createPreviewAdvisory(directory, cfg, otherKeys) {
  if (!cfg || cfg.enabled !== true) return null;
  if (cfg.scope !== 'website-preview-advisory-only') throw Error('STUDIO_KEV_BAD_SCOPE');
  const supervisor = join(directory, 'kev-supervisor.sock');
  const signer = createPublicKey(cfg.leasePublicKey);
  const signerBytes = signer.export({type:'spki', format:'der'});
  if (otherKeys.some(key => signerBytes.equals(key.export({type:'spki',format:'der'}))))
    throw Error('STUDIO_KEV_SEPARATE_LEASE_SIGNER_REQUIRED');
  return async (scope, {signal}) => {
    const binding = {tenant: scope.tenantId, call: scope.orderId, handoff: 'studio-website-preview',
      conversation: scope.instanceId, textSha256: scope.textSha256};
    const call = (action, payload, abort = signal) => observerTransport(
      directory, supervisor, { action, ...payload }, abort, '/v1/studio-website-advisory');
    const checked = createWebsiteKevCheckpoint({
      binding, signer, runtime: cfg.runtime,
      // No CRM/customer text or model-generated instructions go to this worker.
      localWebsiteFacts: cfg.localWebsiteFacts,
      leaseFor: lease => call('issue-intake-lease', { lease }),
      serial: {
        async runExclusive(engine, lease, task) {
          const held = await call('reserve-empty-slot', {engine, lease});
          if (held?.ok !== true || held?.engine !== engine || held?.job !== lease.generatedId ||
              !/^[a-f0-9]{32,64}$/.test(held?.reservation ?? '')) throw Error('STUDIO_KEV_SLOT_HELD');
          let completed = false;
          try {
            const result = await task();
            completed = true;
            return result;
          } finally {
            // Do not abandon the model-slot disposition when the job is cancelled.
            // The separate supervisor must verify exit/residency before unlocking.
            const exit = await call('verify-slot-exit', {engine, lease, reservation:held.reservation, completed},
              AbortSignal.timeout(10000));
            if (exit?.ok !== true || exit?.empty !== true) throw Error('STUDIO_KEV_SLOT_EXIT_UNVERIFIED');
          }
        },
      },
      openJev: lease => call('open-jev-admission', {lease}),
      onAdvisory: async advisory => {
        const posted = await call('record-preview-advisory', {advisory});
        if (posted?.ok !== true) throw Error('STUDIO_KEV_ADVISORY_NOT_RECORDED');
      },
    });
    return checked({stage:'intake', conversation:binding.conversation,
      generatedId:scope.jobId, textSha256:binding.textSha256});
  };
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
      const approvalKey = createPublicKey(config.approvalPublicKey);
      const observerKey = createPublicKey(config.observerPublicKey);
      issuer = createStudioWebsiteIssuer({
        ...Object.fromEntries(['instanceId','tenantId'].map(key => [key,config[key]])),
        queuePath: join(directory,'jobs.sqlite'),
        approvalKey,
        observerKey,
        runNative: runLocalHermesWebsite,
        previewAdvisory: createPreviewAdvisory(directory, config.kevPreview, [approvalKey, observerKey]),
        observe: ({signal,...payload}) => observerTransport(directory,socketPath,payload,signal),
      });
      approvalConfig = scope;
    }
    return issuer.issue({text,approval});
  };
}
