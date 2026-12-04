// Voice turn deadline: a slow governed turn is SPOKEN about, never silently aborted.
//
// Live 2026-09-27: 21/23 governed_http:0 failures were the desktop's own fetch timeout (20 s, then
// 45 s) firing while the server kept working (one turn answered 183.7 s later). The orb re-armed in
// silence. The server now answers a claim-free DEFERRED line inside the client's budget, and the
// runner speaks an honest line if its own fetch still times out.
import assert from 'node:assert/strict';
import express from '../../server/node_modules/express/index.js';
import type { AddressInfo } from 'node:net';
import { voiceTurnResponseDeadline, resolveVoiceTurnResponseDeadlineMs, VOICE_TURN_DEFERRED_LINE } from '../../server/src/routes/voice-turn-deadline.js';

let pass = 0;
const ok = (name: string, cond: unknown) => { assert.ok(cond, name); pass += 1; console.log(`  PASS ${name}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // ── resolve: opt-in, env cap, kill switch, clamp ──
  ok('VTD-1 no hint → disabled (renderer/typed callers unaffected)', resolveVoiceTurnResponseDeadlineMs(undefined, undefined) === 0);
  ok('VTD-2 hint honoured', resolveVoiceTurnResponseDeadlineMs(40_000, undefined) === 40_000);
  ok('VTD-3 env caps the hint', resolveVoiceTurnResponseDeadlineMs(40_000, '30000') === 30_000);
  ok('VTD-4 env 0 is the kill switch', resolveVoiceTurnResponseDeadlineMs(40_000, '0') === 0);
  ok('VTD-5 absurdly small hint is floored', resolveVoiceTurnResponseDeadlineMs(10, undefined) === 5_000);

  // ── middleware against a real express server ──
  let lateFinished = false;
  const app = express();
  app.use(express.json());
  app.post('/turn', voiceTurnResponseDeadline({ floorMs: 10 }), async (req, res) => {
    const delay = Number(req.body?.delay ?? 0);
    await sleep(delay);
    res.json({ ok: true, data: { groundedResponsePacket: { packetId: 'real' } } });
    if (delay > 0) lateFinished = true;
  });
  const server = app.listen(0);
  const port = (server.address() as AddressInfo).port;
  const post = async (body: object) => {
    const r = await fetch(`http://127.0.0.1:${port}/turn`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return r.json() as Promise<any>;
  };
  try {
    const fast = await post({ mode: 'voice', responseDeadlineMs: 200, delay: 0 });
    ok('VTD-6 a turn inside the deadline returns its real result', fast.data.groundedResponsePacket?.packetId === 'real');
    const slow = await post({ mode: 'voice', responseDeadlineMs: 50, delay: 250, conversationId: 'c1' });
    ok('VTD-7 a slow voice turn gets a DEFERRED result before the client gives up', slow.ok === true && slow.data.conversationResult.disposition === 'DEFERRED' && slow.data.groundedResponsePacket === null);
    ok('VTD-8 the deferral line is the claim-free status line', slow.data.solomonResponse === VOICE_TURN_DEFERRED_LINE && slow.data.conversationId === 'c1');
    await sleep(350);
    ok('VTD-9 the governed turn still runs to completion in the background (late response dropped, no crash)', lateFinished);
    const typed = await post({ mode: 'text', responseDeadlineMs: 50, delay: 150 });
    ok('VTD-10 typed turns are never deferred', typed.data.groundedResponsePacket?.packetId === 'real');
    const noHint = await post({ mode: 'voice', delay: 150 });
    ok('VTD-11 a voice caller that sends no deadline is never deferred', noHint.data.groundedResponsePacket?.packetId === 'real');
  } finally {
    server.close();
  }

  // ── desktop runner: DEFERRED spoken; client timeout spoken; interrupt not spoken over ──
  const { buildLiveSpeechRunners, GOVERNED_TIMEOUT_LINE, GOVERNED_UNREACHABLE_LINE } = await import('../../desktop/packaged-speech-live-runners.mjs');
  // Every spoken path (the DEFERRED explanation included) first clears the no-invented-specifics rail
  // (/api/guardrails/verify-spoken). Stub it: up → a claim-free line is safe to speak; down → withheld.
  const makeRunner = (turnReply: (body: any) => any, { railUp = true }: { railUp?: boolean } = {}) => {
    const sent: any[] = [];
    const railCalls: string[] = [];
    const runners: any = buildLiveSpeechRunners({
      paths: { sttExecutable: '', sttModel: '', vadModel: '', ttsExecutable: '', ttsModel: '', ttsVoices: '' },
      startWakeSidecar: () => ({ ok: true }), stopWakeSidecar: () => {}, getWakeState: () => 'ARMED',
      sendToRenderer: () => {}, log: () => {}, governedTurnBudgetMs: 45_000,
      httpPost: async (path: string, body: any) => {
        if (path === '/api/conversation/turn') { sent.push(body); return turnReply(body); }
        if (path === '/api/guardrails/verify-spoken') {
          railCalls.push(String(body?.text ?? ''));
          return railUp ? { ok: true, status: 200, json: { ok: true, data: { verdict: 'NOT_APPLICABLE', safeToAssert: true, unsupportedClaims: [] } } } : { ok: false, status: 503, json: null };
        }
        return { ok: false, status: 404, json: null };
      },
      voiceSessionId: 'vtd-voice', audioSessionId: 'vtd-audio', tenantId: 'primary', userId: 'test',
    });
    return { runners, sent, railCalls };
  };
  const transcript = { text: 'what are the latest developments with the city council budget', utteranceId: 'u-1' };

  const deferredReply = () => ({ ok: true, status: 200, json: { ok: true, data: { groundedResponsePacket: null, solomonResponse: VOICE_TURN_DEFERRED_LINE, conversationResult: { disposition: 'DEFERRED', reasonCodes: ['VOICE_TURN_RESPONSE_DEADLINE'] } } } });
  {
    const { runners, sent, railCalls } = makeRunner(deferredReply);
    const r = await runners.governedTurn.submit({ transcript, context: {} });
    ok('VTD-12 runner asks the server to answer 5 s inside its own 45 s budget', sent[0]?.responseDeadlineMs === 40_000);
    ok('VTD-13 a DEFERRED result is SPOKEN, not a silent re-arm', r.ok === true && r.disposition === 'deferred' && r.packet.narrationPlan[0].text === VOICE_TURN_DEFERRED_LINE);
    ok('VTD-13b the DEFERRED line cleared the spoken rail before it was spoken', railCalls.includes(VOICE_TURN_DEFERRED_LINE));
  }
  {
    const { runners } = makeRunner(deferredReply, { railUp: false });
    const r = await runners.governedTurn.submit({ transcript, context: {} });
    ok('VTD-13c rail unreachable → the DEFERRED line is withheld, not spoken unchecked', r.ok === false && !r.packet);
  }
  {
    const { runners } = makeRunner(() => ({ ok: false, status: 0, json: null, timedOut: true, error: 'timed out after 45000ms' }));
    const r = await runners.governedTurn.submit({ transcript, context: {} });
    ok('VTD-14 a client-side timeout speaks an honest "took too long" line', r.ok === true && r.disposition === 'timed-out' && r.packet.narrationPlan[0].text === GOVERNED_TIMEOUT_LINE && r.packet.narrationPlan[0].requiresCommitIds.length === 0);
  }
  {
    const { runners } = makeRunner(() => ({ ok: false, status: 0, json: null, timedOut: false, error: 'fetch failed' }));
    const r = await runners.governedTurn.submit({ transcript, context: {} });
    ok('VTD-15 an unreachable backend says so instead of going silent', r.ok === true && r.disposition === 'backend-unreachable' && r.packet.narrationPlan[0].text === GOVERNED_UNREACHABLE_LINE);
  }
  {
    const { runners } = makeRunner(() => ({ ok: false, status: 0, json: null, timedOut: false, error: 'voice_interrupt' }));
    const r = await runners.governedTurn.submit({ transcript, context: {} });
    ok('VTD-16 an operator interrupt is not spoken over', r.ok === false && r.reason === 'governed_http:0');
  }
  {
    const { runners } = makeRunner(() => ({ ok: false, status: 500, json: null }));
    const r = await runners.governedTurn.submit({ transcript, context: {} });
    ok('VTD-17 a real server error still fails as before', r.ok === false && r.reason === 'governed_http:500');
  }

  console.log(`\n=== VOICE TURN DEADLINE: ${pass}/${pass} passed ===\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });
