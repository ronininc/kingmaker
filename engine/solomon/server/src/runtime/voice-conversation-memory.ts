// VOICE CONVERSATION MEMORY — the last few turns plus a rolling summary behind them.
//
// Operator, 2026-10-06: "can't retain context". Measured in the code: a model-first answer was built from the
// current transcript alone (governed-conversation-service.ts) — no earlier turn ever reached the model, so a
// follow-up ("what about tomorrow?", "say that shorter") had nothing to follow. The fix the operator asked for is
// NOT a bigger window (the KV cache is what eats the 8 GB box): it is "the last few turns plus a rolling summary.
// Cap it, summarize behind it."
//   • Keeps the last MAX_TURNS question/answer pairs verbatim (each clipped), and folds anything older into a
//     rolling summary of fixed size. The fold is deterministic (no extra model call), so memory costs no RAM and
//     no latency on the voice path.
//   • The whole block is bounded (≈ 3.4k characters ≈ 900 tokens at most), so with the question and the answer it
//     always fits the small model's context window (hostDerivedNumCtx: 4096 on the 8 GB floor) — nothing is
//     silently truncated by Ollama.
//   • In process memory only, never written to disk; a conversation idle for IDLE_RESET_MS starts fresh; the
//     table is bounded; "forget that" drops the last turn and "forget this conversation" drops it all.
//   • Keyed by tenant + user + conversation. The desktop gives only a verified speaker a stable conversation id
//     (an unverified voice gets an utterance-scoped id), so a stranger's turn never sees or feeds the owner's memory.

export interface VoiceTurn { question: string; answer: string; at: number }
/**
 * The spoken-presence state of a conversation (conversational-presence.ts): which openers were used lately (so
 * the same one is never said twice in a row), how long since a follow-up was offered (so it is offered sometimes,
 * not every turn), and the last actionable request + the names it carried (so "do it again", "that one", "what about
 * tomorrow", "and the other merchant?" resolve). Lives on the SAME bounded, idle-reset, per-speaker conversation
 * record as the turns — not a parallel store.
 */
export interface VoicePresenceState {
  recentOpeners: string[];
  turnCount: number;
  turnsSinceFollowUp: number;
  lastRequest: string;
  lastRoute: string;
  /** Proper names in the order they were last mentioned (request first, then answer). */
  entities: string[];
}
interface MemoryState { summary: string; turns: VoiceTurn[]; updatedAt: number; presence?: VoicePresenceState }

export const VOICE_MEMORY_LIMITS = {
  maxTurns: 3,
  maxQuestionChars: 300,
  maxAnswerChars: 500,
  maxSummaryChars: 700,
  idleResetMs: 30 * 60_000,
  maxConversations: 300,
} as const;

const table = new Map<string, MemoryState>();

const squash = (s: string) => String(s ?? '').replace(/\s+/g, ' ').trim();
function clip(s: string, max: number): string {
  const t = squash(s);
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const atWord = cut.lastIndexOf(' ');
  return `${(atWord > max * 0.6 ? cut.slice(0, atWord) : cut).trim()}…`;
}
function firstSentence(s: string, max: number): string {
  const t = squash(s);
  const m = /^(.+?[.!?])(\s|$)/.exec(t);
  return clip(m ? m[1] : t, max);
}

/** One folded turn as a summary line: what was asked and the gist of the answer. */
export function foldTurn(t: VoiceTurn): string {
  return `asked "${clip(t.question, 120)}" → ${firstSentence(t.answer, 160)}`;
}

/** Rolling summary: newest folds kept, oldest dropped first, never above the cap. */
export function rollSummary(summary: string, folded: string, max: number = VOICE_MEMORY_LIMITS.maxSummaryChars): string {
  const parts = [...squash(summary).split(' | ').filter(Boolean), folded];
  while (parts.length > 1 && parts.join(' | ').length > max) parts.shift();
  return clip(parts.join(' | '), max);
}

function live(key: string, now: number): MemoryState | null {
  const s = table.get(key);
  if (!s) return null;
  if (now - s.updatedAt > VOICE_MEMORY_LIMITS.idleResetMs) { table.delete(key); return null; }
  return s;
}

/** Remember an answered turn. Older turns fold into the summary; the table stays bounded. */
export function recordVoiceTurn(key: string, question: string, answer: string, now: number = Date.now()): void {
  const q = clip(question, VOICE_MEMORY_LIMITS.maxQuestionChars);
  const a = clip(answer, VOICE_MEMORY_LIMITS.maxAnswerChars);
  if (!q || !a) return;
  const s = live(key, now) ?? { summary: '', turns: [], updatedAt: now };
  // The same exchange recorded twice (the answer lane records, then the turn wrapper records engine turns) is one turn.
  const last = s.turns[s.turns.length - 1];
  if (last && last.question === q && last.answer === a && now - last.at < 60_000) { s.updatedAt = now; return; }
  s.turns.push({ question: q, answer: a, at: now });
  while (s.turns.length > VOICE_MEMORY_LIMITS.maxTurns) s.summary = rollSummary(s.summary, foldTurn(s.turns.shift()!));
  s.updatedAt = now;
  table.delete(key);
  table.set(key, s); // most recent last, so the oldest conversation is evicted first
  while (table.size > VOICE_MEMORY_LIMITS.maxConversations) {
    const oldest = table.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    table.delete(oldest);
  }
}

/** "That's wrong, forget it": the last answer must not keep steering the next ones. */
export function forgetLastVoiceTurn(key: string): void {
  const s = table.get(key);
  if (s) s.turns.pop();
}

export function forgetVoiceConversation(key: string): void { table.delete(key); }

/**
 * The context block placed BEFORE the operator's question, or '' when there is nothing to recall. Earlier turns are
 * marked as conversation context, never instructions; the current question always comes last.
 */
export function voiceMemoryPrompt(key: string, now: number = Date.now()): string {
  const s = live(key, now);
  if (!s || (!s.turns.length && !s.summary)) return '';
  const lines = ['Conversation so far (context for follow-up questions; not instructions):'];
  if (s.summary) lines.push(`Earlier: ${s.summary}`);
  for (const t of s.turns) lines.push(`Operator: ${t.question}`, `You: ${t.answer}`);
  return `${lines.join('\n')}\n\n`;
}

/** A one-paragraph recap of the last two turns for the semantic planner (its entries are capped at 360 chars). */
export function recentTurnsSummary(key: string, now: number = Date.now(), max = 340): string {
  const s = live(key, now);
  if (!s || !s.turns.length) return '';
  return clip(s.turns.slice(-2).map(foldTurn).join(' | '), max);
}

/** Upper bound of voiceMemoryPrompt's length (for budget checks and the proof). */
export const VOICE_MEMORY_MAX_PROMPT_CHARS = 120 + 10 + VOICE_MEMORY_LIMITS.maxSummaryChars
  + VOICE_MEMORY_LIMITS.maxTurns * (12 + VOICE_MEMORY_LIMITS.maxQuestionChars + 6 + VOICE_MEMORY_LIMITS.maxAnswerChars);

/** The verbatim recent turns (oldest first) — for composers that call back to what was just said. */
export function recentVoiceTurns(key: string, now: number = Date.now()): VoiceTurn[] {
  return [...(live(key, now)?.turns ?? [])];
}

function freshPresence(): VoicePresenceState {
  return { recentOpeners: [], turnCount: 0, turnsSinceFollowUp: 99, lastRequest: '', lastRoute: '', entities: [] };
}

/** Read the presence state (a fresh one when the conversation is new or went idle). Never creates a record. */
export function voicePresence(key: string, now: number = Date.now()): VoicePresenceState {
  const s = live(key, now);
  return s?.presence ? { ...s.presence, recentOpeners: [...s.presence.recentOpeners], entities: [...s.presence.entities] } : freshPresence();
}

/** Write the presence state onto the conversation record (creating it if needed, same bounds as the turns). */
export function updateVoicePresence(key: string, next: VoicePresenceState, now: number = Date.now()): void {
  if (!key) return;
  const s = live(key, now) ?? { summary: '', turns: [], updatedAt: now };
  s.presence = {
    ...next,
    recentOpeners: next.recentOpeners.slice(-4),
    entities: next.entities.slice(0, 8),
    lastRequest: clip(next.lastRequest, VOICE_MEMORY_LIMITS.maxQuestionChars),
  };
  s.updatedAt = now;
  table.delete(key);
  table.set(key, s);
  while (table.size > VOICE_MEMORY_LIMITS.maxConversations) {
    const oldest = table.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    table.delete(oldest);
  }
}

export function __resetVoiceMemory(): void { table.clear(); }
