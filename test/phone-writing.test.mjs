// An answer reaches the paired phone while it is being written, and arrives whole, line breaks included.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCompanion } from '../lib/phone-companion.mjs';

// Loopback only, against a server this test started: which certificate it has is phone-companion.test.mjs's subject.
const ask = (port, path, { method = 'GET', cookie, onData } = {}) => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port, path, method, rejectUnauthorized: false, agent: false, headers: cookie ? { cookie } : {} }, (res) => {
    let data = ''; res.setEncoding('utf8'); res.on('data', (d) => { data += d; onData?.(data, req); }); res.on('end', () => resolve({ status: res.statusCode, data, cookie: /km=[a-f0-9]{48}/.exec(String(res.headers['set-cookie']))?.[0] })); res.on('error', () => resolve({ data }));
  });
  req.on('error', reject); req.end();
});
const until = async (ok) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(ok()); };

test('a paired phone sees the answer being written, then the whole of it', { timeout: 30_000 }, async (t) => {
  const state = mkdtempSync(join(tmpdir(), 'km-writing-')); mkdirSync(join(state, 'logs'));
  const companion = createCompanion({ state, port: 0, setupPort: 0, host: 'localhost', icon: null, tailscale: () => null });
  t.after(async () => { await companion.stop(); rmSync(state, { recursive: true, force: true }); });
  const port = Number(new URL((await companion.start()).app).port);
  assert.doesNotThrow(() => companion.writing('nobody is listening'));
  const link = JSON.parse((await ask(port, '/admin/pair-link', { method: 'POST' })).data).link;
  const { cookie } = await ask(port, `/?pair=${/#pair=(\w+)/.exec(link)[1]}`);
  let seen = ''; void ask(port, '/events', { cookie, onData: (d) => { seen = d; } }).catch(() => {});
  const said = 'Here:\n- one\n- two', long = `<html>\n${'  <p>line</p>\n'.repeat(500)}</html>`;
  const events = (name) => [...seen.matchAll(new RegExp(name ? `event: ${name}\\ndata: (.*)\\n` : '(?<!event: \\w+\\n)data: (.*)\\n', 'g'))].map((m) => JSON.parse(m[1]));
  await new Promise((r) => setTimeout(r, 200));
  for (const part of ['Here:', 'Here:\n- one', said]) companion.writing(part);
  await until(() => events('writing').at(-1)?.text === said);
  assert.ok(events('writing').length <= 2, 'a fast model does not flood the phone');
  const bar = (s) => { companion.said(s); appendFileSync(join(state, 'logs/bar.log'), `${new Date().toISOString()} Kingmaker: ${s.slice(0, 4000).replaceAll('\n', ' ')}\n`); };
  bar(said); bar('Done.'); bar(long);
  await until(() => events().length === 3);
  assert.deepEqual(events().map((l) => l.text), [said, 'Done.', long]);
});
