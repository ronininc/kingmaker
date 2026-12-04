#!/usr/bin/env tsx
// SYSTEM-AUTHORED LINES ARE NOT RAILED AS CLAIMS, AND A WITHHELD ANSWER IS NEVER SILENCE.
//
// Live 2026-10-06 23:34-23:36Z (voice-debug.log): the owner-required refusal
//   "I can only do that for my owner's verified voice. Type it, or enroll your voice in Settings."
// was withheld by the spoken grounding rail three times —
//   {"event":"evaluated_answer_withheld","reason":"ungrounded_specifics","sourceCount":1,"unsupported":["Settings"]}
// → turn_result governed_failed → the operator heard nothing.
//
// Two roots, fixed separately and proven separately here:
//   1. The server marks the line it authored from a template (data.spokenLineAuthor === 'system',
//      answer-contract.ts resolveSpokenLineAuthor) and the desktop does not rail that line — the marker,
//      not string matching. It is honoured ONLY for the contract line actually spoken, never for an
//      /api/evaluate answer.
//   2. The rail's notion of a "specific": a pointer to Solomon's own controls ("Settings", "Confirm",
//      "console", "CRM") or the assistant's current name is self-reference, not a claim.
// And: when a model-written answer IS withheld, the turn speaks one fixed claim-free line and SHOWS the
// answer with its unsupported specifics named — it no longer returns ok:false into silence.
//
// FAILING-FIRST on f085ec206: VSL-01 (ok:false evaluated_answer_ungrounded), VSL-01b (rail UNGROUNDED on
// "Settings"), VSL-03/04 (ok:false — silent), VSL-06 (no resolver), VSL-08 (no selfNames).

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import express from '../../server/node_modules/express/index.js';

const dataDir = mkdtempSync(join(tmpdir(), 'vsl-data-'));
process.env.SOLOMON_DATA_DIR = dataDir;
delete process.env.SOLOMON_WAKE_WORD_PATH;
process.env.SOLOMON_WAKE_PHRASE = 'Hey Solomon';
process.env.NODE_ENV = 'test';

const ROOT = new URL('../../', import.meta.url);

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) {
    console.error(`FAIL ${label}${detail ? ` — ${detail}` : ''}`);
    throw new Error(label);
  }
  passed += 1;
  console.log(`PASS ${label}`);
}

async function main(): Promise<void> {
  const { verifyAnswerGrounding } = await import('../../server/src/guardrails/answer-grounding.js');
  const { guardrailsRouter } = await import('../../server/src/routes/guardrails.js');
  const { resolveSpokenLineAuthor, resolveAnswerContractMode } = await import('../../server/src/intelligence/answer-contract.js');
  const { OWNER_REQUIRED_ROUTE_LINE, HEARD_YES_UNVERIFIED_LINE, OWNER_ONLY_TYPED_LINE } = await import('../../server/src/runtime/control-surface/integration/unverified-policy.js');
  const runnersMod: any = await import('../../desktop/packaged-speech-live-runners.mjs');
  const { buildLiveSpeechRunners, ANSWER_WITHHELD_LINE } = runnersMod;

  // The REAL verify-spoken route, in-process — the desktop's rail calls go to it over HTTP.
  const app = express();
  app.use('/api/guardrails', express.json({ limit: '1mb' }), guardrailsRouter);
  const server = await new Promise<import('node:http').Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const realRail = async (body: unknown) => {
    const res = await fetch(`${base}/api/guardrails/verify-spoken`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { ok: res.ok, status: res.status, json: await res.json() };
  };

  const PACKET = {
    packetId: 'grp:vsl', renderPlan: [],
    narrationPlan: [{ cueId: 'cue:1', sequenceIndex: 0, text: 'x', requiresCommitIds: [], highlight: { nodeIds: [], edgeIds: [], sourceIds: [], unknownIds: [], contradictionIds: [], proofGateIds: [] } }],
  };
  function harness(turnData: any, opts: { evaluateAnswer?: string; railDown?: boolean } = {}) {
    const posts: Array<{ path: string; body: any }> = [];
    const ipc: Array<{ channel: string; payload: any }> = [];
    const httpPost = async (path: string, body: any) => {
      posts.push({ path, body });
      if (path === '/api/conversation/turn') return { ok: true, status: 200, json: { data: turnData } };
      if (path === '/api/guardrails/verify-spoken') return opts.railDown ? { ok: false, status: 0, json: null } : realRail(body);
      if (path === '/api/evaluate') return { ok: true, status: 200, json: { data: { answer: opts.evaluateAnswer ?? 'evaluated', answerEvidence: { sources: [] } } } };
      if (path === '/api/grounded-godot/render') return { ok: true, status: 200, json: { data: { renderer: 'app-canvas', acks: [{ commitId: 'c' }] } } };
      return { ok: false, status: 404, json: null };
    };
    const deps = {
      paths: { sttExecutable: '', sttModel: '', vadModel: '', ttsExecutable: '', ttsModel: '', ttsVoices: '' },
      startWakeSidecar: () => ({ ok: true }), stopWakeSidecar: () => {}, getWakeState: () => 'ARMED',
      sendToRenderer: (channel: string, payload: any) => { ipc.push({ channel, payload: JSON.parse(JSON.stringify(payload ?? null)) }); },
      awaitDisplayCommit: async () => ({ ok: true, renderer: 'test' }),
      conversationId: 'conv-vsl', voiceSessionId: 'vs-vsl', audioSessionId: 'as-vsl', tenantId: 'primary', userId: 'owner',
      httpPost,
    };
    return { posts, ipc, runners: buildLiveSpeechRunners(deps as any) };
  }
  const submit = (h: any, text: string) => h.runners.governedTurn.submit({ transcript: { text, utteranceId: `utt-${Math.random().toString(16).slice(2, 8)}` }, context: {}, missionId: null });
  const spokenText = (r: any) => (r?.packet?.narrationPlan || []).map((cue: any) => cue.text).join(' ');
  const railCalls = (h: any) => h.posts.filter((p: any) => p.path === '/api/guardrails/verify-spoken').length;
  const unrelatedProven = [{ label: 'CRM record', value: 'Ronin CRM workflow belt status table', detail: '', state: 'LOCAL_PROVEN' }];

  // The exact live turn: an unverified voice asked for a CRM read; the server refused with its template.
  const ownerRequiredTurn = (marker: boolean) => ({
    groundedResponsePacket: null, answerSource: 'routing-notice',
    solomonResponse: OWNER_REQUIRED_ROUTE_LINE, spokenResponse: OWNER_REQUIRED_ROUTE_LINE,
    answerContract: { mode: 'verbatim', spokenLine: OWNER_REQUIRED_ROUTE_LINE, simpleLine: OWNER_REQUIRED_ROUTE_LINE },
    ...(marker ? { spokenLineAuthor: 'system' } : {}),
    authority: 'BLOCKED', workflowRoute: 'crm',
    governanceFlags: ['NO_FAKE_INTERNET', 'UNVERIFIED_VOICE_OWNER_REQUIRED', 'NO_PRIVATE_RECALL'],
    answerEvidence: { sources: unrelatedProven },
    conversationResult: { disposition: 'BLOCKED' },
  });

  try {
    // ── VSL-01: the owner-required refusal is SPOKEN (failing-first: ok:false evaluated_answer_ungrounded).
    {
      const h = harness(ownerRequiredTurn(true));
      const r: any = await submit(h, 'tell me what the status of my bots in my CRM');
      check('VSL-01 the live owner-required refusal (system marker, verbatim contract, 1 source) is SPOKEN, not withheld',
        r.ok === true && /enroll your voice in Settings/.test(spokenText(r)), JSON.stringify({ ok: r.ok, reason: r.reason }));
      check('VSL-01a a server-marked system line is not sent to the hallucination rail at all', railCalls(h) === 0, `rail calls: ${railCalls(h)}`);
      const ready = h.ipc.find((x) => x.channel === 'solomon:voice:answer-ready');
      check('VSL-01c the board is told the refusal like any spoken reply', ready?.payload?.answerText === OWNER_REQUIRED_ROUTE_LINE, JSON.stringify(ready?.payload?.answerText));
    }
    // ── VSL-01b: even WITHOUT the marker (an older server), the rail no longer reads "Settings" as a claim.
    {
      const h = harness(ownerRequiredTurn(false));
      const r: any = await submit(h, 'tell me what the status of my bots in my CRM');
      check('VSL-01b without the marker the refusal is railed and PASSES — "Settings" is a self-surface, not a claim',
        r.ok === true && railCalls(h) === 1 && /enroll your voice in Settings/.test(spokenText(r)), JSON.stringify({ ok: r.ok, reason: r.reason, rail: railCalls(h) }));
    }
    // ── VSL-02: the marker, not string matching. A system line naming a real person is spoken with the marker;
    //    the same words without it are railed, withheld, and the fixed line is spoken instead.
    {
      const line = 'That is held until Yordan approves it on the console.';
      const turn = (marker: boolean) => ({ ...ownerRequiredTurn(marker), solomonResponse: line, spokenResponse: line, answerContract: { mode: 'verbatim', spokenLine: line, simpleLine: line } });
      const withMarker: any = await submit(harness(turn(true)), 'run the outreach batch');
      check('VSL-02 a server-marked system line is spoken verbatim (no rail)', withMarker.ok === true && spokenText(withMarker) === line, spokenText(withMarker));
      const h = harness(turn(false));
      const without: any = await submit(h, 'run the outreach batch');
      check('VSL-02b the same words with NO marker are railed and withheld ("Yordan" is unsupported)',
        without.ok === true && without.disposition === 'withheld' && spokenText(without) === ANSWER_WITHHELD_LINE, JSON.stringify({ ok: without.ok, disposition: without.disposition, spoken: spokenText(without) }));
    }
    // ── VSL-03: a MODEL-written answer with invented figures is withheld — and the turn is not silent.
    //    The marker on the response does not reach /api/evaluate text: here the contract is not owned (a
    //    packet exists), so evaluate answers and is railed even though the response says 'system'.
    {
      const invented = 'Raise your lunch prices: your food cost is running at 34% and the industry average is 28%.';
      const h = harness({
        groundedResponsePacket: PACKET, answerSource: 'routing-notice', solomonResponse: 'Decision route selected.',
        answerContract: { mode: 'verbatim', spokenLine: 'Decision route selected.' }, spokenLineAuthor: 'system',
        answerEvidence: { sources: [] }, conversationResult: { disposition: 'ACCEPTED' },
      }, { evaluateAnswer: invented });
      const r: any = await submit(h, 'should I raise my lunch prices');
      check('VSL-03 FAILING-FIRST: a withheld model answer still ends the turn with a spoken line (base: ok:false, silence)',
        r.ok === true && r.disposition === 'withheld' && spokenText(r) === ANSWER_WITHHELD_LINE, JSON.stringify({ ok: r.ok, reason: r.reason, disposition: r.disposition }));
      check('VSL-03a the evaluate answer was railed despite the system marker on the response (marker scoped to the contract line)', railCalls(h) === 1);
      check('VSL-03b nothing unbacked is voiced: the invented figures never reach the narration', !/34%|28%/.test(spokenText(r)));
      const ready = h.ipc.find((x) => x.channel === 'solomon:voice:answer-ready');
      check('VSL-03c the answer is SHOWN, marked withheld, with exactly which specifics are unsupported',
        ready?.payload?.withheld === true && String(ready?.payload?.answerText || '').startsWith(invented)
          && /UNVERIFIED DETAIL/.test(String(ready?.payload?.answerText)) && ready?.payload?.unsupportedClaims.includes('34%') && ready?.payload?.unsupportedClaims.includes('28%'),
        JSON.stringify(ready?.payload));
      check('VSL-03d the withheld answer settles its own workflow lane (turnId on answer-ready)', typeof ready?.payload?.turnId === 'string' && ready.payload.turnId.length > 0);
      // "Let me hear the details" next details THIS answer (now on screen) — railed again, so still not voiced.
      const details: any = await submit(h, 'let me hear the details');
      check('VSL-03e the details command after a withheld answer refers to THAT answer and still does not voice it',
        details.disposition === 'answer-details' && spokenText(details) === runnersMod.DETAILS_WITHHELD_LINE && !/34%|28%/.test(spokenText(details)), spokenText(details));
    }
    // ── VSL-04: a HELD turn with no packet whose explanation asserts an invented specific → fixed line, not silence.
    {
      const h = harness({ groundedResponsePacket: null, answerSource: 'answer-lane', solomonResponse: 'Held for review: Tesla margins fell 34% last quarter.', conversationResult: { disposition: 'HELD_FOR_REVIEW', reasonCodes: [] } });
      const r: any = await submit(h, 'how are tesla margins');
      check('VSL-04 FAILING-FIRST: a withheld no-packet explanation speaks the fixed line (base: ok:false no_packet)',
        r.ok === true && r.disposition === 'withheld' && spokenText(r) === ANSWER_WITHHELD_LINE, JSON.stringify({ ok: r.ok, reason: r.reason }));
    }
    // ── VSL-05: an UNREACHABLE rail still fails closed — it checked nothing, so nothing is said as if it had.
    {
      const h = harness({ groundedResponsePacket: PACKET, answerSource: 'routing-notice', answerContract: { mode: 'verbatim', spokenLine: 'x' }, answerEvidence: { sources: [] }, conversationResult: { disposition: 'ACCEPTED' } },
        { evaluateAnswer: 'Your food cost is 34%.', railDown: true });
      const r: any = await submit(h, 'what is my food cost');
      check('VSL-05 an unreachable rail is not a pass and not a "withheld" line: ok:false guardrail_unreachable (main explains it)',
        r.ok === false && /guardrail_unreachable/.test(String(r.reason)), JSON.stringify(r));
    }
    // ── VSL-06: the server-side marker, pure.
    {
      const ownerShape = { answerSource: 'routing-notice', authority: 'BLOCKED', governanceFlags: ['UNVERIFIED_VOICE_OWNER_REQUIRED', 'NO_PRIVATE_RECALL'], disposition: 'BLOCKED' };
      const mode = resolveAnswerContractMode({ answerSource: 'routing-notice', workflowRoute: 'crm', deterministicExact: false, confirmationRequired: false });
      check('VSL-06 the exact ownerRequiredTurnResult shape resolves to a verbatim contract authored by the SYSTEM',
        mode === 'verbatim' && resolveSpokenLineAuthor({ mode, ...ownerShape }) === 'system', `${mode}`);
      const cases: Array<[string, Parameters<typeof resolveSpokenLineAuthor>[0], string]> = [
        ['held routing notice', { mode: 'verbatim', answerSource: 'routing-notice', authority: 'CUSTOMER_SAFE', disposition: 'HELD_FOR_REVIEW' }, 'system'],
        ['deferred routing notice', { mode: 'verbatim', answerSource: 'routing-notice', disposition: 'DEFERRED' }, 'system'],
        ['confirm gate routing notice', { mode: 'verbatim', answerSource: 'routing-notice', disposition: 'AWAITING_CONFIRMATION' }, 'system'],
        ['count template', { mode: 'standard', answerSource: 'answer-lane' }, 'system'],
        ['which-engine refusal', { mode: 'refusal', answerSource: 'routing-notice' }, 'system'],
        ['clock reading', { mode: 'deterministic', answerSource: 'routing-notice' }, 'engine'],
        ['engine report', { mode: 'verbatim', answerSource: 'route-engine', disposition: 'ACCEPTED' }, 'engine'],
        // NEGATIVES — anything a model may have written stays 'model' (railed).
        ['answer-lane prose, even when BLOCKED', { mode: 'verbatim', answerSource: 'answer-lane', authority: 'BLOCKED', disposition: 'BLOCKED' }, 'model'],
        ['reasoned prose', { mode: 'verbatim', answerSource: 'route-reasoned', authority: 'BLOCKED' }, 'model'],
        ['accepted routing notice with no governance outcome', { mode: 'verbatim', answerSource: 'routing-notice', authority: 'CUSTOMER_SAFE', disposition: 'ACCEPTED' }, 'model'],
        ['refusal text a lane wrote', { mode: 'refusal', answerSource: 'answer-lane' }, 'model'],
        ['unknown source', { mode: 'verbatim', answerSource: 'something-new' }, 'model'],
      ];
      for (const [label, input, expected] of cases) {
        check(`VSL-06 ${label} → ${expected}`, resolveSpokenLineAuthor(input) === expected, resolveSpokenLineAuthor(input));
      }
      const route = readFileSync(new URL('server/src/routes/conversation.ts', ROOT), 'utf8');
      check('VSL-06z the turn response carries spokenLineAuthor, resolved from the contract mode + the turn\'s own governance facts',
        /const spokenLineAuthor = answerContract\s*\?\s*resolveSpokenLineAuthor\(\{[\s\S]{0,260}mode: answerContract\.mode,[\s\S]{0,120}answerSource: result\.answerSource,[\s\S]{0,80}authority: governed\.authority,[\s\S]{0,120}disposition: result\.disposition/.test(route)
          && /answerContract,\n\s*spokenLineAuthor,/.test(route));
    }
    // ── VSL-07: the rail's notion of a specific — Solomon's own surfaces are not claims; real specifics still are.
    {
      for (const [name, line] of [['OWNER_REQUIRED_ROUTE_LINE', OWNER_REQUIRED_ROUTE_LINE], ['HEARD_YES_UNVERIFIED_LINE', HEARD_YES_UNVERIFIED_LINE], ['OWNER_ONLY_TYPED_LINE', OWNER_ONLY_TYPED_LINE]] as const) {
        const report = verifyAnswerGrounding(line, unrelatedProven);
        check(`VSL-07 ${name} asserts no checkable specific (NOT_APPLICABLE), even beside an unrelated proven source`, report.verdict === 'NOT_APPLICABLE', JSON.stringify(report.unsupportedClaims));
      }
      check('VSL-07a a real name beside the CRM is still checked ("Vito\'s")', JSON.stringify(verifyAnswerGrounding("Yes, Vito's is in the CRM.", []).unsupportedClaims) === JSON.stringify(["Vito's"]));
      check('VSL-07b a real place beside Settings is still checked ("Paris")', JSON.stringify(verifyAnswerGrounding('Open Settings and pick Paris.', []).unsupportedClaims) === JSON.stringify(['Paris']));
      check('VSL-07c an invented figure beside Settings is still caught', verifyAnswerGrounding('Your Settings show 34% growth.', []).unsupportedClaims.includes('34%'));
    }
    // ── VSL-08: the assistant's CURRENT name (the custom wake word, or a CRM's lease) is self-reference — read on the server.
    {
      const line = 'Okay, Mia is on it.';
      check('VSL-08 without a self-name, "Mia" mid-sentence is an unsupported claim', JSON.stringify(verifyAnswerGrounding(line, []).unsupportedClaims) === JSON.stringify(['Mia']));
      check('VSL-08a with selfNames ["Mia"] it is self-reference', verifyAnswerGrounding(line, [], { selfNames: ['Mia'] }).verdict === 'NOT_APPLICABLE');
      process.env.SOLOMON_WAKE_PHRASE = 'Hey Mia';
      const asMia = await realRail({ text: line, sources: [] });
      check('VSL-08b the verify-spoken route reads the configured wake word: named "Mia", the line is safe', asMia.json?.data?.safeToAssert === true, JSON.stringify(asMia.json?.data));
      process.env.SOLOMON_WAKE_PHRASE = 'Hey Solomon';
      const asSolomon = await realRail({ text: line, sources: [] });
      check('VSL-08c named anything else, "Mia" is a claim again (it follows the name, it is not a blanket exemption)', asSolomon.json?.data?.safeToAssert === false, JSON.stringify(asSolomon.json?.data));
    }
    // ── VSL-09: the withheld line itself asserts nothing.
    check('VSL-09 ANSWER_WITHHELD_LINE is claim-free (NOT_APPLICABLE)', verifyAnswerGrounding(ANSWER_WITHHELD_LINE, []).verdict === 'NOT_APPLICABLE');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dataDir, { recursive: true, force: true });
  }
  console.log(`voice system-line rail PASS (${passed}/${passed})`);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
