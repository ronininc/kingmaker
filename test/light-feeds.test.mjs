/**
 * test/light-feeds.test.mjs — the daemon feeds (light-runtime/feeds.mjs, surface rebuild
 * §D.3): read-only views over the governed-turn daemon's own persistence, and the /api/*
 * endpoints that carry them to the wall's panes.
 *
 * The fixture store is built with the daemon's OWN schemas, copied from their sources
 * (solomon/server/src/storage/db.ts for `ledger`, conversation-governance.ts for
 * `conversation_turns`) — the feeds are proven against the shape the daemon really
 * writes, not a shape invented for the test. The absent-machine half proves the other
 * contract: no database → present:false, real zeros, nothing fabricated.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  createDaemonFeeds, resolveDaemonDataDir, guardrailDecisionsFrom, payloadAction, FEEDS_SCHEMA,
} from '../light-runtime/feeds.mjs';
import { createLightRuntimeServer, listenLightRuntime } from '../light-runtime/server.mjs';

const LIGHT_DIR = fileURLToPath(new URL('../light-runtime/', import.meta.url));
const TREE_CATALOG = fileURLToPath(new URL('../catalog/', import.meta.url));

// The daemon's schemas, verbatim from their sources (see header).
const LEDGER_DDL = `CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenantId TEXT NOT NULL,
  userId TEXT NOT NULL,
  requestPayload TEXT NOT NULL,
  responsePayload TEXT NOT NULL,
  canonicalPayload TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  hash TEXT NOT NULL,
  previousHash TEXT NOT NULL,
  recordType TEXT NOT NULL DEFAULT 'DECISION'
)`;
const TURNS_DDL = `CREATE TABLE IF NOT EXISTS conversation_turns (
  turnId TEXT PRIMARY KEY,
  conversationId TEXT NOT NULL,
  tenantId TEXT NOT NULL,
  userId TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  mode TEXT NOT NULL,
  userText TEXT NOT NULL,
  solomonResponse TEXT NOT NULL,
  internetUsed INTEGER NOT NULL,
  uploadedContextUsed INTEGER NOT NULL,
  memoryUsed INTEGER NOT NULL,
  confidence REAL,
  sourceProofIdsJson TEXT NOT NULL,
  decisionId TEXT,
  governanceFlagsJson TEXT NOT NULL,
  changeMindClause TEXT NOT NULL,
  auditHash TEXT NOT NULL,
  auditEventId INTEGER
)`;

/** A fake engine state dir holding a daemon that has actually worked: three ledger rows
 *  (one carrying guardrail decisions), three turns across two conversations, two
 *  background tasks, one timing record, and its daemon.json. */
function fixtureEngine() {
  const root = mkdtempSync(join(tmpdir(), 'km-feeds-'));
  const engine = join(root, 'engine');
  const data = join(engine, 'runtime', 'data');
  mkdirSync(join(data, 'sqlite'), { recursive: true });
  mkdirSync(join(data, 'background-tasks'), { recursive: true });
  mkdirSync(join(engine, 'logs'), { recursive: true });
  const db = new DatabaseSync(join(data, 'sqlite', 'solomon.db'));
  db.exec(LEDGER_DDL);
  db.exec(TURNS_DDL);
  const insL = db.prepare('INSERT INTO ledger (tenantId, userId, requestPayload, responsePayload, canonicalPayload, timestamp, hash, previousHash, recordType) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  insL.run('t1', 'owner', JSON.stringify({ kind: 'seed' }), '{}', '{}', '2026-10-28T10:00:00.000Z', 'hash1', 'GENESIS', 'DECISION');
  insL.run('t1', 'owner',
    JSON.stringify({ action: 'conversation.turn', conversationId: 'conv-a', turnId: 'turn-1', mode: 'local' }),
    JSON.stringify({ turnId: 'turn-1', confidence: 0.9, guardrailDecisions: [{ decisionId: 'gd-1', stage: 'input', mode: 'local', decision: 'ALLOW', reasonCodes: ['OK'] }] }),
    '{}', '2026-10-28T10:01:00.000Z', 'hash2', 'hash1', 'ACTION');
  insL.run('t1', 'owner', JSON.stringify({ type: 'ACTION_APPROVAL', actionId: 'act-9' }), '{}', '{}', '2026-10-28T10:02:00.000Z', 'hash3', 'hash2', 'ACTION');
  const insT = db.prepare('INSERT INTO conversation_turns (turnId, conversationId, tenantId, userId, timestamp, mode, userText, solomonResponse, internetUsed, uploadedContextUsed, memoryUsed, confidence, sourceProofIdsJson, decisionId, governanceFlagsJson, changeMindClause, auditHash, auditEventId) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  insT.run('turn-1', 'conv-a', 't1', 'owner', '2026-10-28T10:01:00.000Z', 'local', 'what is the capital of France', 'Paris.', 0, 0, 1, 0.9, JSON.stringify(['p1', 'p2']), 'dec-1', JSON.stringify(['SOURCED']), 'clause', 'hash2', 2);
  insT.run('turn-2', 'conv-a', 't1', 'owner', '2026-10-28T10:03:00.000Z', 'local', 'and of Spain', 'Madrid.', 0, 0, 1, 0.8, '[]', 'dec-2', '[]', 'clause', 'hash4', 4);
  insT.run('turn-3', 'conv-b', 't1', 'owner', '2026-10-28T09:00:00.000Z', 'deep', 'plan my week', 'Here is a plan.', 1, 0, 1, 0.7, '[]', 'dec-3', '[]', 'clause', 'hash0', 1);
  db.close();
  writeFileSync(join(data, 'background-tasks', 'tasks.json'), JSON.stringify([
    { id: 'task-1', tenantId: 't1', conversationId: 'conv-a', kind: 'codegen', title: 'Build the thing', route: 'code', transcript: '', status: 'done', phase: 'done', startedAt: '2026-10-28T09:30:00.000Z', updatedAt: '2026-10-28T09:45:00.000Z', finishedAt: '2026-10-28T09:45:00.000Z', result: 'ok', error: null, readyLine: null },
    { id: 'task-2', tenantId: 't1', conversationId: 'conv-b', kind: 'decision', title: 'Weigh the options', route: 'think', transcript: '', status: 'running', phase: 'working', startedAt: '2026-10-28T10:04:00.000Z', updatedAt: '2026-10-28T10:04:30.000Z', finishedAt: null, result: null, error: null, readyLine: null },
  ]));
  writeFileSync(join(engine, 'logs', 'server.log'), [
    JSON.stringify({ ts: '2026-10-28T10:01:05.000Z', context: 'turn-timing', message: 'governed-turn completed', meta: { totalMs: 4200, route: 'local-fast', phases: [{ phase: 'pre-frontier', ms: 3000 }, { phase: 'answer', ms: 1200 }] } }),
    'an unrelated log line',
  ].join('\n'));
  writeFileSync(join(engine, 'daemon.json'), JSON.stringify({ pid: 4242, port: 3001 }));
  return engine;
}

test('data dir resolution follows the daemon\u2019s own rules', () => {
  const engine = '/machine/sol-ghost';
  assert.equal(resolveDaemonDataDir({ engineStateDir: engine, env: {} }), join(engine, 'runtime', 'data'));
  assert.equal(resolveDaemonDataDir({ engineStateDir: engine, env: { SOLOMON_DATA_DIR: '/elsewhere/data' } }), '/elsewhere/data');
  assert.equal(
    resolveDaemonDataDir({ engineStateDir: engine, env: { SOL_GHOST_RUNTIME_HOME: '/machine/runtime', SOLOMON_DATA_DIR: 'rel/data' } }),
    join('/machine/runtime', 'rel/data'),
  );
});

test('payload summaries take the writer\u2019s own discriminator, never an invented label', () => {
  assert.equal(payloadAction(JSON.stringify({ action: 'conversation.turn' })), 'conversation.turn');
  assert.equal(payloadAction(JSON.stringify({ type: 'ACTION_APPROVAL' })), 'ACTION_APPROVAL');
  assert.equal(payloadAction('not json'), null);
  assert.equal(payloadAction(JSON.stringify({ kind: 'seed' })), null);
  assert.deepEqual(guardrailDecisionsFrom('not json'), []);
  const ds = guardrailDecisionsFrom(JSON.stringify({ guardrailDecisions: [{ decisionId: 'g', stage: 'input', mode: 'local', decision: 'REVIEW', reasonCodes: ['X', 7, 'Y'] }] }));
  assert.equal(ds.length, 1);
  assert.deepEqual(ds[0].reasonCodes, ['X', 'Y'], 'non-string reason codes are dropped, not carried');
});

test('feeds read the daemon\u2019s real records: conversations, turns, the chain, the gates', () => {
  const feeds = createDaemonFeeds({ engineStateDir: fixtureEngine(), env: {} });

  const convs = feeds.conversations({});
  assert.equal(convs.schema, FEEDS_SCHEMA);
  assert.equal(convs.present, true);
  assert.equal(convs.conversations.length, 2);
  assert.equal(convs.conversations[0].id, 'conv-a', 'newest conversation first');
  assert.equal(convs.conversations[0].turns, 2);
  assert.equal(convs.conversations[0].lastMode, 'local');

  const turns = feeds.conversationTurns('conv-a', {});
  assert.equal(turns.present, true);
  assert.equal(turns.turns.length, 2);
  assert.equal(turns.turns[0].turnId, 'turn-1', 'history reads oldest first');
  assert.deepEqual(turns.turns[0].governanceFlags, ['SOURCED']);
  assert.equal(turns.turns[0].proofCount, 2);
  assert.equal(turns.turns[0].confidence, 0.9);

  const audit = feeds.audit({});
  assert.equal(audit.present, true);
  assert.equal(audit.total, 3);
  assert.equal(audit.tipHash, 'hash3');
  assert.equal(audit.entries[0].action, 'ACTION_APPROVAL');
  assert.equal(audit.entries[1].action, 'conversation.turn');
  assert.equal(audit.entries[2].previousHash, 'GENESIS');

  const gates = feeds.guardrailDecisions({});
  assert.equal(gates.present, true);
  assert.equal(gates.decisions.length, 1);
  assert.equal(gates.decisions[0].decisionId, 'gd-1');
  assert.equal(gates.decisions[0].decision, 'ALLOW');
});

test('router records + activity merge the ledger, the task registry and the timing log', () => {
  const feeds = createDaemonFeeds({ engineStateDir: fixtureEngine(), env: {} });
  const router = feeds.routerRecords();
  assert.equal(router.actionsPresent, true);
  assert.equal(router.actions.length, 2);
  assert.equal(router.actions[0].action, 'ACTION_APPROVAL', 'activations read newest first');
  assert.equal(router.timing.length, 1);
  assert.equal(router.timing[0].totalMs, 4200);
  assert.equal(router.timing[0].route, 'local-fast');
  assert.equal(router.timing[0].slowestStage, 'pre-frontier');
  assert.equal(router.timing[0].slowestMs, 3000);

  const activity = feeds.activity({});
  const kinds = new Set(activity.items.map((i) => i.kind));
  assert.ok(kinds.has('turn') && kinds.has('task') && kinds.has('timing'), 'all three durable sources land in one stream');
  assert.equal(activity.sources.turns, true);
  assert.equal(activity.sources.tasks, true);
  const task = activity.items.find((i) => i.kind === 'task');
  assert.equal(task.title, 'Weigh the options', 'the most recently updated task leads the task entries');
});

test('health names the daemon, the store, and leaves the voice tally unmeasured without its env', () => {
  const engine = fixtureEngine();
  const feeds = createDaemonFeeds({ engineStateDir: engine, env: {} });
  const h = feeds.health();
  assert.equal(h.daemon.present, true);
  assert.equal(h.daemon.pid, 4242);
  assert.equal(h.daemon.port, 3001);
  assert.equal(h.store.present, true);
  assert.ok(h.store.tables.includes('ledger') && h.store.tables.includes('conversation_turns'));
  assert.equal(h.tasks.present, true);
  assert.equal(h.voiceTurns, null, 'no SOLOMON_VOICE_TURNS_PATH — no file the server may guess at');

  const tallyPath = join(engine, 'voice-turns.jsonl');
  writeFileSync(tallyPath, [
    JSON.stringify({ outcome: 'answered' }), JSON.stringify({ outcome: 'answered' }), JSON.stringify({ outcome: 'failed' }), 'torn line',
  ].join('\n'));
  const withTally = createDaemonFeeds({ engineStateDir: engine, env: { SOLOMON_VOICE_TURNS_PATH: tallyPath } });
  assert.equal(withTally.health().voiceTurns.total, 3);
  assert.deepEqual(withTally.health().voiceTurns.byOutcome, { answered: 2, failed: 1 });
  const missing = createDaemonFeeds({ engineStateDir: engine, env: { SOLOMON_VOICE_TURNS_PATH: join(engine, 'nope.jsonl') } });
  assert.equal(missing.health().voiceTurns.present, false);
  assert.equal(missing.health().voiceTurns.total, 0);
});

test('the catalog half reads the tree\u2019s real index files as data', () => {
  const feeds = createDaemonFeeds({ engineStateDir: fixtureEngine(), env: {} });
  const cat = feeds.catalog(TREE_CATALOG);
  assert.equal(cat.essentials.present, true);
  assert.ok(cat.essentials.items.length >= 1 && typeof cat.essentials.items[0].id === 'string');
  assert.equal(cat.extensions.present, true);
  assert.ok(cat.extensions.items.length >= 1 && typeof cat.extensions.items[0].name === 'string');
  assert.equal(cat.picks.present, true);
  assert.ok(cat.picks.items.length >= 1 && typeof cat.picks.items[0].id === 'string');
  const nowhere = feeds.catalog(join(TREE_CATALOG, 'does-not-exist'));
  assert.equal(nowhere.essentials.present, false);
});

test('absent machine: every feed answers its honest absent state — real zeros, no rows', () => {
  const empty = mkdtempSync(join(tmpdir(), 'km-feeds-empty-'));
  const feeds = createDaemonFeeds({ engineStateDir: empty, env: {} });
  const convs = feeds.conversations({});
  assert.equal(convs.present, false);
  assert.deepEqual(convs.conversations, []);
  assert.match(convs.note, /real zeros/);
  const audit = feeds.audit({});
  assert.equal(audit.present, false);
  assert.equal(audit.total, 0);
  assert.equal(audit.tipHash, null);
  assert.equal(feeds.guardrailDecisions({}).present, false);
  assert.deepEqual(feeds.activity({}).items, []);
  assert.equal(feeds.routerRecords().actionsPresent, false);
  const h = feeds.health();
  assert.equal(h.daemon.present, false);
  assert.equal(h.store.present, false);
  assert.equal(h.tasks.present, false);
});

const stubAskRouter = () => ({
  listAsks: async () => [], seatStatus: () => [],
  submitAsk: async () => { throw new Error('unused in these tests'); }, getAsk: async () => null,
});
const stubProposals = () => ({
  list: async () => ({ ok: true, ownerPresent: true, proposals: [] }),
  approve: async () => ({ ok: false }), cancel: async () => ({ ok: false }),
});

test('HTTP: the /api/* endpoints serve the fixture daemon and merge the live seams', async (t) => {
  const engine = fixtureEngine();
  const assetsRoot = mkdtempSync(join(tmpdir(), 'km-feeds-http-'));
  const assetsDir = join(assetsRoot, 'light-runtime');
  mkdirSync(assetsDir, { recursive: true });
  writeFileSync(join(assetsDir, 'index.html'), '<html>the wall</html>');
  mkdirSync(join(assetsRoot, 'catalog'), { recursive: true });
  writeFileSync(join(assetsRoot, 'catalog', 'essentials.json'), JSON.stringify({ why: 'w', essentials: [{ id: 'e1', role: 'r', note: 'n' }], considered: 'c' }));

  const artifactService = { manifest: () => { throw new Error('ML-KEM-768 unavailable: this runtime needs Node >= 24'); } };
  const voiceService = {
    manifest: () => ({
      signer: { label: 'Kingmaker Release', signFp: 'sfp', sealFp: 'xfp' },
      models: { 'whisper-tiny': { state: 'absent' }, kokoro: { state: 'absent' } },
      artifactSha256: 'vsha', bundle: [], pinned: [],
    }),
  };
  const server = createLightRuntimeServer({
    assetsDir, stateDir: assetsDir, engineStateDir: engine, profileDir: engine,
    askRouter: stubAskRouter(), proposalsClient: stubProposals(), artifactService, voiceService,
    stateProvider: () => ({}),
  });
  const addr = await listenLightRuntime(server, 0);
  t.after(() => server.close());
  const get = async (p) => { const r = await fetch(`http://127.0.0.1:${addr.port}${p}`); return { status: r.status, j: await r.json() }; };

  const convs = await get('/api/conversations');
  assert.equal(convs.status, 200);
  assert.equal(convs.j.present, true);
  assert.equal(convs.j.conversations.length, 2);

  const turns = await get('/api/conversations/conv-a/turns');
  assert.equal(turns.j.turns.length, 2);
  assert.equal(turns.j.turns[0].turnId, 'turn-1');

  const audit = await get('/api/audit');
  assert.equal(audit.j.total, 3);
  assert.equal(audit.j.tipHash, 'hash3');
  assert.equal(audit.j.entries[0].recordType, 'ACTION');

  const activity = await get('/api/activity');
  const kinds = new Set(activity.j.items.map((i) => i.kind));
  assert.ok(kinds.has('turn') && kinds.has('task') && kinds.has('timing'));

  const router = await get('/api/router');
  assert.deepEqual(router.j.asks, []);
  assert.equal(router.j.actions[0].action, 'ACTION_APPROVAL');
  assert.equal(router.j.timing[0].slowestStage, 'pre-frontier');

  const gates = await get('/api/gates');
  assert.equal(gates.j.guardrail.present, true);
  assert.equal(gates.j.guardrail.decisions[0].decisionId, 'gd-1');
  assert.deepEqual(gates.j.proposals.proposals, []);
  assert.ok('proofRun' in gates.j.switches && 'reflex' in gates.j.switches);

  const health = await get('/api/health');
  assert.equal(health.j.daemon.pid, 4242);
  assert.equal(health.j.store.present, true);
  assert.equal(health.j.voiceTurns, null);

  const models = await get('/api/models');
  assert.equal(models.j.engineError.code, 'ARMOR_PQ_UNAVAILABLE', 'the artifact refusal rides the models feed in its coded shape');
  assert.equal(models.j.voice.models['whisper-tiny'].state, 'absent');
  assert.deepEqual(models.j.seats, []);

  const library = await get('/api/library');
  assert.equal(library.j.engineError.code, 'ARMOR_PQ_UNAVAILABLE');
  assert.equal(library.j.voice.signer.label, 'Kingmaker Release');
  assert.equal(library.j.catalog.essentials.present, true);
  assert.equal(library.j.catalog.essentials.items[0].id, 'e1');
  assert.equal(typeof library.j.armorBundle.detail, 'string', 'the bundle loader\u2019s own state rides the library feed');
});

test('HTTP: an absent machine\u2019s feeds answer 200 with the honest absent state', async (t) => {
  const empty = mkdtempSync(join(tmpdir(), 'km-feeds-http-empty-'));
  const server = createLightRuntimeServer({
    assetsDir: LIGHT_DIR, stateDir: LIGHT_DIR, engineStateDir: empty, profileDir: empty,
    askRouter: stubAskRouter(), proposalsClient: stubProposals(), stateProvider: () => ({}),
  });
  const addr = await listenLightRuntime(server, 0);
  t.after(() => server.close());
  const get = async (p) => { const r = await fetch(`http://127.0.0.1:${addr.port}${p}`); return { status: r.status, j: await r.json() }; };

  const audit = await get('/api/audit');
  assert.equal(audit.status, 200);
  assert.equal(audit.j.present, false);
  assert.deepEqual(audit.j.entries, []);
  assert.equal(audit.j.total, 0);

  const convs = await get('/api/conversations');
  assert.equal(convs.j.present, false);
  assert.deepEqual(convs.j.conversations, []);

  const gates = await get('/api/gates');
  assert.equal(gates.j.guardrail.present, false);
  assert.deepEqual(gates.j.guardrail.decisions, []);

  const health = await get('/api/health');
  assert.equal(health.j.daemon.present, false);
  assert.equal(health.j.store.present, false);
});
