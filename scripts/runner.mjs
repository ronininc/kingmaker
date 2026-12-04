#!/usr/bin/env node
// scripts/runner.mjs — run the K Office daemon runner as a process (lib/runner.mjs).
//
// The runner NEVER mints: Kingmaker mints the seat token and hands it to the daemon once, through the
// environment (K_OFFICE_SEAT_TOKEN). Office folder: K_OFFICE_DIR, else the office's default home
// (Files/Office in Kingmaker's home). Pipeline: <office folder>/pipeline/.
//
//   node scripts/runner.mjs --once    one poll pass, print the outcomes, exit
//   node scripts/runner.mjs           poll every K_OFFICE_POLL_MS (default 1000) until SIGINT/SIGTERM
import { defaultOfficeDir, openOfficeStore } from '../lib/k-office.mjs';
import { createRunner } from '../lib/runner.mjs';

const token = process.env.K_OFFICE_SEAT_TOKEN;
if (!token) {
  console.error('K_OFFICE_SEAT_TOKEN is not set. Kingmaker mints the seat token; the runner never does.');
  process.exit(2);
}
const dir = process.env.K_OFFICE_DIR ?? defaultOfficeDir();
const store = openOfficeStore(dir);
const runner = createRunner({ store, token });

const held = store.verify(token);
if (!held.ok) {
  console.error(`seat token refused: ${held.reason} — every job this runner is offered will be refused and ledgered.`);
} else {
  console.log(`k-office runner: seat ${held.claims.seat}, caps [${held.claims.caps.join(', ')}], office ${dir}`);
}

if (process.argv.includes('--once')) {
  console.log(JSON.stringify(await runner.tick(), null, 2));
} else {
  runner.start({ intervalMs: Math.max(50, Number(process.env.K_OFFICE_POLL_MS ?? 1000) || 1000) });
  const off = () => { runner.stop(); process.exit(0); };
  process.on('SIGINT', off);
  process.on('SIGTERM', off);
}
