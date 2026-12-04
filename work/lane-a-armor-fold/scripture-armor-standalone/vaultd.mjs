#!/usr/bin/env node
// vaultd.mjs — the Scripture Armor vault daemon (the matching copy).
// Zero-dependency Node >= 22 (node:crypto only).
//
// This daemon holds ONE installation's identity and is the only thing that
// can open files sealed to that identity. It listens on a Unix domain socket.
//
// Scripture Armor is a CLOSED LOOP: this daemon is the loop's boundary
// keeper. When a package is issued for this loop, its hash is REGISTERED
// with the daemon at egress (`register` command, sent by armor.mjs at wrap
// time; see registry.json in the identity dir). When a package comes back,
// the daemon performs the RETURN-MATCH before anything else: the presented
// frame's canary, plaintext SHA-256, expiry, and sender must equal what
// this machine issued. A packet this loop never issued, a packet whose
// frame no longer matches its issuance, and a packet that was already
// returned once (replay) are all refused as BEACON EVENTS — a distinct
// record in the testimony log naming the canary, the reason class, the
// presented path, and this receiving surface. Sight, not strike.
//
// Only a package that passes the return-match reaches the second gate: the
// daemon validates it (frame signature valid, not expired) and HOLDS the
// request as pending until the owner approves locally with:
//
//     node vaultd.mjs approve [--socket <path>] [--id <request-id>]
//
// Pending is a CLAIM, not just a state: the moment a package pends, its
// registry entry is atomically marked claimed by that pending request, so
// a second presentation of the same canary — even concurrently, on
// another connection — beacon-refuses (replay-claimed) instead of pending
// a twin. No approval inside the window (default 120 s) and the request
// dies AND the claim is released: a released claim is not a consumption —
// the package has not returned until an unwrap succeeds, and may pend
// again. A successful unwrap consumes the registry entry and clears the
// claim in the same write (one-shot return). Every attempt — registered,
// matched, claimed, beaconed, approved, unwrapped, refused, timed out,
// failed — is written to the log. The log testifies.
//
// Approval here is a LOCAL owner action on the host. Any fleet-scale consent
// mechanism belongs to the deployment, not to this public tool.
//
// Run:    node vaultd.mjs serve [--identity-dir <dir>]
//                 [--socket <path>] [--out-dir <dir>] [--approval-window-ms <n>]
// Client: node vaultd.mjs <status|pending|approve|unwrap> …

import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  loadIdentity, defaultIdentityDir, parseScriptureFile, verifyFrameSignature,
  armorDecode, unsealFileKey, openSealedFile,
} from './armor.mjs';

function parseFlags(args) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      flags[args[i].slice(2)] = args[i + 1] && !args[i + 1].startsWith('--') ? args[++i] : true;
    } else pos.push(args[i]);
  }
  return { flags, pos };
}

// ---------------------------------------------------------------------------
// Client modes (status / pending / approve / unwrap)
// ---------------------------------------------------------------------------

function rpc(socketPath, obj, { stream = false } = {}) {
  return new Promise((resolve, reject) => {
    const conn = net.createConnection(socketPath);
    let buf = '';
    const lines = [];
    conn.on('connect', () => conn.write(JSON.stringify(obj) + '\n'));
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx); buf = buf.slice(idx + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        lines.push(msg);
        console.log(JSON.stringify(msg));
        if (!stream) { conn.end(); resolve(lines); return; }
        if (msg.state === 'unwrapped' || msg.ok === false) { conn.end(); resolve(lines); return; }
      }
    });
    conn.on('error', reject);
    conn.on('close', () => resolve(lines));
  });
}

async function clientMain(cmd, flags, pos) {
  const dir = flags['identity-dir'] ? path.resolve(flags['identity-dir']) : defaultIdentityDir();
  const socketPath = flags.socket ? path.resolve(flags.socket) : path.join(dir, 'vaultd.sock');
  if (cmd === 'status') await rpc(socketPath, { cmd: 'status' });
  else if (cmd === 'pending') await rpc(socketPath, { cmd: 'pending' });
  else if (cmd === 'approve') await rpc(socketPath, { cmd: 'approve', id: flags.id || pos[0] || null });
  else if (cmd === 'unwrap') {
    if (!pos[0]) throw new Error('usage: unwrap <file.scripture> [out-name]');
    await rpc(socketPath, { cmd: 'unwrap', path: path.resolve(pos[0]), out: pos[1] || null }, { stream: true });
  }
}

// ---------------------------------------------------------------------------
// Daemon
// ---------------------------------------------------------------------------

function serve(flags) {
  const dir = flags['identity-dir'] ? path.resolve(flags['identity-dir']) : defaultIdentityDir();
  const socketPath = flags.socket ? path.resolve(flags.socket) : path.join(dir, 'vaultd.sock');
  const outDir = flags['out-dir'] ? path.resolve(flags['out-dir']) : path.join(dir, 'out');
  const windowMs = flags['approval-window-ms'] ? Number(flags['approval-window-ms']) : 120000;

  const id = loadIdentity(dir);
  if (!id) {
    console.error(`error: no identity in ${dir} — run armor.mjs identity first`);
    process.exit(1);
  }
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const logFile = path.join(dir, 'vaultd.log');
  const startedAt = Date.now();
  const pending = new Map();

  function log(event) {
    const line = JSON.stringify({ ts: new Date().toISOString(), ...event });
    fs.appendFileSync(logFile, line + '\n', { mode: 0o600 });
  }

  // --- Issued-hash registry (the loop's memory of what it sent out) -------
  // registry.json in the identity dir, mode 0600, rewritten atomically on
  // every mutation and re-read on every operation, so it survives daemon
  // restarts and stays consistent if more than one local daemon serves the
  // same identity. Entry: {canary, sha256, recipient_seal_fp, sender_sign_fp,
  // expiry, issued_at, returned_at, claim?} — returned_at null until the
  // one successful return consumes it; claim {id, at} present only while a
  // pending request holds the entry (claim-at-pend, see handleUnwrap).
  const registryFile = path.join(dir, 'registry.json');

  function loadRegistry() {
    try {
      const reg = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
      if (reg && typeof reg === 'object' && reg.entries) return reg;
    } catch {}
    return { v: 1, entries: {} };
  }

  function saveRegistry(reg) {
    const tmp = `${registryFile}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(reg, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, registryFile);
    try { fs.chmodSync(registryFile, 0o600); } catch {}
  }

  // Release a pending request's claim on a registry entry. Only the claim
  // holder (matching pending id) can release; a release is NOT a
  // consumption — returned_at is untouched, so the package may pend again.
  // Returns true if a claim was actually released.
  function releaseClaim(canary, pendingId) {
    const reg = loadRegistry();
    const e = reg.entries[canary];
    if (e && e.claim && e.claim.id === pendingId) {
      delete e.claim;
      saveRegistry(reg);
      return true;
    }
    return false;
  }

  // A beacon event: the homing-beacon record. A packet surfaced at this
  // boundary that does not match what this machine issued. Distinct event
  // type in the testimony log, with the receiving surface identified.
  function beacon(conn, { frame, filePath, reason_class, expected = {} }) {
    log({
      event: 'beacon',
      canary: frame?.canary ?? null,
      sha256: frame?.sha256 ?? null,
      reason_class,
      presented_path: filePath ?? null,
      surface: { daemon_label: id.label, seal_fp: id.sealFp, socket: socketPath },
      ...expected,
    });
    send(conn, {
      ok: false, error: `beacon: ${reason_class}`, beacon: true, reason_class,
      canary: frame?.canary ?? null, sha256: frame?.sha256 ?? null,
      ...expected,
    });
  }

  function handleRegister(conn, req) {
    const entries = Array.isArray(req.entries) ? req.entries : [];
    if (!entries.length) { send(conn, { ok: false, error: 'register: no entries' }); return; }
    const reg = loadRegistry();
    const registered = [];
    const refused = [];
    for (const e of entries) {
      if (!e || !e.canary || !e.sha256 || !e.recipient_seal_fp) {
        refused.push({ canary: e?.canary ?? null, error: 'register: entry missing canary/sha256/recipient_seal_fp' });
        continue;
      }
      if (e.recipient_seal_fp !== id.sealFp) {
        refused.push({ canary: e.canary, error: 'register-recipient-mismatch: entry is not sealed to this copy' });
        continue;
      }
      const prior = reg.entries[e.canary];
      if (prior) {
        if (prior.sha256 !== e.sha256 || (prior.expiry ?? null) !== (e.expiry ?? null)) {
          refused.push({ canary: e.canary, error: 'register-conflict: canary already issued with different hash/expiry' });
          continue;
        }
        registered.push(e.canary); // idempotent re-registration of the same issuance
        continue;
      }
      reg.entries[e.canary] = {
        canary: e.canary,
        sha256: e.sha256,
        recipient_seal_fp: e.recipient_seal_fp,
        sender_sign_fp: e.sender_sign_fp ?? null,
        expiry: e.expiry ?? null,
        issued_at: e.issued_at || new Date().toISOString(),
        returned_at: null,
      };
      registered.push(e.canary);
    }
    if (registered.length) saveRegistry(reg);
    log({
      event: 'register', result: 'recorded',
      count: registered.length, canaries: registered,
      refused: refused.length ? refused : undefined,
    });
    send(conn, { ok: true, registered: registered.length, canaries: registered, refused });
  }

  function send(conn, obj) {
    try { conn.write(JSON.stringify(obj) + '\n'); } catch {}
  }

  function refuse(conn, entry, reason) {
    log({
      event: 'unwrap', result: `refused: ${reason}`,
      canary: entry?.frame?.canary ?? null, sha256: entry?.frame?.sha256 ?? null,
      file: entry?.filePath ?? null,
    });
    send(conn, { ok: false, error: reason });
  }

  function executeUnwrap(entry) {
    const { frame, conn } = entry;
    try {
      const fileKey = unsealFileKey(id.sealPriv, frame);
      const plaintext = openSealedFile(fileKey, frame, entry.payload);
      const digest = crypto.createHash('sha256').update(plaintext).digest('hex');
      if (digest !== frame.sha256) throw new Error('plaintext-hash-mismatch');
      const outName = path.basename(entry.outName || `unwrapped-${frame.canary.slice(0, 8)}.bin`);
      const dest = path.join(outDir, outName);
      fs.writeFileSync(dest, plaintext, { mode: 0o600 });
      try { fs.chmodSync(dest, 0o600); } catch {}
      // One-shot return: a successful unwrap consumes the registry entry
      // and clears the claim in the same registry write. The same packet
      // presented again is a replay — a beacon event.
      const reg = loadRegistry();
      if (reg.entries[frame.canary]) {
        reg.entries[frame.canary].returned_at = new Date().toISOString();
        delete reg.entries[frame.canary].claim;
        saveRegistry(reg);
      }
      log({ event: 'unwrap', result: 'unwrapped', canary: frame.canary, sha256: digest, out: dest, registry: 'returned' });
      send(conn, { ok: true, state: 'unwrapped', out: dest, sha256: digest, canary: frame.canary });
    } catch (err) {
      // The unwrap failed, so the package has NOT returned: release the
      // claim (not a consumption) so a later presentation can pend again.
      if (entry.id) releaseClaim(frame.canary, entry.id);
      log({
        event: 'unwrap', result: `failed: ${err.message}`,
        canary: frame.canary, sha256: frame.sha256, file: entry.filePath,
      });
      send(conn, { ok: false, error: `unwrap-failed: ${err.message}` });
    }
  }

  function handleUnwrap(conn, req) {
    const filePath = req.path;
    let parsed;
    try {
      parsed = parseScriptureFile(fs.readFileSync(filePath, 'utf8'));
    } catch (err) {
      log({ event: 'unwrap', result: `refused: unparseable (${err.message})`, canary: null, sha256: null, file: filePath });
      send(conn, { ok: false, error: `unparseable: ${err.message}` });
      return;
    }
    const { frame, body } = parsed;
    const entry = {
      frame, filePath, outName: req.out, conn, payload: null,
      context: typeof req.context === 'string' ? req.context.slice(0, 300) : null,
      registryStatus: null,
    };
    if (frame.recipient_seal_fp !== id.sealFp) {
      refuse(conn, entry, 'recipient-mismatch: this package was not sealed to this copy');
      return;
    }
    // RETURN-MATCH — the closed loop's core check, before approval exists.
    // The presented frame must equal what this machine issued under this
    // canary: same plaintext hash, same expiry, same sender. Divergence in
    // any of them — or no issuance at all, or an issuance already consumed
    // by a successful return — is a beacon event, never a routine approval.
    const issued = loadRegistry().entries[frame.canary];
    if (!issued) {
      beacon(conn, { frame, filePath, reason_class: 'never-issued' });
      return;
    }
    if (issued.returned_at) {
      beacon(conn, { frame, filePath, reason_class: 'replay-consumed', expected: { returned_at: issued.returned_at } });
      return;
    }
    if (issued.sha256 !== frame.sha256) {
      beacon(conn, { frame, filePath, reason_class: 'hash-mismatch', expected: { expected_sha256: issued.sha256 } });
      return;
    }
    if ((issued.expiry ?? null) !== (frame.expiry ?? null)) {
      beacon(conn, { frame, filePath, reason_class: 'expiry-mismatch', expected: { expected_expiry: issued.expiry ?? null } });
      return;
    }
    if (issued.sender_sign_fp && issued.sender_sign_fp !== frame.sender_sign_fp) {
      beacon(conn, { frame, filePath, reason_class: 'sender-mismatch', expected: { expected_sender_sign_fp: issued.sender_sign_fp } });
      return;
    }
    entry.registryStatus = 'issued-by-this-machine';
    if (!verifyFrameSignature(frame, body)) {
      refuse(conn, entry, 'bad-frame-signature');
      return;
    }
    if (frame.expiry && Date.parse(frame.expiry) < Date.now()) {
      refuse(conn, entry, 'expired');
      return;
    }
    try {
      entry.payload = armorDecode(body, Buffer.from(frame.armor_seed, 'base64'));
    } catch (err) {
      refuse(conn, entry, `armor-corrupt: ${err.message}`);
      return;
    }
    const reqId = crypto.randomUUID();
    // CLAIM-AT-PEND — one-shot return is claimed here, not merely checked
    // at presentation and consumed later. In one synchronous read-check-
    // write against the registry (no awaits, so no other request on this
    // daemon can interleave): re-validate the entry's live state and mark
    // it claimed by THIS pending request. A second presentation of the
    // same canary while the claim is live — sequential or concurrent —
    // beacon-refuses (replay-claimed) and never creates a twin pending,
    // so two approvals can never both unwrap the same package.
    {
      const reg = loadRegistry();
      const regEntry = reg.entries[frame.canary];
      if (!regEntry) {
        beacon(conn, { frame, filePath, reason_class: 'never-issued' });
        return;
      }
      if (regEntry.returned_at) {
        beacon(conn, { frame, filePath, reason_class: 'replay-consumed', expected: { returned_at: regEntry.returned_at } });
        return;
      }
      if (regEntry.claim) {
        beacon(conn, {
          frame, filePath, reason_class: 'replay-claimed',
          expected: { claimed_pending: regEntry.claim.id, claimed_at: regEntry.claim.at },
        });
        return;
      }
      regEntry.claim = { id: reqId, at: new Date().toISOString() };
      saveRegistry(reg);
    }
    entry.id = reqId;
    entry.createdAt = Date.now();
    entry.timer = setTimeout(() => {
      pending.delete(reqId);
      // The window closed unapproved: release the claim. A release is not
      // a consumption — the package may pend again on a later presentation.
      releaseClaim(frame.canary, reqId);
      log({
        event: 'unwrap', result: 'refused: approval-timeout',
        canary: frame.canary, sha256: frame.sha256, file: filePath,
      });
      send(conn, { ok: false, error: 'approval-timeout', canary: frame.canary });
    }, windowMs);
    pending.set(reqId, entry);
    log({
      event: 'unwrap', result: 'pending-approval', canary: frame.canary, sha256: frame.sha256,
      file: filePath, sender_sign_fp: frame.sender_sign_fp, registry_status: entry.registryStatus,
      context: entry.context, claim: reqId,
    });
    send(conn, {
      ok: true, state: 'pending-approval', id: reqId, canary: frame.canary,
      sha256: frame.sha256, window_s: Math.round(windowMs / 1000),
      sender_sign_fp: frame.sender_sign_fp, registry_status: entry.registryStatus,
      context: entry.context,
      note: 'owner approval required: vaultd.mjs approve',
    });
  }

  function handleApprove(conn, req) {
    let entry = null;
    if (req.id) entry = pending.get(req.id) || null;
    else if (pending.size === 1) entry = [...pending.values()][0];
    if (!entry) {
      // Covers approve-with-no-pending, double-approve, and
      // approve-after-window (the timer already removed the entry).
      log({ event: 'approve', result: 'refused: no-matching-pending-request', id: req.id ?? null });
      send(conn, { ok: false, error: 'no-matching-pending-request' });
      return;
    }
    // CLAIM RE-VALIDATION — an approval may only execute for the pending
    // that holds the registry claim. A stale approval (entry consumed by
    // another path) or a foreign one (claim held by a different pending)
    // can never consume someone else's claim: refuse, drop this pending,
    // and leave the registry exactly as it stands.
    {
      const regEntry = loadRegistry().entries[entry.frame.canary];
      if (!regEntry || regEntry.returned_at || !regEntry.claim || regEntry.claim.id !== entry.id) {
        pending.delete(entry.id);
        clearTimeout(entry.timer);
        log({
          event: 'approve', result: 'refused: claim-not-held', id: entry.id,
          canary: entry.frame.canary, sha256: entry.frame.sha256,
          registry_status: !regEntry ? 'never-issued' : regEntry.returned_at ? 'replay-consumed' : 'claimed-by-other',
        });
        send(conn, { ok: false, error: 'claim-not-held: this pending does not hold the registry claim', canary: entry.frame.canary });
        send(entry.conn, { ok: false, error: 'approval-refused: claim-not-held', canary: entry.frame.canary });
        return;
      }
    }
    pending.delete(entry.id);
    clearTimeout(entry.timer);
    log({ event: 'approve', result: 'approved', canary: entry.frame.canary, sha256: entry.frame.sha256 });
    send(conn, { ok: true, approved: entry.id, canary: entry.frame.canary });
    executeUnwrap(entry);
  }

  const MAX_FRAME_BYTES = 1024 * 1024; // one request line; packages travel by path, not by socket
  const server = net.createServer((conn) => {
    let buf = '';
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.length > MAX_FRAME_BYTES && !buf.includes('\n')) {
        // Unterminated oversized frame: refuse, testify, drop the connection.
        log({ event: 'connection', result: 'refused: oversized-frame', bytes: buf.length });
        conn.destroy();
        return;
      }
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx); buf = buf.slice(idx + 1);
        if (!line.trim()) continue;
        let req;
        try { req = JSON.parse(line); } catch { send(conn, { ok: false, error: 'bad-json' }); continue; }
        if (req.cmd === 'status') {
          const regEntries = Object.values(loadRegistry().entries);
          send(conn, {
            ok: true, label: id.label, seal_fp: id.sealFp, sign_fp: id.signFp,
            uptime_s: Math.round((Date.now() - startedAt) / 1000), pending: pending.size,
            registry_issued: regEntries.filter((e) => !e.returned_at).length,
            registry_returned: regEntries.filter((e) => e.returned_at).length,
          });
        } else if (req.cmd === 'pending') {
          send(conn, {
            ok: true,
            pending: [...pending.values()].map((e) => ({
              id: e.id, canary: e.frame.canary, sha256: e.frame.sha256,
              file: e.filePath, age_s: Math.round((Date.now() - e.createdAt) / 1000),
              sender_sign_fp: e.frame.sender_sign_fp, registry_status: e.registryStatus,
              context: e.context ?? null,
            })),
          });
        } else if (req.cmd === 'approve') handleApprove(conn, req);
        else if (req.cmd === 'register') handleRegister(conn, req);
        else if (req.cmd === 'unwrap') handleUnwrap(conn, req);
        else send(conn, { ok: false, error: `unknown command: ${req.cmd}` });
      }
    });
    conn.on('close', () => {
      for (const [reqId, entry] of pending) {
        if (entry.conn === conn) {
          clearTimeout(entry.timer);
          pending.delete(reqId);
          // The requester went away unapproved: release the claim so the
          // package can pend again (a release is not a consumption).
          releaseClaim(entry.frame.canary, reqId);
          log({
            event: 'unwrap', result: 'refused: requester-disconnected',
            canary: entry.frame.canary, sha256: entry.frame.sha256, file: entry.filePath,
          });
        }
      }
    });
    conn.on('error', () => {});
  });

  try { fs.unlinkSync(socketPath); } catch {}
  server.listen(socketPath, () => {
    log({ event: 'daemon', result: 'started', seal_fp: id.sealFp, socket: socketPath });
    console.log(`vaultd listening on ${socketPath}`);
    console.log(`identity: ${id.label}  seal fp ${id.sealFp}`);
    console.log(`out dir: ${outDir}  approval window: ${Math.round(windowMs / 1000)}s`);
  });
  const shutdown = () => {
    // Shutdown cleanup: release every live pending's claim before exit, so
    // a restart never inherits claims whose pendings no longer exist. A
    // release is not a consumption — those packages may pend again.
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      releaseClaim(entry.frame.canary, entry.id);
    }
    pending.clear();
    try { fs.unlinkSync(socketPath); } catch {}
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

// ---------------------------------------------------------------------------

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { flags, pos } = parseFlags(rest);
  const clientCmds = ['status', 'pending', 'approve', 'unwrap'];
  try {
    if (!cmd || cmd === 'serve') serve(flags);
    else if (clientCmds.includes(cmd)) {
      clientMain(cmd, flags, pos).catch((err) => {
        console.error(`error: ${err.message}`);
        process.exit(1);
      });
    } else {
      console.error('usage: vaultd.mjs <serve|status|pending|approve|unwrap> …');
      process.exit(2);
    }
  } catch (err) {
    console.error(`error: ${err.message}`);
    process.exit(1);
  }
}

main();
