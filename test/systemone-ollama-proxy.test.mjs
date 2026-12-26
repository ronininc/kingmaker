import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { createSystemOneHandler, isOllamaProxyRoute, startSystemOneServer } from '../lib/systemone-server.mjs';

function listen(handler) {
  const server = createServer(handler);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

test('the :11435 shim allowlists Ollama inventory routes and refuses others', () => {
  assert.equal(isOllamaProxyRoute('GET', '/api/tags'), true);
  assert.equal(isOllamaProxyRoute('GET', '/api/ps'), true);
  assert.equal(isOllamaProxyRoute('POST', '/api/chat'), true);
  assert.equal(isOllamaProxyRoute('GET', '/api/delete'), false);
  assert.equal(isOllamaProxyRoute('POST', '/v1/systemone'), false);
});

test('GET /api/tags on the embedded proxy forwards to Ollama and returns its models', async () => {
  const models = [{ name: 'huihui_ai/qwen3-abliterated:1.7b' }, { name: 'nomic-embed-text' }];
  const ollama = await listen((req, res) => {
    assert.equal(req.url, '/api/tags');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ models }));
  });
  const ollamaPort = ollama.address().port;
  const shim = await startSystemOneServer({ port: 0, ollamaBaseUrl: `http://127.0.0.1:${ollamaPort}` });
  try {
    const res = await fetch(`${shim.baseUrl}/api/tags`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.models.length, 2);
    assert.deepEqual(body.models.map((m) => m.name), models.map((m) => m.name));
  } finally {
    shim.server.close();
    ollama.close();
  }
});

test('the proxy refuses a non-loopback Ollama upstream', async () => {
  const handler = createSystemOneHandler({
    ollamaBaseUrl: 'http://example.invalid:11434',
    fetchImpl: async () => { throw new Error('must not fetch'); },
  });
  const shim = await listen(handler);
  try {
    const res = await fetch(`http://127.0.0.1:${shim.address().port}/api/tags`);
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.match(body.error, /non-loopback/);
  } finally { shim.close(); }
});
