// "WHICH ENGINE?" → THE ANSWER RUNS THE ORIGINAL REQUEST.
//
// Live 2026-10-02: Solomon could not route a request and asked which engine it was for. The operator
// answered "this was a research request" — and that answer ran as a brand-new request (research on the
// words "this was a research request"), the original was lost, and the turn blew the 40 s voice
// deadline. Before that, auto-fit ran a web search on the unroutable word itself (21 s) before asking.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  __resetPendingIntents, __setPendingIntentClock, consumeSlotAnswer, hasPendingSlotRequest,
  rememberRouteClarification, resolveRouteClarification, routeFromClarifyReply, ROUTE_CLARIFY_SLOT,
} from '../../server/src/runtime/pending-intent.js';
import { fitEngineRoutes } from '../../server/src/runtime/operator-engine-selection.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
let pass = 0;
const ok = (name: string, cond: unknown, detail = '') => { assert.ok(cond, `${name} ${detail}`); pass += 1; console.log(`  PASS ${name}`); };

async function main(): Promise<void> {
  __resetPendingIntents();
  console.log('1. the reply names the engine');
  ok('RCH-01 the live reply → research', routeFromClarifyReply('Yeah, Solomon, this was a research request.') === 'research');
  ok('RCH-02 one-word answers map to their engines',
    routeFromClarifyReply('CRM') === 'crm' && routeFromClarifyReply('decision') === 'decision'
    && routeFromClarifyReply('codegen') === 'codegen' && routeFromClarifyReply('fabrication') === 'fabrication'
    && routeFromClarifyReply('project') === 'project');
  ok('RCH-03 a reply naming no engine is not an answer', routeFromClarifyReply('what time is it') === null);

  console.log('2. the original request is kept and run once');
  rememberRouteClarification('conv-a', 'how confident are the forecasters about the storm track');
  ok('RCH-04 the question is pending', hasPendingSlotRequest('conv-a'));
  ok('RCH-05 a slot-fact consumer never swallows it', consumeSlotAnswer('conv-a', 'research') === null && hasPendingSlotRequest('conv-a'));
  const resolved = resolveRouteClarification('conv-a', 'this was a research request');
  ok('RCH-06 the reply runs the ORIGINAL request on the named engine',
    resolved?.route === 'research' && resolved.transcript === 'how confident are the forecasters about the storm track', JSON.stringify(resolved));
  ok('RCH-07 answered once', resolveRouteClarification('conv-a', 'research') === null && !hasPendingSlotRequest('conv-a'));
  rememberRouteClarification('conv-b', 'confident.');
  ok('RCH-08 a reply naming no engine is a fresh request and clears the question',
    resolveRouteClarification('conv-b', 'what is the weather in tempe') === null && !hasPendingSlotRequest('conv-b'));
  ok('RCH-09 another conversation cannot answer it', (rememberRouteClarification('conv-c', 'x y z'), resolveRouteClarification('conv-d', 'research')) === null && hasPendingSlotRequest('conv-c'));
  let now = Date.now();
  __setPendingIntentClock(() => now);
  rememberRouteClarification('conv-e', 'compare the two quotes');
  now += 11 * 60 * 1000;
  ok('RCH-10 an expired question is not resurrected', resolveRouteClarification('conv-e', 'decision') === null);
  __setPendingIntentClock(() => Date.now());
  ok('RCH-11 the slot id is the one the service arms', ROUTE_CLARIFY_SLOT === 'route.clarify');

  console.log('3. an unroutable turn asks fast — nothing is fitted to it');
  const unknown = fitEngineRoutes({ primaryRoute: 'unknown', transcript: 'confident.', workspace: 'console' });
  ok('RCH-12 auto-fit runs no engine on an unroutable turn', unknown !== null && unknown.routes.length === 0);
  const chat = fitEngineRoutes({ primaryRoute: 'conversation', transcript: 'thanks', workspace: 'console' });
  ok('RCH-13 nor on small talk', chat !== null && chat.routes.length === 0);
  const q = fitEngineRoutes({ primaryRoute: 'question', transcript: 'what is the tallest tower', workspace: 'console' });
  // One ask goes to the engine the router chose (main's fit rule): a real question is answered by its own route,
  // which grounds itself — it is not doubled with a second research engine.
  ok('RCH-14 a real question is still answered, by the route the router chose', q !== null && q.routes[0] === 'question' && !q.routes.includes('conversation'));
  const build = fitEngineRoutes({ primaryRoute: 'unknown', transcript: 'build a landing page', workspace: 'console' });
  ok('RCH-15 explicit words still fit their engines on an unknown route', build?.routes.includes('codegen') === true);

  console.log('4. the governed turn is wired to it');
  const svc = read('server/src/runtime/governed-conversation-service.ts');
  const resolveAt = svc.indexOf('resolveRouteClarification(conversationId, input.transcript)');
  ok('RCH-16 the reply is resolved before the semantic planner and routing', resolveAt > 0 && resolveAt < svc.indexOf('await planVoiceSemantically('));
  ok('RCH-17 the named engine is pinned as the route', /semanticRoute: clarifiedRoute \?\?/.test(svc) && /semanticConfidence: clarifiedRoute \|\|/.test(svc));
  ok('RCH-18 an unroutable plan remembers the request it asked about', /plan\.kind === 'NONE' && planRouteId === 'unknown'[\s\S]{0,420}rememberRouteClarification\(conversationId, planTranscript\)/.test(svc));
  ok('RCH-19 the concert does not research twice', /filter\(\(route\) => !\(answerInternetUsed && route === 'research'\)\)/.test(svc));
  const gvw = read('server/src/runtime/governed-voice-workflow.ts');
  ok('RCH-20 the question is one line, answerable in a word, with no echo-bait disclaimer',
    gvw.includes("I can't tell which engine that's for. Say research, decision, CRM, CodeGen, fabrication, or project") && !gvw.includes("'No execution was performed.',"));
  console.log(`\nROUTE-CLARIFY-HANDOFF: ${pass} checks passed.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
