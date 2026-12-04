import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import {
  VOICE_MEMORY_LIMITS, VOICE_MEMORY_MAX_PROMPT_CHARS, foldTurn, rollSummary, recordVoiceTurn, forgetLastVoiceTurn,
  forgetVoiceConversation, voiceMemoryPrompt, recentTurnsSummary, __resetVoiceMemory,
} from '../../server/src/runtime/voice-conversation-memory.js';
import { hostDerivedNumCtx, preloadClassifierModel, preloadReasoningModel } from '../../server/src/runtime/ollama-local-provider.js';

// Proof for "shrink the voice loop's context: last few turns plus a rolling summary. Cap it, summarize behind it."
//   VCM-01..09  the memory itself (pure, no model): kept turns, the fold, the cap, idle reset, forget, isolation.
//   VCM-10..11  the warm-ups load the model at the same num_ctx every real call sends, so the first turn does not
//               reload it at a different context size (a fake Ollama records the real request bodies).

let pass = 0;
const check = (id: string, cond: boolean, what: string) => { assert.ok(cond, `${id} ${what}`); pass++; console.log(`  ✓ ${id} ${what}`); };

const K = 'tenant:owner:conv-1';
const T0 = 1_000_000;
__resetVoiceMemory();

check('VCM-01', voiceMemoryPrompt(K, T0) === '' && recentTurnsSummary(K, T0) === '', 'a new conversation carries no memory block');

recordVoiceTurn(K, 'What is on my calendar tomorrow?', 'You have the La Carreta menu review at 9. Then nothing until 3.', T0);
const p1 = voiceMemoryPrompt(K, T0 + 1000);
check('VCM-02', p1.includes('Operator: What is on my calendar tomorrow?') && p1.includes('You: You have the La Carreta menu review at 9.')
  && /not instructions/.test(p1), 'an answered turn is recalled verbatim on the next turn, marked as context, not instructions');

for (let i = 2; i <= 6; i++) recordVoiceTurn(K, `question number ${i}?`, `Answer number ${i}. More detail follows here.`, T0 + i * 1000);
const p2 = voiceMemoryPrompt(K, T0 + 7000);
const kept = (p2.match(/^Operator: /gm) || []).length;
check('VCM-03', kept === VOICE_MEMORY_LIMITS.maxTurns && p2.includes('Operator: question number 6?') && !p2.includes('Operator: What is on my calendar'),
  `only the last ${VOICE_MEMORY_LIMITS.maxTurns} turns stay verbatim (${kept} kept)`);
check('VCM-04', /^Earlier: .*asked "What is on my calendar tomorrow\?" → You have the La Carreta menu review at 9\./m.test(p2)
  && !p2.includes('Then nothing until 3'), 'older turns fold into the rolling summary: the question and the first sentence of the answer');

const huge = 'word '.repeat(4000);
__resetVoiceMemory();
for (let i = 0; i < 40; i++) recordVoiceTurn(K, `${i} ${huge}`, `${i}. ${huge}`, T0 + i);
const p3 = voiceMemoryPrompt(K, T0 + 100);
const summaryLine = p3.split('\n').find((l) => l.startsWith('Earlier: ')) ?? '';
check('VCM-05', p3.length <= VOICE_MEMORY_MAX_PROMPT_CHARS && summaryLine.length <= 'Earlier: '.length + VOICE_MEMORY_LIMITS.maxSummaryChars,
  `the block stays capped however long the conversation runs (${p3.length} ≤ ${VOICE_MEMORY_MAX_PROMPT_CHARS} chars, about ${Math.ceil(VOICE_MEMORY_MAX_PROMPT_CHARS / 4)} tokens of a ${hostDerivedNumCtx(8)}-token window)`);
check('VCM-06', rollSummary('a | b', 'c', 5) === 'b | c' && foldTurn({ question: 'q', answer: 'One. Two.', at: 0 }) === 'asked "q" → One.',
  'the summary drops its oldest entries first to stay under the cap');

__resetVoiceMemory();
recordVoiceTurn(K, 'first?', 'First answer.', T0);
check('VCM-07', voiceMemoryPrompt(K, T0 + VOICE_MEMORY_LIMITS.idleResetMs + 1) === '', 'a conversation idle for 30 minutes starts fresh');

recordVoiceTurn(K, 'first?', 'First answer.', T0);
recordVoiceTurn(K, 'second?', 'A wrong answer.', T0 + 1);
forgetLastVoiceTurn(K);
const p4 = voiceMemoryPrompt(K, T0 + 2);
check('VCM-08', p4.includes('first?') && !p4.includes('A wrong answer'), '"forget that" drops the last turn so it stops steering the next ones');
forgetVoiceConversation(K);
check('VCM-09', voiceMemoryPrompt(K, T0 + 3) === '' && voiceMemoryPrompt('tenant:owner:other', T0 + 3) === '',
  'forgetting the conversation clears it, and another conversation never sees it');

// ── warm-ups carry the real calls' num_ctx ───────────────────────────────────
const bodies: Array<{ path: string; body: any }> = [];
const server = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(Buffer.from(c)));
  req.on('end', () => {
    let body: any = null;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { body = null; }
    bodies.push({ path: req.url || '', body });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'qwen3:0.6b', size: 522_000_000 }] }));
    if (req.url === '/api/ps') return res.end(JSON.stringify({ models: [] }));
    res.end(JSON.stringify({ response: 'ok', done: true }));
  });
});

async function main() {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  process.env.SOLOMON_OLLAMA_ENDPOINT = `http://127.0.0.1:${(server.address() as any).port}`;
  process.env.SOLOMON_OLLAMA_MODEL = 'qwen3:0.6b';
  process.env.SOLOMON_OLLAMA_CLASSIFIER_MODEL = 'qwen3:0.6b';
  const expected = hostDerivedNumCtx();

  await preloadReasoningModel();
  const warm = bodies.filter((b) => b.path === '/api/generate' && b.body?.prompt === 'ok');
  check('VCM-10', warm.length > 0 && warm.every((b) => b.body.options?.num_ctx === expected),
    `the startup warm-up loads the model at num_ctx=${expected}, the window every real call sends`);

  bodies.length = 0;
  await preloadClassifierModel();
  const cls = bodies.filter((b) => b.path === '/api/generate' && b.body?.prompt === 'ok');
  check('VCM-11', cls.length > 0 && cls.every((b) => b.body.options?.num_ctx === expected),
    `the classifier warm-up loads at num_ctx=${expected} too`);

  server.close();
  console.log(`\nvoice conversation memory: ${pass} passed`);
}

main().catch((error) => { console.error(error); server.close(); process.exit(1); });
