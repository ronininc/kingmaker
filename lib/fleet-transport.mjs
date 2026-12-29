// lib/fleet-transport.mjs — how a Kingmaker talks to the collective's front door (fleet-host/worker.js).
// Off until a server is configured (state/fleet/fleet.json {url, publicKeyPem} or KINGMAKER_FLEET_URL/_KEY): with none,
// lib/sharing.mjs logs packets as "not sent". A receipt counts only when it is signed by the PINNED public key, in the
// receipt domain, for this install and this packet; anything else is treated as not received.
//
// ARMOR-NATIVE MODE (Scripture Armor as native behavior, Addendum D): when the fleet config also
// carries an enrolled armor peer (fleet.json "armorPeer": the front door's public identity block, or
// KINGMAKER_FLEET_ARMOR_PEER) AND this install has an armor identity, the exchange is WRAPPED: the
// packet — and the install proof, which legacy mode exposed as a cleartext header — travels INSIDE
// a Scripture Armor v3 package, and the host's signed receipt comes back inside one, return-matched
// by canary before the receipt is even looked at. The receipt discipline below is unchanged; the
// armor is the transport skin around it. Without an enrolled armor peer the legacy path runs
// exactly as before.
import {FLEET_DISCLOSURE_DIGEST,BOX_WORDING_VERSION} from './sharing.mjs';
import {METHOD_IDS,materializeReviewedMethod} from './reusable-skill-catalog.mjs';
import {validateReusableSkillPacket} from './reusable-skill-policy.mjs';
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync,openSync,closeSync,fstatSync,readSync,renameSync,constants } from 'node:fs';
import { join } from 'node:path';
import { TWIN_RETENTION_DOMAIN, validTwinReports, validTwinRetentionRecord } from './twin-retention-policy.mjs';
import { canonicalJson, preferenceKind, validatePacket as validateClosedPacket } from '../vendor/fleet/fleet-packet.mjs';
import {
  ensureIdentity, wrapEgress, openInbound, noteSent, matchReturn, recordBeacon, recordProvenance, signFpOfBlock,
} from './armor-native.mjs';

export const RECEIPT_DOMAIN = 'solomon.fleet-receipt.v1';
export const LEARNING_BUNDLE_DOMAIN = 'kingmaker.fleet-learning/1';

/** This install's proof secret (made once, 0600). Only its SHA-256 is ever stored by the server. */
export function installSecret(state) {
  const file = join(state, 'fleet', 'install-secret');
  try { const v = readFileSync(file, 'utf8').trim(); if (/^[a-f0-9]{64}$/.test(v)) return v; } catch { /* first time */ }
  const s = randomBytes(32).toString('hex');
  mkdirSync(join(state, 'fleet'), { recursive: true, mode: 0o700 }); writeFileSync(file, s + '\n', { mode: 0o600 });
  return s;
}

/** The configured server, or null (sharing then logs locally and sends nothing). */
export function fleetConfig(state, env = process.env) {
  let c = {};
  try { c = JSON.parse(readFileSync(join(state, 'fleet', 'fleet.json'), 'utf8')); } catch { /* none */ }
  const url = String(env.KINGMAKER_FLEET_URL || c.url || '').replace(/\/$/, '');
  const publicKeyPem = String(env.KINGMAKER_FLEET_KEY || c.publicKeyPem || '');
  const armorPeer = String(env.KINGMAKER_FLEET_ARMOR_PEER || c.armorPeer || '');
  if (!/^https:\/\//.test(url) || !/BEGIN PUBLIC KEY/.test(publicKeyPem)) return null;
  return { url, publicKeyPem, armorPeer: armorPeer || null, enrollmentFile:c.enrollmentFile, updateFile:c.updateFile };
}

/** Pure-ish: is this receipt really the collective's, for this install and packet? */
export function receiptValid(receipt, { publicKeyPem, installationId, packetId }) {
  if (!receipt || receipt.installationId !== installationId || (packetId && receipt.packetId !== packetId)) return false;
  const { signature, ...unsigned } = receipt;
  if (typeof signature !== 'string') return false;
  try {
    const key = createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== 'ed25519') return false;
    return verify(null, Buffer.from(`${RECEIPT_DOMAIN}:${canonicalJson(unsigned)}`, 'utf8'), key, Buffer.from(signature, 'base64'));
  } catch { return false; }
}

// Verified catalog retrieval returns inert definitions only; it never installs,
// executes, fetches method URLs or grants paid/fleet entitlements.
export function createFleetBundleChallenge({publicKeyPem,installationId,now=Date.now}){
 if(!/^fi_[a-f0-9]{32}$/.test(installationId||''))throw Error('FLEET_INSTALL_INVALID');
 const nonce=randomBytes(32).toString('hex'),started=now();let used=false;
 return {nonce,verify(envelope){
  if(used)throw Error('FLEET_BUNDLE_REPLAY');used=true;
  const d=envelope?.doc,at=now(),expected=METHOD_IDS.map(materializeReviewedMethod);
  if(!d||Object.keys(d).sort().join(',')!=='catalogHash,expiresAt,installationId,issuedAt,methods,nonce,schema'||d.schema!=='kingmaker.fleet-bundle/1'||d.installationId!==installationId||d.nonce!==nonce
    ||!Number.isSafeInteger(d.issuedAt)||!Number.isSafeInteger(d.expiresAt)||d.issuedAt<started-5000||d.issuedAt>at+5000||d.expiresAt<=at||d.expiresAt>d.issuedAt+60000||at-started>60000
    ||canonicalJson(d.methods)!==canonicalJson(expected)||d.catalogHash!==createHash('sha256').update(canonicalJson(expected)).digest('hex'))throw Error('FLEET_BUNDLE_UNTRUSTED');
  const key=createPublicKey(publicKeyPem),sig=envelope.signature;
  if(key.asymmetricKeyType!=='ed25519'||typeof sig!=='string'||sig.length>128||Buffer.from(sig,'base64').toString('base64')!==sig||!verify(null,Buffer.from('kingmaker.fleet-bundle/1:'+canonicalJson(d)),key,Buffer.from(sig,'base64')))throw Error('FLEET_BUNDLE_UNTRUSTED');
  return Object.freeze({verified:true,catalogHash:d.catalogHash,methods:structuredClone(expected)});
 }};
}

// ---- incoming learning bundle: verified, trialed on local records, preferences only ----

/** Every artifact must be one of the closed contribution shapes (same validator as a sent packet). */
export function validLearningArtifacts(artifacts) {
  return Array.isArray(artifacts) && artifacts.length <= 64 && artifacts.every(artifact => validateClosedPacket({
    schema: 'solomon.fleet-contribution.v1', packetId: 'fp_' + '0'.repeat(32), installationId: 'fi_' + '0'.repeat(32),
    day: '2026-01-01', runtimeVersion: '0.0.0', deviceClass: 'darwin-arm64-8gb', sanitized: true,
    sanitizerVersion: 'fleet-sanitizer-v1', artifacts: [artifact],
  }).ok);
}

/** One-use challenge for a signed learning bundle, addressed to this install and fresh nonce. */
export function createFleetLearningBundleChallenge({ publicKeyPem, installationId, now = Date.now }) {
  if (!/^fi_[a-f0-9]{32}$/.test(installationId || '')) throw Error('FLEET_INSTALL_INVALID');
  const nonce = randomBytes(32).toString('hex'), started = now(); let used = false;
  return { nonce, verify(envelope) {
    if (used) throw Error('FLEET_LEARNING_REPLAY'); used = true;
    const d = envelope?.doc, at = now();
    if (!d || Object.keys(d).sort().join(',') !== 'artifacts,bundleHash,expiresAt,installationId,issuedAt,nonce,schema'
      || d.schema !== LEARNING_BUNDLE_DOMAIN || d.installationId !== installationId || d.nonce !== nonce
      || !Number.isSafeInteger(d.issuedAt) || !Number.isSafeInteger(d.expiresAt) || d.issuedAt < started - 5000 || d.issuedAt > at + 5000
      || d.expiresAt <= at || d.expiresAt > d.issuedAt + 60000 || at - started > 60000
      || !validLearningArtifacts(d.artifacts)
      || d.bundleHash !== createHash('sha256').update(canonicalJson(d.artifacts)).digest('hex')) throw Error('FLEET_LEARNING_UNTRUSTED');
    const key = createPublicKey(publicKeyPem), sig = envelope.signature;
    if (key.asymmetricKeyType !== 'ed25519' || typeof sig !== 'string' || sig.length > 128
      || Buffer.from(sig, 'base64').toString('base64') !== sig
      || !verify(null, Buffer.from(LEARNING_BUNDLE_DOMAIN + ':' + canonicalJson(d)), key, Buffer.from(sig, 'base64')))
      throw Error('FLEET_LEARNING_UNTRUSTED');
    return Object.freeze({ verified: true, bundleHash: d.bundleHash, artifacts: structuredClone(d.artifacts) });
  } };
}

/**
 * Trial a collective bundle on this Mac's own records. Only a preference kind the owner already holds locally
 * (from their kept preferences) is adoptable; everything else is held back for review. Nothing here can change
 * governance, approvals, keys, code or the owner's personalization store.
 */
export function trialLearningBundle(artifacts, { localPreferences = [] } = {}) {
  if (!validLearningArtifacts(artifacts)) throw Error('FLEET_LEARNING_UNTRUSTED');
  const keyOf = p => `${p.pref}:${p.polarity}`;
  const local = new Set();
  for (const p of (Array.isArray(localPreferences) ? localPreferences : []).slice(0, 200)) {
    const k = preferenceKind(p);
    if (k) local.add(keyOf(k));
  }
  const adoptable = [], heldBack = [];
  for (const a of artifacts) {
    if (a.kind === 'preference_stats') {
      for (const p of a.prefs) {
        const row = { kind: 'preference_stats', pref: p.pref, polarity: p.polarity, n: p.n };
        if (local.has(keyOf(p))) adoptable.push({ ...row, trial: 'agrees-with-local' });
        else heldBack.push({ ...row, trial: 'held-back', reason: 'no-local-evidence' });
      }
    } else heldBack.push({ kind: a.kind, trial: 'held-back', reason: 'review-only' });
  }
  return Object.freeze({ ok: true, localEvidence: local.size, adoptable, heldBack });
}

/** Write the adoption record for a trialed bundle (preferences only, 0600, atomic). Consent is required. */
export function adoptLearningBundle(artifacts, { state, localPreferences = [], consent = false, now = Date.now } = {}) {
  if (consent !== true) throw Error('FLEET_LOCAL_CONSENT_REQUIRED');
  if (typeof state !== 'string' || !state) throw Error('FLEET_STATE_REQUIRED');
  const trial = trialLearningBundle(artifacts, { localPreferences });
  const dir = join(state, 'fleet');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'learning.json');
  const record = { schema: 'kingmaker.fleet-learning-adoption/1', adoptedAt: new Date(now()).toISOString(),
    localEvidence: trial.localEvidence, adopted: trial.adoptable, heldBack: trial.heldBack };
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(record, null, 1) + '\n', { flag: 'wx', mode: 0o600 });
  renameSync(tmp, file);
  return { adopted: trial.adoptable, heldBack: trial.heldBack, localEvidence: trial.localEvidence, file };
}

/** → { send(packet), forgetRemote(), pullLearning() } for lib/sharing.mjs, or nulls when no server is configured. */
export function fleetTransport({ state, env = process.env, fetchImpl = fetch, timeoutMs = 20_000, readEnrollment = null, mayShare = null }) {
  const cfg = fleetConfig(state, env);
  if (!cfg) return { send: null, forgetRemote: null, pullLearning: null };
  const headers = (install) => ({ 'content-type': 'application/json', 'x-fleet-install': install, 'x-fleet-proof': installSecret(state) });

  const hash=s=>createHash('sha256').update(s).digest('hex');
  const updateOrigin='https://kingmaker-updates.robbiebrown2026.workers.dev';
  function privateJson(file){
    if(typeof file!=='string')throw Error('FLEET_ENROLLMENT_UNAVAILABLE');
    const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW);const buffer=Buffer.alloc(131073);try{const m=fstatSync(fd);if(!m.isFile()||m.nlink!==1||m.size>131072||(m.mode&0o077)!==0||m.uid!==process.getuid())throw Error('FLEET_ENROLLMENT_FILE_UNSAFE');let size=0;for(;;){const n=readSync(fd,buffer,size,buffer.length-size,null);if(!n)break;size+=n;if(size>131072)throw Error('FLEET_ENROLLMENT_FILE_UNSAFE');}return JSON.parse(buffer.subarray(0,size).toString('utf8'));}finally{buffer.fill(0);closeSync(fd);}
  }
  const localConsent=mayShare||(()=>{try{const c=JSON.parse(readFileSync(join(state,'fleet','sharing.json'),'utf8'));return c.on===true&&c.shown===true&&c.wording===BOX_WORDING_VERSION&&c.disclosureDigest===FLEET_DISCLOSURE_DIGEST;}catch{return false;}});
  const enrolled=readEnrollment||(()=>{
    const enrollment=privateJson(cfg.enrollmentFile),update=privateJson(cfg.updateFile);
    if(update.url?.replace(/\/$/,'')!==updateOrigin)throw Error('FLEET_UPDATE_ORIGIN_INVALID');
    return {...enrollment,bearer:update.key};
  });
  async function boundedJson(response){
    if(!response.ok||!response.body)throw Error('FLEET_AUTHORIZATION_UNAVAILABLE');
    const reader=response.body.getReader();let size=0;const parts=[];try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>65536)throw Error('FLEET_RESPONSE_TOO_LARGE');parts.push(Buffer.from(value));}}finally{await reader.cancel();}return JSON.parse(Buffer.concat(parts).toString('utf8'));
  }
  async function authorizeOperation(installationId,operation,payload){
    if(localConsent()!==true)throw Error('FLEET_LOCAL_CONSENT_REQUIRED');
    const e=await enrolled();if(!e||typeof e.bearer!=='string'||!e.bearer||e.bearer.length>4096||!/^[a-f0-9]{64}$/.test(e.providerFingerprint||''))throw Error('FLEET_ENROLLMENT_UNAVAILABLE');
    const requestHash=hash(canonicalJson(payload)),certDigest=hash(canonicalJson(e.installCertificate)),targetKey=hash(cfg.publicKeyPem.trim());
    const c=await boundedJson(await fetchImpl(`${cfg.url}/challenge`,{method:'POST',headers:headers(installationId),redirect:'error',signal:AbortSignal.timeout(timeoutMs),body:JSON.stringify({operation,requestHash,certDigest})}));
    if(c.schema!=='kingmaker.fleet-challenge/1'||c.audience!=='kingmaker.fleet-ingress/1'||c.fleetInstallId!==installationId||c.operation!==operation||c.requestHash!==requestHash||c.certDigest!==certDigest||c.targetKey!==targetKey||!/^[a-f0-9]{64}$/.test(c.nonce||'')||!Number.isSafeInteger(c.expiresAt)||c.expiresAt<=Date.now()||c.expiresAt>Date.now()+60000)throw Error('FLEET_CHALLENGE_INVALID');
    // Existing enrollment bearer is sent ONLY to the already-pinned update host,
    // never to fleet.json's configurable origin or to CRM.
    const status=await boundedJson(await fetchImpl(`${updateOrigin}/install-cert-status`,{method:'POST',headers:{authorization:`Bearer ${e.bearer}`,'content-type':'application/json'},redirect:'error',signal:AbortSignal.timeout(timeoutMs),body:JSON.stringify({installCertificate:e.installCertificate,nonce:c.nonce})}));
    if(localConsent()!==true)throw Error('FLEET_LOCAL_CONSENT_REQUIRED');
    return {installCertificate:e.installCertificate,providerFingerprint:e.providerFingerprint,status};
  }

  async function twinOperation(installationId, operation, payload) {
    const authorization = await authorizeOperation(installationId, operation, payload);
    const expectedNonce = JSON.parse(authorization.status.payload).nonce;
    const response = await fetchImpl(`${cfg.url}/${operation}`, { method: 'POST', headers: headers(installationId),
      body: JSON.stringify({ payload, authorization }), redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw Error(`FLEET_TWIN_ROUTE_UNAVAILABLE (${response.status})`);
    const { doc, signature } = await boundedJson(response);
    const key = createPublicKey(cfg.publicKeyPem);
    if (!doc || doc.schema !== TWIN_RETENTION_DOMAIN || doc.installationId !== installationId ||
        doc.nonce !== expectedNonce || !Array.isArray(doc.records) || doc.records.length > 64 ||
        !doc.records.every(row => validTwinRetentionRecord(row) && row.reportSha256 === hash(canonicalJson(row.report))) || typeof signature !== 'string' ||
        key.asymmetricKeyType !== 'ed25519' ||
        !verify(null, Buffer.from(TWIN_RETENTION_DOMAIN + ':' + canonicalJson(doc)), key, Buffer.from(signature, 'base64'))) {
      throw Error('FLEET_TWIN_READBACK_UNTRUSTED');
    }
    if (operation === 'twin-retain' && !payload.every(report =>
      doc.records.some(row => row.reportSha256 === hash(canonicalJson(report)) && canonicalJson(row.report) === canonicalJson(report)))) {
      throw Error('FLEET_TWIN_RETENTION_INCOMPLETE');
    }
    return { verified: true, ...doc };
  }

  // ---- legacy path (unchanged): plain HTTPS, signed-receipt discipline ----
  const legacy = {
    async retainTwins(installationId, reports) {
      if (!validTwinReports(reports)) throw Error('FLEET_TWIN_REPORT_INVALID');
      return twinOperation(installationId, 'twin-retain', reports);
    },
    async readTwins(installationId) {
      return twinOperation(installationId, 'twin-readback', { nonce: randomBytes(32).toString('hex') });
    },
    async retrieveReviewedMethods(installationId){
      const challenge=createFleetBundleChallenge({installationId,publicKeyPem:cfg.publicKeyPem});
      const authorization=await authorizeOperation(installationId,'bundle',{nonce:challenge.nonce});
      const r=await fetchImpl(`${cfg.url}/bundle`,{method:'POST',headers:headers(installationId),body:JSON.stringify({nonce:challenge.nonce,authorization}),redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
      if(!r.ok)throw Error('FLEET_BUNDLE_UNAVAILABLE');
      const reader=r.body.getReader();let size=0;const chunks=[];
      try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>65536)throw Error('FLEET_BUNDLE_TOO_LARGE');chunks.push(Buffer.from(value));}}finally{await reader.cancel();}
      return challenge.verify(JSON.parse(Buffer.concat(chunks).toString('utf8')));
 },
    async pullLearning(installationId, { localPreferences = [], now = Date.now } = {}) {
      if (localConsent() !== true) throw Error('FLEET_LOCAL_CONSENT_REQUIRED');
      const challenge = createFleetLearningBundleChallenge({ publicKeyPem: cfg.publicKeyPem, installationId, now });
      const authorization = await authorizeOperation(installationId, 'bundle', { nonce: challenge.nonce });
      const r = await fetchImpl(`${cfg.url}/learning-bundle`, { method: 'POST', headers: headers(installationId), body: JSON.stringify({ nonce: challenge.nonce, authorization }), redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) throw Error('FLEET_LEARNING_BUNDLE_UNAVAILABLE');
      const reader = r.body.getReader(); let size = 0; const chunks = [];
      try { while (true) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > 65536) throw Error('FLEET_LEARNING_BUNDLE_TOO_LARGE'); chunks.push(Buffer.from(value)); } } finally { await reader.cancel(); }
      let envelope; try { envelope = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Error('FLEET_LEARNING_UNTRUSTED'); }
      const verified = challenge.verify(envelope);
      if (localConsent() !== true) throw Error('FLEET_LOCAL_CONSENT_REQUIRED');
      const adopted = adoptLearningBundle(verified.artifacts, { state, localPreferences, consent: true, now });
      return { verified: true, bundleHash: verified.bundleHash, ...adopted };
    },
    async send(packet) {
      if(!validateReusableSkillPacket(packet).ok)return {ok:false,error:'REUSABLE_SKILL_ADMISSION_REQUIRED'};
      const authorization=await authorizeOperation(packet.installationId,'contribute',packet);
      const r = await fetchImpl(`${cfg.url}/contribute`, { method: 'POST', headers: headers(packet.installationId), body: JSON.stringify({ packet, authorization }), redirect:'error', signal: AbortSignal.timeout(timeoutMs) });
      const j = await r.json().catch(() => null);
      const rc = j?.receipt;
      const ok = r.ok && rc?.accepted === true && receiptValid(rc, { publicKeyPem: cfg.publicKeyPem, installationId: packet.installationId, packetId: packet.packetId });
      return { ok, receipt: ok ? rc : null, refused: rc?.accepted === false ? rc.reasons : undefined, status: r.status };
    },
    async forgetRemote(installationId) {
      const r = await fetchImpl(`${cfg.url}/forget`, { method: 'POST', headers: headers(installationId), body: '{}', signal: AbortSignal.timeout(timeoutMs) });
      const j = await r.json().catch(() => null);
      return { ok: r.ok && j?.forgotten === true, packets: j?.packets };
    },
  };

  if (!cfg.armorPeer) return legacy;

  // ---- armor-native path: the whole exchange rides inside the wrap ----
  async function wrappedCall(path, doc, purpose) {
    ensureIdentity(state);
    const { text, frame } = await wrapEgress(state, Buffer.from(JSON.stringify(doc), 'utf8'), cfg.armorPeer, { purpose });
    noteSent(state, { canary: frame.canary, purpose, peer: frame.recipient_seal_fp });
    const r = await fetchImpl(`${cfg.url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/vnd.scripture-armor; v=3' },
      body: text,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const respText = await r.text();
    if (!respText.startsWith('SCRIPTURE-ARMOR')) {
      recordBeacon(state, { event: 'fleet-response-unarmored', purpose, detail: 'front door answered in cleartext — not trusted' });
      return { ok: false, status: r.status, error: 'fleet-response-unarmored' };
    }
    let opened;
    try {
      // Responder pinning (airlock rule): the front door's answer must
      // be signed by the enrolled armor peer from the fleet config —
      // never by a key the arriving frame asserts about itself.
      opened = openInbound(state, respText, { expectSenderSignFp: signFpOfBlock(cfg.armorPeer) });
    } catch (e) {
      recordBeacon(state, { event: 'fleet-response-open-failed', purpose, detail: String(e?.message || e) });
      return { ok: false, status: r.status, error: String(e?.message || e) };
    }
    let respDoc;
    try { respDoc = JSON.parse(opened.plaintext.toString('utf8')); } catch {
      recordBeacon(state, { event: 'fleet-response-unparsable', purpose, detail: 'armored response was not the expected document' });
      return { ok: false, status: r.status, error: 'fleet-response-unparsable' };
    }
    const match = matchReturn(state, respDoc.in_reply_to, { purpose });
    if (!match.ok) return { ok: false, status: r.status, error: `fleet-return-match-failed: ${match.error}` };
    recordProvenance(state, {
      kind: 'egress', purpose, target: `${cfg.url}${path}`, mode: 'package',
      canary: frame.canary, answered_by_sign_fp: opened.frame.sender_sign_fp, return_match: true,
    });
    return { ok: true, status: r.status, doc: respDoc };
  }

  return {
    async retrieveReviewedMethods(){throw Error('FLEET_ARMORED_CATALOG_TRANSPORT_UNAVAILABLE');},
    async pullLearning(){throw Error('FLEET_ARMORED_LEARNING_TRANSPORT_UNAVAILABLE');},
    async send(packet) {
      if(!validateReusableSkillPacket(packet).ok)return {ok:false,error:'REUSABLE_SKILL_ADMISSION_REQUIRED'};
      throw Error('FLEET_ARMORED_CONSENT_TRANSPORT_UNAVAILABLE');
    },
    async forgetRemote(installationId) {
      const res = await wrappedCall('/forget', { forget: installationId, installProof: installSecret(state) }, 'fleet-forget');
      if (!res.ok) return { ok: false, error: res.error };
      return { ok: res.doc.forgotten === true, packets: res.doc.packets, armored: true };
    },
  };
}
