#!/usr/bin/env tsx
// SOLOMON MUST NOT SPEAK IN TONGUES.
//
// Operator, 2026-10-01: "why is Solomon speaking in tongues?" The voice read a background task's ready line
// verbatim: "It's ready — my read on you'm adding upvote/downvote buttons to your ronininc.org… is on the
// board." Two faults: the title's first→second-person flip matched the I inside "I'm" ("you'm"), and the
// line was spoken with its slashes, domain and truncation ellipsis. The board keeps the written title;
// speech gets spokenTitle().
//
// Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/background-task-speech/run.ts
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-bg-speech-')), 'data');
let passed = 0;
const pass = (name: string) => { passed += 1; console.log(`PASS ${name}`); };

async function main(): Promise<void> {
  const reg = await import('../../server/src/runtime/background-task-registry.js');
  const t = (s: string) => reg.backgroundTaskTitle('decision', s);

  // BTS-1 the exact transcript from 2026-10-01
  const title = t("I'm adding upvote/downvote buttons to my ronininc.org blog posts so the queue leans toward what readers care about");
  assert.ok(!/you'm/i.test(title), title);
  assert.match(title, /^you're adding upvote\/downvote buttons to your ronininc\.org/);
  pass(`BTS-1 "I'm adding … my …" → "${title}"`);

  // BTS-2 contractions and forms say back correctly
  assert.equal(t("I've been thinking about my pricing"), "you've been thinking about your pricing");
  assert.equal(t("I'd like a logo for our taco truck"), "you'd like a logo for your taco truck");
  assert.equal(t("I'll need the deck that's mine by Friday"), "you'll need the deck that's yours by Friday");
  assert.equal(t('should I raise my prices'), 'whether to raise your prices');
  assert.equal(t('I am rebuilding the site myself'), 'you are rebuilding the site yourself');
  pass('BTS-2 I\'ve/I\'d/I\'ll/mine/I am/myself flip to you\'ve/you\'d/you\'ll/yours/you are/yourself');

  // BTS-3 what Solomon SAYS: no slashes, domains spelled, no ellipsis
  assert.equal(reg.spokenTitle("you're adding upvote/downvote buttons to your ronininc.org…"), "you're adding upvote or downvote buttons to your ronininc dot org");
  const line = reg.backgroundReadyLine({ kind: 'decision', transcript: '', title }, { spoken: 'x', executed: true, artifactId: null, awaitingSlotId: null, awaitingConfirmation: false, spokenKind: 'reasoned' } as never);
  assert.ok(!/[\/…]|\.org\b|you'm/.test(line), line);
  assert.match(line, /^It's ready — my read on you're adding upvote or downvote buttons to your ronininc dot org/);
  pass(`BTS-3 spoken ready line: "${line}"`);

  console.log(`\nbackground-task-speech: ${passed}/3 passed`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
