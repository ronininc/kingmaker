#!/usr/bin/env tsx
/**
 * VOICE DISMISS MATCHER SUITE (#15)
 * Proves the agnostic session-dismiss matcher closes an open follow-up session on the right phrases and
 * does NOT swallow ordinary commands (which would strand the operator with no way to keep talking).
 * The matcher is identity-agnostic (no "Solomon" required).
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/voice-dismiss/run.ts
 */
import { matchesVoiceDismiss } from '../../desktop/packaged-speech-orchestrator.mjs';

let passed = 0;
let failed = 0;
function check(label: string, cond: boolean, detail: string): void {
  console.log(`  ${cond ? 'PASS' : 'FAIL'} ${label}: ${detail}`);
  if (cond) passed += 1; else failed += 1;
}

const DISMISS = [
  "that's all",
  'that will be all',
  "we're done",
  "i'm done",
  'session over',
  'end session',
  'end the session',
  "you're dismissed",
  'you are dismissed',
  'dismissed',
  'goodbye',
  'goodbye solomon',
  'stand down',
  "okay that's all for now",
];
const KEEP = [
  'what happened in the car industry this week',
  'show me the sources you used',
  'tell me about tariffs',
  "that's a lot of money",
  'draft an email to the vendor',
  'what needs my attention',
  'summarize the meeting',
  'done deal with the supplier', // "done" mid-phrase, not a dismissal of Solomon
];

async function main(): Promise<void> {
  for (const p of DISMISS) check(`dismiss: "${p}"`, matchesVoiceDismiss(p) === true, 'should end the session');
  for (const p of KEEP) check(`keep: "${p}"`, matchesVoiceDismiss(p) === false, 'should NOT end the session');
  check('empty/undefined is safe', matchesVoiceDismiss('') === false && matchesVoiceDismiss(undefined as unknown as string) === false, 'no false dismiss on empty');

  console.log(`\nvoice-dismiss ${passed}/${passed + failed}`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
