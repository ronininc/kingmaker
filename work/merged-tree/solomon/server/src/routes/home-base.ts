// HOME-BASE ACCESS routes — see runtime/home-base-access.ts for the doctrine.
//   GET    /api/home-base/access            ROOT            which link is active + the paired devices
//   POST   /api/home-base/pairing           ROOT, AT the HB mint a one-time pairing code (direct local peer ONLY)
//   POST   /api/home-base/pair              public          redeem a code → a paired-device owner session
//   DELETE /api/home-base/devices/:id       ROOT            revoke a paired device
import { Router, json } from 'express';
import { authSessionMiddleware, requireRoles } from '../runtime/account-auth.js';
import { isDirectLocalPeer } from '../runtime/local-peer.js';
import { sovereignLocalRuntimeActive } from '../runtime/sovereign-local-session.js';
import { mintPairingCode, redeemPairingCode, resolveHomeBaseLink } from '../runtime/home-base-access.js';
import { issuePairedDeviceSession, listPairedDevices, revokePairedDevice } from '../storage/auth-accounts.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';

export function createHomeBaseRouter(port: number): Router {
  const router = Router();
  // A home base is a sovereign install. A hosted (public-saas) deployment, or one that opted back into the
  // password wall, has no "owner at the desk" to mint codes — so the whole surface does not exist there.
  router.use((_req, res, next) => {
    if (!sovereignLocalRuntimeActive()) return res.status(404).json({ ok: false, error: 'NOT_A_HOME_BASE', message: 'Device pairing is only available on a sovereign home-base install.' });
    return next();
  });

  router.get('/access', authSessionMiddleware, requireRoles(['ROOT']), (req, res) => {
    try {
      const link = resolveHomeBaseLink(port);
      return res.json({ ok: true, data: { link, atHomeBase: isDirectLocalPeer(req), devices: listPairedDevices() } });
    } catch (error) { const n = normalizeDeterministicError(error); return res.status(n.httpStatus).json({ ok: false, error: n.code, message: n.message }); }
  });

  // Minting is the trust root: only someone physically at the home base may do it. A paired device (or
  // anyone else coming through a tunnel) can never mint a code to pair yet another device.
  router.post('/pairing', authSessionMiddleware, requireRoles(['ROOT']), (req, res) => {
    if (!isDirectLocalPeer(req)) {
      return res.status(403).json({ ok: false, error: 'AT_HOME_BASE_REQUIRED', message: 'Pair new devices from the home base itself, not from a streamed device.' });
    }
    const link = resolveHomeBaseLink(port);
    const { code, expiresAt } = mintPairingCode();
    const pairUrl = link.remoteUrl ? `${link.remoteUrl}/pair.html#code=${encodeURIComponent(code)}` : null;
    return res.json({ ok: true, data: { code, expiresAt, pairUrl, link } });
  });

  // Public by necessity (the device has no session yet); the one-time code is the credential, and
  // redeemPairingCode burns every live code after repeated wrong guesses.
  router.post('/pair', json({ limit: '4kb' }), (req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    const deviceName = typeof req.body?.deviceName === 'string' ? req.body.deviceName : '';
    const redeemed = redeemPairingCode(code);
    if (!redeemed.ok) {
      return res.status(redeemed.code === 'LOCKED_OUT' ? 429 : 401).json({ ok: false, error: redeemed.code,
        message: redeemed.code === 'LOCKED_OUT' ? 'Too many wrong codes — make a new pairing code at the home base.' : 'That pairing code is wrong or has expired.' });
    }
    try {
      const session = issuePairedDeviceSession(deviceName);
      return res.json({ ok: true, data: { sessionToken: session.sessionToken, expiresAt: session.expiresAt, deviceId: session.sessionId } });
    } catch (error) { const n = normalizeDeterministicError(error); return res.status(n.httpStatus).json({ ok: false, error: n.code, message: n.message }); }
  });

  router.delete('/devices/:id', authSessionMiddleware, requireRoles(['ROOT']), (req, res) => {
    const revoked = revokePairedDevice(String(req.params.id ?? ''));
    return revoked ? res.json({ ok: true }) : res.status(404).json({ ok: false, error: 'NOT_A_PAIRED_DEVICE', message: 'No active paired device with that id.' });
  });

  return router;
}
