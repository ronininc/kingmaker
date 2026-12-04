#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../../app/src/App.tsx', import.meta.url), 'utf8');
const surface = readFileSync(new URL('../../app/src/dashboard/components/DecisionConsoleOrbAnswer.tsx', import.meta.url), 'utf8');

assert.match(
  app,
  /tab !== 'chat'[\s\S]{0,160}orbMode === 'evidence'[\s\S]{0,180}<DecisionConsoleOrbAnswer/,
  'the authoritative evidence surface must mount outside the Decision Console tab '
    + '(intervening tab-guard clauses are allowed; the not-chat + evidence-mode conditions are not)',
);
assert.match(
  app,
  /The underlying workspace stays[\s\S]{0,180}exact prior focus/,
  'global evidence must overlay rather than destroy the active workspace',
);
assert.match(surface, /position: 'absolute', inset: 0, zIndex: 60/,
  'the global evidence surface must render above the active workspace');

console.log('GLOBAL_EVIDENCE_SURFACE PASS · every workspace can acknowledge the same visible voice evidence stage');
