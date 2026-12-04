#!/usr/bin/env tsx
// TURN-ENRICHMENT-SKIP — knowledge retrieval + memory-palace recall are skipped ONLY for turns an exact
// parser already owns (CRM command/engine, device lane incl. "open <site>", Google Doc create, a bare
// yes/no). Real questions keep their enrichment. Pure — no Ollama, no network.

import assert from 'node:assert/strict';
import { enrichmentSkipReason, shouldSkipTurnEnrichment } from '../../server/src/runtime/turn-enrichment-skip.js';

let passed = 0;
function expectSkip(text: string, reason: string): void {
  assert.equal(enrichmentSkipReason(text), reason, `"${text}" should skip enrichment as ${reason}, got ${enrichmentSkipReason(text)}`);
  passed += 1;
}
function expectEnriched(text: string): void {
  assert.equal(shouldSkipTurnEnrichment(text), false, `"${text}" must keep enrichment, got skip=${enrichmentSkipReason(text)}`);
  passed += 1;
}

// ── Positive: exact-parser turns skip ────────────────────────────────────────────
expectSkip('yes', 'confirmation');
expectSkip('go ahead', 'confirmation');
expectSkip('yes, send it', 'confirmation');
expectSkip('cancel', 'cancellation');
expectSkip('no', 'cancellation');
expectSkip('never mind', 'cancellation');
expectSkip('move Valley Titans to proposal', 'crm-command');
expectSkip('add a note to Valley Titans: wants a roster page', 'crm-command');
expectSkip('show me my revenue brief', 'crm-command');
expectSkip('open Notes', 'device-lane');
expectSkip('open espn.com', 'device-lane');
expectSkip('go to espn dot com', 'device-lane');
expectSkip('send Sarah a whatsapp saying running late', 'device-lane');
expectSkip('create a google doc called Launch Plan', 'google-doc-create');

// ── Negative: real questions keep enrichment ─────────────────────────────────────
expectEnriched('what is the capital of France');
expectEnriched('how do you say thank you in Spanish');
expectEnriched('what do you know about Valley Titans');
expectEnriched('tell me about black holes');
expectEnriched('who won the world cup in 2022');
expectEnriched('should I raise my prices this quarter');
// Starts with a yes/no word but is a question or a new request — not a bare reply.
expectEnriched('no, what time is it in Tokyo');
expectEnriched('yes and while you are at it rebuild the whole menu for the season');
expectEnriched('stop words in NLP explained with examples please now');
expectEnriched('');

console.log(`turn-enrichment-skip: ${passed} checks passed`);
