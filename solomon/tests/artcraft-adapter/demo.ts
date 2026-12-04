#!/usr/bin/env tsx
/**
 * ARTCRAFT DEMO — one real pipeline task, end to end, through Solomon driving one ArtCraft app.
 *
 *   operator: "FilmCraft, cut this clip to 15 seconds starting at 8.8 seconds with captions"
 *   router   → create lane → planArtcraft → read-back with a binding (nothing runs)
 *   operator: "go ahead" → re-plan on the binding → FilmCraft in the no-network jail → probe-verified reel
 *            → STARTED / PRODUCED on the hash-chained audit → receipt.json beside the reel, signed with the
 *            governance key and re-checked by verifyArtcraftReceipt
 *
 * The captions are the Ronin Clipper's own whisper.cpp transcript fixture (fixtures/talk.transcript.json, from
 * ronininc-crm tools/clipper/fixtures). The footage is a generated stand-in: the operator's episodes live on the Mac.
 *
 * Needs SOLOMON_ARTCRAFT_BIN_DIR (built filmcraft-cli), ffmpeg (to make the stand-in footage) and an OS sandbox.
 * Run: SOLOMON_ARTCRAFT_BIN_DIR=/path/to/release npm run demo:artcraft -- [out-dir]
 */
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

const HERE = dirname(fileURLToPath(import.meta.url));

async function main(): Promise<void> {
  const outDir = process.argv[2];
  if (!process.env.SOLOMON_ARTCRAFT_BIN_DIR) throw new Error('Set SOLOMON_ARTCRAFT_BIN_DIR to the folder holding filmcraft-cli.');
  initMetaGovernanceTestRuntime('solomon-artcraft-demo-');
  await bootstrapMetaGovernanceStorage();
  const { artcraftInboxDir, verifyArtcraftReceipt } = await import('../../server/src/runtime/artcraft/artcraft-engine.js');
  const { inferWorkflowRoute } = await import('../../server/src/runtime/governed-voice-workflow.js');
  const { planRoute } = await import('../../server/src/runtime/route-dispatch.js');
  const { getDb } = await import('../../server/src/storage/db.js');
  const { getGeneratedMediaDir } = await import('../../server/src/utils/runtime-paths.js');

  const inbox = artcraftInboxDir();
  const clip = join(inbox, 'ep12.mp4');
  const made = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=60', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=60:sample_rate=48000', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip]);
  if (made.status !== 0) throw new Error('ffmpeg could not make the stand-in footage.');
  cpSync(join(HERE, 'fixtures', 'talk.transcript.json'), join(inbox, 'ep12.transcript.json'));

  const say = (who: string, text: string) => console.log(`\n${who}: ${text}`);
  const words = 'FilmCraft, cut this clip to 15 seconds starting at 8.8 seconds with captions';
  say('operator', words);
  const route = inferWorkflowRoute(words, 'UNKNOWN');
  const ctx = { tenantId: 'primary', userId: 'operator', conversationId: 'artcraft-demo', transcript: words };
  const proposal = await planRoute(route, ctx);
  if (proposal.kind !== 'READY' || !proposal.confirmFirst || !proposal.binding) throw new Error(`expected a read-back, got ${proposal.kind}`);
  say(`solomon [${route} lane, nothing run yet]`, proposal.spoken);

  say('operator', 'go ahead');
  const started = Date.now();
  const confirmed = await planRoute(route, { ...ctx, confirmedBinding: proposal.binding });
  if (confirmed.kind !== 'READY') throw new Error(`expected READY on the go-ahead, got ${confirmed.kind}`);
  const done = await confirmed.execute();
  say(`solomon [${Math.round((Date.now() - started) / 1000)} s]`, done.spoken);

  const rows = getDb().prepare(`SELECT mutationType, entityId, newHash FROM governed_mutation_events WHERE entityType = 'artcraft_job' ORDER BY rowid`).all() as Array<{ mutationType: string; entityId: string; newHash: string }>;
  console.log('\naudit chain:');
  for (const r of rows) console.log(`  ${r.mutationType}  job ${r.entityId.slice(0, 8)}  hash ${String(r.newHash).slice(0, 16)}…`);
  // planRoute files the result in Solomon's artifact store (artifactId becomes the store id); the receipt is
  // served under /generated-media, which maps back onto the generated-media folder.
  const receiptUrl = (done.output as { receiptUrl?: string } | undefined)?.receiptUrl ?? '';
  const receiptPath = receiptUrl ? join(getGeneratedMediaDir(), ...receiptUrl.replace(/^\/generated-media\//, '').split('/').map(decodeURIComponent)) : '';
  console.log(`\nartifact store id: ${done.artifactId}`);
  if (!done.executed || !existsSync(receiptPath)) throw new Error('the reel was not produced');
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as { outputs: Array<{ file: string }> };
  console.log(`\nreceipt.json:\n${readFileSync(receiptPath, 'utf8')}`);
  const check = verifyArtcraftReceipt(receiptPath);
  console.log(`receipt check: ${check.ok ? 'OK' : 'FAILED'}, ${check.detail}`);
  if (!check.ok) throw new Error('the receipt did not verify');
  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    for (const o of receipt.outputs) cpSync(join(dirname(receiptPath), o.file), join(outDir, o.file));
    cpSync(receiptPath, join(outDir, basename(receiptPath)));
    console.log(`copied the reel and receipt to ${outDir}`);
  }
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
