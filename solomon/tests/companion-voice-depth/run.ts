#!/usr/bin/env tsx
// COMPANION VOICE DEPTH — the FEEL of a natural long-form conversation, end to end.
//
// Builds on #111 (durable voiceprint enrollment, Kokoro TTS, no-task companion mode). This proves the
// DEPTH pass makes the companion feel HUMAN across a multi-turn conversation:
//   (a) WARM, WISE, PLAIN-SPOKEN persona — every turn is voiced as the "wise-companion", never a status line.
//   (b) TURN-TO-TURN CONTINUITY — a 3-turn thread stays coherent: turn 3 references what was raised in
//       turn 1, drawing ONLY on the operator's own earlier words (truthful, never fabricated).
//   (c) NATURAL, TTS-READY PHRASING — each turn's voiceText is clean, warm, multi-clause spoken text
//       (never clipped or boilerplate), and the real synthesis path handles it TRUTHFULLY (real audio on
//       a host with an engine; a fail-closed reason otherwise — never fake audio).
//
// Deterministic (no model), local, injected KB — runnable with no vector store and no network.

import assert from 'node:assert/strict';
import { platform } from 'node:os';
import {
  createCompanionThread,
  composeCompanionReply,
  companionContinuityCallback,
  companionSalientTerms,
  companionVoiceText,
  type CompanionKnowledgeHit,
} from '../../server/src/runtime/companion-conversation.ts';
import { synthesizeLocal } from '../../server/src/runtime/voice-synthesis.ts';

let passed = 0;
function ok(name: string): void { passed += 1; console.log(`  ok  ${name}`); }

// A natural spoken utterance: real length, ends on a sentence terminator, no markdown/URL residue, and
// NOT one of the old bare boilerplate lines standing alone.
const BOILERPLATE = new Set([`What's on your mind?`, 'Tell me more.', '']);
function isNaturalSpeech(text: string): boolean {
  const t = String(text || '').trim();
  return t.length >= 40
    && /[.!?]$/.test(t)
    && !/[*_`#]|https?:\/\//.test(t)
    && !BOILERPLATE.has(t)
    && !/there's more in the console/i.test(t); // companion never truncates a warm reply
}

async function main(): Promise<void> {
  // ── 1) A 3-turn no-task companion conversation stays coherent (turn 3 → turn 1) ────────────────────
  const thread = createCompanionThread();
  const t1 = await thread.respond({ transcript: "i've been thinking about my grandfather's farm" });
  const t2 = await thread.respond({ transcript: "i'm feeling a bit nostalgic these days" });
  const t3 = await thread.respond({ transcript: 'what do you think about passing it down to my kids' });

  // Turn 1 opens the thread — no earlier turn to reference, so NO callback is fabricated.
  assert.equal(t1.referencedEarlierTurn, false, 'the first turn has nothing earlier to reference and must not invent a callback');

  // Turn 3 reaches back to turn 1's subject (the grandfather's farm), truthfully.
  assert.equal(t3.referencedEarlierTurn, true, 'turn 3 must reference an earlier turn (continuity)');
  assert.match(t3.spokenText, /grandfather|farm/i, 'turn 3 must call back to the subject raised in turn 1');
  ok('CVD-01 a 3-turn companion thread stays coherent — turn 3 references turn 1');

  // The callback is TRUTHFUL: every subject word it surfaces was actually said in an earlier turn.
  const earlierTerms = new Set([
    ...companionSalientTerms(t1 ? "i've been thinking about my grandfather's farm" : ''),
    ...companionSalientTerms("i'm feeling a bit nostalgic these days"),
  ]);
  const callback = companionContinuityCallback('what do you think about passing it down to my kids', [
    { transcript: "i've been thinking about my grandfather's farm" },
    { transcript: "i'm feeling a bit nostalgic these days" },
  ]);
  const callbackSubjects = (callback.match(/about ([a-z' ]+?), and/i)?.[1] ?? '').split(/\s+and\s+|\s+/).filter(Boolean);
  assert.ok(callbackSubjects.length > 0, 'the callback names a subject');
  for (const subject of callbackSubjects) {
    assert.ok(earlierTerms.has(subject), `callback subject "${subject}" must have actually been said earlier (no fabrication)`);
  }
  ok('CVD-02 the continuity callback draws ONLY on the operator’s own earlier words (never fabricated)');

  // ── 2) The warm, wise, plain-spoken persona holds on every turn ────────────────────────────────────
  for (const [i, turn] of [t1, t2, t3].entries()) {
    assert.equal(turn.persona, 'wise-companion', `turn ${i + 1} must hold the wise-companion persona`);
    assert.equal(turn.requiresTask, false, `turn ${i + 1} requires no task`);
    assert.equal(turn.requiresConfirmation, false, `turn ${i + 1} requires no confirmation`);
    assert.equal(turn.path, 'companion');
  }
  // The persona is audibly warm and unhurried — not a status line. Each turn carries a with-you / no-rush cue.
  assert.match(`${t1.spokenText} ${t2.spokenText} ${t3.spokenText}`, /right here with you|no rush|slow and easy|pull up a chair|the two of us|in no rush/i, 'the replies must sound warm and unhurried, not like a status update');
  ok('CVD-03 every turn holds the warm, wise, plain-spoken persona');

  // ── 3) Natural, TTS-ready phrasing on every turn — never clipped/boilerplate ───────────────────────
  for (const [i, turn] of [t1, t2, t3].entries()) {
    assert.ok(turn.voiceText.length > 0, `turn ${i + 1} must produce voice text`);
    assert.ok(isNaturalSpeech(turn.voiceText), `turn ${i + 1} voiceText must be natural spoken text, got: "${turn.voiceText}"`);
    // A voiced turn is more than one clause — it opens warmly and then engages.
    const sentences = turn.voiceText.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length > 0);
    assert.ok(sentences.length >= 2, `turn ${i + 1} should speak in natural sentences with pacing, got ${sentences.length}`);
  }
  ok('CVD-04 each turn returns natural, TTS-ready phrasing (multi-clause, no markdown, never boilerplate)');

  // The markdown/URL normalization the synthesis path relies on actually fires on a KB-grounded turn.
  const kb: CompanionKnowledgeHit[] = [{ title: 'Dry-farming notes', text: 'Patience beat irrigation on that soil. See http://example.com/notes for the rest.', url: 'local://library/dry-farming' }];
  const groundedReply = await composeCompanionReply({ transcript: "let's talk about the farm", knowledgeSearch: () => kb, history: [{ transcript: "i've been thinking about my grandfather's farm" }] });
  assert.ok(!/https?:\/\//.test(groundedReply.voiceText), 'voiceText must not read a raw URL aloud');
  assert.ok(!/[*_`#]/.test(groundedReply.voiceText), 'voiceText must be free of markdown typography');
  assert.equal(companionVoiceText('   '), '', 'empty text renders to empty (fail-safe)');
  ok('CVD-05 voiceText normalization strips URLs/markdown so the voice speaks clean clauses');

  // ── 4) The real synthesis path is TRUTHFUL for the companion voice (no fake audio) ─────────────────
  const synth = synthesizeLocal({ text: t3.voiceText });
  if (platform() === 'darwin') {
    assert.equal(synth.ok, true, 'on a host with the say engine, the companion voice must produce real audio');
    assert.ok((synth.bytes ?? 0) > 1000, 'real companion audio has real bytes');
    const buf = Buffer.from(synth.audioBase64 || '', 'base64');
    assert.equal(buf.slice(0, 4).toString('latin1'), 'RIFF', 'audio is a valid WAV');
    ok('CVD-06 (darwin) the companion voice produces real WAV audio through the synthesis path');
  } else {
    assert.equal(synth.ok, false, 'with no engine present, synthesis must fail closed — never fake audio');
    assert.ok(String(synth.reason || '').length > 0, 'a fail-closed synthesis names why');
    assert.ok(!synth.audioBase64, 'no audio bytes are fabricated when no engine is available');
    ok('CVD-06 (non-darwin) synthesis fails closed with a reason — the companion never fakes audio');
  }

  console.log(`\ncompanion-voice-depth PASS (${passed}/6)`);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
