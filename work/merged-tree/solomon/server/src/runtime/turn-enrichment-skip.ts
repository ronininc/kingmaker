// TURN ENRICHMENT SKIP — which turns can never use knowledge retrieval or the memory-palace recall.
//
// Both lookups only ENRICH a turn: they feed the semantic planner and the answer lane's reference
// excerpts. On the 8 GB host they cost 2-7 s and 0.2-6 s every turn (turn-timing log, 2026-09-28),
// including turns whose route is already fixed by an exact parser and whose answer never reads them:
//   • the operator's own CRM records / engines   (crm-commands.ts, crm-engines.ts)
//   • a Mac-control / WhatsApp / in-app-browser device intent, incl. "open espn.com" (voice-device-lane.ts)
//   • a new Google Doc                           (google-doc-create-intent.ts)
//   • a bare confirmation or cancellation        ("yes", "go ahead", "cancel" — the device/pending grammar)
//   • the status brief                           ("what do we got going on" — status-brief.ts)
// Every test below delegates to the EXISTING parser for that lane; no regex is duplicated here, so a
// grammar change in the lane moves this predicate with it. A real question matches none of them and
// keeps its enrichment.

import { parseCrmCommand } from './crm-commands.js';
import { parseCrmEngineCommand } from './crm-engines.js';
import { isVoiceDeviceIntent, isDeviceConfirmation, isDeviceDecline } from './voice-device-lane.js';
import { isGoogleDocCreateRequest } from './google-doc-create-intent.js';
import { isStatusBriefQuestion } from './status-brief.js';

export type EnrichmentSkipReason = 'crm-command' | 'crm-engine' | 'device-lane' | 'google-doc-create' | 'confirmation' | 'cancellation' | 'status-brief';

// A confirmation answers a question already asked; anything longer is a new request that merely starts
// with "yes"/"no" (same six-word ceiling pending-intent.ts resolveIntentConfirmation uses).
const BARE_REPLY_MAX_WORDS = 6;
// "no, what time is it in Tokyo" starts with a decline word but is a question — it keeps enrichment.
const CARRIES_A_QUESTION = /\?|\b(?:what|who|whom|whose|where|when|why|how|which)\b/i;

/** Why this turn cannot use enrichment, or null when it should be enriched as before. Pure. */
export function enrichmentSkipReason(transcript: string): EnrichmentSkipReason | null {
  const text = String(transcript ?? '').trim();
  if (!text) return null;
  const words = text.split(/\s+/).filter(Boolean).length;
  if (words <= BARE_REPLY_MAX_WORDS && !CARRIES_A_QUESTION.test(text)) {
    if (isDeviceConfirmation(text)) return 'confirmation';
    if (isDeviceDecline(text)) return 'cancellation';
  }
  if (isStatusBriefQuestion(text)) return 'status-brief';
  if (parseCrmCommand(text)) return 'crm-command';
  if (parseCrmEngineCommand(text)) return 'crm-engine';
  if (isVoiceDeviceIntent(text)) return 'device-lane';
  if (isGoogleDocCreateRequest(text)) return 'google-doc-create';
  return null;
}

export function shouldSkipTurnEnrichment(transcript: string): boolean {
  return enrichmentSkipReason(transcript) !== null;
}
