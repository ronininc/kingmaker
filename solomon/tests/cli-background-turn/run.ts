import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { awaitBackgroundTurn } from '../../server/src/cli/await-background-turn.js';

const turn = { conversationId: 'fixture-conversation', solomonResponse: 'Thinking...', workflowRoute: 'decision',
  backgroundTask: { id: 'fixture-task', status: 'running' }, backgroundWorkPending: true };
const result = { spoken: 'Measure serial warm order first — compare memory before changing defaults.', executed: false,
  artifactId: null, awaitingSlotId: null, awaitingConfirmation: false };
const task = { id: 'fixture-task', conversationId: turn.conversationId, status: 'running' };
const delivery = { conversationId: turn.conversationId, phase: 'answered', meta: {
  backgroundTask: { ...task, status: 'done' }, backgroundTaskDelivered: true, answer: result.spoken,
  dispatchExecuted: false, awaitingConfirmation: false } };
let checks = 0;
async function check(name: string, work: () => Promise<void>) { await work(); checks++; console.log(`PASS ${name}`); }
function transport(snapshot: object, events: object[], requests: string[], pending = false): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    requests.push(url);
    if (url.includes('/api/tasks/')) return Response.json({ data: { task: snapshot } });
    return new Response(new ReadableStream({
      start(controller) {
        const bytes = new TextEncoder().encode(': keep-alive\r\n\r\n' + events.map((event) => `event: turn\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join(''));
        // Every byte is split: the Unicode answer must survive UTF-8 and frame boundaries.
        for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
        if (pending) init.signal?.addEventListener('abort', () => controller.error(new Error('aborted')), { once: true });
        else controller.close();
      },
    }), { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
}
async function main() {
  await check('one snapshot and one event stream return the answer, ignoring unrelated tasks and conversations', async () => {
    const requests: string[] = [];
    const got = await awaitBackgroundTurn('http://fixture', turn, 1000, transport(task, [
      { ...delivery, conversationId: 'other-conversation' },
      { ...delivery, meta: { ...delivery.meta, backgroundTask: { ...task, id: 'other-task', status: 'done' } } }, delivery,
    ], requests));
    assert.equal(got.solomonResponse, result.spoken);
    assert.equal(got.backgroundWorkPending, false);
    assert.equal(got.backgroundTask.status, 'done');
    assert.equal(got.dispatchExecuted, false);
    assert.equal(requests.length, 2);
  });
  await check('already completed snapshot handles a missed/replayed event without another request', async () => {
    const requests: string[] = [];
    const got = await awaitBackgroundTurn('http://fixture', turn, 1000, transport({ ...task, status: 'done', result }, [], requests));
    assert.equal(got.solomonResponse, result.spoken);
    assert.equal(requests.length, 1);
  });
  await check('delayed proposals and missing slots remain gates', async () => {
    const got = await awaitBackgroundTurn('http://fixture', turn, 1000, transport(task, [{ ...delivery,
      meta: { ...delivery.meta, answer: 'Say go ahead.', awaitingConfirmation: true, awaitingSlotId: 'fixture-slot' },
    }], []));
    assert.equal(got.confirmationRequired, true);
    assert.equal(got.awaitingSlotId, 'fixture-slot');
    assert.equal(got.dispatchExecuted, false);
  });
  await check('task failure is an error rather than a usable acknowledgement', async () => {
    await assert.rejects(awaitBackgroundTurn('http://fixture', turn, 1000, transport(task, [{ ...delivery, phase: 'failed',
      meta: { ...delivery.meta, error: 'fixture engine failed' },
    }], [])), /fixture engine failed/);
    await assert.rejects(awaitBackgroundTurn('http://fixture', turn, 1000,
      transport({ ...task, status: 'failed', error: 'fixture restarted' }, [], [])), /fixture restarted/);
  });
  await check('timeout ends observation without submitting or cancelling work', async () => {
    const requests: string[] = [];
    await assert.rejects(awaitBackgroundTurn('http://fixture', turn, 25, transport(task, [], requests, true)), /WAIT_TIMEOUT/);
    assert.equal(requests.length, 2);
    assert.ok(requests.every((url) => url.includes('/api/tasks/') || url.includes('/feed/')));
  });
  await check('closed feed, empty result and identity mismatch fail honestly', async () => {
    await assert.rejects(awaitBackgroundTurn('http://fixture', turn, 1000, transport(task, [], [])), /CLOSED_BEFORE_RESULT/);
    await assert.rejects(awaitBackgroundTurn('http://fixture', turn, 1000,
      transport({ ...task, status: 'done', result: {} }, [], [])), /EMPTY_RESULT/);
    await assert.rejects(awaitBackgroundTurn('http://fixture', turn, 1000,
      transport({ ...task, conversationId: 'other-conversation' }, [], [])), /IDENTITY_MISMATCH/);
  });
  await check('non-background turns need no requests', async () => {
    const direct = { solomonResponse: 'A direct answer.' };
    assert.equal(await awaitBackgroundTurn('http://fixture', direct, 1000, (() => { throw new Error('no request'); }) as typeof fetch), direct);
  });

  // Exercise the actual command-line entrypoint over a loopback-only fixture.
  let posts = 0;
  let snapshots = 0;
  let feeds = 0;
  let closed = 0;
  const server = createServer((req, res) => {
    if (req.url === '/api/conversation/turn') {
      posts++;
      req.resume();
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, data: turn }));
    } else if (req.url?.startsWith('/api/tasks/')) {
      snapshots++;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: { task } }));
    } else {
      feeds++;
      res.setHeader('Content-Type', 'text/event-stream');
      res.flushHeaders();
      const timer = setTimeout(() => res.write(`event: turn\ndata: ${JSON.stringify(delivery)}\n\n`), 25);
      req.on('close', () => { closed++; clearTimeout(timer); });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const run = (extra: string[]) => new Promise<{ code: number | null; data: any }>((resolveRun, reject) => {
    const child = spawn(process.execPath, ['--experimental-sqlite', 'server/node_modules/tsx/dist/cli.mjs',
      'server/src/cli/solomon.ts', 'turn', 'What should I measure first?', '--json', ...extra], {
      cwd: fileURLToPath(new URL('../..', import.meta.url)), env: { PATH: process.env.PATH, SOLOMON_URL: `http://127.0.0.1:${port}` },
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', (data) => { stdout += data; });
    child.stderr.on('data', (data) => { stderr += data; });
    child.on('error', reject);
    child.on('close', (code) => {
      try { resolveRun({ code, data: JSON.parse(stdout) }); }
      catch { reject(new Error(`${stdout}\n${stderr}`)); }
    });
  });
  try {
    await check('CLI JSON returns a completed answer and closes its feed without resubmission', async () => {
      const got = await run([]);
      assert.equal(got.code, 0);
      assert.equal(got.data.solomonResponse, result.spoken);
      assert.equal(got.data.backgroundTaskDelivered, true);
      assert.equal(posts, 1);
      assert.equal(snapshots, 1);
      assert.equal(feeds, 1);
      assert.equal(closed, 1);
    });
    await check('voice and explicit ack retain the immediate response', async () => {
      for (const flag of ['--voice', '--ack']) {
        const got = await run([flag]);
        assert.equal(got.code, 0);
        assert.equal(got.data.solomonResponse, turn.solomonResponse);
      }
      assert.equal(posts, 3);
      assert.equal(snapshots, 1);
      assert.equal(feeds, 1);
    });
    await check('CLI wait timeout returns machine-readable failure and task handle', async () => {
      const got = await run(['--wait-ms', '1']);
      assert.equal(got.code, 1);
      assert.equal(got.data.error, 'BACKGROUND_TASK_WAIT_TIMEOUT');
      assert.equal(got.data.backgroundTask.id, task.id);
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  console.log(`CLI_BACKGROUND_TURN_PASS ${checks}/${checks}`);
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
