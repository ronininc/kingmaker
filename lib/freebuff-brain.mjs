// lib/freebuff-brain.mjs — Freebuff as Kingmaker's brain lane (opt-in: `kingmaker brain freebuff`).
//
// Text answers through the official Freebuff Developer API (lib/freebuff-helper.mjs) with FREEBUFF_API_KEY.
// This lane has no tools on the Freebuff side: it cannot open apps, read the CRM, approve or change anything.
// The free Freebuff app pool is not used; its terms forbid other programs from calling it.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { NEW_CONVERSATION } from './claude-brain.mjs';
import { freebuffChat, freebuffKey, freebuffLane } from './freebuff-helper.mjs';

export const freebuffDir = (paths) => join(paths.state, 'freebuff-brain');

export const FREEBUFF_BRAIN_SYSTEM = 'You are Kingmaker, the owner\'s voice agent on their Mac, answering through the Freebuff Developer API. Your replies are spoken aloud: answer in one to three short plain sentences, no markdown, no lists, no code unless asked. You have no tools on this turn: you cannot open apps, read the CRM, change files or approve anything. If the owner asks for an action, say briefly that Kingmaker does that through its own console, and name what to ask there. Never claim an action happened.';

export const FREEBUFF_BRAIN_HISTORY_BYTES = 28000;
export const FREEBUFF_BRAIN_MAX_LINE = 12000;

/** Truncate very long owner text, keeping the head and tail, so one turn cannot break every later turn. */
export function trimBrainLine(text, max = FREEBUFF_BRAIN_MAX_LINE) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  const half = Math.floor((max - 8) / 2);
  return `${value.slice(0, half)}\n[...]\n${value.slice(-half)}`;
}

/** Pure: the messages one turn sends: the system line, the last 12 turns, then the owner's line. Older turns are dropped to fit the transport byte budget. */
export function freebuffBrainMessages(history, text, maxBytes = FREEBUFF_BRAIN_HISTORY_BYTES) {
  const base = [{ role: 'system', content: FREEBUFF_BRAIN_SYSTEM }];
  const tail = (Array.isArray(history) ? history : []).slice(-12).filter((m) => m && typeof m.content === 'string');
  const bytes = (rows) => Buffer.byteLength(JSON.stringify(rows), 'utf8');
  let kept = tail;
  while (kept.length && bytes([...base, ...kept, { role: 'user', content: text }]) > maxBytes) {
    kept = kept.slice(kept.length >= 2 ? 2 : 1);
  }
  return [...base, ...kept, { role: 'user', content: text }];
}

export function createFreebuffBrain({ paths, port, say, env = process.env, fetchImpl = fetch, log = () => {}, timeoutMs = 90_000 } = {}) {
  mkdirSync(freebuffDir(paths), { recursive: true });
  let history = [];
  async function runTurn(text, { image = null } = {}) {
    const said = String(text ?? '').trim();
    if (NEW_CONVERSATION.test(said)) {
      history = [];
      await say('Fresh conversation.');
      return { followUp: false, ok: true, route: 'freebuff' };
    }
    let line = said || 'The owner sent a photo.';
    if (image?.path) line += '\n\n(The owner sent a photo from their phone, but this lane cannot see images. Say so briefly if the answer needs the photo.)';
    line = trimBrainLine(line);
    let key;
    try { key = freebuffKey(env); } catch (error) {
      log('freebuff_brain_error', { code: error.code ?? 'no_key' });
      await say(error.code === 'session_token'
        ? 'That is a Freebuff session token, not an API key. Create a Developer API key at freebuff.com/account/api, or use a free API key starting fb-free-, and set FREEBUFF_API_KEY, then try again.'
        : 'Freebuff is not connected. Create a Developer API key at freebuff.com/account/api (paid), or use a free API key starting fb-free-, and set FREEBUFF_API_KEY in the environment, then try again.');
      return { followUp: false, ok: false, reason: `freebuff_${error.code ?? 'no_key'}`, route: 'freebuff' };
    }
    const lane = freebuffLane(key);
    let reply;
    try {
      reply = await freebuffChat({ messages: freebuffBrainMessages(history, line), key, model: env.FREEBUFF_MODEL || null, maxTokens: 600, env, fetchImpl, timeoutMs, kind: 'turn' });
    } catch (error) {
      log('freebuff_brain_error', { code: error.code ?? 'failed', lane: lane.id });
      await say(lane.id === 'free'
        ? error?.status === 429
          ? 'Freebuff free API did not answer: it is at its limit right now (HTTP 429). Wait for the daily allowance or use the local model, then try again.'
          : error?.status >= 500
            ? 'Freebuff free API is unavailable right now. Use the local model or try again later.'
            : 'Freebuff free API did not answer. Check the free key, daily hours and network, then try again.'
        : 'Freebuff did not answer. Check the key, credits and network, then try again.');
      return { followUp: false, ok: false, reason: `freebuff_${error.code ?? 'failed'}`, route: 'freebuff' };
    }
    history = [...history, { role: 'user', content: line }, { role: 'assistant', content: reply.text }].slice(-12);
    await say(reply.text);
    return { followUp: /\?\s*$/.test(reply.text), ok: true, route: 'freebuff', answerChars: reply.text.length };
  }
  return { runTurn, memoryPath: null, bin: 'freebuff.com/api/v1/paid or api.freebuff.page/v1', sees: false };
}
