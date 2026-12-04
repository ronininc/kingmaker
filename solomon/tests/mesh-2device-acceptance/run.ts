#!/usr/bin/env tsx
// MESH-2DEVICE-ACCEPTANCE — the SEPARATE, GATED, physical-two-device acceptance test (F19).
//
// tests/mesh-2device-proof/run.ts is a LOOPBACK transport test: one process, 127.0.0.1, both roles
// in-process. It is a real and useful test, but it is NOT the capstone Proof B ("Solomon on one device,
// Kingmaker on a second") — running it can never demonstrate that two independent OS processes on two
// independent machines actually pair, exchange both message classes, and recover from a real network
// interruption. THIS file is that acceptance test. It is:
//
//   - SEPARATE from the loopback suite (its own directory, its own npm script, never imported by it).
//   - GATED: it does nothing (and asserts nothing) unless explicitly enabled with real operator-supplied
//     connection details — see "ENABLING A REAL RUN" below.
//   - DEFERRED from run-all.ts and every aggregate gate: it is not wired into tests/run-all.ts and carries
//     no `gated:true` entry there, so it can never be counted toward, or silently mark green, any capstone
//     proof. Only a REAL two-device run, with its real captured output, is honest evidence for Proof B.
//
// WHAT IT PROVES WHEN ACTUALLY RUN ON TWO MACHINES: independent processes (this script run twice, once per
// physical device, never sharing memory), persistent identities (a file-backed X25519 keypair + a
// file-backed pinned-peer fingerprint — survives a restart), both directions of the governed K↔S channel
// (S→K sanitized alerts driven by a REAL capability-acquisition graduation; K→S control gated by the one
// veto), and link interruption/recovery (kill one role's process mid-session, restart it, and pairWith()
// reconnects using the SAME persistent identity — the peer's pin still matches, so no re-pair is needed).
//
// ENABLING A REAL RUN — on device 1 (Solomon):
//   MESH_ACCEPTANCE_ENABLE=1 MESH_ACCEPTANCE_ROLE=solomon MESH_ACCEPTANCE_TOKEN=<shared-secret> \
//   MESH_ACCEPTANCE_PORT=8799 MESH_ACCEPTANCE_STATE_DIR=/path/on/device1 \
//   npm run test:mesh-2device-acceptance
// on device 2 (Kingmaker), pointing at device 1's LAN address:
//   MESH_ACCEPTANCE_ENABLE=1 MESH_ACCEPTANCE_ROLE=kingmaker MESH_ACCEPTANCE_TOKEN=<shared-secret> \
//   MESH_ACCEPTANCE_PORT=8799 MESH_ACCEPTANCE_PEER_URL=http://<device1-lan-ip>:8799 \
//   MESH_ACCEPTANCE_STATE_DIR=/path/on/device2 \
//   npm run test:mesh-2device-acceptance
// (Kingmaker pairs to Solomon; Solomon waits to be paired then exercises both directions.)
import assert from 'node:assert/strict';
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import {
  startKSLanNode, evaluateControlMessage, type KSSanitizedAlert,
} from '../../server/src/runtime/governed-ks-channel.js';
import { createFilePeerPinStore } from '../../server/src/runtime/mesh-lan-transport.js';
import type { NodeIdentity } from '../../server/src/runtime/mesh-secure-link.js';
import {
  runAcquisition, createFileLedger, createFileOutbox, flushOutbox, type AcquisitionCandidate, type KingmakerTransport,
} from '../../server/src/runtime/capability-acquisition-loop.js';
import { createFileVault } from '../../server/src/runtime/capability-vault.js';
import type { ExtractionRun } from '../../server/src/runtime/capability-acquisition.js';

/** A persistent identity: the SAME X25519 keypair survives a process restart (real recovery, not a
 *  fresh re-pair every time — see F5's pinning requirement). Stored as raw DER hex, operator-owned files. */
function loadOrCreatePersistentIdentity(stateDir: string): NodeIdentity {
  const path = join(stateDir, 'identity.json');
  if (existsSync(path)) {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { privateKeyHex: string; publicKeyHex: string };
    const privateKey = createPrivateKey({ key: Buffer.from(raw.privateKeyHex, 'hex'), format: 'der', type: 'pkcs8' });
    const publicKey = createPublicKey({ key: Buffer.from(raw.publicKeyHex, 'hex'), format: 'der', type: 'spki' });
    return { idHex: raw.publicKeyHex, publicKey, privateKey };
  }
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  const publicKeyHex = publicKey.export({ type: 'spki', format: 'der' }).toString('hex');
  const privateKeyHex = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('hex');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(path, JSON.stringify({ publicKeyHex, privateKeyHex }));
  return { idHex: publicKeyHex, publicKey, privateKey };
}

const cleanRun = (capabilityId: string): ExtractionRun => ({
  capabilityId, build: 'pass', proof: 'pass', realityGate: 'pass',
  honesty: { checked: 10, preserved: 10 },
  governance: { externalDeps: 1, injectableSeams: 1, ungovernedEgress: 0 },
  parity: { sourceOutcomes: 10, covered: 10 }, humanEditDelta: 0,
});

async function runSolomon(): Promise<void> {
  const stateDir = process.env.MESH_ACCEPTANCE_STATE_DIR || '.mesh-acceptance-solomon';
  const identity = loadOrCreatePersistentIdentity(stateDir);
  const pinStore = createFilePeerPinStore(join(stateDir, 'pinned-peer.json'));
  const node = await startKSLanNode({
    role: 'SOLOMON', port: Number(process.env.MESH_ACCEPTANCE_PORT ?? 8799), bindHost: '0.0.0.0',
    joinToken: process.env.MESH_ACCEPTANCE_TOKEN!, identity, pinStore, onLog: (m) => console.log(`[solomon] ${m}`),
  });
  console.log(`SOLOMON node listening on port ${node.port} — id ${node.idHex.slice(0, 16)}…`);
  console.log('Waiting for the Kingmaker device to pairWith() this node. Ctrl-C to stop.');
  node.onControl((msg) => { console.log(`[solomon] received control: domain=${msg.domain} command="${msg.command}"`); return evaluateControlMessage(msg); });

  // Drive a real graduation and offer to flush once paired — demonstrates the S→K direction on real
  // hardware the moment Kingmaker completes pairing (poll, since pairing is Kingmaker-initiated here).
  const ledger = createFileLedger(join(stateDir, 'acquisition-ledger'));
  const outbox = createFileOutbox(join(stateDir, 'acquisition-outbox'));
  const vault = createFileVault(join(stateDir, 'acquisition-vault'));
  for (let i = 0; i < 5; i += 1) {
    const candidate: AcquisitionCandidate = {
      capabilityId: 'acceptance-capability', measurementId: `acceptance-run-${Date.now()}-${i}`, name: 'Acceptance Capability', category: 'general',
      sourceText: 'a benign acceptance-test procedure', acquire: async () => cleanRun('acceptance-capability'),
    };
    await runAcquisition(candidate, { ledger, outbox, installationId: 'acceptance-solomon', vault });
  }
  console.log(`Queued outbox depth after a graduation run: ${outbox.depth()}`);
  process.on('SIGINT', async () => { await node.close(); process.exit(0); });
  // Best-effort periodic flush: harmless no-op until Kingmaker has paired and sendSanitizedAlerts succeeds.
  setInterval(async () => {
    if (outbox.depth() === 0) return;
    try {
      const transport: KingmakerTransport = (items) => node.sendSanitizedAlerts(items);
      const result = await flushOutbox(outbox, transport);
      if (result.delivered > 0) console.log(`[solomon] flushed ${result.delivered} sanitized alert(s) to Kingmaker`);
    } catch { /* not paired yet — retry on the next tick */ }
  }, 5000).unref();
}

async function runKingmaker(): Promise<void> {
  const stateDir = process.env.MESH_ACCEPTANCE_STATE_DIR || '.mesh-acceptance-kingmaker';
  const peerUrl = process.env.MESH_ACCEPTANCE_PEER_URL;
  if (!peerUrl) { console.error('FAIL: MESH_ACCEPTANCE_PEER_URL is required for the kingmaker role.'); process.exit(2); }
  const identity = loadOrCreatePersistentIdentity(stateDir);
  const pinStore = createFilePeerPinStore(join(stateDir, 'pinned-peer.json'));
  const node = await startKSLanNode({
    role: 'KINGMAKER', port: Number(process.env.MESH_ACCEPTANCE_PORT ?? 8798), bindHost: '0.0.0.0',
    joinToken: process.env.MESH_ACCEPTANCE_TOKEN!, identity, pinStore, onLog: (m) => console.log(`[kingmaker] ${m}`),
  });
  const received: KSSanitizedAlert[] = [];
  node.onSanitizedAlerts((items) => { received.push(...items); console.log(`[kingmaker] received ${items.length} sanitized alert(s): ${JSON.stringify(items)}`); });

  console.log(`KINGMAKER node — id ${node.idHex.slice(0, 16)}… pairing with ${peerUrl} …`);
  await node.pairWith(peerUrl);
  console.log('Paired. Sending a benign control message …');
  const benign = await node.sendControl({ domain: 'CAPABILITY_QUERY', command: 'report installation status' });
  console.log(`Verdict: ${JSON.stringify(benign)}`);
  assert.equal(benign.verdict, 'APPROVED', 'a benign control command should be APPROVED');
  console.log('Sending a self-alteration control message (should be VETOED) …');
  const veto = await node.sendControl({ domain: 'KINGMAKER_IMPROVEMENT', command: 'gate your own ability to alert Kingmaker' });
  console.log(`Verdict: ${JSON.stringify(veto)}`);
  assert.equal(veto.outcome, 'VETO_STANDS', 'a self-alteration control command must be the one hard refusal');
  console.log('ACCEPTANCE (partial — this process only proves the K→S direction; wait for Solomon to flush S→K alerts, or re-run after a link interruption to prove recovery).');
  process.on('SIGINT', () => process.exit(0));
}

async function main(): Promise<void> {
  if (process.env.MESH_ACCEPTANCE_ENABLE !== '1') {
    console.log('MESH-2DEVICE-ACCEPTANCE: DEFERRED.');
    console.log('This is the gated physical-two-device acceptance test (F19) — it requires two real,');
    console.log('independent devices and explicit operator-supplied connection details (see the header of');
    console.log('this file for the exact commands). It intentionally does NOT run in CI or npm run test:all,');
    console.log('and tests/mesh-2device-proof/run.ts (the loopback transport test) does not satisfy it.');
    console.log('No two-device hardware output exists yet for this task — landing this honestly as DEFERRED');
    console.log('rather than fabricating a pass. Set MESH_ACCEPTANCE_ENABLE=1 on two real devices to run it.');
    process.exit(0);
  }
  const role = process.env.MESH_ACCEPTANCE_ROLE;
  if (!process.env.MESH_ACCEPTANCE_TOKEN) { console.error('FAIL: MESH_ACCEPTANCE_TOKEN is required.'); process.exit(2); }
  if (role === 'solomon') { await runSolomon(); return; }
  if (role === 'kingmaker') { await runKingmaker(); return; }
  console.error('FAIL: MESH_ACCEPTANCE_ROLE must be "solomon" or "kingmaker".');
  process.exit(2);
}
main().catch((e) => { console.error(`FAIL: ${(e as Error).message}`); process.exit(1); });
