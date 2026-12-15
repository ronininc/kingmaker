// Dedicated native transport only. Never feed a conversation/LLM reply into this controller.
import {randomBytes} from 'node:crypto';
import {checkForUpdate, applyUpdate, takeUpdateLock, releaseUpdateLock} from './update.mjs';

export function createPhoneSignedUpdate({config, installOptions, authenticateOwnerDevice, now = Date.now}) {
  if (typeof authenticateOwnerDevice !== 'function' || !installOptions?.dataDir) throw Error('Owner-device authentication and state are required');
  let outstanding = null, busy = false;
  async function owner(context) {
    const bound = await authenticateOwnerDevice(context);
    if (bound?.role !== 'owner' || !bound.enrolled || !bound.deviceId || !bound.ownerId) throw Error('Enrolled owner device required');
    return JSON.stringify([bound.ownerId, bound.deviceId]);
  }
  return Object.freeze({
    async availableTo(context) {
      try { await owner(context); return true; } catch { return false; }
    },
    async offer(context) {
      const device = await owner(context);
      const offer = await checkForUpdate(config, installOptions);
      if (!offer.available) return {available:false, reason:offer.reason};
      const challenge = randomBytes(24).toString('base64url'), expiresAt = now() + 120_000;
      outstanding = {device, challenge, expiresAt, offer};
      return {available:true, challenge, expiresAt, version:offer.latest, digest:offer.manifestSha256};
    },
    async confirm(context, confirmation) {
      const device = await owner(context);
      const pending = outstanding;
      if (!pending || busy || pending.expiresAt <= now() || pending.device !== device ||
          confirmation?.challenge !== pending.challenge || confirmation?.digest !== pending.offer.manifestSha256 ||
          confirmation?.version !== pending.offer.latest)
        throw Error('Invalid, expired, or already used update confirmation');
      outstanding = null; busy = true;
      let locked = false, started = false;
      try {
        locked = takeUpdateLock(installOptions.dataDir);
        if (!locked) throw Error('Another update is already running');
        const result = await applyUpdate(config, pending.offer, {...installOptions, remoteNoPrompt:true});
        started = result.started === true;
        return {started};
      } finally {
        if (locked && !started) releaseUpdateLock(installOptions.dataDir);
        busy = false;
      }
    },
  });
}
