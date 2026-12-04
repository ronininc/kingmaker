// Child process for the cross-process claim race in tests/kingmaker-build-worker/run.ts.
// It opens the SAME runtime database as the parent, spins until a shared start instant so both children
// read the queue at (nearly) the same moment, claims once, and prints the outcome as JSON.
const [runtimeRoot, tenantId, workerId, startAtRaw] = process.argv.slice(2);
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = `${runtimeRoot}/data`;
process.env.SOLOMON_ENV_PATH = `${runtimeRoot}/.env`;
process.env.SOLOMON_SECURE_ROOT = `${runtimeRoot}/secure`;
process.env.NODE_ENV = 'test';

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const bp = await import('../../server/src/runtime/build-program-queue-runtime.js');
  await initDb();
  const startAt = Number(startAtRaw);
  while (Date.now() < startAt) { /* spin to the shared start instant */ }
  const claimed = bp.claimNextQueuedBuildProgram({ tenantId, workerId });
  console.log(JSON.stringify({ workerId, claimed: claimed ? claimed.program.programId : null }));
}

main().catch((error) => { console.error(error); process.exit(1); });
