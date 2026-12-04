#!/usr/bin/env tsx
// MODEL-FIRST-ROUTING — stable knowledge answers from the local model first; volatile facts reach out.
//
// The informational answer lane had no local-model rung: a read-only `question`/`research` route
// could only settle a question via deterministic tools → learned source-memory → live web grounding →
// a canned refusal. A translation like "how do you say where is the bathroom in Spanish" satisfies no
// deterministic rung, so it was forced through live grounding and, on a not-grounded read, fell to
// "I couldn't get a usable live source for that yet…" — even though the local model knows it cold.
//
// planAnswerStrategy is the routing decision that fixes this: for a non-volatile `question` it picks
// the model-first lane (internet as fallback), while `research` and any volatile-marked `question`
// still reach out to live grounding, unchanged. These assertions are PURE — no Ollama, no network.

import assert from 'node:assert/strict';
import { planAnswerStrategy, inferWorkflowRoute } from '../../server/src/runtime/governed-voice-workflow.js';

let passed = 0;
function check(label: string, actual: unknown, expected: unknown): void {
  assert.strictEqual(actual, expected, `${label}: expected ${String(expected)}, got ${String(actual)}`);
  passed += 1;
}

// ── 1) Routing decision (pure, no mocks) ──────────────────────────────────────
check(
  'stable translation question → model-first',
  planAnswerStrategy('question', 'how do you say where is the bathroom in Spanish', false),
  'model-first',
);
check(
  'research route → reach-out (router already flagged current/volatile)',
  planAnswerStrategy('research', 'what is the latest iPhone', false),
  'reach-out',
);
check(
  'question with volatile price marker → reach-out',
  planAnswerStrategy('question', 'what is bitcoin trading at right now', false),
  'reach-out',
);
check(
  'forceFresh overrides a stable question → reach-out',
  planAnswerStrategy('question', 'how do you say hello in Spanish', true),
  'reach-out',
);

// Arithmetic and translation are self-contained → model-first (the internet cannot improve them).
check('timeless math question → model-first', planAnswerStrategy('question', 'what is 2 plus 2', false), 'model-first');
check('translate-verb question → model-first', planAnswerStrategy('question', 'translate good morning to Italian', false), 'model-first');
// A definition or how-to REACHES OUT so the answer is source-grounded and the evidence boxes
// fill with inspectable material — a bare local-model answer to a real question was the
// regression the operator hit ("not using the internet / sounding like an idiot").
check('definition question → reach-out', planAnswerStrategy('question', 'what is photosynthesis', false), 'reach-out');
check('how-to question → reach-out', planAnswerStrategy('question', 'how do I hard boil an egg', false), 'reach-out');
check('open-ended "tell me about X" → reach-out', planAnswerStrategy('question', 'tell me about the state of Oregon', false), 'reach-out');

// Volatile markers on the question route must each force reach-out (guards isCacheable coverage).
check('weather marker → reach-out', planAnswerStrategy('question', 'what is the weather in Phoenix', false), 'reach-out');
check('today marker → reach-out', planAnswerStrategy('question', 'what happened in the news today', false), 'reach-out');
check('year marker → reach-out', planAnswerStrategy('question', 'who won the 2024 election', false), 'reach-out');
check('stock marker → reach-out', planAnswerStrategy('question', 'what is the current stock price of Apple', false), 'reach-out');

// ── 2) Router unchanged (guards the invariants) ───────────────────────────────
// planAnswerStrategy changes WHERE an answer comes from, never WHICH route the request takes.
check(
  'translation still routes to question',
  inferWorkflowRoute('how do you say where is the bathroom in Spanish', 'UNKNOWN'),
  'question',
);
check(
  'latest iPhone still routes to research',
  inferWorkflowRoute('what is the latest iPhone', 'UNKNOWN'),
  'research',
);
check(
  'money transfer still routes to guarded-mutation (action still plans)',
  inferWorkflowRoute('transfer $5000 to my bank account', 'UNKNOWN'),
  'guarded-mutation',
);

console.log(`model-first-routing: ${passed}/${passed} passed`);
