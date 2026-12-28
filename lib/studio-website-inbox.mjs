// Optional Studio-only binding. The existing bar key gates access to the
// listener, but only the separate pinned owner signature authorizes a job.
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, verify } from 'node:crypto';
import { chmodSync, constants, existsSync, lstatSync, mkdirSync, openSync, readFileSync, fstatSync, closeSync, renameSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { openJevPick } from './open-jev.mjs';
import { leaseBytes } from './studio-components/signed-checkpoint.mjs';
import { request } from 'node:http';
import { join } from 'node:path';
import { createStudioWebsiteIssuer } from './studio-hermes-website-binding.mjs';
import { approvalBytes } from './governed-hermes-issuer.mjs';
import { runLocalHermesWebsite } from './studio-hermes-local-transport.mjs';
import { createStudioWebsiteSerial } from './studio-website-serial.mjs';
import { createWebsiteKevCheckpoint } from './studio-components/website-kev-advisory.mjs';
import { requireStudioBinding } from './studio-bind.mjs';
import { createStudioOpenBotBroker } from './studio-openbot-broker.mjs';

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
const HERMES_DRAFT_FAILURES = new Set(['HERMES_DRAFT_FAILED', 'INVALID_HERMES_DRAFT', 'UNVERIFIED_HERMES_DRAFT']);

/** Only a real Hermes draft failure lets the OpenBot fallback run. Approval, queue, lease, serial and observer errors do not. */
export function isHermesDraftFailure(reason) {
  return HERMES_DRAFT_FAILURES.has(String(reason ?? '').split(':', 1)[0].trim());
}

/** Replace a private file by rename, so a symlink at the target is replaced and never followed. */
function writePrivateJson(file, value) {
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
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

// This callback is only reached inside the authenticated, claimed website job
// while its managed serial lease is held. Its own key cannot authorize a job.
function createPreviewAdvisory(directory, cfg, otherKeys, serial) {
  if (!cfg || cfg.enabled !== true) return null;
  if (cfg.scope !== 'website-preview-advisory-only' || !serial) throw Error('STUDIO_KEV_BAD_SCOPE');
  const signer = createPublicKey(cfg.leasePublicKey);
  const signerBytes = signer.export({type:'spki', format:'der'});
  if (signer.asymmetricKeyType !== 'ed25519' ||
      otherKeys.some(key => signerBytes.equals(key.export({type:'spki',format:'der'}))))
    throw Error('STUDIO_KEV_SEPARATE_LEASE_SIGNER_REQUIRED');
  return async (scope, {signal, authorizationExpiresAt}) => {
    const key = createPrivateKey(loadConfig(join(directory,'kev-intake-signer.json')).privateKey);
    if (key.asymmetricKeyType !== 'ed25519' ||
        !createPublicKey(key).export({type:'spki',format:'der'}).equals(signerBytes))
      throw Error('STUDIO_KEV_LOCAL_SIGNER_MISMATCH');
    const binding = {tenant: scope.tenantId, call: scope.orderId, handoff: 'studio-website-preview',
      conversation: scope.instanceId, textSha256: scope.textSha256};
    const expires = Math.min(authorizationExpiresAt, Date.now() + 29900);
    const remaining = expires - Date.now();
    if (signal.aborted || remaining <= 0) throw Error('STUDIO_KEV_AUTHORIZATION_EXPIRED');
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(remaining)]);
    const checked = createWebsiteKevCheckpoint({
      binding, signer, runtime: cfg.runtime, signal: bounded,
      localWebsiteFacts: cfg.localWebsiteFacts,
      leaseFor: lease => {
        const terms = {...lease, expires};
        return {...terms, signature:sign(null, leaseBytes(terms), key).toString('base64')};
      },
      serial: {
        async runExclusive(engine, lease, task) {
          if (!['open-jev','kev'].includes(engine) || lease.generatedId !== scope.jobId || bounded.aborted)
            throw Error('STUDIO_KEV_JOB_SCOPE_MISMATCH');
          await serial.assertOllamaEmpty(bounded);
          try {
            return await task();
          } catch (err) {
            if (err.message === 'STUDIO_KEV_EXIT_UNVERIFIED') serial.quarantine();
            throw err;
          } finally {
            // Even cancellation must leave a known post-call occupancy. This
            // check doesn't unload anybody or assert anything about other GPUs.
            try { await serial.assertOllamaEmpty(); }
            catch (err) { serial.quarantine(); throw err; }
          }
        },
      },
      async openJev() {
        const verdict = await openJevPick({
          system:'Choose A only for a non-executable local visual website preview priority between desktop and responsive layouts. Choose B otherwise. Respond with one letter.',
          prompt:'Rank desktop versus responsive visual preview priority only. Do not run tools, change a site, or send data.',
          transient:true, signal:bounded,
        });
        return {ok:verdict.decided === true && verdict.letter === 'A'};
      },
      onAdvisory: advisory => writeFile(join(directory, scope.jobId + '.kev-advisory.json'),
        JSON.stringify(advisory) + '\n', { flag:'wx', mode:0o600 }),
    });
    return checked({stage:'intake', conversation:binding.conversation,
      generatedId:scope.jobId, textSha256:binding.textSha256});
  };
}

export function createStudioWebsiteInbox(state, { broker = {}, runNative = runLocalHermesWebsite, serial: serialOverride = null } = {}) {
  const directory = join(state, 'studio-website');
  const socketPath = join(directory, 'observer.sock');
  const witnessSocket = join(directory, 'provider.sock');
  const claims = join(directory, 'openbot-fallbacks');
  const sha = value => createHash('sha256').update(value).digest('hex');
  let issuer, approvalConfig, openBotBroker, openBotReviewing = false;
  return async ({ text, approval, openBotUiSession, signal } = {}) => {
    // Run-time gate: only a valid local binding receipt lets the Hermes website job run.
    requireStudioBinding(state, 'hermes');
    privatePath(directory,s => s.isDirectory());
    privatePath(socketPath,s => s.isSocket());
    privatePath(witnessSocket,s => s.isSocket());
    const config = loadConfig(join(directory,'authority.json'));
    if (config.scope !== 'website-draft-only') throw Error('STUDIO_WEBSITE_NOT_CONFIGURED');
    if (config.kevPreview?.enabled === true) requireStudioBinding(state, 'kev');
    const scope = JSON.stringify(config);
    if (issuer && approvalConfig !== scope) throw Error('STUDIO_WEBSITE_AUTHORITY_CHANGED_RESTART_REQUIRED');
    if (!issuer) {
      const approvalKey = createPublicKey(config.approvalPublicKey);
      const observerKey = createPublicKey(config.observerPublicKey);
      const serial = (config.managedSerial === true || config.kevPreview?.enabled === true)
        ? (serialOverride ?? createStudioWebsiteSerial(directory)) : null;
      issuer = createStudioWebsiteIssuer({
        ...Object.fromEntries(['instanceId','tenantId'].map(key => [key,config[key]])),
        queuePath: join(directory,'jobs.sqlite'),
        approvalKey,
        observerKey,
        runNative: (request, options) => runNative(request, { ...options, witnessSocket }),
        serial,
        previewAdvisory: createPreviewAdvisory(directory, config.kevPreview, [approvalKey, observerKey], serial),
        observe: ({signal,...payload}) => observerTransport(directory,socketPath,payload,signal),
      });
      approvalConfig = scope;
    }
    // The OpenBot fallback runs only for an authentic, still-valid owner approval for this tenant and text and a
    // caller-offered on-screen OpenBot session.
    const approvalValid = () => {
      if (!approval) return false;
      try {
        return approval.instanceId === config.instanceId && approval.tenantId === config.tenantId &&
          typeof approval.orderId === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(approval.orderId) &&
          approval.textSha256 === sha(text) && Number.isSafeInteger(approval.expiresAt) &&
          approval.expiresAt > Date.now() && typeof approval.signature === 'string' &&
          verify(null, approvalBytes(approval), createPublicKey(config.approvalPublicKey),
            Buffer.from(approval.signature, 'base64url'));
      } catch { return false; }
    };
    // Only a real Hermes draft failure falls back. Issuer throws (busy, expired or invalid approval, lease held,
    // serial check) and non-draft errors return or throw as before.
    const hermes = await issuer.issue({ text, approval });
    if (hermes?.state !== 'failed' || !isHermesDraftFailure(hermes.error) ||
        typeof openBotUiSession !== 'string' || !approvalValid()) return hermes;
    // The failed Hermes job must be the one this approval owns.
    const failedJobId = 'kmh_' + sha(JSON.stringify([config.instanceId, config.tenantId, approval.orderId])).slice(0, 40);
    if (hermes.id !== failedJobId) return hermes;
    requireStudioBinding(state, 'openbot');
    openBotBroker ??= createStudioOpenBotBroker({ ...broker, state });
    // One durable claim per approval order: a replay returns the stored result and never types into OpenBot again.
    mkdirSync(claims, { recursive: true, mode: 0o700 });
    chmodSync(claims, 0o700);
    privatePath(claims, s => s.isDirectory());
    const claimFile = join(claims, sha(JSON.stringify(['kingmaker.openbot-fallback-claim/1',
      config.instanceId, config.tenantId, approval.orderId])) + '.json');
    const approvalSha = sha(approvalBytes(approval));
    const useClaim = existing => {
      if (!existing || existing.approvalSha !== approvalSha || existing.failedJobId !== failedJobId)
        throw Error('OPENBOT_FALLBACK_ALREADY_USED');
      if (existing.state === 'done' && existing.result) return structuredClone(existing.result);
      throw Error('OPENBOT_FALLBACK_ALREADY_USED');
    };
    if (existsSync(claimFile)) {
      privatePath(claimFile, s => s.isFile());
      return useClaim(JSON.parse(readFileSync(claimFile, 'utf8')));
    }
    // One on-screen review at a time in this inbox: two orders must never type into the same OpenBot window.
    if (openBotReviewing) throw Error('OPENBOT_REVIEW_BUSY');
    const claim = { schema: 'kingmaker.openbot-fallback-claim/1', instanceId: config.instanceId,
      tenantId: config.tenantId, orderId: approval.orderId, failedJobId, approvalSha, claimedAt: Date.now() };
    try {
      writeFileSync(claimFile, JSON.stringify(claim) + '\n', { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      privatePath(claimFile, s => s.isFile());
      return useClaim(JSON.parse(readFileSync(claimFile, 'utf8')));
    }
    openBotReviewing = true;
    try {
      // Hermes did not finish the draft: review the owner-approved text with OpenBot on screen via the broker.
      let review;
      try {
        review = await openBotBroker.review({
          tenant: config.tenantId, orderId: approval.orderId,
          runId: `run-${sha(JSON.stringify([config.tenantId, approval.orderId]))}`, artifactSha: sha(text),
          draft: text, openBotUiSession, signal: signal ?? AbortSignal.timeout(120000),
        });
      } catch (error) {
        try { writePrivateJson(claimFile, { ...claim, state: 'failed', error: String(error?.message ?? error).slice(0, 200) }); }
        catch { /* the claim already blocks a second review */ }
        throw error;
      }
      const result = {
        state: 'done', fallback: 'openbot',
        evidence: { kind: 'openbot-onscreen-review', reviewRequired: true, instanceId: config.instanceId,
          tenantId: config.tenantId, orderId: approval.orderId, jobId: failedJobId,
          hermesError: String(hermes.error).slice(0, 200),
          outputSha256: sha(review.feedback), audit: review.audit, productionWrite: false },
        feedback: review.feedback, audit: review.audit, productionWrite: review.productionWrite,
      };
      try { writePrivateJson(claimFile, { ...claim, state: 'done', result }); }
      catch { /* the claim already blocks a second review */ }
      return structuredClone(result);
    } finally {
      openBotReviewing = false;
    }
  };
}
