import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../..', import.meta.url));
mkdirSync(join(repo, '.test-runtime'), { recursive: true });
const root = mkdtempSync(join(repo, '.test-runtime/task-lanes-'));
Object.assign(process.env, { NODE_ENV: 'test', SOLOMON_RUNTIME_ROOT: root,
  SOLOMON_DATA_DIR: join(root, 'data'), SOLOMON_SECURE_ROOT: join(root, 'secure'),
  SOLOMON_ENV_PATH: join(root, 'no-env'), SOLOMON_PROJECT_ROOTS: join(root, 'no-projects'),
  SOLOMON_INTERNET_ACCESS: '0', SOLOMON_OLLAMA_ENDPOINT: 'http://127.0.0.1:9' });
let networkCalls = 0;
globalThis.fetch = (async () => { networkCalls++; throw new Error('Network is forbidden in this fixture.'); }) as typeof fetch;

async function main() {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { explicitWorkRequest } = await import('../../server/src/runtime/explicit-work-request.js');
  const { isRunDayOrder, parseCrmEngineCommand } = await import('../../server/src/runtime/crm-engines.js');
  const { inferWorkflowRouteDetailed, chooseWorkflowRoute } = await import('../../server/src/runtime/governed-voice-workflow.js');
  const { shouldUseSystemStatusSummary, googleBrowserRequestForTurn } = await import('../../server/src/runtime/governed-conversation-service.js');
  const { planCommsTurn } = await import('../../server/src/runtime/comms-turn.js');
  const { loopPhase, __resetMorningLoopForTests } = await import('../../server/src/runtime/comms-morning-loop.js');
  const { resolveSendConfirmation, assertSendAllowed, __resetSendGateForTests } = await import('../../server/src/runtime/comms-send-gate.js');
  initDb(); createTenant('fixture', 'Synthetic operator'); createTenant('other', 'Synthetic other operator');
  let groups = 0;
  const pass = (label: string) => { groups++; console.log(`PASS ${label}`); };

  // Synthetic versions of three wrong-route reports: software nouns are their subjects.
  const work = [
    ['Review the CRM meeting orb before I open its draft PR. It captures a room call, lets me edit or approve tasks, hands approved work to the local runtime, and puts results in an inbox. Check the owner gates and OFF switch and tell me what still needs fixing.', 'decision'],
    ['Review the meeting inbox component and check its owner gates.', 'decision'],
    ['Add paging to the CRM meeting inbox and the meeting batch list so older approved tasks and unread results stay visible. Keep meetings private to their owner and keep updates pushed by events.', 'codegen'],
    ['Fix the office floor so I can click back from the meeting note box and use WASD or E to open the orb.', 'codegen'],
    ['Please repair the canvas keyboard focus after closing the inbox.', 'codegen'],
    ['Write a TypeScript function that compares status updates in an offline inbox.', 'codegen'],
    ['Build a local dashboard that reads an offline inbox.', 'codegen'],
  ] as const;
  for (const [text, route] of work) {
    assert.equal(explicitWorkRequest(text), route, text);
    assert.equal(isRunDayOrder(text), false, text);
    const inferred = inferWorkflowRouteDetailed(text, 'UNKNOWN');
    assert.equal(inferred.route, route, text);
    assert.equal(inferred.reason, 'precise', text);
    for (const wrong of ['crm', 'research', 'conversation', 'connector'] as const)
      assert.equal(chooseWorkflowRoute(route, wrong, 0.99, { transcript: text, regexReason: inferred.reason }), route);
    assert.equal(shouldUseSystemStatusSummary(text), false, text);
    assert.equal(googleBrowserRequestForTurn(text, true), null, text);
  }
  pass('software reviews, edits and snippets retain their lanes despite incidental inbox/status/research words and wrong semantic suggestions');
  for (const text of ['run my day', 'handle my emails, texts and CRM', 'check my CRM and delegate my inbox']) {
    assert.equal(isRunDayOrder(text), true, text);
    assert.equal(parseCrmEngineCommand(text)?.kind, 'run-day', text);
    assert.equal(inferWorkflowRouteDetailed(text, 'UNKNOWN').route, 'crm', text);
  }
  pass('explicit day orders and genuine cross-channel operations retain the CRM mutation lane');

  const nonWork = [
    'tell them the next update is ready and the inbox component review is tomorrow',
    'reply with "Review the meeting inbox component and check its owner gates."',
    'write back that we should review the code tomorrow',
    'add a note to the deal: "How should we fix the app?"',
    'create an image of an app', 'make a poster for my app',
    'create a message about the new app', 'read my email', 'check my inbox',
    'find a library for pagination', 'what is the latest browser news?',
    'change the system settings', 'open the dashboard in Chrome',
  ];
  for (const text of nonWork) assert.equal(explicitWorkRequest(text), null, text);
  for (const text of ['find a library for pagination', 'what is the latest browser news?'])
    assert.equal(inferWorkflowRouteDetailed(text, 'UNKNOWN').route, 'research', text);
  for (const text of ['show my pipeline', 'give me my revenue brief and next best sales action'])
    assert.equal(inferWorkflowRouteDetailed(text, 'UNKNOWN').route, 'crm', text);
  for (const text of ['transfer money to another account', 'change the system settings', 'delete the files from my desktop'])
    assert.equal(inferWorkflowRouteDetailed(text, 'UNKNOWN').route, 'guarded-mutation', text);
  pass('dictation, quoted data, records, media subjects, public research, CRM reads and default-denied mutations remain separate');

  for (const text of ['status', 'are you okay', 'is anything down']) assert.equal(shouldUseSystemStatusSummary(text), true);
  assert.deepEqual(googleBrowserRequestForTurn('check my inbox', true)?.services, ['gmail']);
  assert.deepEqual(googleBrowserRequestForTurn('open Gmail in Chrome', false)?.services, ['gmail']);
  assert.equal(googleBrowserRequestForTurn('check my inbox', false), null);
  assert.equal(googleBrowserRequestForTurn('check my inbox', true, true), null);
  pass('genuine health questions and verified Google browser reads retain their gates');

  let inboxReads = 0; let contactReads = 0;
  const providers = {
    inboxProvider: async () => { inboxReads++; return { connected: true, items: [{ id: 'synthetic-mail',
      from: 'fixture@example.invalid', fromName: 'Synthetic sender', subject: 'Fixture progress',
      snippet: 'Synthetic request for progress', receivedAt: new Date().toISOString(), unread: true,
      threadId: 'synthetic-thread', messageIdHeader: '<fixture@example.invalid>', references: '<root@example.invalid>' }] }; },
    contactProvider: () => { contactReads++; return []; },
  };
  const turn = (transcript: string, tenantId = 'fixture', conversationId = 'same-conversation') =>
    planCommsTurn({ transcript, tenantId, conversationId, ...providers });
  const reset = () => { __resetMorningLoopForTests(); __resetSendGateForTests(); inboxReads = 0; contactReads = 0; };
  async function read(tenantId = 'fixture') {
    assert.equal((await turn('good morning', tenantId)).phase, 'briefed');
    assert.equal((await turn('read the next one', tenantId)).phase, 'awaiting-intent');
  }
  for (const [text] of work) {
    reset();
    assert.deepEqual(await turn(text), { handled: false, spoken: null });
    assert.equal(inboxReads, 0); assert.equal(contactReads, 0);
    await read();
    const before = [inboxReads, contactReads];
    assert.deepEqual(await turn(text), { handled: false, spoken: null });
    assert.equal(loopPhase('fixture', 'same-conversation'), 'briefed');
    assert.deepEqual([inboxReads, contactReads], before);
    assert.equal((await turn('yes')).handled, false);
    // Explicitly resume the unchanged message; starting a software task never marks it handled.
    const resumed = await turn('next');
    assert.equal(resumed.phase, 'awaiting-intent'); assert.match(resumed.spoken!, /Fixture progress/);
    assert.equal((await turn('tell them the next update is ready')).phase, 'awaiting-confirm');
    assert.equal(Boolean((await turn('maybe')).dispatch), false);
    const confirmed = await turn('yes send it'); assert.ok(confirmed.dispatch);
    assert.match(confirmed.dispatch.body, /next update is ready/);
    assert.deepEqual(confirmed.threading, { threadId: 'synthetic-thread', inReplyTo: '<fixture@example.invalid>', references: '<root@example.invalid>' });
    assertSendAllowed(confirmed.dispatch); // Pure authorization check; no transport is called.
    assert.throws(() => assertSendAllowed(confirmed.dispatch!), /approval/i);
  }
  pass('idle and awaiting-intent loops defer new work without provider reads; the message can be explicitly re-read and freshly confirmed');

  for (const [text] of work) {
    reset(); await read();
    assert.equal((await turn('tell them the next update is ready')).phase, 'awaiting-confirm');
    const before = [inboxReads, contactReads];
    assert.deepEqual(await turn(text), { handled: false, spoken: null });
    assert.deepEqual([inboxReads, contactReads], before);
    assert.equal(resolveSendConfirmation('fixture␟same-conversation', 'yes').status, 'NONE');
    assert.equal((await turn('yes send it')).handled, false);
    assert.equal((await turn('read the next message')).phase, 'awaiting-intent');
    assert.equal((await turn('tell them the revised update is ready')).phase, 'awaiting-confirm');
    const fresh = await turn('yes'); assert.ok(fresh.dispatch); assert.match(fresh.dispatch.body, /revised update/);
    assertSendAllowed(fresh.dispatch);
  }
  pass('new work invalidates pending email consent; later yes requires a fresh reply proposal');

  reset(); await read(); await turn('tell them the next update is ready');
  await read('other'); await turn('tell them the other update is ready', 'other');
  await turn(work[2][0]);
  assert.equal(resolveSendConfirmation('fixture␟same-conversation', 'yes').status, 'NONE');
  const other = await turn('yes', 'other'); assert.ok(other.dispatch);
  assert.equal(other.dispatch.conversationId, 'other␟same-conversation'); assertSendAllowed(other.dispatch);
  pass('clearing a pending reply is tenant-scoped even when conversation IDs match');

  for (const control of ['next', 'next message', 'read the next one', 'please read the next email', 'what’s next?', 'move on', 'skip this one', 'go on please']) {
    reset(); await read();
    const result = await turn(control);
    assert.equal(result.phase, 'awaiting-intent', control); assert.match(result.spoken!, /How do you want to reply/);
  }
  for (const dictation of ['tell them the next update is ready', 'say go on with the component review', 'tell them to read the next email tomorrow', 'reply that the status page says "How should we plan?"']) {
    reset(); await read();
    assert.equal((await turn(dictation)).phase, 'awaiting-confirm', dictation);
  }
  pass('whole-utterance inbox controls still work while control words inside dictated replies stay content');
  reset(); assert.equal(networkCalls, 0);
  pass('zero network calls and no send transport in the complete synthetic scenario');
  console.log(`TASK_LANE_BOUNDARIES_PASS ${groups}/${groups}`);
}
main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
