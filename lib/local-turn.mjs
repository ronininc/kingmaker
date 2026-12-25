// lib/local-turn.mjs — one turn on a local model (Ollama on this Mac), for the Kingmaker bar's model picker and the write
// lane. Text only: it answers, it doesn't act (the governed brain, "kingmaker", is the one that drives programs). Qwen3's
// thinking is left out.
//
// The system message is the same every turn while the owner's settings are (the fixed line plus `brief`), so Ollama
// reuses what it already read of it; what was picked for this turn (`turnBrief`, lib/instructions.mjs conductParts) goes
// ahead of the owner's words in the user message instead (after OpenHuman's cacheable prefix, 2026-10-15).
import { AGAIN, JEV_WITHIN_MS } from './model-seat.mjs';
import { meter, meterFail } from './token-meter.mjs';

export const LOCAL_SYSTEM = 'You are a local language model answering a question on the owner\'s Mac. You can only write text: you cannot open apps or websites, look at pages, make images or files, send messages, or do anything on the computer. Never say you will or can do those things. If asked to, say in one sentence to ask Kingmaker with the model picker on Auto, which can. Answer plainly and briefly.';

/** What an answer without a single word is called. */
export const NO_ANSWER = '(no answer)';

export async function localModelTurn(model, text, { brief = '', turnBrief = '', temperature = null, context = null, base = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434', fetchImpl = fetch, policy = null, gb = null, onText = null, after = [] } = {}) {
  const options = { ...(temperature == null ? {} : { temperature }), ...(context == null ? {} : { num_ctx: context }) };
  // THE EVICTION POLICY (lib/eviction-policy.mjs): the write lane's writer load, admitted through the
  // reflex seat keeper's pair cap when the console hands its policy in. A refusal throws with the
  // arithmetic attached (refused: true) instead of the load going ahead on hope. Without a policy the
  // request below is byte-for-byte the legacy one: no keep_alive field at all (Ollama's own default).
  let keepAlive;
  if (policy) {
    const adm = await policy.admit({ model, intent: 'warm', legacy: undefined, ...(gb ? { gb } : {}) });
    if (!adm.ok) { const e = new Error(adm.reason); e.refused = true; e.pairGb = adm.pairGb; e.budgetGb = adm.budgetGb; meterFail({ lane: 'writer', model, error: e }); throw e; }
    keepAlive = adm.keepAlive;
  }
  const r = await fetchImpl(`${base.replace(/\/$/, '')}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, stream: Boolean(onText), ...(keepAlive === undefined ? {} : { keep_alive: keepAlive }), ...(Object.keys(options).length ? { options } : {}), messages: [
      { role: 'system', content: LOCAL_SYSTEM + (brief ? `\n\n${brief}` : '') },
      { role: 'user', content: turnBrief ? `${turnBrief}\n\n${text}` : text }, ...after] }),
    signal: AbortSignal.timeout(gb > 6 ? 600_000 : 180_000) }).catch((error) => { meterFail({ lane: 'writer', model, error }); throw error; });
  if (!r.ok) { meterFail({ lane: 'writer', model }); throw new Error(`the local model ${model} answered ${r.status}`); }
  const j = onText ? await streamed(r, onText) : await r.json(); meter(j, { lane: 'writer', kind: 'turn', model });
  return clean(j?.message?.content) || NO_ANSWER;
}

/**
 * An ordinary answer, in its order: the model in the answering seat writes it, then Jev looks at it (`jev`, a seat of
 * lib/model-seat.mjs), and what is no answer to what the owner `asked` goes back to that same model, once. Jev only says yes or
 * no: his words are never the answer. Where he is missing, late or unsure, or the second try brings nothing, the first one stands.
 */
export async function checkedTurn(model, text, { asked = text, jev = null, log = () => {}, ...opts } = {}) {
  const first = await localModelTurn(model, text, opts), said = first === NO_ANSWER ? '' : first;
  if (said && (!jev || await jev.finished(asked, said, { by: model, within: JEV_WITHIN_MS }))) return first;
  log('answer_again', { model, why: said ? 'jev' : 'empty' });
  const second = await localModelTurn(model, text, { ...opts, after: [...(said ? [{ role: 'assistant', content: said }] : []), { role: 'user', content: AGAIN }] }).catch(() => NO_ANSWER);
  return second === NO_ANSWER ? first : second;
}

const clean = (s) => String(s || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
/** Reads Ollama's line-by-line answer, telling `onText` everything written so far. Returns the last line (it carries the
 *  counts) with the whole text in it, the shape of an answer that was not streamed. */
async function streamed(r, onText) {
  const decoder = new TextDecoder(); let rest = '', content = '', last = {};
  const line = (l) => {
    if (!l.trim()) return;
    last = JSON.parse(l);
    if (last.error) throw new Error(String(last.error).slice(0, 200));
    if (last.message?.content) { content += last.message.content; try { onText(clean(content.replace(/<think>(?![\s\S]*<\/think>)[\s\S]*$/, ''))); } catch { /* showing it is a courtesy, never the answer's problem */ } }
  };
  for await (const chunk of r.body) { const parts = (rest + decoder.decode(chunk, { stream: true })).split('\n'); rest = parts.pop(); parts.forEach(line); }
  line(rest + decoder.decode());
  if (last.done !== true) throw new Error('the local model stopped before it finished');
  return { ...last, message: { ...last.message, content } };
}
