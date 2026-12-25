// lib/answer-model.mjs — who sits in the answering seat: the biggest model on this computer that fits it.
//
// The floor writer (lib/mac-profiles.mjs) is a 3B, picked because it runs on the weakest computer. It stayed the default
// on every computer, so a Mac with a 14B installed still answered, and planned website builds, on the 3B. Here the
// installed models are ranked by size, the biggest that fits goes first, and the next one steps in when the memory policy
// refuses a load. The floor writer has its place among them by size: on a new Mac it is the biggest, so it goes first there.
// A decision model never sits here: it sorts and checks what the big one said, and most of them cannot write at all.
//
// The owner's own choice always wins: the bar's picker, `kingmaker models use`, or any SOLOMON_* setting.
// KINGMAKER_BIG_MODEL=0 goes back to the floor writer.
import { DECISION_MODEL_REGISTRY } from './decision-router.mjs';
import { looksAbliterated } from './models.mjs';
import { isOpenJev } from './open-jev.mjs';

const GB = 1e9;
const LOAD_FACTOR = 1.1, WORKING_GB = 2, SHARE_OF_MEMORY = 0.75;   // weights as loaded, the context, what the rest of the computer keeps
const NOT_A_WRITER = /embed|rerank|guard|shield|whisper|ocr|moondream|llava|minicpm-v|vision|[-:.\d]vl\b|decision|classifier|router|reward|\bbge\b|draft/i;
const NOT_CHAT = /[-:](base|text)\b/i;
const REMOTE = /[-:]cloud\b/i;                                     // Ollama's hosted models: nothing leaves this computer here
const CODER = /coder|codestral|devstral|starcoder|codellama|code-?gemma/i;

export const bigModelOn = (env = process.env) => String(env.KINGMAKER_BIG_MODEL ?? '').trim() !== '0';

/** Pure: does a model this big run here with room for its context and the rest of the computer? */
export const fits = (gb, memGb) => gb * LOAD_FACTOR + WORKING_GB <= memGb * SHARE_OF_MEMORY;

/**
 * Is this a decision model, by its name? The one list is the registry (lib/decision-router.mjs), read each time, so one
 * registered later counts too; Open JEV is not in it and is known by its name. Whoever made the build, and the size or
 * tag it carries, change nothing: `nimble` is also `maker/Nimble-9B-GGUF:Q4_K_M`.
 */
const plainName = (name) => `-${String(name ?? '').split('/').pop().split(':')[0].toLowerCase().replace(/[^a-z0-9]+/g, '-')}-`;
export const isDecisionModel = (name) => isOpenJev(name) || DECISION_MODEL_REGISTRY.some((r) => plainName(name).includes(plainName(r.name)));

/** Pure: Ollama's /api/tags rows as {tag, gb}. */
export function sizedModels(rows) {
  return (rows ?? []).map((m) => ({ tag: String(m?.name ?? ''), gb: Number(m?.size) / GB, remote: Boolean(m?.remote_host || m?.remote_model), families: [m?.details?.family, ...(m?.details?.families ?? [])].filter(Boolean).map(String) }))
    .filter((m) => m.tag && Number.isFinite(m.gb) && m.gb > 0);
}

/**
 * Pure: the models for the seat, best first. The biggest wins, with two exceptions: an abliterated model at least 60% as
 * big as the biggest (this stack runs those), and for code a coder at least half as big as the biggest.
 */
export function rankAnswerModels(models, { memGb, kind = 'text' } = {}) {
  const usable = (models ?? []).filter((m) => !m.remote && !REMOTE.test(m.tag) && !NOT_A_WRITER.test(m.tag) && !NOT_CHAT.test(m.tag) && !isDecisionModel(m.tag)
    && !(m.families ?? []).some((f) => /bert/i.test(f)) && fits(m.gb, memGb));
  const top = Math.max(0, ...usable.map((m) => m.gb));
  const lead = (m) => (kind === 'code' && CODER.test(m.tag) && m.gb >= top * 0.5 ? 2 : 0) + (looksAbliterated(m.tag) && m.gb >= top * 0.6 ? 1 : 0);
  return usable.sort((a, b) => (lead(b) - lead(a)) || (b.gb - a.gb) || a.tag.localeCompare(b.tag)).map(({ tag, gb }) => ({ tag, gb }));
}

const THINKING_ROLES = ['SOLOMON_OLLAMA_MODEL', 'SOLOMON_AGENT_PLANNER_MODEL', 'SOLOMON_DRAFT_MODEL'];
const CODE_ROLES = ['SOLOMON_LOCAL_CODING_MODEL', 'SOLOMON_SNIPPET_MODEL', 'SOLOMON_BUILD_MODEL'];

/**
 * Pure: the engine's settings for the same seat, so a website build is planned and coded by the big model too. The
 * decision model is left alone: it sorts and checks what the big one says. A role the owner set is never touched, and
 * nothing is set unless it is bigger than `beyondGb` (the floor writer), so a small computer keeps today's picks.
 */
export function bigModelEnv(models, { memGb, env = process.env, beyondGb = 2.5 } = {}) {
  if (!bigModelOn(env) || String(env.SOL_GHOST_ABLITERATED ?? '').trim() === '0') return {};
  const text = rankAnswerModels(models, { memGb })[0], code = rankAnswerModels(models, { memGb, kind: 'code' })[0];
  const set = (roles, m) => (m && m.gb > beyondGb ? roles.filter((r) => !String(env[r] ?? '').trim()).map((r) => [r, m.tag]) : []);
  return Object.fromEntries([...set(THINKING_ROLES, text), ...set(CODE_ROLES, code)]);
}

/** Pure: how much the seat reads at once. 4096 is the floor writer's measured default; a big model left at it loses the
 *  start of any real page or brief. A number the owner set themselves is kept. */
export const seatContext = (configured, { gb = 0, memGb = 0, floorDefault = 4096 } = {}) =>
  (configured === floorDefault && gb > 2.5 ? (memGb >= 24 ? 16384 : 8192) : configured);

/**
 * One turn in the seat. `list` gives today's {tag, gb} rows; `run(model, {gb})` answers. A load the memory policy refuses
 * (error.refused) goes to the next biggest; any other failure is the caller's, as before.
 */
export async function answerInSeat({ pin = null, kind = 'text', list, floor, memGb, env = process.env, run, log = () => {} }) {
  if (pin || !bigModelOn(env)) return run(floor, {});
  const ranked = rankAnswerModels(await list().catch(() => []), { memGb, kind });
  // The floor writer keeps the place its size gives it; put last it lost the seat to a smaller model. It is added only when it is not among them.
  const seats = ranked.some((m) => m.tag === floor) ? ranked : [...ranked, { tag: floor }];
  for (const [i, m] of seats.entries()) {
    try {
      const answer = await run(m.tag, m.gb ? { gb: m.gb } : {});
      log('answer_seat', { model: m.tag, gb: m.gb ? Math.round(m.gb * 10) / 10 : null, place: i });
      return answer;
    } catch (error) {
      if (!error?.refused || i === seats.length - 1) throw error;
      log('answer_seat_too_big', { model: m.tag, next: seats[i + 1].tag });
    }
  }
}
