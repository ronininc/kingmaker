#!/usr/bin/env tsx
// Operator command for artifact-store KEK custody (same operations as the ROOT routes under
// /api/artifact-store/kek). Prints key IDS only — key material never leaves sealed storage.
//
//   npm run solomon:artifact-store-kek -- status
//   npm run solomon:artifact-store-kek -- rotate          # new active KEK, previous one retained
//   npm run solomon:artifact-store-kek -- rewrap          # re-wrap every DEK under a retained KEK
//   npm run solomon:artifact-store-kek -- drop <kekId> --acknowledge-replicas
//                                                         # forget a retained KEK nothing local references,
//                                                         # after refreshing (or writing off) every replica
//   npm run solomon:artifact-store-kek -- signer [out.pem]
//                                                         # the signing PUBLIC key a worker must trust:
//                                                         # written to out.pem (or printed), for the worker's
//                                                         # SOLOMON_WORKER_TRUSTED_SIGNERS_FILE
import { writeFileSync } from 'node:fs';
import { initDb } from '../src/storage/db.js';
import { getDefaultArtifactStore } from '../src/runtime/artifact-store/index.js';

const [command, arg, ...flags] = process.argv.slice(2);
initDb();
const store = getDefaultArtifactStore();

function print(value: unknown): void { console.log(JSON.stringify(value, null, 2)); }

try {
switch (command) {
  case 'status':
    print(store.keys.kekRing());
    break;
  case 'rotate':
    print(store.keys.rotateKek());
    console.log('[artifact-store-kek] rotated. Run `rewrap` to move existing objects onto the new KEK.');
    break;
  case 'rewrap': {
    const report = store.rewrapKeks();
    print(report);
    if (report.failed.length) process.exitCode = 1;
    break;
  }
  case 'drop':
    if (!arg) { console.error('usage: drop <kekId> [--acknowledge-replicas]'); process.exitCode = 2; break; }
    // Without the flag the store refuses (KEK_DROP_REPLICAS_UNACKNOWLEDGED): it cannot see replicas.
    print(store.dropRetiredKekIfUnreferenced(arg, { acknowledgeReplicas: flags.includes('--acknowledge-replicas') }));
    break;
  case 'signer': {
    // Public key only. With a path the PEM is written to that file (the worker's trusted-signers file);
    // without one it is printed. The worker reads PEM blocks only, so surrounding text is harmless.
    const signer = store.keys.signingKey();
    const pem = signer.publicKeyPem.endsWith('\n') ? signer.publicKeyPem : `${signer.publicKeyPem}\n`;
    if (arg) {
      writeFileSync(arg, pem, { mode: 0o644 });
      console.log(`[artifact-store-kek] wrote signer ${signer.keyId} to ${arg}; point the worker's SOLOMON_WORKER_TRUSTED_SIGNERS_FILE at it.`);
    } else {
      process.stdout.write(pem);
      console.error(`[artifact-store-kek] signer ${signer.keyId}: list this PEM in the worker's SOLOMON_WORKER_TRUSTED_SIGNERS_FILE.`);
    }
    break;
  }
  default:
    console.error('usage: artifact-store-kek <status|rotate|rewrap|drop <kekId> [--acknowledge-replicas]|signer [out.pem]>');
    process.exitCode = 2;
}
} catch (error) {
  // Refusals (KEK_UNKNOWN, KEK_ACTIVE, KEK_STILL_REFERENCED, ...) are reported by code, never as a crash.
  console.error(`[artifact-store-kek] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
