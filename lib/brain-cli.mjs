// lib/brain-cli.mjs — the Brain Library from a terminal, with no other agent:
//   kingmaker library search "words"     matching passages
//   kingmaker library read <id>          one item whole
//   kingmaker library ask "question"     the local model answers, with matching passages (text piped in is added)
//   kingmaker library chat               the same as a conversation
// The answer goes to stdout and everything else to stderr, so an answer can be piped or saved.
import { createInterface } from 'node:readline';
import { groundMessages } from './brain-gateway.mjs';
import { createSeat, modelsAt } from './model-seat.mjs';

export const CLI_VERBS = Object.freeze(['search', 'read', 'ask', 'chat']);
const FLAGS = { '--json': false, '--plain': false, '--model': true, '--max': true, '--upstream': true, '--knowledge': true };
const MAX_PIPED = 200_000;
// Library and model text is only text: it must not be able to drive the terminal.
export const plainText = (s) => String(s).replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');

/** Words and options apart. `--` ends the options. An unknown option is an error, not part of the question. */
export function parseLibraryArgs(args) {
  const words = [], opts = {};
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--') { words.push(...args.slice(i + 1)); break; }
    if (!a.startsWith('--')) { words.push(a); continue; }
    if (!Object.hasOwn(FLAGS, a)) throw new Error(`unknown option ${a}`);
    if (!FLAGS[a]) { opts[a.slice(2)] = true; continue; }
    if (args[i + 1] === undefined || args[i + 1].startsWith('--')) throw new Error(`${a} needs a value`);
    opts[a.slice(2)] = args[i += 1];
  }
  if (opts.max !== undefined) { opts.max = Number(opts.max); if (!Number.isInteger(opts.max) || opts.max < 1 || opts.max > 6) throw new Error('--max is a whole number from 1 to 6'); }
  return { text: words.join(' ').trim(), opts };
}

const headersFor = (key) => ({ 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) });
/** The model asked for, or else the biggest one here that writes. */
export async function pickModel(url, { wanted = null, key = null, fetchImpl = fetch, memory } = {}) {
  if (!wanted) return createSeat({ url, key, fetchImpl, memory }).big();
  const names = (await modelsAt(url, { key, fetchImpl })).map((m) => m.name), hit = names.find((id) => id === wanted || id === `${wanted}:latest`);
  if (!hit) throw new Error(`no model called ${wanted} here. It has: ${names.join(', ') || 'none'}`);
  return hit;
}

/** One streamed answer. onText gets each piece as it arrives. → the whole answer */
export async function streamAnswer(url, { model, messages, key = null, signal, onText = () => {}, fetchImpl = fetch }) {
  const r = await fetchImpl(`${url}/chat/completions`, { method: 'POST', headers: headersFor(key), signal, body: JSON.stringify({ model, messages, stream: true }) });
  if (!r.ok) throw new Error(`the model server answered ${r.status}: ${plainText((await r.text()).slice(0, 300))}`);
  let answer = '', left = '', done = false, thought = false; const decoder = new TextDecoder();
  const line = (l) => {
    if (!l.startsWith('data:')) return; const data = l.slice(5).trim(); if (data === '[DONE]') { done = true; return; } if (!data) return;
    const msg = JSON.parse(data); if (msg.error) throw new Error(plainText(msg.error.message ?? msg.error));
    const choice = msg.choices?.[0]; if (choice?.finish_reason) done = true;
    if (choice?.delta?.reasoning || choice?.delta?.reasoning_content) thought = true;
    const piece = plainText(choice?.delta?.content ?? ''); if (piece) { answer += piece; onText(piece); }
  };
  for await (const chunk of r.body) { left += decoder.decode(chunk, { stream: true }); const lines = left.split('\n'); left = lines.pop(); for (const l of lines) line(l.trimEnd()); }
  if (left.trim()) line(left.trimEnd());
  if (!done) throw new Error('the answer was cut off before the model finished');
  if (!answer.trim()) throw new Error(thought ? 'the model only wrote its reasoning and gave no answer' : 'the model gave an empty answer');
  return answer;
}

async function piped(input) {
  if (input.isTTY) return ''; let text = '';
  for await (const chunk of input) { text += chunk; if (text.length > MAX_PIPED) throw new Error(`the text piped in is over ${MAX_PIPED} characters`); }
  return text.trim();
}

/** Run one verb. `server()` finds the model server and is called only when a model is needed. → exit code */
export async function runLibraryCli(verb, { text, opts }, { recall, server, key = null, input = process.stdin, output = process.stdout, errors = process.stderr, fetchImpl = fetch }) {
  const out = (s) => output.write(`${s}\n`), note = (s) => errors.write(`${s}\n`);
  if (verb === 'search') {
    if (!text) { note('usage: kingmaker library search "words" [--max 1-6] [--json]'); return 2; }
    const found = await recall.search(text, { maxParts: opts.max ?? 3, minRelevance: 3 });
    if (opts.json) out(JSON.stringify(found, null, 2)); else if (found.text) out(plainText(found.text)); else note('The library has nothing that matches this well.');
    return found.text ? 0 : 1;
  }
  if (verb === 'read') {
    if (!text) { note('usage: kingmaker library read <id>. The ids: kingmaker library list'); return 2; }
    const body = await recall.read(text); if (body === null) { note(`The library has no readable item called ${text}. The ids: kingmaker library list`); return 1; }
    out(opts.json ? JSON.stringify({ id: text, text: body }, null, 2) : plainText(body)); return 0;
  }
  let first = null;
  if (verb === 'ask') {
    const extra = await piped(input); first = [text, extra].filter(Boolean).join('\n\n');
    if (!first) { note('usage: kingmaker library ask "question" [--model NAME] [--upstream URL] [--plain] [--json]'); return 2; }
  }
  const url = await server(), model = await pickModel(url, { wanted: opts.model, key, fetchImpl }), seat = createSeat({ url, key, fetchImpl });
  const turn = async (history, question, show, signal) => {
    // Passages are looked up for the question itself, not for a long file piped in with it.
    let sent = [...history, { role: 'user', content: question }], parts = [];
    if (!opts.plain) { try { const g = await groundMessages(sent, { search: () => recall.search(verb === 'ask' && text ? text : question) }); sent = g.messages; parts = g.parts; } catch (error) { note(`The library could not be read, so this answer is without it: ${error.message}`); } }
    const answer = await streamAnswer(url, { model, messages: sent, key, signal, onText: show ? (s) => output.write(s) : undefined, fetchImpl });
    // Then Jev looks at it. What is on the screen stays there, so a doubt is said, not acted on.
    const finished = await seat.finished(question, answer, { signal });
    if (!finished) note('\nJev doubts that this answers the question. Ask again, or say it another way.');
    return { answer, parts, finished };
  };
  const sources = (parts) => note(`[${model} · ${parts.length ? `library: ${parts.map((p) => plainText(p.id)).join(', ')}` : 'nothing used from the library'}]`);
  if (verb === 'ask') {
    const { answer, parts, finished } = await turn([], first, !opts.json);
    if (opts.json) out(JSON.stringify({ model, answer, library: parts.map((p) => p.id), finished }, null, 2)); else { output.write('\n'); sources(parts); }
    return 0;
  }
  note(`Chatting with ${model}. /new starts over, /exit leaves, Ctrl-C stops an answer.`);
  const rl = createInterface({ input, output: errors, terminal: Boolean(input.isTTY), prompt: '> ' }); let history = [], stop = null, failed = false;
  // Piped input can end while its last lines still wait to be answered. Node 24 refuses a prompt after that.
  let open = true; rl.once('close', () => { open = false; });
  rl.on('SIGINT', () => { if (stop) stop.abort(); else rl.close(); }); rl.prompt();
  for await (const raw of rl) {
    const said = raw.trim();
    if (said === '/exit' || said === '/quit') break;
    if (said === '/new') { history = []; note('Started over.'); } else if (said) {
      stop = new AbortController();
      // The conversation keeps the question and the answer, not the passages: each question looks up its own.
      try { const { answer, parts } = await turn(history, said, true, stop.signal); output.write('\n'); sources(parts); history.push({ role: 'user', content: said }, { role: 'assistant', content: answer }); }
      catch (error) { failed = !stop.signal.aborted; note(stop.signal.aborted ? '\nStopped.' : `\n✗ ${error.message}`); }
      stop = null;
    }
    if (open) rl.prompt();
  }
  rl.close(); return failed && !input.isTTY ? 1 : 0;
}
