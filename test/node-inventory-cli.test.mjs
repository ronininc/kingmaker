import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { setImmediate as tick } from 'node:timers/promises';
import { createInventoryPrompt, cmdNodeInventory } from '../lib/node-inventory-cli.mjs';

test('terminal prompt does not echo synthetic password or retain line history', async () => {
  const input = new PassThrough(); input.isTTY = true; input.setRawMode = () => {};
  const output = new PassThrough(); output.isTTY = true; output.columns = 80;
  let transcript = '';
  output.on('data', chunk => { transcript += chunk.toString(); });
  const prompt = createInventoryPrompt(input, output);
  try {
    const got = prompt.credentials();
    input.write('test@example.invalid\r'); await tick();
    assert.match(transcript, /password \(hidden\)/);
    const password = 'synthetic-only-secret-123';
    input.write(password + '\r');
    const credentials = await got;
    assert.equal(credentials.email, 'test@example.invalid');
    assert.equal(credentials.password, password);
    assert.ok(!transcript.includes(password), 'password never echoed to terminal');
    credentials.password = '';
  } finally { prompt.close(); input.destroy(); output.destroy(); }
});

test('noninteractive or credential arguments are rejected before account or key use', async () => {
  const input = new PassThrough(), output = new PassThrough(), error = new PassThrough();
  let stderr = ''; error.on('data', chunk => { stderr += chunk.toString(); });
  assert.equal(await cmdNodeInventory(['enroll'], { input, output, error }), 64);
  assert.match(stderr, /piped credentials are refused/);
  assert.equal(await cmdNodeInventory(['enroll', 'not-a-credential-option'], { input, output, error }), 64);
  assert.ok(!stderr.includes('not-a-credential-option'));
});
