#!/usr/bin/env tsx
import { initDb } from '../src/storage/db.js';
import { resetFirstRunState } from '../src/storage/first-run.js';

function main(): void {
  initDb();
  const state = resetFirstRunState();

  console.log('[first-run-prep] First-run state reset.');
  console.log(`[first-run-prep] phase=${state.currentPhase}`);
  console.log('[first-run-prep] Solomon will open into the install flow on the next launch.');
}

main();
